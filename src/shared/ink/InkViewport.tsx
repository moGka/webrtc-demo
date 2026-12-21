import React, { useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import {
  type ViewportTransform,
  fitContainViewport,
  fitWidthViewport,
  hitTestStroke,
  roundPoint,
  screenToImage,
  zoomAtPoint,
} from './coords';
import { isLikelyPalmContact, isTouchBlockedByPen } from './inputGuard';
import {
  type DirtyRect,
  appendSingleStroke,
  clearStageCanvas,
  computeStageCanvasScale,
  drawIncrementalDot,
  drawIncrementalSegment,
  drawStrokeClosingCap,
  ensureStageCanvasSize,
  expandDirtyRect,
  getAppendedStrokes,
  renderCommittedLayer,
  renderLiveLayer,
} from './render';
import type { ImageSize, Overlay, Point, Stroke, StrokeTool } from './schema';
import { safeRandomUUID } from './uuid';

export type ActiveToolMode = StrokeTool | 'eraser' | 'pan';

export interface InkViewportHandle {
  fitContain: () => void;
  fitWidth: () => void;
  zoomBy: (factor: number) => void;
}

export interface InkViewportProps {
  submissionId: string;
  page: number;
  imageUrl: string | null;
  imageSize: ImageSize;
  overlays: Overlay[];
  showOverlays?: boolean;
  strokes: Stroke[];
  remoteLiveStrokes?: Stroke[];
  interactive: boolean;
  toolMode: ActiveToolMode;
  color: string;
  width: number;
  penOnly?: boolean;
  defaultFit?: 'contain' | 'width';
  onPenDetected?: () => void;
  onLive?: (payload: {
    id: string;
    tool: StrokeTool;
    color: string;
    width: number;
    points: Point[];
    seq: number;
  }) => void;
  onCommit?: (stroke: Stroke) => void;
  onDelete?: (id: string) => void;
}

function getCoalescedPoints(e: PointerEvent): PointerEvent[] {
  if (typeof e.getCoalescedEvents === 'function') {
    const list = e.getCoalescedEvents();
    if (list && list.length > 0) return list;
  }
  return [e];
}

export const InkViewport = React.forwardRef<InkViewportHandle, InkViewportProps>(
  function InkViewport(
    {
      submissionId,
      page,
      imageUrl,
      imageSize,
      overlays,
      showOverlays = true,
      strokes,
      remoteLiveStrokes = [],
      interactive,
      toolMode,
      color,
      width,
      penOnly = false,
      defaultFit = 'contain',
      onPenDetected,
      onLive,
      onCommit,
      onDelete,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const stageRef = useRef<HTMLDivElement | null>(null);
    const zoomBadgeRef = useRef<HTMLDivElement | null>(null);
    const staticCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);

    // Cached container origin to avoid forced layout reflows inside pointermove loops
    const rectRef = useRef({ left: 0, top: 0 });
    const viewportRef = useRef<ViewportTransform>({
      scale: 0.6,
      panX: 20,
      panY: 20,
    });
    const sizeRef = useRef({ width: 800, height: 600 });
    const imageSizeRef = useRef(imageSize);
    imageSizeRef.current = imageSize;
    const lastFittedSizeRef = useRef<ImageSize | null>(null);

    // Append-only tracking for staticCanvas (zero full-page redraw on pen-up!)
    const renderedIdsRef = useRef<string[]>([]);
    const renderedSizeRef = useRef<ImageSize | null>(null);
    const liveDirtyRectRef = useRef<DirtyRect | null>(null);

    // Active local stroke drawing state
    const activeStrokeRef = useRef<{
      pointerId: number;
      pointerType: string;
      stroke: Stroke;
      unsentPoints: Point[];
      seq: number;
    } | null>(null);
    const activeEraserPointerIdRef = useRef<number | null>(null);
    const liveNetRafRef = useRef<number | null>(null);
    const lastLiveEmitAtRef = useRef(0);
    const strokesRef = useRef(strokes);
    strokesRef.current = strokes;
    const remoteLiveRef = useRef(remoteLiveStrokes);
    remoteLiveRef.current = remoteLiveStrokes;
    const penNotifiedRef = useRef(false);

    // Strict pen priority & palm rejection tracking
    const penDownRef = useRef(false);
    const penHoveringRef = useRef(false);
    const lastPenActivityAtRef = useRef(0);

    // Touch/drag panning & pinch zoom tracking
    const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(
      new Map(),
    );
    const panDragRef = useRef<{
      pointerId: number;
      lastX: number;
      lastY: number;
    } | null>(null);
    const pinchRef = useRef<{
      distance: number;
      centerX: number;
      centerY: number;
    } | null>(null);

    const refreshRect = useCallback(() => {
      const el = containerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      rectRef.current = { left: r.left, top: r.top };
    }, []);

    // Update unified GPU stage transform directly without React re-renders or canvas redraws
    const applyViewport = useCallback((nextVp: ViewportTransform) => {
      viewportRef.current = nextVp;
      if (stageRef.current) {
        stageRef.current.style.transform = `translate3d(${nextVp.panX}px, ${nextVp.panY}px, 0) scale(${nextVp.scale})`;
      }
      if (zoomBadgeRef.current) {
        zoomBadgeRef.current.textContent = `${Math.round(nextVp.scale * 100)}%`;
      }
    }, []);

    const doFitContain = useCallback(() => {
      const s = sizeRef.current;
      applyViewport(fitContainViewport(s.width, s.height, imageSizeRef.current, 20));
    }, [applyViewport]);

    const doFitWidth = useCallback(() => {
      const s = sizeRef.current;
      applyViewport(fitWidthViewport(s.width, s.height, imageSizeRef.current, 12));
    }, [applyViewport]);

    const doZoomBy = useCallback(
      (factor: number) => {
        const s = sizeRef.current;
        const prev = viewportRef.current;
        applyViewport(zoomAtPoint(prev, prev.scale * factor, s.width / 2, s.height / 2));
      },
      [applyViewport],
    );

    useImperativeHandle(
      ref,
      () => ({
        fitContain: doFitContain,
        fitWidth: doFitWidth,
        zoomBy: doZoomBy,
      }),
      [doFitContain, doFitWidth, doZoomBy],
    );

    // Block native browser touch gestures (scroll/back/pinch) with non-passive listeners
    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const preventTouch = (ev: TouchEvent) => {
        ev.preventDefault();
      };
      el.addEventListener('touchstart', preventTouch, { passive: false });
      el.addEventListener('touchmove', preventTouch, { passive: false });
      return () => {
        el.removeEventListener('touchstart', preventTouch);
        el.removeEventListener('touchmove', preventTouch);
      };
    }, []);

    // Track container size, cached rect, and auto-fit when logical image size changes
    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const update = () => {
        const rect = el.getBoundingClientRect();
        rectRef.current = { left: rect.left, top: rect.top };
        if (rect.width > 0 && rect.height > 0) {
          sizeRef.current = { width: rect.width, height: rect.height };
          const lastFitted = lastFittedSizeRef.current;
          if (
            !lastFitted ||
            lastFitted.width !== imageSize.width ||
            lastFitted.height !== imageSize.height
          ) {
            lastFittedSizeRef.current = {
              width: imageSize.width,
              height: imageSize.height,
            };
            applyViewport(
              defaultFit === 'width'
                ? fitWidthViewport(rect.width, rect.height, imageSize, 12)
                : fitContainViewport(rect.width, rect.height, imageSize, 20),
            );
          } else {
            applyViewport(viewportRef.current);
          }
        }
      };
      update();
      const ro = new ResizeObserver(update);
      ro.observe(el);
      window.addEventListener('resize', refreshRect);
      window.addEventListener('scroll', refreshRect, true);
      return () => {
        ro.disconnect();
        window.removeEventListener('resize', refreshRect);
        window.removeEventListener('scroll', refreshRect, true);
      };
    }, [applyViewport, defaultFit, imageSize, refreshRect]);

    const clearLiveDirtyRect = useCallback(() => {
      const canvas = liveCanvasRef.current;
      if (!canvas) return;
      canvas.style.opacity = '1';
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const imgSize = imageSizeRef.current;
      const scale = computeStageCanvasScale(imgSize);
      if (remoteLiveRef.current.length > 0) {
        renderLiveLayer(ctx, remoteLiveRef.current, imgSize, scale);
      } else if (liveDirtyRectRef.current) {
        ensureStageCanvasSize(ctx, imgSize, scale);
        const d = liveDirtyRectRef.current;
        ctx.clearRect(d.x, d.y, d.w, d.h);
      } else {
        clearStageCanvas(ctx, imgSize, scale);
      }
      liveDirtyRectRef.current = null;
    }, []);

    // Append-only staticCanvas sync: ZERO full-page redraw when appending committed strokes!
    useEffect(() => {
      const canvas = staticCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const scale = computeStageCanvasScale(imageSize);

      const sizeChanged =
        !renderedSizeRef.current ||
        renderedSizeRef.current.width !== imageSize.width ||
        renderedSizeRef.current.height !== imageSize.height;

      if (sizeChanged) {
        renderedSizeRef.current = { width: imageSize.width, height: imageSize.height };
        renderCommittedLayer(ctx, strokes, imageSize, scale);
        renderedIdsRef.current = strokes.map((s) => s.id);
        return;
      }

      const appended = getAppendedStrokes(renderedIdsRef.current, strokes);
      if (appended === null) {
        // Undo / delete / clear / snapshot replacement -> full redraw
        renderCommittedLayer(ctx, strokes, imageSize, scale);
        renderedIdsRef.current = strokes.map((s) => s.id);
        return;
      }

      if (appended.length === 0) {
        // Already painted synchronously in finishPointer — 0ms no-op!
        return;
      }

      for (const s of appended) {
        appendSingleStroke(ctx, s, imageSize, scale);
      }
      renderedIdsRef.current = strokes.map((s) => s.id);
    }, [strokes, imageSize]);

    // Render remote live strokes on Host (ignored while drawing a local stroke incrementally)
    useEffect(() => {
      if (activeStrokeRef.current) return;
      const canvas = liveCanvasRef.current;
      if (!canvas) return;
      canvas.style.opacity = '1';
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      renderLiveLayer(
        ctx,
        remoteLiveStrokes,
        imageSize,
        computeStageCanvasScale(imageSize),
      );
      liveDirtyRectRef.current = null;
    }, [remoteLiveStrokes, imageSize]);

    // Decoupled network-only throttle for DataChannel stroke:live batches (~35Hz)
    const scheduleLiveNetworkFlush = useCallback(() => {
      if (liveNetRafRef.current !== null || !onLive) return;
      liveNetRafRef.current = window.requestAnimationFrame(() => {
        liveNetRafRef.current = null;
        const active = activeStrokeRef.current;
        if (!active || active.unsentPoints.length === 0) return;
        const now = performance.now();
        if (now - lastLiveEmitAtRef.current < 28) {
          scheduleLiveNetworkFlush();
          return;
        }
        lastLiveEmitAtRef.current = now;
        const batch = active.unsentPoints;
        active.unsentPoints = [];
        const seq = active.seq++;
        onLive({
          id: active.stroke.id,
          tool: active.stroke.tool,
          color: active.stroke.color,
          width: active.stroke.width,
          points: batch,
          seq,
        });
      });
    }, [onLive]);

    useEffect(() => {
      return () => {
        if (liveNetRafRef.current !== null) {
          window.cancelAnimationFrame(liveNetRafRef.current);
        }
      };
    }, []);

    // Pure arithmetic using cached rectRef — zero forced layout reflows!
    const getLocalPos = (clientX: number, clientY: number) => ({
      x: clientX - rectRef.current.left,
      y: clientY - rectRef.current.top,
    });

    const eraseAtClientPos = (clientX: number, clientY: number) => {
      const local = getLocalPos(clientX, clientY);
      const img = screenToImage(local.x, local.y, viewportRef.current);
      const radius = 18 / viewportRef.current.scale;
      const hit = hitTestStroke(strokesRef.current, img.x, img.y, radius);
      if (hit && onDelete) {
        onDelete(hit.id);
      }
    };

    const handlePointerEnter = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.nativeEvent.pointerType === 'pen') {
        penHoveringRef.current = true;
        lastPenActivityAtRef.current = Date.now();
      }
    };

    const handlePointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.nativeEvent.pointerType === 'pen') {
        penHoveringRef.current = false;
        lastPenActivityAtRef.current = Date.now();
      }
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      refreshRect();
      const native = e.nativeEvent;
      const now = Date.now();
      const local = getLocalPos(native.clientX, native.clientY);

      if (native.pointerType === 'pen') {
        penDownRef.current = true;
        penHoveringRef.current = true;
        lastPenActivityAtRef.current = now;
        if (!penNotifiedRef.current) {
          penNotifiedRef.current = true;
          onPenDetected?.();
        }
        // Pen always takes exclusive priority: cancel any active touch pan/pinch/stroke
        panDragRef.current = null;
        pinchRef.current = null;
        touchPointersRef.current.clear();
        if (activeStrokeRef.current && activeStrokeRef.current.pointerType !== 'pen') {
          activeStrokeRef.current = null;
          clearLiveDirtyRect();
        }
      } else if (native.pointerType === 'touch') {
        if (
          isTouchBlockedByPen(
            now,
            penDownRef.current,
            penHoveringRef.current,
            lastPenActivityAtRef.current,
          )
        ) {
          return;
        }
        if (isLikelyPalmContact(native.width, native.height)) {
          return;
        }

        touchPointersRef.current.set(native.pointerId, local);

        // 2-finger pinch-zoom + pan (never cancels an active pen stroke!)
        if (touchPointersRef.current.size === 2) {
          panDragRef.current = null;
          if (
            activeStrokeRef.current &&
            activeStrokeRef.current.pointerType === 'touch'
          ) {
            activeStrokeRef.current = null;
            clearLiveDirtyRect();
          }
          const pts = Array.from(touchPointersRef.current.values());
          pinchRef.current = {
            distance: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
            centerX: (pts[0].x + pts[1].x) / 2,
            centerY: (pts[0].y + pts[1].y) / 2,
          };
          return;
        }

        if (touchPointersRef.current.size > 2) {
          return;
        }

        // In penOnly drawing mode, ignore single-finger touch completely so resting palms never pan
        if (penOnly && interactive && toolMode !== 'pan') {
          return;
        }
      }

      const isStylusSideEraser =
        native.pointerType === 'pen' &&
        (native.buttons === 32 || native.button === 5);

      const shouldPan =
        !interactive ||
        toolMode === 'pan' ||
        (penOnly && native.pointerType === 'mouse' && native.button === 0) ||
        native.button === 1;

      if (shouldPan) {
        panDragRef.current = {
          pointerId: native.pointerId,
          lastX: local.x,
          lastY: local.y,
        };
        e.currentTarget.setPointerCapture(native.pointerId);
        return;
      }

      if (penOnly && native.pointerType !== 'pen') {
        return;
      }

      if (native.pointerType === 'mouse' && (native.buttons & 1) === 0) {
        return;
      }

      e.currentTarget.setPointerCapture(native.pointerId);

      if (toolMode === 'eraser' || isStylusSideEraser) {
        activeEraserPointerIdRef.current = native.pointerId;
        eraseAtClientPos(native.clientX, native.clientY);
        activeStrokeRef.current = null;
        panDragRef.current = null;
        return;
      }

      const img = screenToImage(local.x, local.y, viewportRef.current);
      const firstPt = roundPoint(img.x, img.y, native.pressure);
      const strokeWidth =
        toolMode === 'highlighter' ? Math.max(width * 5.5, 22) : width;
      const stroke: Stroke = {
        id: safeRandomUUID(),
        submissionId,
        page,
        tool: toolMode,
        color,
        width: strokeWidth,
        points: [firstPt],
      };

      activeStrokeRef.current = {
        pointerId: native.pointerId,
        pointerType: native.pointerType,
        stroke,
        unsentPoints: [firstPt],
        seq: 0,
      };
      liveDirtyRectRef.current = expandDirtyRect(null, firstPt, strokeWidth);
      lastLiveEmitAtRef.current = 0;

      // Synchronous O(1) dot on 1x liveCanvas (no mix-blend-mode, no full-page clear!)
      const liveCanvas = liveCanvasRef.current;
      if (liveCanvas) {
        liveCanvas.style.opacity = stroke.tool === 'highlighter' ? '0.34' : '1';
        const ctx = liveCanvas.getContext('2d');
        if (ctx) {
          ensureStageCanvasSize(
            ctx,
            imageSizeRef.current,
            computeStageCanvasScale(imageSizeRef.current),
          );
          drawIncrementalDot(ctx, firstPt, stroke.width, stroke.color, stroke.tool);
        }
      }

      scheduleLiveNetworkFlush();
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const native = e.nativeEvent;
      const now = Date.now();
      const local = getLocalPos(native.clientX, native.clientY);

      if (native.pointerType === 'pen') {
        penHoveringRef.current = true;
        lastPenActivityAtRef.current = now;
      } else if (native.pointerType === 'touch') {
        if (
          isTouchBlockedByPen(
            now,
            penDownRef.current,
            penHoveringRef.current,
            lastPenActivityAtRef.current,
          )
        ) {
          return;
        }
        if (touchPointersRef.current.has(native.pointerId)) {
          touchPointersRef.current.set(native.pointerId, local);
          if (touchPointersRef.current.size === 2 && pinchRef.current) {
            const pts = Array.from(touchPointersRef.current.values());
            const nextDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
            const nextCenterX = (pts[0].x + pts[1].x) / 2;
            const nextCenterY = (pts[0].y + pts[1].y) / 2;
            const prev = pinchRef.current;
            const factor = prev.distance > 10 ? nextDist / prev.distance : 1;
            const dx = nextCenterX - prev.centerX;
            const dy = nextCenterY - prev.centerY;
            const zoomed = zoomAtPoint(
              viewportRef.current,
              viewportRef.current.scale * factor,
              nextCenterX,
              nextCenterY,
            );
            applyViewport({
              scale: zoomed.scale,
              panX: zoomed.panX + dx,
              panY: zoomed.panY + dy,
            });
            pinchRef.current = {
              distance: nextDist,
              centerX: nextCenterX,
              centerY: nextCenterY,
            };
            return;
          }
        }
      }

      if (panDragRef.current && panDragRef.current.pointerId === native.pointerId) {
        const dx = local.x - panDragRef.current.lastX;
        const dy = local.y - panDragRef.current.lastY;
        panDragRef.current.lastX = local.x;
        panDragRef.current.lastY = local.y;
        const vp = viewportRef.current;
        applyViewport({ scale: vp.scale, panX: vp.panX + dx, panY: vp.panY + dy });
        return;
      }

      if (
        interactive &&
        activeEraserPointerIdRef.current === native.pointerId &&
        (!penOnly || native.pointerType === 'pen')
      ) {
        eraseAtClientPos(native.clientX, native.clientY);
        return;
      }

      const active = activeStrokeRef.current;
      if (!active || active.pointerId !== native.pointerId) return;

      const liveCanvas = liveCanvasRef.current;
      const liveCtx = liveCanvas?.getContext('2d') ?? null;
      const imgSize = imageSizeRef.current;
      const scale = computeStageCanvasScale(imgSize);
      if (liveCtx) {
        ensureStageCanvasSize(liveCtx, imgSize, scale);
      }

      const events = getCoalescedPoints(native);
      const pts = active.stroke.points;
      const vp = viewportRef.current;
      let dirty = liveDirtyRectRef.current;

      for (const ev of events) {
        const p = getLocalPos(ev.clientX, ev.clientY);
        const img = screenToImage(p.x, p.y, vp);
        const pt = roundPoint(img.x, img.y, ev.pressure);
        const last = pts[pts.length - 1];
        if (last && Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 0.8) {
          continue;
        }
        const prevPrev = pts.length >= 2 ? pts[pts.length - 2] : pts[0];
        const prev = pts[pts.length - 1];
        pts.push(pt);
        active.unsentPoints.push(pt);
        dirty = expandDirtyRect(dirty, pt, active.stroke.width);

        if (liveCtx) {
          drawIncrementalSegment(
            liveCtx,
            prevPrev,
            prev,
            pt,
            active.stroke.width,
            active.stroke.color,
            active.stroke.tool,
          );
        }
      }
      liveDirtyRectRef.current = dirty;

      scheduleLiveNetworkFlush();
    };

    const finishPointer = (e: React.PointerEvent<HTMLDivElement>) => {
      const native = e.nativeEvent;
      if (native.pointerType === 'pen') {
        penDownRef.current = false;
        lastPenActivityAtRef.current = Date.now();
      }
      if (native.pointerType === 'touch') {
        touchPointersRef.current.delete(native.pointerId);
        if (touchPointersRef.current.size < 2) {
          pinchRef.current = null;
        }
      }
      if (panDragRef.current && panDragRef.current.pointerId === native.pointerId) {
        panDragRef.current = null;
      }
      if (activeEraserPointerIdRef.current === native.pointerId) {
        activeEraserPointerIdRef.current = null;
      }

      const active = activeStrokeRef.current;
      if (!active || active.pointerId !== native.pointerId) return;
      activeStrokeRef.current = null;

      if (liveNetRafRef.current !== null) {
        window.cancelAnimationFrame(liveNetRafRef.current);
        liveNetRafRef.current = null;
      }

      const imgSize = imageSizeRef.current;
      const scale = computeStageCanvasScale(imgSize);
      const pts = active.stroke.points;

      // Close the live tail smoothly before promoting to staticCanvas
      if (pts.length >= 2 && liveCanvasRef.current) {
        const liveCtx = liveCanvasRef.current.getContext('2d');
        if (liveCtx) {
          ensureStageCanvasSize(liveCtx, imgSize, scale);
          drawStrokeClosingCap(
            liveCtx,
            pts[pts.length - 2],
            pts[pts.length - 1],
            active.stroke.width,
            active.stroke.color,
            active.stroke.tool,
          );
        }
      }

      // Guard against overly huge single strokes (> 1200 pts) by simple stride downsampling
      let finalPoints = pts;
      if (finalPoints.length > 1200) {
        const step = Math.ceil(finalPoints.length / 900);
        const compact: Point[] = [];
        for (let i = 0; i < finalPoints.length; i += step) {
          compact.push(finalPoints[i]);
        }
        const last = finalPoints[finalPoints.length - 1];
        if (compact[compact.length - 1] !== last) compact.push(last);
        finalPoints = compact;
      }

      const committed: Stroke = {
        ...active.stroke,
        points: finalPoints,
      };

      // Synchronously append ONLY this 1 stroke to staticCanvas BEFORE clearing live dirty rect:
      // ZERO blink, ZERO shape jump, ZERO full-page redraw!
      if (staticCanvasRef.current) {
        const staticCtx = staticCanvasRef.current.getContext('2d');
        if (staticCtx) {
          appendSingleStroke(staticCtx, committed, imgSize, scale);
          renderedIdsRef.current = [...renderedIdsRef.current, committed.id];
          renderedSizeRef.current = { width: imgSize.width, height: imgSize.height };
        }
      }

      clearLiveDirtyRect();
      onCommit?.(committed);
    };

    const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
      const vp = viewportRef.current;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        refreshRect();
        const local = getLocalPos(e.clientX, e.clientY);
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        applyViewport(zoomAtPoint(vp, vp.scale * factor, local.x, local.y));
      } else {
        applyViewport({
          scale: vp.scale,
          panX: vp.panX - e.deltaX,
          panY: vp.panY - e.deltaY,
        });
      }
    };

    const initialVp = viewportRef.current;
    const initialTransformStyle: React.CSSProperties = {
      width: `${imageSize.width}px`,
      height: `${imageSize.height}px`,
      transform: `translate3d(${initialVp.panX}px, ${initialVp.panY}px, 0) scale(${initialVp.scale})`,
      transformOrigin: '0 0',
    };

    return (
      <div
        ref={containerRef}
        className={`ink-viewport ${interactive && toolMode !== 'pan' ? 'ink-cursor-draw' : 'ink-cursor-pan'}`}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onPointerOut={handlePointerLeave}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
      >
        {/* Unified GPU-composited stage: image + AI overlays + 2 lightweight 1x canvases (no mix-blend-mode!) */}
        <div
          ref={stageRef}
          className="ink-paper-layer"
          style={initialTransformStyle}
        >
          {imageUrl ? (
            <img
              src={imageUrl}
              alt="exam page"
              draggable={false}
              className="ink-paper-img"
              width={imageSize.width}
              height={imageSize.height}
            />
          ) : (
            <div className="ink-paper-placeholder">等待加载卷面…</div>
          )}

          {showOverlays &&
            overlays.map((ov) => (
              <div
                key={ov.id}
                className={`ink-overlay ink-overlay-${ov.kind}`}
                style={{
                  left: `${ov.x}px`,
                  top: `${ov.y}px`,
                  width: `${ov.width}px`,
                  height: `${ov.height}px`,
                }}
              >
                {ov.label}
              </div>
            ))}

          <canvas ref={staticCanvasRef} className="ink-stage-canvas" />
          <canvas ref={liveCanvasRef} className="ink-stage-canvas" />
        </div>

        <div ref={zoomBadgeRef} className="ink-zoom-badge">
          {Math.round(initialVp.scale * 100)}%
        </div>
      </div>
    );
  },
);
