import { addDays, diffDays, formatLocalISO } from './daykey.js';
import { FE_SITE_Q_UNIT_MAP, resolveAttemptUnitId } from './quiz.js';
import { REVIEW_INTERVALS } from './review.js';

export const DAILY_REVIEW_LIMIT = 3;
export const PASS_RATIO = 0.8;
export const PASS_RULE_VERSION = 3;
export const MASTERY_PASS_MIN = 4;
export const MASTERY_REVISIT_FAIL_STREAK = 2; // 2 consecutive failures -> mark revisit & advance
export const MASTERY_RETENTION_DAYS = 14;
export const MASTERY_RETENTION_ACCURACY = 80;

/**
 * Single source of truth for unit pass determination (0-2).
 * `status` is never used for pass checks; only quiz-driven `passed === true && !revisit`.
 */
export function isUnitPassed(up) {
  return Boolean(up && !up.deletedAt && up.passed === true && !up.revisit);
}

function compareQuestionIds(a, b) {
  const ma = /^fe-site:(\d+)$/.exec(String(a));
  const mb = /^fe-site:(\d+)$/.exec(String(b));
  if (ma && mb) return Number(ma[1]) - Number(mb[1]);
  return String(a).localeCompare(String(b));
}

/**
 * Return sorted `fe-site:N` question IDs assigned to `unitId` using `qUnitMap` + `pack.unitOverrides`.
 */
export function getUnitQuestionIds(
  unitId,
  { pack = null, qUnitMap = FE_SITE_Q_UNIT_MAP } = {}
) {
  if (!unitId) return [];
  const overrides = pack?.unitOverrides && typeof pack.unitOverrides === 'object' ? pack.unitOverrides : null;
  const ids = new Set();

  if (qUnitMap && typeof qUnitMap === 'object') {
    for (const [qNumStr, mappedUnit] of Object.entries(qUnitMap)) {
      const qKey = `fe-site:${qNumStr}`;
      const effectiveUnit =
        overrides && typeof overrides[qKey] === 'string' && overrides[qKey]
          ? overrides[qKey]
          : mappedUnit;
      if (effectiveUnit === unitId) {
        ids.add(qKey);
      }
    }
  }

  if (overrides) {
    for (const [qKey, mappedUnit] of Object.entries(overrides)) {
      if (mappedUnit === unitId && /^fe-site:\d+$/.test(qKey)) {
        ids.add(qKey);
      }
    }
  }

  return Array.from(ids).sort(compareQuestionIds);
}

/**
 * Return true when a unit has no quiz questions (or pack explicitly sets passRule: 'no_quiz').
 * Excluded from pass denominator, readiness check #1, and pace forecast; never auto-passed.
 */
export function isNoQuizUnit(unit, { pack = null, qUnitMap = FE_SITE_Q_UNIT_MAP } = {}) {
  if (!unit) return true;
  if (unit.passRule === 'no_quiz') return true;
  return getUnitQuestionIds(unit.id, { pack, qUnitMap }).length === 0;
}

/**
 * Required correct count for passing a unit of `total` questions: ceil(0.8 * n).
 * n=2->2, 3->3, 4->4, 5->4, 6->5, 7->6, 8->7.
 */
export function getRequiredPassCorrect(total) {
  const n = Math.max(0, Math.floor(Number(total) || 0));
  if (n === 0) return 0;
  return Math.ceil((n * Math.round(PASS_RATIO * 100)) / 100);
}

/**
 * Compute cumulative question coverage for a unit within the current pass cycle (P0-2).
 * - Counts all `fe-site:N` assigned to `unitId` (including pack.unitOverrides).
 * - Filters attempts to `at > cycleStartedAt` (if `cycleStartedAt` is null, includes all attempts including undated legacy ones).
 * - Counts ONLY the FIRST attempt per question within the cycle (prevents gaming via repetition).
 */
export function computeUnitCoverage(
  unitId,
  quizAttempts = [],
  { pack = null, qUnitMap = FE_SITE_Q_UNIT_MAP, cycleStartedAt = null } = {}
) {
  const questionIds = getUnitQuestionIds(unitId, { pack, qUnitMap });
  const questionSet = new Set(questionIds);
  const total = questionIds.length;
  const requiredCorrect = getRequiredPassCorrect(total);

  if (total === 0) {
    return {
      total: 0,
      answered: 0,
      correct: 0,
      ratio: 0,
      requiredCorrect: 0,
      allAnswered: false,
      remainingIds: [],
      questionIds: [],
      completedAt: null,
    };
  }

  const cycleStartMs =
    cycleStartedAt && Number.isFinite(Date.parse(cycleStartedAt))
      ? Date.parse(cycleStartedAt)
      : null;

  const matching = [];
  for (const att of quizAttempts || []) {
    if (!att || att.deletedAt || !att.q || att.syllabus === 'old-only') continue;
    const resolvedUnit = resolveAttemptUnitId(att, { pack, qUnitMap });
    if (resolvedUnit !== unitId) continue;
    if (!questionSet.has(att.q)) continue;

    if (cycleStartMs != null) {
      if (!att.at) continue; // undated legacy attempts count only in the first cycle (startedAt === null)
      const ms = Date.parse(att.at);
      if (!Number.isFinite(ms) || ms <= cycleStartMs) continue;
    }
    matching.push(att);
  }

  // Chronological order (undated legacy first, then ascending timestamp, then id)
  matching.sort((a, b) => {
    const ta = a.at && Number.isFinite(Date.parse(a.at)) ? Date.parse(a.at) : -1;
    const tb = b.at && Number.isFinite(Date.parse(b.at)) ? Date.parse(b.at) : -1;
    if (ta !== tb) return ta - tb;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });

  // First attempt per question within this cycle only
  const firstByQ = new Map();
  for (const att of matching) {
    if (!firstByQ.has(att.q)) {
      firstByQ.set(att.q, att);
    }
  }

  let correct = 0;
  let completedAt = null;
  let completedMs = -Infinity;
  for (const att of firstByQ.values()) {
    if (att.ok === true) correct += 1;
    if (att.at) {
      const ms = Date.parse(att.at);
      if (Number.isFinite(ms) && ms > completedMs) {
        completedMs = ms;
        completedAt = att.at;
      }
    }
  }
  const answered = firstByQ.size;
  const remainingIds = questionIds.filter((qId) => !firstByQ.has(qId));
  const allAnswered = answered >= total;
  const ratio = total > 0 ? correct / total : 0;

  return {
    total,
    answered,
    correct,
    ratio,
    requiredCorrect,
    allAnswered,
    remainingIds,
    questionIds,
    completedAt: allAnswered ? completedAt : null,
  };
}

/**
 * Compute unified per-unit score label using the exact unit question IDs (`getUnitQuestionIds`)
 * so Map row/detail score (`正解 C/N`) never contradicts pass coverage (`全N問中K問正解...`).
 * - Unpassed units: uses current pass-cycle coverage (`computeUnitCoverage`); returns null when 0 answered in cycle.
 * - Passed units: counts latest result per exact unit question ID (`unitQuestionIds`).
 * - No-quiz units (empty `unitQuestionIds`): falls back to `quizStats` when available.
 */
export function computeUnitDisplayScore(
  unitId,
  { progress = null, quizAttempts = [], quizStats = null, pack = null, qUnitMap = FE_SITE_Q_UNIT_MAP } = {}
) {
  if (!unitId) return null;
  const unitQuestionIds = getUnitQuestionIds(unitId, { pack, qUnitMap });
  if (unitQuestionIds.length === 0) {
    if (quizStats && quizStats.total > 0) {
      return {
        correct: quizStats.correct,
        total: quizStats.total,
        answered: quizStats.total,
        label: `正解 ${quizStats.correct}/${quizStats.total}`,
        source: 'legacy_stats',
      };
    }
    return null;
  }

  if (!isUnitPassed(progress)) {
    const cov = computeUnitCoverage(unitId, quizAttempts, {
      pack,
      qUnitMap,
      cycleStartedAt: progress?.passCycle?.startedAt || null,
    });
    if (cov.answered <= 0) return null;
    return {
      correct: cov.correct,
      total: cov.total,
      answered: cov.answered,
      label: `正解 ${cov.correct}/${cov.total}`,
      source: 'coverage',
    };
  }

  const questionSet = new Set(unitQuestionIds);
  const matching = [];
  for (const att of quizAttempts || []) {
    if (!att || att.deletedAt || !att.q || att.syllabus === 'old-only') continue;
    const resolvedUnit = resolveAttemptUnitId(att, { pack, qUnitMap });
    if (resolvedUnit !== unitId) continue;
    if (!questionSet.has(att.q)) continue;
    matching.push(att);
  }
  matching.sort((a, b) => {
    const ta = a.at && Number.isFinite(Date.parse(a.at)) ? Date.parse(a.at) : -1;
    const tb = b.at && Number.isFinite(Date.parse(b.at)) ? Date.parse(b.at) : -1;
    if (ta !== tb) return ta - tb;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
  const latestByQ = new Map();
  for (const att of matching) {
    latestByQ.set(att.q, att);
  }
  if (latestByQ.size === 0) return null;
  let correct = 0;
  for (const att of latestByQ.values()) {
    if (att.ok === true) correct += 1;
  }
  return {
    correct,
    total: unitQuestionIds.length,
    answered: latestByQ.size,
    label: `正解 ${correct}/${unitQuestionIds.length}`,
    source: 'unit_questions',
  };
}

/**
 * Evaluate a completed unit quiz cycle (core decision logic used by evaluateUnitCoverage).
 * Rules (P0-2):
 * - correct >= ceil(0.8 * total): passed -> reviewing, stage 0 (+1d), clear failStreak/revisit
 * - < 80% (borderline removed):
 *   - 1st failure: learning, failStreak = 1, returnToVisual = true
 *   - 2nd consecutive failure: revisit = true ("要再訪"), reviewing (+1d), advancePastUnit = true
 */
export function evaluateUnitQuizBatch(
  currentProgress,
  { correct = 0, total = 5, todayKey } = {}
) {
  if (!todayKey) throw new Error('todayKey is required');
  const prev = currentProgress || {};
  const safeTotal = Math.max(1, Math.floor(Number(total) || 0));
  const safeCorrect = Math.max(0, Math.min(safeTotal, Math.floor(Number(correct) || 0)));
  const requiredCorrect = getRequiredPassCorrect(safeTotal);
  const isPass = safeCorrect >= requiredCorrect;

  if (isPass) {
    return {
      status: prev.status === 'mastered' ? 'mastered' : 'reviewing',
      passed: true,
      passedAt: prev.passedAt || todayKey,
      revisit: false,
      failStreak: 0,
      mandatoryNextDayReview: false,
      returnToVisual: false,
      retryDifferentQuestions: false,
      advancePastUnit: false,
      outcome: 'passed',
      review:
        prev.status === 'mastered'
          ? prev.review || {
              stage: REVIEW_INTERVALS.length - 1,
              dueOn: null,
              lastResult: 'pass',
              source: 'quiz',
            }
          : {
              stage: 0,
              dueOn: addDays(todayKey, REVIEW_INTERVALS[0]),
              lastRating: 3,
              lastResult: 'pass',
              source: 'quiz',
            },
    };
  }

  // Below 80%: failure (borderline pass removed)
  const nextFailStreak = (Number(prev.failStreak) || 0) + 1;
  if (nextFailStreak >= MASTERY_REVISIT_FAIL_STREAK) {
    return {
      status: 'reviewing',
      passed: false,
      passedAt: prev.passedAt || null,
      revisit: true,
      failStreak: nextFailStreak,
      mandatoryNextDayReview: false,
      returnToVisual: true,
      retryDifferentQuestions: false,
      advancePastUnit: true,
      outcome: 'revisit',
      review: {
        stage: 0,
        dueOn: addDays(todayKey, REVIEW_INTERVALS[0]),
        lastRating: 1,
        lastResult: 'revisit',
        source: 'quiz',
      },
    };
  }

  return {
    status: 'learning',
    passed: false,
    passedAt: prev.passedAt || null,
    revisit: false,
    failStreak: nextFailStreak,
    mandatoryNextDayReview: false,
    returnToVisual: true,
    retryDifferentQuestions: true,
    advancePastUnit: false,
    outcome: 'retry_visual',
    review: prev.review || null,
  };
}

/**
 * Evaluate a unit's cumulative coverage and return next mastery state (P0-2).
 */
export function evaluateUnitCoverage(
  currentProgress,
  {
    unitId,
    quizAttempts = [],
    pack = null,
    qUnitMap = FE_SITE_Q_UNIT_MAP,
    todayKey,
    nowIso = null,
  } = {}
) {
  if (!todayKey) throw new Error('todayKey is required');
  const prev = currentProgress || {};
  let workingProgress = prev;
  let lastFailed = null;
  const MAX_CYCLE_STEPS = 50;

  for (let step = 0; step < MAX_CYCLE_STEPS; step += 1) {
    const cycleStartedAt = workingProgress.passCycle?.startedAt || null;
    const cov = computeUnitCoverage(unitId, quizAttempts, {
      pack,
      qUnitMap,
      cycleStartedAt,
    });
    const coverageSummary = {
      total: cov.total,
      answered: cov.answered,
      correct: cov.correct,
      ratio: cov.ratio,
    };

    if (cov.total === 0) {
      return {
        status: workingProgress.status || 'untouched',
        passed: false,
        passedAt: workingProgress.passedAt || null,
        revisit: false,
        failStreak: Number(workingProgress.failStreak) || 0,
        mandatoryNextDayReview: false,
        returnToVisual: false,
        retryDifferentQuestions: false,
        advancePastUnit: false,
        passSource: null,
        passCycle: workingProgress.passCycle || { startedAt: null },
        coverage: coverageSummary,
        review: workingProgress.review || null,
        outcome: 'no_quiz',
      };
    }

    if (!cov.allAnswered) {
      if (lastFailed) {
        return {
          ...lastFailed,
          passCycle: { startedAt: cycleStartedAt },
          coverage: coverageSummary,
        };
      }
      return {
        status: cov.answered > 0 ? 'learning' : workingProgress.status || 'untouched',
        passed: false,
        passedAt: workingProgress.passedAt || null,
        revisit: Boolean(workingProgress.revisit),
        failStreak: Number(workingProgress.failStreak) || 0,
        mandatoryNextDayReview: false,
        returnToVisual: false,
        retryDifferentQuestions: false,
        advancePastUnit: false,
        passSource: workingProgress.passSource || null,
        passCycle: workingProgress.passCycle || { startedAt: null },
        coverage: coverageSummary,
        review: workingProgress.review || null,
        outcome: 'partial',
      };
    }

    const batchEval = evaluateUnitQuizBatch(workingProgress, {
      correct: cov.correct,
      total: cov.total,
      todayKey,
    });

    if (batchEval.outcome === 'passed') {
      return {
        ...batchEval,
        passSource: 'quiz_coverage',
        passCycle: workingProgress.passCycle || { startedAt: null },
        coverage: coverageSummary,
      };
    }

    // Failed cycle: advance passCycle.startedAt to the exact timestamp that completed the failed cycle
    // so subsequent retry attempts made in the same session are evaluated in the next cycle instead of discarded.
    const nextCycleStart = cov.completedAt || nowIso || formatLocalISO(new Date());
    const failedRes = {
      ...batchEval,
      passSource: null,
      passCycle: { startedAt: nextCycleStart },
      coverage: {
        total: cov.total,
        answered: 0,
        correct: 0,
        ratio: 0,
      },
      failedCycleCoverage: coverageSummary,
    };

    const prevMs =
      cycleStartedAt && Number.isFinite(Date.parse(cycleStartedAt))
        ? Date.parse(cycleStartedAt)
        : -Infinity;
    const nextMs =
      nextCycleStart && Number.isFinite(Date.parse(nextCycleStart))
        ? Date.parse(nextCycleStart)
        : -Infinity;

    if (!cov.completedAt || nextMs <= prevMs) {
      return failedRes;
    }

    const nextCov = computeUnitCoverage(unitId, quizAttempts, {
      pack,
      qUnitMap,
      cycleStartedAt: nextCycleStart,
    });
    if (nextCov.answered <= 0) {
      return failedRes;
    }

    lastFailed = failedRes;
    workingProgress = {
      ...workingProgress,
      status: failedRes.status,
      passed: false,
      revisit: failedRes.revisit,
      failStreak: failedRes.failStreak,
      review: failedRes.review,
      passCycle: failedRes.passCycle,
    };
  }

  return lastFailed;
}

/**
 * Pure, idempotent normalization of unitProgress pass states (0-4).
 * 1. passed===true && lastQuizOutcome !== 'borderline' -> keep passed, set passSource:'legacy_batch' if missing.
 * 2. passed===true && lastQuizOutcome === 'borderline' -> revoke pass, reset to 'learning'.
 * 3. passed!==true && !revisit && status in ('reviewing','mastered') -> self-eval-only pass -> archive review into legacyReview, reset to 'learning'.
 * 4. All unpassed units (in pack): run P0-2 coverage check against existing quizAttempts; if passing, mark passed with passSource:'quiz_coverage'.
 * Returns ONLY the records that changed (calling again on updated list returns []).
 */
export function normalizeUnitPassStates({
  unitProgress = [],
  quizAttempts = [],
  pack = null,
  qUnitMap = FE_SITE_Q_UNIT_MAP,
  todayKey,
  nowIso = null,
} = {}) {
  const effNowIso = nowIso || formatLocalISO(new Date());
  const effTodayKey = todayKey || effNowIso.slice(0, 10);
  const packId = pack?.packId || null;

  const changedById = new Map();
  const workingByUnit = new Map();

  for (const up of unitProgress || []) {
    if (!up || up.deletedAt) continue;
    if (packId && up.packId && up.packId !== packId) continue;
    workingByUnit.set(up.unitId, up);

    // Rule 1: Keep legitimate quiz passes, tag legacy_batch if passSource unset
    if (up.passed === true && up.lastQuizOutcome !== 'borderline') {
      if (!up.passSource) {
        const next = {
          ...up,
          passSource: 'legacy_batch',
          updatedAt: effNowIso,
        };
        workingByUnit.set(up.unitId, next);
        changedById.set(next.id, next);
      }
      continue;
    }

    // Rule 2: Revoke borderline (60-79%) passes under new 80% rule
    if (up.passed === true && up.lastQuizOutcome === 'borderline') {
      const next = {
        ...up,
        passed: false,
        passedAt: null,
        masteredAt: null,
        status: 'learning',
        passSource: null,
        mandatoryNextDayReview: false,
        legacyReview: up.legacyReview ?? up.review ?? null,
        review: null,
        passCycle: up.passCycle || { startedAt: null },
        updatedAt: effNowIso,
      };
      workingByUnit.set(up.unitId, next);
      changedById.set(next.id, next);
      continue;
    }

    // Rule 3: Demote self-evaluation-only reviewing/mastered (preserve quiz revisit records)
    if (
      up.passed !== true &&
      !up.revisit &&
      (up.status === 'reviewing' || up.status === 'mastered')
    ) {
      const next = {
        ...up,
        passed: false,
        status: 'learning',
        masteredAt: null,
        passSource: null,
        legacyReview: up.legacyReview ?? up.review ?? null,
        review: null,
        passCycle: up.passCycle || { startedAt: null },
        updatedAt: effNowIso,
      };
      workingByUnit.set(up.unitId, next);
      changedById.set(next.id, next);
    }
  }

  // Rule 4: Promote unpassed units that satisfy P0-2 cumulative coverage from existing quizAttempts
  if (pack && Array.isArray(pack.units) && Array.isArray(quizAttempts) && quizAttempts.length > 0) {
    for (const u of pack.units) {
      if (!u || isNoQuizUnit(u, { pack, qUnitMap })) continue;
      const cur = workingByUnit.get(u.id) || null;
      if (isUnitPassed(cur)) continue;

      const ev = evaluateUnitCoverage(cur, {
        unitId: u.id,
        quizAttempts,
        pack,
        qUnitMap,
        todayKey: effTodayKey,
        nowIso: effNowIso,
      });
      if (ev.outcome !== 'passed') continue;

      const id = cur?.id || `${pack.packId}:${u.id}`;
      const next = {
        ...(cur || {
          id,
          packId: pack.packId,
          unitId: u.id,
          totalMin: 0,
          lastStudiedAt: null,
          lastSelfRating: null,
          legacyReview: null,
        }),
        id,
        packId: cur?.packId || pack.packId,
        unitId: u.id,
        status: ev.status,
        passed: true,
        passedAt: ev.passedAt,
        masteredAt: ev.masteredAt ?? cur?.masteredAt ?? null,
        revisit: false,
        failStreak: 0,
        mandatoryNextDayReview: false,
        passSource: 'quiz_coverage',
        passCycle: ev.passCycle,
        coverage: ev.coverage,
        review: ev.review,
        lastQuizOutcome: 'passed',
        updatedAt: effNowIso,
        deletedAt: null,
      };
      workingByUnit.set(u.id, next);
      changedById.set(next.id, next);
    }
  }

  return Array.from(changedById.values());
}

/**
 * Update review stage based on actual review quiz correctness (not self-evaluation).
 * Intervals remain [1, 3, 7, 14, 30] days.
 * Mastered ("定着") requires: passed + day-14 (stage >= 3 or >= 14 days since pass) review correct + recentAccuracy >= 80%.
 */
export function applyReviewQuizResult(
  currentProgress,
  { ok, todayKey, recentAccuracy = null } = {}
) {
  if (!todayKey) throw new Error('todayKey is required');
  const prev = currentProgress || {};
  const prevStage = typeof prev.review?.stage === 'number' ? prev.review.stage : 0;

  if (!ok) {
    return {
      status: 'reviewing',
      passed: Boolean(prev.passed),
      passedAt: prev.passedAt || null,
      revisit: Boolean(prev.revisit),
      failStreak: Number(prev.failStreak) || 0,
      mandatoryNextDayReview: false,
      outcome: 'review_wrong',
      review: {
        stage: 0,
        dueOn: addDays(todayKey, REVIEW_INTERVALS[0]),
        lastRating: 1,
        lastResult: 'wrong',
        source: 'quiz',
      },
    };
  }

  const daysSincePass =
    prev.passedAt && /^\d{4}-\d{2}-\d{2}$/.test(prev.passedAt)
      ? diffDays(prev.passedAt, todayKey)
      : 0;
  const reachedDay14 = prevStage >= 3 || daysSincePass >= MASTERY_RETENTION_DAYS;
  const accuracyOk =
    recentAccuracy == null || Number(recentAccuracy) >= MASTERY_RETENTION_ACCURACY;

  if (prev.passed !== false && reachedDay14 && accuracyOk) {
    return {
      status: 'mastered',
      passed: true,
      passedAt: prev.passedAt || todayKey,
      masteredAt: todayKey,
      revisit: false,
      failStreak: 0,
      mandatoryNextDayReview: false,
      outcome: 'mastered',
      review: {
        stage: REVIEW_INTERVALS.length - 1,
        dueOn: null,
        lastRating: 3,
        lastResult: 'correct',
        source: 'quiz',
      },
    };
  }

  const nextStage = Math.min(REVIEW_INTERVALS.length - 1, prevStage + 1);
  return {
    status: 'reviewing',
    passed: true,
    passedAt: prev.passedAt || todayKey,
    revisit: false,
    failStreak: 0,
    mandatoryNextDayReview: false,
    outcome: 'review_advanced',
    review: {
      stage: nextStage,
      dueOn: addDays(todayKey, REVIEW_INTERVALS[nextStage]),
      lastRating: 3,
      lastResult: 'correct',
      source: 'quiz',
    },
  };
}

/**
 * Cap due reviews to DAILY_REVIEW_LIMIT (3) per day.
 * Overflow items are prioritized by `overdueDays * examWeight` descending.
 */
export function selectDailyReviewBatch(
  reviewQueue = [],
  { pack = null, limit = DAILY_REVIEW_LIMIT, unitProgress = [] } = {}
) {
  const safeLimit = Math.max(0, Math.floor(Number(limit) || 0));
  const weightByUnit = new Map();
  for (const u of pack?.units || []) {
    weightByUnit.set(u.id, Number(u.examWeight) > 0 ? Number(u.examWeight) : 0.02);
  }
  const mandatoryByUnit = new Set();
  for (const up of unitProgress || []) {
    if (up && !up.deletedAt && up.mandatoryNextDayReview) {
      mandatoryByUnit.add(up.unitId);
    }
  }

  const scored = (reviewQueue || []).map((item) => {
    const weight = weightByUnit.get(item.unitId) ?? 0.02;
    const overdueDays = Math.max(1, Number(item.overdueDays) || 0);
    const mandatoryBoost = mandatoryByUnit.has(item.unitId) ? 1000 : 0;
    const priority = mandatoryBoost + overdueDays * weight;
    return { ...item, examWeight: weight, priority };
  });

  scored.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    const da = a.dueOn || '9999-99-99';
    const db = b.dueOn || '9999-99-99';
    if (da !== db) return da < db ? -1 : 1;
    return a.unitId < b.unitId ? -1 : a.unitId > b.unitId ? 1 : 0;
  });

  const items = scored.slice(0, safeLimit);
  return {
    items,
    totalDue: scored.length,
    overflowCount: Math.max(0, scored.length - items.length),
  };
}
