import test from 'node:test';
import assert from 'node:assert/strict';
import { CURRENT_SCHEMA_VERSION, mergeRecords, migrateData } from '../src/store/migrate.js';
import { buildExportPayload, summarizePayloadCounts, validateExportPayload } from '../src/domain/export.js';
import { createLocalAdapter, keyFor } from '../src/store/adapters/local.js';
import { createStore } from '../src/store/index.js';

function createMockStorage() {
  const map = new Map();
  return {
    map,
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
}

test('mergeRecords: newer updatedAt wins and older incoming is ignored', () => {
  const existing = [
    { id: 't_1', title: 'ローカル新版', updatedAt: '2026-12-26T12:00:00+09:00', deletedAt: null },
    { id: 't_2', title: 'ローカル旧版', updatedAt: '2026-12-26T10:00:00+09:00', deletedAt: null },
  ];
  const incoming = [
    { id: 't_1', title: '別端末の旧版', updatedAt: '2026-12-26T11:00:00+09:00', deletedAt: null },
    { id: 't_2', title: '別端末の新版', updatedAt: '2026-12-26T13:00:00+09:00', deletedAt: null },
    { id: 't_3', title: '別端末で新規追加', updatedAt: '2026-12-26T13:05:00+09:00', deletedAt: null },
  ];

  const { records, stats } = mergeRecords(existing, incoming);
  const byId = new Map(records.map((r) => [r.id, r]));

  assert.equal(byId.get('t_1').title, 'ローカル新版');
  assert.equal(byId.get('t_2').title, '別端末の新版');
  assert.equal(byId.get('t_3').title, '別端末で新規追加');
  assert.deepEqual(stats, { added: 1, updated: 1, kept: 1 });
});

test('mergeRecords: deletedAt tombstones are carried forward and prevent resurrection', () => {
  // Device A deleted t_1 at 12:00; Device B still has an older non-deleted t_1 from 10:00.
  const deviceA = [
    {
      id: 't_1',
      title: 'レポート第1回',
      updatedAt: '2026-12-26T12:00:00+09:00',
      deletedAt: '2026-12-26T12:00:00+09:00',
    },
  ];
  const deviceB = [
    {
      id: 't_1',
      title: 'レポート第1回',
      updatedAt: '2026-12-26T10:00:00+09:00',
      deletedAt: null,
    },
  ];

  // Merging B into A keeps deletion
  const mergedIntoA = mergeRecords(deviceA, deviceB);
  assert.equal(mergedIntoA.records[0].deletedAt, '2026-12-26T12:00:00+09:00');

  // Merging A into B applies deletion
  const mergedIntoB = mergeRecords(deviceB, deviceA);
  assert.equal(mergedIntoB.records[0].deletedAt, '2026-12-26T12:00:00+09:00');
});

test('store: localStorage key format sp:v1:local:* + persist() + export/import merge', async () => {
  let persistCalled = false;
  const storageA = createMockStorage();
  const adapterA = createLocalAdapter({
    storage: storageA,
    navigatorObj: {
      storage: {
        async persist() {
          persistCalled = true;
          return true;
        },
      },
    },
  });
  const storeA = createStore(adapterA);
  await storeA.init();

  assert.equal(persistCalled, true);
  assert.equal(storeA.getPersistenceStatus(), true);
  assert.equal(keyFor('tasks'), 'sp:v1:local:tasks');
  assert.ok(storageA.map.has('sp:v1:local:tasks'));

  await storeA.put('tasks', {
    id: 't_keep',
    trackId: 'assignment',
    title: 'レポート第3回',
    status: 'open',
    updatedAt: '2026-12-26T09:00:00+09:00',
  });
  await storeA.put('tasks', {
    id: 't_del',
    trackId: 'assignment',
    title: '消す課題',
    status: 'open',
    updatedAt: '2026-12-26T09:00:00+09:00',
  });
  await storeA.remove('tasks', 't_del');

  // Soft delete hides from default list() but preserves tombstone in exportAll()
  assert.equal((await storeA.list('tasks')).length, 1);
  const exported = await storeA.exportAll();
  assert.equal(exported.tasks.length, 2);
  assert.ok(exported.tasks.find((r) => r.id === 't_del')?.deletedAt);

  // Import into Device B which had an older active version of t_del
  const storageB = createMockStorage();
  const storeB = createStore(createLocalAdapter({ storage: storageB }));
  await storeB.init();
  await storeB.put('tasks', {
    id: 't_del',
    trackId: 'assignment',
    title: '消す課題',
    status: 'open',
    updatedAt: '2026-12-25T09:00:00+09:00',
  });

  await storeB.importAll(exported, 'merge');
  const activeB = await storeB.list('tasks');
  assert.equal(activeB.length, 1);
  assert.equal(activeB[0].id, 't_keep');
});

test('migrateData and localAdapter: v1 payload upgrades to schemaVersion 3 with empty todos and mockResults arrays', async () => {
  const v1Payload = {
    meta: { schemaVersion: 1, deviceId: 'd_old' },
    tasks: [{ id: 't_1', trackId: 'assignment', title: '既存課題', status: 'open' }],
    sessions: [],
    unitProgress: [],
    dayLogs: [],
    settings: { slotQuota: { assignment: 2, exam: 2, research: 1 } },
  };
  const migrated = migrateData(v1Payload);
  assert.equal(migrated.meta.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(CURRENT_SCHEMA_VERSION, 3);
  assert.deepEqual(migrated.todos, []);
  assert.deepEqual(migrated.mockResults, []);
  // Existing slotQuota must remain intact
  assert.deepEqual(migrated.settings.slotQuota, { assignment: 2, exam: 2, research: 1 });

  // Local storage migration on init()
  const storage = createMockStorage();
  storage.setItem(
    keyFor('meta'),
    JSON.stringify({ schemaVersion: 1, userId: 'local', deviceId: 'd_legacy' })
  );
  const store = createStore(createLocalAdapter({ storage }));
  await store.init();
  assert.equal((await store.getMeta()).schemaVersion, 3);
  assert.deepEqual(await store.list('todos'), []);
  assert.deepEqual(await store.list('mockResults'), []);
  assert.ok(storage.map.has(keyFor('todos')));
  assert.ok(storage.map.has(keyFor('mockResults')));
});

test('todos merge/replace and export/import: newer updatedAt wins and tombstones prevent resurrection', async () => {
  const storeA = createStore(createLocalAdapter({ storage: createMockStorage() }));
  await storeA.init();

  const added = await storeA.put('todos', {
    id: 'td_1',
    title: '端末AのTodo（新しい）',
    memo: '詳細メモA',
    done: true,
    doneAt: '2026-12-26T12:00:00+09:00',
    createdAt: '2026-12-26T09:00:00+09:00',
    updatedAt: '2026-12-26T12:00:00+09:00',
  });
  assert.ok(added.deviceId);
  assert.equal(added.userId, 'local');

  await storeA.put('todos', {
    id: 'td_del',
    title: '削除されるTodo',
    memo: null,
    done: false,
    doneAt: null,
    createdAt: '2026-12-26T09:00:00+09:00',
    updatedAt: '2026-12-26T09:00:00+09:00',
  });
  await storeA.remove('todos', 'td_del');

  const exported = await storeA.exportAll();
  assert.equal(exported.meta.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(exported.todos.length, 2);
  assert.ok(exported.todos.find((r) => r.id === 'td_del')?.deletedAt);

  // buildExportPayload and validateExportPayload support todos-only payloads with valid meta
  const built = buildExportPayload(storeA.snapshot(), '2026-12-26T13:00:00+09:00');
  assert.equal(built.todos.length, 2);
  assert.doesNotThrow(() => validateExportPayload({ meta: built.meta, todos: built.todos }));

  // Device B has older td_1, older active td_del, and its own td_b_only
  const storeB = createStore(createLocalAdapter({ storage: createMockStorage() }));
  await storeB.init();
  await storeB.put('todos', {
    id: 'td_1',
    title: '端末Bの古いTodo',
    memo: null,
    done: false,
    doneAt: null,
    createdAt: '2026-12-26T09:00:00+09:00',
    updatedAt: '2026-12-26T10:00:00+09:00',
  });
  await storeB.put('todos', {
    id: 'td_del',
    title: '削除されるTodo',
    memo: null,
    done: false,
    doneAt: null,
    createdAt: '2026-12-26T09:00:00+09:00',
    updatedAt: '2026-12-25T10:00:00+09:00',
  });
  await storeB.put('todos', {
    id: 'td_b_only',
    title: '端末BだけのTodo',
    memo: 'ローカルメモ',
    done: false,
    doneAt: null,
    createdAt: '2026-12-26T11:00:00+09:00',
    updatedAt: '2026-12-26T11:00:00+09:00',
  });

  await storeB.importAll(exported, 'merge');
  const mergedTodos = await storeB.list('todos');
  const byId = new Map(mergedTodos.map((r) => [r.id, r]));
  assert.equal(mergedTodos.length, 2);
  assert.equal(byId.get('td_1').title, '端末AのTodo（新しい）');
  assert.equal(byId.get('td_1').memo, '詳細メモA');
  assert.equal(byId.get('td_1').done, true);
  assert.ok(!byId.has('td_del'), 'Tombstone must prevent deleted todo from resurrecting');
  assert.equal(byId.get('td_b_only').title, '端末BだけのTodo');

  // Replace mode overwrites todos completely
  await storeB.importAll(
    {
      meta: { schemaVersion: 2 },
      tasks: [],
      sessions: [],
      unitProgress: [],
      dayLogs: [],
      todos: [
        {
          id: 'td_rep',
          title: '置換Todo',
          memo: null,
          done: false,
          doneAt: null,
          createdAt: '2026-12-26T14:00:00+09:00',
          updatedAt: '2026-12-26T14:00:00+09:00',
          deletedAt: null,
        },
      ],
    },
    'replace'
  );
  const replaced = await storeB.list('todos');
  assert.deepEqual(replaced.map((r) => r.id), ['td_rep']);
});

test('P1-2 (Audit): migrateData & importAll strip active demo records while preserving demo tombstones', async () => {
  const payloadWithDemo = {
    meta: { schemaVersion: 2, app: { name: 'つづくノート', version: '0.1.0' } },
    tasks: [
      { id: 't_demo_active', demo: true, title: '混入サンプル', status: 'open', deletedAt: null },
      { id: 't_demo_tomb', demo: true, title: '削除済みサンプル', status: 'open', deletedAt: '2026-12-25T10:00:00+09:00', updatedAt: '2026-12-25T10:00:00+09:00' },
      { id: 't_real', title: '本番課題', status: 'open', deletedAt: null, updatedAt: '2026-12-26T10:00:00+09:00' },
    ],
    sessions: [
      { id: 's_demo_active', demo: true, dayKey: '2026-12-25', deletedAt: null },
    ],
    unitProgress: [],
    dayLogs: [],
    todos: [],
  };

  const migrated = migrateData(payloadWithDemo);
  assert.deepEqual(
    migrated.tasks.map((r) => r.id),
    ['t_demo_tomb', 't_real']
  );
  assert.equal(migrated.sessions.length, 0);

  const store = createStore(createLocalAdapter({ storage: createMockStorage() }));
  await store.init();
  await store.importAll(payloadWithDemo, 'replace');
  assert.deepEqual((await store.list('tasks')).map((r) => r.id), ['t_real']);
  const allTasks = await store.list('tasks', { includeDeleted: true });
  assert.ok(allTasks.find((r) => r.id === 't_demo_tomb')?.deletedAt);
  assert.equal(allTasks.find((r) => r.id === 't_demo_active'), undefined);
});

test('P2-5 (Reaudit): migrateData & importAll strip active demoTrial sessions from incoming and local merge while keeping tombstones', async () => {
  const incomingWithTrial = {
    meta: { schemaVersion: 2, app: { name: 'つづくノート', version: '0.1.0' } },
    tasks: [],
    sessions: [
      {
        id: 's_remote_trial_active',
        demoTrial: true,
        trackId: 'exam',
        dayKey: '2026-12-26',
        deletedAt: null,
        updatedAt: '2026-12-26T10:00:00+09:00',
      },
      {
        id: 's_remote_trial_tomb',
        demoTrial: true,
        trackId: 'exam',
        dayKey: '2026-12-26',
        deletedAt: '2026-12-26T10:05:00+09:00',
        updatedAt: '2026-12-26T10:05:00+09:00',
      },
      {
        id: 's_remote_real',
        trackId: 'exam',
        dayKey: '2026-12-26',
        deletedAt: null,
        updatedAt: '2026-12-26T11:00:00+09:00',
      },
    ],
    unitProgress: [],
    dayLogs: [],
    todos: [],
  };

  const migrated = migrateData(incomingWithTrial);
  assert.deepEqual(
    migrated.sessions.map((s) => s.id),
    ['s_remote_trial_tomb', 's_remote_real']
  );

  // Merge mode also strips active local demoTrial sessions when leaving demoMode while keeping local tombstones
  const store = createStore(createLocalAdapter({ storage: createMockStorage() }));
  await store.init();
  await store.put('sessions', {
    id: 's_local_trial_active',
    demoTrial: true,
    trackId: 'exam',
    dayKey: '2026-12-26',
  });
  await store.put('sessions', {
    id: 's_local_trial_tomb',
    demoTrial: true,
    trackId: 'exam',
    dayKey: '2026-12-26',
    deletedAt: '2026-12-26T09:50:00+09:00',
    updatedAt: '2026-12-26T09:50:00+09:00',
  });
  await store.importAll(incomingWithTrial, 'merge');
  assert.deepEqual(
    (await store.list('sessions')).map((s) => s.id),
    ['s_remote_real']
  );
  const allMerged = await store.list('sessions', { includeDeleted: true });
  assert.ok(allMerged.find((s) => s.id === 's_local_trial_tomb')?.deletedAt);
  assert.ok(allMerged.find((s) => s.id === 's_remote_trial_tomb')?.deletedAt);
  assert.equal(allMerged.find((s) => s.id === 's_local_trial_active'), undefined);
});

test('DP-17: merging the same payload twice is idempotent (2nd pass added 0, updated 0)', async () => {
  const store = createStore(createLocalAdapter({ storage: createMockStorage() }));
  await store.init();
  const payload = {
    meta: { schemaVersion: 2, app: { name: 'つづくノート', version: '0.1.0' } },
    tasks: [{ id: 't_1', trackId: 'assignment', title: '課題1', status: 'open', updatedAt: '2026-12-27T10:00:00+09:00' }],
    sessions: [{ id: 's_1', trackId: 'exam', dayKey: '2026-12-27', updatedAt: '2026-12-27T10:00:00+09:00' }],
    unitProgress: [],
    dayLogs: [],
    todos: [{ id: 'td_1', title: 'Todo1', done: false, updatedAt: '2026-12-27T10:00:00+09:00' }],
  };

  const r1 = await store.importAll(payload, 'merge');
  assert.equal(r1.collections.tasks.added, 1);
  const r2 = await store.importAll(payload, 'merge');
  for (const stats of Object.values(r2.collections)) {
    assert.equal(stats.added, 0);
    assert.equal(stats.updated, 0);
  }
});

test('DP-18: mergeRecords keeps existing when updatedAt is equal, missing on incoming, or missing on both', () => {
  const existing = [
    { id: 'a', title: '既存A', updatedAt: '2026-12-27T10:00:00+09:00' },
    { id: 'b', title: '既存B', updatedAt: '2026-12-27T10:00:00+09:00' },
    { id: 'c', title: '既存C' },
  ];
  const incoming = [
    { id: 'a', title: '取込A', updatedAt: '2026-12-27T10:00:00+09:00' },
    { id: 'b', title: '取込B' },
    { id: 'c', title: '取込C' },
  ];

  const { records, stats } = mergeRecords(existing, incoming);
  const byId = new Map(records.map((r) => [r.id, r]));
  assert.equal(byId.get('a').title, '既存A');
  assert.equal(byId.get('b').title, '既存B');
  assert.equal(byId.get('c').title, '既存C');
  assert.deepEqual(stats, { added: 0, updated: 0, kept: 3 });
});

test('DP-21: merge succeeds while activeSession is running and preserves activeSession untouched', async () => {
  const store = createStore(createLocalAdapter({ storage: createMockStorage() }));
  await store.init();
  const running = { id: 's_live', trackId: 'exam', startedAtMs: 1766800000000, pausedMs: 0 };
  await store.setActiveSession(running);

  await store.importAll(
    {
      meta: { schemaVersion: 2, app: { name: 'つづくノート', version: '0.1.0' } },
      tasks: [{ id: 't_merge', trackId: 'assignment', title: '統合課題', status: 'open', updatedAt: '2026-12-27T10:00:00+09:00' }],
      sessions: [],
      unitProgress: [],
      dayLogs: [],
      todos: [],
    },
    'merge'
  );

  assert.deepEqual(store.getActiveSession(), running);
  assert.ok(await store.get('tasks', 't_merge'));
});

test('IE-05 & IE-06 & IE-08: merge stats/summary counts, demo cleanup on merge, and v1 replace without todos', async () => {
  // IE-05: 2 existing + 3 incoming -> added 1, updated 1, kept 1; summarizePayloadCounts excludes demo/deleted/demoTrial
  const store = createStore(createLocalAdapter({ storage: createMockStorage() }));
  await store.init();
  await store.put('tasks', { id: 't_keep', trackId: 'assignment', title: 'ローカル新', status: 'open', updatedAt: '2026-12-27T12:00:00+09:00' });
  await store.put('tasks', { id: 't_upd', trackId: 'assignment', title: 'ローカル旧', status: 'open', updatedAt: '2026-12-27T09:00:00+09:00' });

  const rep = await store.importAll(
    {
      meta: { schemaVersion: 2, app: { name: 'つづくノート', version: '0.1.0' } },
      tasks: [
        { id: 't_keep', trackId: 'assignment', title: '取込旧', status: 'open', updatedAt: '2026-12-27T10:00:00+09:00' },
        { id: 't_upd', trackId: 'assignment', title: '取込新', status: 'open', updatedAt: '2026-12-27T11:00:00+09:00' },
        { id: 't_add', trackId: 'assignment', title: '取込追加', status: 'open', updatedAt: '2026-12-27T11:00:00+09:00' },
      ],
      sessions: [],
      unitProgress: [],
      dayLogs: [],
      todos: [],
    },
    'merge'
  );
  assert.deepEqual(rep.collections.tasks, { added: 1, updated: 1, kept: 1, total: 3 });

  const counts = summarizePayloadCounts({
    tasks: [
      { id: 'a', deletedAt: null },
      { id: 'b', demo: true, deletedAt: null },
      { id: 'c', deletedAt: '2026-12-27T10:00:00+09:00' },
    ],
    sessions: [
      { id: 's1', deletedAt: null },
      { id: 's2', demoTrial: true, deletedAt: null },
    ],
    todos: [],
    unitProgress: [],
  });
  assert.equal(counts.tasks, 1);
  assert.equal(counts.sessions, 1);

  // IE-06: merge during demoMode drops local demo & demoTrial while keeping user records
  const demoStore = createStore(createLocalAdapter({ storage: createMockStorage() }));
  await demoStore.init();
  await demoStore.putMeta({ demoMode: true, demoCleared: false });
  await demoStore.put('tasks', { id: 't_demo', demo: true, trackId: 'assignment', title: 'サンプル', status: 'open' });
  await demoStore.put('tasks', { id: 't_mine', trackId: 'assignment', title: '自分', status: 'open' });
  await demoStore.put('sessions', { id: 's_trial', demoTrial: true, trackId: 'exam', dayKey: '2026-12-27' });
  await demoStore.put('sessions', { id: 's_mine', trackId: 'exam', dayKey: '2026-12-27' });

  await demoStore.importAll(
    {
      meta: { schemaVersion: 2, app: { name: 'つづくノート', version: '0.1.0' } },
      tasks: [],
      sessions: [],
      unitProgress: [],
      dayLogs: [],
      todos: [],
    },
    'merge'
  );
  assert.deepEqual((await demoStore.list('tasks')).map((x) => x.id), ['t_mine']);
  assert.deepEqual((await demoStore.list('sessions')).map((x) => x.id), ['s_mine']);

  // IE-08: replace with v1 payload lacking todos clears todos cleanly
  await store.put('todos', { id: 'td_old', title: '既存Todo', done: false });
  await store.importAll(
    {
      meta: { schemaVersion: 1, app: { name: 'つづくノート', version: '0.1.0' } },
      tasks: [],
      sessions: [],
      unitProgress: [],
      dayLogs: [],
    },
    'replace'
  );
  assert.deepEqual(await store.list('todos'), []);
});
