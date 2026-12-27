import test from 'node:test';
import assert from 'node:assert/strict';
import { getDayKey } from '../src/domain/daykey.js';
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

test('DK-02: rating 1 at 12/27 02:00 sets dueOn 12/27 (not due at 03:59, due at 04:00)', () => {
  const studyDayAt2am = getDayKey(new Date(2026, 11, 27, 2, 0, 0), 4); // 2026-12-26
  const updated = applyReviewRating({ status: 'learning', review: null }, 1, studyDayAt2am);
  assert.equal(updated.review.dueOn, '2026-12-27');

  const progress = [{ id: 'p:u1', packId: 'p', unitId: 'u1', ...updated }];
  const at0359 = getDayKey(new Date(2026, 11, 27, 3, 59, 0), 4);
  const at0400 = getDayKey(new Date(2026, 11, 27, 4, 0, 0), 4);
  assert.equal(computeReviewQueue(progress, at0359, 'p').length, 0);
  assert.equal(computeReviewQueue(progress, at0400, 'p').length, 1);
});

test('RV-01..04 & RV-06: rating null, string rating, stage clamping, mastered reset, and queue filtering/tie-breaking', () => {
  const today = '2026-12-27';

  // RV-01: rating:null cases (a)(b)(c)(d)
  assert.deepEqual(applyReviewRating({ status: 'untouched', review: null }, null, today), {
    status: 'learning',
    review: null,
  });
  assert.deepEqual(
    applyReviewRating({ status: 'untouched', review: null }, null, today, { markCompleted: true }),
    {
      status: 'reviewing',
      review: { stage: 0, dueOn: '2026-12-28', lastRating: null },
    }
  );
  assert.equal(
    applyReviewRating({ status: 'mastered', review: { stage: 4, dueOn: null, lastRating: 3 } }, null, today, {
      markCompleted: true,
    }).status,
    'mastered'
  );
  const existingRev = { stage: 2, dueOn: '2027-01-03', lastRating: 3 };
  assert.deepEqual(
    applyReviewRating({ status: 'learning', review: existingRev }, null, today),
    { status: 'learning', review: existingRev }
  );

  // RV-02: string '3' treated as 3; 0 and 4 throw
  const str3 = applyReviewRating({ status: 'learning', review: { stage: 0 } }, '3', today);
  assert.equal(str3.review.stage, 1);
  assert.equal(str3.review.lastRating, 3);
  assert.throws(() => applyReviewRating(null, 0, today), /Invalid review rating/);
  assert.throws(() => applyReviewRating(null, 4, today), /Invalid review rating/);

  // RV-03: stage 7 rating 2 (+30d), stage -1 rating 2 (+1d), missing stage rating 3 (stage 1, +3d)
  const clampHi = applyReviewRating({ status: 'reviewing', review: { stage: 7 } }, 2, today);
  assert.equal(clampHi.review.stage, 4);
  assert.equal(clampHi.review.dueOn, '2027-01-26');

  const clampLo = applyReviewRating({ status: 'reviewing', review: { stage: -1 } }, 2, today);
  assert.equal(clampLo.review.stage, 0);
  assert.equal(clampLo.review.dueOn, '2026-12-28');

  const noStage = applyReviewRating({ status: 'untouched', review: null }, 3, today);
  assert.equal(noStage.review.stage, 1);
  assert.equal(noStage.review.dueOn, '2026-12-30');

  // RV-04: mastered rated 1 resets to reviewing stage 0 (+1d) and re-enters queue next day
  const demoted = applyReviewRating(
    { status: 'mastered', review: { stage: 4, dueOn: null, lastRating: 3 } },
    1,
    today
  );
  assert.equal(demoted.status, 'reviewing');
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
