import { addDays, diffDays } from './daykey.js';

export const REVIEW_INTERVALS = [1, 3, 7, 14, 30];

/**
 * Apply an exam unit comprehension rating (1: あやしい, 2: ふつう, 3: できた) or null.
 * Design 5-3:
 * - Intervals: [1, 3, 7, 14, 30]
 * - rating 1 -> stage = 0 (+1d), status = 'reviewing'
 * - rating 2 -> stage unchanged (+intervals[stage]), status = 'reviewing'
 * - rating 3 -> if stage >= 4 then status = 'mastered' (dueOn = null), else stage + 1 (+intervals[stage+1]), status = 'reviewing'
 */
export function applyReviewRating(currentProgress, rating, todayKey, { markCompleted = false } = {}) {
  const prevStatus = currentProgress?.status || 'untouched';
  const prevReview = currentProgress?.review || null;
  const currentStage = typeof prevReview?.stage === 'number' ? prevReview.stage : 0;

  if (rating == null) {
    let nextStatus = prevStatus;
    if (markCompleted) {
      nextStatus = prevStatus === 'mastered' ? 'mastered' : 'reviewing';
    } else if (prevStatus === 'untouched') {
      nextStatus = 'learning';
    }
    const nextReview =
      prevReview ||
      (markCompleted
        ? { stage: 0, dueOn: addDays(todayKey, REVIEW_INTERVALS[0]), lastRating: null }
        : null);
    return {
      status: nextStatus,
      review: nextReview,
    };
  }

  const numericRating =
    typeof rating === 'string' && rating.trim() !== '' ? Number(rating) : rating;

  if (numericRating === 1) {
    return {
      status: 'reviewing',
      review: {
        stage: 0,
        dueOn: addDays(todayKey, REVIEW_INTERVALS[0]),
        lastRating: 1,
      },
    };
  }

  if (numericRating === 2) {
    const clampedStage = Math.max(0, Math.min(REVIEW_INTERVALS.length - 1, currentStage));
    return {
      status: 'reviewing',
      review: {
        stage: clampedStage,
        dueOn: addDays(todayKey, REVIEW_INTERVALS[clampedStage]),
        lastRating: 2,
      },
    };
  }

  if (numericRating === 3) {
    if (currentStage >= REVIEW_INTERVALS.length - 1) {
      return {
        status: 'mastered',
        review: {
          stage: REVIEW_INTERVALS.length - 1,
          dueOn: null,
          lastRating: 3,
        },
      };
    }
    const nextStage = currentStage + 1;
    return {
      status: 'reviewing',
      review: {
        stage: nextStage,
        dueOn: addDays(todayKey, REVIEW_INTERVALS[nextStage]),
        lastRating: 3,
      },
    };
  }

  throw new Error(`Invalid review rating: ${rating}`);
}

/**
 * Compute due review queue from unitProgress records (never persisted).
 * Condition: review.dueOn <= todayKey AND status in ('reviewing', 'learning'), sorted by dueOn asc.
 */
export function computeReviewQueue(unitProgressList, todayKey, packId = null) {
  const queue = [];
  for (const up of unitProgressList || []) {
    if (!up || up.deletedAt) continue;
    if (packId && up.packId !== packId) continue;
    if (up.status !== 'reviewing' && up.status !== 'learning') continue;
    const dueOn = up.review?.dueOn;
    if (!dueOn) continue;
    if (dueOn <= todayKey) {
      queue.push({
        unitId: up.unitId,
        packId: up.packId,
        dueOn,
        overdueDays: Math.max(0, diffDays(dueOn, todayKey)),
        stage: typeof up.review?.stage === 'number' ? up.review.stage : 0,
      });
    }
  }
  queue.sort((a, b) => {
    if (a.dueOn !== b.dueOn) return a.dueOn < b.dueOn ? -1 : 1;
    return a.unitId < b.unitId ? -1 : a.unitId > b.unitId ? 1 : 0;
  });
  return queue;
}
