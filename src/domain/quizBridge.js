import { formatLocalISO, getDayKey } from './daykey.js';
import { applyReviewQuizResult, evaluateUnitQuizBatch, MASTERY_BATCH_SIZE } from './mastery.js';
import {
  computeQuizStatsByUnit,
  FE_SITE_Q_UNIT_MAP,
  getPackUnitIdSet,
  mergeQuizAttempts,
  parseQuizTransferCode,
  QUIZ_CODE_PREFIX,
  QUIZ_LOG_KEY,
  resolveAttemptUnitId,
  syncQuizAttemptsFromSameOrigin,
  validateQuizAttempt,
} from './quiz.js';

export const QUIZ_HASH_PARAM = 'r';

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

/**
 * Apply newly bridged quiz attempts to store.unitProgress via mastery rules (claude-pass.out.md 便1).
 * - Preserves manual/existing unitProgress fields (totalMin, etc.).
 * - When a unit receives a learning batch (>= 5 attempts, or >= 1 for already-passed review), updates status/review/revisit.
 * - Marks unit as `learning` if < 5 attempts on an untouched unit.
 */
export async function applyQuizResultsToUnitProgress(
  store,
  pack,
  newAttempts = [],
  { todayKey = null, dayStartHour = 4, now = new Date(), qUnitMap = FE_SITE_Q_UNIT_MAP } = {}
) {
  if (!pack || !Array.isArray(newAttempts) || newAttempts.length === 0) {
    return { updatedUnits: [] };
  }
  const effTodayKey = todayKey || getDayKey(now, dayStartHour);
  const nowIso = formatLocalISO(now);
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
      review: null,
      totalMin: 0,
    };

    const unitStats = statsByUnit.get(unitId) || null;
    const recentAccuracy = unitStats ? unitStats.accuracy : null;
    const correctCount = unitBatch.filter((a) => a.ok).length;
    const totalCount = unitBatch.length;
    const isAlreadyPassed = prev.passed === true || prev.status === 'reviewing' || prev.status === 'mastered';

    let nextEval;
    if (isAlreadyPassed && !prev.revisit && totalCount < MASTERY_BATCH_SIZE) {
      // Review session (1..4 questions on an already-passed unit)
      const allOk = correctCount === totalCount;
      nextEval = applyReviewQuizResult(prev, {
        ok: allOk,
        todayKey: effTodayKey,
        recentAccuracy,
      });
    } else if (totalCount >= MASTERY_BATCH_SIZE) {
      // Standard 5-question unit batch -> full mastery evaluation
      nextEval = evaluateUnitQuizBatch(prev, {
        correct: correctCount,
        total: totalCount,
        todayKey: effTodayKey,
      });
    } else {
      // Partial attempt (< 5 questions on untouched/learning unit): move untouched -> learning
      nextEval = {
        status: prev.status === 'untouched' ? 'learning' : prev.status,
        passed: Boolean(prev.passed),
        passedAt: prev.passedAt || null,
        revisit: Boolean(prev.revisit),
        failStreak: Number(prev.failStreak) || 0,
        mandatoryNextDayReview: Boolean(prev.mandatoryNextDayReview),
        review: prev.review || null,
        outcome: 'partial',
      };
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
      review: nextEval.review,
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
    });
  }

  return { updatedUnits };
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
    now = new Date(),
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
