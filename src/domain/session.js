/**
 * Pure session timing, stale detection, and compact-landscape helpers.
 * Kept DOM-free so they can be shared across routes and unit-tested directly in Node.
 */

/**
 * Compute elapsed milliseconds directly from wall-clock timestamps (never accumulated via setInterval).
 * Clamps negative elapsed (e.g. system clock moved backward) to 0.
 */
export function computeActiveElapsedMs(activeSession, nowMs = Date.now()) {
  if (!activeSession) return 0;
  const startedAtMs =
    Number(activeSession.startedAtMs) || Date.parse(activeSession.startedAt) || nowMs;
  const pausedMs = Number(activeSession.pausedMs) || 0;
  const currentPause =
    activeSession.pausedAtMs != null
      ? Math.max(0, nowMs - Number(activeSession.pausedAtMs))
      : 0;
  return Math.max(0, nowMs - startedAtMs - pausedMs - currentPause);
}

/**
 * Detect whether a running session is stale (Design 1-2):
 * - Active (not paused)
 * - Effective elapsed >= staleMin
 * - Idle time since lastActivityAtMs >= staleMin
 */
export function detectStaleSession(
  activeSession,
  { staleMin = 120, nowMs = Date.now() } = {}
) {
  const thresholdMin = Math.max(1, Number(staleMin) || 120);
  if (!activeSession || activeSession.pausedAtMs != null) {
    return {
      isStale: false,
      elapsedMs: 0,
      idleMs: 0,
      lastActivityAtMs: null,
      staleMin: thresholdMin,
    };
  }

  const staleMs = thresholdMin * 60000;
  const elapsedMs = computeActiveElapsedMs(activeSession, nowMs);
  const lastActivityAtMs =
    Number(activeSession.lastActivityAtMs) ||
    Number(activeSession.startedAtMs) ||
    Date.parse(activeSession.startedAt) ||
    nowMs;
  const idleMs = Math.max(0, nowMs - lastActivityAtMs);

  return {
    isStale: elapsedMs >= staleMs && idleMs >= staleMs,
    elapsedMs,
    idleMs,
    lastActivityAtMs,
    staleMin: thresholdMin,
  };
}

/**
 * Return true only for compact phone-sized landscape viewports (shorter edge <= 599px).
 * Prevents iPad landscape (e.g. 1180x820) and desktop windows from auto-entering Clock Mode
 * while still triggering on iPhone landscape (e.g. 852x393).
 */
export function isCompactLandscape(width, height) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  return w > h && Math.min(w, h) <= 599;
}
