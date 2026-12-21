import { useRef, useState } from 'react';
import { useAnnotationPad } from '../hooks/useAnnotationPad';
import { runWebRtcSelfTest, type WebRtcSelfTestReport } from '../hooks/usePeerLink';
import {
  type ActiveToolMode,
  InkViewport,
  type InkViewportHandle,
} from '../shared/ink/InkViewport';

const PHASE_LABELS: Record<string, string> = {
  idle: '未连接',
  pairing: '正在配对…',
  connecting: '正在直连…',
  connected: '已直连',
  reconnecting: '正在重连…',
  closed: '已断开',
};

const WIDTH_PRESETS = [
  { label: '细', value: 2.2 },
  { label: '中', value: 3.2 },
  { label: '粗', value: 5.2 },
];

interface PadPageProps {
  onBack: () => void;
}

export function PadPage({ onBack }: PadPageProps) {
  const pad = useAnnotationPad();
  const viewportRef = useRef<InkViewportHandle | null>(null);
  const [toolMode, setToolMode] = useState<ActiveToolMode>('pen');
  const [color, setColor] = useState('#dc2626');
  const [width, setWidth] = useState(3.2);
  const [penOnly, setPenOnly] = useState(false);
  const [penDetected, setPenDetected] = useState(false);
  const [showOverlays, setShowOverlays] = useState(true);
  const [showDiag, setShowDiag] = useState(false);

  // Manual pairing form state (ideal for uni-app <web-view> or browser without scanner)
  const [serverUrl, setServerUrl] = useState(() =>
    window.location.protocol.startsWith('http') && !window.location.hostname.includes('localhost')
      ? window.location.origin
      : 'http://10.0.1.44:5173',
  );
  const [pairCodeInput, setPairCodeInput] = useState('');
  const [pairUrlInput, setPairUrlInput] = useState('');
  const [selfTesting, setSelfTesting] = useState(false);
  const [selfTestReport, setSelfTestReport] = useState<WebRtcSelfTestReport | null>(null);
  const [selfTestStatus, setSelfTestStatus] = useState<string>('');

  const handleRunSelfTest = async () => {
    setSelfTesting(true);
    setSelfTestStatus('正在执行 4 项 WebRTC 探针…');
    try {
      const base = (pad.apiBase || (showPairingScreen ? serverUrl : '') || '').replace(/\/+$/, '');
      let lanStunUrl: string | null = null;
      try {
        const info = (await (await fetch(`${base}/api/server-info`)).json()) as {
          iceServers?: Array<{ urls: string | string[] }>;
        };
        const firstUrls = info.iceServers?.[0]?.urls;
        if (typeof firstUrls === 'string') lanStunUrl = firstUrls;
        else if (Array.isArray(firstUrls) && firstUrls[0]) lanStunUrl = firstUrls[0];
      } catch {
        // continue without LAN STUN info
      }
      const report = await runWebRtcSelfTest(lanStunUrl);
      setSelfTestReport(report);
      try {
        const uploadRes = await fetch(`${base}/api/debug/pad-selftest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(report),
        });
        setSelfTestStatus(uploadRes.ok ? '已完成并已上传至服务器' : `已完成（上传状态 ${uploadRes.status}）`);
      } catch {
        setSelfTestStatus('已完成（上传失败，请看下方结果）');
      }
    } finally {
      setSelfTesting(false);
    }
  };

  const showPairingScreen =
    pad.phase === 'idle' || (pad.phase === 'closed' && !pad.context);

  if (showPairingScreen) {
    return (
      <div className="pad-pair-shell">
        <div className="pad-pair-card">
          <div className="pad-pair-header">
            <button type="button" className="btn-ghost" onClick={onBack}>
              ← 首页
            </button>
            <span className="status-pill phase-idle">平板手写端</span>
          </div>

          <h1>连接 Web 主控端</h1>
          <p className="muted-sm">
            使用平板相机/浏览器或 uni-app 壳扫码可直接自动连接；也可手动输入局域网服务器地址和
            6 位配对码。
          </p>

          {pad.error && <div className="banner banner-danger">{pad.error}</div>}

          <form
            className="pair-form"
            onSubmit={(e) => {
              e.preventDefault();
              void pad.pairWithCode(serverUrl, pairCodeInput);
            }}
          >
            <label className="field-label">
              服务器地址
              <input
                type="url"
                className="text-input"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="http://192.168.x.x:5173"
                required
              />
            </label>
            <label className="field-label">
              6 位配对码
              <input
                type="text"
                className="text-input code-input"
                value={pairCodeInput}
                onChange={(e) => setPairCodeInput(e.target.value.toUpperCase())}
                placeholder="例如：AB3K9P"
                maxLength={6}
                required
              />
            </label>
            <button type="submit" className="btn-primary full">
              立即连接
            </button>
          </form>

          <div className="divider">或粘贴完整配对链接</div>

          <form
            className="pair-form"
            onSubmit={(e) => {
              e.preventDefault();
              void pad.pairWithUrl(pairUrlInput);
            }}
          >
            <input
              type="text"
              className="text-input"
              value={pairUrlInput}
              onChange={(e) => setPairUrlInput(e.target.value)}
              placeholder="http://.../pad?s=...&t=..."
            />
            <button type="submit" className="btn-outline full">
              通过链接连接
            </button>
          </form>

          <div className="diag-env muted-xs">
            <button
              type="button"
              className="btn-sm"
              disabled={selfTesting}
              onClick={() => void handleRunSelfTest()}
            >
              {selfTesting ? '自检中…' : 'WebRTC 自检'}
            </button>
            {selfTestStatus && <div>{selfTestStatus}</div>}
            {selfTestReport && (
              <div className="pad-waiting-logs">
                {selfTestReport.tests.map((t) => (
                  <div key={t.name}>
                    {t.name}: cands={t.candidateCount} (sdp={t.sdpCandidateCount}) ·{' '}
                    {t.gatheringState} · {t.elapsedMs}ms
                    {t.iceErrors.length ? ` · err=${t.iceErrors[0]}` : ''}
                    {t.error ? ` · exc=${t.error}` : ''}
                  </div>
                ))}
              </div>
            )}
            <div>UA: {navigator.userAgent.slice(0, 90)}…</div>
            <div>
              能力检测：RTCPeerConnection={' '}
              {typeof RTCPeerConnection === 'function' ? '✓' : '✗'} · PointerEvent={' '}
              {typeof PointerEvent === 'function' ? '✓' : '✗'} · SecureContext={' '}
              {window.isSecureContext ? '✓' : 'HTTP'}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pad-shell">
      {/* Compact top bar */}
      <header className="pad-topbar">
        <div className="pad-top-left">
          <span className={`status-pill phase-${pad.phase}`}>
            {PHASE_LABELS[pad.phase] ?? pad.phase}
            {pad.phase === 'connected' && pad.diag.rttMs !== null
              ? ` · ${pad.diag.rttMs}ms`
              : ''}
          </span>
          {pad.pendingCommitCount > 0 && (
            <span className="status-pill pending-pill">
              待确认 {pad.pendingCommitCount}
            </span>
          )}
          <span className="pad-context-label">
            {pad.context
              ? `${pad.context.studentLabel} · 第 ${pad.context.page}/${pad.context.totalPages} 页`
              : '等待 Web 端下发卷面…'}
          </span>
        </div>

        <div className="pad-top-right">
          <button
            type="button"
            className="btn-sm"
            disabled={!pad.context?.canPrev}
            onClick={() => pad.requestNav('prev')}
          >
            ← 上页
          </button>
          <button
            type="button"
            className="btn-sm"
            disabled={!pad.context?.canNext}
            onClick={() => pad.requestNav('next')}
          >
            下页 →
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => viewportRef.current?.fitWidth()}
          >
            按宽
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => viewportRef.current?.fitContain()}
          >
            整页
          </button>
          <button
            type="button"
            className={`btn-sm ${showOverlays ? 'active' : ''}`}
            onClick={() => setShowOverlays((v) => !v)}
          >
            {showOverlays ? '隐藏AI留痕' : '显示AI留痕'}
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => setShowDiag((v) => !v)}
          >
            诊断
          </button>
          <button
            type="button"
            className="btn-sm btn-danger-text"
            onClick={pad.disconnect}
          >
            断开
          </button>
        </div>
      </header>

      {pad.error && <div className="banner banner-warn">{pad.error}</div>}

      {/* Fullscreen Ink Viewport */}
      <div className="pad-canvas-wrap">
        {pad.context ? (
          <InkViewport
            ref={viewportRef}
            submissionId={pad.context.submissionId}
            page={pad.context.page}
            imageUrl={pad.imageObjectUrl}
            imageSize={pad.context.imageSize}
            overlays={pad.context.overlays}
            showOverlays={showOverlays}
            strokes={pad.committedStrokes}
            interactive={true}
            toolMode={toolMode}
            color={color}
            width={width}
            penOnly={penOnly}
            defaultFit="width"
            onPenDetected={() => {
              setPenDetected(true);
              setPenOnly(true);
            }}
            onLive={pad.emitLive}
            onCommit={pad.commitStroke}
            onDelete={pad.deleteStroke}
          />
        ) : (
          <div className="pad-waiting">
            <div className="pad-waiting-title">
              {PHASE_LABELS[pad.phase] ?? pad.phase}
            </div>
            <div className="muted-sm">连接建立后将自动同步当前试卷与批注…</div>
            <div className="pad-waiting-diag">
              <div className="pad-waiting-kv">
                ICE: <code>{pad.diag.iceConnectionState}</code> · PC:{' '}
                <code>{pad.diag.connectionState}</code> · DC:{' '}
                <code>{pad.diag.dataChannelState}</code>
              </div>
              {pad.diag.iceSummary && (
                <div className="pad-waiting-kv">
                  Candidates: total={pad.diag.iceSummary.total}, host=
                  {pad.diag.iceSummary.host}, srflx={pad.diag.iceSummary.srflx},
                  mdns={pad.diag.iceSummary.mdns}
                </div>
              )}
              {pad.diag.iceSummary?.total === 0 && (
                <div className="pad-waiting-kv" style={{ color: '#fbbf24' }}>
                  {window.isSecureContext
                    ? '提示：未收集到任何候选地址，请检查跨网段 UDP 是否被拦截或平板是否开启了 VPN/代理。'
                    : '提示：当前为非安全 HTTP 环境，建议电脑端改跑 pnpm dev:https 并扫 https:// 二维码重试。'}
                </div>
              )}
              {pad.diag.logs.length > 0 && (
                <div className="pad-waiting-logs">
                  {pad.diag.logs.slice(0, 6).map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                </div>
              )}
            </div>
            <div className="btn-row">
              <button
                type="button"
                className="btn-primary"
                onClick={pad.retryReconnect}
              >
                重新拉取连接
              </button>
              <button
                type="button"
                className="btn-outline"
                disabled={selfTesting}
                onClick={() => void handleRunSelfTest()}
              >
                {selfTesting ? '自检中…' : 'WebRTC 自检'}
              </button>
              <button
                type="button"
                className="btn-outline"
                onClick={pad.disconnect}
              >
                返回配对
              </button>
            </div>
            {(selfTestStatus || selfTestReport) && (
              <div className="pad-waiting-diag">
                {selfTestStatus && <div className="pad-waiting-kv">{selfTestStatus}</div>}
                {selfTestReport && (
                  <div className="pad-waiting-logs">
                    {selfTestReport.tests.map((t) => (
                      <div key={t.name}>
                        {t.name}: cands={t.candidateCount} (sdp={t.sdpCandidateCount}) ·{' '}
                        {t.gatheringState} · {t.elapsedMs}ms
                        {t.iceErrors.length ? ` · err=${t.iceErrors[0]}` : ''}
                        {t.error ? ` · exc=${t.error}` : ''}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {pad.imageLoading && <div className="pad-loading-chip">卷面拉取中…</div>}
      </div>

      {/* Floating bottom pen toolbar */}
      <div className="pad-dock">
        <button
          type="button"
          className={`dock-btn ${toolMode === 'pen' && color === '#dc2626' ? 'active' : ''}`}
          onClick={() => {
            setToolMode('pen');
            setColor('#dc2626');
          }}
        >
          <span className="dot" style={{ background: '#dc2626' }} />
          红笔
        </button>
        <button
          type="button"
          className={`dock-btn ${toolMode === 'pen' && color === '#2563eb' ? 'active' : ''}`}
          onClick={() => {
            setToolMode('pen');
            setColor('#2563eb');
          }}
        >
          <span className="dot" style={{ background: '#2563eb' }} />
          蓝笔
        </button>
        <button
          type="button"
          className={`dock-btn ${toolMode === 'highlighter' ? 'active' : ''}`}
          onClick={() => {
            setToolMode('highlighter');
            setColor('#facc15');
          }}
        >
          <span className="dot" style={{ background: '#facc15' }} />
          荧光笔
        </button>
        <button
          type="button"
          className={`dock-btn ${toolMode === 'eraser' ? 'active' : ''}`}
          onClick={() => setToolMode('eraser')}
        >
          橡皮
        </button>
        <button
          type="button"
          className={`dock-btn ${toolMode === 'pan' ? 'active' : ''}`}
          onClick={() => setToolMode('pan')}
        >
          拖动
        </button>

        <span className="dock-sep" />

        {WIDTH_PRESETS.map((p) => (
          <button
            key={p.label}
            type="button"
            className={`dock-btn dock-sm ${width === p.value ? 'active' : ''}`}
            onClick={() => setWidth(p.value)}
          >
            {p.label}
          </button>
        ))}

        <span className="dock-sep" />

        <button
          type="button"
          className={`dock-btn ${penOnly ? 'active-green' : ''}`}
          onClick={() => setPenOnly((v) => !v)}
          title="开启后仅触控笔可书写/擦除，单指手掌完全忽略，双指可缩放拖动"
        >
          {penOnly ? '仅笔防误触' : '触控/鼠标可画'}
          {penDetected ? ' ✓' : ''}
        </button>

        <button
          type="button"
          className="dock-btn"
          onClick={pad.undoLast}
          disabled={pad.committedStrokes.length === 0}
        >
          撤销
        </button>
      </div>

      {showDiag && (
        <div className="pad-diag-overlay">
          <div className="pad-diag-card">
            <div className="pad-diag-head">
              <strong>连接与环境诊断</strong>
              <button
                type="button"
                className="btn-sm"
                onClick={() => setShowDiag(false)}
              >
                关闭
              </button>
            </div>
            <ul className="diag-kv">
              <li>ICE Gathering: {pad.diag.iceGatheringState}</li>
              <li>ICE Connection: {pad.diag.iceConnectionState}</li>
              <li>PeerConnection: {pad.diag.connectionState}</li>
              <li>DataChannel: {pad.diag.dataChannelState}</li>
              <li>Pending ACK: {pad.pendingCommitCount}</li>
              <li>API Base: {pad.apiBase || window.location.origin}</li>
              <li>UA: {navigator.userAgent}</li>
            </ul>
            <div className="diag-logs">
              {pad.diag.logs.map((l, i) => (
                <div key={i}>{l}</div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
