import { getDayKey, isValidDayKey } from './daykey.js';
import { isNoQuizUnit, isUnitPassed } from './mastery.js';
import { computeQuizStatsByUnit, FE_SITE_Q_UNIT_MAP, resolveAttemptUnitId } from './quiz.js';

export const PASS_LINE_SCORE = 600;
export const MAX_SCORE = 1000;
export const SUBJECT_B_MIN_QUESTIONS = 10;
export const OFFICIAL_MOCK_PASS_RATE = 65; // %
export const MAX_DEFERRED_WEIGHT_SHARE = 0.10;
export const WEAK_UNITS_DISPLAY_LIMIT = 3;

export const PASS_PROMISE_COPY =
  '基準を全部満たしたら、合格に必要な準備がそろった状態です。その状態にあるかどうかを、毎日そのまま見せます。';
export const ALL_READY_COPY =
  '準備はそろっています。当日は見直しの時間を残してください';

/**
 * Validate a mockResults record before saving (P0-3).
 * Constraints: 0 <= correct <= total <= 100, total > 0, subject 'A'|'B', part 1..4|'all'.
 */
export function validateMockResult(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('模試記録の形式が正しくありません');
  }
  const subject = raw.subject === 'A' || raw.subject === 'B' ? raw.subject : null;
  if (!subject) throw new Error('科目は A または B を指定してください');

  const total = Number(raw.total);
  const correct = Number(raw.correct);
  if (!Number.isInteger(total) || total <= 0 || total > 100) {
    throw new Error('問題数は 1〜100 の整数で入力してください');
  }
  if (!Number.isInteger(correct) || correct < 0 || correct > total) {
    throw new Error(`正解数は 0〜${total} の整数で入力してください`);
  }

  let part = raw.part;
  if (part !== 'all') {
    const pNum = Number(part);
    const maxPart = subject === 'A' ? 3 : 4;
    if (!Number.isInteger(pNum) || pNum < 1 || pNum > maxPart) {
      throw new Error(`部の指定が不正です（1〜${maxPart} または all）`);
    }
    part = pNum;
  }

  let round = raw.round ?? null;
  if (round !== null) {
    const rNum = Number(round);
    if (rNum !== 1 && rNum !== 2) {
      throw new Error('回数は 1 または 2 を指定してください');
    }
    round = rNum;
  }

  const takenOn = raw.takenOn || null;
  if (takenOn !== null && !isValidDayKey(takenOn)) {
    throw new Error('実施日の形式が正しくありません');
  }

  return {
    subject,
    round,
    part,
    correct,
    total,
    takenOn,
    source: typeof raw.source === 'string' && raw.source.trim() ? raw.source.trim() : 'ipa-public',
  };
}

/**
 * Aggregate mockResults collection into completed full-round official mock scores (P0-3).
 * - A record with `part === 'all'` counts as 1 full mock directly.
 * - Chunked records count as 1 full mock when all parts of a round are present
 *   (Subject A: parts 1..3; Subject B: parts 1..4).
 * Returns [{ subject, round, scoreRate, at }] sorted chronologically.
 */
export function aggregateOfficialMocks(mockResults = [], { packId = null } = {}) {
  const active = (mockResults || []).filter((m) => {
    if (!m || m.deletedAt) return false;
    if (packId && m.packId && m.packId !== packId) return false;
    if (m.subject !== 'A' && m.subject !== 'B') return false;
    const total = Number(m.total);
    const correct = Number(m.correct);
    return (
      Number.isFinite(total) &&
      total > 0 &&
      total <= 100 &&
      Number.isFinite(correct) &&
      correct >= 0 &&
      correct <= total
    );
  });

  const completed = [];
  const groupedParts = new Map(); // key: `${subject}:${round}` -> Map(part -> latestRecord)

  const recordTimestamp = (m) => String(m.takenOn || m.updatedAt || m.createdAt || '');

  for (const m of active) {
    if (m.part === 'all') {
      completed.push({
        subject: m.subject,
        round: m.round ?? null,
        scoreRate: Math.round((Number(m.correct) / Number(m.total)) * 100),
        at: recordTimestamp(m),
      });
      continue;
    }

    const pNum = Number(m.part);
    const maxPart = m.subject === 'A' ? 3 : 4;
    if (!Number.isInteger(pNum) || pNum < 1 || pNum > maxPart) continue;

    const round = m.round === 2 ? 2 : 1;
    const key = `${m.subject}:${round}`;
    if (!groupedParts.has(key)) groupedParts.set(key, new Map());
    const partMap = groupedParts.get(key);
    const existing = partMap.get(pNum);
    if (!existing || recordTimestamp(m) >= recordTimestamp(existing)) {
      partMap.set(pNum, m);
    }
  }

  for (const [key, partMap] of groupedParts.entries()) {
    const [subject, roundStr] = key.split(':');
    const needed = subject === 'A' ? 3 : 4;
    if (partMap.size < needed) continue;

    let sumCorrect = 0;
    let sumTotal = 0;
    let latestAt = '';
    for (let p = 1; p <= needed; p += 1) {
      const rec = partMap.get(p);
      if (!rec) {
        sumTotal = 0;
        break;
      }
      sumCorrect += Number(rec.correct);
      sumTotal += Number(rec.total);
      const ts = recordTimestamp(rec);
      if (ts > latestAt) latestAt = ts;
    }
    if (sumTotal > 0) {
      completed.push({
        subject,
        round: Number(roundStr),
        scoreRate: Math.round((sumCorrect / sumTotal) * 100),
        at: latestAt,
      });
    }
  }

  completed.sort((a, b) => {
    const cmp = String(a.at || '').localeCompare(String(b.at || ''));
    if (cmp !== 0) return cmp;
    return (a.round ?? 0) - (b.round ?? 0);
  });

  return completed;
}

/**
 * Bayesian smoothed accuracy per unit (claude-pass.out.md §3):
 * p_u = (correct + 0.5) / (total + 2). At 0 attempts -> 0.25 (4-choice baseline).
 */
export function computeUnitPosterior(correct = 0, total = 0) {
  const n = Math.max(0, Number(total) || 0);
  const k = Math.max(0, Math.min(n, Number(correct) || 0));
  const p = (k + 0.5) / (n + 2);
  const variance = (p * (1 - p)) / (n + 2);
  return { p, variance, total: n, correct: k };
}

/**
 * Compute estimated score (0..1000), ±2SE interval, official mock override, and top-impact unit
 * for a subject ('A' or 'B').
 */
export function computeSubjectEstimate(
  subjectId,
  {
    pack = null,
    quizAttempts = [],
    officialMocks = [],
    deferredUnitIds = [],
    dayStartHour = 4,
    qUnitMap = FE_SITE_Q_UNIT_MAP,
  } = {}
) {
  const subjectUnits = (pack?.units || []).filter((u) => u && u.subject === subjectId);
  if (subjectUnits.length === 0) {
    return {
      subject: subjectId,
      score: 250,
      margin: 250,
      lower: 0,
      upper: 500,
      answeredTotal: 0,
      insufficientData: subjectId === 'B',
      statusText: subjectId === 'B' ? 'データが足りません' : null,
      primaryDisplay: 'estimate',
      officialScoreRate: null,
      topImpactUnit: null,
      unitBreakdown: [],
    };
  }

  const statsMap = computeQuizStatsByUnit(quizAttempts, { dayStartHour, pack, qUnitMap });
  const deferredSet = new Set(deferredUnitIds || []);

  // Normalize exam weights so they sum to 1.0
  const rawWeights = subjectUnits.map((u) => (Number(u.examWeight) > 0 ? Number(u.examWeight) : 1 / subjectUnits.length));
  const weightSum = rawWeights.reduce((a, b) => a + b, 0) || 1;

  let weightedMean = 0;
  let weightedVar = 0;
  let answeredWeight = 0;
  let answeredTotal = 0;
  const unitBreakdown = [];

  subjectUnits.forEach((u, idx) => {
    const w = rawWeights[idx] / weightSum;
    const st = statsMap.get(u.id);
    const total = st?.total || 0;
    const correct = st?.correct || 0;
    const post = computeUnitPosterior(correct, total);

    weightedMean += w * post.p;
    weightedVar += w * w * post.variance;
    if (total > 0) answeredWeight += w;
    answeredTotal += total;

    const gainPoints = Math.round(w * Math.max(0, 0.85 - post.p) * MAX_SCORE);
    unitBreakdown.push({
      unitId: u.id,
      title: u.title,
      weight: w,
      total,
      correct,
      p: post.p,
      deferred: deferredSet.has(u.id),
      gainPoints,
    });
  });

  // Unanswered-unit correlation uncertainty shrinks smoothly to 0 as units are answered
  const unansweredCorrVar = (1 - Math.min(1, answeredWeight)) * 0.015;
  const se = Math.sqrt(weightedVar + unansweredCorrVar);
  const score = Math.round(weightedMean * MAX_SCORE);
  const margin = Math.round(2 * se * MAX_SCORE);
  const lower = Math.max(0, score - margin);
  const upper = Math.min(MAX_SCORE, score + margin);

  // Official mock exam rate (from explicit officialMocks or official quizAttempts)
  const subjectMocks = (officialMocks || [])
    .filter((m) => m && m.subject === subjectId && typeof m.scoreRate === 'number')
    .slice()
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  let officialScoreRate = subjectMocks.length > 0 ? Math.round(subjectMocks[subjectMocks.length - 1].scoreRate) : null;

  if (officialScoreRate == null) {
    let offTotal = 0;
    let offCorrect = 0;
    for (const u of subjectUnits) {
      const off = statsMap.get(u.id)?.officialStats;
      if (off) {
        offTotal += off.total;
        offCorrect += off.correct;
      }
    }
    if (offTotal > 0) {
      officialScoreRate = Math.round((offCorrect / offTotal) * 100);
    }
  }

  const insufficientData = subjectId === 'B' && answeredTotal < SUBJECT_B_MIN_QUESTIONS && officialScoreRate == null;

  // Single highest-impact unit to study next
  const topCandidate = unitBreakdown
    .filter((u) => !u.deferred && u.gainPoints > 0)
    .slice()
    .sort((a, b) => b.gainPoints - a.gainPoints)[0] || null;

  const topImpactUnit = topCandidate
    ? {
        unitId: topCandidate.unitId,
        title: topCandidate.title,
        gainPoints: topCandidate.gainPoints,
        tipText: `『${topCandidate.title}』を固めると +約${topCandidate.gainPoints}点`,
      }
    : null;

  return {
    subject: subjectId,
    score,
    margin,
    lower,
    upper,
    answeredTotal,
    insufficientData,
    statusText: insufficientData ? 'データが足りません' : null,
    primaryDisplay: officialScoreRate != null ? 'official' : 'estimate',
    officialScoreRate,
    distanceToPass: PASS_LINE_SCORE - score,
    lowerDistanceToPass: PASS_LINE_SCORE - lower,
    topImpactUnit,
    unitBreakdown,
  };
}

/**
 * Evaluate the 4-item Passing Readiness Checklist (claude-pass.out.md §3).
 */
export function computePassReadiness({
  pack = null,
  unitProgress = [],
  quizAttempts = [],
  officialMocks = [],
  mockResults = null,
  deferredUnitIds = [],
  dayStartHour = 4,
  qUnitMap = FE_SITE_Q_UNIT_MAP,
} = {}) {
  const effectiveMocks = Array.isArray(mockResults)
    ? [...(officialMocks || []), ...aggregateOfficialMocks(mockResults, { packId: pack?.packId })]
    : officialMocks || [];

  const estimateA = computeSubjectEstimate('A', {
    pack,
    quizAttempts,
    officialMocks: effectiveMocks,
    deferredUnitIds,
    dayStartHour,
    qUnitMap,
  });
  const estimateB = computeSubjectEstimate('B', {
    pack,
    quizAttempts,
    officialMocks: effectiveMocks,
    deferredUnitIds,
    dayStartHour,
    qUnitMap,
  });

  const progByUnit = new Map();
  for (const up of unitProgress || []) {
    if (!up || up.deletedAt) continue;
    if (!pack?.packId || up.packId === pack.packId) progByUnit.set(up.unitId, up);
  }

  const deferredSet = new Set(deferredUnitIds || []);
  const units = (pack?.units || []).filter((u) => u && !isNoQuizUnit(u, { pack, qUnitMap }));
  let deferredWeightA = 0;
  let allNonDeferredPassed = units.length > 0;
  for (const u of units) {
    if (deferredSet.has(u.id)) {
      if (u.subject === 'A') deferredWeightA += Number(u.examWeight) || 0.02;
      continue;
    }
    if (!isUnitPassed(progByUnit.get(u.id))) {
      allNonDeferredPassed = false;
    }
  }

  const criterion1 = allNonDeferredPassed && deferredWeightA <= MAX_DEFERRED_WEIGHT_SHARE + 1e-6;
  const criterion2 = estimateA.lower >= PASS_LINE_SCORE;

  const mocksA = effectiveMocks
    .filter((m) => m && m.subject === 'A' && typeof m.scoreRate === 'number')
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  const criterion3 =
    mocksA.length >= 2 &&
    mocksA.slice(-2).every((m) => m.scoreRate >= OFFICIAL_MOCK_PASS_RATE);

  const mocksB = effectiveMocks
    .filter((m) => m && m.subject === 'B' && typeof m.scoreRate === 'number')
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  const criterion4 =
    mocksB.length >= 1 && mocksB[mocksB.length - 1].scoreRate >= OFFICIAL_MOCK_PASS_RATE;

  const items = [
    {
      id: 'units_passed',
      label: '全単元を通過（または後回し単元の重み10%以下）',
      met: criterion1,
    },
    {
      id: 'subject_a_lower_600',
      label: '科目Aの推定下限が600点以上',
      met: criterion2,
    },
    {
      id: 'official_mock_a',
      label: '公開問題の模試で科目Aを2回とも65%以上',
      met: criterion3,
    },
    {
      id: 'official_mock_b',
      label: '公開問題の模試で科目Bを直近1回65%以上',
      met: criterion4,
    },
  ];

  const metCount = items.filter((it) => it.met).length;
  const allReady = metCount === items.length;

  return {
    estimateA,
    estimateB,
    items,
    metCount,
    totalCriteria: items.length,
    allReady,
    message: allReady ? ALL_READY_COPY : PASS_PROMISE_COPY,
  };
}

/**
 * Detect weak units (max 3 returned) (claude-pass.out.md §3):
 * 1. >= 3 attempts and accuracy < 60%
 * 2. Same question wrong 2 times in a row
 * 3. `revisit` ("要再訪") flag set on unitProgress
 * 4. Same wrong choice selected 2 times (when `choice` / `chosen` is recorded)
 */
export function detectWeakUnits({
  pack = null,
  unitProgress = [],
  quizAttempts = [],
  limit = WEAK_UNITS_DISPLAY_LIMIT,
  dayStartHour = 4,
  qUnitMap = FE_SITE_Q_UNIT_MAP,
} = {}) {
  const unitById = new Map((pack?.units || []).map((u) => [u.id, u]));
  const progByUnit = new Map();
  for (const up of unitProgress || []) {
    if (!up || up.deletedAt) continue;
    if (!pack?.packId || up.packId === pack.packId) progByUnit.set(up.unitId, up);
  }

  const active = (quizAttempts || []).filter(
    (a) => a && !a.deletedAt && a.u && a.q && a.syllabus !== 'old-only'
  );
  const byUnit = new Map();
  for (const att of active) {
    const uid = resolveAttemptUnitId(att, { pack, qUnitMap }) || att.u;
    if (!byUnit.has(uid)) byUnit.set(uid, []);
    byUnit.get(uid).push(att);
  }

  const allCandidateUnitIds = new Set([...byUnit.keys(), ...progByUnit.keys()]);
  const weakList = [];

  for (const unitId of allCandidateUnitIds) {
    const unit = unitById.get(unitId);
    if (!unit) continue;
    const up = progByUnit.get(unitId);
    const list = (byUnit.get(unitId) || []).slice().sort((a, b) => {
      const ta = a.at ? Date.parse(a.at) : -1;
      const tb = b.at ? Date.parse(b.at) : -1;
      if (ta !== tb) return ta - tb;
      return String(a.id).localeCompare(String(b.id));
    });

    const reasons = [];
    const total = list.length;
    const correct = list.filter((a) => a.ok).length;
    const accuracy = total > 0 ? Math.round((correct / total) * 100) : null;

    if (total >= 3 && accuracy < 60) {
      reasons.push('low_accuracy');
    }

    // Track per-question consecutive wrongs & repeated wrong choice
    const byQ = new Map();
    for (const att of list) {
      if (!byQ.has(att.q)) byQ.set(att.q, []);
      byQ.get(att.q).push(att);
    }

    let hasDoubleWrong = false;
    let hasSameWrongChoice = false;
    for (const qList of byQ.values()) {
      const last2 = qList.slice(-2);
      if (last2.length === 2 && !last2[0].ok && !last2[1].ok) {
        hasDoubleWrong = true;
      }
      const wrongChoiceCounts = new Map();
      for (const att of qList) {
        if (!att.ok && att.choice != null) {
          const k = String(att.choice);
          wrongChoiceCounts.set(k, (wrongChoiceCounts.get(k) || 0) + 1);
          if (wrongChoiceCounts.get(k) >= 2) hasSameWrongChoice = true;
        }
      }
    }

    if (hasDoubleWrong) reasons.push('repeat_wrong');
    if (up?.revisit === true) reasons.push('revisit');
    if (hasSameWrongChoice) reasons.push('same_wrong_choice');

    if (reasons.length === 0) continue;

    // Clear weakness if resolved via 2 consecutive recent correct answers after being flagged (unless revisit still set)
    const last2Unit = list.slice(-2);
    const resolvedByTwoCorrect =
      last2Unit.length === 2 &&
      last2Unit.every((a) => a.ok) &&
      !up?.revisit &&
      !(total >= 3 && accuracy < 60);
    if (resolvedByTwoCorrect) continue;

    weakList.push({
      unitId,
      title: unit.title,
      subject: unit.subject,
      examWeight: Number(unit.examWeight) || 0.02,
      total,
      correct,
      accuracy,
      reasons,
      remediation: ['解説の該当箇所を見る', '間違えた問題を解き直す', '類題を2問続けて正解する'],
    });
  }

  weakList.sort((a, b) => {
    if (b.reasons.length !== a.reasons.length) return b.reasons.length - a.reasons.length;
    return b.examWeight - a.examWeight;
  });

  return weakList.slice(0, Math.max(0, Number(limit) || WEAK_UNITS_DISPLAY_LIMIT));
}

/**
 * Compute estimated Subject A score delta compared to before today (claude-pass.out.md §2).
 * Only positive deltas should be displayed ("昨日より +N点（推定）").
 */
export function computeDailyScoreDelta({
  pack = null,
  quizAttempts = [],
  todayKey,
  dayStartHour = 4,
} = {}) {
  const beforeToday = (quizAttempts || []).filter((a) => {
    if (!a || a.deletedAt) return false;
    if (!a.at) return true;
    const d = new Date(a.at);
    if (Number.isNaN(d.getTime())) return true;
    return getDayKey(d, dayStartHour) < todayKey;
  });

  const todayEst = computeSubjectEstimate('A', { pack, quizAttempts, dayStartHour });
  const prevEst = computeSubjectEstimate('A', { pack, quizAttempts: beforeToday, dayStartHour });
  const delta = todayEst.score - prevEst.score;

  return {
    todayScore: todayEst.score,
    prevScore: prevEst.score,
    delta,
    label: delta > 0 ? `昨日より +${delta}点（推定）` : null,
  };
}
