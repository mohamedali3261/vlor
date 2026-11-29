/** Bound a runway wheel gesture, yielding to normal page scroll at either end. */
export function runwayWheel(current: number, last: number, delta: number): { target: number; consume: boolean } {
  const max = Math.max(0, last);
  const position = Math.min(max, Math.max(0, current));
  if (!Number.isFinite(delta) || delta === 0 || (delta > 0 && position >= max) || (delta < 0 && position <= 0)) {
    return { target: position, consume: false };
  }
  return {
    target: Math.min(max, Math.max(0, position + Math.min(120, Math.max(-120, delta)) / 420)),
    consume: true,
  };
}

/**
 * Snap a finished drag to the nearest scent. A quick flick (velocity along the
 * collection in px/ms) travels one extra scent, like a native swipe carousel.
 */
export function runwayFlick(target: number, last: number, velocity: number, moved: number): number {
  const max = Math.max(0, last);
  const position = Math.min(max, Math.max(0, target));
  if (moved < 6) return Math.round(position);
  const flick = velocity > 0.5 ? 1 : velocity < -0.5 ? -1 : 0;
  return Math.min(max, Math.max(0, Math.round(position) + flick));
}
