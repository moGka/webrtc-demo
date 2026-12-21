import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import type { Plugin } from 'vite';
import { z } from 'zod';
import {
  PageStrokesSchema,
  SessionDescriptionPayloadSchema,
} from '../src/shared/ink/schema';
import { getExamPageImage } from './examAssets';
import { type LocalStunServer, startLocalStunServer } from './localStun';
import { enrichSdpWithLanIp, isLoopbackIpv4, normalizeIpv4 } from './sdpEnrich';
import { SignalingStore, StoreError } from './signalingStore';

const CreateSessionBody = z.object({
  submissionId: z.string().min(1),
  offer: SessionDescriptionPayloadSchema,
});

const ClaimBody = z.object({
  pairToken: z.string().min(1),
});

const ClaimByCodeBody = z.object({
  pairCode: z.string().min(1),
});

const ClientDiagSchema = z
  .object({
    ua: z.string().optional(),
    isSecureContext: z.boolean().optional(),
    candidateCount: z.number().int().min(0).optional(),
    gatheringState: z.string().optional(),
    elapsedMs: z.number().min(0).optional(),
    timedOut: z.boolean().optional(),
    iceServers: z.array(z.string()).optional(),
    iceErrors: z.array(z.string()).optional(),
  })
  .optional();

const PutAnswerBody = z.object({
  version: z.number().int().min(1),
  answer: SessionDescriptionPayloadSchema,
  clientDiag: ClientDiagSchema,
});

const PutOfferBody = z.object({
  version: z.number().int().min(1),
  offer: SessionDescriptionPayloadSchema,
});

const SaveAnnotationsBody = z.object({
  version: z.number().int().min(1),
  pages: z.array(PageStrokesSchema),
});

function setCorsHeaders(res: ServerResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '600');
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  setCorsHeaders(res);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new StoreError(400, 'INVALID_JSON', 'JSON 解析失败', { detail: String(err) }));
      }
    });
    req.on('error', reject);
  });
}

function extractBearerToken(req: IncomingMessage): string {
  const auth = req.headers.authorization;
  if (!auth) return '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function extractClientIpv4(req: IncomingMessage): string | null {
  return normalizeIpv4(req.socket.remoteAddress);
}

function extractServerLocalIpv4(req: IncomingMessage): string | null {
  return normalizeIpv4(req.socket.localAddress);
}

function enrichOfferForPad(
  offer: { type: 'offer' | 'answer'; sdp: string },
  hostIp: string | null,
  req: IncomingMessage,
) {
  const reachableHostIp = hostIp || extractServerLocalIpv4(req);
  return {
    ...offer,
    sdp: enrichSdpWithLanIp(offer.sdp, reachableHostIp),
  };
}

function isVirtualTunIp(ip: string): boolean {
  // Clash/TUN benchmark range 198.18.x.x or Tailscale/CGNAT 100.64.0.0/10
  if (ip.startsWith('198.18.') || ip.startsWith('198.19.')) return true;
  if (ip.startsWith('100.')) {
    const second = Number(ip.split('.')[1]);
    if (second >= 64 && second <= 127) return true;
  }
  return false;
}

function getLanIpv4s(): string[] {
  const nets = os.networkInterfaces();
  const ips: string[] = [];
  for (const infos of Object.values(nets)) {
    if (!infos) continue;
    for (const info of infos) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  // Sort so real private Wi-Fi/LAN IPs appear before VPN/TUN interfaces
  return Array.from(new Set(ips)).sort((a, b) => {
    const av = isVirtualTunIp(a) ? 1 : 0;
    const bv = isVirtualTunIp(b) ? 1 : 0;
    return av - bv;
  });
}

function getLanUrls(port: number, proto: 'http' | 'https' = 'http'): string[] {
  return getLanIpv4s().map((ip) => `${proto}://${ip}:${port}`);
}

export function signalingPlugin(): Plugin {
  const store = new SignalingStore();
  let localStun: LocalStunServer | null = null;
  let lastSelfTestReport: unknown = null;

  const ensureStun = (): LocalStunServer => {
    if (!localStun) {
      localStun = startLocalStunServer(3478);
    }
    return localStun;
  };

  const buildIceServers = (ip: string | null): RTCIceServer[] => {
    const servers: RTCIceServer[] = [];
    const stunPort = ensureStun().getPort();
    if (stunPort && ip) {
      servers.push({ urls: [`stun:${ip}:${stunPort}`] });
    }
    servers.push({ urls: ['stun:stun.cloudflare.com:3478'] });
    return servers;
  };

  const buildIceServersForHost = (req: IncomingMessage): RTCIceServer[] => {
    const preferred =
      getLanIpv4s().find((ip) => !isVirtualTunIp(ip)) ??
      extractServerLocalIpv4(req) ??
      '127.0.0.1';
    return buildIceServers(preferred);
  };

  const buildIceServersForPad = (req: IncomingMessage): RTCIceServer[] => {
    const serverIp = extractServerLocalIpv4(req) ?? getLanIpv4s()[0] ?? '127.0.0.1';
    return buildIceServers(serverIp);
  };

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) => {
    const rawUrl = req.url ?? '/';
    if (!rawUrl.startsWith('/api/')) {
      next();
      return;
    }

    setCorsHeaders(res);
    const method = (req.method ?? 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(rawUrl, 'http://localhost');
    const path = url.pathname;

    try {
      // Server LAN info + dynamic local STUN config
      if (method === 'GET' && path === '/api/server-info') {
        const hostHeader = req.headers.host ?? 'localhost:5173';
        const port = Number(hostHeader.split(':')[1]) || 5173;
        const proto = (req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http';
        const stun = ensureStun();
        sendJson(res, 200, {
          port,
          protocol: proto,
          lanUrls: getLanUrls(port, proto),
          localhostUrl: `${proto}://localhost:${port}`,
          stunPort: stun.getPort(),
          stunStats: stun.getStats(),
          iceServers: buildIceServersForHost(req),
        });
        return;
      }

      // Debug: Pad WebRTC self-test report upload/read
      if (method === 'POST' && path === '/api/debug/pad-selftest') {
        const body = await readJsonBody(req);
        lastSelfTestReport = {
          receivedAt: Date.now(),
          clientIp: extractClientIpv4(req),
          stunStats: ensureStun().getStats(),
          report: body,
        };
        sendJson(res, 200, { ok: true });
        return;
      }
      if (method === 'GET' && path === '/api/debug/pad-selftest') {
        sendJson(res, 200, {
          report: lastSelfTestReport,
          stunStats: ensureStun().getStats(),
        });
        return;
      }

      // Submissions list
      if (method === 'GET' && path === '/api/submissions') {
        sendJson(res, 200, { submissions: store.listSubmissions() });
        return;
      }

      // Exam page image (protected by padToken when Authorization header is provided;
      // also allows same-origin Host requests carrying X-Role: host or default MVP fallback)
      const imgMatch = path.match(/^\/api\/submissions\/([^/]+)\/pages\/(\d+)\/image$/);
      if (method === 'GET' && imgMatch) {
        const submissionId = decodeURIComponent(imgMatch[1]);
        const page = Number(imgMatch[2]);
        const token = extractBearerToken(req);
        // If a Bearer token is supplied (pad mode), strictly verify it
        if (token && !store.verifyPadToken(token)) {
          throw new StoreError(401, 'INVALID_PAD_TOKEN', '平板凭证无效或会话已结束');
        }
        const image = getExamPageImage(submissionId, page);
        if (!image) {
          throw new StoreError(404, 'IMAGE_NOT_FOUND', '未找到对应卷面图片');
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', image.contentType);
        res.setHeader('Content-Length', String(image.buffer.length));
        res.setHeader('Cache-Control', 'no-store');
        res.end(image.buffer);
        return;
      }

      // Save annotations with optimistic locking
      const annMatch = path.match(/^\/api\/submissions\/([^/]+)\/annotations$/);
      if (method === 'PUT' && annMatch) {
        const submissionId = decodeURIComponent(annMatch[1]);
        const body = SaveAnnotationsBody.parse(await readJsonBody(req));
        const result = store.saveAnnotations(submissionId, body.version, body.pages);
        sendJson(res, 200, result);
        return;
      }

      // Create pairing session (Host)
      if (method === 'POST' && path === '/api/annotation-sessions') {
        const body = CreateSessionBody.parse(await readJsonBody(req));
        const rawHostIp = extractClientIpv4(req);
        const hostIp = rawHostIp && !isLoopbackIpv4(rawHostIp) ? rawHostIp : null;
        const enrichedOffer = hostIp
          ? { ...body.offer, sdp: enrichSdpWithLanIp(body.offer.sdp, hostIp) }
          : body.offer;
        sendJson(res, 201, store.createSession(body.submissionId, enrichedOffer, hostIp));
        return;
      }

      // Claim by 6-char pair code (Pad manual input)
      if (method === 'POST' && path === '/api/annotation-sessions/claim-by-code') {
        const body = ClaimByCodeBody.parse(await readJsonBody(req));
        const claimed = store.claimByCode(body.pairCode);
        sendJson(res, 200, {
          sessionId: claimed.sessionId,
          padToken: claimed.padToken,
          version: claimed.version,
          offer: enrichOfferForPad(claimed.offer, claimed.hostIp, req),
          iceServers: buildIceServersForPad(req),
        });
        return;
      }

      // Claim by sessionId + single-use pairToken (Pad QR scan)
      const claimMatch = path.match(/^\/api\/annotation-sessions\/([^/]+)\/claim$/);
      if (method === 'POST' && claimMatch) {
        const sessionId = decodeURIComponent(claimMatch[1]);
        const body = ClaimBody.parse(await readJsonBody(req));
        const claimed = store.claimSession(sessionId, body.pairToken);
        sendJson(res, 200, {
          sessionId: claimed.sessionId,
          padToken: claimed.padToken,
          version: claimed.version,
          offer: enrichOfferForPad(claimed.offer, claimed.hostIp, req),
          iceServers: buildIceServersForPad(req),
        });
        return;
      }

      // Put Answer (Pad)
      const ansMatch = path.match(/^\/api\/annotation-sessions\/([^/]+)\/answer$/);
      if (method === 'PUT' && ansMatch) {
        const sessionId = decodeURIComponent(ansMatch[1]);
        const padToken = extractBearerToken(req);
        const body = PutAnswerBody.parse(await readJsonBody(req));
        const padIp = extractClientIpv4(req);
        const enrichedAnswer = {
          ...body.answer,
          sdp: enrichSdpWithLanIp(body.answer.sdp, padIp),
        };
        sendJson(
          res,
          200,
          store.putAnswer(
            sessionId,
            padToken,
            body.version,
            enrichedAnswer,
            body.clientDiag ?? null,
          ),
        );
        return;
      }

      // Get Answer (Host polling)
      if (method === 'GET' && ansMatch) {
        const sessionId = decodeURIComponent(ansMatch[1]);
        const versionParam = url.searchParams.get('version');
        const version = versionParam ? Number(versionParam) : undefined;
        sendJson(res, 200, store.getAnswer(sessionId, version));
        return;
      }

      // Put Offer for reconnect (Host)
      const offerMatch = path.match(/^\/api\/annotation-sessions\/([^/]+)\/offer$/);
      if (method === 'PUT' && offerMatch) {
        const sessionId = decodeURIComponent(offerMatch[1]);
        const body = PutOfferBody.parse(await readJsonBody(req));
        const rawHostIp = extractClientIpv4(req);
        const hostIp = rawHostIp && !isLoopbackIpv4(rawHostIp) ? rawHostIp : null;
        const enrichedOffer = hostIp
          ? { ...body.offer, sdp: enrichSdpWithLanIp(body.offer.sdp, hostIp) }
          : body.offer;
        sendJson(res, 200, store.putOffer(sessionId, body.version, enrichedOffer, hostIp));
        return;
      }

      // Get Offer for reconnect (Pad polling)
      if (method === 'GET' && offerMatch) {
        const sessionId = decodeURIComponent(offerMatch[1]);
        const padToken = extractBearerToken(req);
        const afterVersion = Number(url.searchParams.get('afterVersion') ?? '0');
        const resOffer = store.getOffer(sessionId, padToken, afterVersion);
        sendJson(res, 200, {
          version: resOffer.version,
          offer: resOffer.offer
            ? enrichOfferForPad(resOffer.offer, resOffer.hostIp, req)
            : null,
          iceServers: buildIceServersForPad(req),
        });
        return;
      }

      // Delete session (Host)
      const sessMatch = path.match(/^\/api\/annotation-sessions\/([^/]+)$/);
      if (method === 'DELETE' && sessMatch) {
        const sessionId = decodeURIComponent(sessMatch[1]);
        sendJson(res, 200, store.deleteSession(sessionId));
        return;
      }

      throw new StoreError(404, 'NOT_FOUND', `未知接口: ${method} ${path}`);
    } catch (err) {
      if (err instanceof StoreError) {
        sendJson(res, err.status, {
          code: err.code,
          message: err.message,
          ...(err.extra ?? {}),
        });
        return;
      }
      if (err instanceof z.ZodError) {
        sendJson(res, 400, {
          code: 'VALIDATION_ERROR',
          message: '参数校验失败',
          issues: err.issues,
        });
        return;
      }
      sendJson(res, 500, {
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : '服务器内部错误',
      });
    }
  };

  return {
    name: 'webrtc-http-signaling',
    configureServer(server) {
      ensureStun();
      server.httpServer?.once('close', () => {
        localStun?.close();
        localStun = null;
      });
      server.middlewares.use((req, res, next) => {
        void handleRequest(req, res, next);
      });
    },
    configurePreviewServer(server) {
      ensureStun();
      server.httpServer?.once('close', () => {
        localStun?.close();
        localStun = null;
      });
      server.middlewares.use((req, res, next) => {
        void handleRequest(req, res, next);
      });
    },
  };
}
