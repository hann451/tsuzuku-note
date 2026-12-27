import { addDays, diffDays, getDayKey, parseDayKey } from './daykey.js';
import { getSessionEffectiveMs } from './today.js';

/**
 * Return the Monday dayKey of the calendar week containing `dayKey`.
 */
export function getWeekStartDayKey(dayKey) {
  const d = parseDayKey(dayKey);
  const dow = d.getDay(); // 0=Sun .. 6=Sat
  const offsetFromMonday = (dow + 6) % 7;
  return addDays(dayKey, -offsetFromMonday);
}

/**
 * Aggregate total study minutes per dayKey from non-deleted sessions.
 * Sums whole seconds per day before flooring to minutes (P2-10).
 */
export function aggregateMinutesByDay(sessions = []) {
  const secMap = new Map();
  for (const s of sessions) {
    if (!s || s.deletedAt || !s.dayKey) continue;
    const sec = Math.floor(getSessionEffectiveMs(s) / 1000);
    secMap.set(s.dayKey, (secMap.get(s.dayKey) || 0) + sec);
  }
  const map = new Map();
  for (const [dk, sec] of secMap.entries()) {
    map.set(dk, Math.floor(sec / 60));
  }
  return map;
}

/**
 * Build a set of dayKeys where minLineDone is true.
 */
export function collectMinLineDays(dayLogs = []) {
  const set = new Set();
  for (const log of dayLogs) {
    if (!log || log.deletedAt || !log.id) continue;
    if (log.minLineDone) set.add(log.id);
  }
  return set;
}

/**
 * Compute consecutive study streak using local dayKey (Design 1-6, 2-D).
 * Condition: >= 1 minute of floored sessions on a dayKey OR minLineDone === true.
 * If today is not yet active, streak continues from yesterday so morning display stays honest.
 * Returns { streakDays, minLineDays, activeToday }.
 */
export function computeStreak({ sessions = [], dayLogs = [], todayKey }) {
  if (!todayKey) {
    return { streakDays: 0, minLineDays: 0, activeToday: false };
  }
  const minsByDay = aggregateMinutesByDay(sessions);
  const minLineSet = collectMinLineDays(dayLogs);

  const isActive = (dk) => (minsByDay.get(dk) || 0) >= 1 || minLineSet.has(dk);

  const activeToday = isActive(todayKey);
  let cursor = activeToday ? todayKey : addDays(todayKey, -1);

  if (!isActive(cursor)) {
    return { streakDays: 0, minLineDays: 0, activeToday: false };
  }

  let streakDays = 0;
  let minLineDays = 0;
  const MAX_LOOKBACK = 3660;

  while (streakDays < MAX_LOOKBACK && isActive(cursor)) {
    streakDays += 1;
    const mins = minsByDay.get(cursor) || 0;
    if (mins < 1 && minLineSet.has(cursor)) {
      minLineDays += 1;
    }
    cursor = addDays(cursor, -1);
  }

  return { streakDays, minLineDays, activeToday };
}

/**
 * Count distinct study days in the current month (same YYYY-MM as todayKey)
 * where there is >= 1 floored study minute OR minLineDone === true.
 */
export function computeMonthlyStudyDays({ sessions = [], dayLogs = [], todayKey }) {
  if (!todayKey || typeof todayKey !== 'string' || todayKey.length < 7) {
    return 0;
  }
  const monthPrefix = todayKey.slice(0, 7);
  const minsByDay = aggregateMinutesByDay(sessions);
  const minLineSet = collectMinLineDays(dayLogs);

  const activeDays = new Set();
  for (const [dk, mins] of minsByDay.entries()) {
    if (dk.startsWith(monthPrefix) && dk <= todayKey && mins >= 1) {
      activeDays.add(dk);
    }
  }
  for (const dk of minLineSet) {
    if (dk.startsWith(monthPrefix) && dk <= todayKey) {
      activeDays.add(dk);
    }
  }
  return activeDays.size;
}

export const UNEXPORTED_SESSION_WARN_THRESHOLD = 5;

function parseIsoMs(iso) {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Count non-deleted sessions created/ended after settings.lastExportAt.
 * When lastExportAt is null/empty, counts all non-deleted sessions.
 * Exporting updates lastExportAt so the count resets to 0.
 */
export function countUnexportedSessions(sessions = [], lastExportAt = null) {
  const lastExportMs = parseIsoMs(lastExportAt);
  let count = 0;

  for (const s of sessions || []) {
    if (!s || s.deletedAt) continue;
    if (!lastExportAt || lastExportMs === 0) {
      count += 1;
      continue;
    }
    const ts = Math.max(
      parseIsoMs(s.createdAt),
      parseIsoMs(s.endedAt),
      parseIsoMs(s.startedAt)
    );
    if (ts > lastExportMs) {
      count += 1;
    }
  }
  return count;
}

/**
 * Compute current week (Mon..Sun) total minutes and optional target comparison (Design 1-6).
 */
export function computeWeeklySummary({ sessions = [], todayKey, weeklyTargetMin = null }) {
  const weekStart = getWeekStartDayKey(todayKey);
  const weekEnd = addDays(weekStart, 6);
  const secByTrack = { exam: 0, research: 0, assignment: 0 };
  let totalSec = 0;

  for (const s of sessions) {
    if (!s || s.deletedAt || !s.dayKey) continue;
    if (s.dayKey < weekStart || s.dayKey > weekEnd) continue;
    const sec = Math.floor(getSessionEffectiveMs(s) / 1000);
    totalSec += sec;
    if (s.trackId && Object.prototype.hasOwnProperty.call(secByTrack, s.trackId)) {
      secByTrack[s.trackId] += sec;
    }
  }

  const byTrack = {
    exam: Math.floor(secByTrack.exam / 60),
    research: Math.floor(secByTrack.research / 60),
    assignment: Math.floor(secByTrack.assignment / 60),
  };
  const totalMin = Math.floor(totalSec / 60);

  let targetTotalMin = 0;
  if (weeklyTargetMin && typeof weeklyTargetMin === 'object') {
    for (const k of ['exam', 'research', 'assignment']) {
      const v = Number(weeklyTargetMin[k]);
      if (Number.isFinite(v) && v > 0) {
        targetTotalMin += Math.floor(v);
      }
    }
  }

  return {
    weekStart,
    weekEnd,
    totalMin,
    byTrack,
    targetTotalMin: targetTotalMin > 0 ? targetTotalMin : null,
    hasTarget: targetTotalMin > 0,
  };
}

/**
 * Map study minutes to 5 monochrome heatmap levels (0..4) (Design 3-2):
 * 0: 0 min (border only)
 * 1: 1..15 min
 * 2: 16..45 min
 * 3: 46..90 min
 * 4: 91+ min
 */
export function getHeatmapLevel(minutes) {
  const m = Math.max(0, Math.floor(Number(minutes) || 0));
  if (m === 0) return 0;
  if (m <= 15) return 1;
  if (m <= 45) return 2;
  if (m <= 90) return 3;
  return 4;
}

/**
 * Build a `weeks` x 7 (Mon..Sun) heatmap matrix ending on the week containing `todayKey`.
 */
export function computeHeatmapData({ sessions = [], dayLogs = [], todayKey, weeks = 12 }) {
  const weekCount = Math.max(1, Math.floor(Number(weeks) || 12));
  const minsByDay = aggregateMinutesByDay(sessions);
  const minLineSet = collectMinLineDays(dayLogs);

  const currentWeekMonday = getWeekStartDayKey(todayKey);
  const startMonday = addDays(currentWeekMonday, -(weekCount - 1) * 7);

  const columns = [];
  const cells = [];

  for (let w = 0; w < weekCount; w += 1) {
    const col = [];
    for (let d = 0; d < 7; d += 1) {
      const dk = addDays(startMonday, w * 7 + d);
      const minutes = minsByDay.get(dk) || 0;
      const minLineDone = minLineSet.has(dk);
      const cell = {
        dayKey: dk,
        minutes,
        minLineDone,
        level: getHeatmapLevel(minutes),
        isFuture: dk > todayKey,
        isToday: dk === todayKey,
        weekdayIndex: d, // 0=Mon .. 6=Sun
      };
      col.push(cell);
      cells.push(cell);
    }
    columns.push(col);
  }

  return {
    weeks: weekCount,
    startDayKey: startMonday,
    endDayKey: addDays(currentWeekMonday, 6),
    columns,
    cells,
  };
}

/**
 * Return number of days since last export if > 7 days (Design 1-7 backup warning), else null.
 */
export function getBackupWarningDays(settings = {}, meta = {}, now = new Date()) {
  const dayStartHour = settings?.dayStartHour ?? 4;
  const todayKey = getDayKey(now, dayStartHour);

  if (settings?.lastExportAt) {
    const exportedDate = new Date(settings.lastExportAt);
    if (!Number.isNaN(exportedDate.getTime())) {
      const exportDayKey = getDayKey(exportedDate, dayStartHour);
      const days = diffDays(exportDayKey, todayKey);
      return days > 7 ? days : null;
    }
  }

  if (!meta?.demoMode && meta?.createdAt) {
    const createdDate = new Date(meta.createdAt);
    if (!Number.isNaN(createdDate.getTime())) {
      const createdDayKey = getDayKey(createdDate, dayStartHour);
      const days = diffDays(createdDayKey, todayKey);
      return days > 7 ? days : null;
    }
  }

  return null;
}
