interface HomePageProps {
  onNavigate: (route: 'host' | 'pad') => void;
}

export function HomePage({ onNavigate }: HomePageProps) {
  return (
    <div className="home-shell">
      <div className="home-card">
        <div className="home-badge">MVP · WebRTC DataChannel + HTTP 信令</div>
        <h1>无线手写板实时批注 Demo</h1>
        <p className="home-desc">
          Web 端作为唯一真相源与保存主控，Android 平板端（浏览器 / uni-app{' '}
          <code>&lt;web-view&gt;</code>）
          作为低延迟无线手写板，两端共享同一个 <code>2000×1413</code> 原卷扫描图逻辑坐标系、JSON
          AI 批改留痕图层与 <code>perfect-freehand</code> 渲染引擎。
        </p>

        <div className="home-grid">
          <button
            type="button"
            className="role-card role-host"
            onClick={() => onNavigate('host')}
          >
            <div className="role-title">Web 复核主控端 (/host)</div>
            <div className="role-sub">
              选择学生与页码、生成二维码/配对码、实时接收平板笔迹并自动防抖保存
            </div>
          </button>

          <button
            type="button"
            className="role-card role-pad"
            onClick={() => onNavigate('pad')}
          >
            <div className="role-title">平板手写端 (/pad)</div>
            <div className="role-sub">
              扫码或输入 6 位配对码连接、全屏 1:1 卷面批注、压感笔/防误触/离线队列补发
            </div>
          </button>
        </div>

        <div className="home-tips">
          <strong>快速双标签页验证：</strong>
          先点开「Web 复核主控端」，再点界面上的「新标签页打开平板端」即可在本机真实建立
          WebRTC DataChannel 直连。
        </div>
      </div>
    </div>
  );
}
