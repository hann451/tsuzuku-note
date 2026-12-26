import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeRecords } from '../src/store/migrate.js';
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
