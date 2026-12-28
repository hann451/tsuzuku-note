import { addDays, diffDays, formatLocalISO, formatShortDateJa, getCalendarDayKey, getDayKey, isValidDayKey, parseDayKey } from './daykey.js';
import { computeReviewQueue } from './review.js';
import { computeActiveElapsedMs } from './session.js';

export const ASSIGNMENT_SECTION_LIMIT = 3;
export const TODO_VISIBLE_LIMIT = 3;
export const EXAM_SECTION_LIMIT = 3;
export const RESEARCH_SECTION_LIMIT = 2;

export function makeTargetKey(ref) {
  if (!ref || !ref.type) return null;
  if (ref.type === 'task' && ref.id) return `task:${ref.id}`;
  if (ref.type === 'unit' && ref.id) return `unit:${ref.packId || ''}:${ref.id}`;
  return null;
}

/**
 * Compute session effective elapsed milliseconds from startedAt, endedAt, pausedMs.
 */
export function getSessionEffectiveMs(session) {
  if (!session || session.deletedAt) return 0;
  if (typeof session.durationMin === 'number' && !session.startedAt) {
    return Math.max(0, Math.floor(session.durationMin) * 60000);
  }
  const start = new Date(session.startedAt).getTime();
  const end = new Date(session.endedAt).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return Math.max(0, end - start - (Number(session.pausedMs) || 0));
}

/**
 * Compute session duration in whole floored minutes from startedAt, endedAt, pausedMs.
 * Sessions under 1 minute return 0 so recorded minutes match displayed floored minutes.
 */
export function getSessionDurationMin(session) {
  const effectiveMs = getSessionEffectiveMs(session);
  if (effectiveMs <= 0) return 0;
  return Math.floor(effectiveMs / 60000);
}

/**
 * Compute the "前回ここまで" (Resume) card from the latest targeted session
 * (ref.type is 'unit' or 'task' with a non-empty nextStep) whose target is not completed.
 * Minimal-line sessions, manual logs (ref: null), or blank-nextStep sessions never hide an earlier resume card.
 */
export function computeResumeCard({ sessions = [], tasks = [], unitProgress = [], pack = null }) {
  const validSessions = sessions
    .filter((s) => {
      if (!s || s.deletedAt) return false;
      const ref = s.ref;
      if (!ref || (ref.type !== 'unit' && ref.type !== 'task') || !ref.id) return false;
      const nextStep = typeof s.nextStep === 'string' ? s.nextStep.trim() : '';
      return nextStep.length > 0;
    })
    .slice()
    .sort((a, b) => {
      const ta = new Date(a.endedAt || a.createdAt || 0).getTime();
      const tb = new Date(b.endedAt || b.createdAt || 0).getTime();
      return tb - ta;
    });

  const latest = validSessions[0];
  if (!latest) return null;

  const nextStep = latest.nextStep.trim();
  const ref = latest.ref;

  if (ref.type === 'task') {
    const task = tasks.find((tk) => tk && !tk.deletedAt && tk.id === ref.id);
    if (!task || task.status === 'done') return null;
    return {
      session: latest,
      trackId: task.trackId || latest.trackId || 'assignment',
      ref,
      targetKey: makeTargetKey(ref),
      excludeId: task.id,
      title: task.title,
      position: latest.position || task.position || null,
      nextStep,
      endedAt: latest.endedAt || latest.createdAt,
      task,
    };
  }

  if (ref.type === 'unit') {
    const progressId = `${ref.packId}:${ref.id}`;
    const up = unitProgress.find(
      (u) => u && !u.deletedAt && (u.id === progressId || (u.packId === ref.packId && u.unitId === ref.id))
    );
    if (up && up.status === 'mastered') return null;
    const unit = pack?.units?.find((u) => u.id === ref.id) || null;
    const title = unit?.title || ref.title || ref.id;
    return {
      session: latest,
      trackId: latest.trackId || 'exam',
      ref,
      targetKey: makeTargetKey(ref),
      excludeId: progressId,
      title,
      position: latest.position || null,
      nextStep,
      endedAt: latest.endedAt || latest.createdAt,
      unit,
      unitProgress: up || null,
    };
  }

  return null;
}

/**
 * Compute Today's list (up to 5 items: assignment 2, exam 2, research 1).
 * Never persisted; always calculated fresh from tasks, unitProgress, pack, dayLog, settings.
 * Rules (Design 1-1):
 * - Do NOT backfill empty track slots with items from other tracks.
 * - Do NOT duplicate the item currently shown in the Resume card.
 * - Exclude items in dayLog.hidden or dayLog.deferred for today.
 */
export function computeTodayList({
  tasks = [],
  unitProgress = [],
  pack = null,
  dayLog = null,
  settings = {},
  todayKey,
  deadlineDayKey = todayKey,
  resumeCard = null,
}) {
  const effectiveDeadlineKey = deadlineDayKey || todayKey;
  const quota = {
    assignment: settings?.slotQuota?.assignment ?? 2,
    exam: settings?.slotQuota?.exam ?? 2,
    research: settings?.slotQuota?.research ?? 1,
  };
  const maxSlots = quota.assignment + quota.exam + quota.research;

  const excluded = new Set();
  for (const id of dayLog?.hidden || []) excluded.add(id);
  for (const id of dayLog?.deferred || []) excluded.add(id);
  if (resumeCard?.targetKey) excluded.add(resumeCard.targetKey);
  if (resumeCard?.excludeId) excluded.add(resumeCard.excludeId);
  if (resumeCard?.ref?.id) excluded.add(resumeCard.ref.id);

  // Build today's completed items (stay dimmed at bottom of Today list, consume slot quota so no backfill)
  const taskById = new Map();
  for (const tk of tasks || []) {
    if (tk && !tk.deletedAt) taskById.set(tk.id, tk);
  }
  const unitById = new Map((pack?.units || []).map((u) => [u.id, u]));
  const progressByKey = new Map();
  for (const up of unitProgress || []) {
    if (!up || up.deletedAt) continue;
    progressByKey.set(up.id, up);
    progressByKey.set(`${up.packId}:${up.unitId}`, up);
  }

  const completedItems = [];
  const completedCountBySlot = { assignment: 0, exam: 0, research: 0 };
  const seenCompletedIds = new Set();

  for (const entry of dayLog?.completedToday || []) {
    if (!entry || !entry.ref || !entry.ref.type) continue;
    const itemId = entry.itemId || makeTargetKey(entry.ref);
    if (!itemId || seenCompletedIds.has(itemId)) continue;

    if (entry.ref.type === 'task') {
      const tk = taskById.get(entry.ref.id);
      if (!tk || tk.status !== 'done') continue;
      const slot = entry.slot || (tk.trackId === 'research' ? 'research' : 'assignment');
      seenCompletedIds.add(itemId);
      excluded.add(tk.id);
      excluded.add(`task:${tk.id}`);
      if (slot in completedCountBySlot) completedCountBySlot[slot] += 1;
      completedItems.push({
        itemId: `task:${tk.id}`,
        excludeId: tk.id,
        slot,
        trackId: tk.trackId,
        ref: { type: 'task', id: tk.id },
        title: entry.title || (tk.trackId === 'research' && tk.nextStep?.trim() ? tk.nextStep.trim() : tk.title),
        subtitle: entry.subtitle ?? (tk.trackId === 'research' && tk.nextStep?.trim() ? tk.title : null),
        isReview: false,
        badge: null,
        daysLeft: null,
        dueOn: tk.dueOn || null,
        task: tk,
        isCompletedToday: true,
        completedEntry: entry,
      });
    } else if (entry.ref.type === 'unit') {
      const progressId = `${entry.ref.packId}:${entry.ref.id}`;
      const up = progressByKey.get(progressId) || null;
      if (!up || up.status === 'untouched') continue;
      const unit = unitById.get(entry.ref.id) || null;
      seenCompletedIds.add(itemId);
      excluded.add(itemId);
      excluded.add(progressId);
      excluded.add(entry.ref.id);
      completedCountBySlot.exam += 1;
      completedItems.push({
        itemId,
        excludeId: progressId,
        slot: 'exam',
        trackId: 'exam',
        ref: { type: 'unit', id: entry.ref.id, packId: entry.ref.packId },
        title: unit?.title || entry.title || entry.ref.id,
        subtitle: null,
        isReview: Boolean(entry.isReview),
        badge: null,
        daysLeft: null,
        dueOn: null,
        unit,
        unitProgress: up,
        isCompletedToday: true,
        completedEntry: entry,
      });
    }
  }

  const remainingQuota = {
    assignment: Math.max(0, quota.assignment - completedCountBySlot.assignment),
    exam: Math.max(0, quota.exam - completedCountBySlot.exam),
    research: Math.max(0, quota.research - completedCountBySlot.research),
  };

  const items = [];

  // 1. Deadline slot (assignment)
  if (remainingQuota.assignment > 0) {
    const openAssignments = tasks
      .filter((tk) => tk && !tk.deletedAt && tk.status !== 'done' && tk.trackId === 'assignment')
      .filter((tk) => !excluded.has(tk.id) && !excluded.has(`task:${tk.id}`))
      .slice()
      .sort((a, b) => {
        const hasA = Boolean(a.dueOn);
        const hasB = Boolean(b.dueOn);
        if (hasA && !hasB) return -1;
        if (!hasA && hasB) return 1;
        if (hasA && hasB && a.dueOn !== b.dueOn) {
          return a.dueOn < b.dueOn ? -1 : 1;
        }
        const ca = a.createdAt || '';
        const cb = b.createdAt || '';
        return ca < cb ? -1 : ca > cb ? 1 : 0;
      });

    for (const tk of openAssignments.slice(0, remainingQuota.assignment)) {
      let badge = null;
      let daysLeft = null;
      if (isValidDayKey(tk.dueOn)) {
        const diff = diffDays(effectiveDeadlineKey, tk.dueOn);
        if (diff < 0) badge = 'overdue';
        else if (diff === 0) badge = 'dueToday';
        else daysLeft = diff;
      }
      items.push({
        itemId: `task:${tk.id}`,
        excludeId: tk.id,
        slot: 'assignment',
        trackId: 'assignment',
        ref: { type: 'task', id: tk.id },
        title: tk.title,
        badge,
        daysLeft,
        dueOn: tk.dueOn || null,
        task: tk,
      });
    }
  }

  // 2. Exam slot (due review queue first -> next planned unit from pack)
  if (remainingQuota.exam > 0 && pack && Array.isArray(pack.units)) {
    const progressByUnit = new Map();
    for (const up of unitProgress) {
      if (!up || up.deletedAt) continue;
      if (up.packId === pack.packId) {
        progressByUnit.set(up.unitId, up);
      }
    }

    const pickedUnitIds = new Set();
    const reviewQueue = computeReviewQueue(unitProgress, todayKey, pack.packId);
    const unitMap = new Map(pack.units.map((u) => [u.id, u]));

    // 2a. Due reviews (oldest dueOn first)
    for (const rq of reviewQueue) {
      if (pickedUnitIds.size >= remainingQuota.exam) break;
      const unit = unitMap.get(rq.unitId);
      if (!unit) continue;
      const targetKey = `unit:${pack.packId}:${unit.id}`;
      const progressId = `${pack.packId}:${unit.id}`;
      if (excluded.has(targetKey) || excluded.has(progressId) || excluded.has(unit.id)) continue;

      pickedUnitIds.add(unit.id);
      const badge = rq.dueOn < todayKey ? 'overdue' : 'dueToday';
      items.push({
        itemId: targetKey,
        excludeId: progressId,
        slot: 'exam',
        trackId: 'exam',
        ref: { type: 'unit', id: unit.id, packId: pack.packId },
        title: unit.title,
        isReview: true,
        badge,
        dueOn: rq.dueOn,
        unit,
        unitProgress: progressByUnit.get(unit.id) || null,
      });
    }

    // 2b. Planned next units (untouched or learning, ordered by subject index then order asc)
    if (pickedUnitIds.size < remainingQuota.exam) {
      const subjectOrder = new Map((pack.subjects || []).map((s, idx) => [s.id, idx]));
      const candidates = pack.units
        .filter((unit) => {
          if (pickedUnitIds.has(unit.id)) return false;
          const targetKey = `unit:${pack.packId}:${unit.id}`;
          const progressId = `${pack.packId}:${unit.id}`;
          if (excluded.has(targetKey) || excluded.has(progressId) || excluded.has(unit.id)) return false;
          const up = progressByUnit.get(unit.id);
          const status = up?.status || 'untouched';
          return status === 'untouched' || status === 'learning';
        })
        .slice()
        .sort((a, b) => {
          const sa = subjectOrder.get(a.subject) ?? 99;
          const sb = subjectOrder.get(b.subject) ?? 99;
          if (sa !== sb) return sa - sb;
          return (a.order ?? 0) - (b.order ?? 0);
        });

      const remaining = remainingQuota.exam - pickedUnitIds.size;
      for (const unit of candidates.slice(0, remaining)) {
        const targetKey = `unit:${pack.packId}:${unit.id}`;
        const progressId = `${pack.packId}:${unit.id}`;
        pickedUnitIds.add(unit.id);
        items.push({
          itemId: targetKey,
          excludeId: progressId,
          slot: 'exam',
          trackId: 'exam',
          ref: { type: 'unit', id: unit.id, packId: pack.packId },
          title: unit.title,
          isReview: false,
          badge: null,
          dueOn: null,
          unit,
          unitProgress: progressByUnit.get(unit.id) || null,
        });
      }
    }
  }

  // 3. Research slot (most recently updated open research task -> its nextStep)
  if (remainingQuota.research > 0) {
    const openResearch = tasks
      .filter((tk) => tk && !tk.deletedAt && tk.status !== 'done' && tk.trackId === 'research')
      .filter((tk) => !excluded.has(tk.id) && !excluded.has(`task:${tk.id}`))
      .slice()
      .sort((a, b) => {
        const ua = a.updatedAt || a.createdAt || '';
        const ub = b.updatedAt || b.createdAt || '';
        return ub > ua ? 1 : ub < ua ? -1 : 0;
      });

    for (const tk of openResearch.slice(0, remainingQuota.research)) {
      items.push({
        itemId: `task:${tk.id}`,
        excludeId: tk.id,
        slot: 'research',
        trackId: 'research',
        ref: { type: 'task', id: tk.id },
        title: (tk.nextStep && tk.nextStep.trim()) || tk.title,
        subtitle: tk.nextStep && tk.nextStep.trim() ? tk.title : null,
        badge: null,
        daysLeft: null,
        dueOn: tk.dueOn || null,
        task: tk,
      });
    }
  }

  return {
    items,
    completedItems,
    maxSlots,
  };
}

/**
 * Count incomplete assignment tasks due within 48 hours (diffDays <= 2, including overdue)
 * that are NOT currently shown in Today's assignment slot (or Resume card).
 */
export function computeUrgentDeadlineOverflow({
  tasks = [],
  displayedItems = [],
  todayKey,
  deadlineDayKey = todayKey,
  resumeCard = null,
}) {
  const effectiveDeadlineKey = deadlineDayKey || todayKey;
  if (!effectiveDeadlineKey) return 0;
  const shownIds = new Set();
  for (const item of displayedItems || []) {
    if (item?.slot === 'assignment' && item?.ref?.type === 'task' && item?.ref?.id) {
      shownIds.add(item.ref.id);
    }
  }
  if (resumeCard?.ref?.type === 'task' && resumeCard?.task?.trackId === 'assignment') {
    shownIds.add(resumeCard.ref.id);
  }

  let overflow = 0;
  for (const tk of tasks || []) {
    if (!tk || tk.deletedAt || tk.status === 'done') continue;
    if (tk.trackId !== 'assignment' || !isValidDayKey(tk.dueOn)) continue;
    const diff = diffDays(effectiveDeadlineKey, tk.dueOn);
    if (diff <= 2 && !shownIds.has(tk.id)) {
      overflow += 1;
    }
  }
  return overflow;
}

/**
 * Compute today's total study minutes and breakdown by trackId.
 * Sums whole seconds across sessions before flooring to minutes (P2-10),
 * and optionally includes an active session's elapsed seconds (P1-12).
 */
export function computeTodayTotals({
  sessions = [],
  todayKey,
  activeSession = null,
  nowMs = Date.now(),
}) {
  const secByTrack = { exam: 0, research: 0, assignment: 0 };
  let totalSec = 0;
  let count = 0;

  for (const s of sessions) {
    if (!s || s.deletedAt) continue;
    if (s.dayKey !== todayKey) continue;
    const sec = Math.floor(getSessionEffectiveMs(s) / 1000);
    totalSec += sec;
    count += 1;
    if (s.trackId && Object.prototype.hasOwnProperty.call(secByTrack, s.trackId)) {
      secByTrack[s.trackId] += sec;
    }
  }

  let activeSec = 0;
  let includesActive = false;
  if (activeSession) {
    const activeMs = computeActiveElapsedMs(activeSession, nowMs);
    activeSec = Math.floor(activeMs / 1000);
    includesActive = true;
  }

  const byTrack = {
    exam: Math.floor(secByTrack.exam / 60),
    research: Math.floor(secByTrack.research / 60),
    assignment: Math.floor(secByTrack.assignment / 60),
  };

  return {
    totalMin: Math.floor(totalSec / 60),
    totalMinWithActive: Math.floor((totalSec + activeSec) / 60),
    includesActive,
    byTrack,
    count,
  };
}

/**
 * Determine whether the iOS Safari "Add to Home Screen" warning banner should be shown (P0-3).
 * Shown whenever running in iOS Safari tab (!isStandalone) unless dismissed within the last 7 days.
 */
export const HOME_SCREEN_HINT_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

export function shouldShowHomeScreenHint({
  isIOS = false,
  isStandalone = false,
  dismissedAt = null,
  nowMs = Date.now(),
} = {}) {
  if (!isIOS || isStandalone) return false;
  if (!dismissedAt) return true;
  const dismissedMs = Date.parse(dismissedAt);
  if (Number.isNaN(dismissedMs)) return true;
  return nowMs - dismissedMs >= HOME_SCREEN_HINT_COOLDOWN_MS;
}

/**
 * Read the latest dayLog from store and apply an atomic mutation (P1-4).
 * Prevents concurrent or rapid actions + Undo from clobbering sibling updates.
 */
export async function mutateDayLog(store, dayKey, mutator) {
  const existing = await store.get('dayLogs', dayKey);
  const base = existing
    ? {
        completedToday: [],
        hidden: [],
        deferred: [],
        ...existing,
        completedToday: Array.isArray(existing.completedToday)
          ? existing.completedToday.slice()
          : [],
        hidden: Array.isArray(existing.hidden) ? existing.hidden.slice() : [],
        deferred: Array.isArray(existing.deferred) ? existing.deferred.slice() : [],
      }
    : {
        id: dayKey,
        lightMode: false,
        minLineDone: false,
        hidden: [],
        deferred: [],
        completedToday: [],
      };
  const next = mutator(base);
  return store.put('dayLogs', {
    ...next,
    id: dayKey,
    updatedAt: formatLocalISO(new Date()),
  });
}

export function addCompletedTodayEntry(store, dayKey, entry) {
  return mutateDayLog(store, dayKey, (log) => {
    const filtered = (log.completedToday || []).filter((e) => e && e.itemId !== entry.itemId);
    filtered.push(entry);
    return { ...log, completedToday: filtered };
  });
}

export function removeCompletedTodayEntry(store, dayKey, itemId) {
  return mutateDayLog(store, dayKey, (log) => ({
    ...log,
    completedToday: (log.completedToday || []).filter((e) => e && e.itemId !== itemId),
  }));
}

export function addDayLogListId(store, dayKey, field, id) {
  return mutateDayLog(store, dayKey, (log) => ({
    ...log,
    [field]: Array.from(new Set([...(log[field] || []), id])),
  }));
}

export function removeDayLogListId(store, dayKey, field, id) {
  return mutateDayLog(store, dayKey, (log) => ({
    ...log,
    [field]: (log[field] || []).filter((x) => x !== id),
  }));
}

export function setDayLogMinLineDone(store, dayKey, done) {
  return mutateDayLog(store, dayKey, (log) => ({
    ...log,
    minLineDone: Boolean(done),
  }));
}

/**
 * Compute sectioned Today screen view model:
 * - Section 1 (Todo & Assignments): open todos (all, 6th+ in overflowTodos), assignments up to 5 + otherDeadlineCount, completedToday dimmed at bottom.
 * - Section 2 (Exam / pack.tabLabel): due reviews + next unmastered units up to 3, completedToday dimmed at bottom.
 * - Section 3 (Research): all open research themes + completedToday dimmed at bottom.
 */
export function computeTodaySections({
  tasks = [],
  todos = [],
  unitProgress = [],
  quizAttempts = [],
  pack = null,
  dayLog = null,
  settings = {},
  todayKey,
  deadlineDayKey = todayKey,
  resumeCard = null,
  heroKey = undefined,
  dayStartHour = null,
}) {
  const effectiveDayStartHour = dayStartHour ?? settings?.dayStartHour ?? 4;
  const effectiveDeadlineKey = deadlineDayKey || todayKey;

  const excluded = new Set();
  const hiddenOrDeferred = new Set();
  for (const id of dayLog?.hidden || []) {
    excluded.add(id);
    hiddenOrDeferred.add(id);
  }
  for (const id of dayLog?.deferred || []) {
    excluded.add(id);
    hiddenOrDeferred.add(id);
  }
  if (heroKey !== undefined) {
    if (typeof heroKey === 'string' && heroKey) {
      excluded.add(heroKey);
      if (heroKey.startsWith('task:')) {
        excluded.add(heroKey.slice(5));
      } else if (heroKey.startsWith('unit:')) {
        const parts = heroKey.split(':');
        if (parts.length >= 3) {
          excluded.add(`${parts[1]}:${parts[2]}`);
          excluded.add(parts[2]);
        }
      }
    }
  } else {
    if (resumeCard?.targetKey) excluded.add(resumeCard.targetKey);
    if (resumeCard?.excludeId) excluded.add(resumeCard.excludeId);
    if (resumeCard?.ref?.id) excluded.add(resumeCard.ref.id);
  }

  const taskById = new Map();
  for (const tk of tasks || []) {
    if (tk && !tk.deletedAt) taskById.set(tk.id, tk);
  }
  const unitById = new Map((pack?.units || []).map((u) => [u.id, u]));
  const progressByKey = new Map();
  for (const up of unitProgress || []) {
    if (!up || up.deletedAt) continue;
    progressByKey.set(up.id, up);
    progressByKey.set(`${up.packId}:${up.unitId}`, up);
  }

  // Completed-today entries grouped by section (stable roster rule)
  const completedAssignments = [];
  const completedUnits = [];
  const completedResearch = [];
  const seenCompletedIds = new Set();

  for (const entry of dayLog?.completedToday || []) {
    if (!entry || !entry.ref || !entry.ref.type) continue;
    const itemId = entry.itemId || makeTargetKey(entry.ref);
    if (!itemId || seenCompletedIds.has(itemId)) continue;

    if (entry.ref.type === 'task') {
      const tk = taskById.get(entry.ref.id);
      if (!tk || tk.status !== 'done') continue;
      seenCompletedIds.add(itemId);
      excluded.add(tk.id);
      excluded.add(`task:${tk.id}`);
      hiddenOrDeferred.add(tk.id);
      hiddenOrDeferred.add(`task:${tk.id}`);
      const isResearch = tk.trackId === 'research';
      const completedItem = {
        itemId: `task:${tk.id}`,
        excludeId: tk.id,
        slot: isResearch ? 'research' : 'assignment',
        trackId: tk.trackId,
        ref: { type: 'task', id: tk.id },
        title: tk.title,
        nextStep: tk.nextStep?.trim() || null,
        subtitle: null,
        isReview: false,
        badge: null,
        daysLeft: null,
        dueOn: tk.dueOn || null,
        task: tk,
        isCompletedToday: true,
        completedEntry: entry,
      };
      if (isResearch) completedResearch.push(completedItem);
      else completedAssignments.push(completedItem);
    } else if (entry.ref.type === 'unit') {
      const progressId = `${entry.ref.packId}:${entry.ref.id}`;
      const up = progressByKey.get(progressId) || null;
      if (!up || up.status === 'untouched') continue;
      const unit = unitById.get(entry.ref.id) || null;
      seenCompletedIds.add(itemId);
      excluded.add(itemId);
      excluded.add(progressId);
      excluded.add(entry.ref.id);
      completedUnits.push({
        itemId,
        excludeId: progressId,
        slot: 'exam',
        trackId: 'exam',
        ref: { type: 'unit', id: entry.ref.id, packId: entry.ref.packId },
        title: unit?.title || entry.title || entry.ref.id,
        subtitle: null,
        isReview: Boolean(entry.isReview),
        badge: null,
        daysLeft: null,
        dueOn: null,
        unit,
        unitProgress: up,
        isCompletedToday: true,
        completedEntry: entry,
      });
    }
  }

  // Section 1a: Todos (open newest-first; 6th+ in overflowTodos; done today dimmed at bottom)
  // Respect dayLog.hidden / dayLog.deferred so carryover-deferred todos move back to Plan for today
  const openTodos = [];
  const completedTodos = [];
  for (const td of todos || []) {
    if (!td || td.deletedAt) continue;
    if (!td.done) {
      if (hiddenOrDeferred.has(td.id) || hiddenOrDeferred.has(`todo:${td.id}`)) continue;
      openTodos.push(td);
    } else if (td.doneAt) {
      const parsed = new Date(td.doneAt);
      const doneDayKey = Number.isNaN(parsed.getTime())
        ? null
        : getDayKey(parsed, effectiveDayStartHour);
      if (doneDayKey === todayKey) {
        completedTodos.push(td);
      }
    }
  }
  openTodos.sort((a, b) => {
    const ca = a.createdAt || '';
    const cb = b.createdAt || '';
    if (cb !== ca) return cb > ca ? 1 : -1;
    return (b.id || '') > (a.id || '') ? 1 : -1;
  });
  completedTodos.sort((a, b) => {
    const da = a.doneAt || a.updatedAt || '';
    const db = b.doneAt || b.updatedAt || '';
    return db > da ? 1 : db < da ? -1 : 0;
  });

  const visibleTodos = openTodos.slice(0, TODO_VISIBLE_LIMIT);
  const overflowTodos = openTodos.slice(TODO_VISIBLE_LIMIT);

  // Section 1b: Assignments (due soonest including overdue, max 5; completedToday consumes slots)
  const remainingAssignmentSlots = Math.max(
    0,
    ASSIGNMENT_SECTION_LIMIT - completedAssignments.length
  );
  const allOpenAssignments = (tasks || [])
    .filter((tk) => tk && !tk.deletedAt && tk.status !== 'done' && tk.trackId === 'assignment')
    .filter((tk) => !excluded.has(tk.id) && !excluded.has(`task:${tk.id}`))
    .slice()
    .sort((a, b) => {
      const hasA = isValidDayKey(a.dueOn);
      const hasB = isValidDayKey(b.dueOn);
      if (hasA && !hasB) return -1;
      if (!hasA && hasB) return 1;
      if (hasA && hasB && a.dueOn !== b.dueOn) {
        return a.dueOn < b.dueOn ? -1 : 1;
      }
      const ca = a.createdAt || '';
      const cb = b.createdAt || '';
      return ca < cb ? -1 : ca > cb ? 1 : 0;
    });

  const assignments = allOpenAssignments.slice(0, remainingAssignmentSlots).map((tk) => {
    let badge = null;
    let daysLeft = null;
    if (isValidDayKey(tk.dueOn)) {
      const diff = diffDays(effectiveDeadlineKey, tk.dueOn);
      if (diff < 0) badge = 'overdue';
      else if (diff === 0) badge = 'dueToday';
      else daysLeft = diff;
    }
    return {
      itemId: `task:${tk.id}`,
      excludeId: tk.id,
      slot: 'assignment',
      trackId: 'assignment',
      ref: { type: 'task', id: tk.id },
      title: tk.title,
      badge,
      daysLeft,
      dueOn: tk.dueOn || null,
      task: tk,
    };
  });

  const hiddenAssignments = allOpenAssignments.slice(remainingAssignmentSlots);
  const otherDeadlineCount = hiddenAssignments.filter((tk) => isValidDayKey(tk.dueOn)).length;
  const otherAssignmentCount = hiddenAssignments.length;

  // Section 2: Exam units (due reviews first -> next unmastered units, max 3)
  const remainingExamSlots = Math.max(0, EXAM_SECTION_LIMIT - completedUnits.length);
  const examItems = [];
  let dueReviewCount = 0;

  if (pack && Array.isArray(pack.units)) {
    const progressByUnit = new Map();
    for (const up of unitProgress || []) {
      if (!up || up.deletedAt) continue;
      if (up.packId === pack.packId) {
        progressByUnit.set(up.unitId, up);
      }
    }

    const pickedUnitIds = new Set();
    const validUnitIds = new Set(pack.units.map((u) => u.id));
    const reviewQueue = computeReviewQueue(unitProgress, todayKey, pack.packId, {
      quizAttempts,
      dayStartHour: effectiveDayStartHour,
      validUnitIds,
    });
    dueReviewCount = reviewQueue.length;
    const unitMap = new Map(pack.units.map((u) => [u.id, u]));

    if (remainingExamSlots > 0) {
      for (const rq of reviewQueue) {
        if (pickedUnitIds.size >= remainingExamSlots) break;
        const unit = unitMap.get(rq.unitId);
        if (!unit) continue;
        const targetKey = `unit:${pack.packId}:${unit.id}`;
        const progressId = `${pack.packId}:${unit.id}`;
        if (excluded.has(targetKey) || excluded.has(progressId) || excluded.has(unit.id)) continue;

        pickedUnitIds.add(unit.id);
        const badge = rq.dueOn < todayKey ? 'overdue' : 'dueToday';
        examItems.push({
          itemId: targetKey,
          excludeId: progressId,
          slot: 'exam',
          trackId: 'exam',
          ref: { type: 'unit', id: unit.id, packId: pack.packId },
          title: unit.title,
          isReview: true,
          reviewReasons: Array.isArray(rq.reasons) ? rq.reasons.slice() : ['due'],
          quizWrongCount: rq.quizWrongCount || 0,
          badge,
          dueOn: rq.dueOn,
          unit,
          unitProgress: progressByUnit.get(unit.id) || null,
        });
      }

      if (pickedUnitIds.size < remainingExamSlots) {
        const subjectOrder = new Map((pack.subjects || []).map((s, idx) => [s.id, idx]));
        const candidates = pack.units
          .filter((unit) => {
            if (pickedUnitIds.has(unit.id)) return false;
            const targetKey = `unit:${pack.packId}:${unit.id}`;
            const progressId = `${pack.packId}:${unit.id}`;
            if (excluded.has(targetKey) || excluded.has(progressId) || excluded.has(unit.id)) {
              return false;
            }
            const up = progressByUnit.get(unit.id);
            const status = up?.status || 'untouched';
            return status === 'untouched' || status === 'learning';
          })
          .slice()
          .sort((a, b) => {
            const sa = subjectOrder.get(a.subject) ?? 99;
            const sb = subjectOrder.get(b.subject) ?? 99;
            if (sa !== sb) return sa - sb;
            return (a.order ?? 0) - (b.order ?? 0);
          });

        const remaining = remainingExamSlots - pickedUnitIds.size;
        for (const unit of candidates.slice(0, remaining)) {
          const targetKey = `unit:${pack.packId}:${unit.id}`;
          const progressId = `${pack.packId}:${unit.id}`;
          pickedUnitIds.add(unit.id);
          examItems.push({
            itemId: targetKey,
            excludeId: progressId,
            slot: 'exam',
            trackId: 'exam',
            ref: { type: 'unit', id: unit.id, packId: pack.packId },
            title: unit.title,
            isReview: false,
            badge: null,
            dueOn: null,
            unit,
            unitProgress: progressByUnit.get(unit.id) || null,
          });
        }
      }
    }
  }

  // Section 3: Research themes (max RESEARCH_SECTION_LIMIT open themes; excluded/hero skipped)
  const remainingResearchSlots = Math.max(
    0,
    RESEARCH_SECTION_LIMIT - completedResearch.length
  );
  const allOpenResearch = (tasks || [])
    .filter((tk) => tk && !tk.deletedAt && tk.status !== 'done' && tk.trackId === 'research')
    .filter((tk) => !excluded.has(tk.id) && !excluded.has(`task:${tk.id}`))
    .slice()
    .sort((a, b) => {
      const ua = a.updatedAt || a.createdAt || '';
      const ub = b.updatedAt || b.createdAt || '';
      return ub > ua ? 1 : ub < ua ? -1 : 0;
    });

  const researchItems = allOpenResearch
    .slice(0, remainingResearchSlots)
    .map((tk) => ({
      itemId: `task:${tk.id}`,
      excludeId: tk.id,
      slot: 'research',
      trackId: 'research',
      ref: { type: 'task', id: tk.id },
      title: tk.title,
      nextStep: tk.nextStep?.trim() || null,
      badge: null,
      daysLeft: null,
      dueOn: tk.dueOn || null,
      task: tk,
    }));
  const otherResearchCount = Math.max(0, allOpenResearch.length - researchItems.length);

  return {
    todoAndAssignments: {
      openTodos,
      visibleTodos,
      overflowTodos,
      completedTodos,
      assignments,
      completedAssignments,
      otherDeadlineCount,
      otherAssignmentCount,
      assignmentLimit: ASSIGNMENT_SECTION_LIMIT,
    },
    exam: {
      items: examItems,
      completedItems: completedUnits,
      dueReviewCount,
      limit: EXAM_SECTION_LIMIT,
    },
    research: {
      items: researchItems,
      completedItems: completedResearch,
      otherResearchCount,
      limit: RESEARCH_SECTION_LIMIT,
    },
  };
}

/**
 * Compute upcoming deadlines for iPad regular/wide right column (up to limit).
 */
export function computeUpcomingDeadlines({
  tasks = [],
  todayKey,
  deadlineDayKey = todayKey,
  limit = 3,
}) {
  const effectiveDeadlineKey = deadlineDayKey || todayKey;
  return tasks
    .filter((tk) => tk && !tk.deletedAt && tk.status !== 'done' && isValidDayKey(tk.dueOn))
    .slice()
    .sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : 0))
    .slice(0, limit)
    .map((tk) => ({
      task: tk,
      diff: diffDays(effectiveDeadlineKey, tk.dueOn),
    }));
}

/**
 * Compute incomplete Todos and overdue Assignments left over from before today (Swarm guard #2).
 * Returns empty when the user has already handled carryover today (carryoverAction set on dayLog).
 */
export function computeCarryoverItems({
  tasks = [],
  todos = [],
  dayLog = null,
  todayKey,
  deadlineDayKey = todayKey,
  dayStartHour = 4,
} = {}) {
  if (!todayKey || dayLog?.carryoverAction) {
    return { todos: [], assignments: [], total: 0 };
  }
  const effectiveHour = dayStartHour ?? 4;
  const effectiveDeadlineKey = deadlineDayKey || todayKey;
  const excluded = new Set([...(dayLog?.hidden || []), ...(dayLog?.deferred || [])]);

  const carryoverTodos = [];
  for (const td of todos || []) {
    if (!td || td.deletedAt || td.done) continue;
    if (excluded.has(td.id) || excluded.has(`todo:${td.id}`)) continue;
    if (!td.createdAt) continue;
    const createdDate = new Date(td.createdAt);
    if (Number.isNaN(createdDate.getTime())) continue;
    const createdDayKey = getDayKey(createdDate, effectiveHour);
    if (createdDayKey < todayKey) {
      carryoverTodos.push(td);
    }
  }

  const carryoverAssignments = [];
  for (const tk of tasks || []) {
    if (!tk || tk.deletedAt || tk.status === 'done') continue;
    if (tk.trackId !== 'assignment' || !isValidDayKey(tk.dueOn)) continue;
    if (excluded.has(tk.id) || excluded.has(`task:${tk.id}`)) continue;
    if (tk.dueOn < effectiveDeadlineKey) {
      carryoverAssignments.push(tk);
    }
  }

  return {
    todos: carryoverTodos,
    assignments: carryoverAssignments,
    total: carryoverTodos.length + carryoverAssignments.length,
  };
}

/**
 * Carry yesterday's incomplete items into today (acknowledges carryover bar without guilt).
 */
export function carryOverItemsToToday(store, dayKey) {
  return mutateDayLog(store, dayKey, (log) => ({
    ...log,
    carryoverAction: 'carry',
  }));
}

/**
 * Defer yesterday's incomplete items back to Plan for today (clears Today without deleting anything).
 * Returns the hidden IDs added so targeted Undo can cleanly restore them.
 */
export async function deferCarryoverItemsToPlan(store, dayKey, carryover) {
  const hiddenIds = [
    ...(carryover?.todos || []).map((td) => `todo:${td.id}`),
    ...(carryover?.assignments || []).map((tk) => tk.id),
  ];
  await mutateDayLog(store, dayKey, (log) => ({
    ...log,
    carryoverAction: 'defer',
    hidden: Array.from(new Set([...(log.hidden || []), ...hiddenIds])),
  }));
  return hiddenIds;
}

/**
 * Undo a carryover action (either 'carry' or 'defer') cleanly without clobbering other dayLog fields.
 */
export function undoCarryoverAction(store, dayKey, addedHiddenIds = []) {
  const dropSet = new Set(addedHiddenIds);
  return mutateDayLog(store, dayKey, (log) => ({
    ...log,
    carryoverAction: null,
    hidden: (log.hidden || []).filter((id) => !dropSet.has(id)),
  }));
}

/**
 * Compute days elapsed since the user's most recent non-deleted study session (or null if none).
 */
export function computeDaysSinceLastStudy(sessions = [], todayKey, dayStartHour = 4) {
  let latestDayKey = null;
  for (const s of sessions || []) {
    if (!s || s.deletedAt) continue;
    let dk = s.dayKey;
    if (!dk && (s.endedAt || s.startedAt)) {
      const d = new Date(s.endedAt || s.startedAt);
      if (!Number.isNaN(d.getTime())) dk = getDayKey(d, dayStartHour);
    }
    if (dk && (!latestDayKey || dk > latestDayKey)) latestDayKey = dk;
  }
  if (!latestDayKey || !todayKey) return null;
  return diffDays(latestDayKey, todayKey);
}

/**
 * P0-2: Pure function computing the single Hero "次の一手" action card and top-3 swap candidates.
 * Never persisted; always calculated fresh from state & now.
 *
 * 5-tier priority:
 * 1. active   — 計測中 (activeSession)
 * 2. resume   — 前回の続き (computeResumeCard)
 * 3. dueToday — 今日締切 (incomplete assignment with dueOn <= deadlineDayKey)
 * 4. review   — 復習期限・クイズ誤答 (nearest dueOn first, P1-2b)
 * 5. nextUnit — 次の未着手単元 (first untouched/learning unit in pack)
 */
export function pickNextAction(state = {}, now = new Date()) {
  const settings = state.settings || {};
  const dayStartHour = settings.dayStartHour ?? 4;
  const todayKey = state.todayKey || getDayKey(now, dayStartHour);
  const deadlineDayKey = state.deadlineDayKey || getCalendarDayKey(now);
  const activeSession = state.activeSession || null;
  const sessions = state.sessions || [];
  const tasks = state.tasks || [];
  const unitProgress = state.unitProgress || [];
  const quizAttempts = state.quizAttempts || [];
  const pack = state.pack || null;
  const dayLog = state.dayLog || null;
  const overrideKey = state.overrideKey || null;

  const excluded = new Set([...(dayLog?.hidden || []), ...(dayLog?.deferred || [])]);
  const completedKeys = new Set();
  for (const e of dayLog?.completedToday || []) {
    if (e?.itemId) completedKeys.add(e.itemId);
    if (e?.ref) {
      const mk = makeTargetKey(e.ref);
      if (mk) completedKeys.add(mk);
    }
  }

  const daysSinceLastStudy = computeDaysSinceLastStudy(sessions, todayKey, dayStartHour);
  const studiedToday = sessions.some((s) => s && !s.deletedAt && s.dayKey === todayKey);
  const isWelcomeBack = Boolean(
    !activeSession &&
      !studiedToday &&
      daysSinceLastStudy != null &&
      daysSinceLastStudy >= 3
  );

  const candidates = [];
  const seenKeys = new Set();

  function pushCandidate(cand) {
    if (!cand || !cand.key || seenKeys.has(cand.key)) return;
    seenKeys.add(cand.key);
    candidates.push(cand);
  }

  // Tier 1: Active session
  if (activeSession) {
    const ref = activeSession.ref || null;
    pushCandidate({
      tier: 'active',
      key: `active:${activeSession.id}`,
      trackId: activeSession.trackId || 'exam',
      ref,
      title: ref?.title || '学習セッション',
      reason: activeSession.pausedAtMs != null ? '一時停止中' : '計測中',
      nextStep: null,
      unitId: ref?.type === 'unit' ? ref.id : null,
      ctaLabel: activeSession.pausedAtMs != null ? '▶ 再開する' : '▶ セッションを開く',
    });
  }

  // Tier 2: Resume card ("前回の続き")
  const resume = computeResumeCard({ sessions, tasks, unitProgress, pack });
  if (resume && !completedKeys.has(resume.targetKey)) {
    let reason = '前回の続き';
    if (resume.endedAt) {
      const ed = new Date(resume.endedAt);
      if (!Number.isNaN(ed.getTime())) {
        const delta = diffDays(getDayKey(ed, dayStartHour), todayKey);
        if (delta === 1) reason = '昨日の続き';
        else if (delta === 0) reason = 'さっきの続き';
      }
    }
    pushCandidate({
      tier: 'resume',
      key: resume.targetKey || `resume:${resume.title}`,
      trackId: resume.trackId,
      ref: { ...resume.ref, title: resume.title },
      title: resume.title,
      reason,
      nextStep: resume.nextStep || null,
      position: resume.position || null,
      unitId: resume.ref?.type === 'unit' ? resume.ref.id : null,
      ctaLabel: '▶ 始める',
    });
  }

  // Tier 3: Assignments due today (or already past due date, nearest first — no blaming copy)
  const dueTasks = (tasks || [])
    .filter((tk) => tk && !tk.deletedAt && tk.status !== 'done' && tk.trackId === 'assignment' && tk.dueOn)
    .filter((tk) => !excluded.has(tk.id) && !excluded.has(`task:${tk.id}`) && !completedKeys.has(`task:${tk.id}`))
    .filter((tk) => {
      // Safe check against malformed dueOn strings
      if (!isValidDayKey(tk.dueOn)) return false;
      return tk.dueOn <= deadlineDayKey;
    })
    .slice()
    .sort((a, b) => (a.dueOn > b.dueOn ? -1 : a.dueOn < b.dueOn ? 1 : 0)); // nearest due first

  // Precompute latest session position & nextStep per unit for Tier 4 & 5
  const latestUnitSessionInfo = new Map();
  for (const s of sessions || []) {
    if (!s || s.deletedAt || s.ref?.type !== 'unit' || !s.ref?.id) continue;
    const tMs = new Date(s.endedAt || s.createdAt || 0).getTime();
    const prev = latestUnitSessionInfo.get(s.ref.id);
    if (!prev || tMs > prev.tMs) {
      latestUnitSessionInfo.set(s.ref.id, {
        tMs,
        position: typeof s.position === 'string' && s.position.trim() ? s.position.trim() : (prev?.position || null),
        nextStep: typeof s.nextStep === 'string' && s.nextStep.trim() ? s.nextStep.trim() : (prev?.nextStep || null),
      });
    }
  }

  for (const tk of dueTasks) {
    const diff = diffDays(deadlineDayKey, tk.dueOn);
    const [, dm, dd] = tk.dueOn.split('-');
    const mdLabel = `${Number(dm)}/${Number(dd)}`;
    pushCandidate({
      tier: 'dueToday',
      key: `task:${tk.id}`,
      trackId: 'assignment',
      ref: { type: 'task', id: tk.id, title: tk.title },
      title: tk.title,
      reason: diff === 0 ? '締切 今日' : `締切 ${mdLabel}`,
      nextStep: tk.nextStep?.trim() || null,
      position: tk.position?.trim() || null,
      unitId: null,
      task: tk,
      ctaLabel: '▶ 始める',
    });
  }

  // Tier 4: Review due / Quiz wrong (nearest dueOn first per P1-2b)
  if (pack && Array.isArray(pack.units)) {
    const unitById = new Map(pack.units.map((u) => [u.id, u]));
    const validUnitIds = new Set(pack.units.map((u) => u.id));
    const reviewQueue = computeReviewQueue(unitProgress, todayKey, pack.packId, {
      quizAttempts,
      dayStartHour,
      validUnitIds,
    })
      .slice()
      .sort((a, b) => {
        // Nearest due date first (descending dueOn among due items) so oldest backlog isn't piled up front
        const da = a.dueOn || '0000-00-00';
        const db = b.dueOn || '0000-00-00';
        if (da !== db) return db > da ? 1 : -1;
        return 0;
      });

    for (const rq of reviewQueue) {
      const unit = unitById.get(rq.unitId);
      if (!unit) continue;
      const key = `unit:${pack.packId}:${unit.id}`;
      const progressId = `${pack.packId}:${unit.id}`;
      if (excluded.has(key) || excluded.has(progressId) || excluded.has(unit.id) || completedKeys.has(key)) {
        continue;
      }
      const hasQuizWrong = Array.isArray(rq.reasons) && rq.reasons.includes('quiz_wrong');
      const reason =
        hasQuizWrong && rq.quizWrongCount > 0
          ? `誤答 ${rq.quizWrongCount}問`
          : hasQuizWrong
            ? 'クイズ復習'
            : '復習の時期';
      const uInfo = latestUnitSessionInfo.get(unit.id) || null;
      pushCandidate({
        tier: 'review',
        key,
        trackId: 'exam',
        ref: { type: 'unit', id: unit.id, packId: pack.packId, title: unit.title },
        title: unit.title,
        reason,
        nextStep: uInfo?.nextStep || null,
        position: uInfo?.position || null,
        unitId: unit.id,
        unit,
        ctaLabel: '▶ 始める',
      });
    }

    // Tier 5: Next untouched/learning unit in pack order
    const progressByUnit = new Map();
    for (const up of unitProgress || []) {
      if (!up || up.deletedAt) continue;
      if (up.packId === pack.packId) progressByUnit.set(up.unitId, up);
    }
    const subjectOrder = new Map((pack.subjects || []).map((s, idx) => [s.id, idx]));
    const nextUnits = pack.units
      .filter((u) => {
        const key = `unit:${pack.packId}:${u.id}`;
        const progressId = `${pack.packId}:${u.id}`;
        if (excluded.has(key) || excluded.has(progressId) || excluded.has(u.id) || completedKeys.has(key)) {
          return false;
        }
        const st = progressByUnit.get(u.id)?.status || 'untouched';
        return st === 'untouched' || st === 'learning';
      })
      .slice()
      .sort((a, b) => {
        const sa = subjectOrder.get(a.subject) ?? 99;
        const sb = subjectOrder.get(b.subject) ?? 99;
        if (sa !== sb) return sa - sb;
        return (a.order ?? 0) - (b.order ?? 0);
      });

    for (const unit of nextUnits.slice(0, 4)) {
      const key = `unit:${pack.packId}:${unit.id}`;
      const uInfo = latestUnitSessionInfo.get(unit.id) || null;
      pushCandidate({
        tier: 'nextUnit',
        key,
        trackId: 'exam',
        ref: { type: 'unit', id: unit.id, packId: pack.packId, title: unit.title },
        title: unit.title,
        reason: progressByUnit.get(unit.id)?.status === 'learning' ? '学習中の単元' : '次の未着手単元',
        nextStep: uInfo?.nextStep || null,
        position: uInfo?.position || null,
        unitId: unit.id,
        unit,
        ctaLabel: '▶ 始める',
      });
    }
  }

  // Determine whether today's planned work is all done
  const hasCompletedToday = completedKeys.size > 0 || Boolean(dayLog?.minLineDone);
  const hasUrgentOrActive = candidates.some((c) => c.tier !== 'nextUnit');
  const allDone =
    !activeSession &&
    (candidates.length === 0 || (hasCompletedToday && !hasUrgentOrActive && state.preferAllDoneWhenOnlyNext));

  let primary = candidates[0] || null;
  if (overrideKey) {
    const matched = candidates.find((c) => c.key === overrideKey);
    if (matched) primary = matched;
  }

  return {
    primary,
    candidates: candidates.slice(0, 4),
    swapCandidates: candidates.filter((c) => !primary || c.key !== primary.key).slice(0, 3),
    allDone,
    isWelcomeBack,
    daysSinceLastStudy,
  };
}

/**
 * P1-1: Compute the 7 Mon-Sun week dots for the current week containing todayKey.
 * States: 'studied' (filled), 'minline' (half), 'empty' (open). Today gets isToday: true.
 */
export function computeWeekDots({ sessions = [], dayLogs = [], todayKey, dayStartHour = 4 }) {
  const todayDate = parseDayKey(todayKey);
  const dow = todayDate.getDay(); // 0=Sun..6=Sat
  const offsetToMon = dow === 0 ? -6 : 1 - dow;
  const monKey = addDays(todayKey, offsetToMon);

  const studiedDays = new Set();
  for (const s of sessions || []) {
    if (!s || s.deletedAt) continue;
    let dk = s.dayKey;
    if (!dk && (s.endedAt || s.startedAt)) {
      const d = new Date(s.endedAt || s.startedAt);
      if (!Number.isNaN(d.getTime())) dk = getDayKey(d, dayStartHour);
    }
    if (dk) studiedDays.add(dk);
  }

  const minLineDays = new Set();
  for (const dl of dayLogs || []) {
    if (!dl || dl.deletedAt) continue;
    if (dl.minLineDone && dl.id) minLineDays.add(dl.id);
  }

  const labels = ['月', '火', '水', '木', '金', '土', '日'];
  return labels.map((label, idx) => {
    const dayKey = addDays(monKey, idx);
    let state = 'empty';
    if (studiedDays.has(dayKey)) state = 'studied';
    else if (minLineDays.has(dayKey)) state = 'minline';
    return {
      dayKey,
      label,
      state,
      isToday: dayKey === todayKey,
    };
  });
}

/**
 * P1-1: Deterministically pick "Today's 1 Question" unit (rotates at 4am via todayKey).
 * Prefers the top unit in the review queue; falls back to pack units rotated by day.
 */
export function pickTodaysQuestion({
  unitProgress = [],
  quizAttempts = [],
  pack = null,
  todayKey,
  dayStartHour = 4,
}) {
  if (!pack || !Array.isArray(pack.units) || pack.units.length === 0) return null;
  const validUnitIds = new Set(pack.units.map((u) => u.id));
  const reviewQueue = computeReviewQueue(unitProgress, todayKey, pack.packId, {
    quizAttempts,
    dayStartHour,
    validUnitIds,
  });

  let unit = null;
  let source = 'daily';
  if (reviewQueue.length > 0) {
    unit = pack.units.find((u) => u.id === reviewQueue[0].unitId) || null;
    source = 'review';
  }
  if (!unit) {
    // Rotate deterministically by todayKey (changes at 04:00)
    let hash = 0;
    for (let i = 0; i < (todayKey || '').length; i += 1) {
      hash = (hash * 31 + todayKey.charCodeAt(i)) >>> 0;
    }
    unit = pack.units[hash % pack.units.length];
  }
  if (!unit) return null;
  return {
    dayKey: todayKey,
    unitId: unit.id,
    title: unit.title,
    source,
    unit,
  };
}

/**
 * Audit2 P0-2: Choose target for "もう1つやる" when today's planned actions are all done.
 * 1. Prefer nextAction.swapCandidates[0] when available.
 * 2. Otherwise pick the first untouched unit in pack order (subject order -> unit.order).
 * 3. Otherwise pick the first non-mastered unit in pack order.
 * 4. Otherwise fall back to minline.
 */
export function pickMoreActionTarget({ nextAction = null, pack = null, unitProgress = [] } = {}) {
  const swap = nextAction?.swapCandidates?.[0] || null;
  if (swap && swap.ref) {
    return {
      trackId: swap.trackId || 'exam',
      ref: swap.ref,
      prevPosition: swap.position || null,
    };
  }

  if (pack && Array.isArray(pack.units) && pack.units.length > 0) {
    const progressByUnit = new Map();
    for (const up of unitProgress || []) {
      if (!up || up.deletedAt) continue;
      if (!pack.packId || up.packId === pack.packId) {
        progressByUnit.set(up.unitId, up);
      }
    }
    const subjectOrder = new Map((pack.subjects || []).map((s, idx) => [s.id, idx]));
    const orderedUnits = pack.units.slice().sort((a, b) => {
      const sa = subjectOrder.get(a.subject) ?? 99;
      const sb = subjectOrder.get(b.subject) ?? 99;
      if (sa !== sb) return sa - sb;
      return (a.order ?? 0) - (b.order ?? 0);
    });

    const firstUntouched = orderedUnits.find((u) => {
      const st = progressByUnit.get(u.id)?.status || 'untouched';
      return st === 'untouched';
    });
    const chosen =
      firstUntouched ||
      orderedUnits.find((u) => (progressByUnit.get(u.id)?.status || 'untouched') !== 'mastered') ||
      null;

    if (chosen) {
      return {
        trackId: 'exam',
        ref: {
          type: 'unit',
          id: chosen.id,
          packId: pack.packId,
          title: chosen.title,
        },
        prevPosition: null,
      };
    }
  }

  return {
    trackId: 'exam',
    ref: { type: 'minline', id: 'minline', title: 'もう1つ進める' },
    prevPosition: null,
  };
}
