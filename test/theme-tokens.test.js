import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cssPath = path.join(rootDir, 'assets/app.css');

function parseCustomProps(blockBody) {
  const props = new Map();
  const cleaned = blockBody.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const rawDecl of cleaned.split(';')) {
    const decl = rawDecl.trim();
    if (!decl) continue;
    const colonIdx = decl.indexOf(':');
    if (colonIdx === -1) continue;
    const name = decl.slice(0, colonIdx).trim();
    const value = decl.slice(colonIdx + 1).trim().replace(/\s+/g, ' ');
    if (name === 'color-scheme') continue;
    if (name.startsWith('--')) {
      props.set(name, value);
    }
  }
  return props;
}

test('UX §3: OS prefers-color-scheme dark block and [data-theme="dark"] block declare identical custom properties', () => {
  const css = fs.readFileSync(cssPath, 'utf8');

  const mediaMatch = css.match(
    /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)\s*\{([^}]+)\}\s*\}/
  );
  assert.ok(mediaMatch, 'Expected @media (prefers-color-scheme: dark) :root:not([data-theme="light"]) block');

  const manualMatch = css.match(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/);
  assert.ok(manualMatch, 'Expected :root[data-theme="dark"] block');

  const mediaProps = parseCustomProps(mediaMatch[1]);
  const manualProps = parseCustomProps(manualMatch[1]);

  assert.ok(mediaProps.size > 10, 'Dark token block should declare semantic tokens');
  assert.deepEqual(
    Object.fromEntries(mediaProps),
    Object.fromEntries(manualProps),
    'Dark token declarations must match identically between OS-follow and manual dark theme'
  );

  // Verify deprecated low-contrast #303030 heatmap token is gone
  assert.equal(mediaProps.get('--hm-1'), '#666666');
  assert.equal(manualProps.get('--hm-1'), '#666666');
});

test('UX §17: assets/app.css contains zero --ink-muted and zero scale(0.97)', () => {
  const css = fs.readFileSync(cssPath, 'utf8');
  assert.equal(css.includes('--ink-muted'), false, 'Found undefined --ink-muted token in app.css');
  assert.equal(css.includes('scale(0.97)'), false, 'Found deprecated scale(0.97) in app.css');
});

test('Big1 P2-1 & P2-3: shared tokens.css and motion.css match identically across tsuzuku-note and fe-exam-site', () => {
  const feDir = path.resolve(rootDir, '../fe-exam-site');
  if (!fs.existsSync(feDir)) return;
  const noteTokens = fs.readFileSync(path.join(rootDir, 'assets/tokens.css'), 'utf8');
  const feTokens = fs.readFileSync(path.join(feDir, 'tokens.css'), 'utf8');
  assert.equal(noteTokens, feTokens, 'tokens.css must be identical in both repos');

  const noteMotion = fs.readFileSync(path.join(rootDir, 'assets/motion.css'), 'utf8');
  const feMotion = fs.readFileSync(path.join(feDir, 'motion.css'), 'utf8');
  assert.equal(noteMotion, feMotion, 'motion.css must be identical in both repos');
});
