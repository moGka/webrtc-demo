import { describe, expect, it } from 'vitest';
import {
  PEN_PALM_COOLDOWN_MS,
  isLikelyPalmContact,
  isTouchBlockedByPen,
} from './inputGuard';

describe('inputGuard', () => {
  it('blocks touch while pen is down, hovering, or within cooldown window', () => {
    expect(isTouchBlockedByPen(1000, true, false, 0)).toBe(true);
    expect(isTouchBlockedByPen(1000, false, true, 0)).toBe(true);
    expect(
      isTouchBlockedByPen(1000 + PEN_PALM_COOLDOWN_MS - 1, false, false, 1000),
    ).toBe(true);
  });

  it('allows touch when pen is inactive and cooldown has expired', () => {
    expect(isTouchBlockedByPen(1000, false, false, 0)).toBe(false);
    expect(
      isTouchBlockedByPen(1000 + PEN_PALM_COOLDOWN_MS, false, false, 1000),
    ).toBe(false);
  });

  it('identifies oversized palm contact patches without blocking fingers', () => {
    expect(isLikelyPalmContact(60, 20)).toBe(true);
    expect(isLikelyPalmContact(20, 55)).toBe(true);
    expect(isLikelyPalmContact(18, 18)).toBe(false);
    expect(isLikelyPalmContact(1, 1)).toBe(false);
  });
});
