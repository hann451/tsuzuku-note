import { getDayKey } from './daykey.js';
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

function isUnitPassed(up) {
  if (!up || up.deletedAt) return false;
  if (up.revisit) return false;
  return up.status === 'mastered' || up.passed === true || up.status === 'reviewing';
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
  deferredUnitIds = [],
  dayStartHour = 4,
} = {}) {
  const estimateA = computeSubjectEstimate('A', {
    pack,
    quizAttempts,
    officialMocks,
    deferredUnitIds,
    dayStartHour,
  });
  const estimateB = computeSubjectEstimate('B', {
    pack,
    quizAttempts,
    officialMocks,
    deferredUnitIds,
    dayStartHour,
  });

  const progByUnit = new Map();
  for (const up of unitProgress || []) {
    if (!up || up.deletedAt) continue;
    if (!pack?.packId || up.packId === pack.packId) progByUnit.set(up.unitId, up);
  }

  const deferredSet = new Set(deferredUnitIds || []);
  const units = pack?.units || [];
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

  const mocksA = (officialMocks || [])
    .filter((m) => m && m.subject === 'A' && typeof m.scoreRate === 'number')
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  const criterion3 =
    mocksA.length >= 2 &&
    mocksA.slice(-2).every((m) => m.scoreRate >= OFFICIAL_MOCK_PASS_RATE);

  const mocksB = (officialMocks || [])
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
