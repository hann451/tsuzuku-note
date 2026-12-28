import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveOfficialExamResource, validatePack } from '../src/content/loader.js';
import { addDays, formatLocalISO } from '../src/domain/daykey.js';
import {
  aggregateOfficialMocks,
  ALL_READY_COPY,
  computePassReadiness,
  detectWeakUnits,
  validateMockResult,
} from '../src/domain/estimate.js';
import { buildExportPayload, importBackupText } from '../src/domain/export.js';
import {
  computeUnitCoverage,
  getRequiredPassCorrect,
  getUnitQuestionIds,
  isUnitPassed,
} from '../src/domain/mastery.js';
import {
  buildReviewStep,
  computeFinalMockSchedule,
  computeTodayOneMove,
  persistTodayOneMovePlan,
  selectConsolidateWeakUnit,
  shouldShowStandaloneMinLineRow,
  syncMinLineFromPlan,
} from '../src/domain/phase.js';
import { encodeQuizTransferCode } from '../src/domain/quiz.js';
import {
  applyQuizResultsToUnitProgress,
  QUIZ_IMPORT_BANNER_WINDOW_MS,
  shouldShowQuizImportBanner,
  tryImportQuizFromClipboardOrFallback,
} from '../src/domain/quizBridge.js';
import { buildSessionUnitQuizHref, saveSessionReflection } from '../src/domain/session.js';
import { t } from '../src/i18n/ja.js';
import { parseRoute } from '../src/router.js';
import { createLocalAdapter, keyFor } from '../src/store/adapters/local.js';
import { createStore } from '../src/store/index.js';
import { CURRENT_SCHEMA_VERSION, migrateData } from '../src/store/migrate.js';
import { resolveStepAction } from '../src/ui/screens/today-actions.js';
import { createMemoryStore } from './helpers/memory-storage.js';

const require = createRequire(import.meta.url);

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const samplePack = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'content/packs/fe-sample.json'), 'utf8')
);

// ---------------------------------------------------------------------------
// MG-01 & MG-05: Schema v3, mockResults migration, backup roundtrip + normalization
// ---------------------------------------------------------------------------

test('MG-01: v2 -> v3 initializes mockResults=[] and converts meta.officialMocks with legacyRate:true', async () => {
  assert.equal(CURRENT_SCHEMA_VERSION, 3);

  const v2Empty = migrateData({
    meta: { schemaVersion: 2, app: { name: 'つづくノート', version: '0.1.0' } },
    tasks: [],
    sessions: [],
    unitProgress: [],
    dayLogs: [],
    todos: [],
    quizAttempts: [],
  });
  assert.equal(v2Empty.meta.schemaVersion, 3);
  assert.deepEqual(v2Empty.mockResults, []);

  const v2WithMocks = migrateData({
    meta: {
      schemaVersion: 2,
      officialMocks: [
        { subject: 'A', scoreRate: 72, at: '2026-12-20' },
        { subject: 'B', scoreRate: 68, at: '2026-12-22' },
      ],
    },
    tasks: [],
  });
  assert.equal(v2WithMocks.mockResults.length, 2);
  assert.equal(v2WithMocks.mockResults[0].subject, 'A');
  assert.equal(v2WithMocks.mockResults[0].part, 'all');
  assert.equal(v2WithMocks.mockResults[0].total, 100);
  assert.equal(v2WithMocks.mockResults[0].correct, 72);
  assert.equal(v2WithMocks.mockResults[0].legacyRate, true);
  assert.equal(v2WithMocks.mockResults[1].subject, 'B');
  assert.equal(v2WithMocks.mockResults[1].correct, 68);
  assert.equal(v2WithMocks.mockResults[1].legacyRate, true);

  // Local adapter upgrade on init() also migrates meta.officialMocks -> mockResults
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  storage.setItem(
    keyFor('meta'),
    JSON.stringify({
      schemaVersion: 2,
      userId: 'local',
      deviceId: 'd_v2',
      officialMocks: [{ subject: 'A', scoreRate: 75, at: '2026-12-24' }],
    })
  );
  const store = createStore(createLocalAdapter({ storage }));
  await store.init();
  assert.equal((await store.getMeta()).schemaVersion, 3);
  const migratedLocal = await store.list('mockResults');
  assert.equal(migratedLocal.length, 1);
  assert.equal(migratedLocal[0].correct, 75);
  assert.equal(migratedLocal[0].legacyRate, true);
});

test('MG-05: mockResults roundtrips through export/import, and importing old self-eval backup normalizes unitProgress', async () => {
  const { store } = createMemoryStore();
  await store.init();

  await store.put('mockResults', {
    id: 'mr_roundtrip_1',
    packId: 'fe-sample',
    subject: 'A',
    round: 1,
    part: 1,
    correct: 15,
    total: 20,
    takenOn: '2026-12-28',
    source: 'ipa-public',
  });

  const payload = buildExportPayload(store.snapshot());
  assert.equal(payload.meta.schemaVersion, 3);
  assert.equal(payload.mockResults.length, 1);
  assert.equal(payload.mockResults[0].id, 'mr_roundtrip_1');

  // Clear and restore via importBackupText
  await store.clearAllData();
  assert.equal((await store.list('mockResults')).length, 0);

  await importBackupText(store, JSON.stringify(payload), 'replace', { pack: samplePack });
  const restoredMocks = await store.list('mockResults');
  assert.equal(restoredMocks.length, 1);
  assert.equal(restoredMocks[0].correct, 15);
  assert.equal(restoredMocks[0].total, 20);

  // Import old v2 backup with self-eval-only reviewing/mastered -> normalized to learning
  const legacyBackup = {
    meta: {
      schemaVersion: 2,
      app: { name: 'つづくノート', version: '0.1.0' },
      exportedAt: '2026-12-27T10:00:00+09:00',
    },
    tasks: [],
    sessions: [],
    unitProgress: [
      {
        id: 'fe-sample:fe-a-0101',
        packId: 'fe-sample',
        unitId: 'fe-a-0101',
        status: 'mastered',
        masteredAt: '2026-12-20',
        review: { stage: 4, dueOn: null, lastRating: 3 },
      },
    ],
    dayLogs: [],
    todos: [],
    quizAttempts: [],
  };
  await importBackupText(store, JSON.stringify(legacyBackup), 'replace', {
    pack: samplePack,
    todayKey: '2026-12-28',
  });
  const normalizedUp = await store.get('unitProgress', 'fe-sample:fe-a-0101');
  assert.equal(normalizedUp.status, 'learning');
  assert.equal(normalizedUp.passed, false);
  assert.equal(normalizedUp.review, null);
  assert.ok(normalizedUp.legacyReview);
});

// ---------------------------------------------------------------------------
// TD-01..TD-04: Final 21-day schedule, eve /keypoints, mock chunk progression, readiness
// ---------------------------------------------------------------------------

test('TD-01: all 16 final-phase mock/review days never default to unit 1, and every unit-based step has a valid unitId', () => {
  const todayKey = '2026-12-28';
  const allPassed = samplePack.units.map((u) => ({
    id: `fe-sample:${u.id}`,
    packId: 'fe-sample',
    unitId: u.id,
    status: 'reviewing',
    passed: true,
  }));

  // Days 21 down to 6 (16 days) + Days 5 down to 2 (final_review_only)
  for (let daysUntil = 21; daysUntil >= 2; daysUntil -= 1) {
    const examDate = addDays(todayKey, daysUntil);
    const oneMove = computeTodayOneMove({
      pack: samplePack,
      unitProgress: allPassed,
      quizAttempts: [],
      mockResults: [],
      settings: { examDate },
      todayKey,
    });
    assert.equal(oneMove.phase.phase, 'final');
    assert.ok(oneMove.primaryStep, `daysUntil=${daysUntil} must have primaryStep`);

    const primaryAction = resolveStepAction(oneMove.primaryStep);
    assert.equal(primaryAction.disabled, false, `daysUntil=${daysUntil} primary CTA must be enabled`);
    if (primaryAction.type === 'start_unit') {
      assert.notEqual(
        primaryAction.unitId,
        samplePack.units[0].id,
        `daysUntil=${daysUntil} must not fall back to unit 1 (${samplePack.units[0].id})`
      );
    }

    // Every unit-like step in the card must have a non-empty unitId
    for (const step of oneMove.steps) {
      if (['mock_review', 'review_wrong', 'final_review_only', 'visual', 'guide', 'quiz', 'subject_b'].includes(step.kind)) {
        assert.ok(step.unitId, `daysUntil=${daysUntil} step ${step.kind} must have unitId`);
        assert.notEqual(step.unitId, samplePack.units[0].id);
      }
      if (step.kind === 'mock') {
        const act = resolveStepAction(step);
        assert.equal(act.type, 'open_mock_sheet');
        assert.equal(act.ctaLabel, '▶ 公開問題を解く');
      }
    }
  }

  // Missing unitId on a unit step returns disabled error action (never falls back to unit 1)
  const broken = resolveStepAction({ kind: 'mock_review', label: '見直し' });
  assert.equal(broken.type, 'error');
  assert.equal(broken.disabled, true);
});

test('TD-02: eve phase (<=1 day before exam) produces keypoints step navigating to /keypoints', () => {
  const todayKey = '2026-12-28';
  const oneMove = computeTodayOneMove({
    pack: samplePack,
    unitProgress: [],
    settings: { examDate: '2026-12-29' },
    todayKey,
  });

  assert.equal(oneMove.phase.phase, 'eve');
  assert.equal(oneMove.primaryStep.kind, 'keypoints');

  const action = resolveStepAction(oneMove.primaryStep);
  assert.equal(action.type, 'navigate');
  assert.equal(action.path, '/keypoints');
  assert.equal(action.ctaLabel, '▶ 要点を見る');
  assert.equal(action.disabled, false);

  assert.equal(parseRoute('#/keypoints'), '/keypoints');
});

test('TD-03: recording each mock part advances to next unrecorded part; completing all parts switches to review day', () => {
  const todayKey = '2026-12-28';
  const mocks = [];

  // Initially day 21 (Subject A slot) -> round 1 part 1
  let sched = computeFinalMockSchedule({ daysUntilExam: 21, todayKey, mockResults: mocks });
  assert.equal(sched.kind, 'mock');
  assert.equal(sched.subject, 'A');
  assert.equal(sched.round, 1);
  assert.equal(sched.part, 1);
  assert.equal(sched.questions, 20);

  // Record A round 1 part 1 -> advances to part 2
  mocks.push({ id: 'a1_1', subject: 'A', round: 1, part: 1, correct: 15, total: 20, takenOn: todayKey });
  sched = computeFinalMockSchedule({ daysUntilExam: 21, todayKey, mockResults: mocks });
  assert.equal(sched.round, 1);
  assert.equal(sched.part, 2);

  // Record A round 1 parts 2 & 3 -> advances to round 2 part 1
  mocks.push({ id: 'a1_2', subject: 'A', round: 1, part: 2, correct: 14, total: 20, takenOn: todayKey });
  mocks.push({ id: 'a1_3', subject: 'A', round: 1, part: 3, correct: 16, total: 20, takenOn: todayKey });
  sched = computeFinalMockSchedule({ daysUntilExam: 21, todayKey, mockResults: mocks });
  assert.equal(sched.round, 2);
  assert.equal(sched.part, 1);

  // Record A round 2 via bulk 'all' -> all A parts recorded -> switches to mock_review!
  mocks.push({ id: 'a2_all', subject: 'A', round: 2, part: 'all', correct: 45, total: 60, takenOn: todayKey });
  sched = computeFinalMockSchedule({ daysUntilExam: 21, todayKey, mockResults: mocks });
  assert.equal(sched.mode, 'mock_review');
  assert.equal(sched.allPartsRecorded, true);

  // Subject B slot (day 17, dayIndex=4): progresses 1..4 then switches to review when all recorded
  const bMocks = [];
  for (let r = 1; r <= 2; r += 1) {
    for (let p = 1; p <= 4; p += 1) {
      const s = computeFinalMockSchedule({ daysUntilExam: 17, todayKey, mockResults: bMocks });
      assert.equal(s.kind, 'mock');
      assert.equal(s.subject, 'B');
      assert.equal(s.round, r);
      assert.equal(s.part, p);
      assert.equal(s.questions, 5);
      bMocks.push({ id: `b_${r}_${p}`, subject: 'B', round: r, part: p, correct: 4, total: 5, takenOn: todayKey });
    }
  }
  const bDone = computeFinalMockSchedule({ daysUntilExam: 17, todayKey, mockResults: bMocks });
  assert.equal(bDone.mode, 'mock_review');
});

test('TD-04: chunked Subject A (3x20q) + bulk Subject A (60q) + chunked Subject B (4x5q) satisfy all 4 pass-readiness criteria and emit ALL_READY_COPY', () => {
  const allPassed = samplePack.units.map((u) => ({
    id: `fe-sample:${u.id}`,
    packId: 'fe-sample',
    unitId: u.id,
    status: 'reviewing',
    passed: true,
  }));

  const middayIso = formatLocalISO(new Date(2026, 11, 28, 12, 0, 0));
  const strongAttempts = [];
  samplePack.units
    .filter((u) => u.subject === 'A')
    .forEach((u, ui) => {
      for (let i = 0; i < 8; i += 1) {
        strongAttempts.push({
          id: `td04_${ui}_${i}`,
          q: `space:q_${ui}_${i}`,
          u: u.id,
          ok: true,
          at: middayIso,
        });
      }
    });

  const mockResults = [
    // Subject A round 1: 3 parts (14+14+14 = 42/60 = 70%)
    { id: 'm_a1_1', packId: 'fe-sample', subject: 'A', round: 1, part: 1, correct: 14, total: 20, takenOn: '2026-12-20' },
    { id: 'm_a1_2', packId: 'fe-sample', subject: 'A', round: 1, part: 2, correct: 14, total: 20, takenOn: '2026-12-21' },
    { id: 'm_a1_3', packId: 'fe-sample', subject: 'A', round: 1, part: 3, correct: 14, total: 20, takenOn: '2026-12-22' },
    // Subject A round 2: bulk 60q (45/60 = 75%)
    { id: 'm_a2_all', packId: 'fe-sample', subject: 'A', round: 2, part: 'all', correct: 45, total: 60, takenOn: '2026-12-25' },
    // Subject B round 1: 4 parts (4+3+4+3 = 14/20 = 70%)
    { id: 'm_b1_1', packId: 'fe-sample', subject: 'B', round: 1, part: 1, correct: 4, total: 5, takenOn: '2026-12-23' },
    { id: 'm_b1_2', packId: 'fe-sample', subject: 'B', round: 1, part: 2, correct: 3, total: 5, takenOn: '2026-12-24' },
    { id: 'm_b1_3', packId: 'fe-sample', subject: 'B', round: 1, part: 3, correct: 4, total: 5, takenOn: '2026-12-26' },
    { id: 'm_b1_4', packId: 'fe-sample', subject: 'B', round: 1, part: 4, correct: 3, total: 5, takenOn: '2026-12-27' },
  ];

  const aggregated = aggregateOfficialMocks(mockResults, { packId: 'fe-sample' });
  assert.equal(aggregated.length, 3);
  assert.deepEqual(
    aggregated.map((m) => [m.subject, m.round, m.scoreRate]),
    [
      ['A', 1, 70],
      ['A', 2, 75],
      ['B', 1, 70],
    ]
  );

  const readiness = computePassReadiness({
    pack: samplePack,
    unitProgress: allPassed,
    quizAttempts: strongAttempts,
    officialMocks: aggregated,
  });
  assert.equal(readiness.metCount, 4);
  assert.equal(readiness.allReady, true);
  assert.equal(readiness.message, ALL_READY_COPY);
});

test('P0-3: officialResources URL is confirmed IPA https URL (with secondary excerpt), settings overrides pack, and validateMockResult enforces bounds', () => {
  const res = resolveOfficialExamResource({ settings: {}, pack: samplePack });
  assert.equal(res.url, 'https://www.ipa.go.jp/shiken/syllabus/henkou/2022/20221226.html');
  assert.equal(res.label, 'IPA公開問題（サンプル問題セット）');
  assert.deepEqual(res.secondary, {
    url: 'https://www.ipa.go.jp/shiken/mondai-kaiotu/sg_fe/koukai/2025r07.html',
    label: 'IPA公開問題（令和7年度・抜粋）',
  });
  assert.equal(
    t('mock.secondaryHint'),
    '2回目は公開問題の抜粋（科目A20問・科目B6問）でも記録できます'
  );

  // settings.links.officialExamUrl takes priority (https only)
  const overridden = resolveOfficialExamResource({
    settings: { links: { officialExamUrl: 'https://example.com/custom-mock' } },
    pack: samplePack,
  });
  assert.equal(overridden.url, 'https://example.com/custom-mock');

  // Non-https URLs rejected in settings fallback, secondary runtime resolution, and validatePack
  const insecureFallback = resolveOfficialExamResource({
    settings: { links: { officialExamUrl: 'http://insecure.example/mock' } },
    pack: samplePack,
  });
  assert.equal(insecureFallback.url, 'https://www.ipa.go.jp/shiken/syllabus/henkou/2022/20221226.html');

  const insecureSecondary = resolveOfficialExamResource({
    settings: {},
    pack: {
      ...samplePack,
      officialResources: {
        ...samplePack.officialResources,
        secondary: { label: '不正', url: 'http://insecure.example/r07.html' },
      },
    },
  });
  assert.equal(insecureSecondary.secondary, null);

  assert.throws(
    () =>
      validatePack({
        ...samplePack,
        officialResources: { publicExamUrl: 'javascript:alert(1)' },
      }),
    /officialResources\.publicExamUrl/
  );
  assert.throws(
    () =>
      validatePack({
        ...samplePack,
        officialResources: {
          publicExamUrl: 'https://www.ipa.go.jp/shiken/syllabus/henkou/2022/20221226.html',
          secondary: { label: '不正', url: 'http://www.ipa.go.jp/insecure.html' },
        },
      }),
    /officialResources\.secondary\.url/
  );
  assert.throws(
    () =>
      validatePack({
        ...samplePack,
        officialResources: {
          publicExamUrl: 'https://www.ipa.go.jp/shiken/syllabus/henkou/2022/20221226.html',
          secondary: { label: '不正', url: 'javascript:alert(1)' },
        },
      }),
    /officialResources\.secondary\.url/
  );

  // validateMockResult constraints: 0 <= correct <= total <= 100, total > 0
  assert.equal(validateMockResult({ subject: 'A', round: 1, part: 1, correct: 14, total: 20, takenOn: '2026-12-28' }).correct, 14);
  assert.throws(() => validateMockResult({ subject: 'A', round: 1, part: 1, correct: 21, total: 20 }));
  assert.throws(() => validateMockResult({ subject: 'A', round: 1, part: 1, correct: -1, total: 20 }));
  assert.throws(() => validateMockResult({ subject: 'A', round: 1, part: 1, correct: 0, total: 0 }));
  assert.throws(() => validateMockResult({ subject: 'A', round: 1, part: 'all', correct: 50, total: 101 }));
});

// ---------------------------------------------------------------------------
// TD-05: Consolidate weak-unit target picks detectWeakUnits()[0] (never hardcoded unit 1)
// ---------------------------------------------------------------------------
test('TD-05: consolidate phase weak-unit target picks detectWeakUnits()[0], falls back properly, and has no circular import', () => {
  const todayKey = '2026-12-28';
  const examDate = '2027-03-01'; // > 21 days -> consolidate when all units passed
  const allPassed = samplePack.units.map((u) => ({
    id: `fe-sample:${u.id}`,
    packId: 'fe-sample',
    unitId: u.id,
    status: 'reviewing',
    passed: true,
    passedAt: '2026-12-20',
    lastStudiedAt: '2026-12-25T10:00:00+09:00',
    review: { stage: 2, dueOn: '2027-01-05', source: 'quiz' },
  }));

  // Make fe-a-0501 the #1 weak unit (3 attempts < 60% + repeat wrong)
  const weakAttempts = [
    { id: 'td05_1', q: 'fe-site:48', u: 'fe-a-0501', ok: false, at: '2026-12-26T10:00:00+09:00' },
    { id: 'td05_2', q: 'fe-site:48', u: 'fe-a-0501', ok: false, at: '2026-12-26T10:01:00+09:00' },
    { id: 'td05_3', q: 'fe-site:49', u: 'fe-a-0501', ok: false, at: '2026-12-26T10:02:00+09:00' },
  ];

  const weakDetected = detectWeakUnits({
    pack: samplePack,
    unitProgress: allPassed,
    quizAttempts: weakAttempts,
  });
  assert.ok(weakDetected.length >= 1);
  assert.equal(weakDetected[0].unitId, 'fe-a-0501');

  const oneMove = computeTodayOneMove({
    pack: samplePack,
    unitProgress: allPassed,
    quizAttempts: weakAttempts,
    settings: { examDate },
    todayKey,
  });
  assert.equal(oneMove.phase.phase, 'consolidate');
  const weakStep = oneMove.steps.find((s) => s.id.startsWith('weak-'));
  assert.ok(weakStep, 'consolidate phase must emit a weak-unit retry step');
  assert.equal(weakStep.unitId, weakDetected[0].unitId);
  assert.notEqual(weakStep.unitId, samplePack.units[0].id);

  // Fallback tier 3: no detectWeakUnits and no revisit -> lowest accuracy among passed units
  const passedWithLowAcc = [
    { id: 'td05_acc1', q: 'fe-site:1', u: 'fe-a-0101', ok: true, at: '2026-12-25T10:00:00+09:00' },
    { id: 'td05_acc2', q: 'fe-site:2', u: 'fe-a-0101', ok: true, at: '2026-12-25T10:01:00+09:00' },
    // fe-a-0302: 2/3 = 67% (>= 60% so not in detectWeakUnits, but lowest accuracy)
    { id: 'td05_acc3', q: 'fe-site:21', u: 'fe-a-0302', ok: true, at: '2026-12-25T10:02:00+09:00' },
    { id: 'td05_acc4', q: 'fe-site:22', u: 'fe-a-0302', ok: false, at: '2026-12-25T10:03:00+09:00' },
    { id: 'td05_acc5', q: 'fe-site:23', u: 'fe-a-0302', ok: true, at: '2026-12-25T10:04:00+09:00' },
  ];
  const progByUnit = new Map(allPassed.map((u) => [u.unitId, u]));
  const tier3 = selectConsolidateWeakUnit({
    pack: samplePack,
    orderedUnits: samplePack.units,
    progByUnit,
    quizAttempts: passedWithLowAcc,
  });
  assert.equal(tier3.id, 'fe-a-0302');

  // Fallback tier 4: no quizAttempts at all -> highest examWeight + oldest lastStudiedAt (never unit 1)
  const tier4 = selectConsolidateWeakUnit({
    pack: samplePack,
    orderedUnits: samplePack.units,
    progByUnit,
    quizAttempts: [],
  });
  assert.ok(tier4);
  assert.notEqual(tier4.id, samplePack.units[0].id);

  // Verify estimate.js does NOT import phase.js (no circular import)
  const estimateSrc = fs.readFileSync(path.join(rootDir, 'src/domain/estimate.js'), 'utf8');
  assert.equal(/phase\.js/.test(estimateSrc), false, 'estimate.js must not import phase.js');
});

// ---------------------------------------------------------------------------
// TD-06: Review step questionIds count matches label, wrong answers prioritized, max 3 cap,
//        and review session does not mutate unitProgress
// ---------------------------------------------------------------------------
test('TD-06: review step count matches questionIds, prioritizes unresolved wrongs, caps at 3, and review session leaves unitProgress untouched', async () => {
  const todayKey = '2026-12-28';

  // 10 overdue units (tests Swarm #1 avalanche cap: max 3 questions, no backlog count in label)
  const dueProgress = samplePack.units.slice(0, 10).map((u, i) => ({
    id: `fe-sample:${u.id}`,
    packId: 'fe-sample',
    unitId: u.id,
    status: 'reviewing',
    passed: true,
    passedAt: '2026-12-10',
    review: { stage: 0, dueOn: addDays(todayKey, -(i + 1)), source: 'quiz' },
  }));

  // In fe-a-0101 (q 1..5 in fixture): q4 is unresolved wrong; q1..q3,q5 are correct on newer dates
  // In fe-a-0102 (q 6..8 in fixture): all correct, q7 is oldest attempted -> q7 should be picked
  const reviewMap = {
    1: 'fe-a-0101', 2: 'fe-a-0101', 3: 'fe-a-0101', 4: 'fe-a-0101', 5: 'fe-a-0101',
    6: 'fe-a-0102', 7: 'fe-a-0102', 8: 'fe-a-0102',
  };
  const attempts = [
    { id: 'r1', q: 'fe-site:1', u: 'fe-a-0101', ok: true, at: '2026-12-20T10:00:00+09:00' },
    { id: 'r2', q: 'fe-site:2', u: 'fe-a-0101', ok: true, at: '2026-12-21T10:00:00+09:00' },
    { id: 'r3', q: 'fe-site:3', u: 'fe-a-0101', ok: true, at: '2026-12-22T10:00:00+09:00' },
    { id: 'r4', q: 'fe-site:4', u: 'fe-a-0101', ok: false, at: '2026-12-25T10:00:00+09:00' },
    { id: 'r5', q: 'fe-site:5', u: 'fe-a-0101', ok: true, at: '2026-12-24T10:00:00+09:00' },

    { id: 'r6', q: 'fe-site:6', u: 'fe-a-0102', ok: true, at: '2026-12-24T10:00:00+09:00' },
    { id: 'r7', q: 'fe-site:7', u: 'fe-a-0102', ok: true, at: '2026-12-18T10:00:00+09:00' },
    { id: 'r8', q: 'fe-site:8', u: 'fe-a-0102', ok: true, at: '2026-12-22T10:00:00+09:00' },
  ];

  const directReview = buildReviewStep(
    [{ unitId: 'fe-a-0101' }, { unitId: 'fe-a-0102' }],
    attempts,
    { pack: samplePack, qUnitMap: reviewMap }
  );
  assert.ok(directReview);
  assert.equal(directReview.kind, 'review');
  assert.deepEqual(directReview.unitIds, ['fe-a-0101', 'fe-a-0102']);
  assert.deepEqual(directReview.questionIds, ['fe-site:4', 'fe-site:7']);
  assert.equal(directReview.label, '復習 2問（2単元）');

  // Avalanche cap in computeTodayOneMove with 10 due units -> max 3 questions, label matches exact count
  const oneMove = computeTodayOneMove({
    pack: samplePack,
    unitProgress: dueProgress,
    quizAttempts: attempts,
    settings: { examDate: '2027-03-01' },
    todayKey,
  });
  const revStep = oneMove.steps.find((s) => s.kind === 'review');
  assert.ok(revStep);
  assert.equal(revStep.questionIds.length, 3);
  assert.equal(revStep.unitIds.length, 3);
  assert.equal(revStep.label, `復習 ${revStep.questionIds.length}問（${revStep.unitIds.length}単元）`);
  assert.equal(revStep.label.includes('10'), false, 'must not show intimidating total overdue count');

  // resolveStepAction carries unitIds & questionIds
  const action = resolveStepAction(revStep);
  assert.equal(action.type, 'start_review');
  assert.deepEqual(action.unitIds, revStep.unitIds);
  assert.deepEqual(action.questionIds, revStep.questionIds);

  // saveSessionReflection with ref.type === 'review' saves ref.unitIds & never mutates unitProgress
  const { store } = createMemoryStore();
  await store.init();
  const originalUp = {
    id: 'fe-sample:fe-a-0101',
    packId: 'fe-sample',
    unitId: 'fe-a-0101',
    status: 'reviewing',
    passed: true,
    passedAt: '2026-12-10',
    totalMin: 25,
    review: { stage: 1, dueOn: '2026-12-27', source: 'quiz' },
  };
  await store.put('unitProgress', originalUp);

  const startedAtMs = Date.parse('2026-12-28T10:00:00+09:00');
  const endedAtMs = Date.parse('2026-12-28T10:05:00+09:00');
  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_rev_1',
      trackId: 'exam',
      ref: {
        type: 'review',
        id: 'review',
        packId: 'fe-sample',
        title: directReview.label,
        unitIds: directReview.unitIds,
        questionIds: directReview.questionIds,
      },
      startedAt: '2026-12-28T10:00:00+09:00',
      startedAtMs,
      pausedMs: 0,
      pauses: [],
      pausedAtMs: null,
    },
    endedAtMs,
    rating: 2,
    title: directReview.label,
  });

  const savedSession = await store.get('sessions', 's_rev_1');
  assert.equal(savedSession.ref.type, 'review');
  assert.deepEqual(savedSession.ref.unitIds, ['fe-a-0101', 'fe-a-0102']);
  assert.deepEqual(savedSession.ref.questionIds, ['fe-site:4', 'fe-site:7']);

  const afterUp = await store.get('unitProgress', 'fe-sample:fe-a-0101');
  assert.equal(afterUp.totalMin, 25, 'review session must not mutate unitProgress');
  assert.equal(afterUp.review.dueOn, '2026-12-27');
});

// ---------------------------------------------------------------------------
// TD-07: Plan locking per day, finished state "今日はここまで", and Swarm #2
//        (failed quiz still completes daily step without incrementing passedCount)
// ---------------------------------------------------------------------------
test('TD-07: locked daily plan stays stable after completing unit, transitions to dailyDone, and failed quiz still finishes today without passing unit', async () => {
  const { store } = createMemoryStore();
  await store.init();
  const todayKey = '2026-12-28';
  const examDate = '2027-03-01';

  // Step 1: Initial computation produces 2 steps for fe-a-0101 (visual + quiz 5q)
  const firstMove = computeTodayOneMove({
    pack: samplePack,
    unitProgress: [],
    quizAttempts: [],
    sessions: [],
    dayLogs: [],
    settings: { examDate },
    todayKey,
  });
  assert.equal(firstMove.planLocked, false);
  assert.ok(firstMove.planToPersist);
  assert.equal(firstMove.steps.length, 2);
  assert.equal(firstMove.steps[0].unitId, 'fe-a-0101');
  assert.equal(firstMove.steps[1].kind, 'quiz');
  assert.equal(firstMove.steps[1].unitId, 'fe-a-0101');
  assert.equal(firstMove.dailyDone, false);

  await persistTodayOneMovePlan(store, todayKey, firstMove.planToPersist);

  // Step 2: User finishes visual session AND FAILS the quiz (1/5 correct = 20% -> not passed!)
  const middayIso = formatLocalISO(new Date(2026, 11, 28, 12, 0, 0));
  const unitSession = {
    id: 's_td07_1',
    trackId: 'exam',
    ref: { type: 'unit', id: 'fe-a-0101', packId: 'fe-sample' },
    dayKey: todayKey,
    startedAt: formatLocalISO(new Date(2026, 11, 28, 11, 55, 0)),
    endedAt: middayIso,
    pausedMs: 0,
    deletedAt: null,
  };
  await store.put('sessions', unitSession);

  const failedAttempts = firstMove.steps[1].questionIds.map((qId, idx) => ({
    id: `td07_fail_${idx}`,
    q: qId,
    u: 'fe-a-0101',
    ok: idx === 0, // 1/5 = 20% -> fails pass threshold (4/5)
    at: middayIso,
  }));
  for (const att of failedAttempts) {
    await store.put('quizAttempts', att);
  }
  await applyQuizResultsToUnitProgress(store, samplePack, failedAttempts, { todayKey });

  // Verify unit did NOT pass (unitPassed === false, passedCount === 0)
  const upAfterFail = await store.get('unitProgress', 'fe-sample:fe-a-0101');
  assert.equal(isUnitPassed(upAfterFail), false);

  // Recompute with locked dayLog: steps MUST NOT swap to unit 2, and dailyDone MUST be true!
  const snapAfterFail = store.snapshot();
  const afterFailMove = computeTodayOneMove({
    pack: samplePack,
    unitProgress: snapAfterFail.unitProgress,
    quizAttempts: snapAfterFail.quizAttempts,
    sessions: snapAfterFail.sessions,
    dayLogs: snapAfterFail.dayLogs,
    settings: { examDate },
    todayKey,
  });
  assert.equal(afterFailMove.planLocked, true);
  assert.equal(afterFailMove.steps[0].unitId, 'fe-a-0101', 'locked plan must not swap to next unit');
  assert.equal(afterFailMove.steps[1].unitId, 'fe-a-0101');
  assert.equal(afterFailMove.steps[0].done, true);
  assert.equal(afterFailMove.steps[1].done, true, 'failed quiz still completes daily step (Swarm #2)');
  assert.equal(afterFailMove.dailyDone, true, 'all steps done -> finished state');
  assert.equal(afterFailMove.primaryStep, null);
  assert.equal(afterFailMove.phase.passedCount, 0, 'passedCount must NOT increase on failed quiz');

  // Step 3: Changing examDate to final phase regenerates the plan
  const replannedMove = computeTodayOneMove({
    pack: samplePack,
    unitProgress: snapAfterFail.unitProgress,
    quizAttempts: snapAfterFail.quizAttempts,
    sessions: snapAfterFail.sessions,
    dayLogs: snapAfterFail.dayLogs,
    settings: { examDate: addDays(todayKey, 14) },
    todayKey,
  });
  assert.equal(replannedMove.planLocked, false, 'examDate/phase change must unlock & regenerate plan');
  assert.equal(replannedMove.phase.phase, 'final');
  assert.ok(replannedMove.finalUnpassedNotice, 'Swarm #3: final phase with many unpassed units emits normal-learning notice');
  assert.equal(replannedMove.finalUnpassedNotice.nextUnitId, 'fe-a-0101');
});

// ---------------------------------------------------------------------------
// TD-08: Single minimal line — hidden when "今日の1手" is shown, step 1 auto-sets minLineDone idempotently
// ---------------------------------------------------------------------------
test('TD-08: standalone min-line row hidden when one-move card is active; step 1 completion auto-records minLineDone idempotently', async () => {
  const { store } = createMemoryStore();
  await store.init();
  const todayKey = '2026-12-28';
  const examDate = '2027-03-01';

  const beforeMove = computeTodayOneMove({
    pack: samplePack,
    unitProgress: [],
    quizAttempts: [],
    sessions: [],
    dayLogs: [],
    settings: { examDate },
    todayKey,
  });

  // Standalone min-line row rules (P1-4)
  assert.equal(shouldShowStandaloneMinLineRow({ lightMode: false, oneMove: beforeMove }), false);
  assert.equal(shouldShowStandaloneMinLineRow({ lightMode: true, oneMove: beforeMove }), true);
  assert.equal(shouldShowStandaloneMinLineRow({ lightMode: false, oneMove: null }), true);
  assert.equal(beforeMove.minLineHint, 'ここまでやれば今日はつづいた');

  // Before step 1 is done -> syncMinLineFromPlan does not set minLineDone
  const syncBefore = await syncMinLineFromPlan(store, { todayKey, oneMove: beforeMove });
  assert.equal(syncBefore.updated, false);
  assert.equal(syncBefore.minLineDone, false);
  assert.equal(Boolean((await store.get('dayLogs', todayKey))?.minLineDone), false);

  // Complete step 1 (unit session recorded today)
  const middayIso = formatLocalISO(new Date(2026, 11, 28, 12, 0, 0));
  await store.put('sessions', {
    id: 's_td08_1',
    trackId: 'exam',
    ref: { type: 'unit', id: beforeMove.steps[0].unitId, packId: 'fe-sample' },
    dayKey: todayKey,
    startedAt: formatLocalISO(new Date(2026, 11, 28, 11, 56, 0)),
    endedAt: middayIso,
    pausedMs: 0,
    deletedAt: null,
  });

  const afterStep1Move = computeTodayOneMove({
    pack: samplePack,
    unitProgress: [],
    quizAttempts: [],
    sessions: store.snapshot().sessions,
    dayLogs: store.snapshot().dayLogs,
    settings: { examDate },
    todayKey,
  });
  assert.equal(afterStep1Move.firstStepDone, true);

  // 1st call records minLineDone = true
  const sync1 = await syncMinLineFromPlan(store, { todayKey, oneMove: afterStep1Move });
  assert.equal(sync1.updated, true);
  assert.equal(sync1.minLineDone, true);
  assert.equal((await store.get('dayLogs', todayKey)).minLineDone, true);

  // 2nd call is strictly idempotent (updated: false, remains true)
  const sync2 = await syncMinLineFromPlan(store, { todayKey, oneMove: afterStep1Move });
  assert.equal(sync2.updated, false);
  assert.equal(sync2.minLineDone, true);
});

// ---------------------------------------------------------------------------
// QS-01: fe-exam-site/sync-env.js + manifest.webmanifest scope "/"
// ---------------------------------------------------------------------------
test('QS-01: sync-env.js returns auto for standalone same-origin and manual for cross-origin; manifest scope is "/"', (ctx) => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'manifest.webmanifest'), 'utf8')
  );
  assert.equal(manifest.scope, '/');

  const syncEnvPath = path.resolve(rootDir, '../fe-exam-site/sync-env.js');
  if (!fs.existsSync(syncEnvPath)) {
    ctx.skip('fe-exam-site/sync-env.js not present in this checkout');
    return;
  }
  const { detectSyncEnvironment } = require(syncEnvPath);

  // Standalone Home Screen + same-origin backUrl -> auto (NOT manual)
  assert.equal(
    detectSyncEnvironment({
      isStandalone: true,
      isIOS: true,
      locationOrigin: 'https://hann451.github.io',
      backUrl: 'https://hann451.github.io/tsuzuku-note/#/session',
    }),
    'auto'
  );

  // Standalone Home Screen + cross-origin backUrl -> manual
  assert.equal(
    detectSyncEnvironment({
      isStandalone: true,
      isIOS: true,
      locationOrigin: 'https://hann451.github.io',
      backUrl: 'https://other.example.com/tsuzuku-note/#/session',
    }),
    'manual'
  );

  // Non-standalone + cross-origin backUrl -> manual
  assert.equal(
    detectSyncEnvironment({
      isStandalone: false,
      isIOS: false,
      locationOrigin: 'https://hann451.github.io',
      backUrl: 'https://other.example.com/#/today',
    }),
    'manual'
  );

  // No backUrl -> auto
  assert.equal(
    detectSyncEnvironment({
      isStandalone: true,
      isIOS: true,
      locationOrigin: 'https://hann451.github.io',
      backUrl: '',
    }),
    'auto'
  );
});

// ---------------------------------------------------------------------------
// QS-02: Returning within 2h after opening quiz with 0 synced items shows import banner
//        + clipboard TQR1 auto-import / manual sheet fallback
// ---------------------------------------------------------------------------
test('QS-02: quiz import banner shows within 2h on 0-sync return and imports TQR1 from clipboard or falls back to sheet', async () => {
  const openedMs = Date.parse('2026-12-28T10:00:00+09:00');
  const openedIso = '2026-12-28T10:00:00+09:00';

  // Returned 30 minutes later with 0 synced -> banner MUST show
  assert.equal(
    shouldShowQuizImportBanner({
      meta: { lastQuizOpenedAt: openedIso },
      quizAttempts: [],
      syncAdded: 0,
      nowMs: openedMs + 30 * 60 * 1000,
    }),
    true
  );

  // Returned > 2 hours later -> banner does NOT show
  assert.equal(
    shouldShowQuizImportBanner({
      meta: { lastQuizOpenedAt: openedIso },
      quizAttempts: [],
      syncAdded: 0,
      nowMs: openedMs + QUIZ_IMPORT_BANNER_WINDOW_MS + 1000,
    }),
    false
  );

  // Synced > 0 items -> banner does NOT show
  assert.equal(
    shouldShowQuizImportBanner({
      meta: { lastQuizOpenedAt: openedIso },
      quizAttempts: [],
      syncAdded: 3,
      nowMs: openedMs + 10 * 60 * 1000,
    }),
    false
  );

  // Clipboard contains valid TQR1 code -> auto-imports, bridges unitProgress, clears lastQuizOpenedAt
  const { store } = createMemoryStore();
  await store.init();
  await store.putMeta({ lastQuizOpenedAt: openedIso });

  const qIds0102 = getUnitQuestionIds('fe-a-0102', { pack: samplePack });
  const tqrAttempts = qIds0102.map((qId, idx) => ({
    id: `qs02_${idx + 1}`,
    q: qId,
    u: 'fe-a-0102',
    ok: true,
    at: `2026-12-28T10:${String(5 + idx).padStart(2, '0')}:00+09:00`,
  }));
  const tqrCode = encodeQuizTransferCode(tqrAttempts);

  let fallbackCalled = false;
  const clipRes = await tryImportQuizFromClipboardOrFallback({
    store,
    pack: samplePack,
    todayKey: '2026-12-28',
    clipboard: { readText: async () => tqrCode },
    onFallbackSheet: () => {
      fallbackCalled = true;
    },
  });
  assert.equal(clipRes.imported, true);
  assert.equal(clipRes.method, 'clipboard');
  assert.equal(clipRes.added, qIds0102.length);
  assert.equal(fallbackCalled, false);
  assert.equal((await store.getMeta()).lastQuizOpenedAt, null);
  const up = await store.get('unitProgress', 'fe-sample:fe-a-0102');
  assert.equal(isUnitPassed(up), true);

  // Clipboard denied/non-TQR1 -> falls back to paste sheet
  let sheetOpened = false;
  const fallbackRes = await tryImportQuizFromClipboardOrFallback({
    store,
    pack: samplePack,
    clipboard: {
      readText: async () => {
        throw new Error('NotAllowedError');
      },
    },
    onFallbackSheet: () => {
      sheetOpened = true;
    },
  });
  assert.equal(fallbackRes.imported, false);
  assert.equal(fallbackRes.method, 'sheet');
  assert.equal(sheetOpened, true);
});

// ---------------------------------------------------------------------------
// Swarm #5: Honest pass criteria wording ("全N問中K問正解で通過")
// ---------------------------------------------------------------------------
test('Swarm #5: pass condition wording explicitly states required correct count (全N問中K問正解で通過)', () => {
  for (const [n, expectedK] of [
    [2, 2],
    [3, 3],
    [4, 4],
    [5, 4],
    [6, 5],
    [7, 6],
    [8, 7],
  ]) {
    const req = getRequiredPassCorrect(n);
    assert.equal(req, expectedK);
    const copy = t('session.passConditionUnpassed', {
      n,
      required: req,
      answered: 0,
      correct: 0,
    });
    assert.ok(copy.includes(`全${n}問中${expectedK}問正解で通過`), `unexpected copy: ${copy}`);
  }

  // Concrete check on real 10-question unit fe-a-0102 and synthetic 3-question unit
  const covReal = computeUnitCoverage('fe-a-0102', [], { pack: samplePack });
  assert.equal(covReal.total, 10);
  assert.equal(covReal.requiredCorrect, 8);
  const cov3 = computeUnitCoverage('fe-a-0102', [], {
    pack: samplePack,
    qUnitMap: { 6: 'fe-a-0102', 7: 'fe-a-0102', 8: 'fe-a-0102' },
  });
  assert.equal(cov3.total, 3);
  assert.equal(cov3.requiredCorrect, 3);
});

// ---------------------------------------------------------------------------
// Re-audit P2: Consolidate weak-unit retry IDs match session quiz link on 8-question unit,
//              and Subject B day label ("1問解く") matches actual 1-question quiz link
// ---------------------------------------------------------------------------
test('Re-audit P2: consolidate weak-unit retry passes wrong-first questionIds into session quiz URL so 8-question unit step completes', () => {
  const todayKey = '2026-12-28';
  const examDate = '2027-03-01';
  const allPassed = samplePack.units.map((u) => ({
    id: `fe-sample:${u.id}`,
    packId: 'fe-sample',
    unitId: u.id,
    status: 'reviewing',
    passed: true,
    passedAt: '2026-12-20',
    lastStudiedAt: '2026-12-25T10:00:00+09:00',
    review: { stage: 2, dueOn: '2027-01-10', source: 'quiz' },
  }));

  // fe-a-0602 has 8 questions: 33,34,35,36,37,39,40,41.
  // Make the high-numbered questions #40 and #41 unresolved wrong (and #39 wrong once earlier) so weak retry picks #40,#41 first.
  const priorAttempts = [
    { id: 'w8_1', q: 'fe-site:40', u: 'fe-a-0602', ok: false, at: '2026-12-26T10:00:00+09:00' },
    { id: 'w8_2', q: 'fe-site:40', u: 'fe-a-0602', ok: false, at: '2026-12-26T10:01:00+09:00' },
    { id: 'w8_3', q: 'fe-site:41', u: 'fe-a-0602', ok: false, at: '2026-12-26T10:02:00+09:00' },
  ];

  const move = computeTodayOneMove({
    pack: samplePack,
    unitProgress: allPassed,
    quizAttempts: priorAttempts,
    settings: { examDate },
    todayKey,
  });
  assert.equal(move.phase.phase, 'consolidate');
  const weakStep = move.steps.find((s) => s.id === 'weak-fe-a-0602');
  assert.ok(weakStep, 'must emit weak-fe-a-0602 step');
  assert.deepEqual(weakStep.questionIds, [
    'fe-site:40',
    'fe-site:41',
    'fe-site:33',
    'fe-site:34',
    'fe-site:35',
  ]);

  const action = resolveStepAction(weakStep);
  assert.equal(action.type, 'start_unit');
  assert.deepEqual(action.questionIds, weakStep.questionIds);

  const built = buildSessionUnitQuizHref({
    quizBase: samplePack.defaultLinks.quizBase,
    unitId: action.unitId,
    activeQuestionIds: action.questionIds,
    unitProgress: allPassed.find((u) => u.unitId === 'fe-a-0602'),
    quizAttempts: priorAttempts,
    pack: samplePack,
  });
  assert.deepEqual(built.questionIds, weakStep.questionIds);
  assert.deepEqual(built.questionNumbers, [40, 41, 33, 34, 35]);
  const parsedUrl = new URL(built.href);
  assert.equal(parsedUrl.searchParams.get('unit'), 'fe-a-0602');
  assert.equal(parsedUrl.searchParams.get('ids'), '40,41,33,34,35');

  // Answering the exact 5 launched questions today marks the weak retry step done
  const middayIso = formatLocalISO(new Date(2026, 11, 28, 12, 0, 0));
  const todaySolved = built.questionIds.map((qId, i) => ({
    id: `w8_done_${i}`,
    q: qId,
    u: 'fe-a-0602',
    ok: true,
    at: middayIso,
  }));
  const afterMove = computeTodayOneMove({
    pack: samplePack,
    unitProgress: allPassed,
    quizAttempts: [...priorAttempts, ...todaySolved],
    dayLog: { id: todayKey, oneMovePlan: move.planToPersist },
    settings: { examDate },
    todayKey,
  });
  const afterWeak = afterMove.steps.find((s) => s.id === 'weak-fe-a-0602');
  assert.equal(afterWeak.done, true);
});

test('Re-audit P2: Subject B day label ("1問解く") matches actual 1-question quiz link in both initial and consolidate phases', () => {
  const todayKey = '2026-12-28';
  const examDate = '2027-03-01';

  // 3 passed Subject B units (SUBJECT_B_CADENCE_THRESHOLD=3) + 3 study days -> triggers Subject B day in initial phase
  const orderedBUnits = samplePack.units
    .filter((u) => u.subject === 'B')
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const progressWithThreeB = orderedBUnits.slice(0, 3).map((u) => ({
    id: `fe-sample:${u.id}`,
    packId: 'fe-sample',
    unitId: u.id,
    status: 'reviewing',
    passed: true,
    passedAt: '2026-12-25',
    review: { stage: 2, dueOn: '2027-01-10', source: 'quiz' },
  }));
  const expectedNextB = orderedBUnits[3];
  const threeStudyDays = ['2026-12-25', '2026-12-26', '2026-12-27'].map((dk, i) => ({
    id: `s_subb_${i}`,
    trackId: 'exam',
    dayKey: dk,
    startedAt: `${dk}T10:00:00+09:00`,
    endedAt: `${dk}T10:15:00+09:00`,
    pausedMs: 0,
    deletedAt: null,
  }));

  const move = computeTodayOneMove({
    pack: samplePack,
    unitProgress: progressWithThreeB,
    sessions: threeStudyDays,
    settings: { examDate },
    todayKey,
  });
  assert.equal(move.isSubjectBDay, true);
  assert.equal(move.steps.length, 1);
  const subBStep = move.steps[0];
  assert.equal(subBStep.kind, 'subject_b');
  assert.equal(subBStep.unitId, expectedNextB.id);
  assert.equal(subBStep.questionIds.length, 1);
  assert.equal(subBStep.label, `科目B『${expectedNextB.title}』を1問解く`);

  const action = resolveStepAction(subBStep);
  assert.equal(action.type, 'start_unit');
  assert.deepEqual(action.questionIds, subBStep.questionIds);

  const built = buildSessionUnitQuizHref({
    quizBase: samplePack.defaultLinks.quizBase,
    unitId: action.unitId,
    activeQuestionIds: action.questionIds,
    pack: samplePack,
  });
  assert.equal(built.questionNumbers.length, 1);
  const parsedUrl = new URL(built.href);
  assert.equal(parsedUrl.searchParams.get('ids').split(',').length, 1);

  // Consolidate phase Subject B step also specifies 1 concrete question matching its label
  const allPassed = samplePack.units.map((u) => ({
    id: `fe-sample:${u.id}`,
    packId: 'fe-sample',
    unitId: u.id,
    status: 'reviewing',
    passed: true,
    passedAt: '2026-12-20',
    review: { stage: 2, dueOn: '2027-01-10', source: 'quiz' },
  }));
  const consMove = computeTodayOneMove({
    pack: samplePack,
    unitProgress: allPassed,
    settings: { examDate },
    todayKey,
  });
  const consSubB = consMove.steps.find((s) => s.kind === 'subject_b');
  assert.ok(consSubB);
  assert.equal(consSubB.questionIds.length, 1);
  assert.ok(consSubB.label.endsWith('を1問'));
});

test('Unit quiz transition sends ALL unit questions without a 5-question cap', () => {
  const todayKey = '2026-12-28';
  const examDate = '2027-03-01';

  // fe-a-0101 has >5 questions; buildSessionUnitQuizHref & computeTodayOneMove must include all of them
  const builtAll = buildSessionUnitQuizHref({
    quizBase: samplePack.defaultLinks.quizBase,
    unitId: 'fe-a-0101',
    pack: samplePack,
  });
  assert.ok(builtAll.questionNumbers.length > 5, `expected >5 questions for fe-a-0101, got ${builtAll.questionNumbers.length}`);
  const parsedUrl = new URL(builtAll.href);
  assert.equal(parsedUrl.searchParams.get('unit'), 'fe-a-0101');
  assert.equal(parsedUrl.searchParams.get('ids').split(',').length, builtAll.questionNumbers.length);

  const move = computeTodayOneMove({
    pack: samplePack,
    unitProgress: [],
    quizAttempts: [],
    sessions: [],
    dayLogs: [],
    settings: { examDate },
    todayKey,
  });
  const quizStep = move.steps.find((s) => s.kind === 'quiz' && s.unitId === 'fe-a-0101');
  assert.ok(quizStep, 'expected quiz step for fe-a-0101');
  assert.equal(quizStep.questionIds.length, builtAll.questionNumbers.length);
  assert.equal(quizStep.remaining, builtAll.questionNumbers.length);
});
