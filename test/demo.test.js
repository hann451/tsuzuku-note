import test from 'node:test';
import assert from 'node:assert/strict';
import { clearDemoData, seedDemoIfNeeded } from '../src/domain/demo.js';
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
