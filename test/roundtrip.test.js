import test from 'node:test';
import assert from 'node:assert/strict';
import { importBackupText, summarizePayloadCounts } from '../src/domain/export.js';
import { COLLECTIONS } from '../src/store/migrate.js';
import { createMemoryStore } from './helpers/memory-storage.js';

test('DP-07 / IE-01: export -> full clearAllData -> importBackupText(replace) roundtrips all 5 collections (incl. tombstones) and customPack', async () => {
  const { store } = createMemoryStore();
  await store.init();

  await store.put('tasks', {
    id: 't_active',
    trackId: 'assignment',
    title: '有効な課題',
    status: 'open',
    dueOn: '2026-12-30',
  });
  await store.put('tasks', {
    id: 't_deleted',
    trackId: 'research',
    title: '削除済み課題',
    status: 'open',
  });
  await store.remove('tasks', 't_deleted');

  await store.put('todos', {
    id: 'td_active',
    title: '有効なTodo',
    memo: 'メモ',
    done: false,
  });
  await store.put('todos', {
    id: 'td_deleted',
    title: '削除済みTodo',
    done: false,
  });
  await store.remove('todos', 'td_deleted');

  await store.put('sessions', {
    id: 's_active',
    trackId: 'exam',
    ref: { type: 'unit', id: 'u1', packId: 'custom-rt' },
    startedAt: '2026-12-27T09:00:00+09:00',
    endedAt: '2026-12-27T09:30:00+09:00',
    pausedMs: 0,
    dayKey: '2026-12-27',
  });
  await store.put('sessions', {
    id: 's_deleted',
    trackId: 'assignment',
    ref: null,
    startedAt: '2026-12-27T08:00:00+09:00',
    endedAt: '2026-12-27T08:15:00+09:00',
    pausedMs: 0,
    dayKey: '2026-12-27',
  });
  await store.remove('sessions', 's_deleted');

  await store.put('unitProgress', {
    id: 'custom-rt:u1',
    packId: 'custom-rt',
    unitId: 'u1',
    status: 'reviewing',
    review: { stage: 1, dueOn: '2026-12-30', lastRating: 3 },
    totalMin: 30,
  });

  await store.put('dayLogs', {
    id: '2026-12-27',
    minLineDone: true,
    lightMode: false,
    hidden: [],
    deferred: [],
    completedToday: [],
  });

  const customPack = {
    packId: 'custom-rt',
    version: '1.0.0',
    title: '往復テストパック',
    examName: '往復試験',
    license: 'MIT',
    author: 'tester',
    subjects: [{ id: 'A', label: 'A' }],
    units: [{ id: 'u1', title: '単元1', subject: 'A', order: 1 }],
  };
  await store.putCustomPack(customPack);

  const beforeSummary = summarizePayloadCounts(store.snapshot());
  const beforeIds = {};
  for (const col of COLLECTIONS) {
    const all = await store.list(col, { includeDeleted: true });
    beforeIds[col] = new Set(all.map((r) => r.id));
  }

  const exportedJson = JSON.stringify(await store.exportAll());

  // Wipe everything including settings & customPack
  await store.clearAllData({ keepSettings: false, keepCustomPack: false });
  assert.equal(store.getCustomPack(), null);
  for (const col of COLLECTIONS) {
    assert.equal((await store.list(col, { includeDeleted: true })).length, 0);
  }

  // Restore via importBackupText(..., 'replace')
  await importBackupText(store, exportedJson, 'replace');

  for (const col of COLLECTIONS) {
    const restoredAll = await store.list(col, { includeDeleted: true });
    assert.deepEqual(
      new Set(restoredAll.map((r) => r.id)),
      beforeIds[col],
      `ID set mismatch for ${col}`
    );
  }

  const afterSummary = summarizePayloadCounts(store.snapshot());
  assert.deepEqual(
    { ...afterSummary, exportedAt: null },
    { ...beforeSummary, exportedAt: null }
  );
  assert.equal(store.getCustomPack()?.packId, 'custom-rt');
});
