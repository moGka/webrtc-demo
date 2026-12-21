import { describe, expect, it } from 'vitest';
import {
  createInitialHostInkState,
  getPageStrokes,
  reduceHostInk,
} from './protocolReducer';
import type { Stroke } from './schema';

const makeStroke = (overrides: Partial<Stroke> = {}): Stroke => ({
  id: 'stroke-1',
  submissionId: 'sub-001',
  page: 1,
  tool: 'pen',
  color: '#dc2626',
  width: 5,
  points: [
    [10, 10, 0.5],
    [40, 40, 0.6],
  ],
  ...overrides,
});

describe('protocolReducer', () => {
  it('deduplicates stroke:commit by stroke.id and acks again', () => {
    let state = createInitialHostInkState('sub-001', 1);
    const stroke = makeStroke();

    const r1 = reduceHostInk(state, {
      type: 'PAD_MESSAGE',
      message: { type: 'stroke:commit', contextSeq: 1, stroke },
    });
    state = r1.state;
    expect(getPageStrokes(state, 'sub-001', 1)).toHaveLength(1);
    expect(r1.effects.some((e) => e.type === 'ACK_STROKE')).toBe(true);
    expect(r1.effects.some((e) => e.type === 'SCHEDULE_SAVE')).toBe(true);

    // Duplicate delivery after reconnect
    const r2 = reduceHostInk(state, {
      type: 'PAD_MESSAGE',
      message: { type: 'stroke:commit', contextSeq: 1, stroke },
    });
    expect(getPageStrokes(r2.state, 'sub-001', 1)).toHaveLength(1);
    expect(r2.effects.some((e) => e.type === 'ACK_STROKE')).toBe(true);
    expect(r2.effects.some((e) => e.type === 'SCHEDULE_SAVE')).toBe(false);
  });

  it('prevents cross-student contamination when commit arrives after switching student', () => {
    let state = createInitialHostInkState('sub-001', 1);
    state = reduceHostInk(state, {
      type: 'SET_CONTEXT',
      submissionId: 'sub-002',
      page: 1,
    }).state;

    // Late commit from student A (sub-001) arrives while viewing student B (sub-002)
    const lateStroke = makeStroke({ id: 'late-a', submissionId: 'sub-001', page: 1 });
    const res = reduceHostInk(state, {
      type: 'PAD_MESSAGE',
      message: { type: 'stroke:commit', contextSeq: 1, stroke: lateStroke },
    });

    expect(getPageStrokes(res.state, 'sub-002', 1)).toHaveLength(0);
    expect(getPageStrokes(res.state, 'sub-001', 1)).toHaveLength(1);
    expect(res.state.dirtySubmissions).toContain('sub-001');
  });

  it('ignores stroke:live previews for inactive submission or page', () => {
    const state = createInitialHostInkState('sub-002', 1);
    const res = reduceHostInk(state, {
      type: 'PAD_MESSAGE',
      message: {
        type: 'stroke:live',
        id: 'live-1',
        contextSeq: 1,
        submissionId: 'sub-001',
        page: 1,
        tool: 'pen',
        color: '#dc2626',
        width: 5,
        points: [[1, 1, 0.5]],
        seq: 0,
      },
    });
    expect(Object.keys(res.state.liveStrokes)).toHaveLength(0);
  });

  it('merges live points and clears live stroke upon commit', () => {
    let state = createInitialHostInkState('sub-001', 1);
    state = reduceHostInk(state, {
      type: 'PAD_MESSAGE',
      message: {
        type: 'stroke:live',
        id: 's-live',
        contextSeq: 1,
        submissionId: 'sub-001',
        page: 1,
        tool: 'pen',
        color: '#dc2626',
        width: 5,
        points: [[10, 10, 0.5]],
        seq: 0,
      },
    }).state;
    state = reduceHostInk(state, {
      type: 'PAD_MESSAGE',
      message: {
        type: 'stroke:live',
        id: 's-live',
        contextSeq: 1,
        submissionId: 'sub-001',
        page: 1,
        tool: 'pen',
        color: '#dc2626',
        width: 5,
        points: [[20, 20, 0.5]],
        seq: 1,
      },
    }).state;
    expect(state.liveStrokes['s-live'].points).toHaveLength(2);

    state = reduceHostInk(state, {
      type: 'PAD_MESSAGE',
      message: {
        type: 'stroke:commit',
        contextSeq: 1,
        stroke: makeStroke({ id: 's-live' }),
      },
    }).state;
    expect(state.liveStrokes['s-live']).toBeUndefined();
    expect(getPageStrokes(state, 'sub-001', 1)).toHaveLength(1);
  });

  it('supports undo, delete, and clear with broadcast effects', () => {
    let state = createInitialHostInkState('sub-001', 1);
    state = reduceHostInk(state, {
      type: 'HOST_ADD_STROKE',
      stroke: makeStroke({ id: 'a' }),
    }).state;
    state = reduceHostInk(state, {
      type: 'HOST_ADD_STROKE',
      stroke: makeStroke({ id: 'b' }),
    }).state;

    const undone = reduceHostInk(state, { type: 'HOST_UNDO' });
    expect(getPageStrokes(undone.state, 'sub-001', 1).map((s) => s.id)).toEqual(['a']);
    expect(undone.effects[0]).toMatchObject({ type: 'BROADCAST_REMOVED', id: 'b' });

    const cleared = reduceHostInk(undone.state, { type: 'HOST_CLEAR_PAGE' });
    expect(getPageStrokes(cleared.state, 'sub-001', 1)).toHaveLength(0);
    expect(cleared.effects.some((e) => e.type === 'BROADCAST_REMOVED' && e.id === 'a')).toBe(true);
  });
});
