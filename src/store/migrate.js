import { sanitizeAllowedHref, sanitizeHttpsHref, validatePack } from '../content/loader.js';

export const CURRENT_SCHEMA_VERSION = 2;

export const COLLECTIONS = ['tasks', 'sessions', 'unitProgress', 'dayLogs', 'todos', 'quizAttempts'];

function toTimestamp(iso) {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

function sanitizeTaskLinks(rec) {
  if (!rec || typeof rec !== 'object') return rec;
  if (!rec.links || typeof rec.links !== 'object') return rec;
  return {
    ...rec,
    links: {
      ...rec.links,
      obsidian: sanitizeAllowedHref(rec.links.obsidian),
      external: sanitizeAllowedHref(rec.links.external),
    },
  };
}

function sanitizeSettingsLinks(settings) {
  if (!settings || typeof settings !== 'object') return settings;
  const next = { ...settings };
  if (next.links && typeof next.links === 'object') {
    next.links = {
      ...next.links,
      quizBase: sanitizeAllowedHref(next.links.quizBase),
      guideBase: sanitizeAllowedHref(next.links.guideBase),
    };
  }
  if (next.minLine && typeof next.minLine === 'object') {
    next.minLine = {
      ...next.minLine,
      url: sanitizeAllowedHref(next.minLine.url),
    };
  }
  if (next.deadlineSync && typeof next.deadlineSync === 'object') {
    next.deadlineSync = {
      ...next.deadlineSync,
      url: sanitizeHttpsHref(next.deadlineSync.url),
    };
  }
  return next;
}

/**
 * Merge two record collections by ID.
 * Rule (Design 5-2):
 * - Same ID: keep the record with newer updatedAt.
 * - Tombstones (deletedAt != null) are preserved and carried forward so deletions never resurrect.
 */
export function mergeRecords(existingList = [], incomingList = []) {
  const byId = new Map();
  let added = 0;
  let updated = 0;
  let kept = 0;

  for (const rec of existingList) {
    if (!rec || !rec.id) continue;
    byId.set(rec.id, rec);
  }

  for (const inc of incomingList) {
    if (!inc || !inc.id) continue;
    const prev = byId.get(inc.id);
    if (!prev) {
      byId.set(inc.id, inc);
      added += 1;
      continue;
    }
    const prevTime = toTimestamp(prev.updatedAt);
    const incTime = toTimestamp(inc.updatedAt);
    if (incTime > prevTime) {
      byId.set(inc.id, inc);
      updated += 1;
    } else {
      kept += 1;
    }
  }

  return {
    records: Array.from(byId.values()),
    stats: { added, updated, kept },
  };
}

/**
 * Merge settings objects by updatedAt (newer wins).
 */
export function mergeSettings(existing, incoming) {
  if (!incoming) return existing;
  if (!existing) return incoming;
  return toTimestamp(incoming.updatedAt) > toTimestamp(existing.updatedAt)
    ? { ...existing, ...incoming }
    : existing;
}

/**
 * Filter out active demo-seeded records (demo: true) and active demo trial sessions
 * (demoTrial: true) on import, while preserving tombstones (deletedAt != null)
 * so deletions stay recorded (P1-2, P2-5).
 */
function stripActiveDemoRecords(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((rec) => {
    if (!rec || typeof rec !== 'object') return false;
    if ((rec.demo === true || rec.demoTrial === true) && !rec.deletedAt) return false;
    return true;
  });
}

/**
 * Migrate an exported payload or local store snapshot up to CURRENT_SCHEMA_VERSION,
 * stripping disallowed link schemes (only https: and obsidian: are retained)
 * and stripping active demo records while keeping tombstones.
 */
export function migrateData(payload) {
  const incomingVersion = payload?.meta?.schemaVersion;
  if (typeof incomingVersion === 'number' && incomingVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `このバックアップは新しい版（v${incomingVersion}）で作成されたため読み込めません`
    );
  }

  let customPack = null;
  if (payload?.customPack != null) {
    customPack = validatePack(payload.customPack);
  }

  const result = {
    meta: { ...(payload?.meta || {}), schemaVersion: CURRENT_SCHEMA_VERSION },
    tasks: stripActiveDemoRecords(payload?.tasks).map(sanitizeTaskLinks),
    sessions: stripActiveDemoRecords(payload?.sessions),
    unitProgress: stripActiveDemoRecords(payload?.unitProgress),
    dayLogs: stripActiveDemoRecords(payload?.dayLogs),
    todos: stripActiveDemoRecords(payload?.todos),
    quizAttempts: stripActiveDemoRecords(payload?.quizAttempts),
    settings: sanitizeSettingsLinks(payload?.settings || null),
    customPack,
  };

  return result;
}
