import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  collectShellAssets,
  computeExpectedSwManifest,
  parseSwManifest,
  updateSwFile,
} from '../scripts/update-sw.js';
import { isSafeToReload } from '../src/domain/sw.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('P1-7: sw.js SHELL_ASSETS matches all real files under src/ and SHELL_CACHE matches content hash', () => {
  const swSource = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
  const parsed = parseSwManifest(swSource);
  const expected = computeExpectedSwManifest(rootDir);

  assert.match(parsed.cacheName || '', /^shell-[0-9a-f]{10}$/);
  assert.notEqual(parsed.cacheName, 'shell-v1');
  assert.equal(
    parsed.cacheName,
    expected.cacheName,
    'SHELL_CACHE hash in sw.js is stale; run `npm run sw:update`'
  );

  // Every listed asset must exist on disk
  for (const asset of parsed.assets) {
    if (asset === './') {
      assert.ok(fs.existsSync(path.join(rootDir, 'index.html')), 'index.html must exist for ./');
      continue;
    }
    const abs = path.join(rootDir, asset.slice(2));
    assert.ok(fs.existsSync(abs), `SHELL_ASSETS entry does not exist on disk: ${asset}`);
  }

  // Every .js file under src/ must be included in SHELL_ASSETS
  const expectedAssets = collectShellAssets(rootDir);
  assert.deepEqual(
    parsed.assets,
    expectedAssets,
    'SHELL_ASSETS in sw.js does not match workspace files; run `npm run sw:update`'
  );
});

test('P1-7: sw.js uses network-first for index.html and navigation requests with offline cache fallback', async () => {
  const swSource = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
  const listeners = new Map();
  const cacheStore = new Map([['./index.html', { body: 'cached-index', ok: true }]]);

  const fetchCalls = [];
  let fetchBehavior = async (req, opts) => {
    fetchCalls.push({ req, opts });
    return {
      body: 'fresh-network-index',
      ok: true,
      clone() {
        return { body: 'fresh-network-index', ok: true };
      },
    };
  };

  const sandbox = {
    URL,
    Request: class MockRequest {
      constructor(url, init = {}) {
        this.url = url;
        this.cache = init.cache;
      }
    },
    self: {
      location: { origin: 'https://example.test' },
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      skipWaiting() {},
      clients: { claim: async () => {} },
    },
    caches: {
      async open() {
        return {
          async put(key, val) {
            cacheStore.set(key, val);
          },
          async match(key) {
            return cacheStore.get(key) || null;
          },
          async addAll() {},
        };
      },
      async match(key) {
        return cacheStore.get(key) || null;
      },
      async keys() {
        return [];
      },
      async delete() {},
    },
    fetch: (req, opts) => fetchBehavior(req, opts),
  };

  vm.runInNewContext(swSource, sandbox);
  const onFetch = listeners.get('fetch');
  assert.equal(typeof onFetch, 'function');

  // Online navigation -> returns network response with cache: 'no-cache', NOT stale cache
  let responded = null;
  onFetch({
    request: { method: 'GET', mode: 'navigate', url: 'https://example.test/index.html' },
    respondWith(p) {
      responded = p;
    },
  });
  const onlineRes = await responded;
  assert.equal(onlineRes.body, 'fresh-network-index');
  assert.equal(fetchCalls[0]?.opts?.cache, 'no-cache');

  // Offline navigation -> falls back to cached index.html
  fetchBehavior = async () => {
    throw new Error('offline');
  };
  let offlineResponded = null;
  onFetch({
    request: { method: 'GET', mode: 'navigate', url: 'https://example.test/' },
    respondWith(p) {
      offlineResponded = p;
    },
  });
  const offlineRes = await offlineResponded;
  assert.equal(offlineRes.body, 'fresh-network-index');
});

test('Brief 10 (B-1): sw.js install precaches with cache:reload and message handles GET_VERSION', async () => {
  const swSource = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
  const parsed = parseSwManifest(swSource);
  assert.match(swSource, /cache:\s*['"]reload['"]/);
  assert.equal(updateSwFile(rootDir, { checkOnly: true }).changed, false);

  const listeners = new Map();
  let addedRequests = null;
  let skipWaitingCalled = false;

  const sandbox = {
    URL,
    Request: class MockRequest {
      constructor(url, init = {}) {
        this.url = url;
        this.cache = init.cache;
      }
    },
    self: {
      location: { origin: 'https://example.test' },
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      skipWaiting() {
        skipWaitingCalled = true;
      },
      clients: { claim: async () => {} },
    },
    caches: {
      async open(name) {
        assert.equal(name, parsed.cacheName);
        return {
          async addAll(reqs) {
            addedRequests = reqs;
          },
        };
      },
    },
    fetch: async () => ({ ok: true }),
  };

  vm.runInNewContext(swSource, sandbox);

  // Verify install passes Request(u, { cache: 'reload' }) for every shell asset
  const onInstall = listeners.get('install');
  assert.equal(typeof onInstall, 'function');
  let installPromise = null;
  onInstall({
    waitUntil(p) {
      installPromise = p;
    },
  });
  await installPromise;
  assert.ok(Array.isArray(addedRequests));
  assert.equal(addedRequests.length, parsed.assets.length);
  for (let i = 0; i < parsed.assets.length; i += 1) {
    assert.equal(addedRequests[i].url, parsed.assets[i]);
    assert.equal(addedRequests[i].cache, 'reload');
  }

  // Verify message handler responds to GET_VERSION via port and source, and SKIP_WAITING works
  const onMessage = listeners.get('message');
  assert.equal(typeof onMessage, 'function');

  let portReply = null;
  onMessage({
    data: { type: 'GET_VERSION' },
    ports: [{ postMessage(msg) { portReply = msg; } }],
  });
  assert.equal(portReply?.type, 'VERSION');
  assert.equal(portReply?.version, parsed.cacheName);

  let sourceReply = null;
  onMessage({
    data: { type: 'GET_VERSION' },
    ports: [],
    source: { postMessage(msg) { sourceReply = msg; } },
  });
  assert.equal(sourceReply?.type, 'VERSION');
  assert.equal(sourceReply?.version, parsed.cacheName);

  onMessage({ data: { type: 'SKIP_WAITING' } });
  assert.equal(skipWaitingCalled, true);
});

test('Brief 10 (B-2/B-4): isSafeToReload returns true only when not in /session, no activeSession, and no open dialog', () => {
  // All three conditions satisfied -> true
  for (const route of ['/today', '/plan', '/map', '/record', '/settings']) {
    assert.equal(
      isSafeToReload({ currentRoute: route, activeSession: null, hasOpenDialog: false }),
      true
    );
  }

  // Condition 1 violated: on /session -> false
  assert.equal(
    isSafeToReload({ currentRoute: '/session', activeSession: null, hasOpenDialog: false }),
    false
  );

  // Condition 2 violated: activeSession exists (even if minimized on /today) -> false
  assert.equal(
    isSafeToReload({
      currentRoute: '/today',
      activeSession: { id: 's_1', trackId: 'exam' },
      hasOpenDialog: false,
    }),
    false
  );

  // Condition 3 violated: a <dialog open> is currently open -> false
  assert.equal(
    isSafeToReload({ currentRoute: '/map', activeSession: null, hasOpenDialog: true }),
    false
  );

  // Multiple conditions violated -> false
  assert.equal(
    isSafeToReload({
      currentRoute: '/session',
      activeSession: { id: 's_2' },
      hasOpenDialog: true,
    }),
    false
  );
});
