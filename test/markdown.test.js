import test from 'node:test';
import assert from 'node:assert/strict';
import { generateDailyMarkdown } from '../src/domain/markdown.js';

const samplePack = {
  packId: 'sample-pack',
  examName: 'サンプル試験',
  shortName: 'サンプル資格',
  units: [
    { id: 'u-1', title: '基数変換' },
  ],
};

test('generateDailyMarkdown: matches Design 1-6 format with tracks, titles, nextStep, and total', () => {
  const sessions = [
    {
      id: 's1',
      trackId: 'exam',
      ref: { type: 'unit', id: 'u-1', packId: 'sample-pack' },
      startedAt: '2026-12-26T20:00:00+09:00',
      endedAt: '2026-12-26T20:45:00+09:00',
      pausedMs: 0,
      nextStep: '2の補数の練習から',
      dayKey: '2026-12-26',
      deletedAt: null,
    },
    {
      id: 's2',
      trackId: 'research',
      ref: null,
      startedAt: '2026-12-26T21:00:00+09:00',
      endedAt: '2026-12-26T21:25:00+09:00',
      pausedMs: 0,
      nextStep: null,
      dayKey: '2026-12-26',
      deletedAt: null,
    },
    {
      id: 's3',
      trackId: 'assignment',
      ref: null,
      startedAt: '2026-12-26T21:30:00+09:00',
      endedAt: '2026-12-26T21:40:00+09:00',
      pausedMs: 0,
      nextStep: null,
      dayKey: '2026-12-26',
      deletedAt: null,
    },
    // Session on another day is excluded
    {
      id: 's_other',
      trackId: 'exam',
      ref: null,
      startedAt: '2026-12-25T21:00:00+09:00',
      endedAt: '2026-12-25T22:00:00+09:00',
      pausedMs: 0,
      dayKey: '2026-12-25',
      deletedAt: null,
    },
  ];

  const md = generateDailyMarkdown({
    todayKey: '2026-12-26',
    sessions,
    tasks: [],
    pack: samplePack,
    settings: { tracks: [{ id: 'exam', label: '' }, { id: 'research', label: '' }, { id: 'assignment', label: '' }] },
  });

  assert.equal(
    md,
    [
      '## 学習ログ 2026-12-26',
      '- サンプル資格 45分（基数変換） 次：2の補数の練習から',
      '- 研究 25分',
      '- 課題 10分',
      '合計 1時間20分',
    ].join('\n')
  );
});

test('generateDailyMarkdown: handles sub-minute sessions and empty days consistently', () => {
  const subMinSessions = [
    {
      id: 's_short',
      trackId: 'assignment',
      ref: { type: 'task', id: 't1' },
      startedAt: '2026-12-26T10:00:00+09:00',
      endedAt: '2026-12-26T10:00:02+09:00',
      pausedMs: 0,
      dayKey: '2026-12-26',
      deletedAt: null,
    },
  ];

  const mdSub = generateDailyMarkdown({
    todayKey: '2026-12-26',
    sessions: subMinSessions,
    tasks: [{ id: 't1', title: 'レポート第3回' }],
    pack: samplePack,
    settings: {},
  });

  assert.equal(
    mdSub,
    [
      '## 学習ログ 2026-12-26',
      '- 課題 1分未満（レポート第3回）',
      '合計 1分未満',
    ].join('\n')
  );

  const mdEmpty = generateDailyMarkdown({
    todayKey: '2026-12-26',
    sessions: [],
    tasks: [],
    pack: samplePack,
    settings: {},
  });

  assert.equal(
    mdEmpty,
    ['## 学習ログ 2026-12-26', '- 記録なし', '合計 0分'].join('\n')
  );
});
