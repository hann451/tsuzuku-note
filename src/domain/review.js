import { addDays, diffDays } from './daykey.js';
import { computeQuizStatsByUnit } from './quiz.js';

export const REVIEW_INTERVALS = [1, 3, 7, 14, 30];

/**
 * Apply an exam unit self-evaluation rating (1: むずかしい/あやしい, 2: ふつう, 3: できた) or null
 * to the review schedule ONLY (P0-1).
 * - Never returns or modifies `status` or `passed`.
 * - For unpassed units (passed !== true or revisit === true): returns `review` unchanged.
 * - For passed units:
 *   - rating 1 -> stage 0 (+1d), source: 'self'
 *   - rating 2 -> keep current stage (+intervals[stage]), source: 'self'
 *   - rating 3 -> advance stage by 1, capped at REVIEW_INTERVALS.length - 2 (never 'mastered'), source: 'self'
 */
export function applySelfRatingToSchedule(currentProgress, rating, todayKey) {
  const prev = currentProgress || null;
  const prevReview = prev?.review || null;
  const prevSelfRating = prev?.lastSelfRating ?? null;

  if (rating == null || (typeof rating === 'string' && rating.trim() === '')) {
    return {
      review: prevReview,
      lastSelfRating: prevSelfRating,
    };
  }

  const numericRating =
    typeof rating === 'string' && rating.trim() !== '' ? Number(rating) : rating;

  if (numericRating !== 1 && numericRating !== 2 && numericRating !== 3) {
    throw new Error(`Invalid review rating: ${rating}`);
  }

  const isPassed = Boolean(prev && !prev.deletedAt && prev.passed === true && !prev.revisit);
  if (!isPassed) {
    return {
      review: prevReview,
      lastSelfRating: numericRating,
    };
  }

  const currentStage = typeof prevReview?.stage === 'number' ? prevReview.stage : 0;
  const maxSelfStage = REVIEW_INTERVALS.length - 2;

  if (numericRating === 1) {
    return {
      review: {
        ...(prevReview || {}),
        stage: 0,
        dueOn: addDays(todayKey, REVIEW_INTERVALS[0]),
        lastRating: 1,
        source: 'self',
      },
      lastSelfRating: 1,
    };
  }

  if (numericRating === 2) {
    const clampedStage = Math.max(0, Math.min(REVIEW_INTERVALS.length - 1, currentStage));
    return {
      review: {
        ...(prevReview || {}),
        stage: clampedStage,
        dueOn: addDays(todayKey, REVIEW_INTERVALS[clampedStage]),
        lastRating: 2,
        source: 'self',
      },
      lastSelfRating: 2,
    };
  }

  // numericRating === 3: advance by 1, capped at REVIEW_INTERVALS.length - 2 (self rating never masters)
  const nextStage = Math.max(0, Math.min(maxSelfStage, Math.max(0, currentStage) + 1));
  return {
    review: {
      ...(prevReview || {}),
      stage: nextStage,
      dueOn: addDays(todayKey, REVIEW_INTERVALS[nextStage]),
      lastRating: 3,
      source: 'self',
    },
    lastSelfRating: 3,
  };
}

/**
 * Compute due review queue from unitProgress records + optional quizAttempts (never persisted).
 * Conditions:
 * 1) review.dueOn <= todayKey AND status in ('reviewing', 'learning') -> reason 'due'
 * 2) Unresolved wrong quiz attempt whose dayKey < todayKey (next day or later, or legacy unknown date) -> reason 'quiz_wrong'
 * Sorted by effective dueOn asc, then unitId asc.
 */
export function computeReviewQueue(
  unitProgressList,
  todayKey,
  packId = null,
  { quizAttempts = null, dayStartHour = 4, validUnitIds = null } = {}
) {
  const byUnit = new Map();

  for (const up of unitProgressList || []) {
    if (!up || up.deletedAt) continue;
    if (packId && up.packId !== packId) continue;
    if (up.status !== 'reviewing' && up.status !== 'learning') continue;
    const dueOn = up.review?.dueOn;
    if (!dueOn) continue;
    if (dueOn <= todayKey) {
      byUnit.set(up.unitId, {
        unitId: up.unitId,
        packId: up.packId,
        dueOn,
        overdueDays: Math.max(0, diffDays(dueOn, todayKey)),
        stage: typeof up.review?.stage === 'number' ? up.review.stage : 0,
        reasons: ['due'],
        reason: 'due',
        quizWrongCount: 0,
      });
    }
  }

  if (Array.isArray(quizAttempts) && quizAttempts.length > 0) {
    const statsByUnit = computeQuizStatsByUnit(quizAttempts, { dayStartHour });
    for (const [unitId, stats] of statsByUnit.entries()) {
      if (validUnitIds instanceof Set && validUnitIds.size > 0 && !validUnitIds.has(unitId)) {
        continue;
      }
      if (!stats.unresolvedWrongIds.length) continue;
      // Condition: wrong answer exists and it is the next study day or later (or legacy unknown date)
      const earliestWrongDay = stats.unresolvedWrongEarliestDayKey;
      const isNextDayOrLater =
        earliestWrongDay === '0000-00-00' ||
        (typeof earliestWrongDay === 'string' && earliestWrongDay < todayKey);
      if (!isNextDayOrLater) continue;

      const quizDueOn =
        stats.quizReviewDueOn && stats.quizReviewDueOn !== '0000-00-00'
          ? stats.quizReviewDueOn
          : todayKey;
      const existing = byUnit.get(unitId);
      if (existing) {
        existing.reasons.push('quiz_wrong');
        existing.quizWrongCount = stats.unresolvedWrongIds.length;
      } else {
        byUnit.set(unitId, {
          unitId,
          packId: packId || null,
          dueOn: quizDueOn,
          overdueDays: Math.max(0, diffDays(quizDueOn, todayKey)),
          stage: 0,
          reasons: ['quiz_wrong'],
          reason: 'quiz_wrong',
          quizWrongCount: stats.unresolvedWrongIds.length,
        });
      }
    }
  }

  const queue = Array.from(byUnit.values());
  queue.sort((a, b) => {
    if (a.dueOn !== b.dueOn) return a.dueOn < b.dueOn ? -1 : 1;
    return a.unitId < b.unitId ? -1 : a.unitId > b.unitId ? 1 : 0;
  });
  return queue;
}
