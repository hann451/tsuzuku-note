import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatLocalISO } from '../src/domain/daykey.js';
import {
  computeQuizStatsByUnit,
  countQuizAttemptsOnDay,
  encodeQuizTransferCode,
  extractFeSiteQuestionNumbers,
  importQuizTransferCode,
  MAX_QUIZ_ATTEMPTS,
  parseQuizTransferCode,
  QUIZ_LOG_KEY,
  QUIZ_WRONG_KEY,
  resolveVisualHrefForUnit,
  resolveWrongQuizHref,
  syncQuizAttemptsFromSameOrigin,
} from '../src/domain/quiz.js';
import { computeReviewQueue } from '../src/domain/review.js';
import { computeTodaySections } from '../src/domain/today.js';
import { createMemoryStore } from './helpers/memory-storage.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const samplePack = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'content/packs/fe-sample.json'), 'utf8')
);

test('quiz: same-origin fequiz_log_v1 syncs read-only, deduplicates by id, migrates fequiz_wrong_v1 once, and never mutates unitProgress', async () => {
  const { store, storage } = createMemoryStore();
  await store.init();

  // Seed user self-evaluation in unitProgress (must NEVER be overwritten by quiz sync)
  await store.put('unitProgress', {
    id: 'fe-sample:fe-a-0202',
    packId: 'fe-sample',
    unitId: 'fe-a-0202',
    status: 'learning',
    review: null,
    totalMin: 20,
  });

  const externalLog = [
    { id: 'ql_1', q: 'fe-site:14', u: 'fe-a-0202', ok: true, at: '2026-12-26T10:00:00+09:00' },
    { id: 'ql_2', q: 'fe-site:15', u: 'fe-a-0202', ok: false, at: '2026-12-26T10:05:00+09:00' },
    // Untrusted: unknown unit ID -> must be rejected
    { id: 'ql_bad_u', q: 'fe-site:999', u: 'fe-x-9999', ok: false, at: '2026-12-26T10:06:00+09:00' },
    // Extra fields (stem/chosen) must be stripped
    {
      id: 'ql_3',
      q: 'fe-site:108',
      u: 'fe-b-0105',
      ok: false,
      at: '2026-12-26T10:10:00+09:00',
      stem: 'should-be-stripped',
      chosen: 2,
    },
  ];
  const rawLogBefore = JSON.stringify(externalLog);
  const rawWrongBefore = JSON.stringify([21]); // fe-a-0302
  storage.setItem(QUIZ_LOG_KEY, rawLogBefore);
  storage.setItem(QUIZ_WRONG_KEY, rawWrongBefore);

  const res1 = await syncQuizAttemptsFromSameOrigin(store, samplePack, { storage });
  assert.equal(res1.added, 4); // ql_1, ql_2, ql_3, legacy-wrong:fe-site:21
  assert.equal(res1.rejected, 1);
  assert.equal(res1.legacyImported, 1);

  // Quiz localStorage keys were NEVER written to
  assert.equal(storage.getItem(QUIZ_LOG_KEY), rawLogBefore);
  assert.equal(storage.getItem(QUIZ_WRONG_KEY), rawWrongBefore);

  // Extra fields stripped
  const savedQl3 = await store.get('quizAttempts', 'ql_3');
  assert.equal('stem' in savedQl3, false);
  assert.equal('chosen' in savedQl3, false);

  // unitProgress untouched
  const up = await store.get('unitProgress', 'fe-sample:fe-a-0202');
  assert.equal(up.status, 'learning');
  assert.equal(up.totalMin, 20);

  // 2nd sync is idempotent and does not re-import legacy wrong
  const res2 = await syncQuizAttemptsFromSameOrigin(store, samplePack, { storage });
  assert.equal(res2.added, 0);
  assert.equal(res2.legacyImported, 0);
});

test('quiz: TQR1 transfer code roundtrips, enforces untrusted input limits and unit allowlist', async () => {
  const { store } = createMemoryStore();
  await store.init();

  const items = [
    { id: 'c_1', q: 'fe-site:14', u: 'fe-a-0202', ok: true, at: '2026-12-27T09:00:00+09:00' },
    { id: 'c_2', q: 'fe-site:15', u: 'fe-a-0202', ok: false, at: '2026-12-27T09:01:00+09:00' },
    { id: 'c_bad', q: 'fe-site:1', u: 'unknown-unit', ok: false, at: '2026-12-27T09:02:00+09:00' },
  ];
  const code = encodeQuizTransferCode(items);
  assert.ok(code.startsWith('TQR1:'));

  const res = await importQuizTransferCode(store, samplePack, code);
  assert.equal(res.added, 2);
  assert.equal(res.rejected, 1);

  // Re-importing same code skips duplicates
  const resAgain = await importQuizTransferCode(store, samplePack, code);
  assert.equal(resAgain.added, 0);
  assert.equal(resAgain.skipped, 2);

  // Invalid prefix / corrupt payload / oversized payload throw cleanly
  assert.throws(() => parseQuizTransferCode('NOT_TQR1:abc', new Set(['fe-a-0202'])), /TQR1/);
  assert.throws(() => parseQuizTransferCode('TQR1:!!!invalid!!!', new Set(['fe-a-0202'])), /読み取り/);
  const huge = 'TQR1:' + 'a'.repeat(1024 * 1024 + 10);
  assert.throws(() => parseQuizTransferCode(huge, new Set(['fe-a-0202'])), /1MB/);

  // > MAX_QUIZ_ATTEMPTS rejected
  const tooMany = Array.from({ length: MAX_QUIZ_ATTEMPTS + 1 }, (_, i) => ({
    id: `m_${i}`,
    q: 'fe-site:1',
    u: 'fe-a-0101',
    ok: true,
    at: '2026-12-27T10:00:00+09:00',
  }));
  const overPayload = encodeQuizTransferCode(tooMany);
  // encode caps at MAX_QUIZ_ATTEMPTS so construct raw over-limit payload
  const rawOver =
    'TQR1:' +
    Buffer.from(
      JSON.stringify({ v: 1, schema: 'tsuzuku.quizResult/v1', items: tooMany })
    ).toString('base64url');
  assert.ok(overPayload.startsWith('TQR1:'));
  assert.throws(() => parseQuizTransferCode(rawOver, new Set(['fe-a-0101'])), /上限/);
});

test('quiz: computeQuizStatsByUnit classifies unanswered / needs_review / almost / stable and resolves wrong answers on re-solve', () => {
  const attempts = [
    // fe-a-0202: 1 wrong then re-solved wrong still unresolved -> needs_review
    { id: 'a1', q: 'fe-site:14', u: 'fe-a-0202', ok: true, at: '2026-12-26T10:00:00+09:00' },
    { id: 'a2', q: 'fe-site:15', u: 'fe-a-0202', ok: false, at: '2026-12-26T10:05:00+09:00' },

    // fe-a-0101: 1 wrong earlier, then re-solved OK -> 3/4 = 75% -> almost
    { id: 'b1', q: 'fe-site:1', u: 'fe-a-0101', ok: false, at: '2026-12-25T10:00:00+09:00' },
    { id: 'b2', q: 'fe-site:1', u: 'fe-a-0101', ok: true, at: '2026-12-26T10:00:00+09:00' },
    { id: 'b3', q: 'fe-site:2', u: 'fe-a-0101', ok: true, at: '2026-12-26T10:01:00+09:00' },
    { id: 'b4', q: 'fe-site:3', u: 'fe-a-0101', ok: true, at: '2026-12-26T10:02:00+09:00' },

    // fe-a-0302: 5 attempts, 4/5 = 80%, last 3 all ok, no unresolved wrong -> stable
    { id: 'c1', q: 'fe-site:21', u: 'fe-a-0302', ok: false, at: '2026-12-25T10:00:00+09:00' },
    { id: 'c2', q: 'fe-site:21', u: 'fe-a-0302', ok: true, at: '2026-12-25T11:00:00+09:00' },
    { id: 'c3', q: 'fe-site:22', u: 'fe-a-0302', ok: true, at: '2026-12-26T10:00:00+09:00' },
    { id: 'c4', q: 'fe-site:23', u: 'fe-a-0302', ok: true, at: '2026-12-26T10:01:00+09:00' },
    { id: 'c5', q: 'fe-site:24', u: 'fe-a-0302', ok: true, at: '2026-12-26T10:02:00+09:00' },
  ];

  const map = computeQuizStatsByUnit(attempts, { dayStartHour: 4 });

  const s0202 = map.get('fe-a-0202');
  assert.equal(s0202.status, 'needs_review');
  assert.equal(s0202.suggestedRating, 1);
  assert.deepEqual(s0202.unresolvedWrongIds, ['fe-site:15']);
  assert.deepEqual(extractFeSiteQuestionNumbers(s0202.unresolvedWrongIds), [15]);

  const s0101 = map.get('fe-a-0101');
  assert.equal(s0101.status, 'almost');
  assert.equal(s0101.suggestedRating, 2);
  assert.equal(s0101.accuracy, 75);
  assert.deepEqual(s0101.unresolvedWrongIds, []);

  const s0302 = map.get('fe-a-0302');
  assert.equal(s0302.status, 'stable');
  assert.equal(s0302.suggestedRating, 3);
  assert.equal(s0302.accuracy, 80);
  assert.equal(s0302.total, 5);
});

test('quiz: unresolved wrong answer enters computeReviewQueue on next day or later (not same day) with reason label', () => {
  const attempts = [
    // Wrong on 2026-12-26 -> enters queue on 2026-12-27
    { id: 'w1', q: 'fe-site:108', u: 'fe-b-0105', ok: false, at: formatLocalISO(new Date(2026, 11, 26, 15, 0, 0)) },
    // Wrong on 2026-12-27 -> does NOT enter queue on 2026-12-27 yet
    { id: 'w2', q: 'fe-site:15', u: 'fe-a-0202', ok: false, at: formatLocalISO(new Date(2026, 11, 27, 10, 0, 0)) },
  ];

  const queueSameDay = computeReviewQueue([], '2026-12-26', 'fe-sample', {
    quizAttempts: attempts,
    dayStartHour: 4,
  });
  assert.equal(queueSameDay.length, 0);

  const queueNextDay = computeReviewQueue([], '2026-12-27', 'fe-sample', {
    quizAttempts: attempts,
    dayStartHour: 4,
  });
  assert.equal(queueNextDay.length, 1);
  assert.equal(queueNextDay[0].unitId, 'fe-b-0105');
  assert.deepEqual(queueNextDay[0].reasons, ['quiz_wrong']);

  // Wrong yesterday AND still wrong today stays in review queue today until resolved
  const stillWrongAttempts = [
    ...attempts,
    { id: 'w1_again', q: 'fe-site:108', u: 'fe-b-0105', ok: false, at: formatLocalISO(new Date(2026, 11, 27, 11, 0, 0)) },
  ];
  const queueStillWrong = computeReviewQueue([], '2026-12-27', 'fe-sample', {
    quizAttempts: stillWrongAttempts,
    dayStartHour: 4,
  });
  assert.equal(queueStillWrong.length, 1);
  assert.equal(queueStillWrong[0].unitId, 'fe-b-0105');

  // Also feeds into computeTodaySections exam top 3 with reviewReasons
  const sections = computeTodaySections({
    tasks: [],
    todos: [],
    unitProgress: [],
    quizAttempts: attempts,
    pack: samplePack,
    todayKey: '2026-12-27',
    dayStartHour: 4,
  });
  assert.equal(sections.exam.items[0].ref.id, 'fe-b-0105');
  assert.equal(sections.exam.items[0].isReview, true);
  assert.deepEqual(sections.exam.items[0].reviewReasons, ['quiz_wrong']);
});

test('quiz: countQuizAttemptsOnDay respects 04:00 boundary and URL helpers generate safe https links', () => {
  const attempts = [
    { id: 'd1', q: 'fe-site:1', u: 'fe-a-0101', ok: true, at: formatLocalISO(new Date(2026, 11, 27, 3, 30, 0)) }, // belongs to 12-26
    { id: 'd2', q: 'fe-site:2', u: 'fe-a-0101', ok: true, at: formatLocalISO(new Date(2026, 11, 27, 4, 0, 0)) }, // belongs to 12-27
    { id: 'd3', q: 'fe-site:3', u: 'fe-a-0101', ok: false, at: formatLocalISO(new Date(2026, 11, 27, 12, 0, 0)) }, // belongs to 12-27
  ];
  assert.equal(countQuizAttemptsOnDay(attempts, '2026-12-26', 4), 1);
  assert.equal(countQuizAttemptsOnDay(attempts, '2026-12-27', 4), 2);

  const wrongHref = resolveWrongQuizHref('fe-b-0105', ['fe-site:108', 'fe-site:106'], {}, samplePack);
  assert.equal(
    wrongHref,
    'https://hann451.github.io/fe-exam-site/quiz.html?unit=fe-b-0105&ids=106%2C108'
  );

  const visualHref = resolveVisualHrefForUnit('fe-a-0202', {}, samplePack);
  assert.equal(
    visualHref,
    'https://hann451.github.io/fe-exam-site/anim/bubble-sort.html?from=note&unit=fe-a-0202'
  );
  assert.equal(
    resolveVisualHrefForUnit('fe-a-1102', {}, samplePack),
    'https://hann451.github.io/fe-exam-site/anim/ip-rights.html?from=note&unit=fe-a-1102'
  );
  assert.equal(resolveVisualHrefForUnit('fe-x-9999', {}, samplePack), null);
});

test('quiz: store exportAll / importAll preserves quizAttempts and clearQuizAttempts keeps unitProgress', async () => {
  const { store } = createMemoryStore();
  await store.init();
  await store.put('unitProgress', {
    id: 'fe-sample:fe-a-0202',
    packId: 'fe-sample',
    unitId: 'fe-a-0202',
    status: 'reviewing',
    review: { stage: 1, dueOn: '2026-12-30', lastRating: 3 },
  });
  const code = encodeQuizTransferCode([
    { id: 'exp_1', q: 'fe-site:15', u: 'fe-a-0202', ok: false, at: '2026-12-27T10:00:00+09:00' },
  ]);
  await importQuizTransferCode(store, samplePack, code);

  const exported = await store.exportAll();
  assert.equal(exported.quizAttempts.length, 1);

  await store.clearQuizAttempts();
  assert.equal((await store.list('quizAttempts')).length, 0);
  assert.equal((await store.get('unitProgress', 'fe-sample:fe-a-0202')).status, 'reviewing');

  // Re-importing backup restores quizAttempts
  await store.importAll(exported, 'merge');
  assert.equal((await store.list('quizAttempts')).length, 1);
});
