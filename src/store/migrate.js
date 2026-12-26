import { sanitizeAllowedHref } from '../content/loader.js';

export const CURRENT_SCHEMA_VERSION = 1;

export const COLLECTIONS = ['tasks', 'sessions', 'unitProgress', 'dayLogs'];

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
 * Migrate an exported payload or local store snapshot up to CURRENT_SCHEMA_VERSION,
 * stripping disallowed link schemes (only https: and obsidian: are retained).
 */
export function migrateData(payload) {
  const version = payload?.meta?.schemaVersion ?? payload?.schemaVersion ?? 1;
  const result = {
    meta: { ...(payload?.meta || {}), schemaVersion: CURRENT_SCHEMA_VERSION },
    tasks: Array.isArray(payload?.tasks) ? payload.tasks.map(sanitizeTaskLinks) : [],
    sessions: Array.isArray(payload?.sessions) ? payload.sessions : [],
    unitProgress: Array.isArray(payload?.unitProgress) ? payload.unitProgress : [],
    dayLogs: Array.isArray(payload?.dayLogs) ? payload.dayLogs : [],
    settings: sanitizeSettingsLinks(payload?.settings || null),
  };

  if (version < 1) {
    result.meta.schemaVersion = 1;
  }

  return result;
}
