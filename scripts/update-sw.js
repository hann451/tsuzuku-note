import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STATIC_ROOT_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/app.css',
  './assets/icons.svg',
];

const START_MARKER = '// <sw-precache-start>';
const END_MARKER = '// <sw-precache-end>';

function walkFiles(dir, predicate) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, predicate));
    } else if (entry.isFile() && predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

function toRelAssetPath(rootDir, absFile) {
  const rel = path.relative(rootDir, absFile).split(path.sep).join('/');
  return `./${rel}`;
}

/**
 * Collect the canonical sorted list of shell assets to precache in sw.js.
 */
export function collectShellAssets(rootDir) {
  const iconFiles = walkFiles(path.join(rootDir, 'icons'), (f) => f.endsWith('.png'))
    .map((f) => toRelAssetPath(rootDir, f))
    .sort();

  const srcJsFiles = walkFiles(path.join(rootDir, 'src'), (f) => f.endsWith('.js'))
    .map((f) => toRelAssetPath(rootDir, f))
    .sort();

  return [...STATIC_ROOT_ASSETS, ...iconFiles, ...srcJsFiles];
}

/**
 * Compute a deterministic content hash (10 hex chars of SHA-256) from all shell asset files.
 */
export function computeShellHash(rootDir, assets = collectShellAssets(rootDir)) {
  const hash = crypto.createHash('sha256');
  for (const asset of assets) {
    if (asset === './') continue;
    const abs = path.join(rootDir, asset.slice(2));
    hash.update(asset);
    hash.update('\0');
    hash.update(fs.readFileSync(abs));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 10);
}

/**
 * Compute expected { cacheName, assets } for sw.js.
 */
export function computeExpectedSwManifest(rootDir) {
  const assets = collectShellAssets(rootDir);
  const shortHash = computeShellHash(rootDir, assets);
  return {
    cacheName: `shell-${shortHash}`,
    assets,
  };
}

/**
 * Parse SHELL_CACHE and SHELL_ASSETS from sw.js source text.
 */
export function parseSwManifest(swSource) {
  const cacheMatch = swSource.match(/const\s+SHELL_CACHE\s*=\s*['"]([^'"]+)['"]\s*;/);
  const assetsMatch = swSource.match(/const\s+SHELL_ASSETS\s*=\s*\[([\s\S]*?)\]\s*;/);
  const assets = [];
  if (assetsMatch) {
    const itemRegex = /['"]([^'"]+)['"]/g;
    let m;
    while ((m = itemRegex.exec(assetsMatch[1])) !== null) {
      assets.push(m[1]);
    }
  }
  return {
    cacheName: cacheMatch ? cacheMatch[1] : null,
    assets,
  };
}

/**
 * Update sw.js precache block with freshly computed content hash and asset list.
 */
export function updateSwFile(rootDir, { checkOnly = false } = {}) {
  const swPath = path.join(rootDir, 'sw.js');
  const current = fs.readFileSync(swPath, 'utf8');
  const { cacheName, assets } = computeExpectedSwManifest(rootDir);

  const startIdx = current.indexOf(START_MARKER);
  const endIdx = current.indexOf(END_MARKER);
  if (startIdx < 0 || endIdx < 0 || endIdx <= startIdx) {
    throw new Error(`Missing ${START_MARKER} / ${END_MARKER} markers in sw.js`);
  }

  const assetLines = assets.map((a) => `  '${a}',`).join('\n');
  const generatedBlock = `${START_MARKER}\nconst SHELL_CACHE = '${cacheName}';\nconst CONTENT_CACHE = 'content-v1';\n\nconst SHELL_ASSETS = [\n${assetLines}\n];\n${END_MARKER}`;

  const next =
    current.slice(0, startIdx) +
    generatedBlock +
    current.slice(endIdx + END_MARKER.length);

  const changed = next !== current;
  if (!checkOnly && changed) {
    fs.writeFileSync(swPath, next, 'utf8');
  }
  return { cacheName, assets, changed };
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCli) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const checkOnly = process.argv.includes('--check');
  const res = updateSwFile(rootDir, { checkOnly });
  if (checkOnly && res.changed) {
    console.error(`sw.js is out of date. Expected ${res.cacheName} with ${res.assets.length} assets. Run: npm run sw:update`);
    process.exit(1);
  }
  console.log(`sw.js ${checkOnly ? 'verified' : 'updated'}: ${res.cacheName} (${res.assets.length} assets)`);
}
