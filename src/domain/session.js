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

function matchesSessionTarget(sessionRef, targetRef) {
  if (!sessionRef || !targetRef) return false;
  if (sessionRef.type !== targetRef.type) return false;
  if (!targetRef.id || sessionRef.id !== targetRef.id) return false;
  if (targetRef.type === 'unit' && targetRef.packId && sessionRef.packId) {
    return sessionRef.packId === targetRef.packId;
  }
  return true;
}

/**
 * Resolve contextual metadata for the currently active session:
 * - Unit status (untouched/learning/reviewing/mastered) & recommended minutes
 * - Task estimate
 * - Previous nextStep and position from task / latest matching session
 */
export function resolveSessionContext({
  activeSession = null,
  sessions = [],
  tasks = [],
  unitProgress = [],
  pack = null,
} = {}) {
  const ref = activeSession?.ref || null;
  const targetType = ref?.type || null;

  let unit = null;
  let progress = null;
  let task = null;

  if (targetType === 'unit' && ref?.id) {
    unit = pack?.units?.find((u) => u && u.id === ref.id) || null;
    const packId = ref.packId || pack?.packId || null;
    const progressId = packId ? `${packId}:${ref.id}` : null;
    progress =
      (unitProgress || []).find(
        (up) =>
          up &&
          !up.deletedAt &&
          ((progressId && up.id === progressId) ||
            (up.unitId === ref.id && (!packId || up.packId === packId)))
      ) || null;
  } else if (targetType === 'task' && ref?.id) {
    task = (tasks || []).find((tk) => tk && !tk.deletedAt && tk.id === ref.id) || null;
  }

  let latestNextStep = null;
  let latestPosition = null;
  if (ref && (targetType === 'unit' || targetType === 'task')) {
    const matching = (sessions || [])
      .filter(
        (s) =>
          s &&
          !s.deletedAt &&
          s.id !== activeSession?.id &&
          matchesSessionTarget(s.ref, ref)
      )
      .slice()
      .sort((a, b) => {
        const ta = new Date(a.endedAt || a.createdAt || 0).getTime();
        const tb = new Date(b.endedAt || b.createdAt || 0).getTime();
        return tb - ta;
      });

    for (const s of matching) {
      if (!latestNextStep && typeof s.nextStep === 'string' && s.nextStep.trim()) {
        latestNextStep = s.nextStep.trim();
      }
      if (!latestPosition && typeof s.position === 'string' && s.position.trim()) {
        latestPosition = s.position.trim();
      }
      if (latestNextStep && latestPosition) break;
    }
  }

  const activePrevPos =
    typeof activeSession?.prevPosition === 'string' && activeSession.prevPosition.trim()
      ? activeSession.prevPosition.trim()
      : null;

  const taskNextStep =
    typeof task?.nextStep === 'string' && task.nextStep.trim() ? task.nextStep.trim() : null;
  const taskPosition =
    typeof task?.position === 'string' && task.position.trim() ? task.position.trim() : null;

  const estimatedMin =
    targetType === 'unit'
      ? Number(unit?.estimatedMin) > 0
        ? Number(unit.estimatedMin)
        : null
      : targetType === 'task'
        ? Number(task?.estimateMin) > 0
          ? Number(task.estimateMin)
          : null
        : null;

  return {
    targetType,
    unit,
    unitProgress: progress,
    unitStatus: targetType === 'unit' ? progress?.status || 'untouched' : null,
    task,
    estimatedMin,
    prevNextStep: targetType === 'task' ? taskNextStep || latestNextStep : latestNextStep,
    prevPosition: activePrevPos || taskPosition || latestPosition,
  };
}

/**
 * Discard the active session without writing any session record
 * and without mutating tasks, unitProgress, dayLogs, or todos.
 */
export async function discardActiveSession(store) {
  const active = store.getActiveSession();
  if (!active) {
    return { discarded: false, sessionId: null };
  }
  await store.clearActiveSession();
  return { discarded: true, sessionId: active.id || null };
}
