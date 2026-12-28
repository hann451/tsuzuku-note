import { formatLocalISO, getDayKey } from './daykey.js';
import {
  applyReviewQuizResult,
  evaluateUnitCoverage,
  isUnitPassed,
  normalizeUnitPassStates,
} from './mastery.js';
import {
  computeQuizStatsByUnit,
  FE_SITE_Q_UNIT_MAP,
  getPackUnitIdSet,
  importQuizTransferCode,
  mergeQuizAttempts,
  parseQuizTransferCode,
  QUIZ_CODE_PREFIX,
  QUIZ_LOG_KEY,
  resolveAttemptUnitId,
  syncQuizAttemptsFromSameOrigin,
  validateQuizAttempt,
} from './quiz.js';

export const QUIZ_HASH_PARAM = 'r';
export const QUIZ_IMPORT_BANNER_WINDOW_MS = 2 * 60 * 60 * 1000; // 2 hours (P1-5 B)

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  const b64 =
    typeof globalThis.btoa === 'function'
      ? globalThis.btoa(bin)
      : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  if (!/^[A-Za-z0-9_-]+$/.test(str)) {
    throw new Error('Invalid base64url payload');
  }
  const pad = (4 - (str.length % 4)) % 4;
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad);
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  return Buffer.from(b64, 'base64').toString('utf8');
}

/**
 * Encode quiz attempts into a compact `#r=...` hash fragment value for cross-origin return.
 */
export function encodeQuizHashPayload(attempts = []) {
  const compact = (attempts || []).slice(-60).map((a) => ({
    id: a.id,
    q: a.q,
    u: a.u,
    ok: Boolean(a.ok),
    at: a.at || null,
  }));
  return toBase64Url(JSON.stringify({ v: 1, items: compact }));
}

/**
 * Parse `#r=...` or `?r=...` hash/query string into validated quiz attempts.
 * Accepts either TQR1: transfer codes or compact base64url JSON `{ v: 1, items: [...] }`.
 */
export function parseQuizHashResults(urlOrHash, validUnitIds = null) {
  if (typeof urlOrHash !== 'string' || !urlOrHash) return [];
  const hashIdx = urlOrHash.indexOf('#');
  const queryIdx = urlOrHash.indexOf('?');
  const candidates = [];
  if (hashIdx >= 0) {
    const frag = urlOrHash.slice(hashIdx + 1);
    const qInFrag = frag.indexOf('?');
    const fragParams = new URLSearchParams(qInFrag >= 0 ? frag.slice(qInFrag + 1) : frag);
    if (fragParams.has(QUIZ_HASH_PARAM)) candidates.push(fragParams.get(QUIZ_HASH_PARAM));
    const m = /(?:^|#|&)r=([^&]+)/.exec(frag);
    if (m) candidates.push(decodeURIComponent(m[1]));
  }
  if (queryIdx >= 0) {
    const qStr = hashIdx > queryIdx ? urlOrHash.slice(queryIdx + 1, hashIdx) : urlOrHash.slice(queryIdx + 1);
    const qParams = new URLSearchParams(qStr);
    if (qParams.has(QUIZ_HASH_PARAM)) candidates.push(qParams.get(QUIZ_HASH_PARAM));
  }

  for (const raw of candidates) {
    if (!raw || typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    try {
      if (trimmed.startsWith(QUIZ_CODE_PREFIX)) {
        return parseQuizTransferCode(trimmed, validUnitIds).valid;
      }
      const parsed = JSON.parse(fromBase64Url(trimmed));
      const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
      const valid = [];
      for (const it of items) {
        const clean = validateQuizAttempt(it, validUnitIds);
        if (clean) valid.push(clean);
      }
      if (valid.length > 0) return valid;
    } catch {
      // ignore malformed hash payload
    }
  }
  return [];
}

function findLatestAttemptIso(attempts = []) {
  let bestIso = null;
  let bestMs = -Infinity;
  for (const att of attempts) {
    if (!att?.at) continue;
    const ms = Date.parse(att.at);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      bestIso = att.at;
    }
  }
  return bestIso;
}

/**
 * Apply newly bridged quiz attempts to store.unitProgress via P0-2 cumulative coverage rules.
 * - Preserves manual/existing unitProgress fields (totalMin, lastSelfRating, legacyReview, etc.).
 * - Already-passed units (passed === true && !revisit) go directly to applyReviewQuizResult regardless of batch size.
 * - Unpassed (or revisit) units are evaluated via evaluateUnitCoverage (all unit questions answered, >= ceil(0.8 * n)).
 */
export async function applyQuizResultsToUnitProgress(
  store,
  pack,
  newAttempts = [],
  { todayKey = null, dayStartHour = 4, now = undefined, qUnitMap = FE_SITE_Q_UNIT_MAP } = {}
) {
  if (!pack || !Array.isArray(newAttempts) || newAttempts.length === 0) {
    return { updatedUnits: [] };
  }
  const hasExplicitNow = now !== undefined && now !== null;
  const effNow = hasExplicitNow ? now : new Date();
  const effTodayKey = todayKey || getDayKey(effNow, dayStartHour);
  const nowIso = formatLocalISO(effNow);
  const validUnitIds = getPackUnitIdSet(pack);

  const byUnit = new Map();
  for (const att of newAttempts) {
    const uid = resolveAttemptUnitId(att, { pack, qUnitMap }) || att.u;
    if (!uid || (validUnitIds.size > 0 && !validUnitIds.has(uid))) continue;
    if (!byUnit.has(uid)) byUnit.set(uid, []);
    byUnit.get(uid).push(att);
  }

  const allAttempts = await store.list('quizAttempts');
  const statsByUnit = computeQuizStatsByUnit(allAttempts, { dayStartHour, pack, qUnitMap });
  const updatedUnits = [];

  for (const [unitId, unitBatch] of byUnit.entries()) {
    const progressId = `${pack.packId}:${unitId}`;
    const prev = (await store.get('unitProgress', progressId)) || {
      id: progressId,
      packId: pack.packId,
      unitId,
      status: 'untouched',
      passed: false,
      passedAt: null,
      masteredAt: null,
      revisit: false,
      failStreak: 0,
      mandatoryNextDayReview: false,
      lastQuizOutcome: null,
      passSource: null,
      passCycle: { startedAt: null },
      coverage: null,
      review: null,
      lastSelfRating: null,
      legacyReview: null,
      totalMin: 0,
    };

    const unitStats = statsByUnit.get(unitId) || null;
    const recentAccuracy = unitStats ? unitStats.accuracy : null;
    const correctCount = unitBatch.filter((a) => a.ok).length;
    const totalCount = unitBatch.length;
    const isAlreadyPassed = isUnitPassed(prev);

    let nextEval;
    if (isAlreadyPassed) {
      // Already passed unit: always handle via review quiz result regardless of question count
      const allOk = correctCount === totalCount;
      nextEval = applyReviewQuizResult(prev, {
        ok: allOk,
        todayKey: effTodayKey,
        recentAccuracy,
      });
    } else {
      const cycleResetIso = hasExplicitNow
        ? nowIso
        : findLatestAttemptIso(unitBatch) || nowIso;
      nextEval = evaluateUnitCoverage(prev, {
        unitId,
        quizAttempts: allAttempts,
        pack,
        qUnitMap,
        todayKey: effTodayKey,
        nowIso: cycleResetIso,
      });
    }

    const nextRecord = {
      ...prev,
      id: progressId,
      packId: pack.packId,
      unitId,
      status: nextEval.status,
      passed: nextEval.passed,
      passedAt: nextEval.passedAt ?? prev.passedAt ?? null,
      masteredAt: nextEval.masteredAt ?? prev.masteredAt ?? null,
      revisit: Boolean(nextEval.revisit),
      failStreak: Number(nextEval.failStreak) || 0,
      mandatoryNextDayReview: Boolean(nextEval.mandatoryNextDayReview),
      passSource:
        nextEval.passSource !== undefined ? nextEval.passSource : (prev.passSource ?? null),
      passCycle:
        nextEval.passCycle !== undefined ? nextEval.passCycle : (prev.passCycle || { startedAt: null }),
      coverage:
        nextEval.coverage !== undefined ? nextEval.coverage : (prev.coverage ?? null),
      review: nextEval.review,
      lastSelfRating: prev.lastSelfRating ?? null,
      legacyReview: prev.legacyReview ?? null,
      lastStudiedAt: nowIso,
      lastQuizOutcome: nextEval.outcome,
      updatedAt: nowIso,
      deletedAt: null,
    };

    await store.put('unitProgress', nextRecord);
    updatedUnits.push({
      unitId,
      prevStatus: prev.status || 'untouched',
      nextStatus: nextRecord.status,
      outcome: nextEval.outcome,
      correct: correctCount,
      total: totalCount,
      returnToVisual: Boolean(nextEval.returnToVisual),
      coverage: nextRecord.coverage,
    });
  }

  return { updatedUnits };
}

/**
 * Run normalizeUnitPassStates against store and persist changed unitProgress records (0-4).
 */
export async function normalizeAndPersistUnitPassStates(
  store,
  pack = null,
  { todayKey = null, dayStartHour = 4, now = new Date(), qUnitMap = FE_SITE_Q_UNIT_MAP } = {}
) {
  const unitProgress = await store.list('unitProgress');
  const quizAttempts = await store.list('quizAttempts');
  const effTodayKey = todayKey || getDayKey(now, dayStartHour);
  const nowIso = formatLocalISO(now);

  const prevById = new Map();
  for (const up of unitProgress) {
    if (up && !up.deletedAt) prevById.set(up.id, up);
  }

  const changed = normalizeUnitPassStates({
    unitProgress,
    quizAttempts,
    pack,
    qUnitMap,
    todayKey: effTodayKey,
    nowIso,
  });

  let demotedCount = 0;
  let promotedCount = 0;
  for (const rec of changed) {
    const prev = prevById.get(rec.id);
    const prevLookedPassed = Boolean(
      prev && (prev.passed === true || prev.status === 'reviewing' || prev.status === 'mastered')
    );
    if (prevLookedPassed && rec.passed !== true) {
      demotedCount += 1;
    } else if (!prev?.passed && rec.passed === true) {
      promotedCount += 1;
    }
    await store.put('unitProgress', rec);
  }

  return { changed, demotedCount, promotedCount };
}

/**
 * Full bridge sync: ingests quiz results from same-origin localStorage AND optional URL `#r=` hash,
 * stores deduplicated attempts in `quizAttempts`, and updates `unitProgress` for newly added attempts.
 */
export async function syncAndBridgeQuizResults(
  store,
  pack,
  {
    storage = null,
    urlOrHash = null,
    todayKey = null,
    dayStartHour = 4,
    now = undefined,
    qUnitMap = FE_SITE_Q_UNIT_MAP,
  } = {}
) {
  if (!pack) return { added: 0, updatedUnits: [], source: 'none' };
  const validUnitIds = getPackUnitIdSet(pack);
  const beforeList = await store.list('quizAttempts', { includeDeleted: true });
  const beforeIds = new Set(beforeList.map((r) => r.id));

  // 1. Same-origin localStorage sync (read-only on quiz keys)
  const sameOriginRes = await syncQuizAttemptsFromSameOrigin(store, pack, {
    storage,
    qUnitMap,
  });

  // 2. Optional URL `#r=` / `?r=` hash payload sync (cross-origin fallback)
  let hashAdded = 0;
  if (urlOrHash) {
    const hashAttempts = parseQuizHashResults(urlOrHash, validUnitIds);
    if (hashAttempts.length > 0) {
      const current = await store.list('quizAttempts', { includeDeleted: true });
      const merged = mergeQuizAttempts(current, hashAttempts, validUnitIds);
      if (merged.added > 0) {
        const curIds = new Set(current.map((r) => r.id));
        for (const rec of merged.records) {
          if (!curIds.has(rec.id)) {
            await store.put('quizAttempts', rec);
          }
        }
        hashAdded = merged.added;
      }
    }
  }

  const totalAdded = (sameOriginRes.added || 0) + hashAdded;
  if (totalAdded === 0) {
    return { added: 0, updatedUnits: [], source: 'none' };
  }

  // Collect only the newly added non-legacy attempts to update unitProgress
  const afterList = await store.list('quizAttempts');
  const newlyAdded = afterList.filter((r) => !beforeIds.has(r.id) && !r.legacy);

  const { updatedUnits } = await applyQuizResultsToUnitProgress(store, pack, newlyAdded, {
    todayKey,
    dayStartHour,
    now,
    qUnitMap,
  });

  return {
    added: totalAdded,
    updatedUnits,
    source: hashAdded > 0 && sameOriginRes.added > 0 ? 'both' : hashAdded > 0 ? 'hash' : QUIZ_LOG_KEY,
  };
}

/**
 * Determine whether the fallback "クイズの結果を取り込む" banner should be shown (P1-5 B / QS-02):
 * Shown when returning within 2 hours of `meta.lastQuizOpenedAt` with 0 synced attempts since opening.
 */
export function shouldShowQuizImportBanner({
  meta = null,
  quizAttempts = [],
  syncAdded = 0,
  nowMs = Date.now(),
  windowMs = QUIZ_IMPORT_BANNER_WINDOW_MS,
} = {}) {
  if (Number(syncAdded) > 0) return false;
  const openedIso = meta?.lastQuizOpenedAt;
  if (!openedIso) return false;
  const openedMs = Date.parse(openedIso);
  if (!Number.isFinite(openedMs)) return false;
  const elapsed = nowMs - openedMs;
  if (elapsed < 0 || elapsed > windowMs) return false;

  const syncedMs = meta?.lastQuizSyncedAt ? Date.parse(meta.lastQuizSyncedAt) : NaN;
  if (Number.isFinite(syncedMs) && syncedMs >= openedMs) return false;

  const hasAttemptAfterOpen = (quizAttempts || []).some((att) => {
    if (!att || att.deletedAt || !att.at) return false;
    const tMs = Date.parse(att.at);
    return Number.isFinite(tMs) && tMs >= openedMs;
  });
  return !hasAttemptAfterOpen;
}

/**
 * Import a TQR1: transfer code, bridge newly added attempts into unitProgress,
 * normalize pass states, and clear pending lastQuizOpenedAt.
 */
export async function importQuizTransferCodeAndBridge(
  store,
  pack,
  codeText,
  { todayKey = null, dayStartHour = 4, now = undefined, qUnitMap = FE_SITE_Q_UNIT_MAP } = {}
) {
  const beforeList = await store.list('quizAttempts', { includeDeleted: true });
  const beforeIds = new Set(beforeList.map((r) => r.id));

  const res = await importQuizTransferCode(store, pack, codeText);
  let updatedUnits = [];
  if (res.added > 0 && pack) {
    const afterList = await store.list('quizAttempts');
    const newlyAdded = afterList.filter((r) => !beforeIds.has(r.id) && !r.legacy);
    const bridged = await applyQuizResultsToUnitProgress(store, pack, newlyAdded, {
      todayKey,
      dayStartHour,
      now,
      qUnitMap,
    });
    updatedUnits = bridged.updatedUnits || [];
  }
  await normalizeAndPersistUnitPassStates(store, pack, {
    todayKey,
    dayStartHour,
    now: now ?? new Date(),
    qUnitMap,
  });
  await store.putMeta({
    lastQuizOpenedAt: null,
    lastQuizSyncedAt: formatLocalISO(now ?? new Date()),
  });

  return {
    ...res,
    updatedUnits,
  };
}

/**
 * Click handler logic for the P1-5 B "クイズの結果を取り込む" banner:
 * Attempts to read a `TQR1:` transfer code from clipboard and import it directly;
 * falls back to opening the manual paste sheet (`onFallbackSheet`) if clipboard cannot be read
 * or does not hold a valid `TQR1:` code.
 */
export async function tryImportQuizFromClipboardOrFallback({
  store,
  pack,
  clipboard = globalThis.navigator?.clipboard,
  dayStartHour = 4,
  todayKey = null,
  onFallbackSheet = null,
} = {}) {
  if (clipboard && typeof clipboard.readText === 'function') {
    try {
      const clipText = await clipboard.readText();
      const trimmed = typeof clipText === 'string' ? clipText.trim() : '';
      if (trimmed.startsWith(QUIZ_CODE_PREFIX)) {
        const res = await importQuizTransferCodeAndBridge(store, pack, trimmed, {
          todayKey,
          dayStartHour,
        });
        return { imported: true, method: 'clipboard', ...res };
      }
    } catch {
      // Clipboard denied or malformed TQR1 -> fall through to manual paste sheet
    }
  }
  if (typeof onFallbackSheet === 'function') {
    onFallbackSheet();
  }
  return { imported: false, method: 'sheet' };
}
