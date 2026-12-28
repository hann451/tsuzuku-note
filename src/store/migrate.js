import { sanitizeAllowedHref, sanitizeHttpsHref, validatePack } from '../content/loader.js';

export const CURRENT_SCHEMA_VERSION = 3;

export const COLLECTIONS = [
  'tasks',
  'sessions',
  'unitProgress',
  'dayLogs',
  'todos',
  'quizAttempts',
  'mockResults',
];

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
      ...(next.links.officialExamUrl !== undefined
        ? { officialExamUrl: sanitizeHttpsHref(next.links.officialExamUrl) }
        : {}),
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
 * Convert legacy meta.officialMocks entries into v3 mockResults collection records.
 */
export function convertLegacyOfficialMocks(officialMocks = [], fallbackNowIso = null) {
  if (!Array.isArray(officialMocks) || officialMocks.length === 0) return [];
  const nowIso = fallbackNowIso || new Date().toISOString();
  const out = [];
  officialMocks.forEach((m, idx) => {
    if (!m || typeof m !== 'object') return;
    const subject = m.subject === 'B' ? 'B' : 'A';
    const rawRate = Number(m.scoreRate);
    if (!Number.isFinite(rawRate)) return;
    const correct = Math.max(0, Math.min(100, Math.round(rawRate)));
    const takenOn =
      typeof m.at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(m.at)
        ? m.at.slice(0, 10)
        : null;
    const ts = typeof m.at === 'string' && m.at ? m.at : nowIso;
    const round = m.round === 1 || m.round === 2 ? m.round : null;
    out.push({
      id: typeof m.id === 'string' && m.id ? m.id : `mock_legacy_${idx}_${subject}_${takenOn || 'na'}`,
      packId: typeof m.packId === 'string' && m.packId ? m.packId : 'fe-sample',
      subject,
      round,
      part: 'all',
      total: 100,
      correct,
      legacyRate: true,
      takenOn,
      source: 'ipa-public',
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    });
  });
  return out;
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

  const baseMockResults = stripActiveDemoRecords(payload?.mockResults);
  const legacyMocks = convertLegacyOfficialMocks(payload?.meta?.officialMocks);
  const mockResults =
    legacyMocks.length > 0
      ? mergeRecords(baseMockResults, legacyMocks).records
      : baseMockResults;

  const nextMeta = { ...(payload?.meta || {}), schemaVersion: CURRENT_SCHEMA_VERSION };
  if ('officialMocks' in nextMeta) {
    delete nextMeta.officialMocks;
  }

  const result = {
    meta: nextMeta,
    tasks: stripActiveDemoRecords(payload?.tasks).map(sanitizeTaskLinks),
    sessions: stripActiveDemoRecords(payload?.sessions),
    unitProgress: stripActiveDemoRecords(payload?.unitProgress),
    dayLogs: stripActiveDemoRecords(payload?.dayLogs),
    todos: stripActiveDemoRecords(payload?.todos),
    quizAttempts: stripActiveDemoRecords(payload?.quizAttempts),
    mockResults,
    settings: sanitizeSettingsLinks(payload?.settings || null),
    customPack,
  };

  return result;
}
