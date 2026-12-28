import test from 'node:test';
import assert from 'node:assert/strict';
import { clearDemoData } from '../src/domain/demo.js';
import { saveSessionReflection } from '../src/domain/session.js';
import { keyFor } from '../src/store/adapters/local.js';
import { createMemoryStore } from './helpers/memory-storage.js';

const T0_START = new Date(2026, 11, 27, 9, 35, 0).getTime();
const T0_END = new Date(2026, 11, 27, 10, 0, 0).getTime(); // 25 min

test('DP-08: unit session save failure rolls back cleanly and retry never double-counts totalMin or stage', async () => {
  const { store, storage } = createMemoryStore();
  await store.init();

  const packId = 'fe-sample';
  const unitId = 'fe-a-0101';
  const progressId = `${packId}:${unitId}`;
  await store.put('unitProgress', {
    id: progressId,
    packId,
    unitId,
    status: 'reviewing',
    passed: true,
    passedAt: '2026-12-26',
    revisit: false,
    failStreak: 0,
    mandatoryNextDayReview: false,
    passSource: 'quiz_coverage',
    passCycle: { startedAt: null },
    coverage: { total: 5, answered: 5, correct: 4, ratio: 0.8 },
    lastQuizOutcome: 'passed',
    lastSelfRating: 2,
    review: { stage: 0, dueOn: '2026-12-27', lastRating: 2 },
    totalMin: 10,
  });

  const activeSession = {
    id: 's_dp08',
    trackId: 'exam',
    ref: { type: 'unit', id: unitId, packId, title: '基数変換' },
    startedAt: new Date(T0_START).toISOString(),
    startedAtMs: T0_START,
    pausedMs: 0,
    pauses: [],
    pausedAtMs: null,
    lastActivityAtMs: T0_END,
  };
  await store.setActiveSession(activeSession);

  const baseline = { captured: false, prevUnitProgress: null, prevTask: null, prevMinLineDone: false };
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
        baseline,
      }),
    /QuotaExceededError/
  );

  // After 1st failed attempt: rolled back completely (incl. all P0-1/0-1 pass metadata)
  const upAfterFail = await store.get('unitProgress', progressId);
  assert.equal(upAfterFail.review.stage, 0);
  assert.equal(upAfterFail.totalMin, 10);
  assert.equal(upAfterFail.passed, true);
  assert.equal(upAfterFail.passedAt, '2026-12-26');
  assert.equal(upAfterFail.passSource, 'quiz_coverage');
  assert.deepEqual(upAfterFail.coverage, { total: 5, answered: 5, correct: 4, ratio: 0.8 });
  assert.equal(upAfterFail.lastSelfRating, 2);
  const logAfterFail = await store.get('dayLogs', '2026-12-27');
  assert.equal(logAfterFail?.completedToday?.length || 0, 0);
  assert.equal(store.getActiveSession()?.id, 's_dp08');

  // 2nd attempt succeeds with same baseline
  await saveSessionReflection({
    store,
    activeSession,
    endedAtMs: T0_END,
    dayStartHour: 4,
    rating: 3,
    markDone: true,
    title: '基数変換',
    baseline,
  });

  const upAfterRetry = await store.get('unitProgress', progressId);
  assert.equal(upAfterRetry.review.stage, 1);
  assert.equal(upAfterRetry.totalMin, 35);
  const logAfterRetry = await store.get('dayLogs', '2026-12-27');
  assert.equal(logAfterRetry.completedToday.length, 1);
  assert.equal((await store.list('sessions')).length, 1);
  assert.equal(store.getActiveSession(), null);
});

test('DP-09: task completion session save rolls back to open on write failure and completes cleanly on retry', async () => {
  const { store, storage } = createMemoryStore();
  await store.init();

  await store.put('tasks', {
    id: 't_dp09',
    trackId: 'assignment',
    title: '課題DP09',
    status: 'open',
  });
  const activeSession = {
    id: 's_dp09',
    trackId: 'assignment',
    ref: { type: 'task', id: 't_dp09', title: '課題DP09' },
    startedAt: new Date(T0_START).toISOString(),
    startedAtMs: T0_START,
    pausedMs: 0,
    pauses: [],
    pausedAtMs: null,
  };
  await store.setActiveSession(activeSession);

  const baseline = { captured: false, prevUnitProgress: null, prevTask: null, prevMinLineDone: false };
  storage.failOn(keyFor('sessions'), { times: 1 });

  await assert.rejects(
    () =>
      saveSessionReflection({
        store,
        activeSession,
        endedAtMs: T0_END,
        dayStartHour: 4,
        rating: 2,
        markDone: true,
        title: '課題DP09',
        baseline,
      }),
    /QuotaExceededError/
  );

  assert.equal((await store.get('tasks', 't_dp09')).status, 'open');

  await saveSessionReflection({
    store,
    activeSession,
    endedAtMs: T0_END,
    dayStartHour: 4,
    rating: 2,
    markDone: true,
    title: '課題DP09',
    baseline,
  });

  assert.equal((await store.get('tasks', 't_dp09')).status, 'done');
  assert.equal((await store.get('dayLogs', '2026-12-27')).completedToday.length, 1);
});

test('DP-10: minline session save rolls back minLineDone to false on write failure and succeeds on retry', async () => {
  const { store, storage } = createMemoryStore();
  await store.init();

  const activeSession = {
    id: 's_dp10',
    trackId: 'exam',
    ref: { type: 'minline', id: 'minline', title: 'ミニ学習' },
    startedAt: new Date(T0_START).toISOString(),
    startedAtMs: T0_START,
    pausedMs: 0,
    pauses: [],
    pausedAtMs: null,
  };
  await store.setActiveSession(activeSession);

  const baseline = { captured: false, prevUnitProgress: null, prevTask: null, prevMinLineDone: false };
  storage.failOn(keyFor('sessions'), { times: 1 });

  await assert.rejects(
    () =>
      saveSessionReflection({
        store,
        activeSession,
        endedAtMs: T0_END,
        dayStartHour: 4,
        rating: null,
        markDone: false,
        title: 'ミニ学習',
        baseline,
      }),
    /QuotaExceededError/
  );

  const logAfterFail = await store.get('dayLogs', '2026-12-27');
  assert.equal(Boolean(logAfterFail?.minLineDone), false);

  await saveSessionReflection({
    store,
    activeSession,
    endedAtMs: T0_END,
    dayStartHour: 4,
    rating: null,
    markDone: false,
    title: 'ミニ学習',
    baseline,
  });

  const logAfterRetry = await store.get('dayLogs', '2026-12-27');
  assert.equal(logAfterRetry.minLineDone, true);
});

test('DP-11: studying demo unit and completing demo task preserves demo:true so clearDemoData removes both', async () => {
  const { store } = createMemoryStore();
  await store.init();
  await store.putMeta({ demoMode: true, demoCleared: false });

  await store.put('unitProgress', {
    id: 'fe-sample:u1',
    packId: 'fe-sample',
    unitId: 'u1',
    demo: true,
    status: 'learning',
    totalMin: 10,
  });
  await store.put('tasks', {
    id: 't_demo_11',
    demo: true,
    trackId: 'assignment',
    title: 'サンプル課題',
    status: 'open',
  });

  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_demo_u1',
      trackId: 'exam',
      ref: { type: 'unit', id: 'u1', packId: 'fe-sample', title: '単元1' },
      startedAt: new Date(T0_START).toISOString(),
      startedAtMs: T0_START,
      pausedMs: 0,
    },
    endedAtMs: T0_END,
    dayStartHour: 4,
    rating: 3,
    markDone: true,
    title: '単元1',
  });

  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_demo_t11',
      trackId: 'assignment',
      ref: { type: 'task', id: 't_demo_11', title: 'サンプル課題' },
      startedAt: new Date(T0_START).toISOString(),
      startedAtMs: T0_START,
      pausedMs: 0,
    },
    endedAtMs: T0_END,
    dayStartHour: 4,
    rating: 2,
    markDone: true,
    title: 'サンプル課題',
  });

  assert.equal((await store.get('unitProgress', 'fe-sample:u1')).demo, true);
  assert.equal((await store.get('tasks', 't_demo_11')).demo, true);

  await clearDemoData(store, { includeTrialSessions: true });
  assert.equal(await store.get('unitProgress', 'fe-sample:u1'), null);
  assert.equal(await store.get('tasks', 't_demo_11'), null);
});

test('DP-12: during demoMode, demoTrial is tagged ONLY on demo target, never on user task, minline, or ref:null', async () => {
  const { store } = createMemoryStore();
  await store.init();
  await store.putMeta({ demoMode: true, demoCleared: false });

  await store.put('tasks', { id: 't_demo', demo: true, trackId: 'assignment', title: 'サンプル課題', status: 'open' });
  await store.put('tasks', { id: 't_user', trackId: 'assignment', title: '自分の課題', status: 'open' });

  const cases = [
    { id: 's_a', ref: { type: 'task', id: 't_demo', title: 'サンプル課題' }, expectTrial: true },
    { id: 's_b', ref: { type: 'task', id: 't_user', title: '自分の課題' }, expectTrial: false },
    { id: 's_c', ref: { type: 'minline', id: 'minline', title: 'ミニ学習' }, expectTrial: false },
    { id: 's_d', ref: null, expectTrial: false },
  ];

  for (const c of cases) {
    await saveSessionReflection({
      store,
      activeSession: {
        id: c.id,
        trackId: 'assignment',
        ref: c.ref,
        startedAt: new Date(T0_START).toISOString(),
        startedAtMs: T0_START,
        pausedMs: 0,
      },
      endedAtMs: T0_END,
      dayStartHour: 4,
      rating: null,
      title: 'test',
    });
    const saved = await store.get('sessions', c.id);
    assert.equal(Boolean(saved.demoTrial), c.expectTrial, `case ${c.id}`);
  }

  await clearDemoData(store, { includeTrialSessions: true });
  const remainingIds = (await store.list('sessions')).map((s) => s.id).sort();
  assert.deepEqual(remainingIds, ['s_b', 's_c', 's_d']);
});

test('DK-01: session dayKey is determined by end time across 04:00 boundary (03:50->04:10 vs 23:50->00:30)', async () => {
  const { store } = createMemoryStore();
  await store.init();

  const s1Start = new Date(2026, 11, 27, 3, 50, 0).getTime();
  const s1End = new Date(2026, 11, 27, 4, 10, 0).getTime();
  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_dk01_a',
      trackId: 'exam',
      ref: null,
      startedAt: new Date(s1Start).toISOString(),
      startedAtMs: s1Start,
      pausedMs: 0,
    },
    endedAtMs: s1End,
    dayStartHour: 4,
    rating: null,
    title: 'across 4am',
  });
  assert.equal((await store.get('sessions', 's_dk01_a')).dayKey, '2026-12-27');

  const s2Start = new Date(2026, 11, 26, 23, 50, 0).getTime();
  const s2End = new Date(2026, 11, 27, 0, 30, 0).getTime();
  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_dk01_b',
      trackId: 'exam',
      ref: null,
      startedAt: new Date(s2Start).toISOString(),
      startedAtMs: s2Start,
      pausedMs: 0,
    },
    endedAtMs: s2End,
    dayStartHour: 4,
    rating: null,
    title: 'late night',
  });
  assert.equal((await store.get('sessions', 's_dk01_b')).dayKey, '2026-12-26');
});

test('RV-07: stage 0 unit rated 3 on 2026-12-27 10:00 advances to stage 1 with dueOn 2026-12-30 and lastRating 3', async () => {
  const { store } = createMemoryStore();
  await store.init();

  const progressId = 'fe-sample:fe-a-0102';
  await store.put('unitProgress', {
    id: progressId,
    packId: 'fe-sample',
    unitId: 'fe-a-0102',
    status: 'reviewing',
    passed: true,
    passedAt: '2026-12-26',
    review: { stage: 0, dueOn: '2026-12-27', lastRating: 1 },
    totalMin: 0,
  });

  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_rv07',
      trackId: 'exam',
      ref: { type: 'unit', id: 'fe-a-0102', packId: 'fe-sample', title: '論理演算' },
      startedAt: new Date(T0_START).toISOString(),
      startedAtMs: T0_START,
      pausedMs: 0,
    },
    endedAtMs: T0_END,
    dayStartHour: 4,
    rating: 3,
    title: '論理演算',
  });

  const up = await store.get('unitProgress', progressId);
  assert.equal(up.review.stage, 1);
  assert.equal(up.review.dueOn, '2026-12-30');
  assert.equal(up.review.lastRating, 3);
});
