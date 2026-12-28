import { addDays, diffDays, formatShortDateJa } from './daykey.js';
import { selectDailyReviewBatch, DAILY_REVIEW_LIMIT } from './mastery.js';
import { computeReviewQueue } from './review.js';
import { aggregateMinutesByDay, collectMinLineDays, getWeekStartDayKey } from './streak.js';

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

function isUnitPassed(up) {
  if (!up || up.deletedAt) return false;
  if (up.revisit) return false;
  return up.status === 'mastered' || up.passed === true || up.status === 'reviewing';
}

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
} = {}) {
  const isDefaultExamDate = !examDate || !/^\d{4}-\d{2}-\d{2}$/.test(examDate);
  const effectiveExamDate = isDefaultExamDate
    ? addDays(todayKey, DEFAULT_EXAM_DAYS_AHEAD)
    : examDate;
  const daysUntilExam = diffDays(todayKey, effectiveExamDate);

  const deferredSet = new Set(deferredUnitIds || []);
  const orderedUnits = getOrderedPackUnits(pack, deferredSet);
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

/**
 * Compute chunked official mock exam schedule for the final 21 days (claude-pass.out.md §1 & 便5):
 * - <= 1 day: keyPoint review only (no new questions)
 * - 2..5 days: review & weak-point cleanup only (no new mock exams)
 * - 6..21 days: Subject A (20q x 3d, 2 rounds) + Subject B (5q x 4d, 2 rounds) with review days in between
 */
export function computeFinalMockSchedule({ daysUntilExam, todayKey }) {
  if (daysUntilExam <= EVE_PHASE_DAYS) {
    return {
      mode: 'eve_keypoints',
      title: '要点（keyPoint）を見直す',
      minutes: 10,
      newMockAllowed: false,
      detail: '新しい問題は出さず、要点だけを確認します',
    };
  }
  if (daysUntilExam <= NO_NEW_MOCK_DAYS) {
    return {
      mode: 'final_review_only',
      title: 'これまでの見直しと復習',
      minutes: 15,
      newMockAllowed: false,
      detail: '新しい模試は出さず、間違えた単元を見直します',
    };
  }
  // Days 21 down to 6 (16 days): cycle through A(20x3) -> review -> B(5x4) -> review -> round 2
  const dayIndex = Math.max(0, FINAL_PHASE_DAYS - daysUntilExam); // 0 on day 21 .. 15 on day 6
  const cycle = [
    { mode: 'mock_a', round: 1, part: 1, totalParts: 3, questions: 20, title: '公開問題 科目A（1/3・20問）', minutes: 15 },
    { mode: 'mock_a', round: 1, part: 2, totalParts: 3, questions: 20, title: '公開問題 科目A（2/3・20問）', minutes: 15 },
    { mode: 'mock_a', round: 1, part: 3, totalParts: 3, questions: 20, title: '公開問題 科目A（3/3・20問）', minutes: 15 },
    { mode: 'mock_review', round: 1, title: '科目A 模試の見直し', minutes: 10 },
    { mode: 'mock_b', round: 1, part: 1, totalParts: 4, questions: 5, title: '公開問題 科目B（1/4・5問）', minutes: 15 },
    { mode: 'mock_b', round: 1, part: 2, totalParts: 4, questions: 5, title: '公開問題 科目B（2/4・5問）', minutes: 15 },
    { mode: 'mock_b', round: 1, part: 3, totalParts: 4, questions: 5, title: '公開問題 科目B（3/4・5問）', minutes: 15 },
    { mode: 'mock_b', round: 1, part: 4, totalParts: 4, questions: 5, title: '公開問題 科目B（4/4・5問）', minutes: 15 },
    { mode: 'mock_review', round: 1, title: '科目B 模試の見直し', minutes: 10 },
    { mode: 'mock_a', round: 2, part: 1, totalParts: 3, questions: 20, title: '公開問題 科目A 2回目（1/3・20問）', minutes: 15 },
    { mode: 'mock_a', round: 2, part: 2, totalParts: 3, questions: 20, title: '公開問題 科目A 2回目（2/3・20問）', minutes: 15 },
    { mode: 'mock_a', round: 2, part: 3, totalParts: 3, questions: 20, title: '公開問題 科目A 2回目（3/3・20問）', minutes: 15 },
    { mode: 'mock_b', round: 2, part: 1, totalParts: 4, questions: 5, title: '公開問題 科目B 2回目（1/4・5問）', minutes: 15 },
    { mode: 'mock_b', round: 2, part: 2, totalParts: 4, questions: 5, title: '公開問題 科目B 2回目（2/4・5問）', minutes: 15 },
    { mode: 'mock_b', round: 2, part: 3, totalParts: 4, questions: 5, title: '公開問題 科目B 2回目（3/4・5問）', minutes: 15 },
    { mode: 'mock_b', round: 2, part: 4, totalParts: 4, questions: 5, title: '公開問題 科目B 2回目（4/4・5問）', minutes: 15 },
  ];
  const slot = cycle[dayIndex % cycle.length];
  return {
    ...slot,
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

/**
 * Compute "今日の1手" single card (max 3 ~5-minute chunks, 1 primary CTA) (claude-pass.out.md §1 & §2).
 */
export function computeTodayOneMove({
  pack,
  unitProgress = [],
  quizAttempts = [],
  sessions = [],
  dayLogs = [],
  settings = {},
  todayKey,
  dayStartHour = 4,
  deferredUnitIds = [],
} = {}) {
  const phaseInfo = computeStudyPhase({
    examDate: settings?.examDate || null,
    todayKey,
    unitProgress,
    pack,
    deferredUnitIds,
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

  // Unpassed started units (backlog limit = 2)
  const startedUnpassed = orderedUnits.filter((u) => {
    const up = progByUnit.get(u.id);
    return up && !up.deletedAt && up.status === 'learning' && !isUnitPassed(up);
  });
  const nextUntouchedUnit =
    orderedUnits.find((u) => !progByUnit.get(u.id) || progByUnit.get(u.id).status === 'untouched') ||
    null;
  const nextSubjectBUnit =
    orderedUnits.find((u) => u.subject === 'B' && !isUnitPassed(progByUnit.get(u.id))) ||
    orderedUnits.find((u) => u.subject === 'B') ||
    null;
  const revisitUnit = orderedUnits.find((u) => progByUnit.get(u.id)?.revisit === true) || null;

  const steps = [];
  let activeUnit = null;
  let mockSchedule = null;

  if (phaseInfo.phase === 'eve') {
    mockSchedule = computeFinalMockSchedule({ daysUntilExam: phaseInfo.daysUntilExam, todayKey });
    steps.push({
      id: 'eve-keypoints',
      kind: 'keypoints',
      label: '要点（keyPoint）を見直す',
      minutes: 10,
      isMinLine: true,
      note: '新しい問題は出さず、要点だけを確認',
    });
  } else if (phaseInfo.phase === 'final') {
    mockSchedule = computeFinalMockSchedule({ daysUntilExam: phaseInfo.daysUntilExam, todayKey });
    if (dailyReview.items.length > 0) {
      steps.push({
        id: 'review',
        kind: 'review',
        label: `復習 ${dailyReview.items.length}問`,
        minutes: 5,
        isMinLine: true,
        reviewUnitIds: dailyReview.items.map((r) => r.unitId),
        unitId: dailyReview.items[0].unitId,
      });
    }
    steps.push({
      id: `final-${mockSchedule.mode}`,
      kind: mockSchedule.mode,
      label: mockSchedule.title,
      minutes: mockSchedule.minutes,
      isMinLine: steps.length === 0,
    });
    if (steps.length < 3) {
      steps.push({
        id: 'final-check',
        kind: 'review_wrong',
        label: '間違えた単元を見直す',
        minutes: 5,
        isMinLine: false,
      });
    }
  } else if (isSubjectBDay && nextSubjectBUnit) {
    activeUnit = nextSubjectBUnit;
    steps.push({
      id: 'subject-b-1q',
      kind: 'subject_b',
      label: `科目B『${nextSubjectBUnit.title}』を1問解く`,
      minutes: 12,
      unitId: nextSubjectBUnit.id,
      isMinLine: true,
      note: '3日に1回の科目B演習',
    });
  } else if (phaseInfo.phase === 'consolidate') {
    if (dailyReview.items.length > 0) {
      steps.push({
        id: 'review',
        kind: 'review',
        label: `復習 ${dailyReview.items.length}問`,
        minutes: 5,
        isMinLine: true,
        reviewUnitIds: dailyReview.items.map((r) => r.unitId),
        unitId: dailyReview.items[0].unitId,
      });
    }
    const targetWeak = revisitUnit || orderedUnits[0] || null;
    if (targetWeak) {
      activeUnit = targetWeak;
      steps.push({
        id: `weak-${targetWeak.id}`,
        kind: 'quiz',
        label: `『${targetWeak.title}』をやり直す`,
        minutes: 5,
        unitId: targetWeak.id,
        isMinLine: steps.length === 0,
      });
    }
    if (nextSubjectBUnit) {
      steps.push({
        id: `consolidate-b-${nextSubjectBUnit.id}`,
        kind: 'subject_b',
        label: `科目B『${nextSubjectBUnit.title}』を1問`,
        minutes: 10,
        unitId: nextSubjectBUnit.id,
        isMinLine: false,
      });
    }
  } else {
    // Initial learning phase
    if (dailyReview.items.length > 0) {
      steps.push({
        id: 'review',
        kind: 'review',
        label: `復習 ${dailyReview.items.length}問`,
        minutes: 5,
        isMinLine: true,
        reviewUnitIds: dailyReview.items.map((r) => r.unitId),
        unitId: dailyReview.items[0].unitId,
      });
    }

    if (startedUnpassed.length >= UNPASSED_BACKLOG_LIMIT) {
      // Backlog rule: >= 2 unpassed started units -> finish their 5-question quiz first
      activeUnit = startedUnpassed[0];
      steps.push({
        id: `quiz-${activeUnit.id}`,
        kind: 'quiz',
        label: `『${activeUnit.title}』を5問解く`,
        minutes: 5,
        unitId: activeUnit.id,
        isMinLine: steps.length === 0,
      });
    } else {
      activeUnit = startedUnpassed[0] || nextUntouchedUnit;
      if (activeUnit) {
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
        steps.push({
          id: `quiz-${activeUnit.id}`,
          kind: 'quiz',
          label: `『${activeUnit.title}』を5問解く`,
          minutes: 5,
          unitId: activeUnit.id,
          isMinLine: false,
        });
      }
    }
  }

  const trimmedSteps = steps.slice(0, 3);
  const totalMinutes = trimmedSteps.reduce((sum, s) => sum + (s.minutes || 5), 0);

  // Build concrete preview for tomorrow
  const nextAfterActive = activeUnit
    ? orderedUnits.find((u) => (u.order ?? 0) > (activeUnit.order ?? 0) && !isUnitPassed(progByUnit.get(u.id)))
    : nextUntouchedUnit;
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
    steps: trimmedSteps,
    primaryStep: trimmedSteps[0] || null,
    totalMinutes,
    minLineHint: 'ここまでやれば「今日はつづいた」',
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
} = {}) {
  const deferredSet = new Set(deferredUnitIds || []);
  const orderedUnits = getOrderedPackUnits(pack, deferredSet);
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
