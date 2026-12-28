import { t } from '../i18n/ja.js';

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Compute local dayKey ("YYYY-MM-DD") respecting dayStartHour (default 4:00).
 * Never uses toISOString().slice(0, 10) because that converts to UTC.
 */
export function getDayKey(date = new Date(), dayStartHour = 4) {
  const d = date instanceof Date ? new Date(date.getTime()) : new Date(date);
  if (d.getHours() < dayStartHour) {
    d.setDate(d.getDate() - 1);
  }
  const y = d.getFullYear();
  const m = pad2(d.getMonth() + 1);
  const day = pad2(d.getDate());
  return `${y}-${m}-${day}`;
}

/**
 * Compute local calendar date key ("YYYY-MM-DD") without dayStartHour cutoff.
 * Used for real-world calendar deadlines (assignment dueOn, examDate) so late-night
 * 0:00–3:59 does not shift external deadlines by 1 day.
 */
export function getCalendarDayKey(date = new Date()) {
  return getDayKey(date, 0);
}

/**
 * Return true when local wall-clock time is before dayStartHour (e.g. 00:00–03:59),
 * meaning study-day date display treats it as the previous day.
 */
export function isBeforeDayStart(date = new Date(), dayStartHour = 4) {
  const cutoff = Number(dayStartHour) || 0;
  if (cutoff <= 0) return false;
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return false;
  return d.getHours() < cutoff;
}

/**
 * Return true if dayKey is a valid calendar date in "YYYY-MM-DD" format.
 */
export function isValidDayKey(dayKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayKey || ''));
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d, 12, 0, 0, 0);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/**
 * Parse a "YYYY-MM-DD" dayKey into a local Date anchored at 12:00:00 (DST-safe).
 */
export function parseDayKey(dayKey) {
  if (!isValidDayKey(dayKey)) {
    throw new Error(`Invalid dayKey: ${dayKey}`);
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayKey));
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0);
}

/**
 * Add an integer number of calendar days to a dayKey, crossing month/year/leap boundaries accurately.
 */
export function addDays(dayKey, days) {
  const d = parseDayKey(dayKey);
  d.setDate(d.getDate() + Number(days));
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Integer calendar day difference (toDayKey - fromDayKey).
 * Positive when toDayKey is in the future, 0 when equal, negative when overdue.
 */
export function diffDays(fromDayKey, toDayKey) {
  const from = parseDayKey(fromDayKey);
  const to = parseDayKey(toDayKey);
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY);
}

/**
 * Format a local Date with local timezone offset, e.g. "2026-12-26T21:40:00+09:00".
 */
export function formatLocalISO(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = pad2(d.getMonth() + 1);
  const day = pad2(d.getDate());
  const hh = pad2(d.getHours());
  const mm = pad2(d.getMinutes());
  const ss = pad2(d.getSeconds());
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absOffset = Math.abs(offsetMin);
  const oh = pad2(Math.floor(absOffset / 60));
  const om = pad2(absOffset % 60);
  return `${y}-${m}-${day}T${hh}:${mm}:${ss}${sign}${oh}:${om}`;
}

/**
 * Format dayKey as Japanese date heading, e.g. "12月26日（土）".
 */
export function formatDayKeyJa(dayKey) {
  const d = parseDayKey(dayKey);
  const weekdays = t('time.weekdays');
  const w = Array.isArray(weekdays) ? weekdays[d.getDay()] : '';
  return `${d.getMonth() + 1}月${d.getDate()}日（${w}）`;
}

/**
 * Format dayKey compactly, e.g. "1/8（金）".
 */
export function formatShortDateJa(dayKey) {
  const d = parseDayKey(dayKey);
  const weekdays = t('time.weekdays');
  const w = Array.isArray(weekdays) ? weekdays[d.getDay()] : '';
  return `${d.getMonth() + 1}/${d.getDate()}（${w}）`;
}

/**
 * Format local clock time as "HH:MM".
 */
export function formatTimeHHMM(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Format Japanese time as "H時MM分" (for stale session confirmation).
 */
export function formatTimeJa(date) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getHours()}時${pad2(d.getMinutes())}分`;
}

/**
 * Format relative timestamp for Resume card: "今日 14:20", "昨日 22:40", or "12/24 21:00".
 */
export function formatRelativeDateTimeJa(isoOrMs, now = new Date(), dayStartHour = 4) {
  const d = isoOrMs instanceof Date ? isoOrMs : new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  const targetDay = getDayKey(d, dayStartHour);
  const today = getDayKey(now, dayStartHour);
  const delta = diffDays(targetDay, today);
  const timeStr = formatTimeHHMM(d);
  if (delta === 0) return t('time.todayAt', { time: timeStr });
  if (delta === 1) return t('time.yesterdayAt', { time: timeStr });
  return `${d.getMonth() + 1}/${d.getDate()} ${timeStr}`;
}

/**
 * Compute floored duration in whole minutes from elapsed milliseconds.
 */
export function getDurationMinutesFloor(effectiveMs) {
  const ms = Number(effectiveMs) || 0;
  if (ms <= 0) return 0;
  return Math.floor(ms / 60000);
}

/**
 * Format duration in minutes as "0分", "45分", "1時間", "1時間20分" (using floor, never round).
 */
export function formatDurationJa(totalMinutes) {
  const mins = Math.max(0, Math.floor(Number(totalMinutes) || 0));
  if (mins === 0) return t('time.zero');
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return t('time.minutes', { m });
  if (m === 0) return t('time.hours', { h });
  return t('time.hoursMinutes', { h, m });
}

/**
 * Format a session's effective duration in milliseconds:
 * - >0 and <60000ms -> "1分未満"
 * - >=60000ms -> floored minutes via formatDurationJa
 * - 0 -> "0分"
 */
export function formatSessionDurationJa(effectiveMs) {
  const ms = Number(effectiveMs) || 0;
  if (ms > 0 && ms < 60000) {
    return t('time.underOneMinute');
  }
  return formatDurationJa(getDurationMinutesFloor(ms));
}

/**
 * Format elapsed milliseconds as mm:ss (< 1h) or h:mm:ss (>= 1h).
 */
export function formatElapsed(elapsedMs) {
  const totalSec = Math.max(0, Math.floor((Number(elapsedMs) || 0) / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) {
    return {
      text: `${hours}:${pad2(minutes)}:${pad2(seconds)}`,
      isLong: true,
    };
  }
  return {
    text: `${pad2(minutes)}:${pad2(seconds)}`,
    isLong: false,
  };
}

/**
 * Return the dayKey of the upcoming Friday (if today is Friday, returns next Friday +7d).
 */
export function getUpcomingFriday(todayKey) {
  const d = parseDayKey(todayKey);
  const day = d.getDay(); // 0=Sun .. 5=Fri .. 6=Sat
  const offset = day < 5 ? 5 - day : 5 + (7 - day);
  return addDays(todayKey, offset);
}

/**
 * Pure visibility rerender predicate (DK-03):
 * Returns true when study-day or calendar-day changed since last render and route is not '/session'.
 */
export function shouldRerenderOnVisible({
  lastRenderedDayKey,
  lastRenderedCalendarDayKey,
  now = new Date(),
  dayStartHour = 4,
  currentRoute = null,
} = {}) {
  if (currentRoute === '/session') return false;
  const effectiveHour = dayStartHour ?? 4;
  const currentDayKey = getDayKey(now, effectiveHour);
  const currentCalendarDayKey = getCalendarDayKey(now);
  return Boolean(
    (lastRenderedDayKey && currentDayKey !== lastRenderedDayKey) ||
      (lastRenderedCalendarDayKey && currentCalendarDayKey !== lastRenderedCalendarDayKey)
  );
}
