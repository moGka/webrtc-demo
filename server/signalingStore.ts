import crypto from 'node:crypto';
import type {
  PageStrokes,
  SessionDescriptionPayload,
  SubmissionSummary,
} from '../src/shared/ink/schema';
import { EXAM_IMAGE_SIZE, EXAM_SUBMISSIONS } from './examAssets';

const DEFAULT_SESSION_TTL_MS = 10 * 60 * 1000; // 10 minutes
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class StoreError extends Error {
  status: number;
  code: string;
  extra?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    extra?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export interface PadClientDiag {
  ua?: string;
  isSecureContext?: boolean;
  candidateCount?: number;
  gatheringState?: string;
  elapsedMs?: number;
  timedOut?: boolean;
  iceServers?: string[];
  iceErrors?: string[];
}

interface SessionRecord {
  id: string;
  submissionId: string;
  hostIp: string | null;
  pairToken: string;
  pairCode: string;
  pairTokenUsed: boolean;
  padToken: string | null;
  version: number;
  offer: SessionDescriptionPayload;
  answer: SessionDescriptionPayload | null;
  answerVersion: number | null;
  padDiag: PadClientDiag | null;
  createdAt: number;
  expiresAt: number;
  closed: boolean;
}

interface AnnotationRecord {
  version: number;
  pages: PageStrokes[];
  updatedAt: number;
}

function randomToken(bytes = 18): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

function generatePairCode(length = 6): string {
  const buf = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[buf[i] % CODE_ALPHABET.length];
  }
  return out;
}

export class SignalingStore {
  private sessions = new Map<string, SessionRecord>();
  private codeIndex = new Map<string, string>();
  private padTokenIndex = new Map<string, string>();
  private annotations = new Map<string, AnnotationRecord>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options?: { ttlMs?: number; now?: () => number }) {
    this.ttlMs = options?.ttlMs ?? DEFAULT_SESSION_TTL_MS;
    this.now = options?.now ?? (() => Date.now());
    for (const sub of EXAM_SUBMISSIONS) {
      this.annotations.set(sub.id, {
        version: 1,
        pages: [],
        updatedAt: this.now(),
      });
    }
  }

  listSubmissions(): SubmissionSummary[] {
    return EXAM_SUBMISSIONS.map((sub) => {
      const rec = this.annotations.get(sub.id) ?? { version: 1, pages: [] };
      const overlaysByPage: Record<string, (typeof sub.pages)[number]['overlays']> = {};
      const imageUrls: string[] = [];
      for (const p of sub.pages) {
        overlaysByPage[String(p.page)] = p.overlays;
        imageUrls.push(`/api/submissions/${sub.id}/pages/${p.page}/image`);
      }
      return {
        id: sub.id,
        studentLabel: sub.studentLabel,
        examTitle: sub.examTitle,
        totalPages: sub.pages.length,
        imageSize: { ...EXAM_IMAGE_SIZE },
        version: rec.version,
        pages: rec.pages,
        overlaysByPage,
        imageUrls,
      };
    });
  }

  createSession(
    submissionId: string,
    offer: SessionDescriptionPayload,
    hostIp: string | null = null,
  ) {
    this.cleanupExpired();
    const id = `sess_${randomToken(9)}`;
    const pairToken = randomToken(16);
    let pairCode = generatePairCode(6);
    while (this.codeIndex.has(pairCode)) {
      pairCode = generatePairCode(6);
    }
    const createdAt = this.now();
    const expiresAt = createdAt + this.ttlMs;

    const record: SessionRecord = {
      id,
      submissionId,
      hostIp,
      pairToken,
      pairCode,
      pairTokenUsed: false,
      padToken: null,
      version: 1,
      offer,
      answer: null,
      answerVersion: null,
      padDiag: null,
      createdAt,
      expiresAt,
      closed: false,
    };
    this.sessions.set(id, record);
    this.codeIndex.set(pairCode, id);

    return {
      sessionId: id,
      pairToken,
      pairCode,
      version: 1,
      expiresAt,
    };
  }

  claimSession(sessionId: string, pairToken: string) {
    const session = this.getActiveSession(sessionId);
    if (session.pairToken !== pairToken) {
      throw new StoreError(401, 'INVALID_PAIR_TOKEN', '配对令牌无效');
    }
    return this.consumeClaim(session);
  }

  claimByCode(pairCode: string) {
    const normalized = pairCode.trim().toUpperCase();
    const sessionId = this.codeIndex.get(normalized);
    if (!sessionId) {
      throw new StoreError(404, 'CODE_NOT_FOUND', '配对码不存在或已过期');
    }
    const session = this.getActiveSession(sessionId);
    return this.consumeClaim(session);
  }

  private consumeClaim(session: SessionRecord) {
    if (session.pairTokenUsed) {
      throw new StoreError(409, 'ALREADY_CLAIMED', '该配对码/二维码已被使用，请在 Web 端重新生成');
    }
    session.pairTokenUsed = true;
    const padToken = `pad_${randomToken(20)}`;
    session.padToken = padToken;
    this.padTokenIndex.set(padToken, session.id);

    return {
      sessionId: session.id,
      padToken,
      version: session.version,
      offer: session.offer,
      hostIp: session.hostIp,
    };
  }

  putAnswer(
    sessionId: string,
    padToken: string,
    version: number,
    answer: SessionDescriptionPayload,
    padDiag: PadClientDiag | null = null,
  ) {
    const session = this.getActiveSession(sessionId);
    this.assertPadToken(session, padToken);
    if (version !== session.version) {
      throw new StoreError(
        409,
        'STALE_OFFER_VERSION',
        `Offer 版本已过期（当前 v${session.version}，提交 v${version}）`,
        { currentVersion: session.version },
      );
    }
    session.answer = answer;
    session.answerVersion = version;
    session.padDiag = padDiag;
    // Extend session TTL on active signaling
    session.expiresAt = this.now() + this.ttlMs;
    return { ok: true, version };
  }

  getAnswer(sessionId: string, version?: number) {
    const session = this.getActiveSession(sessionId);
    const targetVersion = version ?? session.version;
    const matches = session.answerVersion === targetVersion && session.answer !== null;
    return {
      version: session.version,
      claimed: session.pairTokenUsed,
      answer: matches ? session.answer : null,
      padDiag: matches ? session.padDiag : null,
    };
  }

  putOffer(
    sessionId: string,
    version: number,
    offer: SessionDescriptionPayload,
    hostIp: string | null = null,
  ) {
    const session = this.getActiveSession(sessionId);
    if (version !== session.version + 1) {
      throw new StoreError(
        409,
        'INVALID_OFFER_VERSION',
        `期望 offer version=${session.version + 1}，实际收到 ${version}`,
        { currentVersion: session.version },
      );
    }
    session.version = version;
    session.offer = offer;
    if (hostIp !== null) {
      session.hostIp = hostIp;
    }
    session.answer = null;
    session.answerVersion = null;
    session.expiresAt = this.now() + this.ttlMs;
    return { ok: true, version };
  }

  getOffer(sessionId: string, padToken: string, afterVersion: number) {
    const session = this.getActiveSession(sessionId);
    this.assertPadToken(session, padToken);
    return {
      version: session.version,
      offer: session.version > afterVersion ? session.offer : null,
      hostIp: session.hostIp,
    };
  }

  deleteSession(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (!session) return { ok: true };
    session.closed = true;
    this.codeIndex.delete(session.pairCode);
    if (session.padToken) {
      this.padTokenIndex.delete(session.padToken);
    }
    return { ok: true };
  }

  verifyPadToken(padToken: string): boolean {
    if (!padToken) return false;
    const sessionId = this.padTokenIndex.get(padToken);
    if (!sessionId) return false;
    const session = this.sessions.get(sessionId);
    if (!session || session.closed) return false;
    if (this.now() > session.expiresAt) return false;
    return true;
  }

  saveAnnotations(submissionId: string, version: number, pages: PageStrokes[]) {
    const current = this.annotations.get(submissionId);
    if (!current) {
      throw new StoreError(404, 'SUBMISSION_NOT_FOUND', `未找到试卷 ${submissionId}`);
    }
    if (version !== current.version) {
      throw new StoreError(
        409,
        'VERSION_CONFLICT',
        `保存冲突：服务器版本 v${current.version}，本地基于 v${version}`,
        { currentVersion: current.version },
      );
    }
    const nextVersion = current.version + 1;
    const updatedAt = this.now();
    this.annotations.set(submissionId, {
      version: nextVersion,
      pages,
      updatedAt,
    });
    return { submissionId, version: nextVersion, updatedAt };
  }

  private getActiveSession(sessionId: string): SessionRecord {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new StoreError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }
    if (session.closed) {
      throw new StoreError(410, 'SESSION_CLOSED', '会话已结束');
    }
    if (this.now() > session.expiresAt) {
      session.closed = true;
      throw new StoreError(410, 'SESSION_EXPIRED', '会话已过期，请重新扫码');
    }
    return session;
  }

  private assertPadToken(session: SessionRecord, padToken: string) {
    if (!padToken || session.padToken !== padToken) {
      throw new StoreError(401, 'INVALID_PAD_TOKEN', '平板凭证无效或已失效');
    }
  }

  private cleanupExpired() {
    const t = this.now();
    for (const [id, s] of this.sessions.entries()) {
      if (t > s.expiresAt + 5 * 60 * 1000) {
        this.codeIndex.delete(s.pairCode);
        if (s.padToken) this.padTokenIndex.delete(s.padToken);
        this.sessions.delete(id);
      }
    }
  }
}
