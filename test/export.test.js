import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareExportPackage, runPreparedExport } from '../src/domain/export.js';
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
