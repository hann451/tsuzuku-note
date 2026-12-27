import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldRerenderOnVisible } from '../src/domain/daykey.js';

test('DK-03: shouldRerenderOnVisible detects study-day and calendar-day crossings while skipping /session', () => {
  // (a) Rendered at 03:59 (dayKey 12/26, cal 12/27) -> resumed at 04:01 (dayKey 12/27, cal 12/27) -> true
  assert.equal(
    shouldRerenderOnVisible({
      lastRenderedDayKey: '2026-12-26',
      lastRenderedCalendarDayKey: '2026-12-27',
      now: new Date(2026, 11, 27, 4, 1, 0),
      dayStartHour: 4,
      currentRoute: '/today',
    }),
    true
  );

  // (b) Rendered at 23:59 (dayKey 12/26, cal 12/26) -> resumed at 00:01 (dayKey 12/26, cal 12/27) -> true
  assert.equal(
    shouldRerenderOnVisible({
      lastRenderedDayKey: '2026-12-26',
      lastRenderedCalendarDayKey: '2026-12-26',
      now: new Date(2026, 11, 27, 0, 1, 0),
      dayStartHour: 4,
      currentRoute: '/today',
    }),
    true
  );

  // (c) Rendered at 10:00 -> resumed at 10:05 same day -> false
  assert.equal(
    shouldRerenderOnVisible({
      lastRenderedDayKey: '2026-12-27',
      lastRenderedCalendarDayKey: '2026-12-27',
      now: new Date(2026, 11, 27, 10, 5, 0),
      dayStartHour: 4,
      currentRoute: '/today',
    }),
    false
  );

  // (d) Same as (a) but currently on /session -> false
  assert.equal(
    shouldRerenderOnVisible({
      lastRenderedDayKey: '2026-12-26',
      lastRenderedCalendarDayKey: '2026-12-27',
      now: new Date(2026, 11, 27, 4, 1, 0),
      dayStartHour: 4,
      currentRoute: '/session',
    }),
    false
  );
});
