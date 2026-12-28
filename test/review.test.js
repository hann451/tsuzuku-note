import test from 'node:test';
import assert from 'node:assert/strict';
import { getDayKey } from '../src/domain/daykey.js';
import { applySelfRatingToSchedule, computeReviewQueue, REVIEW_INTERVALS } from '../src/domain/review.js';

test('review intervals match [1, 3, 7, 14, 30]', () => {
  assert.deepEqual(REVIEW_INTERVALS, [1, 3, 7, 14, 30]);
});

test('applySelfRatingToSchedule: passed unit rating 3 advances 0->1->2->3 capped at REVIEW_INTERVALS.length-2 (never mastered)', () => {
  const today = '2026-12-26';

  // Stage 0 + できた(3) -> Stage 1 (+3 days)
  const r1 = applySelfRatingToSchedule({ passed: true, status: 'reviewing', review: { stage: 0 } }, 3, today);
  assert.equal('status' in r1, false);
  assert.equal(r1.review.stage, 1);
  assert.equal(r1.review.dueOn, '2026-12-29');
  assert.equal(r1.review.source, 'self');
  assert.equal(r1.lastSelfRating, 3);

  // Stage 1 + できた(3) -> Stage 2 (+7 days)
  const r2 = applySelfRatingToSchedule({ passed: true, status: 'reviewing', review: r1.review }, 3, today);
  assert.equal(r2.review.stage, 2);
  assert.equal(r2.review.dueOn, '2027-01-02');

  // Stage 2 + できた(3) -> Stage 3 (+14 days)
  const r3 = applySelfRatingToSchedule({ passed: true, status: 'reviewing', review: r2.review }, 3, today);
  assert.equal(r3.review.stage, 3);
  assert.equal(r3.review.dueOn, '2027-01-09');

  // Stage 3 + できた(3) -> stays at max self stage (3, +14 days), never mastered / dueOn !== null
  const r4 = applySelfRatingToSchedule({ passed: true, status: 'reviewing', review: r3.review }, 3, today);
  assert.equal(r4.review.stage, REVIEW_INTERVALS.length - 2);
  assert.equal(r4.review.dueOn, '2027-01-09');
  assert.equal(r4.review.source, 'self');
});

test('applySelfRatingToSchedule: rating 2 keeps stage, rating 1 resets stage to 0 (+1d), unpassed unit keeps review unchanged', () => {
  const today = '2026-12-26';
  const stage2 = { passed: true, status: 'reviewing', review: { stage: 2, dueOn: today, lastRating: 3 } };

  // ふつう(2) keeps stage=2 (+7 days)
  const same = applySelfRatingToSchedule(stage2, 2, today);
  assert.equal(same.review.stage, 2);
  assert.equal(same.review.dueOn, '2027-01-02');
  assert.equal(same.review.source, 'self');

  // あやしい(1) resets to stage=0 (+1 day)
  const reset = applySelfRatingToSchedule(stage2, 1, today);
  assert.equal(reset.review.stage, 0);
  assert.equal(reset.review.dueOn, '2026-12-27');
  assert.equal(reset.review.source, 'self');

  // Unpassed unit: review stays null/unchanged
  const unpassed = applySelfRatingToSchedule({ passed: false, status: 'learning', review: null }, 3, today);
  assert.equal(unpassed.review, null);
  assert.equal(unpassed.lastSelfRating, 3);
});

test('computeReviewQueue: filters due reviewing/learning items and sorts oldest dueOn first', () => {
  const todayKey = '2026-12-26';
  const progress = [
    { id: 'p:u1', packId: 'p', unitId: 'u1', status: 'reviewing', review: { stage: 1, dueOn: '2026-12-26' } },
    { id: 'p:u2', packId: 'p', unitId: 'u2', status: 'learning', review: { stage: 0, dueOn: '2026-12-24' } },
    { id: 'p:u3', packId: 'p', unitId: 'u3', status: 'reviewing', review: { stage: 2, dueOn: '2026-12-27' } }, // future
    { id: 'p:u4', packId: 'p', unitId: 'u4', status: 'mastered', review: { stage: 4, dueOn: '2026-12-20' } },  // mastered
    { id: 'p:u5', packId: 'p', unitId: 'u5', status: 'reviewing', review: { stage: 1, dueOn: '2026-12-23' }, deletedAt: '2026-12-25T00:00:00+09:00' }, // deleted
  ];

  const queue = computeReviewQueue(progress, todayKey, 'p');
  assert.equal(queue.length, 2);
  assert.equal(queue[0].unitId, 'u2');
  assert.equal(queue[0].overdueDays, 2);
  assert.equal(queue[1].unitId, 'u1');
  assert.equal(queue[1].overdueDays, 0);
});

test('DK-02: rating 1 at 12/27 02:00 on passed unit sets dueOn 12/27 (not due at 03:59, due at 04:00)', () => {
  const studyDayAt2am = getDayKey(new Date(2026, 11, 27, 2, 0, 0), 4); // 2026-12-26
  const updated = applySelfRatingToSchedule(
    { passed: true, status: 'reviewing', review: null },
    1,
    studyDayAt2am
  );
  assert.equal(updated.review.dueOn, '2026-12-27');

  const progress = [{ id: 'p:u1', packId: 'p', unitId: 'u1', status: 'reviewing', passed: true, ...updated }];
  const at0359 = getDayKey(new Date(2026, 11, 27, 3, 59, 0), 4);
  const at0400 = getDayKey(new Date(2026, 11, 27, 4, 0, 0), 4);
  assert.equal(computeReviewQueue(progress, at0359, 'p').length, 0);
  assert.equal(computeReviewQueue(progress, at0400, 'p').length, 1);
});

test('RV-01..04 & RV-06: rating null, string rating, stage clamping, and queue filtering/tie-breaking', () => {
  const today = '2026-12-27';

  // RV-01: rating:null keeps review unchanged
  assert.deepEqual(
    applySelfRatingToSchedule({ status: 'untouched', passed: false, review: null }, null, today),
    { review: null, lastSelfRating: null }
  );
  const existingRev = { stage: 2, dueOn: '2027-01-03', lastRating: 3 };
  assert.deepEqual(
    applySelfRatingToSchedule({ status: 'reviewing', passed: true, review: existingRev }, null, today),
    { review: existingRev, lastSelfRating: null }
  );

  // RV-02: string '3' treated as 3; 0 and 4 throw
  const str3 = applySelfRatingToSchedule({ passed: true, status: 'reviewing', review: { stage: 0 } }, '3', today);
  assert.equal(str3.review.stage, 1);
  assert.equal(str3.review.lastRating, 3);
  assert.throws(() => applySelfRatingToSchedule(null, 0, today), /Invalid review rating/);
  assert.throws(() => applySelfRatingToSchedule(null, 4, today), /Invalid review rating/);

  // RV-03: stage 7 rating 2 (+30d), stage -1 rating 2 (+1d), missing stage rating 3 on passed unit (stage 1, +3d)
  const clampHi = applySelfRatingToSchedule({ passed: true, status: 'reviewing', review: { stage: 7 } }, 2, today);
  assert.equal(clampHi.review.stage, 4);
  assert.equal(clampHi.review.dueOn, '2027-01-26');

  const clampLo = applySelfRatingToSchedule({ passed: true, status: 'reviewing', review: { stage: -1 } }, 2, today);
  assert.equal(clampLo.review.stage, 0);
  assert.equal(clampLo.review.dueOn, '2026-12-28');

  const noStage = applySelfRatingToSchedule({ passed: true, status: 'reviewing', review: null }, 3, today);
  assert.equal(noStage.review.stage, 1);
  assert.equal(noStage.review.dueOn, '2026-12-30');

  // RV-04: passed unit rated 1 resets review stage to 0 (+1d) without returning status
  const demoted = applySelfRatingToSchedule(
    { passed: true, status: 'mastered', review: { stage: 4, dueOn: null, lastRating: 3 } },
    1,
    today
  );
  assert.equal('status' in demoted, false);
  assert.equal(demoted.review.stage, 0);
  assert.equal(demoted.review.dueOn, '2026-12-28');

  // RV-06: other pack & untouched with dueOn excluded; same dueOn sorted by unitId asc
  const q = computeReviewQueue(
    [
      { id: 'other:u0', packId: 'other', unitId: 'u0', status: 'reviewing', review: { stage: 0, dueOn: '2026-12-20' } },
      { id: 'p:u_unt', packId: 'p', unitId: 'u_unt', status: 'untouched', review: { stage: 0, dueOn: '2026-12-20' } },
      { id: 'p:u_b', packId: 'p', unitId: 'u_b', status: 'reviewing', review: { stage: 0, dueOn: '2026-12-26' } },
      { id: 'p:u_a', packId: 'p', unitId: 'u_a', status: 'reviewing', review: { stage: 0, dueOn: '2026-12-26' } },
    ],
    today,
    'p'
  );
  assert.deepEqual(q.map((x) => x.unitId), ['u_a', 'u_b']);
});
