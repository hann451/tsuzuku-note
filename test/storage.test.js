import test from 'node:test';
import assert from 'node:assert/strict';
import { keyFor } from '../src/store/adapters/local.js';
import { CURRENT_SCHEMA_VERSION } from '../src/store/migrate.js';
import { createMemoryStore } from './helpers/memory-storage.js';

test('DP-14: QuotaExceededError drops preImportBackup and retries; without backup throws and preserves raw tasks', async () => {
  const { store, storage } = createMemoryStore();
  await store.init();

  await store.put('tasks', {
    id: 't_existing',
    trackId: 'assignment',
    title: '既存課題',
    status: 'open',
  });

  // Create preImportBackup via replace import
  await store.importAll(
    {
      meta: { schemaVersion: CURRENT_SCHEMA_VERSION, app: { name: 'つづくノート', version: '0.1.0' } },
      tasks: [{ id: 't_after', trackId: 'assignment', title: '置換後課題', status: 'open' }],
      sessions: [],
      unitProgress: [],
      dayLogs: [],
      todos: [],
    },
    'replace'
  );
  assert.ok(storage.raw.has(keyFor('preImportBackup')));

  // 1st failure with backup present -> drops preImportBackup and succeeds
  storage.failOn(keyFor('tasks'), { times: 1 });
  await store.put('tasks', {
    id: 't_rescued',
    trackId: 'assignment',
    title: '退避解放で保存成功',
    status: 'open',
  });
  assert.equal(storage.raw.has(keyFor('preImportBackup')), false);
  assert.ok(await store.get('tasks', 't_rescued'));

  // Failure without backup -> throws and leaves raw tasks string untouched
  const rawBefore = storage.raw.get(keyFor('tasks'));
  storage.failOn(keyFor('tasks'), { times: 1 });
  await assert.rejects(
    () =>
      store.put('tasks', {
        id: 't_fail',
        trackId: 'assignment',
        title: '保存失敗',
        status: 'open',
      }),
    /QuotaExceededError/
  );
  assert.equal(storage.raw.get(keyFor('tasks')), rawBefore);
});

test(
  'DP-15: corrupt JSON in tasks key should be quarantined before overwriting',
  { todo: '要仕様判断: 壊れたJSONを :corrupt-<時刻> に退避してから上書きするか' },
  async () => {
    const { store, storage } = createMemoryStore();
    await store.init();
    storage.raw.set(keyFor('tasks'), '{壊れ');
    await store.put('tasks', { id: 't_1', trackId: 'assignment', title: '新規', status: 'open' });
    const hasCorruptBackup = Array.from(storage.raw.keys()).some((k) => k.includes(':corrupt-'));
    assert.equal(hasCorruptBackup, true);
  }
);

test('Swarm Guard #1: store.init() checks persisted() / quietly calls persist() and reflects status', async () => {
  // 1. Already persisted -> does not need to re-request persist(), returns true
  let persistCalls = 0;
  const { store: s1 } = createMemoryStore({
    navigatorObj: {
      storage: {
        async persisted() {
          return true;
        },
        async persist() {
          persistCalls += 1;
          return true;
        },
      },
    },
  });
  await s1.init();
  assert.equal(s1.getPersistenceStatus(), true);
  assert.equal(persistCalls, 0);

  // 2. Not yet persisted -> calls persist() quietly, reflects false when denied
  let persistCalls2 = 0;
  const { store: s2 } = createMemoryStore({
    navigatorObj: {
      storage: {
        async persisted() {
          return false;
        },
        async persist() {
          persistCalls2 += 1;
          return false;
        },
      },
    },
  });
  await s2.init();
  assert.equal(persistCalls2, 1);
  assert.equal(s2.getPersistenceStatus(), false);

  // 3. Unsupported navigator.storage -> returns null
  const { store: s3 } = createMemoryStore({ navigatorObj: {} });
  await s3.init();
  assert.equal(s3.getPersistenceStatus(), null);
});
