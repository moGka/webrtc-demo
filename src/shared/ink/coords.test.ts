import { describe, expect, it } from 'vitest';
import {
  clampZoom,
  fitContainViewport,
  fitWidthViewport,
  hitTestStroke,
  imageToScreen,
  roundPoint,
  screenToImage,
  zoomAtPoint,
} from './coords';
import type { Stroke } from './schema';

describe('coords', () => {
  it('round-trips screenToImage and imageToScreen accurately', () => {
    const viewport = { scale: 1.75, panX: 42, panY: -18 };
    const img = screenToImage(310, 520, viewport);
    const scr = imageToScreen(img.x, img.y, viewport);
    expect(scr.x).toBeCloseTo(310, 6);
    expect(scr.y).toBeCloseTo(520, 6);
  });

  it('rounds coordinates to 0.1px and normalizes pressure', () => {
    expect(roundPoint(12.345, 67.891, 0)).toEqual([12.3, 67.9, 0.5]);
    expect(roundPoint(100.06, 200.04, 0.734)).toEqual([100.1, 200, 0.73]);
    expect(roundPoint(1, 2, 1.8)).toEqual([1, 2, 1]);
  });

  it('clamps zoom and preserves anchor during zoomAtPoint', () => {
    expect(clampZoom(0.05)).toBe(0.25);
    expect(clampZoom(20)).toBe(5);

    const vp = { scale: 1, panX: 10, panY: 20 };
    const before = screenToImage(300, 400, vp);
    const next = zoomAtPoint(vp, 2.5, 300, 400);
    const after = screenToImage(300, 400, next);
    expect(after.x).toBeCloseTo(before.x, 5);
    expect(after.y).toBeCloseTo(before.y, 5);
  });

  it('computes fitContain and fitWidth viewports', () => {
    const size = { width: 1240, height: 1754 };
    const contain = fitContainViewport(800, 900, size, 20);
    expect(contain.scale).toBeCloseTo((900 - 40) / 1754, 4);
    expect(contain.panX).toBeGreaterThan(0);

    const widthFit = fitWidthViewport(800, 900, size, 12);
    expect(widthFit.scale).toBeCloseTo((800 - 24) / 1240, 4);
  });

  it('hit-tests strokes in image space', () => {
    const strokes: Stroke[] = [
      {
        id: 's1',
        submissionId: 'sub-001',
        page: 1,
        tool: 'pen',
        color: '#dc2626',
        width: 6,
        points: [
          [100, 100, 0.5],
          [300, 100, 0.5],
        ],
      },
      {
        id: 's2',
        submissionId: 'sub-001',
        page: 1,
        tool: 'pen',
        color: '#2563eb',
        width: 6,
        points: [[500, 500, 0.5]],
      },
    ];
    expect(hitTestStroke(strokes, 200, 108, 12)?.id).toBe('s1');
    expect(hitTestStroke(strokes, 505, 505, 12)?.id).toBe('s2');
    expect(hitTestStroke(strokes, 200, 300, 12)).toBeNull();
  });
});
