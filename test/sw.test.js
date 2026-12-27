import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  collectContentAssets,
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
  assert.match(parsed.contentCacheName || '', /^content-[0-9a-f]{10}$/);
  assert.notEqual(parsed.contentCacheName, 'content-v1');
  assert.equal(
    parsed.contentCacheName,
    expected.contentCacheName,
    'CONTENT_CACHE hash in sw.js is stale; run `npm run sw:update`'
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

  // Every .js file under src/ must be included in SHELL_ASSETS, and bundled packs in CONTENT_ASSETS
  const expectedAssets = collectShellAssets(rootDir);
  assert.deepEqual(
    parsed.assets,
    expectedAssets,
    'SHELL_ASSETS in sw.js does not match workspace files; run `npm run sw:update`'
  );
  const expectedContentAssets = collectContentAssets(rootDir);
  assert.deepEqual(
    parsed.contentAssets,
    expectedContentAssets,
    'CONTENT_ASSETS in sw.js does not match content/packs/*.json; run `npm run sw:update`'
  );
  assert.ok(parsed.contentAssets.includes('./content/packs/fe-sample.json'));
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
  const addedByCache = new Map();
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
        assert.ok(
          name === parsed.cacheName || name === parsed.contentCacheName,
          `Unexpected cache: ${name}`
        );
        return {
          async addAll(reqs) {
            addedByCache.set(name, reqs);
          },
        };
      },
    },
    fetch: async () => ({ ok: true }),
  };

  vm.runInNewContext(swSource, sandbox);

  // Verify install passes Request(u, { cache: 'reload' }) for every shell & content pack asset (P1-10)
  const onInstall = listeners.get('install');
  assert.equal(typeof onInstall, 'function');
  let installPromise = null;
  onInstall({
    waitUntil(p) {
      installPromise = p;
    },
  });
  await installPromise;
  const addedRequests = addedByCache.get(parsed.cacheName);
  assert.ok(Array.isArray(addedRequests));
  assert.equal(addedRequests.length, parsed.assets.length);
  for (let i = 0; i < parsed.assets.length; i += 1) {
    assert.equal(addedRequests[i].url, parsed.assets[i]);
    assert.equal(addedRequests[i].cache, 'reload');
  }
  const addedContent = addedByCache.get(parsed.contentCacheName);
  assert.ok(addedContent && typeof addedContent.length === 'number');
  assert.deepEqual(
    Array.from(addedContent, (r) => [r.url, r.cache]),
    parsed.contentAssets.map((u) => [u, 'reload'])
  );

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

test('P1-10 (Audit): sw.js serves precached fe-sample.json when offline immediately after install', async () => {
  const swSource = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
  const parsed = parseSwManifest(swSource);
  const listeners = new Map();
  const contentCache = new Map();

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
      async open(name) {
        return {
          async addAll(reqs) {
            if (name === parsed.contentCacheName) {
              for (const r of reqs) {
                const fullUrl = new URL(r.url, 'https://example.test/').href;
                contentCache.set(fullUrl, { body: 'precached-pack', ok: true });
              }
            }
          },
          async match(req) {
            return contentCache.get(req.url) || null;
          },
          async put(req, res) {
            contentCache.set(req.url, res);
          },
        };
      },
      async match() {
        return null;
      },
    },
    fetch: async () => {
      throw new Error('airplane-mode-offline');
    },
  };

  vm.runInNewContext(swSource, sandbox);

  // Install precaches pack
  let installP = null;
  listeners.get('install')({ waitUntil: (p) => { installP = p; } });
  await installP;

  // Immediately go offline and fetch fe-sample.json -> served from content-v1 precache
  let fetchP = null;
  listeners.get('fetch')({
    request: {
      method: 'GET',
      mode: 'cors',
      url: 'https://example.test/content/packs/fe-sample.json',
    },
    respondWith: (p) => { fetchP = p; },
  });
  const res = await fetchP;
  assert.equal(res?.body, 'precached-pack');
});

test('SW-01: activate deletes stale caches while keeping current SHELL_CACHE and CONTENT_CACHE, then calls clients.claim', async () => {
  const swSource = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
  const parsed = parseSwManifest(swSource);
  const listeners = new Map();
  const events = [];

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
      clients: {
        async claim() {
          events.push('claim');
        },
      },
    },
    caches: {
      async keys() {
        return ['shell-old', parsed.cacheName, parsed.contentCacheName, 'misc'];
      },
      async delete(name) {
        events.push(`delete:${name}`);
        return true;
      },
    },
    fetch: async () => ({ ok: true }),
  };

  vm.runInNewContext(swSource, sandbox);
  let activateP = null;
  listeners.get('activate')({ waitUntil: (p) => { activateP = p; } });
  await activateP;

  assert.deepEqual(events.slice(0, 2).sort(), ['delete:misc', 'delete:shell-old']);
  assert.equal(events[events.length - 1], 'claim');
});

test('SW-02 & SW-03: pure offline navigation serves cached-index; cross-origin GET and same-origin POST are ignored', async () => {
  const swSource = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
  const listeners = new Map();
  const cacheStore = new Map([['./index.html', { body: 'cached-index', ok: true }]]);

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
          async match(key) {
            return cacheStore.get(key) || null;
          },
          async put(key, val) {
            cacheStore.set(key, val);
          },
        };
      },
      async match(key) {
        return cacheStore.get(key) || null;
      },
    },
    fetch: async () => {
      throw new Error('offline');
    },
  };

  vm.runInNewContext(swSource, sandbox);
  const onFetch = listeners.get('fetch');

  // SW-02: offline from the start returns cached-index
  let navP = null;
  onFetch({
    request: { method: 'GET', mode: 'navigate', url: 'https://example.test/' },
    respondWith(p) {
      navP = p;
    },
  });
  const navRes = await navP;
  assert.equal(navRes.body, 'cached-index');

  // SW-03: cross-origin GET & same-origin POST must NOT call respondWith
  let crossCalled = false;
  onFetch({
    request: { method: 'GET', mode: 'cors', url: 'https://other.example/data.json' },
    respondWith() {
      crossCalled = true;
    },
  });
  assert.equal(crossCalled, false);

  let postCalled = false;
  onFetch({
    request: { method: 'POST', mode: 'same-origin', url: 'https://example.test/api' },
    respondWith() {
      postCalled = true;
    },
  });
  assert.equal(postCalled, false);
});

test('SW-05: every local asset referenced by index.html is listed in SHELL_ASSETS', () => {
  const swSource = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
  const parsed = parseSwManifest(swSource);
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const refs = Array.from(html.matchAll(/(?:href|src)="(\.\/[^"]+)"/g), (m) => m[1]);
  assert.ok(refs.length > 0);
  for (const ref of refs) {
    assert.ok(parsed.assets.includes(ref), `index.html asset missing from SHELL_ASSETS: ${ref}`);
  }
});

test('SW-06 & SW-07: updateSwFile detects new .js file, css edit, and pack JSON edit in temp copy', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-sw-test-'));
  try {
    // Copy minimal files needed by updateSwFile
    const copyFile = (rel) => {
      const dst = path.join(tmpDir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(rootDir, rel), dst);
    };
    const copyDir = (rel) => {
      fs.cpSync(path.join(rootDir, rel), path.join(tmpDir, rel), { recursive: true });
    };
    copyFile('index.html');
    copyFile('manifest.webmanifest');
    copyFile('sw.js');
    copyDir('assets');
    copyDir('icons');
    copyDir('src');
    copyDir('content');

    // Normalize sw.js in tmpDir first
    updateSwFile(tmpDir);
    assert.equal(updateSwFile(tmpDir, { checkOnly: true }).changed, false);

    // SW-07a: adding a new .js under src/ triggers changed:true
    fs.writeFileSync(path.join(tmpDir, 'src/tmp-extra.js'), 'export const x = 1;\n');
    const afterAddJs = updateSwFile(tmpDir, { checkOnly: true });
    assert.equal(afterAddJs.changed, true);
    updateSwFile(tmpDir);
    const hashBeforeCss = parseSwManifest(fs.readFileSync(path.join(tmpDir, 'sw.js'), 'utf8')).cacheName;

    // SW-07b: changing 1 char in assets/app.css changes SHELL_CACHE hash
    fs.appendFileSync(path.join(tmpDir, 'assets/app.css'), '\n/* x */\n');
    const afterCss = updateSwFile(tmpDir, { checkOnly: true });
    assert.equal(afterCss.changed, true);
    assert.notEqual(afterCss.cacheName, hashBeforeCss);
    updateSwFile(tmpDir);

    // SW-06: changing pack JSON changes CONTENT_CACHE hash
    const hashBeforePack = parseSwManifest(fs.readFileSync(path.join(tmpDir, 'sw.js'), 'utf8')).contentCacheName;
    const packPath = path.join(tmpDir, 'content/packs/fe-sample.json');
    fs.appendFileSync(packPath, ' ');
    const afterPack = updateSwFile(tmpDir, { checkOnly: true });
    assert.equal(afterPack.changed, true);
    assert.notEqual(afterPack.contentCacheName, hashBeforePack);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
