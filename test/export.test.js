import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBackupFilename,
  importBackupText,
  prepareExportPackage,
  runPreparedExport,
  summarizePostImportChanges,
  validateExportPayload,
} from '../src/domain/export.js';
import { createLocalAdapter, keyFor } from '../src/store/adapters/local.js';
import { createStore, PRE_IMPORT_BACKUP_TTL_MS } from '../src/store/index.js';
import { CURRENT_SCHEMA_VERSION } from '../src/store/migrate.js';
import { countUnexportedSessions } from '../src/domain/streak.js';
import { createMemoryStorage, createMemoryStore as createSharedMemoryStore } from './helpers/memory-storage.js';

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

test('P1-D, P1-E, P2-7 (Reaudit): post-import change counts, preImportBackup TTL/export/wipe pruning, and quota fallback', async () => {
  const map = new Map();
  let simulateQuotaOnce = false;
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (simulateQuotaOnce && k === keyFor('tasks')) {
        simulateQuotaOnce = false;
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

  await store.put('tasks', {
    id: 't_old',
    trackId: 'assignment',
    title: '古い課題',
    status: 'open',
    updatedAt: '2026-12-20T10:00:00+09:00',
  });

  const payload = {
    meta: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      app: { name: 'つづくノート', version: '0.1.0' },
      exportedAt: '2026-12-27T09:00:00+09:00',
    },
    tasks: [
      {
        id: 't_imp',
        trackId: 'assignment',
        title: '読み込んだ課題',
        status: 'open',
        updatedAt: '2026-12-27T08:00:00+09:00',
      },
    ],
    sessions: [],
    unitProgress: [],
    dayLogs: [],
    todos: [],
  };

  await store.importAll(payload, 'replace');
  const backup = store.getPreImportBackup();
  assert.ok(backup);

  // P1-D: summarizePostImportChanges counts records added/modified strictly after preImportBackup.savedAt
  const afterSavedIso = new Date(Date.parse(backup.savedAt) + 60_000).toISOString();
  await store.put('sessions', {
    id: 's_after_import',
    trackId: 'assignment',
    ref: { type: 'task', id: 't_imp' },
    startedAt: afterSavedIso,
    endedAt: afterSavedIso,
    pausedMs: 0,
    dayKey: '2026-12-27',
    createdAt: afterSavedIso,
    updatedAt: afterSavedIso,
  });
  await store.put('todos', {
    id: 'td_after_import',
    title: '読み込み後のTodo',
    done: false,
    createdAt: afterSavedIso,
    updatedAt: afterSavedIso,
  });
  const changes = summarizePostImportChanges(store.snapshot(), backup.savedAt);
  assert.equal(changes.sessions, 1);
  assert.equal(changes.todos, 1);
  assert.equal(changes.total, 2);

  // P1-D: preImportBackup expires automatically after PRE_IMPORT_BACKUP_TTL_MS (7 days)
  const expiredMs = Date.parse(backup.savedAt) + PRE_IMPORT_BACKUP_TTL_MS + 1000;
  assert.equal(store.getPreImportBackup(expiredMs), null);
  assert.equal(map.has(keyFor('preImportBackup')), false);

  // Re-import to recreate preImportBackup, then verify markExported() drops it (P1-D, P2-7)
  await store.importAll(payload, 'replace');
  assert.ok(store.getPreImportBackup());
  await store.markExported('2026-12-27T12:00:00+09:00');
  assert.equal(store.getPreImportBackup(), null);
  assert.equal(map.has(keyFor('preImportBackup')), false);

  // P1-E: clearAllData() MUST also wipe preImportBackup from storage
  await store.importAll(payload, 'replace');
  assert.ok(map.has(keyFor('preImportBackup')));
  await store.clearAllData({ keepSettings: false, keepCustomPack: false });
  assert.equal(store.getPreImportBackup(), null);
  assert.equal(map.has(keyFor('preImportBackup')), false);

  // P2-7: QuotaExceededError on normal write drops disposable preImportBackup and retries once
  await store.importAll(payload, 'replace');
  assert.ok(map.has(keyFor('preImportBackup')));
  simulateQuotaOnce = true;
  await store.put('tasks', {
    id: 't_quota_rescue',
    trackId: 'assignment',
    title: '容量不足を自動解放で救済',
    status: 'open',
  });
  assert.ok(await store.get('tasks', 't_quota_rescue'));
  assert.equal(map.has(keyFor('preImportBackup')), false);
});

const T0_ISO = '2026-12-27T10:00:00+09:00';
const T0_MS = Date.parse(T0_ISO);

function makeValidPayload(overrides = {}) {
  return {
    meta: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      app: { name: 'つづくノート', version: '0.1.0' },
      exportedAt: T0_ISO,
    },
    tasks: [],
    sessions: [],
    unitProgress: [],
    dayLogs: [],
    todos: [],
    ...overrides,
  };
}

test('DP-01..06: preImportBackup wipe, exact 7-day boundary, init pruning, markExported, activeSession guard, and demo/theme restore', async () => {
  // DP-01: replace -> clearAllData -> backup wiped & restore returns null leaving tasks empty
  {
    const { store, storage } = createSharedMemoryStore();
    await store.init();
    await store.put('tasks', { id: 't_1', trackId: 'assignment', title: '前課題', status: 'open' });
    await store.importAll(
      makeValidPayload({ tasks: [{ id: 't_2', trackId: 'assignment', title: '後課題', status: 'open' }] }),
      'replace'
    );
    assert.ok(storage.raw.has(keyFor('preImportBackup')));
    await store.clearAllData({ keepSettings: false, keepCustomPack: false });
    assert.equal(storage.raw.has(keyFor('preImportBackup')), false);
    assert.equal(store.getPreImportBackup(), null);
    assert.equal(await store.restorePreImportBackup(), null);
    assert.deepEqual(await store.list('tasks'), []);
  }

  // DP-02: exact 7-day TTL boundary (-1ms, exact, +1ms)
  {
    const { store, storage } = createSharedMemoryStore();
    await store.init();
    storage.raw.set(
      keyFor('preImportBackup'),
      JSON.stringify({ savedAt: T0_ISO, mode: 'replace', tasks: [] })
    );
    assert.ok(store.getPreImportBackup(T0_MS + PRE_IMPORT_BACKUP_TTL_MS - 1));
    assert.ok(store.getPreImportBackup(T0_MS + PRE_IMPORT_BACKUP_TTL_MS));
    assert.equal(store.getPreImportBackup(T0_MS + PRE_IMPORT_BACKUP_TTL_MS + 1), null);
    assert.equal(storage.raw.has(keyFor('preImportBackup')), false);
  }

  // DP-03: init() prunes 8-day-old backup and keeps 6-day-old backup
  {
    const nowMs = Date.now();
    const eightDaysAgo = new Date(nowMs - 8 * 24 * 60 * 60 * 1000).toISOString();
    const sixDaysAgo = new Date(nowMs - 6 * 24 * 60 * 60 * 1000).toISOString();

    const sOldStorage = createMemoryStorage();
    sOldStorage.raw.set(keyFor('preImportBackup'), JSON.stringify({ savedAt: eightDaysAgo, tasks: [] }));
    const { store: sOld } = createSharedMemoryStore({ storage: sOldStorage });
    await sOld.init();
    assert.equal(sOldStorage.raw.has(keyFor('preImportBackup')), false);

    const sFreshStorage = createMemoryStorage();
    sFreshStorage.raw.set(keyFor('preImportBackup'), JSON.stringify({ savedAt: sixDaysAgo, tasks: [] }));
    const { store: sFresh } = createSharedMemoryStore({ storage: sFreshStorage });
    await sFresh.init();
    assert.equal(sFreshStorage.raw.has(keyFor('preImportBackup')), true);
  }

  // DP-04: markExported drops backup & sets lastExportAt; safe when no backup exists
  {
    const { store, storage } = createSharedMemoryStore();
    await store.init();
    storage.raw.set(keyFor('preImportBackup'), JSON.stringify({ savedAt: T0_ISO, tasks: [] }));
    await store.markExported(T0_ISO);
    assert.equal(storage.raw.has(keyFor('preImportBackup')), false);
    assert.equal((await store.getSettings()).lastExportAt, T0_ISO);
    // Calling again without backup does not throw
    await store.markExported(T0_ISO);
    assert.equal((await store.getSettings()).lastExportAt, T0_ISO);
  }

  // DP-05: restorePreImportBackup rejects while activeSession is running without mutating data
  {
    const { store, storage } = createSharedMemoryStore();
    await store.init();
    await store.put('tasks', { id: 't_before', trackId: 'assignment', title: '前', status: 'open' });
    await store.importAll(
      makeValidPayload({ tasks: [{ id: 't_after', trackId: 'assignment', title: '後', status: 'open' }] }),
      'replace'
    );
    await store.setActiveSession({ id: 's_act', trackId: 'exam', startedAtMs: T0_MS });
    await assert.rejects(() => store.restorePreImportBackup(), /計測中/);
    assert.deepEqual((await store.list('tasks')).map((t) => t.id), ['t_after']);
    assert.equal(storage.raw.has(keyFor('preImportBackup')), true);
  }

  // DP-06: replace over demoMode:true + theme:'light' restores demoMode, demoCleared, theme on undo
  {
    const { store } = createSharedMemoryStore();
    await store.init();
    await store.putMeta({ demoMode: true, demoCleared: false });
    await store.putSettings({ theme: 'light' });
    await store.importAll(makeValidPayload({ settings: { theme: 'dark' } }), 'replace');
    assert.equal((await store.getSettings()).theme, 'dark');
    assert.equal((await store.getMeta()).demoMode, false);

    await store.restorePreImportBackup();
    assert.equal((await store.getMeta()).demoMode, true);
    assert.equal((await store.getMeta()).demoCleared, false);
    assert.equal((await store.getSettings()).theme, 'light');
  }
});

test(
  'DP-13: replace failing midway on unitProgress quota error should remain atomic or fully restorable',
  { todo: '既知バグ: 置換読み込み途中のQuotaExceededErrorで部分反映になる（設計書§11）' },
  async () => {
    const { store, storage } = createSharedMemoryStore();
    await store.init();
    await store.put('tasks', { id: 't_orig', trackId: 'assignment', title: '元', status: 'open' });
    storage.failOn(keyFor('unitProgress'), { times: 2 });
    await assert.rejects(() => store.importAll(makeValidPayload({ tasks: [{ id: 't_new', trackId: 'assignment', title: '新', status: 'open' }] }), 'replace'));
    assert.deepEqual((await store.list('tasks')).map((t) => t.id), ['t_orig']);
  }
);

test('DP-16: invalid payloads in importBackupText(replace) reject without mutating raw storage', async () => {
  const { store, storage } = createSharedMemoryStore();
  await store.init();
  await store.put('tasks', { id: 't_safe', trackId: 'assignment', title: '守る課題', status: 'open' });
  const beforeEntries = Array.from(storage.raw.entries());

  const badInputs = [
    '{broken json',
    JSON.stringify(
      makeValidPayload({
        customPack: {
          packId: 'bad',
          version: '1.0.0',
          title: 'Bad',
          examName: 'Bad',
          license: 'MIT',
          author: 'x',
          subjects: [{ id: 'A', label: 'A' }],
          units: [{ id: 'u1', title: 'U', links: [{ type: 'guide', label: 'G', href: 'javascript:alert(1)' }] }],
        },
      })
    ),
    JSON.stringify({ meta: { schemaVersion: 1.5, app: { name: 'つづくノート' } }, tasks: [] }),
    JSON.stringify({ meta: { schemaVersion: '2', app: { name: 'つづくノート' } }, tasks: [] }),
    JSON.stringify([]),
  ];

  for (const input of badInputs) {
    await assert.rejects(() => importBackupText(store, input, 'replace'));
  }
  assert.deepEqual(Array.from(storage.raw.entries()), beforeEntries);
});

test('IE-02: session saved after prepareExportPackage remains unexported after share completes', async () => {
  await withMockedGlobals(
    {
      navigator: {
        canShare: () => true,
        share: () => Promise.resolve(),
      },
    },
    async () => {
      const { store } = createSharedMemoryStore();
      await store.init();
      const pkg = prepareExportPackage(store, new Date(T0_ISO));

      const afterIso = new Date(T0_MS + 60_000).toISOString();
      await store.put('sessions', {
        id: 's_after_prep',
        trackId: 'exam',
        dayKey: '2026-12-27',
        startedAt: afterIso,
        endedAt: afterIso,
        createdAt: afterIso,
        updatedAt: afterIso,
        pausedMs: 0,
      });

      const res = await runPreparedExport(store, pkg);
      assert.equal(res.method, 'share');
      assert.equal(pkg.payload.sessions.length, 0);
      const snap = store.snapshot();
      assert.equal(countUnexportedSessions(snap.sessions, snap.settings.lastExportAt), 1);
    }
  );
});

test('IE-03: export fallback handles sync share TypeError, non-iOS canShare=false, iOS without clipboard/document, and missing share', async () => {
  const createFakeDocument = () => {
    let clicked = false;
    return {
      get clicked() {
        return clicked;
      },
      createElement() {
        return {
          click() {
            clicked = true;
          },
          remove() {},
          setAttribute() {},
          select() {},
          style: {},
        };
      },
      body: {
        appendChild() {},
      },
      execCommand: () => false,
    };
  };

  // (a) share throws sync TypeError -> falls back to download and marks exported
  {
    const doc = createFakeDocument();
    await withMockedGlobals(
      {
        navigator: {
          userAgent: 'Mozilla/5.0 (Macintosh)',
          canShare: () => true,
          share: () => {
            throw new TypeError('not allowed');
          },
        },
        document: doc,
        URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
      },
      async () => {
        const { store } = createSharedMemoryStore();
        await store.init();
        const pkg = prepareExportPackage(store, new Date(T0_ISO));
        const res = await runPreparedExport(store, pkg);
        assert.equal(res.method, 'download');
        assert.equal(doc.clicked, true);
        assert.equal((await store.getSettings()).lastExportAt, pkg.exportedAt);
      }
    );
  }

  // (b) canShare=false on non-iOS -> falls back to download
  {
    const doc = createFakeDocument();
    await withMockedGlobals(
      {
        navigator: {
          userAgent: 'Mozilla/5.0 (Linux)',
          canShare: () => false,
          share: () => Promise.resolve(),
        },
        document: doc,
        URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
      },
      async () => {
        const { store } = createSharedMemoryStore();
        await store.init();
        const pkg = prepareExportPackage(store, new Date(T0_ISO));
        const res = await runPreparedExport(store, pkg);
        assert.equal(res.method, 'download');
        assert.equal((await store.getSettings()).lastExportAt, pkg.exportedAt);
      }
    );
  }

  // (c) iOS with neither clipboard nor document -> fails cleanly without marking exported
  await withMockedGlobals(
    {
      navigator: {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
      },
      document: undefined,
    },
    async () => {
      const { store } = createSharedMemoryStore();
      await store.init();
      const pkg = prepareExportPackage(store, new Date(T0_ISO));
      const res = await runPreparedExport(store, pkg);
      assert.equal(res.method, 'failed');
      assert.equal((await store.getSettings()).lastExportAt, null);
    }
  );

  // (d) no navigator.share on desktop -> falls back to download
  {
    const doc = createFakeDocument();
    await withMockedGlobals(
      {
        navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)' },
        document: doc,
        URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
      },
      async () => {
        const { store } = createSharedMemoryStore();
        await store.init();
        const pkg = prepareExportPackage(store, new Date(T0_ISO));
        const res = await runPreparedExport(store, pkg);
        assert.equal(res.method, 'download');
        assert.equal((await store.getSettings()).lastExportAt, pkg.exportedAt);
      }
    );
  }
});

test('IE-04: exportAll and prepareExportPackage exclude activeSession and preImportBackup', async () => {
  const { store, storage } = createSharedMemoryStore();
  await store.init();
  await store.setActiveSession({ id: 's_running', trackId: 'exam', startedAtMs: T0_MS });
  storage.raw.set(keyFor('preImportBackup'), JSON.stringify({ savedAt: T0_ISO, tasks: [] }));

  const exported = await store.exportAll();
  assert.equal('activeSession' in exported, false);
  assert.equal('preImportBackup' in exported, false);

  const pkg = prepareExportPackage(store, new Date(T0_ISO));
  assert.equal('activeSession' in pkg.payload, false);
  assert.equal('preImportBackup' in pkg.payload, false);
});
