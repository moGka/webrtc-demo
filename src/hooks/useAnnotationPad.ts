import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  claimAnnotationSession,
  claimAnnotationSessionByCode,
  fetchProtectedImageBlobUrl,
  getSessionOffer,
  putSessionAnswer,
} from '../api/client';
import {
  HostToPadMessageSchema,
  type ImageSize,
  type Overlay,
  type PadToHostMessage,
  type Point,
  type Stroke,
  type StrokeTool,
} from '../shared/ink/schema';
import {
  type PeerDiagnostics,
  type PeerLinkHandle,
  type PeerPhase,
  createEmptyDiagnostics,
  createPadPeer,
} from './usePeerLink';

const STORAGE_KEY = 'inkpad-session-v1';

interface StoredPadSession {
  apiBase: string;
  sessionId: string;
  padToken: string;
  offerVersion: number;
}

export interface PadContextInfo {
  contextSeq: number;
  submissionId: string;
  studentLabel: string;
  page: number;
  totalPages: number;
  imageUrl: string;
  imageSize: ImageSize;
  overlays: Overlay[];
  canPrev: boolean;
  canNext: boolean;
}

function readStoredSession(): StoredPadSession | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredPadSession;
    if (parsed.sessionId && parsed.padToken) return parsed;
    return null;
  } catch {
    return null;
  }
}

function saveStoredSession(s: StoredPadSession | null) {
  try {
    if (!s) {
      sessionStorage.removeItem(STORAGE_KEY);
    } else {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    }
  } catch {
    // ignore storage errors
  }
}

type ParsedPairingParams =
  | { kind: 'token'; sessionId: string; pairToken: string; apiBase: string }
  | { kind: 'code'; pairCode: string; apiBase: string };

function parsePairingParams(): ParsedPairingParams | null {
  const readFromParams = (params: URLSearchParams): ParsedPairingParams | null => {
    const s = params.get('s');
    const t = params.get('t');
    const api = params.get('api') ?? '';
    if (s && t) return { kind: 'token', sessionId: s, pairToken: t, apiBase: api };
    const code = params.get('code');
    if (code) return { kind: 'code', pairCode: code, apiBase: api };
    return null;
  };

  const fromSearch = readFromParams(new URLSearchParams(window.location.search));
  if (fromSearch) return fromSearch;

  // Also allow hash query format #/pad?s=...&t=... or #/pad?code=...
  const hashQ = window.location.hash.split('?')[1];
  if (hashQ) {
    return readFromParams(new URLSearchParams(hashQ));
  }
  return null;
}

export function useAnnotationPad() {
  const [phase, setPhase] = useState<PeerPhase>('idle');
  const [error, setError] = useState<string | null>(null);
  const [context, setContext] = useState<PadContextInfo | null>(null);
  const [imageObjectUrl, setImageObjectUrl] = useState<string | null>(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [committedStrokes, setCommittedStrokes] = useState<Stroke[]>([]);
  const [pendingCommitIds, setPendingCommitIds] = useState<string[]>([]);
  const [diag, setDiag] = useState<PeerDiagnostics>(createEmptyDiagnostics);
  const [apiBase, setApiBase] = useState<string>('');
  const [sessionId, setSessionId] = useState<string | null>(null);

  const peerRef = useRef<PeerLinkHandle | null>(null);
  const sessionRef = useRef<StoredPadSession | null>(null);
  const contextRef = useRef<PadContextInfo | null>(null);
  contextRef.current = context;
  const pendingCommitsRef = useRef<Map<string, { contextSeq: number; stroke: Stroke }>>(
    new Map(),
  );
  const pendingDeletesRef = useRef<
    Map<string, { id: string; submissionId: string; page: number }>
  >(new Map());
  const pollTimerRef = useRef<number | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const autoClaimedRef = useRef(false);
  const isAnsweringRef = useRef(false);

  const appendLog = useCallback((msg: string) => {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    setDiag((prev) => ({
      ...prev,
      logs: [`[${time}] ${msg}`, ...prev.logs].slice(0, 60),
    }));
  }, []);

  const patchDiag = useCallback((patch: Partial<PeerDiagnostics>) => {
    setDiag((prev) => ({ ...prev, ...patch }));
  }, []);

  const sendToHost = useCallback((msg: PadToHostMessage) => {
    return peerRef.current?.send(msg) ?? false;
  }, []);

  const syncPendingCount = useCallback(() => {
    setPendingCommitIds(Array.from(pendingCommitsRef.current.keys()));
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const flushPendingQueues = useCallback(() => {
    const dc = peerRef.current?.getChannel();
    if (!dc || dc.readyState !== 'open') return;
    for (const item of pendingCommitsRef.current.values()) {
      sendToHost({
        type: 'stroke:commit',
        contextSeq: item.contextSeq,
        stroke: item.stroke,
      });
    }
    for (const del of pendingDeletesRef.current.values()) {
      sendToHost({
        type: 'stroke:delete',
        id: del.id,
        submissionId: del.submissionId,
        page: del.page,
      });
    }
  }, [sendToHost]);

  const loadProtectedImage = useCallback(
    async (base: string, imageUrl: string, padToken: string) => {
      setImageLoading(true);
      try {
        const nextUrl = await fetchProtectedImageBlobUrl(base, imageUrl, padToken);
        if (objectUrlRef.current) {
          URL.revokeObjectURL(objectUrlRef.current);
        }
        objectUrlRef.current = nextUrl;
        setImageObjectUrl(nextUrl);
      } catch (err) {
        appendLog(err instanceof Error ? err.message : '底图拉取失败');
      } finally {
        setImageLoading(false);
      }
    },
    [appendLog],
  );

  const handleHostRawMessage = useCallback(
    (raw: string) => {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return;
      }
      const parsed = HostToPadMessageSchema.safeParse(json);
      if (!parsed.success) return;
      const msg = parsed.data;

      if (msg.type === 'hello') {
        appendLog(`已握手 Host (protocol v${msg.protocolVersion})`);
        return;
      }

      if (msg.type === 'context') {
        const prevCtx = contextRef.current;
        const nextCtx: PadContextInfo = {
          contextSeq: msg.contextSeq,
          submissionId: msg.submissionId,
          studentLabel: msg.studentLabel,
          page: msg.page,
          totalPages: msg.totalPages,
          imageUrl: msg.imageUrl,
          imageSize: msg.imageSize,
          overlays: msg.overlays,
          canPrev: msg.canPrev,
          canNext: msg.canNext,
        };
        contextRef.current = nextCtx;
        setContext(nextCtx);
        if (
          !prevCtx ||
          prevCtx.imageUrl !== msg.imageUrl ||
          prevCtx.submissionId !== msg.submissionId ||
          prevCtx.page !== msg.page
        ) {
          const sess = sessionRef.current;
          if (sess) {
            void loadProtectedImage(sess.apiBase, msg.imageUrl, sess.padToken);
          }
        }
        return;
      }

      if (msg.type === 'snapshot') {
        const ctx = contextRef.current;
        if (!ctx || msg.submissionId !== ctx.submissionId || msg.page !== ctx.page) {
          return;
        }
        // Merge server snapshot with local optimistic un-acked commits (minus pending deletes)
        const byId = new Map<string, Stroke>();
        for (const s of msg.strokes) {
          if (!pendingDeletesRef.current.has(s.id)) {
            byId.set(s.id, s);
          }
        }
        for (const pending of pendingCommitsRef.current.values()) {
          if (
            pending.stroke.submissionId === msg.submissionId &&
            pending.stroke.page === msg.page
          ) {
            byId.set(pending.stroke.id, pending.stroke);
          }
        }
        setCommittedStrokes(Array.from(byId.values()));
        return;
      }

      if (msg.type === 'stroke:ack') {
        pendingCommitsRef.current.delete(msg.id);
        syncPendingCount();
        return;
      }

      if (msg.type === 'stroke:reject') {
        pendingCommitsRef.current.delete(msg.id);
        syncPendingCount();
        appendLog(`笔画被拒绝: ${msg.reason}`);
        setCommittedStrokes((prev) => prev.filter((s) => s.id !== msg.id));
        return;
      }

      if (msg.type === 'stroke:removed') {
        pendingDeletesRef.current.delete(msg.id);
        pendingCommitsRef.current.delete(msg.id);
        syncPendingCount();
        const ctx = contextRef.current;
        if (ctx && msg.submissionId === ctx.submissionId && msg.page === ctx.page) {
          setCommittedStrokes((prev) => prev.filter((s) => s.id !== msg.id));
        }
      }
    },
    [appendLog, loadProtectedImage, syncPendingCount],
  );

  const pollOfferRef = useRef<() => void>(() => {});

  const answerOffer = useCallback(
    async (
      sess: StoredPadSession,
      version: number,
      offer: { type: 'offer' | 'answer'; sdp: string },
      iceServers: RTCIceServer[] = [],
    ) => {
      if (isAnsweringRef.current) return;
      isAnsweringRef.current = true;
      stopPolling();
      peerRef.current?.close();
      peerRef.current = null;
      setPhase('connecting');

      try {
        if (iceServers.length > 0) {
          appendLog(`使用局域网 STUN: ${JSON.stringify(iceServers[0].urls)}`);
        }
        const { handle, answer, summary, iceErrors, gatheringState, elapsedMs } =
          await createPadPeer(
            offer,
            {
              onOpen: () => {
                setPhase('connected');
                setError(null);
                peerRef.current?.send({ type: 'pad:ready' });
                flushPendingQueues();
              },
              onMessage: handleHostRawMessage,
              onDisconnect: (reason: string) => {
                appendLog(`准备重连 (${reason})`);
                setPhase('reconnecting');
                pollOfferRef.current();
              },
              onDiag: patchDiag,
              onLog: appendLog,
            },
            iceServers,
          );
        peerRef.current = handle;
        await putSessionAnswer(
          sess.apiBase,
          sess.sessionId,
          sess.padToken,
          version,
          answer,
          {
            ua: navigator.userAgent,
            isSecureContext: window.isSecureContext,
            candidateCount: summary.total,
            gatheringState,
            elapsedMs,
            timedOut: summary.timedOut,
            iceServers: iceServers.flatMap((s) =>
              Array.isArray(s.urls) ? s.urls : [s.urls],
            ),
            iceErrors,
          },
        );
        const updated: StoredPadSession = { ...sess, offerVersion: version };
        sessionRef.current = updated;
        saveStoredSession(updated);
        appendLog(`已回传 Answer (v${version})，等待直连建立…`);
      } catch (err) {
        if (err instanceof ApiError && err.status === 410) {
          setError('Web 端已结束会话');
          saveStoredSession(null);
          sessionRef.current = null;
          setPhase('closed');
        } else {
          appendLog(err instanceof Error ? err.message : '应答失败，继续轮询');
          setPhase('reconnecting');
          pollOfferRef.current();
        }
      } finally {
        isAnsweringRef.current = false;
      }
    },
    [appendLog, flushPendingQueues, handleHostRawMessage, patchDiag, stopPolling],
  );

  const startOfferPolling = useCallback(() => {
    stopPolling();
    pollTimerRef.current = window.setInterval(async () => {
      const sess = sessionRef.current;
      if (!sess || isAnsweringRef.current) return;
      try {
        const res = await getSessionOffer(
          sess.apiBase,
          sess.sessionId,
          sess.padToken,
          sess.offerVersion,
        );
        if (res.offer && res.version > sess.offerVersion) {
          appendLog(`发现新版 Offer v${res.version}，开始重连…`);
          await answerOffer(sess, res.version, res.offer, res.iceServers ?? []);
        }
      } catch (err) {
        if (err instanceof ApiError && (err.status === 404 || err.status === 410)) {
          stopPolling();
          saveStoredSession(null);
          sessionRef.current = null;
          setSessionId(null);
          setError('Web 端已结束本次会话');
          setPhase('closed');
        }
      }
    }, 1000);
  }, [answerOffer, appendLog, stopPolling]);

  pollOfferRef.current = startOfferPolling;

  const pairWithToken = useCallback(
    async (base: string, sessId: string, token: string) => {
      setError(null);
      setPhase('pairing');
      setApiBase(base);
      try {
        const claimed = await claimAnnotationSession(base, sessId, token);
        // Strip single-use pairToken from URL immediately so reload won't replay it
        try {
          window.history.replaceState({}, '', '/pad');
        } catch {
          // ignore
        }
        const sess: StoredPadSession = {
          apiBase: base,
          sessionId: claimed.sessionId,
          padToken: claimed.padToken,
          offerVersion: claimed.version,
        };
        sessionRef.current = sess;
        saveStoredSession(sess);
        setSessionId(claimed.sessionId);
        appendLog(`扫码配对成功 (session=${claimed.sessionId.slice(0, 10)}…)`);
        await answerOffer(
          sess,
          claimed.version,
          claimed.offer,
          claimed.iceServers ?? [],
        );
      } catch (err) {
        setPhase('idle');
        setError(err instanceof Error ? err.message : '配对失败');
      }
    },
    [answerOffer, appendLog],
  );

  const pairWithCode = useCallback(
    async (base: string, code: string) => {
      setError(null);
      setPhase('pairing');
      const normalizedBase = base.trim().replace(/\/+$/, '');
      setApiBase(normalizedBase);
      try {
        const claimed = await claimAnnotationSessionByCode(normalizedBase, code);
        try {
          window.history.replaceState({}, '', '/pad');
        } catch {
          // ignore
        }
        const sess: StoredPadSession = {
          apiBase: normalizedBase,
          sessionId: claimed.sessionId,
          padToken: claimed.padToken,
          offerVersion: claimed.version,
        };
        sessionRef.current = sess;
        saveStoredSession(sess);
        setSessionId(claimed.sessionId);
        appendLog(`配对码连接成功 (${code.toUpperCase()})`);
        await answerOffer(
          sess,
          claimed.version,
          claimed.offer,
          claimed.iceServers ?? [],
        );
      } catch (err) {
        setPhase('idle');
        setError(err instanceof Error ? err.message : '配对码无效或连接服务器失败');
      }
    },
    [answerOffer, appendLog],
  );

  const pairWithUrl = useCallback(
    async (rawUrl: string) => {
      try {
        const parsed = new URL(rawUrl.trim());
        const s = parsed.searchParams.get('s');
        const t = parsed.searchParams.get('t');
        const api = parsed.searchParams.get('api') ?? parsed.origin;
        if (!s || !t) {
          setError('链接缺少 s 或 t 配对参数');
          return;
        }
        await pairWithToken(api, s, t);
      } catch {
        setError('请输入完整的配对链接（如 http://192.168.x.x:5173/pad?s=...&t=...）');
      }
    },
    [pairWithToken],
  );

  const retryReconnect = useCallback(() => {
    const sess = sessionRef.current;
    if (!sess || isAnsweringRef.current) return;
    setError(null);
    setPhase('reconnecting');
    appendLog('手动重新拉取最新 Offer…');
    void (async () => {
      try {
        const res = await getSessionOffer(
          sess.apiBase,
          sess.sessionId,
          sess.padToken,
          0,
        );
        if (res.offer) {
          await answerOffer(sess, res.version, res.offer, res.iceServers ?? []);
        } else {
          startOfferPolling();
        }
      } catch (err) {
        if (err instanceof ApiError && (err.status === 404 || err.status === 410)) {
          saveStoredSession(null);
          sessionRef.current = null;
          setSessionId(null);
          setError('Web 端已结束本次会话，请重新扫码');
          setPhase('closed');
        } else {
          appendLog(err instanceof Error ? err.message : '拉取 Offer 失败');
          startOfferPolling();
        }
      }
    })();
  }, [answerOffer, appendLog, startOfferPolling]);

  const disconnect = useCallback(() => {
    stopPolling();
    peerRef.current?.close();
    peerRef.current = null;
    sessionRef.current = null;
    saveStoredSession(null);
    pendingCommitsRef.current.clear();
    pendingDeletesRef.current.clear();
    syncPendingCount();
    setSessionId(null);
    setContext(null);
    setCommittedStrokes([]);
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    setImageObjectUrl(null);
    setPhase('idle');
    setError(null);
  }, [stopPolling, syncPendingCount]);

  // Pen stroke callbacks
  const emitLive = useCallback(
    (payload: {
      id: string;
      tool: StrokeTool;
      color: string;
      width: number;
      points: Point[];
      seq: number;
    }) => {
      const ctx = contextRef.current;
      if (!ctx) return;
      sendToHost({
        type: 'stroke:live',
        contextSeq: ctx.contextSeq,
        submissionId: ctx.submissionId,
        page: ctx.page,
        ...payload,
      });
    },
    [sendToHost],
  );

  const commitStroke = useCallback(
    (stroke: Stroke) => {
      const ctx = contextRef.current;
      if (!ctx) return;
      // Optimistic local render
      setCommittedStrokes((prev) =>
        prev.some((s) => s.id === stroke.id) ? prev : [...prev, stroke],
      );
      pendingCommitsRef.current.set(stroke.id, {
        contextSeq: ctx.contextSeq,
        stroke,
      });
      syncPendingCount();
      sendToHost({
        type: 'stroke:commit',
        contextSeq: ctx.contextSeq,
        stroke,
      });
    },
    [sendToHost, syncPendingCount],
  );

  const deleteStroke = useCallback(
    (id: string) => {
      const ctx = contextRef.current;
      if (!ctx) return;
      setCommittedStrokes((prev) => prev.filter((s) => s.id !== id));
      pendingCommitsRef.current.delete(id);
      pendingDeletesRef.current.set(id, {
        id,
        submissionId: ctx.submissionId,
        page: ctx.page,
      });
      syncPendingCount();
      sendToHost({
        type: 'stroke:delete',
        id,
        submissionId: ctx.submissionId,
        page: ctx.page,
      });
    },
    [sendToHost, syncPendingCount],
  );

  const undoLast = useCallback(() => {
    setCommittedStrokes((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      const ctx = contextRef.current;
      if (ctx) {
        pendingCommitsRef.current.delete(last.id);
        pendingDeletesRef.current.set(last.id, {
          id: last.id,
          submissionId: ctx.submissionId,
          page: ctx.page,
        });
        syncPendingCount();
        sendToHost({
          type: 'stroke:delete',
          id: last.id,
          submissionId: ctx.submissionId,
          page: ctx.page,
        });
      }
      return prev.slice(0, -1);
    });
  }, [sendToHost, syncPendingCount]);

  const requestNav = useCallback(
    (direction: 'next' | 'prev') => {
      const ctx = contextRef.current;
      if (!ctx) return;
      sendToHost({
        type: 'nav:request',
        contextSeq: ctx.contextSeq,
        direction,
      });
    },
    [sendToHost],
  );

  // Auto-claim from QR URL or recover from sessionStorage on mount
  useEffect(() => {
    if (autoClaimedRef.current) return;
    autoClaimedRef.current = true;

    const params = parsePairingParams();
    if (params) {
      if (params.kind === 'token') {
        void pairWithToken(params.apiBase, params.sessionId, params.pairToken);
      } else {
        void pairWithCode(params.apiBase, params.pairCode);
      }
      return;
    }

    const stored = readStoredSession();
    if (stored) {
      sessionRef.current = stored;
      setApiBase(stored.apiBase);
      setSessionId(stored.sessionId);
      setPhase('reconnecting');
      appendLog('检测到历史会话，尝试拉取最新 Offer 重连…');
      // Try fetching latest offer (afterVersion=0 gets current version)
      void (async () => {
        try {
          const res = await getSessionOffer(
            stored.apiBase,
            stored.sessionId,
            stored.padToken,
            0,
          );
          if (res.offer) {
            await answerOffer(stored, res.version, res.offer, res.iceServers ?? []);
          } else {
            startOfferPolling();
          }
        } catch {
          saveStoredSession(null);
          sessionRef.current = null;
          setSessionId(null);
          setPhase('idle');
        }
      })();
    }
  }, [answerOffer, appendLog, pairWithCode, pairWithToken, startOfferPolling]);

  // Recover promptly when Android tablet wakes up or returns to foreground
  useEffect(() => {
    const checkForeground = () => {
      if (document.visibilityState !== 'visible') return;
      const sess = sessionRef.current;
      if (!sess) return;
      const dcState = peerRef.current?.getChannel()?.readyState;
      if (dcState !== 'open' && !isAnsweringRef.current) {
        appendLog('应用回到前台，检测连接已断开，开始轮询重连…');
        setPhase('reconnecting');
        startOfferPolling();
      }
    };
    document.addEventListener('visibilitychange', checkForeground);
    window.addEventListener('pageshow', checkForeground);
    return () => {
      document.removeEventListener('visibilitychange', checkForeground);
      window.removeEventListener('pageshow', checkForeground);
    };
  }, [appendLog, startOfferPolling]);

  useEffect(() => {
    return () => {
      stopPolling();
      peerRef.current?.close();
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
      }
    };
  }, [stopPolling]);

  return {
    phase,
    error,
    context,
    imageObjectUrl,
    imageLoading,
    committedStrokes,
    pendingCommitCount: pendingCommitIds.length,
    diag,
    apiBase,
    sessionId,
    pairWithCode,
    pairWithUrl,
    retryReconnect,
    disconnect,
    emitLive,
    commitStroke,
    deleteStroke,
    undoLast,
    requestNav,
  };
}
