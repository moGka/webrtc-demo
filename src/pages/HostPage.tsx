import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { useAnnotationHost } from '../hooks/useAnnotationHost';
import {
  type ActiveToolMode,
  InkViewport,
  type InkViewportHandle,
} from '../shared/ink/InkViewport';

const PHASE_LABELS: Record<string, string> = {
  idle: '未配对',
  pairing: '等待平板扫码…',
  connecting: '正在建立 P2P 直连…',
  connected: '已直连',
  reconnecting: '正在重连…',
  closed: '会话已结束',
};

const SAVE_LABELS: Record<string, string> = {
  idle: '就绪',
  saving: '保存中…',
  saved: '已自动保存',
  conflict: '版本冲突 (409)',
  error: '保存失败',
};

interface HostPageProps {
  onBack: () => void;
}

export function HostPage({ onBack }: HostPageProps) {
  const host = useAnnotationHost();
  const viewportRef = useRef<InkViewportHandle | null>(null);
  const [selectedOrigin, setSelectedOrigin] = useState<string>('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [showOverlays, setShowOverlays] = useState(true);
  const [showDiag, setShowDiag] = useState(false);
  const [hostDrawEnabled, setHostDrawEnabled] = useState(false);
  const [hostTool, setHostTool] = useState<ActiveToolMode>('pen');

  // Prefer LAN URL for real Android tablet QR code by default
  useEffect(() => {
    if (selectedOrigin || !host.serverInfo) return;
    setSelectedOrigin(
      host.serverInfo.lanUrls[0] ?? window.location.origin,
    );
  }, [host.serverInfo, selectedOrigin]);

  const originOptions = useMemo(() => {
    const list: { label: string; value: string }[] = [];
    if (host.serverInfo) {
      for (const u of host.serverInfo.lanUrls) {
        list.push({ label: `局域网 ${u}`, value: u });
      }
      list.push({
        label: `本机 ${window.location.origin}`,
        value: window.location.origin,
      });
    } else {
      list.push({
        label: `当前 ${window.location.origin}`,
        value: window.location.origin,
      });
    }
    return list;
  }, [host.serverInfo]);

  const pairingUrl = useMemo(() => {
    if (!host.sessionId || !host.pairToken) return '';
    const base = selectedOrigin || window.location.origin;
    return `${base}/pad?s=${encodeURIComponent(host.sessionId)}&t=${encodeURIComponent(host.pairToken)}&api=${encodeURIComponent(base)}`;
  }, [host.sessionId, host.pairToken, selectedOrigin]);

  const localPadUrl = useMemo(() => {
    if (!host.sessionId || !host.pairToken) return '';
    return `${window.location.origin}/pad?s=${encodeURIComponent(host.sessionId)}&t=${encodeURIComponent(host.pairToken)}`;
  }, [host.sessionId, host.pairToken]);

  useEffect(() => {
    if (!pairingUrl) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(pairingUrl, { width: 220, margin: 1 }).then((url) => {
      if (!cancelled) setQrDataUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [pairingUrl]);

  const copyText = (text: string) => {
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => undefined);
  };

  return (
    <div className="host-layout">
      {/* Top toolbar */}
      <header className="host-header">
        <div className="header-left">
          <button type="button" className="btn-ghost" onClick={onBack}>
            ← 首页
          </button>
          <span className="brand-title">Web 复核主控端</span>
          <span className={`status-pill phase-${host.phase}`}>
            {PHASE_LABELS[host.phase] ?? host.phase}
            {host.phase === 'connected' && host.diag.rttMs !== null
              ? ` · ${host.diag.rttMs}ms`
              : ''}
          </span>
          <span className={`status-pill save-${host.saveStatus}`}>
            {SAVE_LABELS[host.saveStatus]}
            {host.currentSubmission ? ` (v${host.currentSubmission.version})` : ''}
          </span>
        </div>

        <div className="header-right">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setShowOverlays((v) => !v)}
          >
            {showOverlays ? '隐藏 AI 批阅框' : '显示 AI 批阅框'}
          </button>
          <button
            type="button"
            className={`btn-ghost ${hostDrawEnabled ? 'active' : ''}`}
            onClick={() => {
              setHostDrawEnabled((v) => !v);
              setHostTool('pen');
            }}
          >
            {hostDrawEnabled ? '退出鼠标批注' : '本机鼠标试画'}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={host.hostUndo}
            disabled={host.currentStrokes.length === 0}
          >
            撤销
          </button>
          <button
            type="button"
            className="btn-ghost btn-danger-text"
            onClick={host.hostClearPage}
            disabled={host.currentStrokes.length === 0}
          >
            清空本页
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setShowDiag((v) => !v)}
          >
            诊断
          </button>
        </div>
      </header>

      {host.saveStatus === 'conflict' && (
        <div className="banner banner-danger">
          <span>{host.saveError ?? '检测到保存版本冲突，已暂停自动覆盖'}</span>
          <button
            type="button"
            className="btn-sm"
            onClick={() => void host.reloadSubmissions()}
          >
            重新加载最新数据
          </button>
        </div>
      )}

      {host.sessionError && (
        <div className="banner banner-warn">
          <span>{host.sessionError}</span>
        </div>
      )}

      <div className="host-body">
        {/* Main Viewport */}
        <main className="host-main">
          <div className="viewport-toolbar">
            <div className="sub-switcher">
              {host.submissions.map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  className={`chip ${sub.id === host.submissionId ? 'active' : ''}`}
                  onClick={() => host.selectContext(sub.id, 1)}
                >
                  {sub.studentLabel}
                </button>
              ))}
            </div>

            <div className="page-switcher">
              <button
                type="button"
                className="btn-sm"
                disabled={!host.canPrev}
                onClick={() => host.stepPage('prev')}
              >
                上一页
              </button>
              <span className="page-label">
                第 {host.page} / {host.currentSubmission?.totalPages ?? 1} 页
              </span>
              <button
                type="button"
                className="btn-sm"
                disabled={!host.canNext}
                onClick={() => host.stepPage('next')}
              >
                下一页
              </button>
            </div>

            <div className="zoom-controls">
              <button
                type="button"
                className="btn-sm"
                onClick={() => viewportRef.current?.zoomBy(0.85)}
              >
                −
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
                className="btn-sm"
                onClick={() => viewportRef.current?.fitWidth()}
              >
                按宽
              </button>
              <button
                type="button"
                className="btn-sm"
                onClick={() => viewportRef.current?.zoomBy(1.18)}
              >
                +
              </button>
            </div>
          </div>

          <div className="host-canvas-wrap">
            <InkViewport
              ref={viewportRef}
              submissionId={host.submissionId}
              page={host.page}
              imageUrl={host.currentImageUrl}
              imageSize={host.currentSubmission?.imageSize ?? { width: 2000, height: 1413 }}
              overlays={host.currentOverlays}
              showOverlays={showOverlays}
              strokes={host.currentStrokes}
              remoteLiveStrokes={host.currentLiveStrokes}
              interactive={hostDrawEnabled}
              toolMode={hostDrawEnabled ? hostTool : 'pan'}
              color="#2563eb"
              width={3.2}
              defaultFit="contain"
              onCommit={host.hostAddStroke}
            />
          </div>
        </main>

        {/* Right pairing & status panel */}
        <aside className="host-sidebar">
          <section className="panel-card">
            <h3>平板连接（用平板批注）</h3>
            <p className="muted-sm">
              Web 端主导配对与重连，笔迹经 DataChannel 点对点直传，不经服务器转发。
            </p>

            <div className="btn-row">
              {host.phase === 'idle' || host.phase === 'closed' ? (
                <button
                  type="button"
                  className="btn-primary full"
                  onClick={() => void host.startPairing()}
                >
                  生成配对二维码
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void host.startPairing()}
                  >
                    重新生成
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={host.closeSession}
                  >
                    结束会话
                  </button>
                </>
              )}
            </div>

            {host.sessionId && (
              <div className="pairing-box">
                <label className="field-label">
                  二维码地址前缀
                  <select
                    value={selectedOrigin}
                    onChange={(e) => setSelectedOrigin(e.target.value)}
                    className="select-input"
                  >
                    {originOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                {qrDataUrl && host.phase !== 'connected' && (
                  <div className="qr-wrap">
                    <img src={qrDataUrl} alt="配对二维码" className="qr-img" />
                    <div className="qr-hint">用 Android 平板浏览器扫码打开</div>
                  </div>
                )}

                {host.pairCode && (
                  <div className="code-box">
                    <span className="muted-xs">APK 手动配对码</span>
                    <div className="pair-code">{host.pairCode}</div>
                    <span className="muted-xs">
                      服务器：{selectedOrigin || window.location.origin}
                    </span>
                  </div>
                )}

                <div className="btn-col">
                  <button
                    type="button"
                    className="btn-outline"
                    onClick={() => window.open(localPadUrl, '_blank', 'noopener')}
                  >
                    新标签页打开平板端（双标签调试）
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-xs"
                    onClick={() => copyText(pairingUrl)}
                  >
                    复制平板配对链接
                  </button>
                </div>
              </div>
            )}
          </section>

          <section className="panel-card">
            <h3>当前页面状态</h3>
            <div className="stat-grid">
              <div className="stat-item">
                <span className="stat-label">本页笔画</span>
                <span className="stat-value">{host.currentStrokes.length}</span>
              </div>
              <div className="stat-item">
                <span className="stat-label">实时书写中</span>
                <span className="stat-value">{host.currentLiveStrokes.length}</span>
              </div>
              <div className="stat-item">
                <span className="stat-label">Offer 版本</span>
                <span className="stat-value">v{host.offerVersion || 0}</span>
              </div>
              <div className="stat-item">
                <span className="stat-label">RTT 延迟</span>
                <span className="stat-value">
                  {host.diag.rttMs !== null ? `${host.diag.rttMs} ms` : '—'}
                </span>
              </div>
            </div>
            <div className="muted-xs event-line">最近事件：{host.lastEvent}</div>
            {host.lastSavedAt && (
              <div className="muted-xs">
                上次保存：{new Date(host.lastSavedAt).toLocaleTimeString('zh-CN')}
              </div>
            )}
          </section>

          {showDiag && (
            <section className="panel-card diag-card">
              <h3>WebRTC 连接诊断</h3>
              <ul className="diag-kv">
                <li>ICE Gathering: {host.diag.iceGatheringState}</li>
                <li>ICE Connection: {host.diag.iceConnectionState}</li>
                <li>PeerConnection: {host.diag.connectionState}</li>
                <li>DataChannel: {host.diag.dataChannelState}</li>
                {host.diag.iceSummary && (
                  <li>
                    Candidates: {host.diag.iceSummary.total} (host{' '}
                    {host.diag.iceSummary.host}, mdns {host.diag.iceSummary.mdns}
                    {host.diag.iceSummary.timedOut ? ', timeout' : ''})
                  </li>
                )}
              </ul>
              <div className="diag-logs">
                {host.diag.logs.length === 0 ? (
                  <div className="muted-xs">暂无日志</div>
                ) : (
                  host.diag.logs.map((line, idx) => <div key={idx}>{line}</div>)
                )}
              </div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
