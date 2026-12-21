import { describe, expect, it } from 'vitest';
import {
  computeLiveCanvasScale,
  computeStageCanvasScale,
  expandDirtyRect,
  getAppendedStrokes,
} from './render';
import type { Stroke } from './schema';

const mk = (id: string): Stroke => ({
  id,
  submissionId: 'sub-001',
  page: 1,
  tool: 'pen',
  color: '#dc2626',
  width: 6,
  points: [[10, 10, 0.5]],
});

describe('render helpers', () => {
  it('caps both static and live stage canvases at 1.0x (<= 2000px max edge)', () => {
    expect(computeStageCanvasScale({ width: 2000, height: 1413 })).toBe(1);
    expect(computeStageCanvasScale({ width: 4000, height: 2800 })).toBe(0.5);
    expect(computeLiveCanvasScale({ width: 2000, height: 1413 })).toBe(1);
    expect(computeLiveCanvasScale({ width: 1200, height: 900 })).toBe(1);
  });

  it('detects append-only stroke updates vs full redraws', () => {
    const s1 = mk('a');
    const s2 = mk('b');
    const s3 = mk('c');
    expect(getAppendedStrokes(['a', 'b'], [s1, s2])).toEqual([]);
    expect(getAppendedStrokes(['a'], [s1, s2, s3])).toEqual([s2, s3]);
    // Undo / delete / replace -> null (full redraw required)
    expect(getAppendedStrokes(['a', 'b'], [s1])).toBeNull();
    expect(getAppendedStrokes(['a', 'b'], [s1, s3])).toBeNull();
  });

  it('expands dirty bounding rects to cover new stroke points', () => {
    const r1 = expandDirtyRect(null, [100, 100, 0.5], 6);
    const r2 = expandDirtyRect(r1, [200, 50, 0.5], 6);
    expect(r2.x).toBeCloseTo(100 - 14);
    expect(r2.y).toBeCloseTo(50 - 14);
    expect(r2.x + r2.w).toBeCloseTo(200 + 14);
    expect(r2.y + r2.h).toBeCloseTo(100 + 14);
  });
});
