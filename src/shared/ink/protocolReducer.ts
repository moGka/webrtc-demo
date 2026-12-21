import type { PadToHostMessage, Stroke, SubmissionSummary } from './schema';

export interface HostInkState {
  submissionId: string;
  page: number;
  contextSeq: number;
  strokesBySubmission: Record<string, Record<number, Stroke[]>>;
  liveStrokes: Record<string, Stroke>;
  liveSeqById: Record<string, number>;
  dirtySubmissions: string[];
  lastEvent: string;
}

export type HostInkAction =
  | { type: 'INIT_SUBMISSIONS'; submissions: SubmissionSummary[] }
  | { type: 'SET_CONTEXT'; submissionId: string; page: number }
  | { type: 'PAD_MESSAGE'; message: PadToHostMessage }
  | { type: 'HOST_ADD_STROKE'; stroke: Stroke }
  | { type: 'HOST_UNDO' }
  | { type: 'HOST_CLEAR_PAGE' }
  | { type: 'HOST_DELETE_STROKE'; id: string }
  | { type: 'MARK_SAVED'; submissionId: string };

export interface ReducerResult {
  state: HostInkState;
  effects: HostInkEffect[];
}

export type HostInkEffect =
  | { type: 'ACK_STROKE'; id: string; submissionId: string; page: number }
  | { type: 'REJECT_STROKE'; id: string; reason: string }
  | { type: 'BROADCAST_REMOVED'; id: string; submissionId: string; page: number }
  | { type: 'NAV_REQUEST'; direction: 'next' | 'prev'; contextSeq: number }
  | { type: 'SCHEDULE_SAVE'; submissionId: string };

export function createInitialHostInkState(
  submissionId = 'sub-001',
  page = 1,
): HostInkState {
  return {
    submissionId,
    page,
    contextSeq: 1,
    strokesBySubmission: {},
    liveStrokes: {},
    liveSeqById: {},
    dirtySubmissions: [],
    lastEvent: 'init',
  };
}

function addDirty(list: string[], submissionId: string): string[] {
  return list.includes(submissionId) ? list : [...list, submissionId];
}

export function getPageStrokes(
  state: HostInkState,
  submissionId: string,
  page: number,
): Stroke[] {
  return state.strokesBySubmission[submissionId]?.[page] ?? [];
}

function setPageStrokes(
  map: Record<string, Record<number, Stroke[]>>,
  submissionId: string,
  page: number,
  strokes: Stroke[],
): Record<string, Record<number, Stroke[]>> {
  return {
    ...map,
    [submissionId]: {
      ...(map[submissionId] ?? {}),
      [page]: strokes,
    },
  };
}

export function reduceHostInk(
  state: HostInkState,
  action: HostInkAction,
): ReducerResult {
  switch (action.type) {
    case 'INIT_SUBMISSIONS': {
      const nextMap: Record<string, Record<number, Stroke[]>> = {};
      for (const sub of action.submissions) {
        nextMap[sub.id] = {};
        for (const p of sub.pages) {
          nextMap[sub.id][p.page] = p.strokes;
        }
      }
      return {
        state: {
          ...state,
          strokesBySubmission: nextMap,
          dirtySubmissions: [],
          lastEvent: `loaded ${action.submissions.length} submissions`,
        },
        effects: [],
      };
    }

    case 'SET_CONTEXT': {
      if (
        action.submissionId === state.submissionId &&
        action.page === state.page
      ) {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          submissionId: action.submissionId,
          page: action.page,
          contextSeq: state.contextSeq + 1,
          liveStrokes: {},
          liveSeqById: {},
          lastEvent: `context -> ${action.submissionId} p.${action.page}`,
        },
        effects: [],
      };
    }

    case 'PAD_MESSAGE': {
      const msg = action.message;
      if (msg.type === 'stroke:live') {
        // Strictly ignore live previews that do not match the current context
        if (
          msg.submissionId !== state.submissionId ||
          msg.page !== state.page
        ) {
          return {
            state: {
              ...state,
              lastEvent: `ignored stale live ${msg.submissionId} p.${msg.page}`,
            },
            effects: [],
          };
        }
        const prevSeq = state.liveSeqById[msg.id] ?? -1;
        if (msg.seq < prevSeq) {
          return { state, effects: [] };
        }
        const existing = state.liveStrokes[msg.id];
        const mergedPoints = existing
          ? [...existing.points, ...msg.points]
          : [...msg.points];
        return {
          state: {
            ...state,
            liveStrokes: {
              ...state.liveStrokes,
              [msg.id]: {
                id: msg.id,
                submissionId: msg.submissionId,
                page: msg.page,
                tool: msg.tool,
                color: msg.color,
                width: msg.width,
                points: mergedPoints,
              },
            },
            liveSeqById: {
              ...state.liveSeqById,
              [msg.id]: msg.seq,
            },
            lastEvent: `live ${msg.id.slice(0, 6)} +${msg.points.length}pts`,
          },
          effects: [],
        };
      }

      if (msg.type === 'stroke:commit') {
        const stroke = msg.stroke;
        // Route strictly by stroke.submissionId and stroke.page to prevent cross-student contamination!
        const targetStrokes = getPageStrokes(
          state,
          stroke.submissionId,
          stroke.page,
        );
        const alreadyExists = targetStrokes.some((s) => s.id === stroke.id);

        const nextLive = { ...state.liveStrokes };
        const nextLiveSeq = { ...state.liveSeqById };
        delete nextLive[stroke.id];
        delete nextLiveSeq[stroke.id];

        if (alreadyExists) {
          return {
            state: {
              ...state,
              liveStrokes: nextLive,
              liveSeqById: nextLiveSeq,
              lastEvent: `dedup commit ${stroke.id.slice(0, 6)}`,
            },
            effects: [
              {
                type: 'ACK_STROKE',
                id: stroke.id,
                submissionId: stroke.submissionId,
                page: stroke.page,
              },
            ],
          };
        }

        const nextMap = setPageStrokes(
          state.strokesBySubmission,
          stroke.submissionId,
          stroke.page,
          [...targetStrokes, stroke],
        );

        return {
          state: {
            ...state,
            strokesBySubmission: nextMap,
            liveStrokes: nextLive,
            liveSeqById: nextLiveSeq,
            dirtySubmissions: addDirty(
              state.dirtySubmissions,
              stroke.submissionId,
            ),
            lastEvent: `commit ${stroke.submissionId} p.${stroke.page} ${stroke.id.slice(0, 6)}`,
          },
          effects: [
            {
              type: 'ACK_STROKE',
              id: stroke.id,
              submissionId: stroke.submissionId,
              page: stroke.page,
            },
            { type: 'SCHEDULE_SAVE', submissionId: stroke.submissionId },
          ],
        };
      }

      if (msg.type === 'stroke:delete') {
        const targetStrokes = getPageStrokes(state, msg.submissionId, msg.page);
        const nextPage = targetStrokes.filter((s) => s.id !== msg.id);
        if (nextPage.length === targetStrokes.length) {
          return {
            state,
            effects: [
              {
                type: 'BROADCAST_REMOVED',
                id: msg.id,
                submissionId: msg.submissionId,
                page: msg.page,
              },
            ],
          };
        }
        return {
          state: {
            ...state,
            strokesBySubmission: setPageStrokes(
              state.strokesBySubmission,
              msg.submissionId,
              msg.page,
              nextPage,
            ),
            dirtySubmissions: addDirty(state.dirtySubmissions, msg.submissionId),
            lastEvent: `delete ${msg.id.slice(0, 6)}`,
          },
          effects: [
            {
              type: 'BROADCAST_REMOVED',
              id: msg.id,
              submissionId: msg.submissionId,
              page: msg.page,
            },
            { type: 'SCHEDULE_SAVE', submissionId: msg.submissionId },
          ],
        };
      }

      if (msg.type === 'nav:request') {
        return {
          state: {
            ...state,
            lastEvent: `nav:request ${msg.direction}`,
          },
          effects: [
            {
              type: 'NAV_REQUEST',
              direction: msg.direction,
              contextSeq: msg.contextSeq,
            },
          ],
        };
      }

      return { state, effects: [] };
    }

    case 'HOST_ADD_STROKE': {
      const s = action.stroke;
      const target = getPageStrokes(state, s.submissionId, s.page);
      if (target.some((item) => item.id === s.id)) {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          strokesBySubmission: setPageStrokes(
            state.strokesBySubmission,
            s.submissionId,
            s.page,
            [...target, s],
          ),
          dirtySubmissions: addDirty(state.dirtySubmissions, s.submissionId),
          lastEvent: `host stroke ${s.id.slice(0, 6)}`,
        },
        effects: [{ type: 'SCHEDULE_SAVE', submissionId: s.submissionId }],
      };
    }

    case 'HOST_DELETE_STROKE': {
      const target = getPageStrokes(state, state.submissionId, state.page);
      const next = target.filter((s) => s.id !== action.id);
      if (next.length === target.length) return { state, effects: [] };
      return {
        state: {
          ...state,
          strokesBySubmission: setPageStrokes(
            state.strokesBySubmission,
            state.submissionId,
            state.page,
            next,
          ),
          dirtySubmissions: addDirty(state.dirtySubmissions, state.submissionId),
          lastEvent: `host delete ${action.id.slice(0, 6)}`,
        },
        effects: [
          {
            type: 'BROADCAST_REMOVED',
            id: action.id,
            submissionId: state.submissionId,
            page: state.page,
          },
          { type: 'SCHEDULE_SAVE', submissionId: state.submissionId },
        ],
      };
    }

    case 'HOST_UNDO': {
      const target = getPageStrokes(state, state.submissionId, state.page);
      if (target.length === 0) return { state, effects: [] };
      const removed = target[target.length - 1];
      return {
        state: {
          ...state,
          strokesBySubmission: setPageStrokes(
            state.strokesBySubmission,
            state.submissionId,
            state.page,
            target.slice(0, -1),
          ),
          dirtySubmissions: addDirty(state.dirtySubmissions, state.submissionId),
          lastEvent: `host undo ${removed.id.slice(0, 6)}`,
        },
        effects: [
          {
            type: 'BROADCAST_REMOVED',
            id: removed.id,
            submissionId: state.submissionId,
            page: state.page,
          },
          { type: 'SCHEDULE_SAVE', submissionId: state.submissionId },
        ],
      };
    }

    case 'HOST_CLEAR_PAGE': {
      const target = getPageStrokes(state, state.submissionId, state.page);
      if (target.length === 0) return { state, effects: [] };
      return {
        state: {
          ...state,
          strokesBySubmission: setPageStrokes(
            state.strokesBySubmission,
            state.submissionId,
            state.page,
            [],
          ),
          dirtySubmissions: addDirty(state.dirtySubmissions, state.submissionId),
          lastEvent: `host clear p.${state.page}`,
        },
        effects: [
          ...target.map(
            (s): HostInkEffect => ({
              type: 'BROADCAST_REMOVED',
              id: s.id,
              submissionId: state.submissionId,
              page: state.page,
            }),
          ),
          { type: 'SCHEDULE_SAVE', submissionId: state.submissionId },
        ],
      };
    }

    case 'MARK_SAVED': {
      return {
        state: {
          ...state,
          dirtySubmissions: state.dirtySubmissions.filter(
            (id) => id !== action.submissionId,
          ),
          lastEvent: `saved ${action.submissionId}`,
        },
        effects: [],
      };
    }
  }
}
