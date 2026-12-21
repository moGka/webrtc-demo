import type { ImageSize, Point, Stroke } from './schema';

export interface ViewportTransform {
  scale: number;
  panX: number;
  panY: number;
}

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;

export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
}

export function roundPoint(x: number, y: number, pressure: number): Point {
  const rx = Math.round(x * 10) / 10;
  const ry = Math.round(y * 10) / 10;
  const normalizedPressure =
    Number.isFinite(pressure) && pressure > 0 ? Math.min(1, pressure) : 0.5;
  const rp = Math.round(normalizedPressure * 100) / 100;
  return [rx, ry, rp];
}

export function screenToImage(
  localX: number,
  localY: number,
  viewport: ViewportTransform,
): { x: number; y: number } {
  return {
    x: (localX - viewport.panX) / viewport.scale,
    y: (localY - viewport.panY) / viewport.scale,
  };
}

export function imageToScreen(
  imgX: number,
  imgY: number,
  viewport: ViewportTransform,
): { x: number; y: number } {
  return {
    x: imgX * viewport.scale + viewport.panX,
    y: imgY * viewport.scale + viewport.panY,
  };
}

export function fitContainViewport(
  containerWidth: number,
  containerHeight: number,
  imageSize: ImageSize,
  padding = 24,
): ViewportTransform {
  const availW = Math.max(100, containerWidth - padding * 2);
  const availH = Math.max(100, containerHeight - padding * 2);
  const scale = clampZoom(Math.min(availW / imageSize.width, availH / imageSize.height));
  const panX = (containerWidth - imageSize.width * scale) / 2;
  const panY = (containerHeight - imageSize.height * scale) / 2;
  return { scale, panX, panY };
}

export function fitWidthViewport(
  containerWidth: number,
  containerHeight: number,
  imageSize: ImageSize,
  padding = 12,
): ViewportTransform {
  const availW = Math.max(100, containerWidth - padding * 2);
  const scale = clampZoom(availW / imageSize.width);
  const panX = (containerWidth - imageSize.width * scale) / 2;
  const scaledH = imageSize.height * scale;
  const panY = scaledH < containerHeight ? (containerHeight - scaledH) / 2 : padding;
  return { scale, panX, panY };
}

export function zoomAtPoint(
  viewport: ViewportTransform,
  nextScale: number,
  anchorX: number,
  anchorY: number,
): ViewportTransform {
  const clamped = clampZoom(nextScale);
  const imgPt = screenToImage(anchorX, anchorY, viewport);
  return {
    scale: clamped,
    panX: anchorX - imgPt.x * clamped,
    panY: anchorY - imgPt.y * clamped,
  };
}

function distToSegmentSquared(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ex = px - x1;
    const ey = py - y1;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

export function hitTestStroke(
  strokes: Stroke[],
  imgX: number,
  imgY: number,
  eraserRadiusInImagePx: number,
): Stroke | null {
  for (let i = strokes.length - 1; i >= 0; i--) {
    const stroke = strokes[i];
    const threshold = eraserRadiusInImagePx + stroke.width * 0.6;
    const thresholdSq = threshold * threshold;
    const pts = stroke.points;
    if (pts.length === 1) {
      const dx = imgX - pts[0][0];
      const dy = imgY - pts[0][1];
      if (dx * dx + dy * dy <= thresholdSq) return stroke;
      continue;
    }
    for (let j = 0; j < pts.length - 1; j++) {
      const dSq = distToSegmentSquared(
        imgX,
        imgY,
        pts[j][0],
        pts[j][1],
        pts[j + 1][0],
        pts[j + 1][1],
      );
      if (dSq <= thresholdSq) return stroke;
    }
  }
  return null;
}
