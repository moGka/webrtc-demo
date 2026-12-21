import { describe, expect, it } from 'vitest';
import { SignalingStore, StoreError } from './signalingStore';

const OFFER_V1 = { type: 'offer' as const, sdp: 'v=0\r\no=host1\r\n' };
const OFFER_V2 = { type: 'offer' as const, sdp: 'v=0\r\no=host2\r\n' };
const ANSWER_V1 = { type: 'answer' as const, sdp: 'v=0\r\no=pad1\r\n' };
const ANSWER_V2 = { type: 'answer' as const, sdp: 'v=0\r\no=pad2\r\n' };

describe('SignalingStore', () => {
  it('completes create -> single-use claim -> answer -> reconnect v2 -> delete lifecycle', () => {
    let clock = 1000;
    const store = new SignalingStore({ ttlMs: 60_000, now: () => clock });

    const created = store.createSession('sub-001', OFFER_V1);
    expect(created.version).toBe(1);
    expect(created.pairCode).toHaveLength(6);

    const claimed = store.claimSession(created.sessionId, created.pairToken);
    expect(claimed.offer).toEqual(OFFER_V1);
    expect(store.verifyPadToken(claimed.padToken)).toBe(true);

    // Single-use token rejects replay
    expect(() =>
      store.claimSession(created.sessionId, created.pairToken),
    ).toThrowError(StoreError);

    // Answer before put is null
    expect(store.getAnswer(created.sessionId, 1).answer).toBeNull();

    store.putAnswer(created.sessionId, claimed.padToken, 1, ANSWER_V1);
    expect(store.getAnswer(created.sessionId, 1).answer).toEqual(ANSWER_V1);

    // Reconnect: host publishes offer v2
    store.putOffer(created.sessionId, 2, OFFER_V2);
    expect(store.getAnswer(created.sessionId, 2).answer).toBeNull();

    // Pad rejects answering stale v1
    expect(() =>
      store.putAnswer(created.sessionId, claimed.padToken, 1, ANSWER_V1),
    ).toThrowError(/过期/);

    // Pad fetches v2 offer and answers
    expect(store.getOffer(created.sessionId, claimed.padToken, 1)).toEqual({
      version: 2,
      offer: OFFER_V2,
      hostIp: null,
    });
    store.putAnswer(created.sessionId, claimed.padToken, 2, ANSWER_V2);
    expect(store.getAnswer(created.sessionId, 2).answer).toEqual(ANSWER_V2);

    // Host closes session -> pad sees 410
    store.deleteSession(created.sessionId);
    expect(store.verifyPadToken(claimed.padToken)).toBe(false);
    expect(() =>
      store.getOffer(created.sessionId, claimed.padToken, 2),
    ).toThrowError(StoreError);
  });

  it('supports claim by 6-char pairCode (case-insensitive)', () => {
    const store = new SignalingStore();
    const created = store.createSession('sub-001', OFFER_V1);
    const claimed = store.claimByCode(created.pairCode.toLowerCase());
    expect(claimed.sessionId).toBe(created.sessionId);
    expect(claimed.offer).toEqual(OFFER_V1);
  });

  it('enforces TTL expiry', () => {
    let clock = 0;
    const store = new SignalingStore({ ttlMs: 1000, now: () => clock });
    const created = store.createSession('sub-001', OFFER_V1);
    clock = 2000;
    expect(() =>
      store.claimSession(created.sessionId, created.pairToken),
    ).toThrowError(/过期/);
  });

  it('enforces optimistic locking on annotation saves', () => {
    const store = new SignalingStore();
    const saved = store.saveAnnotations('sub-001', 1, [
      {
        page: 1,
        strokes: [
          {
            id: 's1',
            submissionId: 'sub-001',
            page: 1,
            tool: 'pen',
            color: '#dc2626',
            width: 5,
            points: [[10, 20, 0.5]],
          },
        ],
      },
    ]);
    expect(saved.version).toBe(2);

    try {
      store.saveAnnotations('sub-001', 1, []);
      throw new Error('Expected conflict');
    } catch (err) {
      expect(err).toBeInstanceOf(StoreError);
      expect((err as StoreError).status).toBe(409);
      expect((err as StoreError).code).toBe('VERSION_CONFLICT');
    }
  });
});
