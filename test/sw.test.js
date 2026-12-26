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
} from '../scripts/update-sw.js';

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

  let fetchBehavior = async () => ({
    body: 'fresh-network-index',
    ok: true,
    clone() {
      return { body: 'fresh-network-index', ok: true };
    },
  });

  const sandbox = {
    URL,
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
    fetch: (req) => fetchBehavior(req),
  };

  vm.runInNewContext(swSource, sandbox);
  const onFetch = listeners.get('fetch');
  assert.equal(typeof onFetch, 'function');

  // Online navigation -> returns network response, NOT stale cache
  let responded = null;
  onFetch({
    request: { method: 'GET', mode: 'navigate', url: 'https://example.test/index.html' },
    respondWith(p) {
      responded = p;
    },
  });
  const onlineRes = await responded;
  assert.equal(onlineRes.body, 'fresh-network-index');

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
