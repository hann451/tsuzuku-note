import { addDays, diffDays, formatLocalISO, formatShortDateJa, getDayKey } from './daykey.js';
import { detectWeakUnits } from './estimate.js';
import {
  computeUnitCoverage,
  DAILY_REVIEW_LIMIT,
  getUnitQuestionIds,
  isNoQuizUnit,
  isUnitPassed,
  selectDailyReviewBatch,
} from './mastery.js';
import { computeQuizStatsByUnit, FE_SITE_Q_UNIT_MAP, resolveAttemptUnitId } from './quiz.js';
import { computeReviewQueue } from './review.js';
import { aggregateMinutesByDay, collectMinLineDays, getWeekStartDayKey } from './streak.js';
import { mutateDayLog, setDayLogMinLineDone } from './today.js';

export const DEFAULT_EXAM_DAYS_AHEAD = 84; // 12 weeks if examDate is unset
export const FINAL_PHASE_DAYS = 21;
export const NO_NEW_MOCK_DAYS = 5;
export const EVE_PHASE_DAYS = 1;
export const WEEKLY_REST_ALLOWANCE = 2;
export const UNPASSED_BACKLOG_LIMIT = 2;
export const SUBJECT_B_CADENCE_THRESHOLD = 3; // after passing 3 Subject B units
export const SUBJECT_B_CADENCE_INTERVAL = 3; // every 3rd study day

export const PHASE_LABELS = {
  initial: '初回学習',
  consolidate: '固め',
  final: '直前',
  eve: '前日・当日',
};

function getOrderedPackUnits(pack, deferredSet = new Set()) {
  if (!pack || !Array.isArray(pack.units)) return [];
  return pack.units
    .filter((u) => u && !deferredSet.has(u.id))
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

function buildProgressMap(unitProgress = [], packId = null) {
  const map = new Map();
  for (const up of unitProgress || []) {
    if (!up || up.deletedAt) continue;
    if (packId && up.packId !== packId) continue;
    map.set(up.unitId, up);
  }
  return map;
}

function collectActiveStudyDaySet({ sessions = [], dayLogs = [] } = {}) {
  const minsByDay = aggregateMinutesByDay(sessions);
  const minLineSet = collectMinLineDays(dayLogs);
  const active = new Set();
  for (const [dk, mins] of minsByDay.entries()) {
    if (mins >= 1) active.add(dk);
  }
  for (const dk of minLineSet) active.add(dk);
  return active;
}

/**
 * Compute current study phase daily (never persisted).
 * - eve: <= 1 day until exam
 * - final: 2..21 days until exam (noNewMockWindow when <= 5 days)
 * - consolidate: >= 22 days and all non-deferred units passed
 * - initial: >= 22 days and unpassed units remain
 */
export function computeStudyPhase({
  examDate = null,
  todayKey,
  unitProgress = [],
  pack = null,
  deferredUnitIds = [],
  qUnitMap = FE_SITE_Q_UNIT_MAP,
} = {}) {
  const isDefaultExamDate = !examDate || !/^\d{4}-\d{2}-\d{2}$/.test(examDate);
  const effectiveExamDate = isDefaultExamDate
    ? addDays(todayKey, DEFAULT_EXAM_DAYS_AHEAD)
    : examDate;
  const daysUntilExam = diffDays(todayKey, effectiveExamDate);

  const deferredSet = new Set(deferredUnitIds || []);
  const orderedUnits = getOrderedPackUnits(pack, deferredSet).filter(
    (u) => !isNoQuizUnit(u, { pack, qUnitMap })
  );
  const progByUnit = buildProgressMap(unitProgress, pack?.packId);

  let passedCount = 0;
  for (const u of orderedUnits) {
    if (isUnitPassed(progByUnit.get(u.id))) passedCount += 1;
  }
  const allUnitsPassed = orderedUnits.length > 0 && passedCount >= orderedUnits.length;

  let phase = 'initial';
  if (daysUntilExam <= EVE_PHASE_DAYS) {
    phase = 'eve';
  } else if (daysUntilExam <= FINAL_PHASE_DAYS) {
    phase = 'final';
  } else if (allUnitsPassed) {
    phase = 'consolidate';
  } else {
    phase = 'initial';
  }

  return {
    phase,
    label: PHASE_LABELS[phase],
    daysUntilExam,
    effectiveExamDate,
    isDefaultExamDate,
    noNewMockWindow: daysUntilExam <= NO_NEW_MOCK_DAYS,
    passedCount,
    totalUnits: orderedUnits.length,
    allUnitsPassed,
  };
}

/**
 * Compute absence gap and return-after-rest handling (claude-pass.out.md §2):
 * - 0..2 days: normal
 * - 3..13 days: welcome_back (1-line message, shift review due dates forward by gapDays, hide backlog count)
 * - >= 14 days: replan (above + 1-tap replan trigger proposing deferrable units)
 */
export function computeGapAdjustment({ sessions = [], dayLogs = [], todayKey } = {}) {
  const activeDays = collectActiveStudyDaySet({ sessions, dayLogs });
  const priorDays = Array.from(activeDays)
    .filter((dk) => dk < todayKey)
    .sort();

  if (priorDays.length === 0) {
    return {
      gapDays: 0,
      lastStudyDay: null,
      mode: 'normal',
      message: null,
      shiftReviewDays: 0,
      hideBacklogCount: false,
      offerReplan: false,
    };
  }

  const lastStudyDay = priorDays[priorDays.length - 1];
  const gapDays = Math.max(0, diffDays(lastStudyDay, todayKey));

  if (gapDays >= 14) {
    return {
      gapDays,
      lastStudyDay,
      mode: 'replan',
      message: 'おかえりなさい。思い出しから始めます',
      shiftReviewDays: gapDays,
      hideBacklogCount: true,
      offerReplan: true,
    };
  }
  if (gapDays >= 3) {
    return {
      gapDays,
      lastStudyDay,
      mode: 'welcome_back',
      message: 'おかえりなさい。思い出しから始めます',
      shiftReviewDays: gapDays,
      hideBacklogCount: true,
      offerReplan: false,
    };
  }
  return {
    gapDays,
    lastStudyDay,
    mode: 'normal',
    message: null,
    shiftReviewDays: 0,
    hideBacklogCount: false,
    offerReplan: false,
  };
}

/**
 * Compute anti-laziness continuity metrics (claude-pass.out.md §2):
 * - weekActiveDays: X / 7 days this Mon..Sun week (headline metric)
 * - totalStudyDays: cumulative distinct study days (never drops to 0)
 * - streakWithRestDays: consecutive streak allowing up to 2 automatic rest days per week
 * - showThirdDayPrompt: true on day 3 for one-time home-screen & habit-time prompts
 */
export function computeStreakWithRestAllowance({
  sessions = [],
  dayLogs = [],
  todayKey,
  weeklyRestQuota = WEEKLY_REST_ALLOWANCE,
} = {}) {
  if (!todayKey) {
    return {
      weekActiveDays: 0,
      weekLabel: '今週 0/7日',
      totalStudyDays: 0,
      totalLabel: 'これまで0日学習しました',
      streakWithRestDays: 0,
      restDaysUsedThisWeek: 0,
      activeToday: false,
      showThirdDayPrompt: false,
    };
  }

  const activeDays = collectActiveStudyDaySet({ sessions, dayLogs });
  const weekStart = getWeekStartDayKey(todayKey);
  const weekEnd = addDays(weekStart, 6);

  let weekActiveDays = 0;
  let restDaysUsedThisWeek = 0;
  for (let i = 0; i < 7; i += 1) {
    const dk = addDays(weekStart, i);
    if (activeDays.has(dk)) {
      weekActiveDays += 1;
    } else if (dk < todayKey) {
      restDaysUsedThisWeek += 1;
    }
  }
  restDaysUsedThisWeek = Math.min(weeklyRestQuota, restDaysUsedThisWeek);

  const totalStudyDays = Array.from(activeDays).filter((dk) => dk <= todayKey).length;
  const activeToday = activeDays.has(todayKey);

  // Walk backward counting active days, consuming up to `weeklyRestQuota` auto-rest days per week
  let cursor = activeToday ? todayKey : addDays(todayKey, -1);
  const restUsedByWeek = new Map();
  let streakWithRestDays = 0;
  let pendingRestDays = 0;

  if (totalStudyDays > 0) {
    for (let step = 0; step < 366; step += 1) {
      if (activeDays.has(cursor)) {
        streakWithRestDays += 1;
        pendingRestDays = 0;
      } else {
        const wk = getWeekStartDayKey(cursor);
        const used = restUsedByWeek.get(wk) || 0;
        if (used < weeklyRestQuota) {
          restUsedByWeek.set(wk, used + 1);
          pendingRestDays += 1;
        } else {
          break;
        }
      }
      cursor = addDays(cursor, -1);
    }
  }
  // If no active day existed before trailing rest days, streak is 0 (never negative)
  if (streakWithRestDays === 0) pendingRestDays = 0;

  return {
    weekStart,
    weekEnd,
    weekActiveDays,
    weekLabel: `今週 ${weekActiveDays}/7日`,
    totalStudyDays,
    totalLabel: `これまで${totalStudyDays}日学習しました`,
    streakWithRestDays,
    restDaysUsedThisWeek,
    activeToday,
    showThirdDayPrompt: totalStudyDays === 3 || streakWithRestDays === 3,
  };
}

function findNextUnrecordedMockPart(subject, mockResults = []) {
  const totalParts = subject === 'A' ? 3 : 4;
  const questions = subject === 'A' ? 20 : 5;
  const active = (mockResults || []).filter(
    (m) => m && !m.deletedAt && m.subject === subject && Number(m.total) > 0
  );

  // Track which rounds have a full 'all' recording, and which specific parts are recorded per round
  const fullRounds = new Set();
  let unroundedFullCount = 0;
  const partsByRound = { 1: new Set(), 2: new Set() };

  for (const m of active) {
    if (m.part === 'all') {
      if (m.round === 1 || m.round === 2) {
        fullRounds.add(m.round);
      } else {
        unroundedFullCount += 1;
      }
      continue;
    }
    const pNum = Number(m.part);
    if (Number.isInteger(pNum) && pNum >= 1 && pNum <= totalParts) {
      const r = m.round === 2 ? 2 : 1;
      partsByRound[r].add(pNum);
    }
  }

  for (const r of [1, 2]) {
    if (!fullRounds.has(r) && unroundedFullCount > 0) {
      fullRounds.add(r);
      unroundedFullCount -= 1;
    }
  }

  for (const round of [1, 2]) {
    if (fullRounds.has(round)) continue;
    for (let part = 1; part <= totalParts; part += 1) {
      if (!partsByRound[round].has(part)) {
        const title =
          round === 1
            ? `公開問題 科目${subject}（${part}/${totalParts}・${questions}問）`
            : `公開問題 科目${subject} 2回目（${part}/${totalParts}・${questions}問）`;
        return {
          mode: subject === 'A' ? 'mock_a' : 'mock_b',
          kind: 'mock',
          subject,
          round,
          part,
          totalParts,
          questions,
          title,
          minutes: 15,
        };
      }
    }
  }

  return null;
}

/**
 * Compute chunked official mock exam schedule for the final 21 days (P0-3):
 * - <= 1 day: keyPoint review only (no new questions)
 * - 2..5 days: review & weak-point cleanup only (no new mock exams)
 * - 6..21 days: Picks the first unrecorded part for that day's subject based on `mockResults`;
 *   when all parts of both rounds for that subject are recorded, switches to review day.
 */
export function computeFinalMockSchedule({ daysUntilExam, todayKey, mockResults = [] }) {
  if (daysUntilExam <= EVE_PHASE_DAYS) {
    return {
      mode: 'eve_keypoints',
      kind: 'keypoints',
      title: '要点（keyPoint）を見直す',
      minutes: 10,
      newMockAllowed: false,
      detail: '新しい問題は出さず、要点だけを確認します',
    };
  }
  if (daysUntilExam <= NO_NEW_MOCK_DAYS) {
    return {
      mode: 'final_review_only',
      kind: 'final_review_only',
      title: 'これまでの見直しと復習',
      minutes: 15,
      newMockAllowed: false,
      detail: '新しい模試は出さず、間違えた単元を見直します',
    };
  }
  // Days 21 down to 6 (16 days): schedule subject A / B mock days and review days
  const dayIndex = Math.max(0, FINAL_PHASE_DAYS - daysUntilExam); // 0 on day 21 .. 15 on day 6
  const daySlots = [
    { kind: 'mock', subject: 'A' },
    { kind: 'mock', subject: 'A' },
    { kind: 'mock', subject: 'A' },
    { kind: 'mock_review', subject: 'A', round: 1, title: '科目A 模試の見直し', minutes: 10 },
    { kind: 'mock', subject: 'B' },
    { kind: 'mock', subject: 'B' },
    { kind: 'mock', subject: 'B' },
    { kind: 'mock', subject: 'B' },
    { kind: 'mock_review', subject: 'B', round: 1, title: '科目B 模試の見直し', minutes: 10 },
    { kind: 'mock', subject: 'A' },
    { kind: 'mock', subject: 'A' },
    { kind: 'mock', subject: 'A' },
    { kind: 'mock', subject: 'B' },
    { kind: 'mock', subject: 'B' },
    { kind: 'mock', subject: 'B' },
    { kind: 'mock', subject: 'B' },
  ];
  const slot = daySlots[dayIndex % daySlots.length];

  if (slot.kind === 'mock') {
    const nextPart = findNextUnrecordedMockPart(slot.subject, mockResults);
    if (nextPart) {
      return {
        ...nextPart,
        newMockAllowed: true,
        todayKey,
      };
    }
    return {
      mode: 'mock_review',
      kind: 'mock_review',
      subject: slot.subject,
      round: 2,
      title: `科目${slot.subject} 模試の見直し`,
      minutes: 10,
      newMockAllowed: true,
      allPartsRecorded: true,
      todayKey,
    };
  }

  return {
    mode: 'mock_review',
    kind: 'mock_review',
    subject: slot.subject,
    round: slot.round,
    title: slot.title,
    minutes: slot.minutes,
    newMockAllowed: true,
    todayKey,
  };
}

/**
 * Propose lowest-weight unpassed units to defer (keeping deferred weight <= 10% where possible).
 */
export function suggestDeferUnits({ pack, unitProgress = [], deferredUnitIds = [], maxWeightShare = 0.10 } = {}) {
  if (!pack || !Array.isArray(pack.units)) return [];
  const progByUnit = buildProgressMap(unitProgress, pack.packId);
  const deferredSet = new Set(deferredUnitIds || []);

  const candidates = pack.units
    .filter((u) => u && u.subject === 'A' && !deferredSet.has(u.id) && !isUnitPassed(progByUnit.get(u.id)))
    .slice()
    .sort((a, b) => (Number(a.examWeight) || 0.02) - (Number(b.examWeight) || 0.02));

  const picked = [];
  let accWeight = 0;
  for (const u of candidates) {
    const w = Number(u.examWeight) || 0.02;
    if (accWeight + w > maxWeightShare && picked.length > 0) break;
    picked.push({ id: u.id, title: u.title, examWeight: w });
    accWeight += w;
  }
  return picked;
}

function selectFinalReviewUnitId({
  pack,
  orderedUnits,
  progByUnit,
  quizAttempts,
  revisitUnit,
  dayStartHour,
  qUnitMap,
}) {
  const weakUnits = detectWeakUnits({
    pack,
    unitProgress: Array.from(progByUnit.values()),
    quizAttempts,
    dayStartHour,
    qUnitMap,
  });
  if (weakUnits.length > 0) return weakUnits[0].unitId;
  if (revisitUnit) return revisitUnit.id;

  const eligible = orderedUnits.filter((u) => !isNoQuizUnit(u, { pack, qUnitMap }));
  if (eligible.length === 0) return orderedUnits[0]?.id || null;

  // Fallback: lowest accuracy studied unit, else highest examWeight + oldest lastStudiedAt (avoids hardcoded unit 1)
  const statsMap = computeQuizStatsByUnit(quizAttempts, { dayStartHour, pack, qUnitMap });
  const studiedWithStats = eligible
    .filter((u) => (statsMap.get(u.id)?.total || 0) > 0)
    .slice()
    .sort((a, b) => {
      const accA = statsMap.get(a.id)?.accuracy ?? 100;
      const accB = statsMap.get(b.id)?.accuracy ?? 100;
      if (accA !== accB) return accA - accB;
      return (Number(b.examWeight) || 0) - (Number(a.examWeight) || 0);
    });
  if (studiedWithStats.length > 0) return studiedWithStats[0].id;

  const byWeightAndAge = eligible.slice().sort((a, b) => {
    const wDiff = (Number(b.examWeight) || 0.02) - (Number(a.examWeight) || 0.02);
    if (Math.abs(wDiff) > 1e-6) return wDiff;
    const tA = progByUnit.get(a.id)?.lastStudiedAt || '';
    const tB = progByUnit.get(b.id)?.lastStudiedAt || '';
    if (tA !== tB) return tA < tB ? -1 : 1;
    return (a.order ?? 0) - (b.order ?? 0);
  });
  return byWeightAndAge[0]?.id || null;
}

/**
 * Select the target unit for consolidate-phase weak-unit retry (P1-2).
 * Strict priority order (never hardcoded to unit 1):
 * 1. detectWeakUnits()[0]
 * 2. revisit unit ("要再訪")
 * 3. lowest-accuracy passed unit
 * 4. highest examWeight + oldest lastStudiedAt unit
 */
export function selectConsolidateWeakUnit({
  pack,
  orderedUnits = [],
  progByUnit = new Map(),
  quizAttempts = [],
  revisitUnit = null,
  dayStartHour = 4,
  qUnitMap = FE_SITE_Q_UNIT_MAP,
} = {}) {
  const eligible = orderedUnits.filter((u) => u && !isNoQuizUnit(u, { pack, qUnitMap }));
  if (eligible.length === 0) return null;
  const eligibleById = new Map(eligible.map((u) => [u.id, u]));

  // 1. detectWeakUnits()[0]
  const weakUnits = detectWeakUnits({
    pack,
    unitProgress: Array.from(progByUnit.values()),
    quizAttempts,
    dayStartHour,
    qUnitMap,
  });
  for (const w of weakUnits) {
    if (eligibleById.has(w.unitId)) return eligibleById.get(w.unitId);
  }

  // 2. revisit unit
  if (revisitUnit && eligibleById.has(revisitUnit.id)) {
    return eligibleById.get(revisitUnit.id);
  }

  // 3. Lowest accuracy among passed units with quiz stats
  const statsMap = computeQuizStatsByUnit(quizAttempts, { dayStartHour, pack, qUnitMap });
  const passedWithStats = eligible
    .filter((u) => isUnitPassed(progByUnit.get(u.id)) && (statsMap.get(u.id)?.total || 0) > 0)
    .slice()
    .sort((a, b) => {
      const accA = statsMap.get(a.id)?.accuracy ?? 100;
      const accB = statsMap.get(b.id)?.accuracy ?? 100;
      if (accA !== accB) return accA - accB;
      const wDiff = (Number(b.examWeight) || 0.02) - (Number(a.examWeight) || 0.02);
      if (Math.abs(wDiff) > 1e-6) return wDiff;
      const tA = progByUnit.get(a.id)?.lastStudiedAt || '';
      const tB = progByUnit.get(b.id)?.lastStudiedAt || '';
      if (tA !== tB) return tA < tB ? -1 : 1;
      return (a.order ?? 0) - (b.order ?? 0);
    });
  if (passedWithStats.length > 0) return passedWithStats[0];

  // 4. Highest examWeight & oldest lastStudiedAt (never hardcoded orderedUnits[0])
  const byWeightAndAge = eligible.slice().sort((a, b) => {
    const wDiff = (Number(b.examWeight) || 0.02) - (Number(a.examWeight) || 0.02);
    if (Math.abs(wDiff) > 1e-6) return wDiff;
    const tA = progByUnit.get(a.id)?.lastStudiedAt || '';
    const tB = progByUnit.get(b.id)?.lastStudiedAt || '';
    if (tA !== tB) return tA < tB ? -1 : 1;
    return (a.order ?? 0) - (b.order ?? 0);
  });
  return byWeightAndAge[0] || null;
}

/**
 * Pick concrete question IDs for a daily review step (P1-1 + Swarm #1):
 * - Up to 1 question per due unit, max `limit` (3) total questions.
 * - Prefers unresolved wrong answers in each unit; falls back to the question attempted longest ago (or never attempted).
 * - Guarantees label count === questionIds.length and never exposes overwhelming backlog totals.
 */
export function buildReviewStep(
  reviewItems = [],
  quizAttempts = [],
  { pack = null, qUnitMap = FE_SITE_Q_UNIT_MAP, dayStartHour = 4, limit = DAILY_REVIEW_LIMIT } = {}
) {
  const safeLimit = Math.max(0, Math.min(DAILY_REVIEW_LIMIT, Math.floor(Number(limit) || DAILY_REVIEW_LIMIT)));
  if (!Array.isArray(reviewItems) || reviewItems.length === 0 || safeLimit === 0) return null;

  const statsMap = computeQuizStatsByUnit(quizAttempts, { dayStartHour, pack, qUnitMap });

  // Build latest attempt timestamp per question ID for oldest-attempted fallback
  const latestAtMsByQ = new Map();
  for (const att of quizAttempts || []) {
    if (!att || att.deletedAt || !att.q || att.syllabus === 'old-only') continue;
    const ms = att.at && Number.isFinite(Date.parse(att.at)) ? Date.parse(att.at) : 0;
    const prev = latestAtMsByQ.get(att.q);
    if (prev == null || ms > prev) {
      latestAtMsByQ.set(att.q, ms);
    }
  }

  const pickedUnits = [];
  const pickedQuestions = [];
  const usedQuestions = new Set();

  for (const item of reviewItems) {
    if (pickedQuestions.length >= safeLimit) break;
    if (!item?.unitId) continue;

    const unitQuestions = getUnitQuestionIds(item.unitId, { pack, qUnitMap });
    if (unitQuestions.length === 0) continue;
    const unitQSet = new Set(unitQuestions);

    const unitStats = statsMap.get(item.unitId);
    const unresolvedWrong = (unitStats?.unresolvedWrongIds || []).filter(
      (qId) => unitQSet.has(qId) && !usedQuestions.has(qId)
    );

    let chosenQId = null;
    if (unresolvedWrong.length > 0) {
      // Pick oldest-attempted unresolved wrong question deterministically
      chosenQId = unresolvedWrong
        .slice()
        .sort((a, b) => {
          const ma = latestAtMsByQ.has(a) ? latestAtMsByQ.get(a) : -Infinity;
          const mb = latestAtMsByQ.has(b) ? latestAtMsByQ.get(b) : -Infinity;
          if (ma !== mb) return ma - mb;
          return unitQuestions.indexOf(a) - unitQuestions.indexOf(b);
        })[0];
    } else {
      const candidates = unitQuestions.filter((qId) => !usedQuestions.has(qId));
      if (candidates.length > 0) {
        chosenQId = candidates
          .slice()
          .sort((a, b) => {
            const ma = latestAtMsByQ.has(a) ? latestAtMsByQ.get(a) : -Infinity;
            const mb = latestAtMsByQ.has(b) ? latestAtMsByQ.get(b) : -Infinity;
            if (ma !== mb) return ma - mb;
            return unitQuestions.indexOf(a) - unitQuestions.indexOf(b);
          })[0];
      }
    }

    if (chosenQId) {
      usedQuestions.add(chosenQId);
      pickedUnits.push(item.unitId);
      pickedQuestions.push(chosenQId);
    }
  }

  if (pickedQuestions.length === 0) return null;

  return {
    id: 'review',
    kind: 'review',
    label: `復習 ${pickedQuestions.length}問（${pickedUnits.length}単元）`,
    minutes: 5,
    isMinLine: true,
    unitIds: pickedUnits,
    reviewUnitIds: pickedUnits,
    questionIds: pickedQuestions,
    unitId: pickedUnits[0],
  };
}

function pickWeakRetryQuestionIds(
  unitId,
  quizAttempts = [],
  { pack = null, qUnitMap = FE_SITE_Q_UNIT_MAP, dayStartHour = 4, limit = 5 } = {}
) {
  const unitQuestions = getUnitQuestionIds(unitId, { pack, qUnitMap });
  if (unitQuestions.length === 0) return [];
  const statsMap = computeQuizStatsByUnit(quizAttempts, { dayStartHour, pack, qUnitMap });
  const wrongSet = new Set(statsMap.get(unitId)?.unresolvedWrongIds || []);
  const wrongFirst = unitQuestions.filter((q) => wrongSet.has(q));
  const rest = unitQuestions.filter((q) => !wrongSet.has(q));
  return [...wrongFirst, ...rest].slice(0, limit);
}

function pickSubjectBQuestionIds(
  unitId,
  up,
  quizAttempts = [],
  { pack = null, qUnitMap = FE_SITE_Q_UNIT_MAP, dayStartHour = 4, limit = 1 } = {}
) {
  if (!unitId) return [];
  if (!isUnitPassed(up)) {
    const cov = computeUnitCoverage(unitId, quizAttempts, {
      pack,
      qUnitMap,
      cycleStartedAt: up?.passCycle?.startedAt || null,
    });
    if (cov.remainingIds.length > 0) {
      return cov.remainingIds.slice(0, limit);
    }
  }
  return pickWeakRetryQuestionIds(unitId, quizAttempts, {
    pack,
    qUnitMap,
    dayStartHour,
    limit,
  });
}

/**
 * Determine whether a locked dayLog.oneMovePlan should be reused for today (P1-3).
 * Regenerates only when study phase, examDate, or packId changed.
 */
export function shouldReuseOneMovePlan(savedPlan, { phase, examDate = null, packId = null } = {}) {
  if (!savedPlan || !Array.isArray(savedPlan.steps) || savedPlan.steps.length === 0) return false;
  if (savedPlan.phase !== phase) return false;
  if ((savedPlan.examDate || null) !== (examDate || null)) return false;
  if (savedPlan.packId && packId && savedPlan.packId !== packId) return false;
  return true;
}

/**
 * Evaluate per-step completion status against today's records (P1-3 + Swarm #2).
 * Note: Quiz/review steps complete as soon as the assigned questions are answered today,
 * regardless of pass/fail (`dailyDone` is decoupled from `unitPassed`).
 */
export function evaluateOneMovePlanCompletion(
  steps = [],
  {
    todayKey,
    dayStartHour = 4,
    sessions = [],
    quizAttempts = [],
    mockResults = [],
    unitProgress = [],
    dayLog = null,
    pack = null,
    qUnitMap = FE_SITE_Q_UNIT_MAP,
  } = {}
) {
  const progByUnit = buildProgressMap(unitProgress, pack?.packId);

  const todayUnitSessionIds = new Set();
  let hasReviewSessionToday = false;
  for (const s of sessions || []) {
    if (!s || s.deletedAt || s.dayKey !== todayKey) continue;
    if (s.ref?.type === 'unit' && s.ref?.id) {
      todayUnitSessionIds.add(s.ref.id);
    } else if (s.ref?.type === 'review') {
      hasReviewSessionToday = true;
    }
  }

  const todayAnsweredQIds = new Set();
  const todayAnsweredUnitIds = new Set();
  for (const att of quizAttempts || []) {
    if (!att || att.deletedAt || !att.at) continue;
    const d = new Date(att.at);
    if (Number.isNaN(d.getTime())) continue;
    if (getDayKey(d, dayStartHour) !== todayKey) continue;
    if (att.q) todayAnsweredQIds.add(att.q);
    const uid = resolveAttemptUnitId(att, { pack, qUnitMap }) || att.u;
    if (uid) todayAnsweredUnitIds.add(uid);
  }

  let keypointsDoneToday = false;
  if (dayLog?.keypointsDoneAt) {
    if (dayLog.keypointsDoneAt === todayKey) {
      keypointsDoneToday = true;
    } else {
      const kd = new Date(dayLog.keypointsDoneAt);
      if (!Number.isNaN(kd.getTime()) && getDayKey(kd, dayStartHour) === todayKey) {
        keypointsDoneToday = true;
      }
    }
  }

  const isMockStepDone = (step) =>
    (mockResults || []).some((m) => {
      if (!m || m.deletedAt || m.subject !== step.subject) return false;
      if (Number(m.total) <= 0) return false;
      if (m.part === 'all') {
        const stepRound = step.round === 2 ? 2 : 1;
        return m.round === stepRound || m.takenOn === todayKey;
      }
      const mRound = m.round === 2 ? 2 : 1;
      const stepRound = step.round === 2 ? 2 : 1;
      return mRound === stepRound && Number(m.part) === Number(step.part);
    });

  const evaluated = (steps || []).map((step) => {
    let done = false;
    const kind = step?.kind;
    if (kind === 'visual' || kind === 'guide') {
      done = Boolean(step.unitId && todayUnitSessionIds.has(step.unitId));
    } else if (kind === 'quiz') {
      const up = step.unitId ? progByUnit.get(step.unitId) : null;
      const passedToday = Boolean(isUnitPassed(up) && up?.passedAt === todayKey);
      if (Array.isArray(step.questionIds) && step.questionIds.length > 0) {
        done = step.questionIds.every((qId) => todayAnsweredQIds.has(qId)) || passedToday;
      } else {
        done = Boolean((step.unitId && todayAnsweredUnitIds.has(step.unitId)) || passedToday);
      }
    } else if (kind === 'review') {
      if (Array.isArray(step.questionIds) && step.questionIds.length > 0) {
        done = step.questionIds.every((qId) => todayAnsweredQIds.has(qId));
      } else {
        done = hasReviewSessionToday;
      }
    } else if (kind === 'mock') {
      done = isMockStepDone(step);
    } else if (kind === 'keypoints') {
      done = keypointsDoneToday;
    } else if (kind === 'subject_b') {
      const up = step.unitId ? progByUnit.get(step.unitId) : null;
      const passedToday = Boolean(isUnitPassed(up) && up?.passedAt === todayKey);
      if (Array.isArray(step.questionIds) && step.questionIds.length > 0) {
        done = Boolean(
          step.questionIds.every((qId) => todayAnsweredQIds.has(qId)) ||
            (step.unitId && todayUnitSessionIds.has(step.unitId)) ||
            passedToday
        );
      } else {
        done = Boolean(
          step.unitId &&
            (todayUnitSessionIds.has(step.unitId) ||
              todayAnsweredUnitIds.has(step.unitId) ||
              passedToday)
        );
      }
    } else if (
      kind === 'mock_review' ||
      kind === 'review_wrong' ||
      kind === 'final_review_only'
    ) {
      const up = step.unitId ? progByUnit.get(step.unitId) : null;
      const passedToday = Boolean(isUnitPassed(up) && up?.passedAt === todayKey);
      done = Boolean(
        step.unitId &&
          (todayUnitSessionIds.has(step.unitId) ||
            todayAnsweredUnitIds.has(step.unitId) ||
            passedToday)
      );
    }
    return { ...step, done };
  });

  const completedCount = evaluated.filter((s) => s.done).length;
  const dailyDone = evaluated.length > 0 && completedCount === evaluated.length;
  const firstStepDone = Boolean(evaluated[0]?.done);
  const nextIncompleteStep = evaluated.find((s) => !s.done) || null;

  return {
    steps: evaluated,
    completedCount,
    dailyDone,
    firstStepDone,
    nextIncompleteStep,
  };
}

/**
 * Persist today's locked oneMovePlan into dayLogs[todayKey].oneMovePlan (P1-3).
 */
export async function persistTodayOneMovePlan(store, todayKey, oneMovePlan) {
  if (!store || !todayKey || !oneMovePlan || !Array.isArray(oneMovePlan.steps) || oneMovePlan.steps.length === 0) {
    return null;
  }
  return mutateDayLog(store, todayKey, (log) => ({
    ...log,
    oneMovePlan,
  }));
}

/**
 * Idempotently sync dayLog.minLineDone = true when step 1 of today's plan is done (P1-4).
 */
export async function syncMinLineFromPlan(store, { todayKey, oneMove } = {}) {
  if (!store || !todayKey || !oneMove || !Array.isArray(oneMove.steps) || oneMove.steps.length === 0) {
    return { updated: false, minLineDone: false };
  }
  if (!oneMove.steps[0]?.done) {
    return { updated: false, minLineDone: false };
  }
  const existing = await store.get('dayLogs', todayKey);
  if (existing?.minLineDone === true) {
    return { updated: false, minLineDone: true };
  }
  await setDayLogMinLineDone(store, todayKey, true);
  return { updated: true, minLineDone: true };
}

/**
 * Decide whether the standalone "最小ライン：…" row at the bottom of Today should be rendered (P1-4).
 * Hidden whenever the "今日の1手" card is active; shown only when no exam pack or lightMode is ON.
 */
export function shouldShowStandaloneMinLineRow({ lightMode = false, oneMove = null } = {}) {
  if (lightMode) return true;
  if (!oneMove || !Array.isArray(oneMove.steps) || oneMove.steps.length === 0) return true;
  return false;
}

function buildQuizCoverageStep(unit, up, quizAttempts, { pack, qUnitMap, isMinLine }) {
  const cov = computeUnitCoverage(unit.id, quizAttempts, {
    pack,
    qUnitMap,
    cycleStartedAt: up?.passCycle?.startedAt || null,
  });
  const remainingAll = cov.remainingIds.length > 0 ? cov.remainingIds : cov.questionIds;
  const questionIds = remainingAll.slice(0, 5);
  const remaining = remainingAll.length;
  return {
    id: `quiz-${unit.id}`,
    kind: 'quiz',
    label: `『${unit.title}』の問題を解く（残り${remaining}問）`,
    minutes: 5,
    unitId: unit.id,
    questionIds,
    remaining,
    isMinLine,
  };
}

/**
 * Compute "今日の1手" single card (max 3 ~5-minute chunks, 1 primary CTA) (claude-pass.out.md §1 & §2).
 */
export function computeTodayOneMove({
  pack,
  unitProgress = [],
  quizAttempts = [],
  mockResults = [],
  sessions = [],
  dayLogs = [],
  dayLog = null,
  settings = {},
  todayKey,
  dayStartHour = 4,
  deferredUnitIds = [],
  qUnitMap = FE_SITE_Q_UNIT_MAP,
  nowIso = null,
} = {}) {
  const phaseInfo = computeStudyPhase({
    examDate: settings?.examDate || null,
    todayKey,
    unitProgress,
    pack,
    deferredUnitIds,
    qUnitMap,
  });
  const gap = computeGapAdjustment({ sessions, dayLogs, todayKey });
  const continuity = computeStreakWithRestAllowance({ sessions, dayLogs, todayKey });

  // Shift review due dates forward on return after 3+ days gap so backlog is never dumped
  const adjustedProgress =
    gap.shiftReviewDays > 0
      ? (unitProgress || []).map((up) => {
          if (!up || up.deletedAt || !up.review?.dueOn) return up;
          return {
            ...up,
            review: {
              ...up.review,
              dueOn: addDays(up.review.dueOn, gap.shiftReviewDays),
            },
          };
        })
      : unitProgress || [];

  const validUnitIds = new Set((pack?.units || []).map((u) => u.id));
  const rawReviewQueue = computeReviewQueue(adjustedProgress, todayKey, pack?.packId, {
    quizAttempts: gap.shiftReviewDays > 0 ? [] : quizAttempts,
    dayStartHour,
    validUnitIds,
  });
  const dailyReview = selectDailyReviewBatch(rawReviewQueue, {
    pack,
    limit: DAILY_REVIEW_LIMIT,
    unitProgress: adjustedProgress,
  });

  const deferredSet = new Set(deferredUnitIds || []);
  const orderedUnits = getOrderedPackUnits(pack, deferredSet);
  const progByUnit = buildProgressMap(unitProgress, pack?.packId);

  // Count passed Subject B units & study days for 1-in-3 Subject B cadence
  const passedSubjectBCount = orderedUnits.filter(
    (u) => u.subject === 'B' && isUnitPassed(progByUnit.get(u.id))
  ).length;
  const isSubjectBDay =
    phaseInfo.phase === 'initial' &&
    passedSubjectBCount >= SUBJECT_B_CADENCE_THRESHOLD &&
    continuity.totalStudyDays > 0 &&
    continuity.totalStudyDays % SUBJECT_B_CADENCE_INTERVAL === 0;

  // Unpassed started units (P0-2: status !== 'untouched' && !isUnitPassed, excluding no_quiz & revisit).
  // Revisit units (2x consecutive failures) advance out of today's primary unit slot and are picked up
  // by the review queue and consolidate-phase weak-unit retry, falling back only if no other unpassed units remain.
  const startedUnpassed = orderedUnits.filter((u) => {
    if (isNoQuizUnit(u, { pack, qUnitMap })) return false;
    const up = progByUnit.get(u.id);
    return up && !up.deletedAt && up.status !== 'untouched' && !isUnitPassed(up) && !up.revisit;
  });
  const revisitUnit =
    orderedUnits.find((u) => {
      if (isNoQuizUnit(u, { pack, qUnitMap })) return false;
      const up = progByUnit.get(u.id);
      return Boolean(up && !up.deletedAt && up.revisit === true && !isUnitPassed(up));
    }) || null;
  const nextUntouchedUnit =
    orderedUnits.find((u) => {
      const up = progByUnit.get(u.id);
      return !up || up.status === 'untouched';
    }) || null;
  const nextUnpassedUnit =
    startedUnpassed[0] ||
    orderedUnits.find(
      (u) =>
        !isNoQuizUnit(u, { pack, qUnitMap }) &&
        !isUnitPassed(progByUnit.get(u.id)) &&
        !progByUnit.get(u.id)?.revisit
    ) ||
    revisitUnit ||
    null;
  const nextSubjectBUnit =
    orderedUnits.find(
      (u) =>
        u.subject === 'B' &&
        !isNoQuizUnit(u, { pack, qUnitMap }) &&
        !isUnitPassed(progByUnit.get(u.id)) &&
        !progByUnit.get(u.id)?.revisit
    ) ||
    orderedUnits.find(
      (u) =>
        u.subject === 'B' &&
        !isNoQuizUnit(u, { pack, qUnitMap }) &&
        !isUnitPassed(progByUnit.get(u.id))
    ) ||
    orderedUnits.find((u) => u.subject === 'B' && !isNoQuizUnit(u, { pack, qUnitMap })) ||
    null;

  const reviewStep = buildReviewStep(dailyReview.items, quizAttempts, {
    pack,
    qUnitMap,
    dayStartHour,
    limit: DAILY_REVIEW_LIMIT,
  });

  const steps = [];
  let activeUnit = null;
  let mockSchedule = null;

  if (phaseInfo.phase === 'eve') {
    mockSchedule = computeFinalMockSchedule({
      daysUntilExam: phaseInfo.daysUntilExam,
      todayKey,
      mockResults,
    });
    steps.push({
      id: 'eve-keypoints',
      kind: 'keypoints',
      label: '要点（keyPoint）を見直す',
      minutes: 10,
      isMinLine: true,
      note: '新しい問題は出さず、要点だけを確認',
    });
  } else if (phaseInfo.phase === 'final') {
    mockSchedule = computeFinalMockSchedule({
      daysUntilExam: phaseInfo.daysUntilExam,
      todayKey,
      mockResults,
    });
    const reviewTargetUnitId = selectFinalReviewUnitId({
      pack,
      orderedUnits,
      progByUnit,
      quizAttempts,
      revisitUnit,
      dayStartHour,
      qUnitMap,
    });

    if (reviewStep) {
      steps.push(reviewStep);
    }
    if (mockSchedule.kind === 'mock') {
      steps.push({
        id: `final-mock-${mockSchedule.subject.toLowerCase()}-r${mockSchedule.round}-p${mockSchedule.part}`,
        kind: 'mock',
        subject: mockSchedule.subject,
        round: mockSchedule.round,
        part: mockSchedule.part,
        totalParts: mockSchedule.totalParts,
        questions: mockSchedule.questions,
        label: mockSchedule.title,
        minutes: mockSchedule.minutes,
        isMinLine: steps.length === 0,
      });
    } else {
      steps.push({
        id: `final-${mockSchedule.mode}`,
        kind: mockSchedule.mode,
        label: mockSchedule.title,
        minutes: mockSchedule.minutes,
        unitId: reviewTargetUnitId,
        isMinLine: steps.length === 0,
      });
    }
    if (steps.length < 3) {
      steps.push({
        id: 'final-check',
        kind: 'review_wrong',
        label: '間違えた単元を見直す',
        minutes: 5,
        unitId: reviewTargetUnitId,
        isMinLine: false,
      });
    }
  } else if (isSubjectBDay && nextSubjectBUnit) {
    activeUnit = nextSubjectBUnit;
    const subjectBQuestionIds = pickSubjectBQuestionIds(
      nextSubjectBUnit.id,
      progByUnit.get(nextSubjectBUnit.id),
      quizAttempts,
      { pack, qUnitMap, dayStartHour, limit: 1 }
    );
    const qCount = subjectBQuestionIds.length || 1;
    steps.push({
      id: 'subject-b-1q',
      kind: 'subject_b',
      label: `科目B『${nextSubjectBUnit.title}』を${qCount}問解く`,
      minutes: 12,
      unitId: nextSubjectBUnit.id,
      questionIds: subjectBQuestionIds,
      isMinLine: true,
      note: '3日に1回の科目B演習',
    });
  } else if (phaseInfo.phase === 'consolidate') {
    if (reviewStep) {
      steps.push(reviewStep);
    }
    const targetWeak = selectConsolidateWeakUnit({
      pack,
      orderedUnits,
      progByUnit,
      quizAttempts,
      revisitUnit,
      dayStartHour,
      qUnitMap,
    });
    if (targetWeak) {
      activeUnit = targetWeak;
      const weakQuestionIds = pickWeakRetryQuestionIds(targetWeak.id, quizAttempts, {
        pack,
        qUnitMap,
        dayStartHour,
        limit: 5,
      });
      steps.push({
        id: `weak-${targetWeak.id}`,
        kind: 'quiz',
        label: `『${targetWeak.title}』をやり直す`,
        minutes: 5,
        unitId: targetWeak.id,
        questionIds: weakQuestionIds,
        isMinLine: steps.length === 0,
      });
    }
    if (nextSubjectBUnit) {
      const subjectBQuestionIds = pickSubjectBQuestionIds(
        nextSubjectBUnit.id,
        progByUnit.get(nextSubjectBUnit.id),
        quizAttempts,
        { pack, qUnitMap, dayStartHour, limit: 1 }
      );
      const qCount = subjectBQuestionIds.length || 1;
      steps.push({
        id: `consolidate-b-${nextSubjectBUnit.id}`,
        kind: 'subject_b',
        label: `科目B『${nextSubjectBUnit.title}』を${qCount}問`,
        minutes: 10,
        unitId: nextSubjectBUnit.id,
        questionIds: subjectBQuestionIds,
        isMinLine: false,
      });
    }
  } else {
    // Initial learning phase
    if (reviewStep) {
      steps.push(reviewStep);
    }

    if (startedUnpassed.length >= UNPASSED_BACKLOG_LIMIT) {
      // Backlog rule: >= 2 unpassed started units -> finish remaining quiz questions first
      activeUnit = startedUnpassed[0];
      steps.push(
        buildQuizCoverageStep(activeUnit, progByUnit.get(activeUnit.id), quizAttempts, {
          pack,
          qUnitMap,
          isMinLine: steps.length === 0,
        })
      );
    } else {
      // Advance past revisit units to next untouched unit; fall back to revisitUnit only when no other unpassed unit remains (no dead-end)
      activeUnit = startedUnpassed[0] || nextUntouchedUnit || revisitUnit;
      if (activeUnit) {
        if (isNoQuizUnit(activeUnit, { pack, qUnitMap })) {
          // Generic no_quiz exception: read-only step, never auto-passed
          steps.push({
            id: `guide-${activeUnit.id}`,
            kind: 'guide',
            label: `『${activeUnit.title}』を読む`,
            minutes: 5,
            unitId: activeUnit.id,
            isMinLine: steps.length === 0,
            noQuiz: true,
            note: '問題がないため、通過の判定には数えません',
          });
        } else {
          steps.push({
            id: `visual-${activeUnit.id}`,
            kind: activeUnit.visualSlug ? 'visual' : 'guide',
            label: activeUnit.visualSlug
              ? `『${activeUnit.title}』を動きで見る`
              : `『${activeUnit.title}』を読む`,
            minutes: activeUnit.visualSlug ? 3 : 5,
            unitId: activeUnit.id,
            isMinLine: steps.length === 0,
          });
          steps.push(
            buildQuizCoverageStep(activeUnit, progByUnit.get(activeUnit.id), quizAttempts, {
              pack,
              qUnitMap,
              isMinLine: false,
            })
          );
        }
      }
    }
  }

  const freshSteps = steps.slice(0, 3);

  // P1-3: Lock plan per day in dayLog.oneMovePlan; regenerate only when phase / examDate / packId changes
  const todayDayLog =
    dayLog || (dayLogs || []).find((d) => d && !d.deletedAt && d.id === todayKey) || null;
  const savedPlan = todayDayLog?.oneMovePlan || null;
  const reusePlan = shouldReuseOneMovePlan(savedPlan, {
    phase: phaseInfo.phase,
    examDate: settings?.examDate || null,
    packId: pack?.packId || null,
  });

  const baseSteps = reusePlan ? savedPlan.steps.slice(0, 3) : freshSteps;
  const planToPersist =
    !reusePlan && freshSteps.length > 0
      ? {
          phase: phaseInfo.phase,
          examDate: settings?.examDate || null,
          packId: pack?.packId || null,
          steps: freshSteps,
          createdAt: nowIso || formatLocalISO(new Date()),
        }
      : null;

  const completion = evaluateOneMovePlanCompletion(baseSteps, {
    todayKey,
    dayStartHour,
    sessions,
    quizAttempts,
    mockResults,
    unitProgress,
    dayLog: todayDayLog,
    pack,
    qUnitMap,
  });

  const evaluatedSteps = completion.steps;
  const totalMinutes = evaluatedSteps.reduce((sum, s) => sum + (s.minutes || 5), 0);

  // Swarm #3: In final phase, keep normal unit learning accessible when unpassed units remain
  const unpassedCount = Math.max(0, phaseInfo.totalUnits - phaseInfo.passedCount);
  const finalUnpassedNotice =
    phaseInfo.phase === 'final' && unpassedCount > 0
      ? {
          unpassedCount,
          nextUnitId: nextUnpassedUnit?.id || null,
          nextUnitTitle: nextUnpassedUnit?.title || null,
          message:
            unpassedCount >= 5
              ? `未通過の単元が${unpassedCount}単元あります。模試と並行して通常の単元学習も進められます`
              : `未通過の単元があと${unpassedCount}単元あります`,
        }
      : null;

  // Build concrete preview for tomorrow
  const nextAfterActive = activeUnit
    ? orderedUnits.find(
        (u) =>
          (u.order ?? 0) > (activeUnit.order ?? 0) &&
          !isUnitPassed(progByUnit.get(u.id)) &&
          !progByUnit.get(u.id)?.revisit
      ) ||
      orderedUnits.find(
        (u) => (u.order ?? 0) > (activeUnit.order ?? 0) && !isUnitPassed(progByUnit.get(u.id))
      )
    : nextUntouchedUnit || revisitUnit;
  let tomorrowPreview = '明日：復習 → 次の単元を5分進める';
  if (phaseInfo.daysUntilExam <= 2) {
    tomorrowPreview = '明日：要点（keyPoint）を見直す（約10分）';
  } else if (nextAfterActive) {
    const revCount = Math.min(DAILY_REVIEW_LIMIT, Math.max(1, dailyReview.items.length));
    const act = nextAfterActive.visualSlug ? '動きで見る' : '読む';
    const estMin = 5 + (nextAfterActive.visualSlug ? 3 : 5);
    tomorrowPreview = `明日：復習${revCount}問 →『${nextAfterActive.title}』を${act}（約${estMin}分）`;
  }

  const replanSuggestion = gap.offerReplan
    ? suggestDeferUnits({ pack, unitProgress, deferredUnitIds })
    : [];

  return {
    phase: phaseInfo,
    gap,
    continuity,
    dailyReview,
    isSubjectBDay,
    backlogBlocked: startedUnpassed.length >= UNPASSED_BACKLOG_LIMIT,
    activeUnit,
    mockSchedule,
    steps: evaluatedSteps,
    primaryStep: completion.nextIncompleteStep,
    completedStepCount: completion.completedCount,
    dailyDone: completion.dailyDone,
    firstStepDone: completion.firstStepDone,
    planLocked: reusePlan,
    planToPersist,
    finalUnpassedNotice,
    totalMinutes,
    minLineHint: 'ここまでやれば今日はつづいた',
    tomorrowPreview,
    replanSuggestion,
  };
}

/**
 * Compute pace forecast for the Plan tab (claude-pass.out.md §2):
 * "今のペースだと、全単元の通過は◯月◯日ごろです。間に合わないときは、1日あと◯分増やすか、◯単元を後回しにすると間に合います。"
 */
export function computePaceForecast({
  pack,
  unitProgress = [],
  sessions = [],
  examDate = null,
  todayKey,
  deferredUnitIds = [],
  qUnitMap = FE_SITE_Q_UNIT_MAP,
} = {}) {
  const deferredSet = new Set(deferredUnitIds || []);
  const orderedUnits = getOrderedPackUnits(pack, deferredSet).filter(
    (u) => !isNoQuizUnit(u, { pack, qUnitMap })
  );
  const progByUnit = buildProgressMap(unitProgress, pack?.packId);
  const remainingUnits = orderedUnits.filter((u) => !isUnitPassed(progByUnit.get(u.id)));

  const effectiveExamDate =
    examDate && /^\d{4}-\d{2}-\d{2}$/.test(examDate)
      ? examDate
      : addDays(todayKey, DEFAULT_EXAM_DAYS_AHEAD);
  const daysUntilExam = Math.max(1, diffDays(todayKey, effectiveExamDate));

  // Estimate average daily minutes over last 14 days (minimum baseline 10 min/day)
  const minsByDay = aggregateMinutesByDay(sessions);
  const windowStart = addDays(todayKey, -13);
  let recentTotalMin = 0;
  let recentActiveDays = 0;
  for (const [dk, m] of minsByDay.entries()) {
    if (dk >= windowStart && dk <= todayKey && m > 0) {
      recentTotalMin += m;
      recentActiveDays += 1;
    }
  }
  const avgDailyMin = recentActiveDays > 0 ? Math.max(5, Math.round(recentTotalMin / 14)) : 10;
  const MIN_PER_UNIT = 13; // 3min visual + 5min guide + 5min quiz
  const remainingMin = remainingUnits.length * MIN_PER_UNIT;
  const neededDays = remainingUnits.length === 0 ? 0 : Math.ceil(remainingMin / avgDailyMin);
  const projectedDateKey = addDays(todayKey, neededDays);
  const onTrack = projectedDateKey <= effectiveExamDate;

  let extraMinPerDay = 0;
  let deferUnits = [];
  if (!onTrack) {
    const requiredDailyMin = Math.ceil(remainingMin / daysUntilExam);
    extraMinPerDay = Math.max(1, requiredDailyMin - avgDailyMin);
    const affordableUnits = Math.floor((avgDailyMin * daysUntilExam) / MIN_PER_UNIT);
    const excessUnits = Math.max(1, remainingUnits.length - affordableUnits);
    deferUnits = remainingUnits
      .filter((u) => u.subject === 'A')
      .slice()
      .sort((a, b) => (Number(a.examWeight) || 0.02) - (Number(b.examWeight) || 0.02))
      .slice(0, Math.min(excessUnits, 10))
      .map((u) => ({ id: u.id, title: u.title, examWeight: Number(u.examWeight) || 0.02 }));
  }

  let message;
  if (remainingUnits.length === 0) {
    message = '全単元を通過しています。弱点のやり直しと復習を進めましょう。';
  } else if (onTrack) {
    message = `今のペースだと、全単元の通過は${formatShortDateJa(projectedDateKey)}ごろです。`;
  } else {
    message =
      `今のペースだと、全単元の通過は${formatShortDateJa(projectedDateKey)}ごろです。` +
      `間に合わないときは、1日あと${extraMinPerDay}分増やすか、${deferUnits.length}単元を後回しにすると間に合います。`;
  }

  return {
    remainingUnitCount: remainingUnits.length,
    avgDailyMin,
    projectedDateKey,
    effectiveExamDate,
    onTrack,
    extraMinPerDay,
    deferCount: deferUnits.length,
    deferUnits,
    message,
  };
}
