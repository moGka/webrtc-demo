import { getStroke } from 'perfect-freehand';
import type { ImageSize, Point, Stroke, StrokeTool } from './schema';

const MAX_CACHE_SIZE = 2000;
const MAX_STAGE_TEXTURE_PX = 2000;
const committedPathCache = new Map<string, Path2D>();

export interface DirtyRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Pure append-only diff helper for staticCanvas.
 * Returns only the newly appended strokes (possibly `[]`), or `null` when a
 * full redraw is required (undo / delete / clear / page switch / reorder).
 */
export function getAppendedStrokes(
  prevIds: string[],
  nextStrokes: Stroke[],
): Stroke[] | null {
  if (nextStrokes.length < prevIds.length) return null;
  for (let i = 0; i < prevIds.length; i++) {
    if (nextStrokes[i].id !== prevIds[i]) return null;
  }
  return nextStrokes.slice(prevIds.length);
}

/**
 * Unified 1.0x paper-space backing store scale (<= 2000px max edge).
 * Matches the 2000×1413 exam scan 1:1 while avoiding oversized Android GPU textures.
 */
export function computeStageCanvasScale(imageSize: ImageSize): number {
  const maxDim = Math.max(imageSize.width, imageSize.height, 1);
  return Math.max(0.5, Math.min(1, MAX_STAGE_TEXTURE_PX / maxDim));
}

export function computeLiveCanvasScale(imageSize: ImageSize): number {
  return computeStageCanvasScale(imageSize);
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

/**
 * Generate a cached perfect-freehand Path2D tuned for crisp ballpoint / fountain pen
 * feel on the 2000×1413 exam scan, with low streamline so pen-up stays tightly glued
 * to the live stroke trajectory.
 */
export function buildStrokePath2D(stroke: Stroke, cacheable = true): Path2D {
  const key = strokeCacheKey(stroke);
  if (cacheable) {
    const cached = committedPathCache.get(key);
    if (cached) return cached;
  }

  const isHighlighter = stroke.tool === 'highlighter';
  const outline = getStroke(stroke.points, {
    size: stroke.width,
    thinning: isHighlighter ? 0 : 0.55,
    smoothing: isHighlighter ? 0.5 : 0.4,
    streamline: isHighlighter ? 0.35 : 0.22,
    simulatePressure: isHighlighter
      ? false
      : stroke.points.every((p) => Math.abs(p[2] - 0.5) < 0.02),
    start: {
      cap: true,
      taper: 0,
    },
    end: {
      cap: true,
      taper: isHighlighter ? 0 : Math.min(stroke.width * 1.4, 6),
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

export function expandDirtyRect(
  rect: DirtyRect | null,
  pt: Point,
  strokeWidth: number,
): DirtyRect {
  const pad = strokeWidth + 8;
  const x0 = pt[0] - pad;
  const y0 = pt[1] - pad;
  const x1 = pt[0] + pad;
  const y1 = pt[1] + pad;
  if (!rect) {
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  const minX = Math.min(rect.x, x0);
  const minY = Math.min(rect.y, y0);
  const maxX = Math.max(rect.x + rect.w, x1);
  const maxY = Math.max(rect.y + rect.h, y1);
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function segmentLineWidth(width: number, pressure: number, tool: StrokeTool): number {
  if (tool === 'highlighter') return width;
  const p = Number.isFinite(pressure) && pressure > 0 ? Math.min(1, pressure) : 0.5;
  return Math.max(0.8, width * (0.45 + p * 0.55));
}

/**
 * O(1) incremental dot draw on pointerdown — avoids clearRect & keeps live ink instant.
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
  ctx.arc(pt[0], pt[1], Math.max(0.4, r), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * O(1) incremental quadratic Bézier segment draw on pointermove.
 * Closely matches perfect-freehand width so live-to-static promotion is seamless.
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
  ctx.lineWidth = segmentLineWidth(width, (prev[2] + curr[2]) * 0.5, tool);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(mid1x, mid1y);
  ctx.quadraticCurveTo(prev[0], prev[1], mid2x, mid2y);
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw the final half-segment from mid(prev, last) to last on pen-up.
 */
export function drawStrokeClosingCap(
  ctx: CanvasRenderingContext2D,
  prev: Point,
  last: Point,
  width: number,
  color: string,
  tool: StrokeTool,
): void {
  const midX = (prev[0] + last[0]) * 0.5;
  const midY = (prev[1] + last[1]) * 0.5;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = segmentLineWidth(width, (prev[2] + last[2]) * 0.5, tool);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(midX, midY);
  ctx.lineTo(last[0], last[1]);
  ctx.stroke();
  ctx.restore();
}

/**
 * Render a finished stroke using cached native-Path2D perfect-freehand outline.
 * Called ONLY once per newly committed stroke on pen-up (append-only, zero full-page redraw).
 */
export function drawSmoothStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  cacheable = true,
): void {
  if (stroke.points.length === 0) return;
  const path = buildStrokePath2D(stroke, cacheable);
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = stroke.tool === 'highlighter' ? 0.34 : 1;
  ctx.fillStyle = stroke.color;
  ctx.fill(path);
  ctx.restore();
}

/**
 * Append a single newly committed stroke onto staticCanvas without clearing existing ink.
 */
export function appendSingleStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  imageSize: ImageSize,
  canvasScale: number,
): void {
  ensureStageCanvasSize(ctx, imageSize, canvasScale);
  drawSmoothStroke(ctx, stroke, true);
}

function drawStrokesByOrder(
  ctx: CanvasRenderingContext2D,
  strokes: Stroke[],
  cacheable: boolean,
): void {
  for (const s of strokes) {
    if (s.tool === 'highlighter') drawSmoothStroke(ctx, s, cacheable);
  }
  for (const s of strokes) {
    if (s.tool === 'pen') drawSmoothStroke(ctx, s, cacheable);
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
