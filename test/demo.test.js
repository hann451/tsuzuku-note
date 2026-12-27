import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearDemoData,
  restoreDemoData,
  seedDemoIfNeeded,
  summarizeDemoData,
} from '../src/domain/demo.js';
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

const samplePack = {
  packId: 'fe-sample',
  units: [
    { id: 'u-1', title: '単元1' },
    { id: 'u-2', title: '単元2' },
    { id: 'u-3', title: '単元3' },
    { id: 'u-4', title: '単元4' },
  ],
};

test('P0-1: demo records carry demo:true and clearDemoData soft-deletes ONLY demo records, keeping user tasks', async () => {
  const store = createMemoryStore();
  await store.init();
  const seeded = await seedDemoIfNeeded(store, samplePack, new Date('2026-12-26T10:00:00+09:00'));
  assert.equal(seeded, true);

  // Verify demo records are tagged with demo: true
  const demoTasks = await store.list('tasks');
  assert.ok(demoTasks.length > 0);
  assert.ok(demoTasks.every((tk) => tk.demo === true));
  const demoSessions = await store.list('sessions');
  assert.ok(demoSessions.length > 0);
  assert.ok(demoSessions.every((s) => s.demo === true));
  const demoProgress = await store.list('unitProgress');
  assert.ok(demoProgress.length > 0);
  assert.ok(demoProgress.every((u) => u.demo === true));
  const demoTodos = await store.list('todos');
  assert.equal(demoTodos.length, 2);
  assert.ok(demoTodos.every((td) => td.demo === true));

  // User adds their own task and todo while demo is active
  await store.put('tasks', {
    id: 't_user_01',
    trackId: 'assignment',
    title: '自分の課題A',
    status: 'open',
    dueOn: '2026-12-28',
  });
  await store.put('todos', {
    id: 'td_user_01',
    title: '自分のTodo',
    memo: '消されないこと',
    done: false,
    doneAt: null,
  });

  // Clear demo data -> only demo records get deletedAt tombstones; user task and todo survive
  await clearDemoData(store);

  const meta = await store.getMeta();
  assert.equal(meta.demoMode, false);
  assert.equal(meta.demoCleared, true);

  const activeTasks = await store.list('tasks');
  assert.deepEqual(activeTasks.map((tk) => tk.id), ['t_user_01']);
  const activeTodos = await store.list('todos');
  assert.deepEqual(activeTodos.map((td) => td.id), ['td_user_01']);
  const allTodos = await store.list('todos', { includeDeleted: true });
  const deletedDemoTodos = allTodos.filter((td) => td.demo === true);
  assert.equal(deletedDemoTodos.length, 2);
  assert.ok(deletedDemoTodos.every((td) => Boolean(td.deletedAt)));

  // Tombstones exist for demo records (soft-deleted, not physically wiped)
  const allTasks = await store.list('tasks', { includeDeleted: true });
  const deletedDemoTasks = allTasks.filter((tk) => tk.demo === true);
  assert.equal(deletedDemoTasks.length, demoTasks.length);
  assert.ok(deletedDemoTasks.every((tk) => typeof tk.deletedAt === 'string' && tk.deletedAt.length > 0));

  const allSessions = await store.list('sessions', { includeDeleted: true });
  assert.equal(allSessions.length, demoSessions.length);
  assert.ok(allSessions.every((s) => s.demo === true && Boolean(s.deletedAt)));
});

test('P0-1: importAll(merge) strips demo records, sets demoMode=false, and subsequent clearDemoData preserves imported data', async () => {
  const store = createMemoryStore();
  await store.init();
  await seedDemoIfNeeded(store, samplePack, new Date('2026-12-26T10:00:00+09:00'));
  assert.equal((await store.getMeta()).demoMode, true);

  const backup = {
    meta: { schemaVersion: 1 },
    tasks: [
      {
        id: 't_imported_01',
        trackId: 'assignment',
        title: '別端末からの課題',
        status: 'open',
        updatedAt: '2026-12-25T12:00:00+09:00',
        deletedAt: null,
      },
    ],
    sessions: [
      {
        id: 's_imported_01',
        trackId: 'assignment',
        ref: { type: 'task', id: 't_imported_01' },
        startedAt: '2026-12-25T11:00:00+09:00',
        endedAt: '2026-12-25T11:30:00+09:00',
        pausedMs: 0,
        nextStep: '結論を書く',
        dayKey: '2026-12-25',
        updatedAt: '2026-12-25T11:30:00+09:00',
        deletedAt: null,
      },
    ],
    unitProgress: [],
    dayLogs: [],
  };

  await store.importAll(backup, 'merge');

  const meta = await store.getMeta();
  assert.equal(meta.demoMode, false);
  assert.equal(meta.demoCleared, true);

  // Demo records removed; imported records present
  const tasksAfterImport = await store.list('tasks');
  assert.deepEqual(tasksAfterImport.map((tk) => tk.id), ['t_imported_01']);
  const sessionsAfterImport = await store.list('sessions');
  assert.deepEqual(sessionsAfterImport.map((s) => s.id), ['s_imported_01']);

  // Calling clearDemoData afterwards must NEVER wipe imported data
  await clearDemoData(store);
  assert.deepEqual((await store.list('tasks')).map((tk) => tk.id), ['t_imported_01']);
  assert.deepEqual((await store.list('sessions')).map((s) => s.id), ['s_imported_01']);
});

test('P0-1: importAll(replace) also clears demoMode=false and demoCleared=true', async () => {
  const store = createMemoryStore();
  await store.init();
  await seedDemoIfNeeded(store, samplePack, new Date('2026-12-26T10:00:00+09:00'));

  await store.importAll(
    {
      meta: { schemaVersion: 1 },
      tasks: [{ id: 't_rep', trackId: 'assignment', title: '置換課題', status: 'open' }],
      sessions: [],
      unitProgress: [],
      dayLogs: [],
    },
    'replace'
  );

  const meta = await store.getMeta();
  assert.equal(meta.demoMode, false);
  assert.equal(meta.demoCleared, true);
  assert.deepEqual((await store.list('tasks')).map((tk) => tk.id), ['t_rep']);
});

test('Brief 7 #2: status-changed demo unitProgress stays demo-origin, resets on clearDemoData, and new post-clear progress is real', async () => {
  const store = createMemoryStore();
  await store.init();
  await seedDemoIfNeeded(store, samplePack, new Date(2026, 11, 26, 10, 0, 0));

  // Simulate user changing status of demo unit u-2 in Map screen (without passing demo: true explicitly)
  const existingU2 = await store.get('unitProgress', 'fe-sample:u-2');
  assert.equal(existingU2.demo, true);
  assert.equal(existingU2.totalMin, 35);

  await store.put('unitProgress', {
    id: 'fe-sample:u-2',
    packId: 'fe-sample',
    unitId: 'u-2',
    status: 'learning',
    review: { stage: 1, dueOn: '2026-12-27', lastRating: 2 },
    lastStudiedAt: existingU2.lastStudiedAt,
    totalMin: existingU2.totalMin,
  });

  // Also user sets status on untouched non-demo unit u-3
  await store.put('unitProgress', {
    id: 'fe-sample:u-3',
    packId: 'fe-sample',
    unitId: 'u-3',
    status: 'learning',
    review: null,
    lastStudiedAt: null,
    totalMin: 15,
  });

  const updatedU2 = await store.get('unitProgress', 'fe-sample:u-2');
  assert.equal(updatedU2.demo, true, 'Demo-origin unitProgress must preserve demo:true after status change');

  const summary = summarizeDemoData(store);
  assert.equal(summary.demo.unitProgress, 3);
  assert.equal(summary.user.unitProgress, 1);

  await clearDemoData(store);

  // Demo unit u-2 is soft-deleted (reset to untouched); user unit u-3 survives intact
  assert.equal(await store.get('unitProgress', 'fe-sample:u-2'), null);
  const survivingU3 = await store.get('unitProgress', 'fe-sample:u-3');
  assert.ok(survivingU3);
  assert.equal(survivingU3.totalMin, 15);
  assert.notEqual(survivingU3.demo, true);

  // User later studies u-2 AFTER clearing demo -> must NOT inherit demo:true from tombstone
  await store.put('unitProgress', {
    id: 'fe-sample:u-2',
    packId: 'fe-sample',
    unitId: 'u-2',
    status: 'learning',
    review: null,
    lastStudiedAt: null,
    totalMin: 20,
  });
  const realU2 = await store.get('unitProgress', 'fe-sample:u-2');
  assert.ok(realU2);
  assert.equal(realU2.totalMin, 20);
  assert.notEqual(realU2.demo, true);
});

test('Brief 7 #1 + Swarm: restoreDemoData revives ONLY cleared demo IDs and never rolls back post-clear user operations', async () => {
  const store = createMemoryStore();
  await store.init();
  await seedDemoIfNeeded(store, samplePack, new Date(2026, 11, 26, 10, 0, 0));

  // Existing user task created before clearing demo
  await store.put('tasks', {
    id: 't_user_keep',
    trackId: 'assignment',
    title: '既存ユーザー課題',
    status: 'open',
    dueOn: '2026-12-28',
  });

  // Mark demo unit u-2 as completedToday in dayLog before clearing
  await store.put('dayLogs', {
    id: '2026-12-26',
    lightMode: false,
    minLineDone: false,
    hidden: [],
    deferred: [],
    completedToday: [
      {
        itemId: 'unit:fe-sample:u-2',
        excludeId: 'fe-sample:u-2',
        slot: 'exam',
        trackId: 'exam',
        ref: { type: 'unit', id: 'u-2', packId: 'fe-sample' },
        title: '単元2',
      },
    ],
  });

  // Clear demo -> get targeted diff receipt
  const receipt = await clearDemoData(store);
  assert.equal((await store.getMeta()).demoMode, false);
  assert.equal((await store.list('tasks')).length, 1);
  assert.equal((await store.list('todos')).length, 0);
  assert.equal((await store.list('sessions')).length, 0);
  assert.equal((await store.list('unitProgress')).length, 0);
  assert.equal((await store.get('dayLogs', '2026-12-26')).completedToday.length, 0);

  // Perform user operations AFTER clearing demo (must NOT be rolled back by Undo!)
  await store.put('tasks', {
    id: 't_after_clear',
    trackId: 'assignment',
    title: '削除後に追加した課題',
    status: 'open',
    dueOn: '2026-12-30',
  });
  await store.put('todos', {
    id: 'td_after_clear',
    title: '削除後に追加したTodo',
    memo: null,
    done: false,
    doneAt: null,
  });
  const keepTask = await store.get('tasks', 't_user_keep');
  await store.put('tasks', {
    ...keepTask,
    title: '削除後に編集したユーザー課題',
    status: 'done',
  });
  // User also starts real progress on unit u-4 (same ID as a cleared demo unit)
  await store.put('unitProgress', {
    id: 'fe-sample:u-4',
    packId: 'fe-sample',
    unitId: 'u-4',
    status: 'learning',
    review: null,
    lastStudiedAt: null,
    totalMin: 12,
  });

  // Trigger Undo (restoreDemoData)
  const res = await restoreDemoData(store, receipt);
  assert.ok(res.restoredCount > 0);
  assert.equal(res.skippedCount, 1, 'Recreated user progress on fe-sample:u-4 must not be overwritten');

  // Demo mode and non-conflicting demo records are restored
  assert.equal((await store.getMeta()).demoMode, true);
  assert.equal((await store.getMeta()).demoCleared, false);
  assert.ok(await store.get('tasks', 't_demo_01'));
  assert.ok(await store.get('todos', 'td_demo_01'));
  assert.ok(await store.get('sessions', 's_demo_01'));
  assert.ok(await store.get('unitProgress', 'fe-sample:u-1'));
  assert.ok(await store.get('unitProgress', 'fe-sample:u-2'));

  // Cleaned dayLog entry for revived u-2 is restored
  const restoredLog = await store.get('dayLogs', '2026-12-26');
  assert.deepEqual(
    restoredLog.completedToday.map((e) => e.itemId),
    ['unit:fe-sample:u-2']
  );

  // Post-clear user operations are 100% preserved (NEVER rolled back!)
  assert.ok(await store.get('tasks', 't_after_clear'));
  assert.ok(await store.get('todos', 'td_after_clear'));
  const keepAfterUndo = await store.get('tasks', 't_user_keep');
  assert.equal(keepAfterUndo.title, '削除後に編集したユーザー課題');
  assert.equal(keepAfterUndo.status, 'done');

  // User's new progress on u-4 is NOT overwritten by old demo u-4
  const u4AfterUndo = await store.get('unitProgress', 'fe-sample:u-4');
  assert.equal(u4AfterUndo.status, 'learning');
  assert.equal(u4AfterUndo.totalMin, 12);
  assert.notEqual(u4AfterUndo.demo, true);
});
