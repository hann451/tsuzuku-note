#!/usr/bin/env node
/**
 * Check user-facing copy in tsuzuku-note and fe-exam-site for forbidden guarantee phrases
 * (claude-pass.out.md §3 & 便5):
 *   - 絶対 (excluding technical term 絶対パス)
 *   - 必ず受かる
 *   - 合格保証
 *   - 合格率◯%
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const noteDir = path.resolve(__dirname, '..');
const siteDir = path.resolve(noteDir, '../fe-exam-site');

const FORBIDDEN_PATTERNS = [
  { name: '絶対', re: /絶対(?!パス|値|にない)/g },
  { name: '必ず受かる', re: /必ず受かる/g },
  { name: '合格保証', re: /合格保証/g },
  { name: '合格率%', re: /合格率\s*[0-9０-９]+(?:\.[0-9０-９]+)?\s*[%％]/g },
];

function walkFiles(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'legacy') continue;
      out.push(...walkFiles(full, exts));
    } else if (entry.isFile() && exts.some((e) => full.endsWith(e))) {
      out.push(full);
    }
  }
  return out;
}

const targets = [
  ...walkFiles(path.join(noteDir, 'src'), ['.js']),
  ...walkFiles(path.join(noteDir, 'content/packs'), ['.json']),
  path.join(noteDir, 'index.html'),
];

if (fs.existsSync(siteDir)) {
  targets.push(
    path.join(siteDir, 'index.html'),
    path.join(siteDir, 'learn.html'),
    path.join(siteDir, 'quiz.html'),
    path.join(siteDir, 'anim/core/story.js'),
    ...walkFiles(path.join(siteDir, 'anim/stories'), ['.js'])
  );
}

const hits = [];
let scannedFiles = 0;

for (const filePath of targets) {
  if (!fs.existsSync(filePath)) continue;
  scannedFiles += 1;
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split('\n');
  lines.forEach((line, idx) => {
    for (const pat of FORBIDDEN_PATTERNS) {
      pat.re.lastIndex = 0;
      let m;
      while ((m = pat.re.exec(line)) !== null) {
        hits.push({
          file: path.relative(path.resolve(noteDir, '..'), filePath),
          line: idx + 1,
          pattern: pat.name,
          match: m[0],
          snippet: line.trim().slice(0, 80),
        });
      }
    }
  });
}

if (hits.length > 0) {
  console.error(`check-copy FAILED (${hits.length} forbidden phrase hit(s)):`);
  for (const h of hits) {
    console.error(`  - ${h.file}:${h.line} [${h.pattern}] "${h.match}" in: ${h.snippet}`);
  }
  process.exit(1);
}

console.log(`check-copy PASSED: ${scannedFiles} file(s) scanned, 0 forbidden guarantee phrases.`);
