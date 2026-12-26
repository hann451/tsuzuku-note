import test from 'node:test';
import assert from 'node:assert/strict';
import { applyReviewRating, computeReviewQueue, REVIEW_INTERVALS } from '../src/domain/review.js';

test('review intervals match [1, 3, 7, 14, 30]', () => {
  assert.deepEqual(REVIEW_INTERVALS, [1, 3, 7, 14, 30]);
});

test('applyReviewRating: rating 3 advances stages 0->1->2->3->4->mastered', () => {
  const today = '2026-12-26';

  // Stage 0 + できた(3) -> Stage 1 (+3 days)
  const r1 = applyReviewRating({ status: 'learning', review: { stage: 0 } }, 3, today);
  assert.equal(r1.status, 'reviewing');
  assert.equal(r1.review.stage, 1);
  assert.equal(r1.review.dueOn, '2026-12-29');

  // Stage 1 + できた(3) -> Stage 2 (+7 days)
  const r2 = applyReviewRating(r1, 3, today);
  assert.equal(r2.status, 'reviewing');
  assert.equal(r2.review.stage, 2);
  assert.equal(r2.review.dueOn, '2027-01-02');

  // Stage 2 + できた(3) -> Stage 3 (+14 days)
  const r3 = applyReviewRating(r2, 3, today);
  assert.equal(r3.status, 'reviewing');
  assert.equal(r3.review.stage, 3);
  assert.equal(r3.review.dueOn, '2027-01-09');

  // Stage 3 + できた(3) -> Stage 4 (+30 days)
  const r4 = applyReviewRating(r3, 3, today);
  assert.equal(r4.status, 'reviewing');
  assert.equal(r4.review.stage, 4);
  assert.equal(r4.review.dueOn, '2027-01-25');

  // Stage 4 + できた(3) -> mastered (dueOn = null)
  const r5 = applyReviewRating(r4, 3, today);
  assert.equal(r5.status, 'mastered');
  assert.equal(r5.review.dueOn, null);
});

test('applyReviewRating: rating 2 keeps stage, rating 1 resets stage to 0 (+1d)', () => {
  const today = '2026-12-26';
  const stage2 = { status: 'reviewing', review: { stage: 2, dueOn: today, lastRating: 3 } };

  // ふつう(2) keeps stage=2 (+7 days)
  const same = applyReviewRating(stage2, 2, today);
  assert.equal(same.status, 'reviewing');
  assert.equal(same.review.stage, 2);
  assert.equal(same.review.dueOn, '2027-01-02');

  // あやしい(1) resets to stage=0 (+1 day)
  const reset = applyReviewRating(stage2, 1, today);
  assert.equal(reset.status, 'reviewing');
  assert.equal(reset.review.stage, 0);
  assert.equal(reset.review.dueOn, '2026-12-27');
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
