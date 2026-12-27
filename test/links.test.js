import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveLinkHref,
  resolveMinLineHref,
  resolveSessionLinks,
  sanitizeAllowedHref,
  validatePack,
} from '../src/content/loader.js';
import { normalizeObsidianInput } from '../src/domain/plan.js';
import { createLocalAdapter } from '../src/store/adapters/local.js';
import { createStore } from '../src/store/index.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

function makeBasePack(units) {
  return {
    packId: 'test-pack',
    version: '1.0.0',
    title: 'テストパック',
    examName: 'テスト試験',
    license: 'MIT',
    author: 'tester',
    subjects: [{ id: 'A', label: '科目A' }],
    units,
  };
}

test('P1-8: sanitizeAllowedHref & resolveLinkHref allow ONLY https: and obsidian:', () => {
  // Allowed
  assert.equal(sanitizeAllowedHref('https://example.com/guide#u1'), 'https://example.com/guide#u1');
  assert.equal(sanitizeAllowedHref('HTTPS://example.com/path'), 'HTTPS://example.com/path');
  assert.equal(
    sanitizeAllowedHref('obsidian://open?vault=Study&file=Note1'),
    'obsidian://open?vault=Study&file=Note1'
  );
  assert.equal(
    resolveLinkHref('{guideBase}#u1', { guideBase: 'https://example.com/guide' }),
    'https://example.com/guide#u1'
  );

  // Rejected
  const badUrls = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(document.cookie)',
    '  javascript:alert(1)  ',
    'java\tscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'http://example.com/insecure',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'blob:https://example.com/123',
    '//evil.example/path',
    'https://',
    '',
    null,
  ];
  for (const url of badUrls) {
    assert.equal(sanitizeAllowedHref(url), null, `Expected rejected: ${String(url)}`);
    assert.equal(resolveLinkHref(url, {}), null, `Expected resolveLinkHref rejected: ${String(url)}`);
  }

  // Disallowed base URL inside settings.links must also be rejected
  assert.equal(resolveLinkHref('{guideBase}#u1', { guideBase: 'javascript:alert(1)' }), null);
  assert.equal(resolveLinkHref('{quizBase}?u=1', { quizBase: 'http://example.com' }), null);
});

test('P1-8: validatePack accepts valid packs and throws on javascript:/data:/http: links', () => {
  // Bundled fe-sample.json passes
  const sampleJson = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'content/packs/fe-sample.json'), 'utf8')
  );
  assert.ok(validatePack(sampleJson));

  // Literal https: and obsidian: pass
  assert.ok(
    validatePack(
      makeBasePack([
        {
          id: 'u-1',
          title: '単元1',
          links: [
            { type: 'guide', label: '解説', href: 'https://example.com/doc' },
            { type: 'guide', label: 'ノート', href: 'obsidian://open?file=doc' },
          ],
        },
      ])
    )
  );

  // Disallowed schemes throw
  for (const badHref of [
    'javascript:alert(1)',
    'JaVaScRiPt:fetch("https://evil.example")',
    'data:text/html,<script>alert(1)</script>',
    'http://example.com/insecure',
  ]) {
    assert.throws(
      () =>
        validatePack(
          makeBasePack([
            {
              id: 'u-bad',
              title: '悪性単元',
              links: [{ type: 'guide', label: 'X', href: badHref }],
            },
          ])
        ),
      /disallowed link scheme/i
    );
  }
});

test('P1-8: resolveSessionLinks, importAll, and normalizeObsidianInput drop disallowed schemes', async () => {
  // resolveSessionLinks drops javascript: / data: even if already present on task object
  const links = resolveSessionLinks({
    task: {
      id: 't_1',
      title: 'テスト',
      links: {
        obsidian: 'javascript:alert(localStorage.getItem("sp:v1:local:tasks"))',
        external: 'data:text/html,<script>alert(1)</script>',
      },
    },
    settings: {},
  });
  assert.deepEqual(links, []);

  // normalizeObsidianInput rejects javascript:/data:/http:
  assert.equal(normalizeObsidianInput('javascript:alert(1)', 'Vault'), null);
  assert.equal(normalizeObsidianInput('JaVaScRiPt:alert(1)', 'Vault'), null);
  assert.equal(normalizeObsidianInput('data:text/html,hi', 'Vault'), null);
  assert.equal(normalizeObsidianInput('http://example.com', 'Vault'), null);

  // importAll strips disallowed link schemes in tasks and settings on import
  const store = createMemoryStore();
  await store.init();
  await store.importAll(
    {
      meta: { schemaVersion: 1 },
      tasks: [
        {
          id: 't_bad',
          trackId: 'assignment',
          title: '悪性リンク付き課題',
          status: 'open',
          links: {
            obsidian: 'JaVaScRiPt:alert(1)',
            external: 'http://insecure.example/x',
          },
          updatedAt: '2026-12-26T10:00:00+09:00',
        },
        {
          id: 't_ok',
          trackId: 'assignment',
          title: '正常リンク付き課題',
          status: 'open',
          links: {
            obsidian: 'obsidian://open?vault=V&file=F',
            external: 'https://example.com/ok',
          },
          updatedAt: '2026-12-26T10:00:00+09:00',
        },
      ],
      sessions: [],
      unitProgress: [],
      dayLogs: [],
      settings: {
        links: {
          quizBase: 'javascript:alert(2)',
          guideBase: 'https://example.com/guide',
          obsidianVault: 'StudyVault',
        },
        minLine: {
          label: '5問',
          minutes: 5,
          url: 'data:text/html,evil',
        },
        updatedAt: '2026-12-26T11:00:00+09:00',
      },
    },
    'replace'
  );

  const badTask = await store.get('tasks', 't_bad');
  assert.equal(badTask.links.obsidian, null);
  assert.equal(badTask.links.external, null);

  const okTask = await store.get('tasks', 't_ok');
  assert.equal(okTask.links.obsidian, 'obsidian://open?vault=V&file=F');
  assert.equal(okTask.links.external, 'https://example.com/ok');

  const settings = await store.getSettings();
  assert.equal(settings.links.quizBase, null);
  assert.equal(settings.links.guideBase, 'https://example.com/guide');
  assert.equal(settings.minLine.url, null);
});

test('Brief 6 / Finding 4: resolveLinkHref & resolveSessionLinks return both guide and quiz with unit IDs and handle query/hash bases', () => {
  const unit = {
    id: 'fe-a-0101',
    title: '基数変換と数値表現',
    links: [
      { type: 'guide', label: '解説書 第1章', href: '{guideBase}#fe-a-0101' },
      { type: 'quiz', label: 'この単元を出題', href: '{quizBase}?unit=fe-a-0101' },
    ],
  };

  // Both guideBase and quizBase configured
  const both = resolveSessionLinks({
    unit,
    settings: {
      links: {
        guideBase: 'https://guide.example.com/doc/',
        quizBase: 'https://quiz.example.com/app/',
      },
    },
  });
  assert.equal(both.length, 2);
  assert.deepEqual(
    both.map((l) => [l.type, l.label, l.href]),
    [
      ['guide', '解説書', 'https://guide.example.com/doc#fe-a-0101'],
      ['quiz', 'クイズ', 'https://quiz.example.com/app?unit=fe-a-0101'],
    ]
  );

  // Base URLs that already contain query string or fragment
  assert.equal(
    resolveLinkHref('{quizBase}?unit=fe-a-0101', {
      quizBase: 'https://quiz.example.com/app?mode=a',
    }),
    'https://quiz.example.com/app?mode=a&unit=fe-a-0101'
  );
  assert.equal(
    resolveLinkHref('{guideBase}#fe-a-0101', {
      guideBase: 'https://guide.example.com/doc#top',
    }),
    'https://guide.example.com/doc#fe-a-0101'
  );
});

test('Brief 6 / Finding 4: resolveMinLineHref & resolveSessionLinks(minLine) prioritize minLine.url -> pack -> quizBase', () => {
  const pack = {
    defaultMinLine: { label: '科目A 5問', minutes: 5 },
  };

  // 1. Neither minLine.url nor quizBase configured -> null / empty
  assert.equal(resolveMinLineHref({ settings: {}, pack }), null);
  assert.deepEqual(resolveSessionLinks({ minLine: true, settings: {}, pack }), []);

  // 2. Only quizBase configured -> falls back to quizBase
  const fallbackSettings = {
    links: { quizBase: 'https://quiz.example.com/app' },
    minLine: { label: null, minutes: 5, url: null },
  };
  assert.equal(
    resolveMinLineHref({ settings: fallbackSettings, pack }),
    'https://quiz.example.com/app'
  );
  const fallbackLinks = resolveSessionLinks({ minLine: true, settings: fallbackSettings, pack });
  assert.equal(fallbackLinks.length, 1);
  assert.equal(fallbackLinks[0].type, 'minline');
  assert.equal(fallbackLinks[0].label, '科目A 5問を開く');
  assert.equal(fallbackLinks[0].href, 'https://quiz.example.com/app');

  // 3. Explicit minLine.url overrides quizBase
  const explicitSettings = {
    links: { quizBase: 'https://quiz.example.com/app' },
    minLine: { label: 'ミニ5問', minutes: 5, url: 'https://quiz.example.com/quick5' },
  };
  assert.equal(
    resolveMinLineHref({ settings: explicitSettings, pack }),
    'https://quiz.example.com/quick5'
  );
  const explicitLinks = resolveSessionLinks({ minLine: true, settings: explicitSettings, pack });
  assert.equal(explicitLinks[0].label, 'ミニ5問を開く');
  assert.equal(explicitLinks[0].href, 'https://quiz.example.com/quick5');

  // 4. Disallowed scheme in minLine.url falls through safely
  assert.equal(
    resolveMinLineHref({
      settings: {
        links: { quizBase: 'https://quiz.example.com/app' },
        minLine: { url: 'javascript:alert(1)' },
      },
      pack,
    }),
    'https://quiz.example.com/app'
  );
});
