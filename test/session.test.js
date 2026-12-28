import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeActiveElapsedMs,
  detectStaleSession,
  discardActiveSession,
  isCompactLandscape,
  resolveSessionContext,
  saveSessionReflection,
} from '../src/domain/session.js';
import { createLocalAdapter, keyFor } from '../src/store/adapters/local.js';
import { createStore } from '../src/store/index.js';

function createMemoryStore() {
  const map = new Map();
  const storage = {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
  return createStore(createLocalAdapter({ storage }));
}

test('computeActiveElapsedMs: handles running, paused, resumed, and backward clock safely', () => {
  const start = 1_700_000_000_000;
  // Running for 10 min with 2 min accumulated pause -> 8 min
  assert.equal(
    computeActiveElapsedMs({ startedAtMs: start, pausedMs: 2 * 60000, pausedAtMs: null }, start + 10 * 60000),
    8 * 60000
  );
  // Currently paused since +5 min, checked at +15 min -> stays 5 min
  assert.equal(
    computeActiveElapsedMs({ startedAtMs: start, pausedMs: 0, pausedAtMs: start + 5 * 60000 }, start + 15 * 60000),
    5 * 60000
  );
  // Clock rolled backward (now < startedAt) -> clamped to 0
  assert.equal(
    computeActiveElapsedMs({ startedAtMs: start, pausedMs: 0, pausedAtMs: null }, start - 60000),
    0
  );
});

test('P1-3: detectStaleSession triggers only when running AND both elapsed and idle >= staleMin', () => {
  const start = 1_700_000_000_000;
  const min = 60000;

  // Both elapsed (130m) and idle (130m) >= 120m -> stale
  const stale = detectStaleSession(
    { startedAtMs: start, pausedMs: 0, pausedAtMs: null, lastActivityAtMs: start },
    { staleMin: 120, nowMs: start + 130 * min }
  );
  assert.equal(stale.isStale, true);
  assert.equal(stale.lastActivityAtMs, start);

  // Elapsed 130m, but user touched activity 10m ago -> NOT stale
  const recentActivity = detectStaleSession(
    { startedAtMs: start, pausedMs: 0, pausedAtMs: null, lastActivityAtMs: start + 120 * min },
    { staleMin: 120, nowMs: start + 130 * min }
  );
  assert.equal(recentActivity.isStale, false);

  // Paused session even after 5 hours -> NOT stale
  const paused = detectStaleSession(
    { startedAtMs: start, pausedMs: 0, pausedAtMs: start + 10 * min, lastActivityAtMs: start },
    { staleMin: 120, nowMs: start + 300 * min }
  );
  assert.equal(paused.isStale, false);

  // No active session -> NOT stale
  assert.equal(detectStaleSession(null, { staleMin: 120, nowMs: start }).isStale, false);
});

test('P1-6: isCompactLandscape matches iPhone landscape only, never iPad or portrait', () => {
  assert.equal(isCompactLandscape(852, 393), true); // iPhone 15 Pro landscape
  assert.equal(isCompactLandscape(667, 375), true); // iPhone SE landscape
  assert.equal(isCompactLandscape(390, 844), false); // iPhone portrait
  assert.equal(isCompactLandscape(1180, 820), false); // iPad Air landscape
  assert.equal(isCompactLandscape(820, 1180), false); // iPad Air portrait
  assert.equal(isCompactLandscape(1024, 768), false); // iPad landscape
  assert.equal(isCompactLandscape(1280, 800), false); // Desktop landscape
});

test('Brief 6: resolveSessionContext resolves unit status, estimatedMin, previous nextStep and position', () => {
  const pack = {
    packId: 'fe-sample',
    units: [
      { id: 'u-1', title: '単元1', estimatedMin: 40 },
      { id: 'u-2', title: '単元2', estimatedMin: 35 },
    ],
  };
  const sessions = [
    {
      id: 's_old',
      ref: { type: 'unit', id: 'u-1', packId: 'fe-sample' },
      endedAt: '2026-12-25T20:00:00+09:00',
      nextStep: '古い次の一手',
      position: 'p.10',
      deletedAt: null,
    },
    {
      id: 's_latest',
      ref: { type: 'unit', id: 'u-1', packId: 'fe-sample' },
      endedAt: '2026-12-26T22:40:00+09:00',
      nextStep: '2の補数の練習から',
      position: 'p.42 / 問12',
      deletedAt: null,
    },
    {
      id: 's_deleted',
      ref: { type: 'unit', id: 'u-1', packId: 'fe-sample' },
      endedAt: '2026-12-27T01:00:00+09:00',
      nextStep: '削除済み',
      position: 'p.99',
      deletedAt: '2026-12-27T01:05:00+09:00',
    },
  ];
  const unitProgress = [
    { id: 'fe-sample:u-1', packId: 'fe-sample', unitId: 'u-1', status: 'learning', deletedAt: null },
  ];

  // Unit with progress and prior session
  const u1Ctx = resolveSessionContext({
    activeSession: { id: 's_now', ref: { type: 'unit', id: 'u-1', packId: 'fe-sample' } },
    sessions,
    unitProgress,
    pack,
  });
  assert.equal(u1Ctx.targetType, 'unit');
  assert.equal(u1Ctx.unitStatus, 'learning');
  assert.equal(u1Ctx.estimatedMin, 40);
  assert.equal(u1Ctx.prevNextStep, '2の補数の練習から');
  assert.equal(u1Ctx.prevPosition, 'p.42 / 問12');

  // Untouched unit without prior session
  const u2Ctx = resolveSessionContext({
    activeSession: { id: 's_now2', ref: { type: 'unit', id: 'u-2', packId: 'fe-sample' } },
    sessions,
    unitProgress,
    pack,
  });
  assert.equal(u2Ctx.unitStatus, 'untouched');
  assert.equal(u2Ctx.estimatedMin, 35);
  assert.equal(u2Ctx.prevNextStep, null);
  assert.equal(u2Ctx.prevPosition, null);

  // Task (research) resolves task nextStep, position, and estimate
  const taskCtx = resolveSessionContext({
    activeSession: { id: 's_now3', ref: { type: 'task', id: 't_1' } },
    sessions,
    tasks: [
      {
        id: 't_1',
        trackId: 'research',
        title: 'サンプル研究テーマ',
        estimateMin: 90,
        nextStep: '先行研究の表3を読む',
        position: 'Section 3.2',
        deletedAt: null,
      },
    ],
    pack,
  });
  assert.equal(taskCtx.targetType, 'task');
  assert.equal(taskCtx.estimatedMin, 90);
  assert.equal(taskCtx.prevNextStep, '先行研究の表3を読む');
  assert.equal(taskCtx.prevPosition, 'Section 3.2');
});

test('Brief 7 #3: discardActiveSession clears activeSession without saving any record or mutating existing data', async () => {
  const store = createMemoryStore();
  await store.init();

  await store.put('tasks', {
    id: 't_existing',
    trackId: 'assignment',
    title: '既存課題',
    status: 'open',
    dueOn: '2026-12-28',
  });
  await store.put('sessions', {
    id: 's_existing',
    trackId: 'assignment',
    ref: { type: 'task', id: 't_existing' },
    startedAt: '2026-12-26T10:00:00+09:00',
    endedAt: '2026-12-26T10:20:00+09:00',
    pausedMs: 0,
    dayKey: '2026-12-26',
  });

  await store.setActiveSession({
    id: 's_accidental',
    trackId: 'assignment',
    ref: { type: 'task', id: 't_existing', title: '既存課題' },
    startedAt: '2026-12-27T01:00:00+09:00',
    startedAtMs: Date.now() - 5000,
    pausedMs: 0,
    pauses: [],
    pausedAtMs: null,
    lastActivityAtMs: Date.now(),
  });

  const res = await discardActiveSession(store);
  assert.equal(res.discarded, true);
  assert.equal(res.sessionId, 's_accidental');
  assert.equal(store.getActiveSession(), null);

  // No <1 min session record written; existing records completely untouched
  const sessions = await store.list('sessions', { includeDeleted: true });
  assert.deepEqual(sessions.map((s) => s.id), ['s_existing']);
  const tasks = await store.list('tasks');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].status, 'open');
  assert.equal((await store.list('dayLogs')).length, 0);

  // Calling discard when nothing is active is a safe no-op
  const noop = await discardActiveSession(store);
  assert.deepEqual(noop, { discarded: false, sessionId: null });
});

test('P1-C (Reaudit): retrying session save after QuotaExceededError rolls back and never double-counts unitProgress totalMin or review stage', async () => {
  const map = new Map();
  let failSessionsOnce = false;
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (k === keyFor('sessions') && failSessionsOnce) {
        failSessionsOnce = false;
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(k, String(v));
    },
    removeItem: (k) => map.delete(k),
  };
  const store = createStore(createLocalAdapter({ storage }));
  await store.init();

  // Existing progress: passed unit at stage 0, totalMin 30
  await store.put('unitProgress', {
    id: 'fe-sample:fe-a-0101',
    packId: 'fe-sample',
    unitId: 'fe-a-0101',
    status: 'reviewing',
    passed: true,
    passedAt: '2026-12-26',
    review: { stage: 0, dueOn: '2026-12-27', lastRating: 2 },
    lastStudiedAt: '2026-12-26T10:00:00+09:00',
    totalMin: 30,
  });

  const startMs = Date.parse('2026-12-27T10:00:00+09:00');
  const endMs = startMs + 20 * 60000;
  const activeSession = {
    id: 's_retry_01',
    trackId: 'exam',
    ref: { type: 'unit', id: 'fe-a-0101', packId: 'fe-sample', title: '基数変換と数値表現' },
    startedAt: '2026-12-27T10:00:00+09:00',
    startedAtMs: startMs,
    pausedMs: 0,
    pauses: [],
    pausedAtMs: null,
  };
  await store.setActiveSession(activeSession);

  const baseline = { captured: false, prevUnitProgress: null, prevTask: null, prevMinLineDone: false };
  failSessionsOnce = true;

  // First attempt fails on sessions write -> unitProgress must roll back to 30 min / stage 0
  await assert.rejects(
    () =>
      saveSessionReflection({
        store,
        activeSession,
        endedAtMs: endMs,
        rating: 3,
        title: '基数変換と数値表現',
        baseline,
      }),
    /QuotaExceededError/
  );
  const afterFail = await store.get('unitProgress', 'fe-sample:fe-a-0101');
  assert.equal(afterFail.totalMin, 30, 'Failed write must roll back totalMin');
  assert.equal(afterFail.review.stage, 0, 'Failed write must roll back review stage');
  assert.ok(store.getActiveSession(), 'activeSession must remain intact on failed save');

  // Even if rollback were skipped (simulate stuck intermediate write), baseline snapshot prevents double-counting
  await store.put('unitProgress', {
    ...afterFail,
    totalMin: 50,
    review: { stage: 1, dueOn: '2026-12-30', lastRating: 3 },
  });

  // Second attempt succeeds -> totalMin must be 30 + 20 = 50 (NOT 70), stage must be 1 (NOT 2)
  await saveSessionReflection({
    store,
    activeSession,
    endedAtMs: endMs,
    rating: 3,
    title: '基数変換と数値表現',
    baseline,
  });
  const afterRetry = await store.get('unitProgress', 'fe-sample:fe-a-0101');
  assert.equal(afterRetry.totalMin, 50);
  assert.equal(afterRetry.review.stage, 1);
  assert.equal(store.getActiveSession(), null);
  assert.ok(await store.get('sessions', 's_retry_01'));
});
