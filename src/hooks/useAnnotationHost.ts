import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  type ServerInfo,
  createAnnotationSession,
  deleteAnnotationSession,
  fetchServerInfo,
  fetchSubmissions,
  getSessionAnswer,
  putSessionOffer,
  saveSubmissionAnnotations,
} from '../api/client';
import {
  type HostInkState,
  createInitialHostInkState,
  getPageStrokes,
  reduceHostInk,
} from '../shared/ink/protocolReducer';
import {
  type HostToPadMessage,
  type PageStrokes,
  PROTOCOL_VERSION,
  PadToHostMessageSchema,
  type Stroke,
  type SubmissionSummary,
} from '../shared/ink/schema';
import {
  type PeerDiagnostics,
  type PeerLinkHandle,
  type PeerPhase,
  createEmptyDiagnostics,
  createHostPeer,
  summarizeCandidatesFromSdp,
} from './usePeerLink';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'conflict' | 'error';

export function useAnnotationHost() {
  const [submissions, setSubmissions] = useState<SubmissionSummary[]>([]);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [inkState, setInkState] = useState<HostInkState>(() =>
    createInitialHostInkState('sub-001', 1),
  );
  const [phase, setPhase] = useState<PeerPhase>('idle');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [pairToken, setPairToken] = useState<string | null>(null);
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [offerVersion, setOfferVersion] = useState<number>(0);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [diag, setDiag] = useState<PeerDiagnostics>(createEmptyDiagnostics);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const serverInfoRef = useRef<ServerInfo | null>(null);
  serverInfoRef.current = serverInfo;
  const inkStateRef = useRef(inkState);
  inkStateRef.current = inkState;
  const submissionsRef = useRef(submissions);
  submissionsRef.current = submissions;
  const peerRef = useRef<PeerLinkHandle | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  sessionIdRef.current = sessionId;
  const offerVersionRef = useRef<number>(0);
  offerVersionRef.current = offerVersion;
  const phaseRef = useRef<PeerPhase>('idle');
  phaseRef.current = phase;
  const pollTimerRef = useRef<number | null>(null);
  const saveTimersRef = useRef<Map<string, number>>(new Map());
  const versionsRef = useRef<Map<string, number>>(new Map());
  const isReconnectingRef = useRef(false);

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

  const sendToPad = useCallback((msg: HostToPadMessage) => {
    return peerRef.current?.send(msg) ?? false;
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const buildPagesPayload = useCallback((state: HostInkState, submissionId: string): PageStrokes[] => {
    const map = state.strokesBySubmission[submissionId] ?? {};
    return Object.entries(map)
      .map(([page, strokes]) => ({ page: Number(page), strokes }))
      .sort((a, b) => a.page - b.page);
  }, []);

  const flushSaveSubmission = useCallback(
    async (submissionId: string, keepalive = false) => {
      const existingTimer = saveTimersRef.current.get(submissionId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        saveTimersRef.current.delete(submissionId);
      }
      const version = versionsRef.current.get(submissionId) ?? 1;
      const pages = buildPagesPayload(inkStateRef.current, submissionId);
      setSaveStatus('saving');
      setSaveError(null);
      try {
        const res = await saveSubmissionAnnotations(
          '',
          submissionId,
          version,
          pages,
          keepalive,
        );
        versionsRef.current.set(submissionId, res.version);
        setSubmissions((prev) =>
          prev.map((s) =>
            s.id === submissionId ? { ...s, version: res.version, pages } : s,
          ),
        );
        setInkState((prev) => reduceHostInk(prev, { type: 'MARK_SAVED', submissionId }).state);
        setLastSavedAt(res.updatedAt);
        setSaveStatus('saved');
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setSaveStatus('conflict');
          setSaveError(err.message);
        } else {
          setSaveStatus('error');
          setSaveError(err instanceof Error ? err.message : '自动保存失败');
        }
      }
    },
    [buildPagesPayload],
  );

  const scheduleSave = useCallback(
    (submissionId: string) => {
      const existingTimer = saveTimersRef.current.get(submissionId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      const timer = window.setTimeout(() => {
        void flushSaveSubmission(submissionId);
      }, 600);
      saveTimersRef.current.set(submissionId, timer);
    },
    [flushSaveSubmission],
  );

  const buildNavMeta = useCallback(
    (submissionId: string, page: number) => {
      const list = submissionsRef.current;
      const subIdx = list.findIndex((s) => s.id === submissionId);
      const sub = list[subIdx];
      if (!sub) return { canPrev: false, canNext: false, sub: null };
      const canPrev = page > 1 || subIdx > 0;
      const canNext = page < sub.totalPages || (subIdx >= 0 && subIdx < list.length - 1);
      return { canPrev, canNext, sub };
    },
    [],
  );

  const sendContextAndSnapshot = useCallback(
    (targetState: HostInkState) => {
      const { canPrev, canNext, sub } = buildNavMeta(
        targetState.submissionId,
        targetState.page,
      );
      if (!sub) return;
      const imageUrl =
        sub.imageUrls[targetState.page - 1] ??
        `/api/submissions/${sub.id}/pages/${targetState.page}/image`;
      const overlays = sub.overlaysByPage[String(targetState.page)] ?? [];
      sendToPad({
        type: 'context',
        contextSeq: targetState.contextSeq,
        submissionId: targetState.submissionId,
        studentLabel: sub.studentLabel,
        page: targetState.page,
        totalPages: sub.totalPages,
        imageUrl,
        imageSize: sub.imageSize,
        overlays,
        canPrev,
        canNext,
      });
      sendToPad({
        type: 'snapshot',
        contextSeq: targetState.contextSeq,
        submissionId: targetState.submissionId,
        page: targetState.page,
        strokes: getPageStrokes(targetState, targetState.submissionId, targetState.page),
      });
    },
    [buildNavMeta, sendToPad],
  );

  const selectContext = useCallback(
    (nextSubmissionId: string, nextPage: number) => {
      const prevSubId = inkStateRef.current.submissionId;
      // Flush pending draft before switching students!
      if (prevSubId !== nextSubmissionId && saveTimersRef.current.has(prevSubId)) {
        void flushSaveSubmission(prevSubId);
      }
      const res = reduceHostInk(inkStateRef.current, {
        type: 'SET_CONTEXT',
        submissionId: nextSubmissionId,
        page: nextPage,
      });
      inkStateRef.current = res.state;
      setInkState(res.state);
      sendContextAndSnapshot(res.state);
    },
    [flushSaveSubmission, sendContextAndSnapshot],
  );

  const stepPage = useCallback(
    (direction: 'next' | 'prev') => {
      const list = submissionsRef.current;
      const current = inkStateRef.current;
      const idx = list.findIndex((s) => s.id === current.submissionId);
      if (idx < 0) return;
      const sub = list[idx];
      if (direction === 'next') {
        if (current.page < sub.totalPages) {
          selectContext(sub.id, current.page + 1);
        } else if (idx < list.length - 1) {
          selectContext(list[idx + 1].id, 1);
        }
      } else {
        if (current.page > 1) {
          selectContext(sub.id, current.page - 1);
        } else if (idx > 0) {
          const prevSub = list[idx - 1];
          selectContext(prevSub.id, prevSub.totalPages);
        }
      }
    },
    [selectContext],
  );

  const stepPageRef = useRef(stepPage);
  stepPageRef.current = stepPage;

  const handlePadRawMessage = useCallback(
    (raw: string) => {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return;
      }
      const parsed = PadToHostMessageSchema.safeParse(json);
      if (!parsed.success) {
        appendLog(`忽略无效消息: ${parsed.error.issues[0]?.message ?? 'schema'}`);
        return;
      }
      if (parsed.data.type === 'pad:ready') {
        appendLog('收到平板 pad:ready，同步当前卷面与批注');
        sendToPad({
          type: 'hello',
          protocolVersion: PROTOCOL_VERSION,
          role: 'host',
        });
        sendContextAndSnapshot(inkStateRef.current);
        return;
      }
      const res = reduceHostInk(inkStateRef.current, {
        type: 'PAD_MESSAGE',
        message: parsed.data,
      });
      inkStateRef.current = res.state;
      setInkState(res.state);

      for (const eff of res.effects) {
        if (eff.type === 'ACK_STROKE') {
          sendToPad({
            type: 'stroke:ack',
            id: eff.id,
            submissionId: eff.submissionId,
            page: eff.page,
          });
        } else if (eff.type === 'REJECT_STROKE') {
          sendToPad({ type: 'stroke:reject', id: eff.id, reason: eff.reason });
        } else if (eff.type === 'BROADCAST_REMOVED') {
          sendToPad({
            type: 'stroke:removed',
            id: eff.id,
            submissionId: eff.submissionId,
            page: eff.page,
          });
        } else if (eff.type === 'SCHEDULE_SAVE') {
          scheduleSave(eff.submissionId);
        } else if (eff.type === 'NAV_REQUEST') {
          stepPageRef.current(eff.direction);
        }
      }
    },
    [appendLog, scheduleSave, sendToPad],
  );

  const pollAnswerLoop = useCallback(
    (sessId: string, version: number) => {
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!sessionIdRef.current || sessionIdRef.current !== sessId) {
          stopPolling();
          return;
        }
        try {
          const res = await getSessionAnswer('', sessId, version);
          if (res.answer && peerRef.current) {
            stopPolling();
            const ansSummary = summarizeCandidatesFromSdp(res.answer.sdp, false);
            appendLog(
              `收到平板 Answer v${version} (total=${ansSummary.total}, host=${ansSummary.host}, srflx=${ansSummary.srflx}, mdns=${ansSummary.mdns})，正在建立直连…`,
            );
            if (res.padDiag) {
              appendLog(
                `平板环境: secure=${res.padDiag.isSecureContext ?? '?'}, cands=${res.padDiag.candidateCount ?? '?'}, gather=${res.padDiag.gatheringState ?? '?'}, ${res.padDiag.elapsedMs ?? '?'}ms${res.padDiag.timedOut ? ', timeout' : ''}, ua=${(res.padDiag.ua ?? '').slice(0, 60)}`,
              );
              if (res.padDiag.iceServers?.length) {
                appendLog(`平板 STUN: ${res.padDiag.iceServers.join(', ')}`);
              }
              if (res.padDiag.iceErrors?.length) {
                appendLog(`平板 ICE 错误: ${res.padDiag.iceErrors.join(' | ')}`);
              }
            }
            setPhase('connecting');
            await peerRef.current.pc.setRemoteDescription(res.answer);
          }
        } catch (err) {
          if (err instanceof ApiError && (err.status === 404 || err.status === 410)) {
            stopPolling();
            setSessionError(err.message);
            setPhase('closed');
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            appendLog(`信令/Answer 应用异常: ${msg}`);
            setSessionError(`连接建立异常: ${msg}`);
          }
        }
      }, 1000);
    },
    [appendLog, stopPolling],
  );

  const reconnectRef = useRef<() => void>(() => {});

  const createPeerCallbacks = useCallback(
    () => ({
      onOpen: () => {
        isReconnectingRef.current = false;
        setPhase('connected');
        setSessionError(null);
        sendToPad({
          type: 'hello',
          protocolVersion: PROTOCOL_VERSION,
          role: 'host',
        });
        sendContextAndSnapshot(inkStateRef.current);
      },
      onMessage: handlePadRawMessage,
      onDisconnect: (reason: string) => {
        if (!sessionIdRef.current || phaseRef.current === 'closed') return;
        appendLog(`尝试自动重连 (${reason})`);
        reconnectRef.current();
      },
      onDiag: patchDiag,
      onLog: appendLog,
    }),
    [appendLog, handlePadRawMessage, patchDiag, sendContextAndSnapshot, sendToPad],
  );

  const publishReconnectOffer = useCallback(async () => {
    const sessId = sessionIdRef.current;
    if (!sessId || isReconnectingRef.current) return;
    isReconnectingRef.current = true;
    stopPolling();
    peerRef.current?.close();
    peerRef.current = null;
    setPhase('reconnecting');

    try {
      const nextVersion = offerVersionRef.current + 1;
      const { handle, offer } = await createHostPeer(
        createPeerCallbacks(),
        serverInfoRef.current?.iceServers ?? [],
      );
      peerRef.current = handle;
      await putSessionOffer('', sessId, nextVersion, offer);
      setOfferVersion(nextVersion);
      offerVersionRef.current = nextVersion;
      appendLog(`已发布重连 Offer v${nextVersion}，等待平板应答…`);
      pollAnswerLoop(sessId, nextVersion);
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : '重连失败');
      isReconnectingRef.current = false;
      setPhase('closed');
    }
  }, [appendLog, createPeerCallbacks, pollAnswerLoop, stopPolling]);

  reconnectRef.current = () => {
    void publishReconnectOffer();
  };

  const startPairing = useCallback(async () => {
    setSessionError(null);
    stopPolling();
    peerRef.current?.close();
    peerRef.current = null;
    isReconnectingRef.current = false;

    if (sessionIdRef.current) {
      void deleteAnnotationSession('', sessionIdRef.current);
      setSessionId(null);
      sessionIdRef.current = null;
    }

    setPhase('pairing');
    try {
      const iceServers = serverInfoRef.current?.iceServers ?? [];
      if (iceServers.length > 0) {
        appendLog(`使用局域网 STUN: ${JSON.stringify(iceServers[0].urls)}`);
      }
      const { handle, offer } = await createHostPeer(createPeerCallbacks(), iceServers);
      peerRef.current = handle;
      const created = await createAnnotationSession(
        '',
        inkStateRef.current.submissionId,
        offer,
      );
      setSessionId(created.sessionId);
      sessionIdRef.current = created.sessionId;
      setPairToken(created.pairToken);
      setPairCode(created.pairCode);
      setOfferVersion(created.version);
      offerVersionRef.current = created.version;
      appendLog(`配对会话已创建: ${created.pairCode}`);
      pollAnswerLoop(created.sessionId, created.version);
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : '创建会话失败');
      setPhase('idle');
    }
  }, [appendLog, createPeerCallbacks, pollAnswerLoop, stopPolling]);

  const closeSession = useCallback(() => {
    stopPolling();
    const sessId = sessionIdRef.current;
    peerRef.current?.close();
    peerRef.current = null;
    setSessionId(null);
    sessionIdRef.current = null;
    setPairToken(null);
    setPairCode(null);
    setPhase('idle');
    if (sessId) {
      void deleteAnnotationSession('', sessId);
    }
  }, [stopPolling]);

  const hostAddStroke = useCallback(
    (stroke: Stroke) => {
      const res = reduceHostInk(inkStateRef.current, {
        type: 'HOST_ADD_STROKE',
        stroke,
      });
      inkStateRef.current = res.state;
      setInkState(res.state);
      // Push updated snapshot so pad stays in sync when host also draws
      sendContextAndSnapshot(res.state);
      for (const eff of res.effects) {
        if (eff.type === 'SCHEDULE_SAVE') scheduleSave(eff.submissionId);
      }
    },
    [scheduleSave, sendContextAndSnapshot],
  );

  const hostUndo = useCallback(() => {
    const res = reduceHostInk(inkStateRef.current, { type: 'HOST_UNDO' });
    inkStateRef.current = res.state;
    setInkState(res.state);
    for (const eff of res.effects) {
      if (eff.type === 'BROADCAST_REMOVED') {
        sendToPad({
          type: 'stroke:removed',
          id: eff.id,
          submissionId: eff.submissionId,
          page: eff.page,
        });
      } else if (eff.type === 'SCHEDULE_SAVE') {
        scheduleSave(eff.submissionId);
      }
    }
  }, [scheduleSave, sendToPad]);

  const hostClearPage = useCallback(() => {
    const res = reduceHostInk(inkStateRef.current, { type: 'HOST_CLEAR_PAGE' });
    inkStateRef.current = res.state;
    setInkState(res.state);
    for (const eff of res.effects) {
      if (eff.type === 'BROADCAST_REMOVED') {
        sendToPad({
          type: 'stroke:removed',
          id: eff.id,
          submissionId: eff.submissionId,
          page: eff.page,
        });
      } else if (eff.type === 'SCHEDULE_SAVE') {
        scheduleSave(eff.submissionId);
      }
    }
  }, [scheduleSave, sendToPad]);

  const reloadSubmissions = useCallback(async () => {
    const [{ submissions: subs }, info] = await Promise.all([
      fetchSubmissions(''),
      fetchServerInfo(''),
    ]);
    setSubmissions(subs);
    submissionsRef.current = subs;
    setServerInfo(info);
    for (const s of subs) {
      versionsRef.current.set(s.id, s.version);
    }
    const initRes = reduceHostInk(inkStateRef.current, {
      type: 'INIT_SUBMISSIONS',
      submissions: subs,
    });
    inkStateRef.current = initRes.state;
    setInkState(initRes.state);
    setSaveStatus('idle');
    setSaveError(null);
  }, []);

  useEffect(() => {
    void reloadSubmissions().catch((err) => {
      setSessionError(err instanceof Error ? err.message : '加载试卷列表失败');
    });

    const onPageHide = () => {
      // Flush dirty saves and best-effort delete session
      for (const subId of saveTimersRef.current.keys()) {
        void flushSaveSubmission(subId, true);
      }
      if (sessionIdRef.current) {
        void deleteAnnotationSession('', sessionIdRef.current, true);
      }
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      stopPolling();
      peerRef.current?.close();
      for (const timer of saveTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      saveTimersRef.current.clear();
    };
  }, [flushSaveSubmission, reloadSubmissions, stopPolling]);

  const currentSubmission =
    submissions.find((s) => s.id === inkState.submissionId) ?? null;
  const currentStrokes = getPageStrokes(
    inkState,
    inkState.submissionId,
    inkState.page,
  );
  const currentLiveStrokes = Object.values(inkState.liveStrokes);
  const currentImageUrl =
    currentSubmission?.imageUrls[inkState.page - 1] ?? null;
  const currentOverlays =
    currentSubmission?.overlaysByPage[String(inkState.page)] ?? [];
  const navMeta = buildNavMeta(inkState.submissionId, inkState.page);

  return {
    submissions,
    currentSubmission,
    currentImageUrl,
    currentOverlays,
    currentStrokes,
    currentLiveStrokes,
    submissionId: inkState.submissionId,
    page: inkState.page,
    canPrev: navMeta.canPrev,
    canNext: navMeta.canNext,
    lastEvent: inkState.lastEvent,
    serverInfo,
    phase,
    sessionId,
    pairToken,
    pairCode,
    offerVersion,
    saveStatus,
    saveError,
    lastSavedAt,
    sessionError,
    diag,
    startPairing,
    closeSession,
    selectContext,
    stepPage,
    hostAddStroke,
    hostUndo,
    hostClearPage,
    reloadSubmissions,
    flushCurrentSave: () => flushSaveSubmission(inkState.submissionId),
  };
}
