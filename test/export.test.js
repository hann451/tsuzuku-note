import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBackupFilename,
  importBackupText,
  prepareExportPackage,
  runPreparedExport,
  validateExportPayload,
} from '../src/domain/export.js';
import { createLocalAdapter, keyFor } from '../src/store/adapters/local.js';
import { createStore } from '../src/store/index.js';
import { CURRENT_SCHEMA_VERSION } from '../src/store/migrate.js';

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

function withMockedGlobals(overrides, fn) {
  const saved = {};
  for (const [key, val] of Object.entries(overrides)) {
    saved[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {
      value: val,
      configurable: true,
      writable: true,
    });
  }
  const restore = () => {
    for (const [key, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  };
  return Promise.resolve()
    .then(fn)
    .finally(restore);
}

test('P1-5: store.exportAll() does NOT prematurely record lastExportAt', async () => {
  const store = createMemoryStore();
  await store.init();
  assert.equal((await store.getSettings()).lastExportAt, null);

  const payload = await store.exportAll();
  assert.ok(payload.meta.exportedAt);
  assert.equal((await store.getSettings()).lastExportAt, null);
});

test('P1-5: runPreparedExport records lastExportAt ONLY on success, never on AbortError or failure', async () => {
  // 1. AbortError (user cancels share sheet) -> lastExportAt stays null
  await withMockedGlobals(
    {
      navigator: {
        canShare: () => true,
        share: () => {
          const err = new Error('User cancelled');
          err.name = 'AbortError';
          return Promise.reject(err);
        },
      },
    },
    async () => {
      const store = createMemoryStore();
      await store.init();
      const pkg = prepareExportPackage(store, new Date('2026-12-26T10:00:00+09:00'));
      const res = await runPreparedExport(store, pkg);
      assert.equal(res.method, 'cancelled');
      assert.equal((await store.getSettings()).lastExportAt, null);
    }
  );

  // 2. NotAllowedError with no clipboard/download fallback -> fails cleanly, lastExportAt stays null
  await withMockedGlobals(
    {
      navigator: {
        canShare: () => true,
        share: () => {
          const err = new Error('Not allowed');
          err.name = 'NotAllowedError';
          return Promise.reject(err);
        },
      },
    },
    async () => {
      const store = createMemoryStore();
      await store.init();
      const pkg = prepareExportPackage(store, new Date('2026-12-26T10:00:00+09:00'));
      const res = await runPreparedExport(store, pkg);
      assert.equal(res.method, 'failed');
      assert.equal((await store.getSettings()).lastExportAt, null);
    }
  );

  // 3. share resolves -> records lastExportAt
  await withMockedGlobals(
    {
      navigator: {
        canShare: () => true,
        share: () => Promise.resolve(),
      },
    },
    async () => {
      const store = createMemoryStore();
      await store.init();
      const pkg = prepareExportPackage(store, new Date('2026-12-26T10:00:00+09:00'));
      const res = await runPreparedExport(store, pkg);
      assert.equal(res.method, 'share');
      assert.equal((await store.getSettings()).lastExportAt, pkg.exportedAt);
    }
  );
});

test('P0-1 (Audit): strict backup validation, activeSession replace block, and 1-gen preImportBackup undo', async () => {
  // 1. Strict validation rejects bare {"tasks":[]}, wrong app name, missing/future schemaVersion
  assert.throws(() => validateExportPayload({ tasks: [] }), /meta/);
  assert.throws(
    () => validateExportPayload({ meta: { schemaVersion: 2, app: { name: '別アプリ' } }, tasks: [] }),
    /つづくノート/
  );
  assert.throws(
    () => validateExportPayload({ meta: { app: { name: 'つづくノート' } }, tasks: [] }),
    /schemaVersion/
  );
  assert.throws(
    () =>
      validateExportPayload({
        meta: { schemaVersion: CURRENT_SCHEMA_VERSION + 1, app: { name: 'つづくノート' } },
        tasks: [],
      }),
    /新しい版/
  );

  // 2. Valid backup passes validation and backup filename uses tsuzuku-note-backup-
  assert.equal(
    buildBackupFilename(new Date(2026, 11, 27, 10, 0, 0), 4),
    'tsuzuku-note-backup-2026-12-27.json'
  );

  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  const store = createStore(createLocalAdapter({ storage }));
  await store.init();

  await store.put('tasks', {
    id: 't_before',
    trackId: 'assignment',
    title: '元の課題',
    status: 'open',
  });
  const customPack = {
    packId: 'custom-1',
    version: '1.0.0',
    title: 'カスタムパック',
    examName: 'カスタム試験',
    license: 'MIT',
    author: 'me',
    subjects: [{ id: 'A', label: 'A' }],
    units: [],
  };
  await store.putCustomPack(customPack);

  // P1-6: exportAll includes customPack
  const exportedBefore = await store.exportAll();
  assert.equal(exportedBefore.customPack?.packId, 'custom-1');

  const incomingPayload = {
    meta: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      app: { name: 'つづくノート', version: '0.1.0' },
      exportedAt: '2026-12-27T10:00:00+09:00',
    },
    tasks: [{ id: 't_new', trackId: 'assignment', title: '新課題', status: 'open' }],
    sessions: [],
    unitProgress: [],
    dayLogs: [],
    todos: [],
    settings: { theme: 'dark' },
  };

  // 3. Replace is blocked while activeSession is running
  await store.setActiveSession({ id: 's_running', trackId: 'exam', startedAtMs: Date.now() });
  await assert.rejects(
    () => importBackupText(store, JSON.stringify(incomingPayload), 'replace'),
    /計測中/
  );
  await store.clearActiveSession();

  // 4. Replace saves sp:v1:local:preImportBackup and restorePreImportBackup reverts cleanly
  await importBackupText(store, JSON.stringify(incomingPayload), 'replace');
  assert.deepEqual((await store.list('tasks')).map((t) => t.id), ['t_new']);
  assert.equal(store.getCustomPack(), null);
  assert.ok(map.has(keyFor('preImportBackup')));
  assert.ok(store.getPreImportBackup());

  await store.restorePreImportBackup();
  assert.deepEqual((await store.list('tasks')).map((t) => t.id), ['t_before']);
  assert.equal(store.getCustomPack()?.packId, 'custom-1');
  assert.equal(store.getPreImportBackup(), null);
});

test('P1-3 (Audit): clipboard-only export fallback does NOT mark lastExportAt', async () => {
  await withMockedGlobals(
    {
      navigator: {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
        clipboard: {
          writeText: async () => {},
        },
      },
    },
    async () => {
      const store = createMemoryStore();
      await store.init();
      const pkg = prepareExportPackage(store, new Date('2026-12-27T10:00:00+09:00'));
      const res = await runPreparedExport(store, pkg);
      assert.equal(res.method, 'clipboard');
      assert.equal(res.downloaded, false);
      assert.equal(
        (await store.getSettings()).lastExportAt,
        null,
        'Clipboard copy alone must NOT clear backup warning / set lastExportAt'
      );
    }
  );
});
