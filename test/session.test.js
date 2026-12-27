import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeActiveElapsedMs,
  detectStaleSession,
  discardActiveSession,
  isCompactLandscape,
  resolveSessionContext,
} from '../src/domain/session.js';
import { createLocalAdapter } from '../src/store/adapters/local.js';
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
