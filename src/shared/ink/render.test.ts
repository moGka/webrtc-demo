import { describe, expect, it } from 'vitest';
import {
  computeLiveCanvasScale,
  computeStageCanvasScale,
} from './render';

describe('render canvas scaling', () => {
  it('caps static stage canvas at 2600px max edge for Android GPU safety', () => {
    const scale = computeStageCanvasScale({ width: 2000, height: 1413 }, 2);
    expect(scale).toBeCloseTo(1.3, 4);
    expect(Math.round(2000 * scale)).toBe(2600);
  });

  it('caps live canvas at 1.0x (<= 2000px max edge) for low latency', () => {
    expect(computeLiveCanvasScale({ width: 2000, height: 1413 })).toBe(1);
    expect(computeLiveCanvasScale({ width: 4000, height: 2800 })).toBe(0.5);
    expect(computeLiveCanvasScale({ width: 1200, height: 900 })).toBe(1);
  });
});
