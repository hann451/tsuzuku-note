import test from 'node:test';
import assert from 'node:assert/strict';
import { formatLocalISO, getDayKey } from '../src/domain/daykey.js';
import {
  computeHeatmapData,
  computeMonthlyStudyDays,
  computeStreak,
  computeWeeklySummary,
  countUnexportedSessions,
  getBackupWarningDays,
  getHeatmapLevel,
  UNEXPORTED_SESSION_WARN_THRESHOLD,
} from '../src/domain/streak.js';

function makeSession(dayKey, minutes, trackId = 'exam', extra = {}) {
  const end = new Date(`${dayKey}T21:00:00+09:00`);
  const start = new Date(end.getTime() - minutes * 60000);
  return {
    id: `s_${dayKey}_${trackId}_${minutes}`,
    trackId,
    dayKey,
    startedAt: start.toISOString(),
    endedAt: end.toISOString(),
    pausedMs: 0,
    deletedAt: null,
    ...extra,
  };
}

test('computeStreak: counts consecutive days including min-line rescue days', () => {
  const todayKey = '2026-12-26';
  const sessions = [
    makeSession('2026-12-26', 30),
    // 2026-12-25: no session, rescued by minLineDone
    makeSession('2026-12-24', 45),
    // 2026-12-23: sub-minute session (30s -> 0 min) + minLineDone -> counts as min-line day
    {
      id: 's_submin',
      trackId: 'exam',
      dayKey: '2026-12-23',
      startedAt: '2026-12-23T21:00:00+09:00',
      endedAt: '2026-12-23T21:00:30+09:00',
      pausedMs: 0,
      deletedAt: null,
    },
    // gap on 2026-12-22 breaks streak
    makeSession('2026-12-21', 60),
  ];
  const dayLogs = [
    { id: '2026-12-25', minLineDone: true, deletedAt: null },
    { id: '2026-12-23', minLineDone: true, deletedAt: null },
  ];

  const res = computeStreak({ sessions, dayLogs, todayKey });
  assert.deepEqual(res, { streakDays: 4, minLineDays: 2, activeToday: true });
});

test('computeStreak: continues from yesterday if today has no activity yet', () => {
  const todayKey = '2026-12-26';
  const sessions = [
    makeSession('2026-12-25', 20),
    makeSession('2026-12-24', 15),
  ];
  const res = computeStreak({ sessions, dayLogs: [], todayKey });
  assert.deepEqual(res, { streakDays: 2, minLineDays: 0, activeToday: false });
});

test('computeStreak: sub-minute session without minLineDone does NOT sustain streak', () => {
  const todayKey = '2026-12-26';
  const sessions = [
    {
      id: 's_2sec',
      trackId: 'exam',
      dayKey: '2026-12-26',
      startedAt: '2026-12-26T10:00:00+09:00',
      endedAt: '2026-12-26T10:00:02+09:00',
      pausedMs: 0,
      deletedAt: null,
    },
  ];
  const res = computeStreak({ sessions, dayLogs: [], todayKey });
  assert.deepEqual(res, { streakDays: 0, minLineDays: 0, activeToday: false });
});

test('computeWeeklySummary: sums current Mon..Sun week and detects target presence', () => {
  // 2026-12-26 is Saturday -> Mon is 2026-12-21, Sun is 2026-12-27
  const todayKey = '2026-12-26';
  const sessions = [
    makeSession('2026-12-20', 90, 'exam'), // previous Sunday (excluded)
    makeSession('2026-12-21', 45, 'exam'),
    makeSession('2026-12-24', 30, 'research'),
    makeSession('2026-12-26', 25, 'assignment'),
  ];

  const noTarget = computeWeeklySummary({
    sessions,
    todayKey,
    weeklyTargetMin: { exam: null, research: null, assignment: null },
  });
  assert.equal(noTarget.weekStart, '2026-12-21');
  assert.equal(noTarget.totalMin, 100);
  assert.equal(noTarget.hasTarget, false);

  const withTarget = computeWeeklySummary({
    sessions,
    todayKey,
    weeklyTargetMin: { exam: 300, research: 180, assignment: 120 },
  });
  assert.equal(withTarget.hasTarget, true);
  assert.equal(withTarget.targetTotalMin, 600);
});

test('computeHeatmapData: aggregates 12w and 26w grids with 5 intensity levels', () => {
  assert.equal(getHeatmapLevel(0), 0);
  assert.equal(getHeatmapLevel(1), 1);
  assert.equal(getHeatmapLevel(15), 1);
  assert.equal(getHeatmapLevel(16), 2);
  assert.equal(getHeatmapLevel(45), 2);
  assert.equal(getHeatmapLevel(46), 3);
  assert.equal(getHeatmapLevel(90), 3);
  assert.equal(getHeatmapLevel(91), 4);

  const todayKey = '2026-12-26'; // Saturday -> Sunday 2026-12-27 is future
  const sessions = [
    makeSession('2026-12-26', 45, 'exam'),
    makeSession('2026-12-26', 50, 'research'), // total 95 -> level 4
    makeSession('2026-12-25', 10, 'assignment'), // level 1
    makeSession('2026-12-24', 30, 'exam'), // level 2
    makeSession('2026-12-23', 60, 'exam'), // level 3
  ];

  const hm12 = computeHeatmapData({ sessions, dayLogs: [], todayKey, weeks: 12 });
  assert.equal(hm12.columns.length, 12);
  assert.equal(hm12.cells.length, 84);

  const byDay = new Map(hm12.cells.map((c) => [c.dayKey, c]));
  assert.equal(byDay.get('2026-12-26').minutes, 95);
  assert.equal(byDay.get('2026-12-26').level, 4);
  assert.equal(byDay.get('2026-12-26').isToday, true);
  assert.equal(byDay.get('2026-12-27').isFuture, true);
  assert.equal(byDay.get('2026-12-25').level, 1);
  assert.equal(byDay.get('2026-12-24').level, 2);
  assert.equal(byDay.get('2026-12-23').level, 3);
  assert.equal(byDay.get('2026-12-22').level, 0);

  const hm26 = computeHeatmapData({ sessions, dayLogs: [], todayKey, weeks: 26 });
  assert.equal(hm26.columns.length, 26);
  assert.equal(hm26.cells.length, 182);
});

test('getBackupWarningDays: warns only when > 7 days since last export', () => {
  const now = new Date(2026, 11, 26, 12, 0, 0); // 2026-12-26 12:00 local
  const sevenDaysAgo = formatLocalISO(new Date(2026, 11, 19, 12, 0, 0));
  const eightDaysAgo = formatLocalISO(new Date(2026, 11, 18, 12, 0, 0));
  const oldCreated = formatLocalISO(new Date(2026, 11, 1, 12, 0, 0));

  assert.equal(
    getBackupWarningDays({ lastExportAt: sevenDaysAgo, dayStartHour: 4 }, {}, now),
    null // 7 days exactly -> not over 7
  );
  assert.equal(
    getBackupWarningDays({ lastExportAt: eightDaysAgo, dayStartHour: 4 }, {}, now),
    8
  );
  assert.equal(
    getBackupWarningDays({ lastExportAt: null, dayStartHour: 4 }, { demoMode: true, createdAt: oldCreated }, now),
    null // demo mode does not nag
  );
});

test('countUnexportedSessions: counts non-deleted sessions after lastExportAt and resets after export', () => {
  const s1 = makeSession('2026-12-20', 30, 'exam', {
    id: 's1',
    createdAt: '2026-12-20T21:00:00+09:00',
    endedAt: '2026-12-20T21:00:00+09:00',
  });
  const s2 = makeSession('2026-12-21', 30, 'exam', {
    id: 's2',
    createdAt: '2026-12-21T21:00:00+09:00',
    endedAt: '2026-12-21T21:00:00+09:00',
  });
  const s3 = makeSession('2026-12-22', 30, 'exam', {
    id: 's3',
    createdAt: '2026-12-22T21:00:00+09:00',
    endedAt: '2026-12-22T21:00:00+09:00',
  });
  const s4 = makeSession('2026-12-23', 30, 'exam', {
    id: 's4',
    createdAt: '2026-12-23T21:00:00+09:00',
    endedAt: '2026-12-23T21:00:00+09:00',
  });
  const s5 = makeSession('2026-12-24', 30, 'exam', {
    id: 's5',
    createdAt: '2026-12-24T21:00:00+09:00',
    endedAt: '2026-12-24T21:00:00+09:00',
  });
  const sDeleted = makeSession('2026-12-25', 30, 'exam', {
    id: 's_del',
    createdAt: '2026-12-25T21:00:00+09:00',
    endedAt: '2026-12-25T21:00:00+09:00',
    deletedAt: '2026-12-25T21:05:00+09:00',
  });

  // Never exported: counts all 5 non-deleted sessions
  assert.equal(UNEXPORTED_SESSION_WARN_THRESHOLD, 5);
  assert.equal(countUnexportedSessions([s1, s2, s3, s4, s5, sDeleted], null), 5);

  // Exported after s3 -> only s4 and s5 remain unexported
  assert.equal(
    countUnexportedSessions([s1, s2, s3, s4, s5, sDeleted], '2026-12-22T21:00:00+09:00'),
    2
  );

  // Exported at/after s5 -> count resets to 0
  assert.equal(
    countUnexportedSessions([s1, s2, s3, s4, s5, sDeleted], '2026-12-24T21:00:00+09:00'),
    0
  );

  // Retroactive manual session added after lastExportAt is counted via createdAt
  const sRetro = {
    id: 's_retro',
    trackId: 'research',
    dayKey: '2026-12-19',
    startedAt: '2026-12-19T11:30:00+09:00',
    endedAt: '2026-12-19T12:00:00+09:00',
    createdAt: '2026-12-25T10:00:00+09:00',
    pausedMs: 0,
    deletedAt: null,
  };
  assert.equal(
    countUnexportedSessions([s1, s2, s3, s4, s5, sRetro], '2026-12-24T21:00:00+09:00'),
    1
  );
});

test('computeMonthlyStudyDays: counts distinct active days in current month (>=1 min or minLineDone)', () => {
  const todayKey = '2026-12-26';
  const sessions = [
    makeSession('2026-11-30', 60), // previous month -> excluded
    makeSession('2026-12-01', 20), // counted (#1)
    makeSession('2026-12-01', 15, 'research'), // same day -> deduplicated
    makeSession('2026-12-10', 30), // counted (#2) + also minLineDone -> deduplicated
    // Sub-minute without minLineDone -> excluded
    {
      id: 's_sub',
      trackId: 'exam',
      dayKey: '2026-12-15',
      startedAt: '2026-12-15T10:00:00+09:00',
      endedAt: '2026-12-15T10:00:40+09:00',
      pausedMs: 0,
      deletedAt: null,
    },
    // Deleted session -> excluded
    makeSession('2026-12-18', 45, 'exam', { deletedAt: '2026-12-18T22:00:00+09:00' }),
    // Future day -> excluded
    makeSession('2026-12-27', 30),
  ];
  const dayLogs = [
    { id: '2026-12-10', minLineDone: true, deletedAt: null }, // same day as session
    { id: '2026-12-20', minLineDone: true, deletedAt: null }, // min-line only -> counted (#3)
    { id: '2026-11-29', minLineDone: true, deletedAt: null }, // previous month -> excluded
  ];

  assert.equal(computeMonthlyStudyDays({ sessions, dayLogs, todayKey }), 3);
});

test('DK-09: session ended at 01:00 counts as activeToday on the 04:00 study day', () => {
  const at1am = new Date(2026, 11, 27, 1, 0, 0);
  const studyDayKey = getDayKey(at1am, 4); // 2026-12-26
  const start = new Date(at1am.getTime() - 20 * 60000);
  const sessions = [
    {
      id: 's_1am',
      trackId: 'exam',
      dayKey: studyDayKey,
      startedAt: formatLocalISO(start),
      endedAt: formatLocalISO(at1am),
      pausedMs: 0,
      deletedAt: null,
    },
  ];
  const res = computeStreak({ sessions, dayLogs: [], todayKey: studyDayKey });
  assert.equal(res.activeToday, true);
  assert.equal(res.streakDays, 1);
});
