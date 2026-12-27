import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatLocalISO } from '../src/domain/daykey.js';
import {
  computeQuizStatsByUnit,
  computeUnifiedUnitStatus,
  MAX_STORED_QUIZ_ATTEMPTS,
  resolveAttemptUnitId,
  resolveVisualHrefForUnit,
  resolveWrongQuizRetries,
  sanitizePrivateLinksMap,
  UNIT_VISUAL_PATHS,
} from '../src/domain/quiz.js';
import {
  computeWeekDots,
  pickNextAction,
  pickTodaysQuestion,
} from '../src/domain/today.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const samplePack = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'content/packs/fe-sample.json'), 'utf8')
);

test('Big1 P0-2: pickNextAction enforces all 5 priority tiers + swap candidates + welcomeBack + allDone', () => {
  const now = new Date(2026, 11, 27, 10, 0, 0);
  const todayKey = '2026-12-27';

  // Tier 1: active session
  const r1 = pickNextAction(
    {
      activeSession: {
        id: 's_act',
        trackId: 'exam',
        ref: { type: 'unit', id: 'fe-a-0101', packId: 'fe-sample', title: '基数変換' },
        startedAtMs: now.getTime() - 60000,
      },
      pack: samplePack,
      todayKey,
      deadlineDayKey: todayKey,
    },
    now
  );
  assert.equal(r1.primary.tier, 'active');
  assert.equal(r1.primary.reason, '計測中');

  // Tier 2: resume card ("昨日の続き")
  const r2 = pickNextAction(
    {
      sessions: [
        {
          id: 's_prev',
          trackId: 'exam',
          ref: { type: 'unit', id: 'fe-a-0101', packId: 'fe-sample' },
          endedAt: formatLocalISO(new Date(2026, 11, 26, 20, 0, 0)),
          dayKey: '2026-12-26',
          nextStep: '2の補数の問題から',
        },
      ],
      pack: samplePack,
      todayKey,
      deadlineDayKey: todayKey,
    },
    now
  );
  assert.equal(r2.primary.tier, 'resume');
  assert.equal(r2.primary.reason, '昨日の続き');
  assert.equal(r2.primary.nextStep, '2の補数の問題から');
  assert.ok(r2.swapCandidates.length >= 1);

  // Tier 3: assignment due today
  const r3 = pickNextAction(
    {
      tasks: [
        {
          id: 't_due',
          trackId: 'assignment',
          title: '提出レポート',
          dueOn: '2026-12-27',
          status: 'open',
        },
      ],
      pack: samplePack,
      todayKey,
      deadlineDayKey: todayKey,
    },
    now
  );
  assert.equal(r3.primary.tier, 'dueToday');
  assert.equal(r3.primary.reason, '締切 今日');

  // Tier 4: review due / quiz wrong
  const r4 = pickNextAction(
    {
      quizAttempts: [
        {
          id: 'q_w1',
          q: 'fe-site:106',
          u: 'fe-b-0105',
          ok: false,
          at: formatLocalISO(new Date(2026, 11, 26, 12, 0, 0)),
        },
      ],
      pack: samplePack,
      todayKey,
      deadlineDayKey: todayKey,
    },
    now
  );
  assert.equal(r4.primary.tier, 'review');
  assert.match(r4.primary.reason, /誤答 1問/);

  // Tier 5: next untouched unit (first day with empty data)
  const r5 = pickNextAction(
    {
      pack: samplePack,
      todayKey,
      deadlineDayKey: todayKey,
    },
    now
  );
  assert.equal(r5.primary.tier, 'nextUnit');
  assert.equal(r5.primary.unitId, 'fe-a-0101');
  assert.equal(r5.allDone, false);

  // Welcome-back card when >= 3 days since last session
  const rWb = pickNextAction(
    {
      sessions: [
        {
          id: 's_old',
          trackId: 'exam',
          ref: { type: 'unit', id: 'fe-a-0101', packId: 'fe-sample' },
          endedAt: formatLocalISO(new Date(2026, 11, 23, 18, 0, 0)),
          dayKey: '2026-12-23',
        },
      ],
      pack: samplePack,
      todayKey,
      deadlineDayKey: todayKey,
    },
    now
  );
  assert.equal(rWb.isWelcomeBack, true);
  assert.equal(rWb.daysSinceLastStudy, 4);

  // All done when pack is empty / all mastered
  const rDone = pickNextAction(
    {
      pack: { packId: 'p', subjects: [], units: [] },
      todayKey,
      deadlineDayKey: todayKey,
    },
    now
  );
  assert.equal(rDone.allDone, true);
});

test('Big1 P1-1: computeWeekDots and pickTodaysQuestion', () => {
  const dots = computeWeekDots({
    sessions: [{ id: 's1', dayKey: '2026-12-21' }], // Mon
    dayLogs: [{ id: '2026-12-22', minLineDone: true }], // Tue
    todayKey: '2026-12-27', // Sun
  });
  assert.equal(dots.length, 7);
  assert.equal(dots[0].label, '月');
  assert.equal(dots[0].state, 'studied');
  assert.equal(dots[1].state, 'minline');
  assert.equal(dots[6].label, '日');
  assert.equal(dots[6].isToday, true);

  const dq = pickTodaysQuestion({
    unitProgress: [],
    quizAttempts: [],
    pack: samplePack,
    todayKey: '2026-12-27',
  });
  assert.ok(dq && dq.unitId);
});

test('Big1 P0-3e: computeUnifiedUnitStatus handles 4 states and mastered-vs-quiz mismatch', () => {
  assert.equal(computeUnifiedUnitStatus(null, null).status, 'untouched');
  assert.equal(computeUnifiedUnitStatus({ status: 'learning' }, null).status, 'learning');
  assert.equal(computeUnifiedUnitStatus({ status: 'mastered' }, null).status, 'mastered');
  assert.equal(
    computeUnifiedUnitStatus({ status: 'mastered' }, { status: 'stable', total: 5, unresolvedWrongIds: [] }).status,
    'mastered'
  );

  const mismatch = computeUnifiedUnitStatus(
    { status: 'mastered' },
    { status: 'needs_review', total: 3, unresolvedWrongIds: ['fe-site:1', 'fe-site:2'] }
  );
  assert.equal(mismatch.status, 'reviewing');
  assert.equal(mismatch.icon, '◎');
  assert.match(mismatch.mismatchNote, /自己評価は定着・クイズで誤答 2問/);
});

test('Big3 §2 & §3-4: read-time unit re-lookup (q12/q13 -> fe-a-0401), official breakdown, generic retries, privateLinks, and 8 visuals', () => {
  assert.equal(MAX_STORED_QUIZ_ATTEMPTS, 20000);
  assert.equal(Object.keys(UNIT_VISUAL_PATHS).length, 8);
  assert.ok(resolveVisualHrefForUnit('fe-b-0105', {}, samplePack).includes('search-sort.html'));
  assert.ok(resolveVisualHrefForUnit('fe-b-0104', {}, samplePack).includes('recursion-tree.html'));

  // Stored q12 with old u='fe-a-0104' is re-mapped at read time to 'fe-a-0401'
  assert.equal(resolveAttemptUnitId({ q: 'fe-site:12', u: 'fe-a-0104' }), 'fe-a-0401');

  const stats = computeQuizStatsByUnit(
    [
      { id: '1', q: 'fe-site:12', u: 'fe-a-0104', ok: true, at: '2026-12-27T10:00:00+09:00' },
      { id: '2', q: 'official:r05-a-012', u: 'fe-a-0401', ok: true, at: '2026-12-27T10:01:00+09:00' },
      { id: '3', q: 'official:r05-a-013', u: 'fe-a-0401', ok: false, at: '2026-12-27T10:02:00+09:00' },
      { id: '4', q: 'space:o001', u: 'fe-a-0401', ok: false, at: '2026-12-27T10:03:00+09:00' },
      // old-only syllabus excluded from unit stats
      { id: '5', q: 'official:h25-am-01', u: 'fe-a-0401', ok: false, syllabus: 'old-only', at: '2026-12-27T10:04:00+09:00' },
    ],
    { pack: samplePack }
  );

  const s0401 = stats.get('fe-a-0401');
  assert.equal(s0401.total, 4);
  assert.equal(s0401.officialStats.total, 2);
  assert.equal(s0401.officialStats.correct, 1);

  const retries = resolveWrongQuizRetries('fe-a-0401', ['fe-site:12', 'space:o001', 'official:r05-a-013'], {}, samplePack);
  const feRetry = retries.find((r) => r.source === 'fe-site');
  const spRetry = retries.find((r) => r.source === 'space');
  assert.equal(feRetry.retry, 'ids');
  assert.ok(feRetry.href.includes('ids=12'));
  assert.equal(spRetry.retry, 'none');
  assert.equal(spRetry.href, null);
  assert.match(spRetry.note, /クイズスペースで解き直す/);

  // private-links sanitization rejects non-https and unknown units
  const cleanPrivate = sanitizePrivateLinksMap(
    {
      'fe-a-0101': [
        { chapter: 1, href: 'https://example.invalid/ch1' },
        { chapter: 2, href: 'javascript:alert(1)' },
      ],
      'fe-x-9999': [{ chapter: 9, href: 'https://example.invalid/bad' }],
    },
    new Set(['fe-a-0101'])
  );
  assert.equal(cleanPrivate['fe-a-0101'].length, 1);
  assert.equal(cleanPrivate['fe-a-0101'][0].label, '解説書 第1章');
  assert.equal('fe-x-9999' in cleanPrivate, false);
});
