import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearDemoData,
  restoreDemoData,
  seedDemoIfNeeded,
  summarizeDemoData,
} from '../src/domain/demo.js';
import {
  isDemoSessionTarget,
  saveSessionReflection,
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

test('P0-2 (Audit): edited demo task/todo/unitProgress drops demo flag and survives clearDemoData; trial sessions are cleared with checkbox & Undo', async () => {
  const store = createMemoryStore();
  await store.init();
  await seedDemoIfNeeded(store, samplePack, new Date(2026, 11, 26, 10, 0, 0));

  // 1. User edits a demo task (t_demo_01) -> no longer carries demo:true -> survives clearDemoData
  const demoTask1 = await store.get('tasks', 't_demo_01');
  assert.equal(demoTask1.demo, true);
  await store.put('tasks', {
    ...demoTask1,
    demo: false,
    title: '編集したサンプル課題',
  });
  const editedTask1 = await store.get('tasks', 't_demo_01');
  assert.notEqual(editedTask1.demo, true);

  // 2. User updates demo unitProgress u-2 without passing demo:true -> does NOT inherit demo:true
  const existingU2 = await store.get('unitProgress', 'fe-sample:u-2');
  assert.equal(existingU2.demo, true);
  await store.put('unitProgress', {
    id: 'fe-sample:u-2',
    packId: 'fe-sample',
    unitId: 'u-2',
    status: 'learning',
    review: { stage: 1, dueOn: '2026-12-27', lastRating: 2 },
    lastStudiedAt: existingU2.lastStudiedAt,
    totalMin: existingU2.totalMin,
  });
  const updatedU2 = await store.get('unitProgress', 'fe-sample:u-2');
  assert.notEqual(updatedU2.demo, true, 'store.put must NOT auto-inherit demo:true');

  // 3. User records a trial session while demoMode is active (demoTrial: true)
  await store.put('sessions', {
    id: 's_trial_01',
    trackId: 'exam',
    ref: { type: 'unit', id: 'u-1', packId: 'fe-sample' },
    startedAt: '2026-12-26T10:00:00+09:00',
    endedAt: '2026-12-26T10:15:00+09:00',
    pausedMs: 0,
    dayKey: '2026-12-26',
    demoTrial: true,
  });

  const summary = summarizeDemoData(store);
  assert.equal(summary.trialSessions, 1);
  assert.equal(summary.demo.tasks, 2); // t_demo_02, t_demo_03
  assert.equal(summary.user.tasks, 1); // edited t_demo_01
  assert.equal(summary.demo.unitProgress, 2); // u-1, u-4
  assert.equal(summary.user.unitProgress, 1); // edited u-2

  // 4. Clear demo with includeTrialSessions: true -> demo records & trial session removed; edited items kept
  const receipt = await clearDemoData(store, { includeTrialSessions: true });
  assert.ok(await store.get('tasks', 't_demo_01'), 'Edited demo task must survive clearDemoData');
  assert.equal(await store.get('tasks', 't_demo_02'), null);
  assert.ok(await store.get('unitProgress', 'fe-sample:u-2'), 'Edited unitProgress must survive');
  assert.equal(await store.get('unitProgress', 'fe-sample:u-1'), null);
  assert.equal(await store.get('sessions', 's_trial_01'), null, 'Trial session must be cleared when opted in');

  // 5. Undo restores both demo records and trial session
  await restoreDemoData(store, receipt);
  assert.ok(await store.get('tasks', 't_demo_02'));
  const revivedTrial = await store.get('sessions', 's_trial_01');
  assert.ok(revivedTrial);
  assert.equal(revivedTrial.demoTrial, true);

  // 6. Clear demo with includeTrialSessions: false -> keeps trial session
  await clearDemoData(store, { includeTrialSessions: false });
  assert.ok(await store.get('sessions', 's_trial_01'), 'Trial session must remain when unchecked');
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

test('P1-A (Reaudit): toggling/measuring demo tasks, todos, and units preserves demo:true so clearDemoData removes them', async () => {
  const store = createMemoryStore();
  await store.init();
  await seedDemoIfNeeded(store, samplePack, new Date(2026, 11, 26, 10, 0, 0));

  // 1. Toggling a demo todo preserves demo:true (does NOT pass demo:false)
  const demoTodo = await store.get('todos', 'td_demo_01');
  assert.equal(demoTodo.demo, true);
  await store.put('todos', {
    ...demoTodo,
    done: true,
    doneAt: '2026-12-26T10:10:00+09:00',
  });
  assert.equal((await store.get('todos', 'td_demo_01')).demo, true);

  // 2. Toggling a demo task done preserves demo:true
  const demoTask2 = await store.get('tasks', 't_demo_02');
  assert.equal(demoTask2.demo, true);
  await store.put('tasks', {
    ...demoTask2,
    status: 'done',
    doneAt: '2026-12-26T10:15:00+09:00',
  });
  assert.equal((await store.get('tasks', 't_demo_02')).demo, true);

  // 3. Measuring a demo task via saveSessionReflection preserves demo:true on the task
  const startMs = Date.parse('2026-12-26T10:20:00+09:00');
  const endMs = startMs + 15 * 60000;
  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_measure_demo_task',
      trackId: 'assignment',
      ref: { type: 'task', id: 't_demo_01', title: 'レポート第3回' },
      startedAt: '2026-12-26T10:20:00+09:00',
      startedAtMs: startMs,
      pausedMs: 0,
      pauses: [],
      pausedAtMs: null,
    },
    endedAtMs: endMs,
    rating: 2,
    nextStep: '試しに更新した次の一手',
    markDone: true,
    title: 'レポート第3回',
  });
  assert.equal(
    (await store.get('tasks', 't_demo_01')).demo,
    true,
    'Measuring/completing a demo task must keep demo:true'
  );

  // 4. Measuring & completing a demo unit via saveSessionReflection preserves demo:true on unitProgress
  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_measure_demo_unit',
      trackId: 'exam',
      ref: { type: 'unit', id: 'u-1', packId: 'fe-sample', title: '単元1' },
      startedAt: '2026-12-26T10:40:00+09:00',
      startedAtMs: Date.parse('2026-12-26T10:40:00+09:00'),
      pausedMs: 0,
      pauses: [],
      pausedAtMs: null,
    },
    endedAtMs: Date.parse('2026-12-26T10:55:00+09:00'),
    rating: 3,
    markDone: true,
    title: '単元1',
  });
  assert.equal(
    (await store.get('unitProgress', 'fe-sample:u-1')).demo,
    true,
    'Measuring/completing a demo unit must keep demo:true'
  );

  // 5. Editing a demo task via edit form explicitly passes demo:false -> survives clearDemoData
  const demoTask3 = await store.get('tasks', 't_demo_03');
  await store.put('tasks', {
    ...demoTask3,
    demo: false,
    title: '自分の研究に書き換えた',
  });

  // Clearing demo removes all merely toggled/measured demo items, keeping ONLY the edited one
  await clearDemoData(store, { includeTrialSessions: true });
  assert.deepEqual(
    (await store.list('tasks')).map((tk) => tk.id),
    ['t_demo_03']
  );
  assert.deepEqual(await store.list('todos'), []);
  assert.deepEqual(await store.list('unitProgress'), []);
  assert.deepEqual(await store.list('sessions'), []);
});

test('P1-B (Reaudit): demoTrial is tagged ONLY when studying a demo:true target; real user tasks/units/minline survive clearDemoData', async () => {
  const store = createMemoryStore();
  await store.init();
  await seedDemoIfNeeded(store, samplePack, new Date(2026, 11, 26, 10, 0, 0));
  assert.equal((await store.getMeta()).demoMode, true);

  // User adds their own real task while demoMode is still active
  await store.put('tasks', {
    id: 't_my_real_task',
    trackId: 'assignment',
    title: '自分の本番レポート',
    status: 'open',
    dueOn: '2026-12-30',
  });

  // Pure helper checks
  const demoTask = await store.get('tasks', 't_demo_01');
  const realTask = await store.get('tasks', 't_my_real_task');
  const demoUnit = await store.get('unitProgress', 'fe-sample:u-1');
  assert.equal(
    isDemoSessionTarget({ activeSession: { ref: { type: 'task', id: 't_demo_01' } }, prevTask: demoTask }),
    true
  );
  assert.equal(
    isDemoSessionTarget({ activeSession: { ref: { type: 'task', id: 't_my_real_task' } }, prevTask: realTask }),
    false
  );
  assert.equal(
    isDemoSessionTarget({ activeSession: { ref: { type: 'unit', id: 'u-1', packId: 'fe-sample' } }, prevUnitProgress: demoUnit }),
    true
  );
  assert.equal(
    isDemoSessionTarget({ activeSession: { ref: { type: 'unit', id: 'u-3', packId: 'fe-sample' } }, prevUnitProgress: null }),
    false
  );
  assert.equal(
    isDemoSessionTarget({ activeSession: { ref: { type: 'minline' } } }),
    false
  );

  // 1. Measure user's own real task during demoMode -> MUST NOT have demoTrial
  const t1Start = Date.parse('2026-12-26T11:00:00+09:00');
  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_real_task',
      trackId: 'assignment',
      ref: { type: 'task', id: 't_my_real_task', title: '自分の本番レポート' },
      startedAt: '2026-12-26T11:00:00+09:00',
      startedAtMs: t1Start,
      pausedMs: 0,
      pauses: [],
      pausedAtMs: null,
    },
    endedAtMs: t1Start + 25 * 60000,
    rating: 3,
    nextStep: '図2を作成',
    title: '自分の本番レポート',
  });
  const realTaskSession = await store.get('sessions', 's_real_task');
  assert.notEqual(realTaskSession.demoTrial, true);

  // 2. Measure untouched non-demo unit (u-3) during demoMode -> MUST NOT have demoTrial
  const t2Start = Date.parse('2026-12-26T11:30:00+09:00');
  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_real_unit',
      trackId: 'exam',
      ref: { type: 'unit', id: 'u-3', packId: 'fe-sample', title: '単元3' },
      startedAt: '2026-12-26T11:30:00+09:00',
      startedAtMs: t2Start,
      pausedMs: 0,
      pauses: [],
      pausedAtMs: null,
    },
    endedAtMs: t2Start + 20 * 60000,
    rating: 2,
    title: '単元3',
  });
  assert.notEqual((await store.get('sessions', 's_real_unit')).demoTrial, true);

  // 3. Measure demo task (t_demo_01) -> MUST have demoTrial: true
  const t3Start = Date.parse('2026-12-26T12:00:00+09:00');
  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_demo_task_trial',
      trackId: 'assignment',
      ref: { type: 'task', id: 't_demo_01', title: 'レポート第3回' },
      startedAt: '2026-12-26T12:00:00+09:00',
      startedAtMs: t3Start,
      pausedMs: 0,
      pauses: [],
      pausedAtMs: null,
    },
    endedAtMs: t3Start + 10 * 60000,
    rating: 2,
    title: 'レポート第3回',
  });
  assert.equal((await store.get('sessions', 's_demo_task_trial')).demoTrial, true);

  // 4. Measure demo unit (u-1) -> MUST have demoTrial: true
  const t4Start = Date.parse('2026-12-26T12:20:00+09:00');
  await saveSessionReflection({
    store,
    activeSession: {
      id: 's_demo_unit_trial',
      trackId: 'exam',
      ref: { type: 'unit', id: 'u-1', packId: 'fe-sample', title: '単元1' },
      startedAt: '2026-12-26T12:20:00+09:00',
      startedAtMs: t4Start,
      pausedMs: 0,
      pauses: [],
      pausedAtMs: null,
    },
    endedAtMs: t4Start + 10 * 60000,
    rating: 2,
    title: '単元1',
  });
  assert.equal((await store.get('sessions', 's_demo_unit_trial')).demoTrial, true);

  // Clear demo with default includeTrialSessions: true
  const summary = summarizeDemoData(store);
  assert.equal(summary.trialSessions, 2);
  assert.equal(summary.user.sessions, 2);

  await clearDemoData(store, { includeTrialSessions: true });
  const remainingSessionIds = (await store.list('sessions')).map((s) => s.id).sort();
  assert.deepEqual(remainingSessionIds, ['s_real_task', 's_real_unit']);
  assert.ok(await store.get('tasks', 't_my_real_task'));
  assert.ok(await store.get('unitProgress', 'fe-sample:u-3'));
});
