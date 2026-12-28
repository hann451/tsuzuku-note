import { addDays, diffDays } from './daykey.js';
import { REVIEW_INTERVALS } from './review.js';

export const DAILY_REVIEW_LIMIT = 3;
export const MASTERY_BATCH_SIZE = 5;
export const MASTERY_PASS_MIN = 4; // 4/5 or higher -> pass
export const MASTERY_BORDERLINE_MIN = 3; // 3/5 -> pass + mandatory next-day review
export const MASTERY_REVISIT_FAIL_STREAK = 2; // 2 consecutive <=2/5 -> mark revisit & advance
export const MASTERY_RETENTION_DAYS = 14;
export const MASTERY_RETENTION_ACCURACY = 80;

/**
 * Evaluate a quiz batch (typically 5 questions) for a unit and return the next mastery state.
 * Rules (claude-pass.out.md §1):
 * - >= 4/5 (or >= 80%): passed -> reviewing, stage 0 (+1d), clear failStreak/revisit
 * - 3/5 (60%..79%): borderline pass -> reviewing, stage 0 (+1d), mandatoryNextDayReview = true
 * - <= 2/5 (< 60%), 1st time: learning, failStreak = 1, returnToVisual = true, retryDifferentQuestions = true
 * - <= 2/5 (< 60%), 2nd consecutive time: revisit = true ("要再訪"), reviewing (+1d), advancePastUnit = true
 */
export function evaluateUnitQuizBatch(
  currentProgress,
  { correct = 0, total = MASTERY_BATCH_SIZE, todayKey } = {}
) {
  if (!todayKey) throw new Error('todayKey is required');
  const prev = currentProgress || {};
  const safeTotal = Math.max(1, Math.floor(Number(total) || 0));
  const safeCorrect = Math.max(0, Math.min(safeTotal, Math.floor(Number(correct) || 0)));
  const ratio = safeCorrect / safeTotal;
  const isPass = safeTotal === 5 ? safeCorrect >= MASTERY_PASS_MIN : ratio >= 0.8;
  const isBorderline =
    !isPass && (safeTotal === 5 ? safeCorrect === MASTERY_BORDERLINE_MIN : ratio >= 0.6);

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
          ? prev.review || { stage: REVIEW_INTERVALS.length - 1, dueOn: null, lastResult: 'pass' }
          : {
              stage: 0,
              dueOn: addDays(todayKey, REVIEW_INTERVALS[0]),
              lastRating: 3,
              lastResult: 'pass',
            },
    };
  }

  if (isBorderline) {
    return {
      status: 'reviewing',
      passed: true,
      passedAt: prev.passedAt || todayKey,
      revisit: false,
      failStreak: 0,
      mandatoryNextDayReview: true,
      returnToVisual: false,
      retryDifferentQuestions: false,
      advancePastUnit: false,
      outcome: 'borderline',
      review: {
        stage: 0,
        dueOn: addDays(todayKey, REVIEW_INTERVALS[0]),
        lastRating: 2,
        lastResult: 'borderline',
      },
    };
  }

  // <= 2/5 (or < 60%)
  const nextFailStreak = (Number(prev.failStreak) || 0) + 1;
  if (nextFailStreak >= MASTERY_REVISIT_FAIL_STREAK) {
    return {
      status: 'reviewing',
      passed: false,
      passedAt: prev.passedAt || null,
      revisit: true,
      failStreak: nextFailStreak,
      mandatoryNextDayReview: false,
      returnToVisual: false,
      retryDifferentQuestions: false,
      advancePastUnit: true,
      outcome: 'revisit',
      review: {
        stage: 0,
        dueOn: addDays(todayKey, REVIEW_INTERVALS[0]),
        lastRating: 1,
        lastResult: 'revisit',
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
