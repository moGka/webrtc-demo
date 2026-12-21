# WebRTC DataChannel 无线手写板实时批注 MVP

基于 **WebRTC DataChannel（点对点实时笔迹）+ 纯 HTTP 信令（无 WebSocket）+ React + Vite + TS + uni-app `<web-view>` 薄壳** 的最小可验证 Demo。

## 核心架构

- **Web 主控端（`/host`）**：批注唯一真相源，负责学生/页码切换、生成配对二维码与 6 位配对码、接收并去重笔迹、防抖自动保存（乐观锁 `version`）。
- **平板手写端（`/pad`）**：无线数位板外设（浏览器或 `uniapp-pad` `<web-view>`），使用 `padToken` 通过 HTTP 拉取原卷底图，采用 **O(1) 同步增量笔迹渲染 + `getPredictedEvents()` 预测层 + `1x` 轻量实时层（无全屏混合）+ 抬笔 `perfect-freehand` 精修**，显著降低 Android 平板手写延迟。
- **1:1 渲染对齐**：两端共享 `src/shared/ink/InkViewport.tsx` 与 `render.ts`（`perfect-freehand` + 双 Canvas 分层 + 荧光笔 `multiply` 叠色），所有坐标、AI 批改留痕 JSON 图层与笔宽统一基于真实原卷扫描图尺寸 **`2000 × 1413`**。
- **防串笔保护**：`Stroke` 与所有上行消息携带 `submissionId` / `page` / `contextSeq`，切学生后迟到的笔画不会污染当前学生卷面。
- **断线重连**：DataChannel 内置 `ping/pong` 心跳（2.5s 间隔 / 6.5s 超时）与 RTT 测量；Web 端主导发布 `version + 1` 的新 Offer，平板端监听 `visibilitychange` 与 `pageshow` 自动轮询重连。

## 快速开始

### 1. 安装与启动开发服务

```bash
pnpm install
pnpm dev
```

启动后会监听 `http://0.0.0.0:5173`，Vite 内置了轻量 HTTP 信令与模拟试卷 API（`/api/*`）。

### 2. 本机双标签页验证（零设备）

1. 打开 `http://localhost:5173/host`
2. 点击右侧 **「生成配对二维码」**
3. 点击 **「新标签页打开平板端（双标签调试）」**
4. 在平板标签页中用鼠标书写、切荧光笔/橡皮擦、点「上页/下页」，观察 Web 端实时同步、RTT 延迟、自动保存版本号变化。

### 3. 局域网 Android 平板真机验证

确保电脑和 Android 平板处于同一 Wi-Fi：

- **方式 A（最快，零打包）**：在 `/host` 的「二维码地址前缀」中选择 `http://<电脑局域网IP>:5173`，用平板 Chrome 扫码打开（可添加到主屏幕全屏使用）。
- **方式 B（uni-app 薄壳 `<web-view>`，推荐贴近生产）**：直接将仓库内的 **`uniapp-pad/`** 目录拖进 **HBuilderX**，连接 Android 平板即可运行「真机调试基座」或云打包 APK（已内置原生 `uni.scanCode()` 扫码、6 位配对码连接、`plus.device.setWakelock(true)` 屏幕常亮、`usesCleartextTraffic: true` 与防误触返回拦截）。
  > 联调时电脑端请跑 **`pnpm dev`（纯 HTTP）**，因为 Android `<web-view>` 默认会拦截自签名 HTTPS 证书。

> **提示**：局域网 HTTP 调试时不要裸调 `crypto.randomUUID()`，本项目已通过 `src/shared/ink/uuid.ts` 提供兼容 fallback。若遇到不同局域网设备连不上，请先在「诊断」面板检查 ICE Candidate 与 RTT，并确认路由器未开启 AP 隔离。

## 测试与构建

```bash
pnpm test   # Vitest 单测（坐标换算、协议 reducer 与防串笔、信令状态机与乐观锁）
pnpm build  # TypeScript 类型检查 + Vite 生产构建（target: chrome80）
```

## 目录结构

```
server/
  assets/exam-page-real.jpg # 真实 2000×1413 数学试卷扫描原图
  examAssets.ts             # 原卷 JPEG 读取与 JSON AI 批改留痕图层配置（2 学生 × 2 页）
  signalingStore.ts        # 纯内存信令存储（单次 pairToken / 6 位配对码 / TTL / 乐观锁）
  signalingPlugin.ts       # Vite HTTP 信令中间件（支持 CORS）
src/
  shared/ink/              # 两端共享的协议、坐标、渲染、reducer 与 InkViewport
  api/client.ts            # 信令与受保护底图 Blob 拉取客户端
  hooks/usePeerLink.ts     # RTCPeerConnection + Non-trickle ICE + 心跳/RTT
  hooks/useAnnotationHost.ts
  hooks/useAnnotationPad.ts
  pages/HostPage.tsx
  pages/PadPage.tsx
uniapp-pad/                 # HBuilderX 可直接打开的 uni-app Vue 3 薄壳（扫码 + 全屏 web-view + 常亮）
```
