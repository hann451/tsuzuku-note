import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  diffDays,
  formatDurationJa,
  formatElapsed,
  formatSessionDurationJa,
  getCalendarDayKey,
  getDayKey,
  getDurationMinutesFloor,
  isBeforeDayStart,
} from '../src/domain/daykey.js';
import { computeTodaySections, getSessionDurationMin } from '../src/domain/today.js';
import { prepareExportPackage } from '../src/domain/export.js';
import { createMemoryStore } from './helpers/memory-storage.js';

test('daykey: 03:59 belongs to previous day and 04:00 starts current day', () => {
  const beforeCutoff = new Date(2026, 11, 26, 3, 59, 59); // 2026-12-26 03:59:59 local
  const atCutoff = new Date(2026, 11, 26, 4, 0, 0);      // 2026-12-26 04:00:00 local

  assert.equal(getDayKey(beforeCutoff, 4), '2026-12-25');
  assert.equal(getDayKey(atCutoff, 4), '2026-12-26');
  assert.equal(getCalendarDayKey(beforeCutoff), '2026-12-26');
  assert.equal(getCalendarDayKey(atCutoff), '2026-12-26');
  assert.equal(isBeforeDayStart(new Date(2026, 11, 27, 0, 0, 0), 4), true);
  assert.equal(isBeforeDayStart(new Date(2026, 11, 27, 1, 6, 0), 4), true);
  assert.equal(isBeforeDayStart(new Date(2026, 11, 27, 3, 59, 59), 4), true);
  assert.equal(isBeforeDayStart(new Date(2026, 11, 27, 4, 0, 0), 4), false);
  assert.equal(isBeforeDayStart(new Date(2026, 11, 27, 23, 59, 0), 4), false);
  assert.equal(isBeforeDayStart(new Date(2026, 11, 27, 1, 0, 0), 0), false);
});

test('daykey: crosses month-end, non-leap Feb, leap Feb, and year-end boundaries', () => {
  // March 1 at 03:59 in non-leap year 2026 -> Feb 28
  assert.equal(getDayKey(new Date(2026, 2, 1, 3, 59, 0), 4), '2026-02-28');
  assert.equal(getDayKey(new Date(2026, 2, 1, 4, 0, 0), 4), '2026-03-01');

  // March 1 at 03:59 in leap year 2024 -> Feb 29
  assert.equal(getDayKey(new Date(2024, 2, 1, 3, 59, 0), 4), '2024-02-29');

  // May 1 at 02:30 -> April 30
  assert.equal(getDayKey(new Date(2026, 4, 1, 2, 30, 0), 4), '2026-04-30');

  // Jan 1 at 03:59 -> Dec 31 of previous year
  assert.equal(getDayKey(new Date(2027, 0, 1, 3, 59, 0), 4), '2026-12-31');
  assert.equal(getDayKey(new Date(2027, 0, 1, 4, 0, 0), 4), '2027-01-01');
});

test('addDays and diffDays handle month-ends and leap years accurately', () => {
  assert.equal(addDays('2026-01-31', 1), '2026-02-01');
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.equal(addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');

  assert.equal(diffDays('2026-12-26', '2026-12-28'), 2);
  assert.equal(diffDays('2026-12-26', '2026-12-26'), 0);
  assert.equal(diffDays('2026-12-26', '2026-12-24'), -2);
  assert.equal(diffDays('2026-12-26', '2027-01-08'), 13);
});

test('formatElapsed switches from mm:ss to h:mm:ss at 1 hour', () => {
  assert.deepEqual(formatElapsed(0), { text: '00:00', isLong: false });
  assert.deepEqual(formatElapsed(754000), { text: '12:34', isLong: false });
  assert.deepEqual(formatElapsed(3599000), { text: '59:59', isLong: false });
  assert.deepEqual(formatElapsed(3600000), { text: '1:00:00', isLong: true });
  assert.deepEqual(formatElapsed(5025000), { text: '1:23:45', isLong: true });
});

test('duration floor rule: <1 min displays 1分未満 and records 0 min; >=1 min floors without rounding', () => {
  assert.equal(getDurationMinutesFloor(2000), 0);
  assert.equal(getDurationMinutesFloor(59999), 0);
  assert.equal(getDurationMinutesFloor(60000), 1);
  assert.equal(getDurationMinutesFloor(119999), 1);
  assert.equal(getDurationMinutesFloor(120000), 2);

  assert.equal(formatSessionDurationJa(0), '0分');
  assert.equal(formatSessionDurationJa(2000), '1分未満');
  assert.equal(formatSessionDurationJa(59999), '1分未満');
  assert.equal(formatSessionDurationJa(60000), '1分');
  assert.equal(formatSessionDurationJa(119000), '1分');
  assert.equal(formatDurationJa(59.9), '59分');

  // Recorded session minutes match floored display
  assert.equal(
    getSessionDurationMin({
      startedAt: '2026-12-26T10:00:00+09:00',
      endedAt: '2026-12-26T10:00:02+09:00',
      pausedMs: 0,
    }),
    0
  );
  assert.equal(
    getSessionDurationMin({
      startedAt: '2026-12-26T10:00:00+09:00',
      endedAt: '2026-12-26T10:01:59+09:00',
      pausedMs: 0,
    }),
    1
  );
});

test('DK-04: getDayKey(02:00, null/undefined) vs callers defaulting dayStartHour ?? 4', async () => {
  const twoAm = new Date(2026, 11, 27, 2, 0, 0);
  // null coerces to 0 in < comparison -> calendar day
  assert.equal(getDayKey(twoAm, null), '2026-12-27');
  // undefined uses default parameter 4 -> previous study day
  assert.equal(getDayKey(twoAm, undefined), '2026-12-26');

  // prepareExportPackage and computeTodaySections default missing settings.dayStartHour via ?? 4
  const { store } = createMemoryStore();
  await store.init();
  const s = await store.getSettings();
  delete s.dayStartHour;
  await store.putSettings(s);
  const pkg = prepareExportPackage(store, twoAm);
  assert.equal(pkg.filename, 'tsuzuku-note-backup-2026-12-26.json');

  const sections = computeTodaySections({
    tasks: [],
    todos: [
      {
        id: 'td_late',
        title: '深夜完了',
        done: true,
        doneAt: new Date(2026, 11, 27, 2, 0, 0).toISOString(),
        deletedAt: null,
      },
    ],
    unitProgress: [],
    pack: null,
    dayLog: null,
    settings: {},
    todayKey: '2026-12-26',
  });
  assert.deepEqual(sections.todoAndAssignments.completedTodos.map((td) => td.id), ['td_late']);
});

test('DK-06: DST spring-forward boundary (2026-03-07..09) stays exact in addDays, diffDays, getDayKey', () => {
  assert.equal(addDays('2026-03-07', 1), '2026-03-08');
  assert.equal(diffDays('2026-03-07', '2026-03-09'), 2);
  assert.equal(getDayKey(new Date(2026, 2, 8, 3, 59, 0), 4), '2026-03-07');
});
