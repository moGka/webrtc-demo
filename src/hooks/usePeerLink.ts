import type { SessionDescriptionPayload } from '../shared/ink/schema';

export type PeerPhase =
  | 'idle'
  | 'pairing'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'closed';

export interface IceSummary {
  total: number;
  host: number;
  srflx: number;
  relay: number;
  mdns: number;
  timedOut: boolean;
}

export interface PeerDiagnostics {
  iceGatheringState: string;
  iceConnectionState: string;
  connectionState: string;
  dataChannelState: string;
  iceSummary: IceSummary | null;
  rttMs: number | null;
  logs: string[];
}

export function createEmptyDiagnostics(): PeerDiagnostics {
  return {
    iceGatheringState: 'new',
    iceConnectionState: 'new',
    connectionState: 'new',
    dataChannelState: 'closed',
    iceSummary: null,
    rttMs: null,
    logs: [],
  };
}

export function summarizeCandidatesFromSdp(
  sdp: string,
  timedOut = false,
): IceSummary {
  const lines = sdp.split(/\r?\n/).filter((l) => l.startsWith('a=candidate:'));
  let host = 0;
  let srflx = 0;
  let relay = 0;
  let mdns = 0;
  for (const line of lines) {
    if (line.includes(' typ host')) host++;
    if (line.includes(' typ srflx')) srflx++;
    if (line.includes(' typ relay')) relay++;
    if (line.includes('.local ')) mdns++;
  }
  return { total: lines.length, host, srflx, relay, mdns, timedOut };
}

function mergeGatheredCandidatesIntoSdp(
  sdp: string,
  gatheredLines: string[],
): string {
  if (gatheredLines.length === 0) return sdp;
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);
  const existing = new Set(lines.filter((l) => l.startsWith('a=candidate:')));
  const missing = gatheredLines.filter((l) => !existing.has(l));
  if (missing.length === 0) return sdp;
  const endIdx = lines.findIndex((l) => l === 'a=end-of-candidates');
  if (endIdx >= 0) {
    lines.splice(endIdx, 0, ...missing);
  } else {
    // Append right before trailing empty line if present
    const insertAt = lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
    lines.splice(insertAt, 0, ...missing);
  }
  return lines.join(eol);
}

interface CandidateCollector {
  gathered: string[];
  errors: string[];
  waitComplete: (timeoutMs?: number) => Promise<{
    sdp: SessionDescriptionPayload;
    summary: IceSummary;
    iceErrors: string[];
    gatheringState: string;
    elapsedMs: number;
  }>;
  dispose: () => void;
}

/**
 * Must be created BEFORE calling pc.setLocalDescription(...) so zero candidates
 * or ICE errors are missed on Android browsers.
 */
function attachCandidateCollector(
  pc: RTCPeerConnection,
  onLog: (msg: string) => void,
): CandidateCollector {
  const gathered: string[] = [];
  const errors: string[] = [];
  let doneResolve: (() => void) | null = null;
  let gatheringFinished = false;

  const onCandidate = (ev: RTCPeerConnectionIceEvent) => {
    if (ev.candidate && ev.candidate.candidate) {
      const line = ev.candidate.candidate.startsWith('a=')
        ? ev.candidate.candidate
        : `a=${ev.candidate.candidate}`;
      if (!gathered.includes(line)) {
        gathered.push(line);
      }
    } else {
      gatheringFinished = true;
      doneResolve?.();
    }
  };

  const onState = () => {
    if (pc.iceGatheringState === 'complete') {
      gatheringFinished = true;
      doneResolve?.();
    }
  };

  const onError = (ev: Event) => {
    const iceErr = ev as RTCPeerConnectionIceErrorEvent;
    const msg = `${iceErr.errorCode ?? '?'} ${iceErr.errorText ?? 'ice-error'} (${iceErr.url ?? ''})`;
    if (!errors.includes(msg)) {
      errors.push(msg);
      onLog(`ICE 错误: ${msg}`);
    }
  };

  pc.addEventListener('icecandidate', onCandidate);
  pc.addEventListener('icegatheringstatechange', onState);
  pc.addEventListener('icecandidateerror', onError);

  const dispose = () => {
    pc.removeEventListener('icecandidate', onCandidate);
    pc.removeEventListener('icegatheringstatechange', onState);
    pc.removeEventListener('icecandidateerror', onError);
  };

  const waitComplete = async (timeoutMs = 1500) => {
    const start = Date.now();
    let timedOut = false;
    if (!gatheringFinished && pc.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve) => {
        let settled = false;
        let timer = 0;
        const finish = (isTimeout: boolean) => {
          if (settled) return;
          settled = true;
          timedOut = isTimeout;
          window.clearTimeout(timer);
          doneResolve = null;
          resolve();
        };
        doneResolve = () => finish(false);
        const checkTimeout = () => {
          if (gathered.length === 0 && Date.now() - start < 3500) {
            timer = window.setTimeout(checkTimeout, 200);
            return;
          }
          finish(true);
        };
        timer = window.setTimeout(checkTimeout, timeoutMs);
      });
    }
    const elapsedMs = Date.now() - start;
    const gatheringState = pc.iceGatheringState;
    dispose();

    const localDesc = pc.localDescription;
    if (!localDesc || !localDesc.sdp) {
      throw new Error('ICE 收集完成，但 localDescription 为空');
    }
    const mergedSdp = mergeGatheredCandidatesIntoSdp(localDesc.sdp, gathered);
    const summary = summarizeCandidatesFromSdp(mergedSdp, timedOut);
    return {
      sdp: {
        type: localDesc.type === 'answer' ? ('answer' as const) : ('offer' as const),
        sdp: mergedSdp,
      },
      summary,
      iceErrors: [...errors],
      gatheringState,
      elapsedMs,
    };
  };

  return { gathered, errors, waitComplete, dispose };
}

export interface PeerLinkHandle {
  pc: RTCPeerConnection;
  getChannel: () => RTCDataChannel | null;
  send: (payload: unknown) => boolean;
  close: () => void;
}

interface CommonLinkCallbacks {
  onOpen: () => void;
  onMessage: (raw: string) => void;
  onDisconnect: (reason: string) => void;
  onDiag: (patch: Partial<PeerDiagnostics>) => void;
  onLog: (msg: string) => void;
}

const HEARTBEAT_INTERVAL_MS = 2500;
const HEARTBEAT_TIMEOUT_MS = 6500;
const DISCONNECTED_GRACE_MS = 3500;

function attachLifecycle(
  pc: RTCPeerConnection,
  getChannel: () => RTCDataChannel | null,
  cb: CommonLinkCallbacks,
): {
  bindChannel: (dc: RTCDataChannel) => void;
  cleanup: () => void;
} {
  let closedByUser = false;
  let disconnectFired = false;
  let lastPongAt = Date.now();
  let heartbeatTimer: number | null = null;
  let graceTimer: number | null = null;

  const fireDisconnect = (reason: string) => {
    if (closedByUser || disconnectFired) return;
    disconnectFired = true;
    clearTimers();
    cb.onLog(`连接断开: ${reason}`);
    cb.onDisconnect(reason);
  };

  const clearTimers = () => {
    if (heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (graceTimer !== null) {
      window.clearTimeout(graceTimer);
      graceTimer = null;
    }
  };

  const startHeartbeat = () => {
    if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
    lastPongAt = Date.now();
    heartbeatTimer = window.setInterval(() => {
      const dc = getChannel();
      if (!dc || dc.readyState !== 'open') return;
      if (Date.now() - lastPongAt > HEARTBEAT_TIMEOUT_MS) {
        fireDisconnect('heartbeat-timeout');
        return;
      }
      try {
        dc.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      } catch {
        fireDisconnect('heartbeat-send-error');
      }
    }, HEARTBEAT_INTERVAL_MS);
  };

  const bindChannel = (dc: RTCDataChannel) => {
    let opened = false;
    cb.onDiag({ dataChannelState: dc.readyState });
    const handleOpen = () => {
      if (closedByUser || opened) return;
      opened = true;
      disconnectFired = false;
      cb.onDiag({ dataChannelState: 'open' });
      cb.onLog(`DataChannel "${dc.label}" 已打开`);
      startHeartbeat();
      cb.onOpen();
    };
    dc.onopen = handleOpen;
    dc.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const parsed = JSON.parse(ev.data) as { type?: string; ts?: number };
        if (parsed.type === 'ping' && typeof parsed.ts === 'number') {
          if (dc.readyState === 'open') {
            dc.send(JSON.stringify({ type: 'pong', ts: parsed.ts }));
          }
          lastPongAt = Date.now();
          return;
        }
        if (parsed.type === 'pong' && typeof parsed.ts === 'number') {
          lastPongAt = Date.now();
          const rtt = Math.max(0, Date.now() - parsed.ts);
          cb.onDiag({ rttMs: rtt });
          return;
        }
      } catch {
        // Let caller handle JSON errors
      }
      lastPongAt = Date.now();
      cb.onMessage(ev.data);
    };
    dc.onclose = () => {
      cb.onDiag({ dataChannelState: 'closed' });
      fireDisconnect('datachannel-closed');
    };
    dc.onerror = () => {
      cb.onLog('DataChannel 出现错误');
    };
    // Chromium / Android Chrome may fire ondatachannel when readyState is already 'open'
    if (dc.readyState === 'open') {
      handleOpen();
    }
  };

  pc.addEventListener('icegatheringstatechange', () => {
    cb.onDiag({ iceGatheringState: pc.iceGatheringState });
  });

  pc.addEventListener('iceconnectionstatechange', () => {
    const state = pc.iceConnectionState;
    cb.onDiag({ iceConnectionState: state });
    cb.onLog(`ICE 状态 -> ${state}`);
    if (state === 'connected' || state === 'completed') {
      if (graceTimer !== null) {
        window.clearTimeout(graceTimer);
        graceTimer = null;
      }
    } else if (state === 'disconnected') {
      if (graceTimer === null) {
        graceTimer = window.setTimeout(() => {
          fireDisconnect('ice-disconnected-timeout');
        }, DISCONNECTED_GRACE_MS);
      }
    } else if (state === 'failed' || state === 'closed') {
      fireDisconnect(`ice-${state}`);
    }
  });

  pc.addEventListener('connectionstatechange', () => {
    const state = pc.connectionState;
    cb.onDiag({ connectionState: state });
    if (state === 'failed' || state === 'closed') {
      fireDisconnect(`pc-${state}`);
    }
  });

  // Stay attached for the full PeerConnection lifetime so late STUN 701 timeouts are captured
  const seenIceErrors = new Set<string>();
  const onLateIceError = (ev: Event) => {
    const iceErr = ev as RTCPeerConnectionIceErrorEvent;
    const msg = `${iceErr.errorCode ?? '?'} ${iceErr.errorText ?? 'ice-error'} (${iceErr.url ?? ''})`;
    if (!seenIceErrors.has(msg)) {
      seenIceErrors.add(msg);
      cb.onLog(`ICE 运行时错误: ${msg}`);
    }
  };
  pc.addEventListener('icecandidateerror', onLateIceError);

  const cleanup = () => {
    closedByUser = true;
    clearTimers();
    pc.removeEventListener('icecandidateerror', onLateIceError);
    try {
      getChannel()?.close();
    } catch {
      // ignore
    }
    try {
      pc.close();
    } catch {
      // ignore
    }
  };

  return { bindChannel, cleanup };
}

export async function createHostPeer(
  cb: CommonLinkCallbacks,
  iceServers: RTCIceServer[] = [],
): Promise<{
  handle: PeerLinkHandle;
  offer: SessionDescriptionPayload;
  summary: IceSummary;
  iceErrors: string[];
  gatheringState: string;
  elapsedMs: number;
}> {
  const pc = new RTCPeerConnection({ iceServers, iceCandidatePoolSize: 2 });
  // Must create DataChannel BEFORE createOffer()
  const dc = pc.createDataChannel('ink', { ordered: true });
  const lifecycle = attachLifecycle(pc, () => dc, cb);
  lifecycle.bindChannel(dc);
  const collector = attachCandidateCollector(pc, cb.onLog);

  const offerInit = await pc.createOffer();
  await pc.setLocalDescription(offerInit);
  const { sdp, summary, iceErrors, gatheringState, elapsedMs } =
    await collector.waitComplete(1500);
  cb.onDiag({ iceSummary: summary, iceGatheringState: gatheringState });
  cb.onLog(
    `Offer 已生成 (total=${summary.total}, host=${summary.host}, srflx=${summary.srflx}, mdns=${summary.mdns}, ${elapsedMs}ms${summary.timedOut ? ', timeout' : ''})`,
  );

  const handle: PeerLinkHandle = {
    pc,
    getChannel: () => dc,
    send: (payload: unknown) => {
      if (dc.readyState !== 'open') return false;
      try {
        dc.send(JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    },
    close: lifecycle.cleanup,
  };

  return { handle, offer: sdp, summary, iceErrors, gatheringState, elapsedMs };
}

export async function createPadPeer(
  remoteOffer: SessionDescriptionPayload,
  cb: CommonLinkCallbacks,
  iceServers: RTCIceServer[] = [],
): Promise<{
  handle: PeerLinkHandle;
  answer: SessionDescriptionPayload;
  summary: IceSummary;
  iceErrors: string[];
  gatheringState: string;
  elapsedMs: number;
}> {
  const pc = new RTCPeerConnection({ iceServers, iceCandidatePoolSize: 2 });
  let dc: RTCDataChannel | null = null;
  const lifecycle = attachLifecycle(pc, () => dc, cb);
  const collector = attachCandidateCollector(pc, cb.onLog);

  pc.ondatachannel = (ev) => {
    dc = ev.channel;
    lifecycle.bindChannel(dc);
  };

  const remoteSummary = summarizeCandidatesFromSdp(remoteOffer.sdp, false);
  cb.onLog(
    `收到远端 Offer (total=${remoteSummary.total}, host=${remoteSummary.host}, srflx=${remoteSummary.srflx}, mdns=${remoteSummary.mdns})`,
  );

  await pc.setRemoteDescription(remoteOffer);
  const answerInit = await pc.createAnswer();
  await pc.setLocalDescription(answerInit);
  const { sdp, summary, iceErrors, gatheringState, elapsedMs } =
    await collector.waitComplete(1500);
  cb.onDiag({ iceSummary: summary, iceGatheringState: gatheringState });
  cb.onLog(
    `Answer 已生成 (total=${summary.total}, host=${summary.host}, srflx=${summary.srflx}, mdns=${summary.mdns}, ${elapsedMs}ms${summary.timedOut ? ', timeout' : ''})`,
  );

  const handle: PeerLinkHandle = {
    pc,
    getChannel: () => dc,
    send: (payload: unknown) => {
      if (!dc || dc.readyState !== 'open') return false;
      try {
        dc.send(JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    },
    close: lifecycle.cleanup,
  };

  return { handle, answer: sdp, summary, iceErrors, gatheringState, elapsedMs };
}

export interface SelfTestProbeResult {
  name: string;
  iceServers: RTCIceServer[];
  gatheringState: string;
  elapsedMs: number;
  candidateCount: number;
  candidates: string[];
  sdpCandidateCount: number;
  iceErrors: string[];
  statsByType: Record<string, number>;
  localCandidatesFromStats: unknown[];
  transportsFromStats: unknown[];
  error?: string;
}

export interface WebRtcSelfTestReport {
  ua: string;
  isSecureContext: boolean;
  location: string;
  tests: SelfTestProbeResult[];
}

export async function runWebRtcSelfTest(
  lanStunUrl: string | null,
): Promise<WebRtcSelfTestReport> {
  const probes: Array<{
    name: string;
    iceServers: RTCIceServer[];
    withAudioTransceiver?: boolean;
  }> = [
    { name: 'offer_no_stun', iceServers: [] },
    {
      name: 'offer_lan_stun',
      iceServers: lanStunUrl ? [{ urls: [lanStunUrl] }] : [],
    },
    {
      name: 'offer_cf_stun',
      iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }],
    },
    {
      name: 'offer_audio_transceiver',
      iceServers: lanStunUrl ? [{ urls: [lanStunUrl] }] : [],
      withAudioTransceiver: true,
    },
  ];

  const tests: SelfTestProbeResult[] = [];

  for (const probe of probes) {
    const start = Date.now();
    const candidates: string[] = [];
    const iceErrors: string[] = [];
    let pc: RTCPeerConnection | null = null;
    try {
      pc = new RTCPeerConnection({ iceServers: probe.iceServers });
      pc.createDataChannel('t', { ordered: true });
      if (probe.withAudioTransceiver) {
        pc.addTransceiver('audio', { direction: 'recvonly' });
      }

      const donePromise = new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          resolve();
        };
        const timer = window.setTimeout(finish, 2500);
        pc!.onicecandidate = (ev) => {
          if (ev.candidate && ev.candidate.candidate) {
            candidates.push(ev.candidate.candidate);
          } else {
            finish();
          }
        };
        pc!.onicegatheringstatechange = () => {
          if (pc!.iceGatheringState === 'complete') finish();
        };
        pc!.onicecandidateerror = (ev) => {
          const ie = ev as RTCPeerConnectionIceErrorEvent;
          iceErrors.push(
            `${ie.errorCode ?? '?'} ${ie.errorText ?? 'ice-error'} (${ie.url ?? ''})`,
          );
        };
      });

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await donePromise;

      const sdp = pc.localDescription?.sdp ?? '';
      const sdpCandidateCount = sdp
        .split(/\r?\n/)
        .filter((l) => l.startsWith('a=candidate:')).length;

      const statsByType: Record<string, number> = {};
      const localCandidatesFromStats: unknown[] = [];
      const transportsFromStats: unknown[] = [];
      try {
        const stats = await pc.getStats();
        stats.forEach((report) => {
          const r = report as unknown as Record<string, unknown>;
          const type = String(r.type ?? 'unknown');
          statsByType[type] = (statsByType[type] ?? 0) + 1;
          if (type === 'local-candidate') {
            localCandidatesFromStats.push({
              ip: r.ip ?? r.address,
              port: r.port,
              protocol: r.protocol,
              candidateType: r.candidateType,
            });
          } else if (type === 'transport') {
            transportsFromStats.push({
              iceState: r.iceState,
              dtlsState: r.dtlsState,
            });
          }
        });
      } catch {
        // ignore getStats failure
      }

      tests.push({
        name: probe.name,
        iceServers: probe.iceServers,
        gatheringState: pc.iceGatheringState,
        elapsedMs: Date.now() - start,
        candidateCount: candidates.length,
        candidates,
        sdpCandidateCount,
        iceErrors,
        statsByType,
        localCandidatesFromStats,
        transportsFromStats,
      });
    } catch (err) {
      tests.push({
        name: probe.name,
        iceServers: probe.iceServers,
        gatheringState: pc?.iceGatheringState ?? 'error',
        elapsedMs: Date.now() - start,
        candidateCount: candidates.length,
        candidates,
        sdpCandidateCount: 0,
        iceErrors,
        statsByType: {},
        localCandidatesFromStats: [],
        transportsFromStats: [],
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      try {
        pc?.close();
      } catch {
        // ignore
      }
    }
  }

  return {
    ua: navigator.userAgent,
    isSecureContext: window.isSecureContext,
    location: window.location.href,
    tests,
  };
}
