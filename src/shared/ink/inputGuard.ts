export const PEN_PALM_COOLDOWN_MS = 450;
export const MAX_FINGER_CONTACT_PX = 45;

/**
 * Block touch inputs while stylus is touching, hovering, or just lifted
 * so resting palms never drag/pinch/draw during active handwriting.
 */
export function isTouchBlockedByPen(
  now: number,
  penDown: boolean,
  penHovering: boolean,
  lastPenActivityAt: number,
): boolean {
  if (penDown || penHovering) return true;
  if (lastPenActivityAt > 0 && now - lastPenActivityAt < PEN_PALM_COOLDOWN_MS) {
    return true;
  }
  return false;
}

/**
 * Heuristic to ignore oversized palm contact patches on capacitive touchscreens.
 */
export function isLikelyPalmContact(width: number, height: number): boolean {
  if (Number.isFinite(width) && width > MAX_FINGER_CONTACT_PX) return true;
  if (Number.isFinite(height) && height > MAX_FINGER_CONTACT_PX) return true;
  return false;
}
