import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildObsidianUri,
  computeDailyPaceMin,
  groupAssignments,
  normalizeObsidianInput,
} from '../src/domain/plan.js';

test('computeDailyPaceMin: computes ceiling daily pace from estimate and remaining days', () => {
  // 120 min over 6 days = 20 min/day
  assert.equal(computeDailyPaceMin(120, '2026-12-26', '2027-01-01'), 20);
  // 100 min over 13 days = ceil(7.69) = 8 min/day
  assert.equal(computeDailyPaceMin(100, '2026-12-26', '2027-01-08'), 8);
  // Due today or overdue -> treated as 1 remaining day
  assert.equal(computeDailyPaceMin(45, '2026-12-26', '2026-12-26'), 45);
  assert.equal(computeDailyPaceMin(45, '2026-12-26', '2026-12-24'), 45);
  // Missing estimate or dueOn -> null
  assert.equal(computeDailyPaceMin(null, '2026-12-26', '2027-01-08'), null);
  assert.equal(computeDailyPaceMin(0, '2026-12-26', '2027-01-08'), null);
  assert.equal(computeDailyPaceMin(60, '2026-12-26', null), null);
});

test('groupAssignments: splits overdue, thisWeek, later, noDue, completed', () => {
  const todayKey = '2026-12-26';
  const tasks = [
    { id: 't_over', trackId: 'assignment', title: '期限切れ', dueOn: '2026-12-24', status: 'open' },
    { id: 't_today', trackId: 'assignment', title: '今日', dueOn: '2026-12-26', status: 'open' },
    { id: 't_week', trackId: 'assignment', title: '今週', dueOn: '2027-01-01', status: 'open' },
    { id: 't_later', trackId: 'assignment', title: '来週以降', dueOn: '2027-01-08', status: 'open' },
    { id: 't_nodue', trackId: 'assignment', title: '期限なし', dueOn: null, status: 'open' },
    { id: 't_done', trackId: 'assignment', title: '完了', dueOn: '2026-12-20', status: 'done' },
    { id: 'r_1', trackId: 'research', title: '研究', dueOn: '2026-12-27', status: 'open' },
  ];

  const g = groupAssignments(tasks, todayKey);
  assert.deepEqual(g.overdue.map((x) => x.id), ['t_over']);
  assert.deepEqual(g.thisWeek.map((x) => x.id), ['t_today', 't_week']);
  assert.deepEqual(g.later.map((x) => x.id), ['t_later']);
  assert.deepEqual(g.noDue.map((x) => x.id), ['t_nodue']);
  assert.deepEqual(g.completed.map((x) => x.id), ['t_done']);
});

test('buildObsidianUri and normalizeObsidianInput: encode vault and file with encodeURIComponent', () => {
  const uri = buildObsidianUri('学習ノート', '研究/先行研究メモ 2026');
  assert.equal(
    uri,
    `obsidian://open?vault=${encodeURIComponent('学習ノート')}&file=${encodeURIComponent('研究/先行研究メモ 2026')}`
  );

  // Plain file name uses default vault
  const fromName = normalizeObsidianInput('第1章メモ', 'MyVault');
  assert.equal(
    fromName,
    `obsidian://open?vault=MyVault&file=${encodeURIComponent('第1章メモ')}`
  );

  // Already an obsidian:// URI with Japanese characters gets safely encoded
  const fromRawUri = normalizeObsidianInput('obsidian://open?vault=学習&file=ノートA');
  assert.equal(
    fromRawUri,
    `obsidian://open?vault=${encodeURIComponent('学習')}&file=${encodeURIComponent('ノートA')}`
  );

  assert.equal(normalizeObsidianInput('   ', 'MyVault'), null);
});
