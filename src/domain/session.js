import { sanitizeAllowedHref } from '../content/loader.js';
import { formatLocalISO, getDayKey, getDurationMinutesFloor } from './daykey.js';
import { computeUnitCoverage, getUnitQuestionIds } from './mastery.js';
import { FE_SITE_Q_UNIT_MAP } from './quiz.js';
import { applySelfRatingToSchedule } from './review.js';
import {
  addCompletedTodayEntry,
  removeCompletedTodayEntry,
  setDayLogMinLineDone,
} from './today.js';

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
      : targetType === 'review'
        ? 5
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

/**
 * Determine whether a recorded session should carry `demoTrial: true` (P1-B):
 * ONLY when the studied target itself is a demo-seeded entity (`demo: true`).
 * User-created or user-edited tasks/units recorded while demoMode is active
 * must NEVER be tagged as demoTrial so they survive clearDemoData().
 */
export function isDemoSessionTarget({ activeSession = null, prevTask = null, prevUnitProgress = null } = {}) {
  const refType = activeSession?.ref?.type || null;
  if (refType === 'task') {
    return prevTask?.demo === true;
  }
  if (refType === 'unit') {
    return prevUnitProgress?.demo === true;
  }
  return false;
}

/**
 * Persist a completed session and its related entity updates atomically/idempotently:
 * - P1-A: Preserves existing `demo: true` flag on tasks and unitProgress (never strips demo on measure/complete).
 * - P1-B: Tags `demoTrial: true` ONLY when the studied target has `demo: true`.
 * - P1-C: Captures pre-write baseline once in `baseline` and rolls back partial writes on error
 *         so retries after QuotaExceededError never double-count unitProgress totalMin or review stage.
 */
export async function saveSessionReflection({
  store,
  activeSession,
  endedAtMs,
  dayStartHour = 4,
  rating = null,
  nextStep = null,
  position = null,
  markDone = false,
  title = '',
  baseline = null,
}) {
  const effectiveMs = computeActiveElapsedMs(activeSession, endedAtMs);
  const durationMin = getDurationMinutesFloor(effectiveMs);
  const endDate = new Date(endedAtMs);
  const endIso = formatLocalISO(endDate);
  const startDate = new Date(activeSession.startedAtMs);
  const startIso = activeSession.startedAt || formatLocalISO(startDate);
  const dayKey = getDayKey(endDate, dayStartHour);

  const isExam = activeSession.trackId === 'exam' && activeSession.ref?.type === 'unit';
  const isTask = activeSession.ref?.type === 'task';
  const isMinLine = activeSession.ref?.type === 'minline';

  // Finalize pauses array if ended while paused
  let totalPausedMs = Number(activeSession.pausedMs) || 0;
  const pauses = Array.isArray(activeSession.pauses) ? activeSession.pauses.slice() : [];
  if (activeSession.pausedAtMs != null) {
    const extraPause = Math.max(0, endedAtMs - Number(activeSession.pausedAtMs));
    totalPausedMs += extraPause;
    pauses.push({
      at: formatLocalISO(new Date(activeSession.pausedAtMs)),
      resumedAt: endIso,
    });
  }

  const refClean = activeSession.ref
    ? {
        type: activeSession.ref.type,
        id: activeSession.ref.id || null,
        packId: activeSession.ref.packId || null,
        ...(activeSession.ref.type === 'review' && Array.isArray(activeSession.ref.unitIds)
          ? { unitIds: activeSession.ref.unitIds.slice() }
          : {}),
        ...(activeSession.ref.type === 'review' && Array.isArray(activeSession.ref.questionIds)
          ? { questionIds: activeSession.ref.questionIds.slice() }
          : {}),
      }
    : null;

  const progressId =
    isExam && activeSession.ref?.id && activeSession.ref?.packId
      ? `${activeSession.ref.packId}:${activeSession.ref.id}`
      : null;

  // Capture pre-write baseline ONLY ONCE across retries (P1-C)
  let prevUnitProgress;
  let prevTask;
  let prevMinLineDone;
  if (baseline && baseline.captured) {
    prevUnitProgress = baseline.prevUnitProgress;
    prevTask = baseline.prevTask;
    prevMinLineDone = baseline.prevMinLineDone;
  } else {
    const rawUnit = progressId ? await store.get('unitProgress', progressId) : null;
    const rawTask =
      isTask && activeSession.ref?.id ? await store.get('tasks', activeSession.ref.id) : null;
    const existingDayLog = await store.get('dayLogs', dayKey);
    prevUnitProgress = rawUnit ? structuredClone(rawUnit) : null;
    prevTask = rawTask ? structuredClone(rawTask) : null;
    prevMinLineDone = Boolean(existingDayLog?.minLineDone);
    if (baseline) {
      baseline.captured = true;
      baseline.prevUnitProgress = prevUnitProgress;
      baseline.prevTask = prevTask;
      baseline.prevMinLineDone = prevMinLineDone;
    }
  }

  const shouldTagDemoTrial = isDemoSessionTarget({
    activeSession,
    prevTask,
    prevUnitProgress,
  });

  let wroteUnitProgress = false;
  let wroteTask = false;
  let addedCompletedItemId = null;
  let wroteMinLineDone = false;

  try {
    // P1-1: Write related entities FIRST, then write session body LAST
    if (isExam && progressId) {
      const reviewed = applySelfRatingToSchedule(prevUnitProgress, rating, dayKey);
      const prevStatus = prevUnitProgress?.status || 'untouched';
      await store.put('unitProgress', {
        ...(prevUnitProgress || {
          id: progressId,
          packId: activeSession.ref.packId,
          unitId: activeSession.ref.id,
          passed: false,
          passedAt: null,
          masteredAt: null,
          revisit: false,
          failStreak: 0,
          mandatoryNextDayReview: false,
          lastQuizOutcome: null,
          passSource: null,
          passCycle: { startedAt: null },
          coverage: null,
          legacyReview: null,
        }),
        id: progressId,
        packId: activeSession.ref.packId,
        unitId: activeSession.ref.id,
        ...(prevUnitProgress?.demo === true ? { demo: true } : {}),
        status: prevStatus === 'untouched' ? 'learning' : prevStatus,
        review: reviewed.review,
        lastSelfRating: reviewed.lastSelfRating,
        lastStudiedAt: endIso,
        totalMin: (prevUnitProgress?.totalMin || 0) + durationMin,
        updatedAt: endIso,
        deletedAt: null,
      });
      wroteUnitProgress = true;
      if (markDone) {
        const itemId = `unit:${activeSession.ref.packId}:${activeSession.ref.id}`;
        await addCompletedTodayEntry(store, dayKey, {
          itemId,
          excludeId: progressId,
          slot: 'exam',
          trackId: 'exam',
          ref: { type: 'unit', id: activeSession.ref.id, packId: activeSession.ref.packId },
          title,
          isReview: false,
          prevProgress: prevUnitProgress ? { ...prevUnitProgress } : null,
        });
        addedCompletedItemId = itemId;
      }
    } else if (isTask && prevTask) {
      await store.put('tasks', {
        ...prevTask,
        nextStep: nextStep ?? prevTask.nextStep,
        position: position ?? prevTask.position,
        status: markDone ? 'done' : prevTask.status,
        doneAt: markDone ? endIso : prevTask.doneAt,
        updatedAt: endIso,
      });
      wroteTask = true;
      if (markDone) {
        const itemId = `task:${prevTask.id}`;
        const slot = prevTask.trackId === 'research' ? 'research' : 'assignment';
        await addCompletedTodayEntry(store, dayKey, {
          itemId,
          excludeId: prevTask.id,
          slot,
          trackId: prevTask.trackId,
          ref: { type: 'task', id: prevTask.id },
          title:
            prevTask.trackId === 'research' && (nextStep || prevTask.nextStep)
              ? nextStep || prevTask.nextStep
              : prevTask.title,
          subtitle:
            prevTask.trackId === 'research' && (nextStep || prevTask.nextStep)
              ? prevTask.title
              : null,
        });
        addedCompletedItemId = itemId;
      }
    } else if (isMinLine) {
      await setDayLogMinLineDone(store, dayKey, true);
      wroteMinLineDone = true;
    }

    // Write session record LAST (idempotent via pre-generated session ID; P1-B demoTrial only on demo target)
    await store.put('sessions', {
      id: activeSession.id,
      trackId: activeSession.trackId,
      ref: refClean,
      startedAt: startIso,
      endedAt: endIso,
      pausedMs: totalPausedMs,
      pauses,
      rating,
      nextStep,
      position,
      source: 'timer',
      dayKey,
      ...(shouldTagDemoTrial ? { demoTrial: true } : {}),
      createdAt: endIso,
      updatedAt: endIso,
      deletedAt: null,
    });

    await store.clearActiveSession();

    return {
      dayKey,
      progressId,
      isExam,
      isTask,
      isMinLine,
      prevUnitProgress,
      prevTask,
      addedCompletedItemId,
      prevMinLineDone,
    };
  } catch (err) {
    // Best-effort rollback of partial writes before rethrowing (P1-C)
    try {
      if (addedCompletedItemId) {
        await removeCompletedTodayEntry(store, dayKey, addedCompletedItemId);
      }
      if (wroteUnitProgress && progressId) {
        if (prevUnitProgress) {
          await store.put('unitProgress', {
            ...prevUnitProgress,
            updatedAt: formatLocalISO(new Date()),
          });
        } else {
          await store.remove('unitProgress', progressId);
        }
      }
      if (wroteTask && prevTask) {
        await store.put('tasks', {
          ...prevTask,
          updatedAt: formatLocalISO(new Date()),
        });
      }
      if (wroteMinLineDone) {
        await setDayLogMinLineDone(store, dayKey, prevMinLineDone);
      }
    } catch {
      // Even if rollback fails under quota pressure, baseline snapshot prevents double-counting on retry
    }
    throw err;
  }
}

/**
 * Select the ordered `fe-site:N` question IDs to launch in a unit session's quiz link.
 * - When `activeQuestionIds` is supplied (e.g., consolidate weak-unit retry or Subject B 1-question step),
 *   uses those exact valid unit question IDs in order so step completion and launched questions match 1:1.
 * - Otherwise returns all remaining questions (or all unit questions if already covered) without a 5-question cap,
 *   unless an explicit positive integer `limit` is passed.
 */
export function selectSessionUnitQuizQuestionIds({
  unitId,
  activeQuestionIds = null,
  unitProgress = null,
  quizAttempts = [],
  pack = null,
  qUnitMap = FE_SITE_Q_UNIT_MAP,
  limit = null,
} = {}) {
  if (!unitId) return [];
  const unitQuestionIds = getUnitQuestionIds(unitId, { pack, qUnitMap });
  const unitQuestionSet = new Set(unitQuestionIds);

  if (Array.isArray(activeQuestionIds) && activeQuestionIds.length > 0) {
    const picked = [];
    const seen = new Set();
    for (const qId of activeQuestionIds) {
      if (typeof qId !== 'string' || seen.has(qId)) continue;
      if (!/^fe-site:\d+$/.test(qId)) continue;
      if (unitQuestionSet.size > 0 && !unitQuestionSet.has(qId)) continue;
      seen.add(qId);
      picked.push(qId);
    }
    if (picked.length > 0) return picked;
  }

  const cov = computeUnitCoverage(unitId, quizAttempts, {
    pack,
    qUnitMap,
    cycleStartedAt: unitProgress?.passCycle?.startedAt || null,
  });
  const remainingAll = cov.remainingIds.length > 0 ? cov.remainingIds : cov.questionIds;
  return Number.isInteger(limit) && limit > 0 ? remainingAll.slice(0, limit) : remainingAll.slice();
}

/**
 * Build the safe quiz URL (`?unit=...&ids=...&purpose=unit&from=note&back=...`) for a unit session.
 */
export function buildSessionUnitQuizHref({
  quizBase,
  unitId,
  activeQuestionIds = null,
  unitProgress = null,
  quizAttempts = [],
  pack = null,
  qUnitMap = FE_SITE_Q_UNIT_MAP,
  backUrl = null,
} = {}) {
  const safeBase = sanitizeAllowedHref(quizBase);
  if (!safeBase || !unitId) return { href: null, questionIds: [], questionNumbers: [] };

  const questionIds = selectSessionUnitQuizQuestionIds({
    unitId,
    activeQuestionIds,
    unitProgress,
    quizAttempts,
    pack,
    qUnitMap,
  });
  const questionNumbers = questionIds
    .map((qId) => {
      const m = /^fe-site:(\d+)$/.exec(String(qId));
      return m ? Number(m[1]) : null;
    })
    .filter((n) => n != null);

  try {
    const qu = new URL(safeBase);
    qu.searchParams.set('unit', unitId);
    if (questionNumbers.length > 0) {
      qu.searchParams.set('ids', questionNumbers.join(','));
    }
    qu.searchParams.set('purpose', 'unit');
    qu.searchParams.set('from', 'note');
    if (typeof backUrl === 'string' && /^https?:|^file:/.test(backUrl)) {
      qu.searchParams.set('back', backUrl);
    }
    return { href: qu.href, questionIds, questionNumbers };
  } catch {
    return { href: null, questionIds: [], questionNumbers: [] };
  }
}
