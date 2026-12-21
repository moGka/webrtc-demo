import { getStroke } from 'perfect-freehand';
import type { ImageSize, Point, Stroke, StrokeTool } from './schema';

const MAX_CACHE_SIZE = 2000;
const MAX_STAGE_TEXTURE_PX = 2600;
const MAX_LIVE_TEXTURE_PX = 2000;
const committedPathCache = new Map<string, Path2D>();

export interface DirtyRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Build a native Path2D using moveTo / quadraticCurveTo instead of stringifying
 * SVG paths (avoids SVG parser overhead on Android WebView).
 */
function buildNativePath2DFromOutline(outline: number[][]): Path2D {
  const path = new Path2D();
  if (!outline.length) return path;
  path.moveTo(outline[0][0], outline[0][1]);
  for (let i = 0; i < outline.length; i++) {
    const [x0, y0] = outline[i];
    const [x1, y1] = outline[(i + 1) % outline.length];
    path.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
  }
  path.closePath();
  return path;
}

function strokeCacheKey(stroke: Stroke): string {
  return `${stroke.id}:${stroke.points.length}:${stroke.width}:${stroke.tool}`;
}

export function buildStrokePath2D(stroke: Stroke, cacheable = true): Path2D {
  const key = strokeCacheKey(stroke);
  if (cacheable) {
    const cached = committedPathCache.get(key);
    if (cached) return cached;
  }

  const isHighlighter = stroke.tool === 'highlighter';
  const outline = getStroke(stroke.points, {
    size: stroke.width,
    thinning: isHighlighter ? 0 : 0.45,
    smoothing: 0.55,
    streamline: 0.5,
    simulatePressure: stroke.points.every((p) => Math.abs(p[2] - 0.5) < 0.02),
    start: {
      cap: true,
      taper: isHighlighter ? 0 : Math.min(stroke.width * 0.4, 4),
    },
    end: {
      cap: true,
      taper: isHighlighter ? 0 : Math.min(stroke.width * 0.4, 4),
    },
  });

  const path = buildNativePath2DFromOutline(outline);
  if (cacheable) {
    if (committedPathCache.size >= MAX_CACHE_SIZE) {
      committedPathCache.clear();
    }
    committedPathCache.set(key, path);
  }
  return path;
}

export function clearStrokePathCache(): void {
  committedPathCache.clear();
}

/**
 * Paper-space backing store scale for static committed strokes (<= 2600px max edge).
 * For 2000×1413 scans this yields 1.3x (2600×1837), crisp on tablets with lower GPU cost.
 */
export function computeStageCanvasScale(
  imageSize: ImageSize,
  rawDpr: number,
): number {
  const dpr = Math.min(Math.max(rawDpr || 1, 1.3), 2);
  const maxDim = Math.max(imageSize.width, imageSize.height, 1);
  const maxByTexture = MAX_STAGE_TEXTURE_PX / maxDim;
  return Math.max(0.5, Math.min(dpr, maxByTexture));
}

/**
 * Paper-space backing store scale for live & predicted canvases (<= 2000px max edge).
 * Reduces live pixel count by ~61% vs 3200×2261 while staying crisp during active strokes.
 */
export function computeLiveCanvasScale(imageSize: ImageSize): number {
  const maxDim = Math.max(imageSize.width, imageSize.height, 1);
  return Math.max(0.5, Math.min(1, MAX_LIVE_TEXTURE_PX / maxDim));
}

/**
 * Ensure canvas backing store size & transform match paper space WITHOUT clearing pixels.
 */
export function ensureStageCanvasSize(
  ctx: CanvasRenderingContext2D,
  imageSize: ImageSize,
  canvasScale: number,
): void {
  const pixelW = Math.max(1, Math.round(imageSize.width * canvasScale));
  const pixelH = Math.max(1, Math.round(imageSize.height * canvasScale));
  if (ctx.canvas.width !== pixelW || ctx.canvas.height !== pixelH) {
    ctx.canvas.width = pixelW;
    ctx.canvas.height = pixelH;
  }
  ctx.setTransform(canvasScale, 0, 0, canvasScale, 0, 0);
}

export function clearStageCanvas(
  ctx: CanvasRenderingContext2D,
  imageSize: ImageSize,
  canvasScale: number,
): void {
  ensureStageCanvasSize(ctx, imageSize, canvasScale);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
}

function segmentLineWidth(width: number, pressure: number, tool: StrokeTool): number {
  if (tool === 'highlighter') return width;
  const p = Number.isFinite(pressure) && pressure > 0 ? Math.min(1, pressure) : 0.5;
  return width * (0.55 + p * 0.7);
}

/**
 * O(1) incremental dot draw on pointerdown — avoids clearRect & perfect-freehand.
 */
export function drawIncrementalDot(
  ctx: CanvasRenderingContext2D,
  pt: Point,
  width: number,
  color: string,
  tool: StrokeTool,
): void {
  const r = segmentLineWidth(width, pt[2], tool) / 2;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(pt[0], pt[1], Math.max(0.5, r), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * O(1) incremental quadratic Bézier segment draw on pointermove.
 * Opacity for highlighter is applied via CSS on the live canvas so overlapping
 * segments never double-darken during a stroke.
 */
export function drawIncrementalSegment(
  ctx: CanvasRenderingContext2D,
  prevPrev: Point,
  prev: Point,
  curr: Point,
  width: number,
  color: string,
  tool: StrokeTool,
): void {
  const mid1x = (prevPrev[0] + prev[0]) * 0.5;
  const mid1y = (prevPrev[1] + prev[1]) * 0.5;
  const mid2x = (prev[0] + curr[0]) * 0.5;
  const mid2y = (prev[1] + curr[1]) * 0.5;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, segmentLineWidth(width, (prev[2] + curr[2]) * 0.5, tool));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(mid1x, mid1y);
  ctx.quadraticCurveTo(prev[0], prev[1], mid2x, mid2y);
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw predicted stylus tip points onto the lightweight prediction overlay canvas
 * and return the dirty bounding box so next frame clears only that small rect.
 */
export function drawPredictedTail(
  ctx: CanvasRenderingContext2D,
  anchor: Point,
  predictedPoints: Point[],
  width: number,
  color: string,
  tool: StrokeTool,
): DirtyRect | null {
  if (predictedPoints.length === 0) return null;
  const lineW = Math.max(1, segmentLineWidth(width, anchor[2], tool));
  const pad = lineW + 6;

  let minX = anchor[0];
  let maxX = anchor[0];
  let minY = anchor[1];
  let maxY = anchor[1];

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = lineW;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(anchor[0], anchor[1]);
  for (const pt of predictedPoints) {
    ctx.lineTo(pt[0], pt[1]);
    if (pt[0] < minX) minX = pt[0];
    if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] < minY) minY = pt[1];
    if (pt[1] > maxY) maxY = pt[1];
  }
  ctx.stroke();
  ctx.restore();

  return {
    x: minX - pad,
    y: minY - pad,
    w: maxX - minX + pad * 2,
    h: maxY - minY + pad * 2,
  };
}

function drawStrokesByOrder(
  ctx: CanvasRenderingContext2D,
  strokes: Stroke[],
  cacheable: boolean,
): void {
  // Highlighters first with multiply so printed exam text stays crisp underneath
  const highlighters = strokes.filter((s) => s.tool === 'highlighter');
  if (highlighters.length > 0) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 0.38;
    for (const s of highlighters) {
      ctx.fillStyle = s.color;
      ctx.fill(buildStrokePath2D(s, cacheable));
    }
    ctx.restore();
  }

  const pens = strokes.filter((s) => s.tool === 'pen');
  if (pens.length > 0) {
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    for (const s of pens) {
      ctx.fillStyle = s.color;
      ctx.fill(buildStrokePath2D(s, cacheable));
    }
    ctx.restore();
  }
}

export function renderCommittedLayer(
  ctx: CanvasRenderingContext2D,
  strokes: Stroke[],
  imageSize: ImageSize,
  canvasScale: number,
): void {
  clearStageCanvas(ctx, imageSize, canvasScale);
  drawStrokesByOrder(ctx, strokes, true);
}

export function renderLiveLayer(
  ctx: CanvasRenderingContext2D,
  liveStrokes: Stroke[],
  imageSize: ImageSize,
  canvasScale: number,
): void {
  clearStageCanvas(ctx, imageSize, canvasScale);
  if (liveStrokes.length === 0) return;
  drawStrokesByOrder(ctx, liveStrokes, false);
}
