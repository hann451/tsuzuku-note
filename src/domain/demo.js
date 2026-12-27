import { addDays, formatLocalISO, getCalendarDayKey, getDayKey } from './daykey.js';
import { USER_ID } from '../store/adapters/local.js';
import { COLLECTIONS } from '../store/migrate.js';

/**
 * Seed fictional first-run demo data if the user has never initialized or cleared demo mode.
 * Uses strictly fictional titles and dynamically picks unit IDs from the loaded content pack.
 */
export async function seedDemoIfNeeded(store, pack, now = new Date()) {
  const snap = store.snapshot();
  const meta = snap.meta || {};

  if (meta.demoCleared) return false;

  const hasAnyRealData =
    snap.tasks.length > 0 ||
    snap.sessions.length > 0 ||
    snap.unitProgress.length > 0 ||
    (snap.todos || []).length > 0;

  if (hasAnyRealData) return false;

  const dayStartHour = snap.settings?.dayStartHour ?? 4;
  const todayKey = getDayKey(now, dayStartHour);
  const calendarDayKey = getCalendarDayKey(now);
  const yesterdayKey = addDays(todayKey, -1);

  const yesterdayAt = new Date(now.getTime());
  yesterdayAt.setDate(yesterdayAt.getDate() - 1);
  yesterdayAt.setHours(22, 40, 0, 0);
  const yesterdayStart = new Date(yesterdayAt.getTime() - 45 * 60000);

  const nowIso = formatLocalISO(now);
  const yEndIso = formatLocalISO(yesterdayAt);
  const yStartIso = formatLocalISO(yesterdayStart);

  // Fictional tasks: 2 assignments + 1 research
  const demoTasks = [
    {
      id: 't_demo_01',
      userId: USER_ID,
      demo: true,
      trackId: 'assignment',
      title: 'レポート第3回',
      dueOn: addDays(calendarDayKey, 2),
      estimateMin: 120,
      nextStep: '参考文献を2本読む',
      position: null,
      links: { obsidian: null, external: null },
      status: 'open',
      createdAt: yStartIso,
      updatedAt: yStartIso,
      doneAt: null,
      deletedAt: null,
    },
    {
      id: 't_demo_02',
      userId: USER_ID,
      demo: true,
      trackId: 'assignment',
      title: '演習プリント提出',
      dueOn: addDays(calendarDayKey, 5),
      estimateMin: 60,
      nextStep: '問4の検算から',
      position: null,
      links: { obsidian: null, external: null },
      status: 'open',
      createdAt: nowIso,
      updatedAt: nowIso,
      doneAt: null,
      deletedAt: null,
    },
    {
      id: 't_demo_03',
      userId: USER_ID,
      demo: true,
      trackId: 'research',
      title: 'サンプル研究テーマ',
      dueOn: null,
      estimateMin: null,
      nextStep: '先行研究の表3を読む',
      position: 'Section 3.2',
      links: { obsidian: null, external: null },
      status: 'open',
      createdAt: yStartIso,
      updatedAt: yEndIso,
      doneAt: null,
      deletedAt: null,
    },
  ];

  for (const tk of demoTasks) {
    await store.put('tasks', tk);
  }

  // Fictional demo todos (2 items, demo: true)
  const deviceId = meta.deviceId ?? null;
  const demoTodos = [
    {
      id: 'td_demo_01',
      userId: USER_ID,
      deviceId,
      demo: true,
      title: '図書館の本を返却する',
      memo: '今週金曜までにカウンターへ',
      done: false,
      doneAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
    },
    {
      id: 'td_demo_02',
      userId: USER_ID,
      deviceId,
      demo: true,
      title: 'ノート用の替え芯を買う',
      memo: null,
      done: false,
      doneAt: null,
      createdAt: yStartIso,
      updatedAt: yStartIso,
      deletedAt: null,
    },
  ];

  for (const td of demoTodos) {
    await store.put('todos', td);
  }

  // Unit progress & previous session (using pack units dynamically)
  const units = pack?.units || [];
  const packId = pack?.packId || 'fe-sample';
  const u1 = units[0];
  const u2 = units[1];
  const u4 = units[3];

  if (u1) {
    await store.put('unitProgress', {
      id: `${packId}:${u1.id}`,
      userId: USER_ID,
      demo: true,
      packId,
      unitId: u1.id,
      status: 'learning',
      review: { stage: 0, dueOn: addDays(todayKey, 2), lastRating: 2 },
      lastStudiedAt: yEndIso,
      totalMin: 45,
      createdAt: yStartIso,
      updatedAt: yEndIso,
      deletedAt: null,
    });

    await store.put('sessions', {
      id: 's_demo_01',
      userId: USER_ID,
      demo: true,
      trackId: 'exam',
      ref: { type: 'unit', id: u1.id, packId },
      startedAt: yStartIso,
      endedAt: yEndIso,
      pausedMs: 0,
      pauses: [],
      rating: 2,
      nextStep: '2の補数の練習から',
      position: 'p.42 / 問12',
      source: 'timer',
      dayKey: yesterdayKey,
      createdAt: yEndIso,
      updatedAt: yEndIso,
      deletedAt: null,
    });
  }

  if (u2) {
    await store.put('unitProgress', {
      id: `${packId}:${u2.id}`,
      userId: USER_ID,
      demo: true,
      packId,
      unitId: u2.id,
      status: 'reviewing',
      review: { stage: 1, dueOn: todayKey, lastRating: 2 },
      lastStudiedAt: formatLocalISO(new Date(now.getTime() - 3 * 86400000)),
      totalMin: 35,
      createdAt: yStartIso,
      updatedAt: yStartIso,
      deletedAt: null,
    });
  }

  if (u4) {
    await store.put('unitProgress', {
      id: `${packId}:${u4.id}`,
      userId: USER_ID,
      demo: true,
      packId,
      unitId: u4.id,
      status: 'mastered',
      review: { stage: 4, dueOn: null, lastRating: 3 },
      lastStudiedAt: formatLocalISO(new Date(now.getTime() - 5 * 86400000)),
      totalMin: 60,
      createdAt: yStartIso,
      updatedAt: yStartIso,
      deletedAt: null,
    });
  }

  await store.putMeta({ demoMode: true, demoCleared: false });
  return true;
}

/**
 * Summarize active demo records (to be cleared), trial sessions made during demoMode,
 * and user records (to be kept) for the clear-demo confirmation sheet.
 */
export function summarizeDemoData(store) {
  const snap = store.snapshot();
  const demo = { tasks: 0, todos: 0, sessions: 0, unitProgress: 0, total: 0 };
  const user = { tasks: 0, todos: 0, sessions: 0, unitProgress: 0, total: 0 };
  let trialSessions = 0;

  for (const col of ['tasks', 'todos', 'sessions', 'unitProgress']) {
    for (const rec of snap[col] || []) {
      if (!rec || rec.deletedAt) continue;
      if (rec.demo === true) {
        demo[col] += 1;
        demo.total += 1;
      } else if (col === 'sessions' && rec.demoTrial === true) {
        trialSessions += 1;
      } else {
        user[col] += 1;
        user.total += 1;
      }
    }
  }

  return { demo, user, trialSessions };
}

/**
 * Soft-delete ONLY demo-seeded records (demo: true) and optionally trial sessions
 * created while demoMode was active (demoTrial: true) via deletedAt tombstones,
 * preserving all user-created, user-edited, and imported records intact.
 */
export async function clearDemoData(store, { includeTrialSessions = true } = {}) {
  const prevMeta = (await store.getMeta()) || {};
  const deletedRecords = [];
  const deletedTaskIds = new Set();
  const deletedUnitProgressIds = new Set();

  for (const col of COLLECTIONS) {
    const records = await store.list(col);
    for (const rec of records) {
      if (!rec) continue;
      const isDemo = rec.demo === true;
      const isTrial = includeTrialSessions && col === 'sessions' && rec.demoTrial === true;
      if (isDemo || isTrial) {
        const ok = await store.remove(col, rec.id);
        if (ok) {
          const removed = await store.get(col, rec.id, { includeDeleted: true });
          deletedRecords.push({
            col,
            id: rec.id,
            clearedAt: removed?.deletedAt || null,
            isDemoTrial: Boolean(!isDemo && isTrial),
          });
          if (col === 'tasks') deletedTaskIds.add(rec.id);
          if (col === 'unitProgress') deletedUnitProgressIds.add(rec.id);
        }
      }
    }
  }

  // Clean dayLog references (completedToday / hidden / deferred) pointing to soft-deleted demo records
  const cleanedDayLogs = [];
  if (deletedTaskIds.size > 0 || deletedUnitProgressIds.size > 0) {
    const dayLogs = await store.list('dayLogs');
    for (const log of dayLogs) {
      if (!log || log.deletedAt) continue;

      const isDemoCompletedEntry = (entry) => {
        if (!entry || !entry.ref) return false;
        if (entry.ref.type === 'task' && deletedTaskIds.has(entry.ref.id)) return true;
        if (entry.ref.type === 'unit') {
          const progressId = `${entry.ref.packId}:${entry.ref.id}`;
          if (deletedUnitProgressIds.has(progressId)) return true;
        }
        return false;
      };

      const isDemoExcludedId = (id) => {
        if (!id) return false;
        if (deletedTaskIds.has(id) || deletedUnitProgressIds.has(id)) return true;
        if (typeof id === 'string' && id.startsWith('task:') && deletedTaskIds.has(id.slice(5))) {
          return true;
        }
        if (typeof id === 'string' && id.startsWith('unit:') && deletedUnitProgressIds.has(id.slice(5))) {
          return true;
        }
        return false;
      };

      const prevCompleted = Array.isArray(log.completedToday) ? log.completedToday : [];
      const prevHidden = Array.isArray(log.hidden) ? log.hidden : [];
      const prevDeferred = Array.isArray(log.deferred) ? log.deferred : [];

      const removedCompletedToday = prevCompleted.filter(isDemoCompletedEntry);
      const removedHidden = prevHidden.filter(isDemoExcludedId);
      const removedDeferred = prevDeferred.filter(isDemoExcludedId);

      if (
        removedCompletedToday.length > 0 ||
        removedHidden.length > 0 ||
        removedDeferred.length > 0
      ) {
        await store.put('dayLogs', {
          ...log,
          completedToday: prevCompleted.filter((e) => !isDemoCompletedEntry(e)),
          hidden: prevHidden.filter((id) => !isDemoExcludedId(id)),
          deferred: prevDeferred.filter((id) => !isDemoExcludedId(id)),
          updatedAt: formatLocalISO(new Date()),
        });
        cleanedDayLogs.push({
          dayLogId: log.id,
          removedCompletedToday,
          removedHidden,
          removedDeferred,
        });
      }
    }
  }

  await store.putMeta({ demoMode: false, demoCleared: true });

  return {
    deletedRecords,
    cleanedDayLogs,
    prevMeta: {
      demoMode: Boolean(prevMeta.demoMode),
      demoCleared: Boolean(prevMeta.demoCleared),
    },
  };
}

/**
 * Targeted Undo for clearDemoData(store):
 * Revives ONLY the specific (col, id) tombstones created by the matching clearDemoData call.
 * Any user records created, edited, or deleted after clearing demo data are NEVER rolled back,
 * and any demo ID subsequently recreated by the user is NOT overwritten.
 */
export async function restoreDemoData(store, receipt) {
  if (!receipt || !Array.isArray(receipt.deletedRecords)) {
    return { restoredCount: 0, skippedCount: 0 };
  }

  let restoredCount = 0;
  let skippedCount = 0;
  const revivedTaskIds = new Set();
  const revivedUnitProgressIds = new Set();

  for (const entry of receipt.deletedRecords) {
    if (!entry || !entry.col || !entry.id) continue;
    const current = await store.get(entry.col, entry.id, { includeDeleted: true });
    const matchesTag = entry.isDemoTrial ? current?.demoTrial === true : current?.demo === true;
    if (
      !current ||
      !matchesTag ||
      !current.deletedAt ||
      (entry.clearedAt && current.deletedAt !== entry.clearedAt)
    ) {
      skippedCount += 1;
      continue;
    }

    await store.put(entry.col, {
      ...current,
      ...(entry.isDemoTrial ? { demoTrial: true } : { demo: true }),
      deletedAt: null,
      updatedAt: formatLocalISO(new Date()),
    });
    restoredCount += 1;
    if (entry.col === 'tasks') revivedTaskIds.add(entry.id);
    if (entry.col === 'unitProgress') revivedUnitProgressIds.add(entry.id);
  }

  // Merge back ONLY cleaned dayLog entries whose corresponding demo records were actually revived
  for (const dl of receipt.cleanedDayLogs || []) {
    const currentLog = await store.get('dayLogs', dl.dayLogId);
    if (!currentLog) continue;

    const existingCompleted = Array.isArray(currentLog.completedToday)
      ? currentLog.completedToday.slice()
      : [];
    const existingItemIds = new Set(existingCompleted.map((e) => e?.itemId).filter(Boolean));
    for (const entry of dl.removedCompletedToday || []) {
      const matchesRevived =
        (entry.ref?.type === 'task' && revivedTaskIds.has(entry.ref.id)) ||
        (entry.ref?.type === 'unit' &&
          revivedUnitProgressIds.has(`${entry.ref.packId}:${entry.ref.id}`));
      if (matchesRevived && !existingItemIds.has(entry.itemId)) {
        existingCompleted.push(entry);
        existingItemIds.add(entry.itemId);
      }
    }

    const existingHidden = Array.from(
      new Set([...(currentLog.hidden || []), ...(dl.removedHidden || [])])
    );
    const existingDeferred = Array.from(
      new Set([...(currentLog.deferred || []), ...(dl.removedDeferred || [])])
    );

    await store.put('dayLogs', {
      ...currentLog,
      completedToday: existingCompleted,
      hidden: existingHidden,
      deferred: existingDeferred,
      updatedAt: formatLocalISO(new Date()),
    });
  }

  await store.putMeta({
    demoMode: receipt.prevMeta?.demoMode ?? true,
    demoCleared: receipt.prevMeta?.demoCleared ?? false,
  });

  return { restoredCount, skippedCount };
}
