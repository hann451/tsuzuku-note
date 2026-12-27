import { sanitizeHttpsHref } from '../content/loader.js';
import { formatLocalISO, formatTimeHHMM, getCalendarDayKey } from './daykey.js';

export const MAX_SYNC_ITEMS = 2000;
export const MAX_SYNC_BODY_BYTES = 1024 * 1024;
export const DEFAULT_SYNC_TIMEOUT_MS = 8000;
export const AUTO_SYNC_VISIBLE_INTERVAL_MS = 30 * 60 * 1000;
export const INITIAL_IMPORT_PAST_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
export const STALE_DATA_WARN_MS = 24 * 60 * 60 * 1000;

const EXTERNAL_ID_RE = /^webclass:[^:\s]+:[^:\s]+$/;
const ISO_NO_OFFSET_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
const VALID_KINDS = new Set(['report', 'test', 'material', 'notice']);
const VALID_AUTH_STATUSES = new Set(['ok', 'expired', 'unknown']);
const VALID_ITEM_STATUSES = new Set([
  'submitted_confirmed',
  'not_submitted',
  'resubmission_required',
  'unverified_exam',
  'unknown',
]);

const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = 0xffffffffffffffffn;

const inFlightByStore = new WeakMap();

/**
 * Normalize and validate a WebClass sync JSON URL (https:// only).
 */
export function normalizeSyncUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return sanitizeHttpsHref(trimmed);
}

/**
 * Deterministic 64-bit FNV-1a hex digest over UTF-8 bytes.
 */
function fnv1a64hex(str) {
  const bytes = new TextEncoder().encode(str);
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * FNV_PRIME) & FNV_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Convert a validated WebClass externalId ("webclass:<courseId>:<itemId>")
 * into a deterministic task ID ("t_wc_<16-hex>").
 */
export function externalIdToTaskId(externalId) {
  if (typeof externalId !== 'string' || !EXTERNAL_ID_RE.test(externalId)) {
    return null;
  }
  return `t_wc_${fnv1a64hex(externalId)}`;
}

/**
 * Parse an ISO-8601 timestamp string into epoch ms.
 * Timestamps without a timezone offset are interpreted as JST (+09:00).
 */
export function parseSyncTimestampMs(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = ISO_NO_OFFSET_RE.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}+09:00`
    : trimmed;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

function toLocalIso(raw) {
  const ms = parseSyncTimestampMs(raw);
  if (ms === null) return null;
  return formatLocalISO(new Date(ms));
}

/**
 * Derive local calendar dueOn ("YYYY-MM-DD") from a WebClass dueAt timestamp.
 * - Offset-less timestamps default to +09:00.
 * - Exact local midnight (00:00:00.000) shifts to the previous calendar day.
 */
export function deriveDueOn(dueAt) {
  const ms = parseSyncTimestampMs(dueAt);
  if (ms === null) return null;
  const d = new Date(ms);
  if (
    d.getHours() === 0 &&
    d.getMinutes() === 0 &&
    d.getSeconds() === 0 &&
    d.getMilliseconds() === 0
  ) {
    d.setDate(d.getDate() - 1);
  }
  return getCalendarDayKey(d);
}

/**
 * Format local due time ("HH:MM", or "24:00" for shifted 00:00 deadlines)
 * only when dueAt matches the task's current dueOn (unmodified by user).
 */
export function formatDueTimeForTask(dueAt, dueOn) {
  if (!dueAt || !dueOn) return null;
  if (deriveDueOn(dueAt) !== dueOn) return null;
  const ms = parseSyncTimestampMs(dueAt);
  if (ms === null) return null;
  const d = new Date(ms);
  if (
    d.getHours() === 0 &&
    d.getMinutes() === 0 &&
    d.getSeconds() === 0 &&
    d.getMilliseconds() === 0
  ) {
    return '24:00';
  }
  return formatTimeHHMM(d);
}

/**
 * Resolve effective boolean/null submitted state from normalized remoteStatus.
 * - submitted_confirmed -> true (complete)
 * - not_submitted / resubmission_required -> false (open)
 * - unverified_exam / unknown -> null (leave status unchanged, respect manual done)
 */
function remoteStatusToSubmitted(remoteStatus) {
  if (remoteStatus === 'submitted_confirmed') return true;
  if (remoteStatus === 'not_submitted' || remoteStatus === 'resubmission_required') {
    return false;
  }
  return null;
}

/**
 * Validate and sanitize a fetched deadlines.json payload (schemaVersion 1).
 */
export function validatePayload(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return { ok: false, code: 'bad_schema', payload: null, invalid: 0 };
  }

  if (typeof json.schemaVersion !== 'number' || !Number.isFinite(json.schemaVersion)) {
    return { ok: false, code: 'bad_schema', payload: null, invalid: 0 };
  }
  if (json.schemaVersion > 1) {
    return { ok: false, code: 'unsupported_version', payload: null, invalid: 0 };
  }
  if (json.schemaVersion !== 1) {
    return { ok: false, code: 'bad_schema', payload: null, invalid: 0 };
  }

  if (!Array.isArray(json.items) || json.items.length > MAX_SYNC_ITEMS) {
    return { ok: false, code: 'bad_schema', payload: null, invalid: 0 };
  }

  const authStatus = VALID_AUTH_STATUSES.has(json.authStatus) ? json.authStatus : 'unknown';
  const generatedAt =
    typeof json.generatedAt === 'string' && parseSyncTimestampMs(json.generatedAt) !== null
      ? json.generatedAt.trim()
      : null;

  const items = [];
  let invalid = 0;

  for (const raw of json.items) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      invalid += 1;
      continue;
    }

    const externalId = typeof raw.externalId === 'string' ? raw.externalId.trim() : '';
    if (!EXTERNAL_ID_RE.test(externalId)) {
      invalid += 1;
      continue;
    }

    const rawTitle = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!rawTitle) {
      invalid += 1;
      continue;
    }
    const title = rawTitle.slice(0, 200);

    if (typeof raw.kind !== 'string' || !VALID_KINDS.has(raw.kind)) {
      invalid += 1;
      continue;
    }

    // Validate submitted if present
    if (
      raw.submitted !== undefined &&
      raw.submitted !== true &&
      raw.submitted !== false &&
      raw.submitted !== null
    ) {
      invalid += 1;
      continue;
    }

    // Resolve remoteStatus (prefer explicit item.status, fallback to item.submitted)
    let remoteStatus;
    if (raw.status !== undefined && raw.status !== null) {
      if (typeof raw.status !== 'string' || !raw.status.trim()) {
        invalid += 1;
        continue;
      }
      const trimmedStatus = raw.status.trim();
      remoteStatus = VALID_ITEM_STATUSES.has(trimmedStatus) ? trimmedStatus : 'unknown';
    } else {
      if (raw.submitted === undefined) {
        invalid += 1;
        continue;
      }
      if (raw.submitted === true) remoteStatus = 'submitted_confirmed';
      else if (raw.submitted === false) remoteStatus = 'not_submitted';
      else remoteStatus = 'unknown';
    }

    const submitted = remoteStatusToSubmitted(remoteStatus);

    const courseName =
      typeof raw.courseName === 'string' && raw.courseName.trim()
        ? raw.courseName.trim().slice(0, 120)
        : null;
    const dueAt =
      typeof raw.dueAt === 'string' && parseSyncTimestampMs(raw.dueAt) !== null
        ? raw.dueAt.trim()
        : null;
    const availableFrom =
      typeof raw.availableFrom === 'string' && raw.availableFrom.trim()
        ? raw.availableFrom.trim()
        : null;
    const submittedAt =
      typeof raw.submittedAt === 'string' && parseSyncTimestampMs(raw.submittedAt) !== null
        ? raw.submittedAt.trim()
        : null;
    const url = sanitizeHttpsHref(raw.url);

    items.push({
      externalId,
      courseName,
      title,
      kind: raw.kind,
      dueAt,
      availableFrom,
      remoteStatus,
      submitted,
      submittedAt,
      url,
    });
  }

  return {
    ok: true,
    code: 'ok',
    payload: {
      schemaVersion: 1,
      generatedAt,
      authStatus,
      items,
    },
    invalid,
  };
}

function sameSyncRelevant(a, b) {
  if (!a || !b) return false;
  if (
    a.title !== b.title ||
    (a.dueOn ?? null) !== (b.dueOn ?? null) ||
    (a.dueAt ?? null) !== (b.dueAt ?? null) ||
    (a.externalId ?? null) !== (b.externalId ?? null) ||
    a.status !== b.status ||
    (a.doneAt ?? null) !== (b.doneAt ?? null) ||
    (a.links?.external ?? null) !== (b.links?.external ?? null)
  ) {
    return false;
  }

  const sa = a.sync || {};
  const sb = b.sync || {};
  if (
    (sa.source ?? null) !== (sb.source ?? null) ||
    (sa.kind ?? null) !== (sb.kind ?? null) ||
    (sa.courseName ?? null) !== (sb.courseName ?? null) ||
    (sa.availableFrom ?? null) !== (sb.availableFrom ?? null) ||
    (sa.remoteStatus ?? null) !== (sb.remoteStatus ?? null) ||
    (sa.appliedDoneAt ?? null) !== (sb.appliedDoneAt ?? null) ||
    (sa.missingSince ?? null) !== (sb.missingSince ?? null)
  ) {
    return false;
  }

  const ra = sa.remote || {};
  const rb = sb.remote || {};
  return (
    (ra.title ?? null) === (rb.title ?? null) &&
    (ra.dueOn ?? null) === (rb.dueOn ?? null) &&
    (ra.submitted ?? null) === (rb.submitted ?? null) &&
    (ra.submittedAt ?? null) === (rb.submittedAt ?? null)
  );
}

/**
 * Pure merge planner: computes task upserts and stats without touching storage or DOM.
 * `tasks` must include soft-deleted tombstones so deleted items are never resurrected.
 */
export function planDeadlineMerge(tasks = [], payload, { nowMs = Date.now() } = {}) {
  const byExt = new Map();
  const byId = new Map();
  let linkedOpenCount = 0;

  for (const tk of tasks) {
    if (!tk) continue;
    if (tk.id) byId.set(tk.id, tk);
    if (tk.externalId) {
      byExt.set(tk.externalId, tk);
      if (!tk.deletedAt && tk.status !== 'done') {
        linkedOpenCount += 1;
      }
    }
  }

  const stats = {
    added: 0,
    updated: 0,
    completed: 0,
    reopened: 0,
    missing: 0,
    skippedDeleted: 0,
    invalid: 0,
  };
  const upserts = [];
  const seen = new Set();
  const nowIso = formatLocalISO(new Date(nowMs));
  let reportTestCount = 0;

  for (const it of payload?.items || []) {
    if (!it || (it.kind !== 'report' && it.kind !== 'test')) continue;
    if (seen.has(it.externalId)) continue;
    seen.add(it.externalId);
    reportTestCount += 1;

    const deterministicId = externalIdToTaskId(it.externalId);
    if (!deterministicId) continue;

    const remoteDueOn = deriveDueOn(it.dueAt);
    const cur = byExt.get(it.externalId) ?? byId.get(deterministicId) ?? null;

    if (cur?.deletedAt) {
      stats.skippedDeleted += 1;
      continue;
    }

    if (!cur) {
      if (it.submitted === true) continue;
      if (it.dueAt) {
        const dueMs = parseSyncTimestampMs(it.dueAt);
        if (dueMs !== null && dueMs < nowMs - INITIAL_IMPORT_PAST_WINDOW_MS) {
          continue;
        }
      }
      upserts.push({
        id: deterministicId,
        trackId: 'assignment',
        title: it.title,
        dueOn: remoteDueOn,
        dueAt: it.dueAt ?? null,
        externalId: it.externalId,
        estimateMin: null,
        nextStep: null,
        position: null,
        links: {
          obsidian: null,
          external: it.url ?? null,
        },
        status: 'open',
        doneAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
        sync: {
          source: 'webclass',
          kind: it.kind,
          courseName: it.courseName ?? null,
          availableFrom: it.availableFrom ?? null,
          remoteStatus: it.remoteStatus,
          remote: {
            title: it.title,
            dueOn: remoteDueOn,
            submitted: it.submitted,
            submittedAt: it.submittedAt ?? null,
          },
          appliedDoneAt: null,
          lastSeenGeneratedAt: payload.generatedAt ?? null,
          missingSince: null,
        },
      });
      stats.added += 1;
      continue;
    }

    const prevSync = cur.sync || {};
    const prevR = prevSync.remote || {};
    const prevSubmitted = prevR.submitted ?? null;
    const next = structuredClone(cur);

    next.externalId = cur.externalId || it.externalId;

    // 3-way check: follow remote title/dueOn only when user has not edited them locally
    if (cur.title === prevR.title) {
      next.title = it.title;
    }
    if ((cur.dueOn ?? null) === (prevR.dueOn ?? null)) {
      next.dueOn = remoteDueOn;
    }

    // Always keep WebClass dueAt reference & external URL fresh
    next.dueAt = it.dueAt ?? null;
    next.links = {
      obsidian: null,
      ...(cur.links || {}),
      external: it.url ?? cur.links?.external ?? null,
    };

    // Completion transition: react only on change when remote submitted is non-null
    let nextAppliedDoneAt = prevSync.appliedDoneAt ?? null;
    let statusChanged = false;
    if (it.submitted !== null && it.submitted !== prevSubmitted) {
      if (it.submitted === true && cur.status !== 'done') {
        const doneAt = toLocalIso(it.submittedAt) ?? nowIso;
        next.status = 'done';
        next.doneAt = doneAt;
        nextAppliedDoneAt = doneAt;
        stats.completed += 1;
        statusChanged = true;
      } else if (
        it.submitted === false &&
        cur.status === 'done' &&
        prevSync.appliedDoneAt &&
        cur.doneAt === prevSync.appliedDoneAt
      ) {
        next.status = 'open';
        next.doneAt = null;
        nextAppliedDoneAt = null;
        stats.reopened += 1;
        statusChanged = true;
      }
    }

    next.sync = {
      ...prevSync,
      source: 'webclass',
      kind: it.kind,
      courseName: it.courseName ?? null,
      availableFrom: it.availableFrom ?? null,
      remoteStatus: it.remoteStatus,
      remote: {
        title: it.title,
        dueOn: remoteDueOn,
        submitted: it.submitted ?? prevSubmitted,
        submittedAt: it.submittedAt ?? null,
      },
      appliedDoneAt: nextAppliedDoneAt,
      lastSeenGeneratedAt: payload.generatedAt ?? null,
      missingSince: null,
    };

    if (!sameSyncRelevant(cur, next)) {
      next.updatedAt = nowIso;
      upserts.push(next);
      if (!statusChanged) {
        stats.updated += 1;
      }
    }
  }

  // Flag missing items ONLY when authStatus === 'ok' and not a suspected empty-fetch failure
  if (payload?.authStatus === 'ok' && !(reportTestCount === 0 && linkedOpenCount >= 3)) {
    for (const tk of tasks) {
      if (
        tk &&
        tk.externalId &&
        !tk.deletedAt &&
        !seen.has(tk.externalId) &&
        !tk.sync?.missingSince
      ) {
        upserts.push({
          ...structuredClone(tk),
          updatedAt: nowIso,
          sync: {
            ...(tk.sync || {}),
            missingSince: payload.generatedAt ?? nowIso,
          },
        });
        stats.missing += 1;
      }
    }
  }

  return { upserts, stats };
}

/**
 * Fetch deadlines.json with CORS simple GET (no custom headers to avoid preflight),
 * AbortController timeout, and 1MB body limit.
 */
export async function fetchDeadlines(
  url,
  { fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_SYNC_TIMEOUT_MS } = {}
) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, code: 'network', httpStatus: null, json: null };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    });

    if (!res || !res.ok) {
      return {
        ok: false,
        code: 'http',
        httpStatus: typeof res?.status === 'number' ? res.status : null,
        json: null,
      };
    }

    const text = await res.text();
    const byteLen = new TextEncoder().encode(text).byteLength;
    if (byteLen > MAX_SYNC_BODY_BYTES) {
      return { ok: false, code: 'bad_json', httpStatus: res.status ?? 200, json: null };
    }

    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, code: 'bad_json', httpStatus: res.status ?? 200, json: null };
    }

    return { ok: true, code: 'ok', httpStatus: res.status ?? 200, json };
  } catch (err) {
    if (timedOut || err?.name === 'AbortError') {
      return { ok: false, code: 'timeout', httpStatus: null, json: null };
    }
    return { ok: false, code: 'network', httpStatus: null, json: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Return true when enough time (30 min) has elapsed since the last sync attempt
 * to trigger an automatic foreground sync.
 */
export function shouldAutoSyncOnVisible(metaDeadlineSync, nowMs = Date.now()) {
  if (!metaDeadlineSync?.lastAttemptAt) return true;
  const lastMs = Date.parse(metaDeadlineSync.lastAttemptAt);
  if (!Number.isFinite(lastMs)) return true;
  return nowMs - lastMs >= AUTO_SYNC_VISIBLE_INTERVAL_MS;
}

/**
 * Return true when the last fetched Pi payload is older than 24 hours.
 */
export function isSyncPayloadStale(metaDeadlineSync, nowMs = Date.now()) {
  if (!metaDeadlineSync?.lastGeneratedAt) return false;
  const genMs = parseSyncTimestampMs(metaDeadlineSync.lastGeneratedAt);
  if (genMs === null) return false;
  return nowMs - genMs >= STALE_DATA_WARN_MS;
}

/**
 * Execute a full WebClass deadline sync against `store`.
 * Serialized per store: concurrent calls share the active in-flight Promise.
 */
export function runDeadlineSync({
  store,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  reason = 'manual',
  timeoutMs = DEFAULT_SYNC_TIMEOUT_MS,
} = {}) {
  if (!store) {
    return Promise.resolve({
      ok: false,
      skipped: 'no_store',
      code: 'no_store',
      changed: false,
      stats: null,
    });
  }

  const existing = inFlightByStore.get(store);
  if (existing) return existing;

  const task = (async () => {
    const settings = await store.getSettings();
    const url = normalizeSyncUrl(settings?.deadlineSync?.url);
    if (!url) {
      return {
        ok: false,
        skipped: 'no_url',
        code: 'no_url',
        changed: false,
        stats: null,
        reason,
      };
    }

    const fetched = await fetchDeadlines(url, { fetchImpl, timeoutMs });
    const attemptNowMs = now();
    const attemptAt = formatLocalISO(new Date(attemptNowMs));
    const prevMeta = (await store.getMeta())?.deadlineSync || {};

    if (!fetched.ok) {
      await store.putMeta({
        deadlineSync: {
          ...prevMeta,
          lastAttemptAt: attemptAt,
          lastResult: fetched.code,
          lastHttpStatus: fetched.httpStatus ?? null,
        },
      });
      return {
        ok: false,
        code: fetched.code,
        httpStatus: fetched.httpStatus ?? null,
        changed: false,
        stats: null,
        reason,
      };
    }

    const validated = validatePayload(fetched.json);
    if (!validated.ok) {
      await store.putMeta({
        deadlineSync: {
          ...prevMeta,
          lastAttemptAt: attemptAt,
          lastResult: validated.code,
          lastHttpStatus: fetched.httpStatus ?? null,
        },
      });
      return {
        ok: false,
        code: validated.code,
        httpStatus: fetched.httpStatus ?? null,
        changed: false,
        stats: null,
        reason,
      };
    }

    // Reject stale rollback payload (generatedAt older than previously accepted)
    if (validated.payload.generatedAt && prevMeta.lastGeneratedAt) {
      const incomingMs = parseSyncTimestampMs(validated.payload.generatedAt);
      const prevMs = parseSyncTimestampMs(prevMeta.lastGeneratedAt);
      if (incomingMs !== null && prevMs !== null && incomingMs < prevMs) {
        await store.putMeta({
          deadlineSync: {
            ...prevMeta,
            lastAttemptAt: attemptAt,
            lastResult: 'stale',
            lastHttpStatus: fetched.httpStatus ?? null,
          },
        });
        return {
          ok: false,
          code: 'stale',
          httpStatus: fetched.httpStatus ?? null,
          changed: false,
          stats: null,
          reason,
        };
      }
    }

    // Re-read tasks AFTER fetch so any user edits during network wait are respected
    const tasks = await store.list('tasks', { includeDeleted: true });
    const mergeNowMs = now();
    const { upserts, stats } = planDeadlineMerge(tasks, validated.payload, {
      nowMs: mergeNowMs,
    });
    stats.invalid = validated.invalid;

    for (const rec of upserts) {
      await store.put('tasks', rec);
    }

    const successAt = formatLocalISO(new Date(mergeNowMs));
    const lastResult = validated.payload.authStatus === 'ok' ? 'ok' : 'auth_expired';

    await store.putMeta({
      deadlineSync: {
        ...prevMeta,
        lastAttemptAt: successAt,
        lastSuccessAt: successAt,
        lastResult,
        lastHttpStatus: fetched.httpStatus ?? 200,
        lastAuthStatus: validated.payload.authStatus,
        lastGeneratedAt: validated.payload.generatedAt ?? prevMeta.lastGeneratedAt ?? null,
        lastStats: stats,
      },
    });

    return {
      ok: true,
      code: lastResult,
      authStatus: validated.payload.authStatus,
      httpStatus: fetched.httpStatus ?? 200,
      changed: upserts.length > 0,
      stats,
      reason,
    };
  })().finally(() => {
    if (inFlightByStore.get(store) === task) {
      inFlightByStore.delete(store);
    }
  });

  inFlightByStore.set(store, task);
  return task;
}
