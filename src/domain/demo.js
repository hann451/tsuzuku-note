import { addDays, formatLocalISO, getDayKey } from './daykey.js';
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
      dueOn: addDays(todayKey, 2),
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
      dueOn: addDays(todayKey, 5),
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
 * Soft-delete ONLY demo-seeded records (demo: true) via deletedAt tombstones,
 * preserving all user-created and imported records intact.
 */
export async function clearDemoData(store) {
  for (const col of COLLECTIONS) {
    const records = await store.list(col);
    for (const rec of records) {
      if (rec && rec.demo === true) {
        await store.remove(col, rec.id);
      }
    }
  }
  await store.putMeta({ demoMode: false, demoCleared: true });
}
