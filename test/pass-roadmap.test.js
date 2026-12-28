import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatLocalISO } from '../src/domain/daykey.js';
import {
  ALL_READY_COPY,
  computeDailyScoreDelta,
  computePassReadiness,
  computeSubjectEstimate,
  detectWeakUnits,
  PASS_LINE_SCORE,
} from '../src/domain/estimate.js';
import {
  applyReviewQuizResult,
  DAILY_REVIEW_LIMIT,
  evaluateUnitQuizBatch,
  selectDailyReviewBatch,
} from '../src/domain/mastery.js';
import {
  computeFinalMockSchedule,
  computeGapAdjustment,
  computePaceForecast,
  computeStreakWithRestAllowance,
  computeStudyPhase,
  computeTodayOneMove,
} from '../src/domain/phase.js';
import { encodeQuizTransferCode, QUIZ_LOG_KEY } from '../src/domain/quiz.js';
import {
  encodeQuizHashPayload,
  parseQuizHashResults,
  syncAndBridgeQuizResults,
} from '../src/domain/quizBridge.js';
import { createMemoryStore } from './helpers/memory-storage.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const samplePack = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'content/packs/fe-sample.json'), 'utf8')
);

function makeSession(dayKey, minutes = 15) {
  const end = new Date(`${dayKey}T20:00:00+09:00`);
  const start = new Date(end.getTime() - minutes * 60000);
  return {
    id: `s_${dayKey}_${minutes}`,
    trackId: 'exam',
    dayKey,
    startedAt: start.toISOString(),
    endedAt: end.toISOString(),
    pausedMs: 0,
    deletedAt: null,
  };
}

// ---------------------------------------------------------------------------
// 便1: quizBridge — quiz results update unitProgress (same-origin + #r= hash)
// ---------------------------------------------------------------------------
test('Pass 便1: syncAndBridgeQuizResults updates unitProgress when 5 questions are solved (same-origin and #r= hash)', async () => {
  const { store, storage } = createMemoryStore();
  await store.init();

  const batch5 = [
    { id: 'b1', q: 'fe-site:1', u: 'fe-a-0101', ok: true, at: '2026-12-28T10:00:00+09:00' },
    { id: 'b2', q: 'fe-site:2', u: 'fe-a-0101', ok: true, at: '2026-12-28T10:01:00+09:00' },
    { id: 'b3', q: 'fe-site:3', u: 'fe-a-0101', ok: true, at: '2026-12-28T10:02:00+09:00' },
    { id: 'b4', q: 'fe-site:4', u: 'fe-a-0101', ok: true, at: '2026-12-28T10:03:00+09:00' },
    { id: 'b5', q: 'fe-site:5', u: 'fe-a-0101', ok: false, at: '2026-12-28T10:04:00+09:00' },
  ];
  storage.setItem(QUIZ_LOG_KEY, JSON.stringify(batch5));

  const res = await syncAndBridgeQuizResults(store, samplePack, {
    storage,
    todayKey: '2026-12-28',
  });
  assert.equal(res.added, 5);
  assert.equal(res.updatedUnits.length, 1);
  assert.equal(res.updatedUnits[0].unitId, 'fe-a-0101');
  assert.equal(res.updatedUnits[0].outcome, 'passed');

  const up = await store.get('unitProgress', 'fe-sample:fe-a-0101');
  assert.equal(up.status, 'reviewing');
  assert.equal(up.passed, true);
  assert.equal(up.review.dueOn, '2026-12-29');

  // Cross-origin `#r=` hash payload (TQR1 and compact base64url)
  // fe-a-0102 has 3 questions (6,7,8): 1st attempt per question is all correct -> passed under P0-2 coverage rule
  const hashAttempts = [
    { id: 'h1', q: 'fe-site:6', u: 'fe-a-0102', ok: true, at: '2026-12-28T11:00:00+09:00' },
    { id: 'h2', q: 'fe-site:7', u: 'fe-a-0102', ok: true, at: '2026-12-28T11:01:00+09:00' },
    { id: 'h3', q: 'fe-site:8', u: 'fe-a-0102', ok: true, at: '2026-12-28T11:02:00+09:00' },
    { id: 'h4', q: 'fe-site:6', u: 'fe-a-0102', ok: false, at: '2026-12-28T11:03:00+09:00' },
    { id: 'h5', q: 'fe-site:7', u: 'fe-a-0102', ok: false, at: '2026-12-28T11:04:00+09:00' },
  ];
  const compactEncoded = encodeQuizHashPayload(hashAttempts);
  assert.equal(parseQuizHashResults(`https://example.invalid/#/today?r=${compactEncoded}`, new Set(['fe-a-0102'])).length, 5);

  const tqr = encodeQuizTransferCode(hashAttempts);
  const res2 = await syncAndBridgeQuizResults(store, samplePack, {
    storage,
    urlOrHash: `https://example.invalid/#/today?r=${encodeURIComponent(tqr)}`,
    todayKey: '2026-12-28',
  });
  assert.equal(res2.added, 5);
  const up2 = await store.get('unitProgress', 'fe-sample:fe-a-0102');
  assert.equal(up2.status, 'reviewing');
  assert.equal(up2.passed, true);
  assert.equal(up2.passSource, 'quiz_coverage');
  assert.equal(up2.mandatoryNextDayReview, false);
});

// ---------------------------------------------------------------------------
// 便2: mastery — >=80% pass, <80% fail (no borderline), 2x fail -> revisit, day-14 mastery, daily 3-item cap
// ---------------------------------------------------------------------------
test('Pass 便2: evaluateUnitQuizBatch handles 4/5 pass, 3/5 fail (no borderline), and 2x fail -> revisit', () => {
  const todayKey = '2026-12-28';

  // 4/5 -> passed
  const pass4 = evaluateUnitQuizBatch(null, { correct: 4, total: 5, todayKey });
  assert.equal(pass4.outcome, 'passed');
  assert.equal(pass4.passed, true);
  assert.equal(pass4.status, 'reviewing');
  assert.equal(pass4.review.dueOn, '2026-12-29');
  assert.equal(pass4.mandatoryNextDayReview, false);

  // 3/5 (60% < 80%) -> fail (borderline removed under P0-2)
  const fail3 = evaluateUnitQuizBatch(null, { correct: 3, total: 5, todayKey });
  assert.equal(fail3.outcome, 'retry_visual');
  assert.equal(fail3.passed, false);
  assert.equal(fail3.status, 'learning');
  assert.equal(fail3.returnToVisual, true);
  assert.equal(fail3.failStreak, 1);

  // 1st <=2/5 -> retry visual & different questions
  const fail1 = evaluateUnitQuizBatch(null, { correct: 2, total: 5, todayKey });
  assert.equal(fail1.outcome, 'retry_visual');
  assert.equal(fail1.status, 'learning');
  assert.equal(fail1.returnToVisual, true);
  assert.equal(fail1.failStreak, 1);
  assert.equal(fail1.revisit, false);

  // 2nd consecutive fail -> revisit flag & advance past unit
  const fail2 = evaluateUnitQuizBatch(fail1, { correct: 1, total: 5, todayKey });
  assert.equal(fail2.outcome, 'revisit');
  assert.equal(fail2.revisit, true);
  assert.equal(fail2.advancePastUnit, true);
  assert.equal(fail2.failStreak, 2);

  // Review progression -> day-14 review correct + >=80% -> mastered
  const r1 = applyReviewQuizResult(pass4, { ok: true, todayKey: '2026-12-29', recentAccuracy: 85 });
  assert.equal(r1.review.stage, 1);
  assert.equal(r1.review.dueOn, '2027-01-01');
  const rMastered = applyReviewQuizResult(
    { ...pass4, passed: true, passedAt: '2026-12-10', review: { stage: 3, dueOn: '2026-12-28' } },
    { ok: true, todayKey: '2026-12-28', recentAccuracy: 85 }
  );
  assert.equal(rMastered.status, 'mastered');
  assert.equal(rMastered.review.dueOn, null);

  // Wrong on review -> reset to stage 0 (+1d)
  const rWrong = applyReviewQuizResult(r1, { ok: false, todayKey: '2027-01-01' });
  assert.equal(rWrong.review.stage, 0);
  assert.equal(rWrong.review.dueOn, '2027-01-02');
});

test('Pass 便2: selectDailyReviewBatch caps 30 due reviews to 3 prioritized by overdueDays * examWeight', () => {
  const queue30 = samplePack.units.slice(0, 30).map((u, i) => ({
    unitId: u.id,
    packId: samplePack.packId,
    dueOn: '2026-12-20',
    overdueDays: i + 1,
    stage: 0,
  }));

  const res = selectDailyReviewBatch(queue30, { pack: samplePack, limit: DAILY_REVIEW_LIMIT });
  assert.equal(res.items.length, 3);
  assert.equal(res.totalDue, 30);
  assert.equal(res.overflowCount, 27);
  assert.ok(res.items[0].priority >= res.items[1].priority);
  assert.ok(res.items[1].priority >= res.items[2].priority);
});

// ---------------------------------------------------------------------------
// 便3: phase, gap 0/3/14, streak with 2-day weekly rest allowance, Subject B cadence
// ---------------------------------------------------------------------------
test('Pass 便3: 4 phases x gap days 0 / 3 / 14 + weekly 2-day rest allowance', () => {
  const todayKey = '2026-12-28';
  const allPassed = samplePack.units.map((u) => ({
    id: `fe-sample:${u.id}`,
    packId: 'fe-sample',
    unitId: u.id,
    status: 'reviewing',
    passed: true,
  }));

  // 4 phases
  assert.equal(computeStudyPhase({ examDate: '2027-02-15', todayKey, unitProgress: [], pack: samplePack }).phase, 'initial');
  assert.equal(computeStudyPhase({ examDate: '2027-02-15', todayKey, unitProgress: allPassed, pack: samplePack }).phase, 'consolidate');
  assert.equal(computeStudyPhase({ examDate: '2027-01-15', todayKey, unitProgress: [], pack: samplePack }).phase, 'final');
  assert.equal(computeStudyPhase({ examDate: '2026-12-29', todayKey, unitProgress: [], pack: samplePack }).phase, 'eve');
  // Unset examDate defaults to +84 days (12 weeks)
  const defPhase = computeStudyPhase({ examDate: null, todayKey, unitProgress: [], pack: samplePack });
  assert.equal(defPhase.isDefaultExamDate, true);
  assert.equal(defPhase.daysUntilExam, 84);

  // Gap days: 0, 3, 14 across all 4 phases
  const sessionsByGap = {
    0: [makeSession('2026-12-27')],
    3: [makeSession('2026-12-25')],
    14: [makeSession('2026-12-14')],
  };

  assert.equal(computeGapAdjustment({ sessions: sessionsByGap[0], todayKey }).mode, 'normal');
  const g3 = computeGapAdjustment({ sessions: sessionsByGap[3], todayKey });
  assert.equal(g3.mode, 'welcome_back');
  assert.equal(g3.shiftReviewDays, 3);
  assert.equal(g3.hideBacklogCount, true);
  assert.equal(g3.offerReplan, false);

  const g14 = computeGapAdjustment({ sessions: sessionsByGap[14], todayKey });
  assert.equal(g14.mode, 'replan');
  assert.equal(g14.shiftReviewDays, 14);
  assert.equal(g14.offerReplan, true);

  for (const examDate of ['2027-02-15', '2027-01-15', '2026-12-29']) {
    for (const gapKey of [0, 3, 14]) {
      const oneMove = computeTodayOneMove({
        pack: samplePack,
        unitProgress: examDate === '2027-02-15' ? [] : allPassed,
        sessions: sessionsByGap[gapKey],
        settings: { examDate },
        todayKey,
      });
      assert.ok(oneMove.steps.length >= 1 && oneMove.steps.length <= 3);
      assert.ok(oneMove.primaryStep);
    }
  }

  // Weekly 2-day rest allowance preserves streak over 2 missed days
  const restStreak = computeStreakWithRestAllowance({
    sessions: [
      makeSession('2026-12-28'), // Mon
      // Sun 27 & Sat 26 missed (2 rest days in previous week)
      makeSession('2026-12-25'), // Fri
      makeSession('2026-12-24'), // Thu
    ],
    todayKey: '2026-12-28',
  });
  assert.equal(restStreak.totalStudyDays, 3);
  assert.equal(restStreak.streakWithRestDays, 3);
  assert.equal(restStreak.weekLabel, '今週 1/7日');
  assert.equal(restStreak.showThirdDayPrompt, true);
});

// ---------------------------------------------------------------------------
// 便4: estimate, ±2SE narrowing, pass readiness 4 criteria, weak unit detection
// ---------------------------------------------------------------------------
test('Pass 便4: estimate starts ~250 with wide band, narrows with answers, Subject B < 10 insufficient, weak units <= 3', () => {
  // 0 attempts -> ~250 pts, wide margin
  const emptyA = computeSubjectEstimate('A', { pack: samplePack, quizAttempts: [] });
  assert.equal(emptyA.score, 250);
  assert.ok(emptyA.margin >= 200, `Expected wide margin at 0 attempts, got ${emptyA.margin}`);

  // Subject B < 10 attempts -> insufficientData
  const emptyB = computeSubjectEstimate('B', { pack: samplePack, quizAttempts: [] });
  assert.equal(emptyB.insufficientData, true);
  assert.equal(emptyB.statusText, 'データが足りません');

  // All Subject A units 8/8 correct -> high score, narrow margin, lower >= 600
  const todayMiddayIso = formatLocalISO(new Date(2026, 11, 28, 12, 0, 0));
  const allCorrectA = [];
  samplePack.units
    .filter((u) => u.subject === 'A')
    .forEach((u, ui) => {
      for (let i = 0; i < 8; i += 1) {
        allCorrectA.push({
          id: `ac_${ui}_${i}`,
          q: `space:q_${ui}_${i}`,
          u: u.id,
          ok: true,
          at: todayMiddayIso,
        });
      }
    });
  const strongA = computeSubjectEstimate('A', { pack: samplePack, quizAttempts: allCorrectA });
  assert.ok(strongA.score >= 800, `Expected high score, got ${strongA.score}`);
  assert.ok(strongA.margin < emptyA.margin / 3, `Expected much narrower band: ${strongA.margin} vs ${emptyA.margin}`);
  assert.ok(strongA.lower >= PASS_LINE_SCORE, `Expected lower >= 600, got ${strongA.lower}`);

  // 4 criteria all met -> ALL_READY_COPY
  const allPassedProgress = samplePack.units.map((u) => ({
    id: `fe-sample:${u.id}`,
    packId: 'fe-sample',
    unitId: u.id,
    status: 'mastered',
    passed: true,
  }));
  const readiness = computePassReadiness({
    pack: samplePack,
    unitProgress: allPassedProgress,
    quizAttempts: allCorrectA,
    officialMocks: [
      { subject: 'A', scoreRate: 70, at: '2026-12-20' },
      { subject: 'A', scoreRate: 75, at: '2026-12-25' },
      { subject: 'B', scoreRate: 70, at: '2026-12-26' },
    ],
  });
  assert.equal(readiness.allReady, true);
  assert.equal(readiness.message, ALL_READY_COPY);

  // Weak units: all 4 triggers & cap at 3
  const weak = detectWeakUnits({
    pack: samplePack,
    unitProgress: [
      { id: 'fe-sample:fe-a-0104', packId: 'fe-sample', unitId: 'fe-a-0104', status: 'reviewing', revisit: true },
    ],
    quizAttempts: [
      // fe-a-0101: 3 attempts < 60%
      { id: 'w1', q: 'fe-site:1', u: 'fe-a-0101', ok: false, at: '2026-12-27T10:00:00+09:00' },
      { id: 'w2', q: 'fe-site:2', u: 'fe-a-0101', ok: false, at: '2026-12-27T10:01:00+09:00' },
      { id: 'w3', q: 'fe-site:3', u: 'fe-a-0101', ok: true, at: '2026-12-27T10:02:00+09:00' },
      // fe-a-0102: same question wrong 2x in a row + same wrong choice 2x
      { id: 'w4', q: 'fe-site:6', u: 'fe-a-0102', ok: false, choice: 2, at: '2026-12-27T10:03:00+09:00' },
      { id: 'w5', q: 'fe-site:6', u: 'fe-a-0102', ok: false, choice: 2, at: '2026-12-27T10:04:00+09:00' },
      // fe-a-0103: low accuracy
      { id: 'w6', q: 'fe-site:9', u: 'fe-a-0103', ok: false, at: '2026-12-27T10:05:00+09:00' },
      { id: 'w7', q: 'fe-site:10', u: 'fe-a-0103', ok: false, at: '2026-12-27T10:06:00+09:00' },
      { id: 'w8', q: 'fe-site:11', u: 'fe-a-0103', ok: false, at: '2026-12-27T10:07:00+09:00' },
    ],
  });
  assert.equal(weak.length, 3);

  // Positive score delta
  const delta = computeDailyScoreDelta({
    pack: samplePack,
    quizAttempts: allCorrectA.slice(0, 16),
    todayKey: '2026-12-28',
  });
  assert.ok(delta.delta > 0);
  assert.match(delta.label, /昨日より \+\d+点（推定）/);
});

// ---------------------------------------------------------------------------
// 便5: 21d / 5d / 1d mock switching & pace forecast
// ---------------------------------------------------------------------------
test('Pass 便5: final mock schedule switches cleanly at 21d / 5d / 1d and pace forecast computes', () => {
  const d21 = computeFinalMockSchedule({ daysUntilExam: 21, todayKey: '2026-12-28' });
  assert.equal(d21.newMockAllowed, true);
  assert.equal(d21.mode, 'mock_a');
  assert.equal(d21.questions, 20);

  const d5 = computeFinalMockSchedule({ daysUntilExam: 5, todayKey: '2026-12-28' });
  assert.equal(d5.newMockAllowed, false);
  assert.equal(d5.mode, 'final_review_only');

  const d1 = computeFinalMockSchedule({ daysUntilExam: 1, todayKey: '2026-12-28' });
  assert.equal(d1.newMockAllowed, false);
  assert.equal(d1.mode, 'eve_keypoints');

  const forecastBehind = computePaceForecast({
    pack: samplePack,
    unitProgress: [],
    sessions: [makeSession('2026-12-27', 10)],
    examDate: '2027-01-15',
    todayKey: '2026-12-28',
  });
  assert.equal(forecastBehind.onTrack, false);
  assert.match(forecastBehind.message, /全単元の通過は/);
  assert.match(forecastBehind.message, /後回しにすると間に合います/);
});
