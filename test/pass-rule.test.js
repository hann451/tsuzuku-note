import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { formatLocalISO } from '../src/domain/daykey.js';
import { computePassReadiness } from '../src/domain/estimate.js';
import {
  computeUnitCoverage,
  computeUnitDisplayScore,
  evaluateUnitCoverage,
  getUnitQuestionIds,
  isNoQuizUnit,
  isUnitPassed,
  normalizeUnitPassStates,
  PASS_RATIO,
} from '../src/domain/mastery.js';
import {
  computePaceForecast,
  computeStudyPhase,
  computeTodayOneMove,
} from '../src/domain/phase.js';
import { computeQuizStatsByUnit, FE_SITE_Q_UNIT_MAP, QUIZ_LOG_KEY } from '../src/domain/quiz.js';
import {
  applyQuizResultsToUnitProgress,
  syncAndBridgeQuizResults,
} from '../src/domain/quizBridge.js';
import { applySelfRatingToSchedule, REVIEW_INTERVALS } from '../src/domain/review.js';
import { saveSessionReflection } from '../src/domain/session.js';
import { keyFor } from '../src/store/adapters/local.js';
import { getManualStatusOptions } from '../src/ui/screens/map.js';
import { createMemoryStore } from './helpers/memory-storage.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const samplePack = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'content/packs/fe-sample.json'), 'utf8')
);

const T0_START = new Date(2026, 11, 28, 10, 0, 0).getTime();
const T0_END = new Date(2026, 11, 28, 10, 10, 0).getTime();

// ---------------------------------------------------------------------------
// PR-01..PR-06: Pass rule separation (quiz-only pass, self-rating schedule-only)
// ---------------------------------------------------------------------------

test('PR-01: rating 1 (あやしい) on untouched unit saves as learning, passed:false, passedCount=0', async () => {
  const { store } = createMemoryStore();
  await store.init();

  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_pr01',
      trackId: 'exam',
      ref: { type: 'unit', id: 'fe-a-0101', packId: 'fe-sample', title: '基数変換と数値の表し方' },
      startedAt: formatLocalISO(new Date(T0_START)),
      startedAtMs: T0_START,
      pausedMs: 0,
    },
    endedAtMs: T0_END,
    dayStartHour: 4,
    rating: 1,
    markDone: true,
    title: '基数変換と数値の表し方',
  });

  const up = await store.get('unitProgress', 'fe-sample:fe-a-0101');
  assert.equal(up.status, 'learning');
  assert.equal(up.passed, false);
  assert.equal(up.review, null);
  assert.equal(up.lastSelfRating, 1);

  const phase = computeStudyPhase({
    examDate: '2027-03-01',
    todayKey: '2026-12-28',
    unitProgress: await store.list('unitProgress'),
    pack: samplePack,
  });
  assert.equal(phase.passedCount, 0);
});

test('PR-02: saveSessionReflection preserves all unitProgress metadata across all rating (1/2/3/null) x markDone (true/false) combos', async () => {
  const ratings = [1, 2, 3, null];
  const markDones = [false, true];
  let seq = 0;

  for (const rating of ratings) {
    for (const markDone of markDones) {
      seq += 1;
      const { store } = createMemoryStore();
      await store.init();
      const progressId = 'fe-sample:fe-a-0101';
      const initial = {
        id: progressId,
        packId: 'fe-sample',
        unitId: 'fe-a-0101',
        status: 'reviewing',
        passed: true,
        passedAt: '2026-12-20',
        masteredAt: '2026-12-25',
        revisit: false,
        failStreak: 1,
        mandatoryNextDayReview: true,
        passSource: 'quiz_coverage',
        passCycle: { startedAt: '2026-12-19T09:00:00+09:00' },
        coverage: { total: 5, answered: 5, correct: 4, ratio: 0.8 },
        lastQuizOutcome: 'passed',
        review: { stage: 1, dueOn: '2026-12-28', lastRating: 3, lastResult: 'pass', source: 'quiz' },
        lastSelfRating: 2,
        legacyReview: { stage: 0, dueOn: '2026-12-10' },
        totalMin: 25,
      };
      await store.put('unitProgress', initial);

      await saveSessionReflection({
        store,
        activeSession: {
          id: `s_pr02_${seq}`,
          trackId: 'exam',
          ref: { type: 'unit', id: 'fe-a-0101', packId: 'fe-sample', title: '基数変換' },
          startedAt: formatLocalISO(new Date(T0_START)),
          startedAtMs: T0_START,
          pausedMs: 0,
        },
        endedAtMs: T0_END,
        dayStartHour: 4,
        rating,
        markDone,
        title: '基数変換',
      });

      const after = await store.get('unitProgress', progressId);
      assert.equal(after.passed, initial.passed);
      assert.equal(after.passedAt, initial.passedAt);
      assert.equal(after.revisit, initial.revisit);
      assert.equal(after.failStreak, initial.failStreak);
      assert.equal(after.mandatoryNextDayReview, initial.mandatoryNextDayReview);
      assert.deepEqual(after.passCycle, initial.passCycle);
      assert.deepEqual(after.coverage, initial.coverage);
      assert.equal(after.masteredAt, initial.masteredAt);
      assert.equal(after.lastQuizOutcome, initial.lastQuizOutcome);
      assert.equal(after.passSource, initial.passSource);
      assert.deepEqual(after.legacyReview, initial.legacyReview);
      assert.equal(after.status, 'reviewing');
      assert.equal(after.totalMin, 35);
    }
  }
});

test('PR-03: rating passed unit changes only review schedule; stage 3 + rating 3 never becomes mastered', () => {
  const today = '2026-12-28';
  const passedAtStage3 = {
    id: 'fe-sample:fe-a-0101',
    packId: 'fe-sample',
    unitId: 'fe-a-0101',
    status: 'reviewing',
    passed: true,
    passedAt: '2026-12-10',
    review: { stage: 3, dueOn: '2026-12-28', lastRating: 3, lastResult: 'correct', source: 'quiz' },
  };
  const res = applySelfRatingToSchedule(passedAtStage3, 3, today);
  assert.equal('status' in res, false);
  assert.equal(res.review.stage, REVIEW_INTERVALS.length - 2);
  assert.equal(res.review.dueOn, '2027-01-11');
  assert.equal(res.review.source, 'self');
  assert.equal(res.lastSelfRating, 3);
});

test('PR-04: repeating visual + rating 1 across all 55 units keeps passedCount=0 and phase=initial', async () => {
  const { store } = createMemoryStore();
  await store.init();

  for (let i = 0; i < samplePack.units.length; i += 1) {
    const u = samplePack.units[i];
    await saveSessionReflection({
      store,
      activeSession: {
        id: `s_pr04_${i}`,
        trackId: 'exam',
        ref: { type: 'unit', id: u.id, packId: samplePack.packId, title: u.title },
        startedAt: formatLocalISO(new Date(T0_START)),
        startedAtMs: T0_START,
        pausedMs: 0,
      },
      endedAtMs: T0_END,
      dayStartHour: 4,
      rating: 1,
      markDone: true,
      title: u.title,
    });
  }

  const allProgress = await store.list('unitProgress');
  assert.equal(allProgress.length, 55);
  assert.ok(allProgress.every((up) => up.status === 'learning' && up.passed === false));

  const phase = computeStudyPhase({
    examDate: '2027-03-01',
    todayKey: '2026-12-28',
    unitProgress: allProgress,
    pack: samplePack,
  });
  assert.equal(phase.passedCount, 0);
  assert.equal(phase.phase, 'initial');
});

test('PR-05: manually changing unit status to mastered does NOT set passed or count toward passedCount', async () => {
  const { store } = createMemoryStore();
  await store.init();

  const prev = {
    id: 'fe-sample:fe-a-0101',
    packId: 'fe-sample',
    unitId: 'fe-a-0101',
    status: 'learning',
    passed: false,
    failStreak: 1,
    passCycle: { startedAt: '2026-12-27T10:00:00+09:00' },
  };
  await store.put('unitProgress', prev);

  // Mirror map.js manual status override: spreads prev and preserves passed: Boolean(prev.passed)
  await store.put('unitProgress', {
    ...prev,
    status: 'mastered',
    passed: Boolean(prev.passed),
    review: { stage: REVIEW_INTERVALS.length - 1, dueOn: null, lastRating: 3, source: 'self' },
  });

  const up = await store.get('unitProgress', 'fe-sample:fe-a-0101');
  assert.equal(up.status, 'mastered');
  assert.equal(up.passed, false);
  assert.equal(up.failStreak, 1);
  assert.equal(isUnitPassed(up), false);

  const phase = computeStudyPhase({
    examDate: '2027-03-01',
    todayKey: '2026-12-28',
    unitProgress: await store.list('unitProgress'),
    pack: samplePack,
  });
  assert.equal(phase.passedCount, 0);
});

test('PR-06: failed session save rolls back all extended unitProgress fields cleanly', async () => {
  const { store, storage } = createMemoryStore();
  await store.init();

  const progressId = 'fe-sample:fe-a-0101';
  const original = {
    id: progressId,
    packId: 'fe-sample',
    unitId: 'fe-a-0101',
    status: 'reviewing',
    passed: true,
    passedAt: '2026-12-20',
    masteredAt: null,
    revisit: false,
    failStreak: 0,
    mandatoryNextDayReview: false,
    passSource: 'quiz_coverage',
    passCycle: { startedAt: '2026-12-19T09:00:00+09:00' },
    coverage: { total: 5, answered: 5, correct: 5, ratio: 1 },
    lastQuizOutcome: 'passed',
    lastSelfRating: 2,
    legacyReview: { stage: 1, dueOn: '2026-12-15' },
    review: { stage: 1, dueOn: '2026-12-28', lastRating: 2, source: 'quiz' },
    totalMin: 20,
  };
  await store.put('unitProgress', original);

  const activeSession = {
    id: 's_pr06',
    trackId: 'exam',
    ref: { type: 'unit', id: 'fe-a-0101', packId: 'fe-sample', title: '基数変換' },
    startedAt: formatLocalISO(new Date(T0_START)),
    startedAtMs: T0_START,
    pausedMs: 0,
  };
  await store.setActiveSession(activeSession);
  storage.failOn(keyFor('sessions'), { times: 1 });

  await assert.rejects(
    () =>
      saveSessionReflection({
        store,
        activeSession,
        endedAtMs: T0_END,
        dayStartHour: 4,
        rating: 3,
        markDone: true,
        title: '基数変換',
      }),
    /QuotaExceededError/
  );

  const rolled = await store.get('unitProgress', progressId);
  assert.equal(rolled.totalMin, 20);
  assert.equal(rolled.review.stage, 1);
  assert.equal(rolled.passed, true);
  assert.equal(rolled.passedAt, '2026-12-20');
  assert.equal(rolled.passSource, 'quiz_coverage');
  assert.deepEqual(rolled.passCycle, original.passCycle);
  assert.deepEqual(rolled.coverage, original.coverage);
  assert.equal(rolled.lastSelfRating, 2);
  assert.deepEqual(rolled.legacyReview, original.legacyReview);
});

// ---------------------------------------------------------------------------
// CV-01..CV-09: Cumulative coverage pass rule (all questions, >= ceil(0.8*n))
// ---------------------------------------------------------------------------

test('CV-01: 3-question unit passes across two days (2 correct day 1 + 1 correct day 2)', async () => {
  const { store, storage } = createMemoryStore();
  await store.init();
  assert.equal(PASS_RATIO, 0.8);
  const qMap3 = { 6: 'fe-a-0102', 7: 'fe-a-0102', 8: 'fe-a-0102' };

  // Day 1: 2 of 3 questions in fe-a-0102 (q6, q7)
  const day1 = [
    { id: 'cv01_1', q: 'fe-site:6', u: 'fe-a-0102', ok: true, at: '2026-12-27T10:00:00+09:00' },
    { id: 'cv01_2', q: 'fe-site:7', u: 'fe-a-0102', ok: true, at: '2026-12-27T10:01:00+09:00' },
  ];
  storage.setItem(QUIZ_LOG_KEY, JSON.stringify(day1));
  const res1 = await syncAndBridgeQuizResults(store, samplePack, {
    storage,
    todayKey: '2026-12-27',
    qUnitMap: qMap3,
  });
  assert.equal(res1.updatedUnits[0].outcome, 'partial');
  let up = await store.get('unitProgress', 'fe-sample:fe-a-0102');
  assert.equal(up.status, 'learning');
  assert.equal(up.passed, false);
  assert.deepEqual(up.coverage, { total: 3, answered: 2, correct: 2, ratio: 2 / 3 });

  // Day 2: remaining question q8 correct -> passes cumulatively
  storage.setItem(
    QUIZ_LOG_KEY,
    JSON.stringify([
      ...day1,
      { id: 'cv01_3', q: 'fe-site:8', u: 'fe-a-0102', ok: true, at: '2026-12-28T10:00:00+09:00' },
    ])
  );
  const res2 = await syncAndBridgeQuizResults(store, samplePack, {
    storage,
    todayKey: '2026-12-28',
    qUnitMap: qMap3,
  });
  assert.equal(res2.updatedUnits[0].outcome, 'passed');
  up = await store.get('unitProgress', 'fe-sample:fe-a-0102');
  assert.equal(up.passed, true);
  assert.equal(up.passSource, 'quiz_coverage');
  assert.equal(up.status, 'reviewing');
});

test('CV-02: failing 3-question unit (2/3) resets passCycle so prior attempts do not count in new cycle', async () => {
  const { store } = createMemoryStore();
  await store.init();
  const qMap3 = { 6: 'fe-a-0102', 7: 'fe-a-0102', 8: 'fe-a-0102' };

  const cycle1 = [
    { id: 'cv02_1', q: 'fe-site:6', u: 'fe-a-0102', ok: true, at: '2026-12-28T10:00:00+09:00' },
    { id: 'cv02_2', q: 'fe-site:7', u: 'fe-a-0102', ok: true, at: '2026-12-28T10:01:00+09:00' },
    { id: 'cv02_3', q: 'fe-site:8', u: 'fe-a-0102', ok: false, at: '2026-12-28T10:02:00+09:00' },
  ];
  for (const a of cycle1) await store.put('quizAttempts', a);

  const r1 = await applyQuizResultsToUnitProgress(store, samplePack, cycle1, {
    todayKey: '2026-12-28',
    now: new Date('2026-12-28T10:03:00+09:00'),
    qUnitMap: qMap3,
  });
  assert.equal(r1.updatedUnits[0].outcome, 'retry_visual');
  const up1 = await store.get('unitProgress', 'fe-sample:fe-a-0102');
  assert.equal(up1.passed, false);
  assert.equal(up1.failStreak, 1);
  assert.ok(up1.passCycle.startedAt);

  // New cycle: only solving q8 (1 question) must NOT reuse q6/q7 from failed cycle
  const nextAtt = { id: 'cv02_4', q: 'fe-site:8', u: 'fe-a-0102', ok: true, at: '2026-12-28T11:00:00+09:00' };
  await store.put('quizAttempts', nextAtt);
  const r2 = await applyQuizResultsToUnitProgress(store, samplePack, [nextAtt], {
    todayKey: '2026-12-28',
    now: new Date('2026-12-28T11:01:00+09:00'),
    qUnitMap: qMap3,
  });
  assert.equal(r2.updatedUnits[0].outcome, 'partial');
  const up2 = await store.get('unitProgress', 'fe-sample:fe-a-0102');
  assert.equal(up2.passed, false);
  assert.equal(up2.coverage.answered, 1);
  assert.equal(up2.coverage.correct, 1);
});

test('CV-03: boundary thresholds n=5 (4/5 pass, 3/5 fail), n=8 (6/8 fail, 7/8 pass), n=2 (1/2 fail, 2/2 pass), n=10 (7/10 fail, 8/10 pass)', () => {
  const makeAttempts = (qNums, unitId, correctCount) =>
    qNums.map((num, i) => ({
      id: `b_${unitId}_${num}_${correctCount}`,
      q: `fe-site:${num}`,
      u: unitId,
      ok: i < correctCount,
      at: `2026-12-28T10:${String(i).padStart(2, '0')}:00+09:00`,
    }));

  const boundaryMap = {
    1: 'fe-a-0101', 2: 'fe-a-0101', 3: 'fe-a-0101', 4: 'fe-a-0101', 5: 'fe-a-0101',
    33: 'fe-a-0602', 34: 'fe-a-0602', 35: 'fe-a-0602', 36: 'fe-a-0602',
    37: 'fe-a-0602', 39: 'fe-a-0602', 40: 'fe-a-0602', 41: 'fe-a-0602',
    14: 'fe-a-0202', 15: 'fe-a-0202',
  };

  // n=5
  assert.equal(
    evaluateUnitCoverage(null, {
      unitId: 'fe-a-0101',
      quizAttempts: makeAttempts([1, 2, 3, 4, 5], 'fe-a-0101', 4),
      pack: samplePack,
      qUnitMap: boundaryMap,
      todayKey: '2026-12-28',
    }).outcome,
    'passed'
  );
  assert.equal(
    evaluateUnitCoverage(null, {
      unitId: 'fe-a-0101',
      quizAttempts: makeAttempts([1, 2, 3, 4, 5], 'fe-a-0101', 3),
      pack: samplePack,
      qUnitMap: boundaryMap,
      todayKey: '2026-12-28',
    }).outcome,
    'retry_visual'
  );

  // n=8
  const q8 = [33, 34, 35, 36, 37, 39, 40, 41];
  assert.equal(
    evaluateUnitCoverage(null, {
      unitId: 'fe-a-0602',
      quizAttempts: makeAttempts(q8, 'fe-a-0602', 6),
      pack: samplePack,
      qUnitMap: boundaryMap,
      todayKey: '2026-12-28',
    }).outcome,
    'retry_visual'
  );
  assert.equal(
    evaluateUnitCoverage(null, {
      unitId: 'fe-a-0602',
      quizAttempts: makeAttempts(q8, 'fe-a-0602', 7),
      pack: samplePack,
      qUnitMap: boundaryMap,
      todayKey: '2026-12-28',
    }).outcome,
    'passed'
  );

  // n=2
  assert.equal(
    evaluateUnitCoverage(null, {
      unitId: 'fe-a-0202',
      quizAttempts: makeAttempts([14, 15], 'fe-a-0202', 1),
      pack: samplePack,
      qUnitMap: boundaryMap,
      todayKey: '2026-12-28',
    }).outcome,
    'retry_visual'
  );
  assert.equal(
    evaluateUnitCoverage(null, {
      unitId: 'fe-a-0202',
      quizAttempts: makeAttempts([14, 15], 'fe-a-0202', 2),
      pack: samplePack,
      qUnitMap: boundaryMap,
      todayKey: '2026-12-28',
    }).outcome,
    'passed'
  );

  // n=10 (real expanded fe-a-0602)
  const q10 = getUnitQuestionIds('fe-a-0602', { pack: samplePack }).map((q) => Number(q.split(':')[1]));
  assert.equal(q10.length, 10);
  assert.equal(
    evaluateUnitCoverage(null, {
      unitId: 'fe-a-0602',
      quizAttempts: makeAttempts(q10, 'fe-a-0602', 7),
      pack: samplePack,
      todayKey: '2026-12-28',
    }).outcome,
    'retry_visual'
  );
  assert.equal(
    evaluateUnitCoverage(null, {
      unitId: 'fe-a-0602',
      quizAttempts: makeAttempts(q10, 'fe-a-0602', 8),
      pack: samplePack,
      todayKey: '2026-12-28',
    }).outcome,
    'passed'
  );
});

test('CV-04: repeated attempts on same question count only once (first attempt in cycle)', () => {
  const qMap3 = { 6: 'fe-a-0102', 7: 'fe-a-0102', 8: 'fe-a-0102' };
  const attempts = [
    { id: 'r1', q: 'fe-site:6', u: 'fe-a-0102', ok: true, at: '2026-12-28T10:00:00+09:00' },
    { id: 'r2', q: 'fe-site:6', u: 'fe-a-0102', ok: true, at: '2026-12-28T10:01:00+09:00' },
    { id: 'r3', q: 'fe-site:6', u: 'fe-a-0102', ok: true, at: '2026-12-28T10:02:00+09:00' },
  ];
  const cov = computeUnitCoverage('fe-a-0102', attempts, { pack: samplePack, qUnitMap: qMap3 });
  assert.equal(cov.total, 3);
  assert.equal(cov.answered, 1);
  assert.equal(cov.allAnswered, false);

  // Wrong first, then correct later in the same cycle -> first attempt (wrong) is what counts
  const gaming = [
    { id: 'g1', q: 'fe-site:6', u: 'fe-a-0102', ok: false, at: '2026-12-28T10:00:00+09:00' },
    { id: 'g2', q: 'fe-site:6', u: 'fe-a-0102', ok: true, at: '2026-12-28T10:01:00+09:00' },
    { id: 'g3', q: 'fe-site:7', u: 'fe-a-0102', ok: true, at: '2026-12-28T10:02:00+09:00' },
    { id: 'g4', q: 'fe-site:8', u: 'fe-a-0102', ok: true, at: '2026-12-28T10:03:00+09:00' },
  ];
  const ev = evaluateUnitCoverage(null, {
    unitId: 'fe-a-0102',
    quizAttempts: gaming,
    pack: samplePack,
    qUnitMap: qMap3,
    todayKey: '2026-12-28',
  });
  assert.equal(ev.outcome, 'retry_visual');
  assert.equal(ev.passed, false);
});

test('CV-05: free-solved attempts directly in fequiz_log_v1 (without note) combine toward coverage pass', async () => {
  const { store, storage } = createMemoryStore();
  await store.init();

  const qIds0202 = getUnitQuestionIds('fe-a-0202', { pack: samplePack });
  storage.setItem(
    QUIZ_LOG_KEY,
    JSON.stringify(
      qIds0202.map((qId, idx) => ({
        id: `free${idx + 1}`,
        q: qId,
        u: 'fe-a-0202',
        ok: true,
        at: `2026-12-28T09:${String(idx).padStart(2, '0')}:00+09:00`,
      }))
    )
  );
  const res = await syncAndBridgeQuizResults(store, samplePack, {
    storage,
    todayKey: '2026-12-28',
  });
  assert.equal(res.added, qIds0202.length);
  const up = await store.get('unitProgress', 'fe-sample:fe-a-0202');
  assert.equal(up.passed, true);
  assert.equal(up.passSource, 'quiz_coverage');
});

test('CV-06: 2 consecutive failures set revisit=true, advance today one-move to next unit (falling back only when revisit is sole unpassed), and passing later clears revisit', async () => {
  const { store } = createMemoryStore();
  await store.init();

  const qIds0101 = getUnitQuestionIds('fe-a-0101', { pack: samplePack });

  // Fail 1 (fe-a-0101: 40% fail)
  const f1 = qIds0101.map((qId, idx) => ({
    id: `f1_${idx + 1}`,
    q: qId,
    u: 'fe-a-0101',
    ok: idx % 3 === 0,
    at: `2026-12-28T10:${String(idx).padStart(2, '0')}:00+09:00`,
  }));
  for (const a of f1) await store.put('quizAttempts', a);
  await applyQuizResultsToUnitProgress(store, samplePack, f1, {
    todayKey: '2026-12-28',
    now: new Date('2026-12-28T10:30:00+09:00'),
  });
  let up = await store.get('unitProgress', 'fe-sample:fe-a-0101');
  assert.equal(up.failStreak, 1);
  assert.equal(up.revisit, false);

  // After 1st failure (not revisit yet): Today's 1 move stays on fe-a-0101
  const moveAfter1 = computeTodayOneMove({
    pack: samplePack,
    unitProgress: await store.list('unitProgress'),
    quizAttempts: await store.list('quizAttempts'),
    settings: { examDate: '2027-03-01' },
    todayKey: '2026-12-28',
  });
  assert.equal(moveAfter1.activeUnit?.id, 'fe-a-0101');

  // Fail 2 -> revisit=true
  const f2 = qIds0101.map((qId, idx) => ({
    id: `f2_${idx + 1}`,
    q: qId,
    u: 'fe-a-0101',
    ok: idx === 0,
    at: `2026-12-28T11:${String(idx).padStart(2, '0')}:00+09:00`,
  }));
  for (const a of f2) await store.put('quizAttempts', a);
  await applyQuizResultsToUnitProgress(store, samplePack, f2, {
    todayKey: '2026-12-28',
    now: new Date('2026-12-28T11:30:00+09:00'),
  });
  up = await store.get('unitProgress', 'fe-sample:fe-a-0101');
  assert.equal(up.failStreak, 2);
  assert.equal(up.revisit, true);
  assert.equal(isUnitPassed(up), false);

  // After 2nd failure (revisit=true): Today's 1 move advances past fe-a-0101 to next unit (fe-a-0102),
  // while next day's review queue picks up fe-a-0101
  const moveNextDay = computeTodayOneMove({
    pack: samplePack,
    unitProgress: await store.list('unitProgress'),
    quizAttempts: await store.list('quizAttempts'),
    settings: { examDate: '2027-03-01' },
    todayKey: '2026-12-29',
  });
  assert.equal(moveNextDay.activeUnit?.id, 'fe-a-0102');
  const revStep = moveNextDay.steps.find((s) => s.kind === 'review');
  assert.ok(revStep && revStep.unitIds.includes('fe-a-0101'), 'revisit unit must be picked up by review queue');
  const unitSteps = moveNextDay.steps.filter((s) => s.kind !== 'review');
  assert.ok(unitSteps.length > 0 && unitSteps.every((s) => s.unitId === 'fe-a-0102'));

  // When ONLY revisit unit remains unpassed (all other 54 units passed), Today falls back to it (no dead end)
  const onlyRevisitRemaining = samplePack.units.map((u) =>
    u.id === 'fe-a-0101'
      ? up
      : {
          id: `fe-sample:${u.id}`,
          packId: 'fe-sample',
          unitId: u.id,
          status: 'reviewing',
          passed: true,
          passedAt: '2026-12-20',
          review: { stage: 2, dueOn: '2027-01-10', source: 'quiz' },
        }
  );
  const moveOnlyRevisit = computeTodayOneMove({
    pack: samplePack,
    unitProgress: onlyRevisitRemaining,
    quizAttempts: await store.list('quizAttempts'),
    settings: { examDate: '2027-03-01' },
    todayKey: '2026-12-29',
  });
  assert.equal(moveOnlyRevisit.phase.phase, 'initial');
  assert.equal(moveOnlyRevisit.activeUnit?.id, 'fe-a-0101');
  assert.ok(moveOnlyRevisit.primaryStep, 'must not dead-end when only revisit unit remains');
  assert.ok(
    moveOnlyRevisit.steps.some((s) => s.kind !== 'review' && s.unitId === 'fe-a-0101'),
    'fallback steps must target the remaining revisit unit'
  );

  // Pass on 3rd cycle -> revisit clears
  const p3 = qIds0101.map((qId, idx) => ({
    id: `p3_${idx + 1}`,
    q: qId,
    u: 'fe-a-0101',
    ok: true,
    at: `2026-12-28T12:${String(idx).padStart(2, '0')}:00+09:00`,
  }));
  for (const a of p3) await store.put('quizAttempts', a);
  await applyQuizResultsToUnitProgress(store, samplePack, p3, {
    todayKey: '2026-12-28',
    now: new Date('2026-12-28T12:30:00+09:00'),
  });
  up = await store.get('unitProgress', 'fe-sample:fe-a-0101');
  assert.equal(up.passed, true);
  assert.equal(up.revisit, false);
  assert.equal(up.failStreak, 0);
});

test('CV-07: solving questions on already-passed unit uses review quiz logic, never re-runs coverage pass/fail', async () => {
  const { store } = createMemoryStore();
  await store.init();

  await store.put('unitProgress', {
    id: 'fe-sample:fe-a-0101',
    packId: 'fe-sample',
    unitId: 'fe-a-0101',
    status: 'reviewing',
    passed: true,
    passedAt: '2026-12-20',
    revisit: false,
    passSource: 'quiz_coverage',
    review: { stage: 0, dueOn: '2026-12-28', lastRating: 3, source: 'quiz' },
  });

  const revAtt = [{ id: 'rev1', q: 'fe-site:1', u: 'fe-a-0101', ok: true, at: '2026-12-28T10:00:00+09:00' }];
  await store.put('quizAttempts', revAtt[0]);
  const res = await applyQuizResultsToUnitProgress(store, samplePack, revAtt, {
    todayKey: '2026-12-28',
  });
  assert.equal(res.updatedUnits[0].outcome, 'review_advanced');
  const up = await store.get('unitProgress', 'fe-sample:fe-a-0101');
  assert.equal(up.passed, true);
  assert.equal(up.review.stage, 1);
  assert.equal(up.review.dueOn, '2026-12-31');
});

test('CV-08: undated legacy attempts count only in initial cycle (startedAt=null) and are ignored after cycle reset', () => {
  const legacy = [
    { id: 'leg1', q: 'fe-site:14', u: 'fe-a-0202', ok: true, at: null },
    { id: 'leg2', q: 'fe-site:15', u: 'fe-a-0202', ok: true, at: null },
  ];
  const covFirst = computeUnitCoverage('fe-a-0202', legacy, {
    pack: samplePack,
    cycleStartedAt: null,
  });
  assert.equal(covFirst.answered, 2);
  assert.equal(covFirst.correct, 2);

  const covSecond = computeUnitCoverage('fe-a-0202', legacy, {
    pack: samplePack,
    cycleStartedAt: '2026-12-28T10:00:00+09:00',
  });
  assert.equal(covSecond.answered, 0);
  assert.equal(covSecond.correct, 0);
});

test('CV-09: pack.unitOverrides re-routes question mapping and coverage to overridden unit', () => {
  const baseMap = { 6: 'fe-a-0102', 7: 'fe-a-0102', 8: 'fe-a-0102', 14: 'fe-a-0202' };
  const customPack = {
    ...samplePack,
    unitOverrides: {
      'fe-site:14': 'fe-a-0102',
    },
  };
  const qIds0102 = getUnitQuestionIds('fe-a-0102', { pack: customPack, qUnitMap: baseMap });
  assert.ok(qIds0102.includes('fe-site:14'));
  assert.equal(qIds0102.length, 4); // 6, 7, 8, 14

  const attempts = [
    { id: 'ov1', q: 'fe-site:6', u: 'fe-a-0102', ok: true, at: '2026-12-28T10:00:00+09:00' },
    { id: 'ov2', q: 'fe-site:7', u: 'fe-a-0102', ok: true, at: '2026-12-28T10:01:00+09:00' },
    { id: 'ov3', q: 'fe-site:8', u: 'fe-a-0102', ok: true, at: '2026-12-28T10:02:00+09:00' },
    // Stored under old unit fe-a-0202, re-resolved to fe-a-0102 via unitOverrides
    { id: 'ov4', q: 'fe-site:14', u: 'fe-a-0202', ok: true, at: '2026-12-28T10:03:00+09:00' },
  ];
  const cov = computeUnitCoverage('fe-a-0102', attempts, { pack: customPack, qUnitMap: baseMap });
  assert.equal(cov.total, 4);
  assert.equal(cov.answered, 4);
  assert.equal(cov.correct, 4);
  assert.equal(cov.allAnswered, true);
});

// ---------------------------------------------------------------------------
// ZQ-01..ZQ-03: Zero-question units, generic no_quiz exception, map parity
// ---------------------------------------------------------------------------

test('ZQ-01: every FE pack unit has >= 5 questions and fe-a-0303 has 6 questions (171-175, 379)', () => {
  for (const u of samplePack.units) {
    const qIds = getUnitQuestionIds(u.id, { pack: samplePack });
    assert.ok(qIds.length >= 5, `Unit ${u.id} (${u.title}) has only ${qIds.length} questions`);
    assert.equal(isNoQuizUnit(u, { pack: samplePack }), false);
  }
  const q0303 = getUnitQuestionIds('fe-a-0303', { pack: samplePack });
  assert.deepEqual(q0303, [
    'fe-site:171',
    'fe-site:172',
    'fe-site:173',
    'fe-site:174',
    'fe-site:175',
    'fe-site:379',
  ]);
});

test('ZQ-02: custom pack with 0-question or passRule:no_quiz unit excludes it from denominator, readiness #1, pace forecast, and emits guide-only step', () => {
  const customPack = {
    packId: 'custom-zq',
    version: '1.0.0',
    title: 'Custom Pack',
    examName: 'Custom',
    license: 'MIT',
    author: 'tester',
    subjects: [{ id: 'A', label: '科目A' }],
    units: [
      { id: 'fe-a-0202', subject: 'A', order: 1, title: '問題あり単元', examWeight: 0.5 },
      { id: 'custom-zero', subject: 'A', order: 2, title: '問題なし単元', examWeight: 0.25 },
      { id: 'fe-a-0102', subject: 'A', order: 3, title: '明示対象外単元', passRule: 'no_quiz', examWeight: 0.25 },
    ],
  };

  assert.equal(isNoQuizUnit(customPack.units[0], { pack: customPack }), false);
  assert.equal(isNoQuizUnit(customPack.units[1], { pack: customPack }), true);
  assert.equal(isNoQuizUnit(customPack.units[2], { pack: customPack }), true);

  // Only fe-a-0202 passed -> phase denominator is 1, passedCount=1 -> consolidate!
  const passedOnlyQuiz = [
    { id: 'custom-zq:fe-a-0202', packId: 'custom-zq', unitId: 'fe-a-0202', status: 'reviewing', passed: true },
  ];
  const phase = computeStudyPhase({
    examDate: '2027-03-01',
    todayKey: '2026-12-28',
    unitProgress: passedOnlyQuiz,
    pack: customPack,
  });
  assert.equal(phase.totalUnits, 1);
  assert.equal(phase.passedCount, 1);
  assert.equal(phase.allUnitsPassed, true);

  // Readiness criterion 1 is met without passing zero-question units
  const readiness = computePassReadiness({
    pack: customPack,
    unitProgress: passedOnlyQuiz,
  });
  assert.equal(readiness.items[0].met, true);

  // Pace forecast excludes no_quiz units (remaining = 0)
  const pace = computePaceForecast({
    pack: customPack,
    unitProgress: passedOnlyQuiz,
    todayKey: '2026-12-28',
    examDate: '2027-03-01',
  });
  assert.equal(pace.remainingUnitCount, 0);

  // Today step when next untouched unit is no_quiz: guide-only step, no quiz step
  const noQuizFirstPack = {
    ...customPack,
    units: [
      { id: 'custom-zero', subject: 'A', order: 1, title: '問題なし単元', examWeight: 0.5 },
      { id: 'fe-a-0202', subject: 'A', order: 2, title: '問題あり単元', examWeight: 0.5 },
    ],
  };
  const oneMove = computeTodayOneMove({
    pack: noQuizFirstPack,
    unitProgress: [],
    settings: { examDate: '2027-03-01' },
    todayKey: '2026-12-28',
  });
  assert.equal(oneMove.steps.length, 1);
  assert.equal(oneMove.steps[0].kind, 'guide');
  assert.equal(oneMove.steps[0].unitId, 'custom-zero');
});

test('ZQ-03: FE_SITE_Q_UNIT_MAP matches ../fe-exam-site/q-unit-map.js identically', (t) => {
  const siteMapPath = path.resolve(rootDir, '../fe-exam-site/q-unit-map.js');
  if (!fs.existsSync(siteMapPath)) {
    t.skip('sibling fe-exam-site repo not present');
    return;
  }
  const ctx = {};
  vm.runInNewContext(
    `${fs.readFileSync(siteMapPath, 'utf8')}\nthis.__Q_UNIT_MAP__ = Q_UNIT_MAP;`,
    ctx
  );
  assert.deepEqual(FE_SITE_Q_UNIT_MAP, { ...ctx.__Q_UNIT_MAP__ });
});

// ---------------------------------------------------------------------------
// MG-02..MG-04: normalizeUnitPassStates purity, idempotency, borderline, promotion
// ---------------------------------------------------------------------------

test('MG-02: normalizeUnitPassStates reverts self-eval-only passes to learning & archives legacyReview; 2nd run returns []', () => {
  const input = [
    {
      id: 'fe-sample:fe-a-0101',
      packId: 'fe-sample',
      unitId: 'fe-a-0101',
      status: 'reviewing',
      review: { stage: 2, dueOn: '2026-12-30', lastRating: 3 },
      totalMin: 15,
    },
    {
      id: 'fe-sample:fe-a-0102',
      packId: 'fe-sample',
      unitId: 'fe-a-0102',
      status: 'mastered',
      masteredAt: '2026-12-20',
      review: { stage: 4, dueOn: null, lastRating: 3 },
      totalMin: 30,
    },
  ];

  const changed1 = normalizeUnitPassStates({
    unitProgress: input,
    quizAttempts: [],
    pack: samplePack,
    todayKey: '2026-12-28',
    nowIso: '2026-12-28T12:00:00+09:00',
  });
  assert.equal(changed1.length, 2);
  for (const rec of changed1) {
    assert.equal(rec.status, 'learning');
    assert.equal(rec.passed, false);
    assert.equal(rec.review, null);
    assert.equal(rec.masteredAt, null);
    assert.ok(rec.legacyReview);
  }

  // Idempotent on 2nd run
  const changed2 = normalizeUnitPassStates({
    unitProgress: changed1,
    quizAttempts: [],
    pack: samplePack,
    todayKey: '2026-12-28',
    nowIso: '2026-12-28T12:05:00+09:00',
  });
  assert.deepEqual(changed2, []);
});

test('MG-03: normalizeUnitPassStates revokes borderline passes and keeps legitimate quiz passes as legacy_batch', () => {
  const input = [
    {
      id: 'fe-sample:fe-a-0101',
      packId: 'fe-sample',
      unitId: 'fe-a-0101',
      status: 'reviewing',
      passed: true,
      passedAt: '2026-12-20',
      lastQuizOutcome: 'borderline',
      mandatoryNextDayReview: true,
      review: { stage: 0, dueOn: '2026-12-21', lastResult: 'borderline' },
    },
    {
      id: 'fe-sample:fe-a-0102',
      packId: 'fe-sample',
      unitId: 'fe-a-0102',
      status: 'reviewing',
      passed: true,
      passedAt: '2026-12-20',
      lastQuizOutcome: 'passed',
      review: { stage: 1, dueOn: '2026-12-24', lastResult: 'pass' },
    },
  ];

  const changed = normalizeUnitPassStates({
    unitProgress: input,
    quizAttempts: [],
    pack: samplePack,
    todayKey: '2026-12-28',
    nowIso: '2026-12-28T12:00:00+09:00',
  });

  const borderlineAfter = changed.find((r) => r.unitId === 'fe-a-0101');
  const legitAfter = changed.find((r) => r.unitId === 'fe-a-0102');

  assert.equal(borderlineAfter.passed, false);
  assert.equal(borderlineAfter.status, 'learning');
  assert.equal(borderlineAfter.review, null);

  assert.equal(legitAfter.passed, true);
  assert.equal(legitAfter.passSource, 'legacy_batch');
  assert.equal(legitAfter.status, 'reviewing');

  // 2nd run returns []
  const changed2 = normalizeUnitPassStates({
    unitProgress: changed,
    quizAttempts: [],
    pack: samplePack,
    todayKey: '2026-12-28',
    nowIso: '2026-12-28T12:05:00+09:00',
  });
  assert.deepEqual(changed2, []);
});

test('MG-04: normalizeUnitPassStates promotes unpassed units that satisfy P0-2 coverage from existing quizAttempts', () => {
  const qIds0202 = getUnitQuestionIds('fe-a-0202', { pack: samplePack });
  const attempts = qIds0202.map((qId, idx) => ({
    id: `m${idx + 1}`,
    q: qId,
    u: 'fe-a-0202',
    ok: true,
    at: `2026-12-27T10:${String(idx).padStart(2, '0')}:00+09:00`,
  }));

  const changed = normalizeUnitPassStates({
    unitProgress: [],
    quizAttempts: attempts,
    pack: samplePack,
    todayKey: '2026-12-28',
    nowIso: '2026-12-28T12:00:00+09:00',
  });
  assert.equal(changed.length, 1);
  assert.equal(changed[0].unitId, 'fe-a-0202');
  assert.equal(changed[0].passed, true);
  assert.equal(changed[0].passSource, 'quiz_coverage');
  assert.equal(changed[0].status, 'reviewing');

  // Idempotent on 2nd run
  const changed2 = normalizeUnitPassStates({
    unitProgress: changed,
    quizAttempts: attempts,
    pack: samplePack,
    todayKey: '2026-12-28',
    nowIso: '2026-12-28T12:05:00+09:00',
  });
  assert.deepEqual(changed2, []);
});

test('P2: map manual status options disable reviewing/mastered for unpassed units and enable all 4 for passed units', () => {
  const untouchedOpts = getManualStatusOptions(null);
  assert.deepEqual(
    untouchedOpts.map((o) => [o.value, o.disabled]),
    [
      ['untouched', false],
      ['learning', false],
      ['reviewing', true],
      ['mastered', true],
    ]
  );

  const revisitOpts = getManualStatusOptions({
    status: 'reviewing',
    passed: false,
    revisit: true,
  });
  assert.deepEqual(
    revisitOpts.map((o) => [o.value, o.disabled]),
    [
      ['untouched', false],
      ['learning', false],
      ['reviewing', true],
      ['mastered', true],
    ]
  );

  const passedOpts = getManualStatusOptions({
    status: 'reviewing',
    passed: true,
    revisit: false,
  });
  assert.deepEqual(
    passedOpts.map((o) => [o.value, o.disabled]),
    [
      ['untouched', false],
      ['learning', false],
      ['reviewing', false],
      ['mastered', false],
    ]
  );
});

test('Regression: fe-a-0201 display score matches exact unit question IDs, never contradicts 0/N coverage, and passes on same-batch retry', async () => {
  const { store, storage } = createMemoryStore();
  await store.init();

  const qIds0201 = getUnitQuestionIds('fe-a-0201', { pack: samplePack });
  assert.equal(qIds0201.length, 10);
  assert.ok(qIds0201.includes('fe-site:16') && qIds0201.includes('fe-site:159') && qIds0201.includes('fe-site:160'));

  // 1) Cycle 1 fails (7/10 < 80%) + unrelated questions tagged with u='fe-a-0201' (fe-site:14 -> fe-a-0202, fe-site:999 -> unmapped)
  const batch1 = [
    { id: 'r_f1', q: 'fe-site:14', u: 'fe-a-0201', ok: true, at: '2026-12-28T10:00:00+09:00' },
    { id: 'r_f2', q: 'fe-site:15', u: 'fe-a-0201', ok: true, at: '2026-12-28T10:00:30+09:00' },
    { id: 'r_f3', q: 'fe-site:999', u: 'fe-a-0201', ok: true, at: '2026-12-28T10:00:45+09:00' },
    ...qIds0201.map((qId, idx) => ({
      id: `r_${idx + 1}`,
      q: qId,
      u: 'fe-a-0201',
      ok: idx < 7,
      at: `2026-12-28T10:${String(1 + idx).padStart(2, '0')}:00+09:00`,
    })),
  ];
  storage.setItem(QUIZ_LOG_KEY, JSON.stringify(batch1));
  await syncAndBridgeQuizResults(store, samplePack, { storage, todayKey: '2026-12-28' });

  const attempts1 = await store.list('quizAttempts');
  const up1 = await store.get('unitProgress', 'fe-sample:fe-a-0201');
  assert.equal(isUnitPassed(up1), false);
  const cov1 = computeUnitCoverage('fe-a-0201', attempts1, {
    pack: samplePack,
    cycleStartedAt: up1.passCycle?.startedAt || null,
  });
  assert.equal(cov1.total, 10);
  assert.equal(cov1.answered, 0);
  // Display score must NOT contradict 0/10 coverage
  const score1 = computeUnitDisplayScore('fe-a-0201', {
    progress: up1,
    quizAttempts: attempts1,
    quizStats: computeQuizStatsByUnit(attempts1, { pack: samplePack }).get('fe-a-0201'),
    pack: samplePack,
  });
  assert.equal(score1, null);
  // Unmapped fe-site:999 must not leak into computeQuizStatsByUnit for fe-a-0201
  assert.equal(computeQuizStatsByUnit(attempts1, { pack: samplePack }).get('fe-a-0201').total, 10);

  // 2) Partial Cycle 2 progress (2/10 answered, 2 correct) -> display score matches coverage (正解 2/10)
  const batch2 = [
    ...batch1,
    { id: 'r_p1', q: qIds0201[0], u: 'fe-a-0201', ok: true, at: '2026-12-28T10:20:00+09:00' },
    { id: 'r_p2', q: qIds0201[1], u: 'fe-a-0201', ok: true, at: '2026-12-28T10:21:00+09:00' },
  ];
  storage.setItem(QUIZ_LOG_KEY, JSON.stringify(batch2));
  await syncAndBridgeQuizResults(store, samplePack, { storage, todayKey: '2026-12-28' });
  const attempts2 = await store.list('quizAttempts');
  const up2 = await store.get('unitProgress', 'fe-sample:fe-a-0201');
  const score2 = computeUnitDisplayScore('fe-a-0201', {
    progress: up2,
    quizAttempts: attempts2,
    pack: samplePack,
  });
  assert.equal(score2?.label, '正解 2/10');

  // 3) Failing Cycle 1 + immediately passing Cycle 2 (10/10) in a SINGLE sync batch passes unit & unlocks 定着
  const { store: storeSingle, storage: storageSingle } = createMemoryStore();
  await storeSingle.init();
  const singleBatchRetry = [
    ...qIds0201.map((qId, idx) => ({
      id: `sb_f_${idx + 1}`,
      q: qId,
      u: 'fe-a-0201',
      ok: idx < 7,
      at: `2026-12-28T11:${String(idx).padStart(2, '0')}:00+09:00`,
    })),
    ...qIds0201.map((qId, idx) => ({
      id: `sb_p_${idx + 1}`,
      q: qId,
      u: 'fe-a-0201',
      ok: true,
      at: `2026-12-28T11:${String(20 + idx).padStart(2, '0')}:00+09:00`,
    })),
  ];
  storageSingle.setItem(QUIZ_LOG_KEY, JSON.stringify(singleBatchRetry));
  await syncAndBridgeQuizResults(storeSingle, samplePack, {
    storage: storageSingle,
    todayKey: '2026-12-28',
  });
  const upPassed = await storeSingle.get('unitProgress', 'fe-sample:fe-a-0201');
  assert.equal(isUnitPassed(upPassed), true);
  assert.equal(upPassed.status, 'reviewing');
  const masteredOpt = getManualStatusOptions(upPassed).find((o) => o.value === 'mastered');
  assert.equal(masteredOpt.disabled, false);
  const scorePassed = computeUnitDisplayScore('fe-a-0201', {
    progress: upPassed,
    quizAttempts: await storeSingle.list('quizAttempts'),
    pack: samplePack,
  });
  assert.equal(scorePassed?.label, '正解 10/10');
});

test('Regression: all 55 pack units match fe-exam-site/quiz.html ?unit= Q_UNIT_MAP pool', (t) => {
  const siteDir = path.resolve(rootDir, '../fe-exam-site');
  const quizHtmlPath = path.join(siteDir, 'quiz.html');
  const qMapPath = path.join(siteDir, 'q-unit-map.js');
  if (!fs.existsSync(quizHtmlPath) || !fs.existsSync(qMapPath)) {
    t.skip('sibling fe-exam-site repo not present');
    return;
  }
  const quizHtml = fs.readFileSync(quizHtmlPath, 'utf8');
  const bank = JSON.parse(quizHtml.match(/const\s+BANK\s*=\s*(\[[\s\S]*?\]);/)[1]);
  const qCtx = {};
  vm.runInNewContext(`${fs.readFileSync(qMapPath, 'utf8')}\nthis.Q_UNIT_MAP = Q_UNIT_MAP;`, qCtx);
  const qUnitMap = qCtx.Q_UNIT_MAP;

  assert.equal(samplePack.units.length, 55);
  for (const u of samplePack.units) {
    const noteIds = getUnitQuestionIds(u.id, { pack: samplePack });
    const siteIds = bank
      .filter((q) => qUnitMap[q.id] === u.id)
      .map((q) => `fe-site:${q.id}`)
      .sort((a, b) => Number(a.split(':')[1]) - Number(b.split(':')[1]));
    assert.deepEqual(siteIds, noteIds, `Unit ${u.id} (${u.title}) pool mismatch`);
    assert.ok(siteIds.length >= 1, `Unit ${u.id} has 0 questions`);
  }
});
