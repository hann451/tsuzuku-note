import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  resolveEffectiveLinks,
  resolveLinkHref,
  resolveMinLineHref,
  resolveSessionLinks,
  sanitizeAllowedHref,
  sanitizeHttpsHref,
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
      ['guide', '解説書 第1章', 'https://guide.example.com/doc#fe-a-0101'],
      ['quiz', 'この単元を出題', 'https://quiz.example.com/app?unit=fe-a-0101'],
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

test('Brief 8: fe-sample.json defaultLinks resolve unit guide/quiz and minimal line on fresh empty settings', () => {
  const sampleJson = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'content/packs/fe-sample.json'), 'utf8')
  );
  assert.ok(validatePack(sampleJson));
  assert.equal(
    sampleJson.defaultLinks?.guideBase,
    'https://hann451.github.io/fe-exam-site/learn.html'
  );
  assert.equal(
    sampleJson.defaultLinks?.quizBase,
    'https://hann451.github.io/fe-exam-site/quiz.html'
  );

  const unit = sampleJson.units.find((u) => u.id === 'fe-a-0101');
  assert.ok(unit);

  const emptySettings = { links: { guideBase: null, quizBase: null }, minLine: { url: null } };

  // resolveLinkHref preserves unit ID fragment & query with pack.defaultLinks
  assert.equal(
    resolveLinkHref(unit.links[0].href, emptySettings.links, sampleJson),
    'https://hann451.github.io/fe-exam-site/learn.html#fe-a-0101'
  );
  assert.equal(
    resolveLinkHref(unit.links[1].href, emptySettings.links, sampleJson),
    'https://hann451.github.io/fe-exam-site/quiz.html?unit=fe-a-0101'
  );

  // resolveSessionLinks preserves pack link labels consistently across all screens (P0-4)
  const unitLinks = resolveSessionLinks({
    unit,
    settings: emptySettings,
    pack: sampleJson,
  });
  assert.deepEqual(
    unitLinks.map((l) => [l.type, l.label, l.href]),
    [
      ['guide', '解説（第1章 基礎理論）', 'https://hann451.github.io/fe-exam-site/learn.html#fe-a-0101'],
      ['quiz', '出題（数値表現と基数変換）', 'https://hann451.github.io/fe-exam-site/quiz.html?unit=fe-a-0101'],
    ]
  );

  // resolveMinLineHref & resolveSessionLinks(minLine) fall back to pack.defaultLinks.quizBase
  assert.equal(
    resolveMinLineHref({ settings: emptySettings, pack: sampleJson }),
    'https://hann451.github.io/fe-exam-site/quiz.html'
  );
  const minLinks = resolveSessionLinks({
    minLine: true,
    settings: emptySettings,
    pack: sampleJson,
  });
  assert.equal(minLinks.length, 1);
  assert.equal(minLinks[0].type, 'minline');
  assert.equal(minLinks[0].label, '科目A 5問を開く');
  assert.equal(minLinks[0].href, 'https://hann451.github.io/fe-exam-site/quiz.html');

  // P2-2: none-coverage guide links use action-oriented label instead of contradictory "解説なし（...）"
  const noneGuideUnit = sampleJson.units.find((u) => u.id === 'fe-a-0104');
  assert.equal(noneGuideUnit.links[0].label, '解説（第1章 基礎理論）');
  assert.ok(
    sampleJson.units.every(
      (u) => !u.links.some((l) => l.type === 'guide' && l.label.startsWith('解説なし'))
    )
  );
});

test('Brief 8: link resolution prioritizes settings.links over pack.defaultLinks (full and partial overrides)', () => {
  const pack = {
    ...makeBasePack([
      {
        id: 'fe-a-0101',
        title: '基数変換と数値表現',
        links: [
          { type: 'guide', label: '解説書 第1章', href: '{guideBase}#fe-a-0101' },
          { type: 'quiz', label: 'この単元を出題', href: '{quizBase}?unit=fe-a-0101' },
        ],
      },
    ]),
    defaultLinks: {
      guideBase: 'https://hann451.github.io/fe-exam-site/learn.html',
      quizBase: 'https://hann451.github.io/fe-exam-site/quiz.html',
    },
    defaultMinLine: { label: '科目A 5問', minutes: 5 },
  };
  const unit = pack.units[0];

  // Partial override: only guideBase registered in settings -> quizBase uses pack default
  const partialSettings = {
    links: {
      guideBase: 'https://my-notes.example.com/fe-guide.html',
      quizBase: null,
    },
  };
  const partialLinks = resolveSessionLinks({ unit, settings: partialSettings, pack });
  assert.deepEqual(
    partialLinks.map((l) => [l.type, l.href]),
    [
      ['guide', 'https://my-notes.example.com/fe-guide.html#fe-a-0101'],
      ['quiz', 'https://hann451.github.io/fe-exam-site/quiz.html?unit=fe-a-0101'],
    ]
  );

  // Full override: both registered in settings -> settings win for both unit and minimal line
  const fullSettings = {
    links: {
      guideBase: 'https://custom.example.com/guide',
      quizBase: 'https://custom.example.com/quiz',
    },
  };
  const fullLinks = resolveSessionLinks({ unit, settings: fullSettings, pack });
  assert.deepEqual(
    fullLinks.map((l) => [l.type, l.href]),
    [
      ['guide', 'https://custom.example.com/guide#fe-a-0101'],
      ['quiz', 'https://custom.example.com/quiz?unit=fe-a-0101'],
    ]
  );
  assert.equal(
    resolveMinLineHref({ settings: fullSettings, pack }),
    'https://custom.example.com/quiz'
  );

  // Explicit settings.minLine.url beats settings.links.quizBase and pack.defaultLinks.quizBase
  assert.equal(
    resolveMinLineHref({
      settings: {
        ...fullSettings,
        minLine: { url: 'https://custom.example.com/minline-5q' },
      },
      pack,
    }),
    'https://custom.example.com/minline-5q'
  );

  // Pack defaultMinLine.url beats settings.links.quizBase and pack.defaultLinks.quizBase
  const packWithMinUrl = {
    ...pack,
    defaultMinLine: {
      label: '科目A 5問',
      minutes: 5,
      url: '{quizBase}?mode=quick5',
    },
  };
  assert.equal(
    resolveMinLineHref({ settings: {}, pack: packWithMinUrl }),
    'https://hann451.github.io/fe-exam-site/quiz.html?mode=quick5'
  );
  assert.equal(
    resolveMinLineHref({ settings: fullSettings, pack: packWithMinUrl }),
    'https://custom.example.com/quiz?mode=quick5'
  );
});

test('Brief 8: validatePack enforces https:-only scheme for defaultLinks and runtime ignores non-https defaults', () => {
  // Valid https: defaultLinks passes
  assert.ok(
    validatePack({
      ...makeBasePack([]),
      defaultLinks: {
        guideBase: 'https://example.com/learn.html',
        quizBase: 'https://example.com/quiz.html',
      },
    })
  );

  // Empty/null entries in defaultLinks pass
  assert.ok(
    validatePack({
      ...makeBasePack([]),
      defaultLinks: {
        guideBase: '',
        quizBase: null,
      },
    })
  );

  // Non-object defaultLinks throws
  assert.throws(
    () => validatePack({ ...makeBasePack([]), defaultLinks: ['https://example.com'] }),
    /defaultLinks must be an object/i
  );
  assert.throws(
    () => validatePack({ ...makeBasePack([]), defaultLinks: 'https://example.com' }),
    /defaultLinks must be an object/i
  );

  // Disallowed schemes (including http:, javascript:, data:, obsidian:, file:) throw
  const badDefaultUrls = [
    'http://example.com/learn.html',
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'obsidian://open?vault=Study&file=Note',
    'file:///etc/passwd',
    'https://',
    12345,
  ];
  for (const bad of badDefaultUrls) {
    assert.equal(sanitizeHttpsHref(bad), null, `Expected sanitizeHttpsHref rejected: ${String(bad)}`);
    assert.throws(
      () =>
        validatePack({
          ...makeBasePack([]),
          defaultLinks: { guideBase: bad },
        }),
      /disallowed link scheme in defaultLinks\.guideBase/i
    );
    assert.throws(
      () =>
        validatePack({
          ...makeBasePack([]),
          defaultLinks: { quizBase: bad },
        }),
      /disallowed link scheme in defaultLinks\.quizBase/i
    );
  }

  // Runtime defense: even if an unvalidated pack has non-https defaultLinks, resolveEffectiveLinks drops them
  const eff = resolveEffectiveLinks(
    {},
    {
      defaultLinks: {
        guideBase: 'obsidian://open?vault=V&file=F',
        quizBase: 'http://insecure.example/quiz',
      },
    }
  );
  assert.equal(eff.guideBase, null);
  assert.equal(eff.quizBase, null);
});

test('LK-01 & LK-03: all 55 fe-sample units (incl. all legacy 38 IDs) resolve 2 unique learn/quiz links; custom pack without defaults returns 0 links safely', () => {
  const sampleJson = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'content/packs/fe-sample.json'), 'utf8')
  );
  assert.equal(sampleJson.packId, 'fe-sample');
  assert.equal(sampleJson.units.length, 55);
  assert.equal(sampleJson.units.filter((u) => u.subject === 'A').length, 44);
  assert.equal(sampleJson.units.filter((u) => u.subject === 'B').length, 11);

  const legacy38Ids = [
    'fe-a-0101', 'fe-a-0102', 'fe-a-0103', 'fe-a-0104',
    'fe-a-0201', 'fe-a-0202',
    'fe-a-0301', 'fe-a-0302', 'fe-a-0303',
    'fe-a-0401', 'fe-a-0402',
    'fe-a-0501', 'fe-a-0502',
    'fe-a-0601', 'fe-a-0602',
    'fe-a-0701', 'fe-a-0702',
    'fe-a-0801',
    'fe-a-0901', 'fe-a-0902', 'fe-a-0903',
    'fe-a-1001', 'fe-a-1002', 'fe-a-1003',
    'fe-a-1101', 'fe-a-1102',
    'fe-a-1201', 'fe-a-1202',
    'fe-a-1301', 'fe-a-1302',
    'fe-b-0101', 'fe-b-0102', 'fe-b-0103', 'fe-b-0104', 'fe-b-0105', 'fe-b-0106',
    'fe-b-0201', 'fe-b-0202',
  ];

  const seenIds = new Set();
  for (const unit of sampleJson.units) {
    assert.equal(seenIds.has(unit.id), false, `Duplicate unit ID: ${unit.id}`);
    seenIds.add(unit.id);
    const links = resolveSessionLinks({ unit, settings: {}, pack: sampleJson });
    assert.equal(links.length, 2, `Expected 2 links for ${unit.id}`);
    assert.ok(links[0].href.endsWith(`learn.html#${unit.id}`), `Unexpected guide href: ${links[0].href}`);
    assert.ok(links[1].href.endsWith(`quiz.html?unit=${unit.id}`), `Unexpected quiz href: ${links[1].href}`);
  }
  for (const legacyId of legacy38Ids) {
    assert.ok(seenIds.has(legacyId), `Missing legacy unit ID: ${legacyId}`);
  }

  // LK-03: custom pack with no defaultLinks and empty settings -> 0 links, no throw
  const customPack = makeBasePack([
    {
      id: 'c-1',
      title: '独自単元',
      links: [{ type: 'guide', label: '解説', href: '{guideBase}#c-1' }],
    },
  ]);
  assert.deepEqual(
    resolveSessionLinks({ unit: customPack.units[0], settings: {}, pack: customPack }),
    []
  );
});

test('LK-02: fe-sample.json unit link labels match ../fe-exam-site/unit-map.js coverage levels', (t) => {
  const unitMapPath = path.resolve(rootDir, '../fe-exam-site/unit-map.js');
  if (!fs.existsSync(unitMapPath)) {
    t.skip('fe-exam-site/unit-map.js not present');
    return;
  }
  const src = fs.readFileSync(unitMapPath, 'utf8');
  const sandbox = {};
  vm.runInNewContext(`${src}\nthis.__UNIT_MAP = UNIT_MAP;`, sandbox);
  const unitMap = sandbox.__UNIT_MAP;

  const sampleJson = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'content/packs/fe-sample.json'), 'utf8')
  );
  assert.equal(Object.keys(unitMap).length, sampleJson.units.length);

  for (const unit of sampleJson.units) {
    const entry = unitMap[unit.id];
    assert.ok(entry, `Missing unit-map entry for ${unit.id}`);
    const guide = unit.links.find((l) => l.type === 'guide');
    const quiz = unit.links.find((l) => l.type === 'quiz');
    assert.ok(guide && quiz);

    if (entry.learnCover === 'full') {
      assert.ok(guide.label.startsWith('解説（'), `${unit.id} guide: ${guide.label}`);
    } else if (entry.learnCover === 'partial') {
      assert.ok(guide.label.startsWith('関連解説（'), `${unit.id} guide: ${guide.label}`);
    } else if (entry.learnCover === 'none') {
      assert.ok(guide.label.includes('を開く（単元の解説なし）'), `${unit.id} guide: ${guide.label}`);
    }

    if (entry.quizCover === 'full') {
      assert.ok(quiz.label.startsWith('出題（'), `${unit.id} quiz: ${quiz.label}`);
    } else if (entry.quizCover === 'partial') {
      assert.ok(quiz.label.startsWith('近い問題を出題（'), `${unit.id} quiz: ${quiz.label}`);
    } else if (entry.quizCover === 'none') {
      assert.ok(quiz.label.includes('全体から出題'), `${unit.id} quiz: ${quiz.label}`);
    }
  }
});

// Regression (2026-12-30): units with questions must not carry quiz:"none"
// (stale flag hid the 解く（クイズ） button on 15 units).
test('no pack unit with quiz questions is marked quiz none', async () => {
  const fs = await import('node:fs');
  const pack = JSON.parse(fs.readFileSync(new URL('../content/packs/fe-sample.json', import.meta.url), 'utf8'));
  const none = pack.units.filter((u) => u.quiz === 'none').map((u) => u.id);
  assert.deepEqual(none, []);
});
