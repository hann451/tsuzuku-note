import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMapTabLabel } from '../src/content/loader.js';
import { formatLocalISO, getCalendarDayKey, getDayKey } from '../src/domain/daykey.js';
import {
  addCompletedTodayEntry,
  addDayLogListId,
  ASSIGNMENT_SECTION_LIMIT,
  carryOverItemsToToday,
  computeCarryoverItems,
  computeResumeCard,
  computeTodayList,
  computeTodaySections,
  computeTodayTotals,
  computeUrgentDeadlineOverflow,
  deferCarryoverItemsToPlan,
  EXAM_SECTION_LIMIT,
  HOME_SCREEN_HINT_COOLDOWN_MS,
  pickMoreActionTarget,
  pickNextAction,
  removeCompletedTodayEntry,
  removeDayLogListId,
  RESEARCH_SECTION_LIMIT,
  shouldShowHomeScreenHint,
  TODO_VISIBLE_LIMIT,
  undoCarryoverAction,
} from '../src/domain/today.js';
import { createMemoryStore } from './helpers/memory-storage.js';
import { createLocalAdapter } from '../src/store/adapters/local.js';
import { createStore } from '../src/store/index.js';
import { parseRoute } from '../src/router.js';

const samplePack = {
  packId: 'sample-exam',
  subjects: [
    { id: 'A', label: '科目A' },
    { id: 'B', label: '科目B' },
  ],
  units: [
    { id: 'u-1', subject: 'A', order: 1, title: '単元1' },
    { id: 'u-2', subject: 'A', order: 2, title: '単元2' },
    { id: 'u-3', subject: 'A', order: 3, title: '単元3' },
    { id: 'u-4', subject: 'B', order: 101, title: '単元4' },
  ],
};

test('computeTodayList: respects slot quotas (2 assignment, 2 exam, 1 research) and sort order', () => {
  const todayKey = '2026-12-26';
  const tasks = [
    { id: 't_nodue', trackId: 'assignment', title: '期限なし課題', dueOn: null, status: 'open', createdAt: '2026-12-20T10:00:00+09:00', updatedAt: '2026-12-20T10:00:00+09:00' },
    { id: 't_later', trackId: 'assignment', title: '来週の課題', dueOn: '2027-01-03', status: 'open', createdAt: '2026-12-21T10:00:00+09:00', updatedAt: '2026-12-21T10:00:00+09:00' },
    { id: 't_overdue', trackId: 'assignment', title: '期限切れ課題', dueOn: '2026-12-24', status: 'open', createdAt: '2026-12-22T10:00:00+09:00', updatedAt: '2026-12-22T10:00:00+09:00' },
    { id: 't_soon', trackId: 'assignment', title: '明日の課題', dueOn: '2026-12-27', status: 'open', createdAt: '2026-12-23T10:00:00+09:00', updatedAt: '2026-12-23T10:00:00+09:00' },
    { id: 'r_old', trackId: 'research', title: '古い研究', nextStep: '古い一手', status: 'open', updatedAt: '2026-12-20T10:00:00+09:00' },
    { id: 'r_new', trackId: 'research', title: '最新研究', nextStep: '先行研究の表3を読む', status: 'open', updatedAt: '2026-12-26T10:00:00+09:00' },
  ];
  const unitProgress = [
    { id: 'sample-exam:u-3', packId: 'sample-exam', unitId: 'u-3', status: 'reviewing', review: { stage: 1, dueOn: '2026-12-25' } },
  ];

  const { items, maxSlots } = computeTodayList({
    tasks,
    unitProgress,
    pack: samplePack,
    dayLog: null,
    settings: { slotQuota: { assignment: 2, exam: 2, research: 1 } },
    todayKey,
  });

  assert.equal(maxSlots, 5);
  assert.equal(items.length, 5);

  // Assignments: overdue first, then soonest
  assert.equal(items[0].ref.id, 't_overdue');
  assert.equal(items[0].badge, 'overdue');
  assert.equal(items[1].ref.id, 't_soon');
  assert.equal(items[1].daysLeft, 1);

  // Exam: due review (u-3) first, then next planned untouched unit (u-1)
  assert.equal(items[2].ref.id, 'u-3');
  assert.equal(items[2].isReview, true);
  assert.equal(items[3].ref.id, 'u-1');
  assert.equal(items[3].isReview, false);

  // Research: most recently updated task's nextStep
  assert.equal(items[4].ref.id, 'r_new');
  assert.equal(items[4].title, '先行研究の表3を読む');
});

test('computeTodayList: never backfills empty slots from other tracks', () => {
  const tasks = [
    { id: 't_1', trackId: 'assignment', title: '課題1', dueOn: '2026-12-27', status: 'open' },
    { id: 't_2', trackId: 'assignment', title: '課題2', dueOn: '2026-12-28', status: 'open' },
    { id: 't_3', trackId: 'assignment', title: '課題3', dueOn: '2026-12-29', status: 'open' },
    { id: 't_4', trackId: 'assignment', title: '課題4', dueOn: '2026-12-30', status: 'open' },
  ];

  const { items } = computeTodayList({
    tasks,
    unitProgress: [],
    pack: null, // no exam units
    dayLog: null,
    settings: { slotQuota: { assignment: 2, exam: 2, research: 1 } },
    todayKey: '2026-12-26',
  });

  // Even though 4 assignments exist, assignment quota is 2 and must NOT fill exam/research slots
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((i) => i.ref.id), ['t_1', 't_2']);
});

test('computeTodayList: excludes resume card target and dayLog hidden/deferred items', () => {
  const sessions = [
    {
      id: 's_1',
      trackId: 'exam',
      ref: { type: 'unit', id: 'u-1', packId: 'sample-exam' },
      endedAt: '2026-12-25T22:40:00+09:00',
      nextStep: '練習問題から再開',
      position: 'p.10',
    },
  ];
  const tasks = [
    { id: 't_1', trackId: 'assignment', title: '外す課題', dueOn: '2026-12-27', status: 'open' },
    { id: 't_2', trackId: 'assignment', title: '残る課題', dueOn: '2026-12-28', status: 'open' },
  ];

  const resumeCard = computeResumeCard({ sessions, tasks, unitProgress: [], pack: samplePack });
  assert.ok(resumeCard);
  assert.equal(resumeCard.ref.id, 'u-1');

  const { items } = computeTodayList({
    tasks,
    unitProgress: [],
    pack: samplePack,
    dayLog: { id: '2026-12-26', hidden: ['t_1'], deferred: [] },
    settings: { slotQuota: { assignment: 2, exam: 2, research: 1 } },
    todayKey: '2026-12-26',
    resumeCard,
  });

  const ids = items.map((i) => i.ref.id);
  assert.ok(!ids.includes('u-1'), 'Resume card unit must not duplicate in Today list');
  assert.ok(!ids.includes('t_1'), 'Hidden task must not appear');
  assert.ok(ids.includes('t_2'));
  assert.ok(ids.includes('u-2'));
  assert.ok(ids.includes('u-3'));
});

test('computeResumeCard: hidden when target is completed or nextStep is blank', () => {
  const doneTask = { id: 't_done', trackId: 'assignment', title: '完了課題', status: 'done' };
  const sDone = {
    id: 's_done',
    trackId: 'assignment',
    ref: { type: 'task', id: 't_done' },
    endedAt: '2026-12-26T10:00:00+09:00',
    nextStep: '続き',
  };
  assert.equal(computeResumeCard({ sessions: [sDone], tasks: [doneTask], pack: samplePack }), null);

  const sBlank = {
    id: 's_blank',
    trackId: 'exam',
    ref: { type: 'unit', id: 'u-1', packId: 'sample-exam' },
    endedAt: '2026-12-26T10:00:00+09:00',
    nextStep: '   ',
  };
  assert.equal(computeResumeCard({ sessions: [sBlank], tasks: [], pack: samplePack }), null);
});

test('P0-2: computeResumeCard ignores minline, manual (ref:null), and blank-nextStep sessions so previous card persists', () => {
  const prevUnitSession = {
    id: 's_unit_prev',
    trackId: 'exam',
    ref: { type: 'unit', id: 'u-1', packId: 'sample-exam' },
    endedAt: '2026-12-25T22:00:00+09:00',
    nextStep: '2の補数の練習から',
    position: 'p.42',
  };
  const minlineSession = {
    id: 's_minline',
    trackId: 'exam',
    ref: { type: 'minline', id: 'minline' },
    endedAt: '2026-12-26T08:00:00+09:00',
    nextStep: '何かメモ',
  };
  const manualSession = {
    id: 's_manual',
    trackId: 'exam',
    ref: null,
    endedAt: '2026-12-26T09:00:00+09:00',
    nextStep: '後付け記録メモ',
    source: 'manual',
  };
  const blankNextStepSession = {
    id: 's_blank_after',
    trackId: 'exam',
    ref: { type: 'unit', id: 'u-2', packId: 'sample-exam' },
    endedAt: '2026-12-26T10:00:00+09:00',
    nextStep: '   ',
  };

  // After minimal line only
  const afterMinline = computeResumeCard({
    sessions: [prevUnitSession, minlineSession],
    tasks: [],
    unitProgress: [],
    pack: samplePack,
  });
  assert.ok(afterMinline);
  assert.equal(afterMinline.ref.id, 'u-1');
  assert.equal(afterMinline.nextStep, '2の補数の練習から');

  // After manual record (ref: null)
  const afterManual = computeResumeCard({
    sessions: [prevUnitSession, manualSession],
    tasks: [],
    unitProgress: [],
    pack: samplePack,
  });
  assert.ok(afterManual);
  assert.equal(afterManual.ref.id, 'u-1');

  // After blank nextStep session + all three combined
  const afterAll = computeResumeCard({
    sessions: [prevUnitSession, minlineSession, manualSession, blankNextStepSession],
    tasks: [],
    unitProgress: [],
    pack: samplePack,
  });
  assert.ok(afterAll);
  assert.equal(afterAll.ref.id, 'u-1');
  assert.equal(afterAll.nextStep, '2の補数の練習から');
});

test('computeUrgentDeadlineOverflow: detects >displayed incomplete assignments due within 48 hours', () => {
  const todayKey = '2026-12-26';
  const tasks = [
    { id: 't_over', trackId: 'assignment', title: '期限切れ', dueOn: '2026-12-25', status: 'open' },
    { id: 't_today', trackId: 'assignment', title: '今日締切', dueOn: '2026-12-26', status: 'open' },
    { id: 't_tom', trackId: 'assignment', title: '明日締切', dueOn: '2026-12-27', status: 'open' },
    { id: 't_48h', trackId: 'assignment', title: '明後日締切', dueOn: '2026-12-28', status: 'open' },
    { id: 't_72h', trackId: 'assignment', title: '3日後', dueOn: '2026-12-29', status: 'open' },
    { id: 't_done', trackId: 'assignment', title: '完了済み', dueOn: '2026-12-26', status: 'done' },
    { id: 'r_urg', trackId: 'research', title: '研究', dueOn: '2026-12-26', status: 'open' },
  ];

  const { items } = computeTodayList({
    tasks,
    unitProgress: [],
    pack: null,
    dayLog: null,
    settings: { slotQuota: { assignment: 2, exam: 2, research: 1 } },
    todayKey,
  });

  // 4 urgent open assignments (over, today, tom, 48h); 2 are displayed -> overflow = 2
  assert.equal(
    computeUrgentDeadlineOverflow({ tasks, displayedItems: items, todayKey }),
    2
  );

  // When only 2 urgent tasks exist and both are displayed -> overflow = 0
  const twoUrgent = tasks.slice(0, 2);
  const res2 = computeTodayList({
    tasks: twoUrgent,
    unitProgress: [],
    pack: null,
    dayLog: null,
    settings: { slotQuota: { assignment: 2, exam: 2, research: 1 } },
    todayKey,
  });
  assert.equal(
    computeUrgentDeadlineOverflow({ tasks: twoUrgent, displayedItems: res2.items, todayKey }),
    0
  );
});

test('computeTodayList: keeps completedToday items without backfilling same day', () => {
  const todayKey = '2026-12-26';
  const tasks = [
    { id: 't_1', trackId: 'assignment', title: '課題1', dueOn: '2026-12-27', status: 'done', doneAt: '2026-12-26T10:00:00+09:00' },
    { id: 't_2', trackId: 'assignment', title: '課題2', dueOn: '2026-12-28', status: 'open' },
    { id: 't_3', trackId: 'assignment', title: '課題3', dueOn: '2026-12-29', status: 'open' },
  ];
  const dayLog = {
    id: todayKey,
    hidden: [],
    deferred: [],
    completedToday: [
      { itemId: 'task:t_1', excludeId: 't_1', slot: 'assignment', trackId: 'assignment', ref: { type: 'task', id: 't_1' }, title: '課題1' },
    ],
  };

  const sameDay = computeTodayList({
    tasks,
    unitProgress: [],
    pack: null,
    dayLog,
    settings: { slotQuota: { assignment: 2, exam: 2, research: 1 } },
    todayKey,
  });
  // 1 open (t_2) + 1 completedToday (t_1); t_3 must NOT backfill today
  assert.deepEqual(sameDay.items.map((i) => i.ref.id), ['t_2']);
  assert.deepEqual(sameDay.completedItems.map((i) => i.ref.id), ['t_1']);

  // Next day (fresh dayLog) returns to normal calculation and picks both t_2 and t_3
  const nextDay = computeTodayList({
    tasks,
    unitProgress: [],
    pack: null,
    dayLog: null,
    settings: { slotQuota: { assignment: 2, exam: 2, research: 1 } },
    todayKey: '2026-12-27',
  });
  assert.deepEqual(nextDay.items.map((i) => i.ref.id), ['t_2', 't_3']);
  assert.equal(nextDay.completedItems.length, 0);
});

test('resolveMapTabLabel: uses pack.tabLabel and falls back to 単元', () => {
  assert.equal(resolveMapTabLabel({ tabLabel: 'サンプル試験' }, {}), 'サンプル試験');
  assert.equal(resolveMapTabLabel({ shortName: '省略名のみ' }, {}), '単元');
  assert.equal(resolveMapTabLabel(null, {}), '単元');
});

test('computeTodaySections: splits Todo+Assignments (max 3/3 + overflow), Exam (max 3), Research (max 2)', () => {
  const todayKey = '2026-12-26';
  const tasks = [
    { id: 't_over', trackId: 'assignment', title: '期限切れ課題', dueOn: '2026-12-25', status: 'open', createdAt: '2026-12-20T10:00:00+09:00' },
    { id: 't_1', trackId: 'assignment', title: '課題1', dueOn: '2026-12-26', status: 'open', createdAt: '2026-12-20T11:00:00+09:00' },
    { id: 't_2', trackId: 'assignment', title: '課題2', dueOn: '2026-12-27', status: 'open', createdAt: '2026-12-20T12:00:00+09:00' },
    { id: 't_3', trackId: 'assignment', title: '課題3', dueOn: '2026-12-28', status: 'open', createdAt: '2026-12-20T13:00:00+09:00' },
    { id: 't_4', trackId: 'assignment', title: '課題4', dueOn: '2026-12-29', status: 'open', createdAt: '2026-12-20T14:00:00+09:00' },
    { id: 't_5', trackId: 'assignment', title: '課題5（6件目・締切あり）', dueOn: '2026-12-30', status: 'open', createdAt: '2026-12-20T15:00:00+09:00' },
    { id: 't_6', trackId: 'assignment', title: '課題6（7件目・締切あり）', dueOn: '2027-01-02', status: 'open', createdAt: '2026-12-20T16:00:00+09:00' },
    { id: 't_nodue', trackId: 'assignment', title: '期限なし課題', dueOn: null, status: 'open', createdAt: '2026-12-20T17:00:00+09:00' },
    { id: 'r_1', trackId: 'research', title: '研究テーマA', nextStep: '図2を作成', status: 'open', updatedAt: '2026-12-25T10:00:00+09:00' },
    { id: 'r_2', trackId: 'research', title: '研究テーマB', nextStep: '先行研究を比較', status: 'open', updatedAt: '2026-12-26T10:00:00+09:00' },
    { id: 'r_3', trackId: 'research', title: '研究テーマC', nextStep: null, status: 'open', updatedAt: '2026-12-24T10:00:00+09:00' },
  ];

  // 7 open todos + 1 done today + 1 done yesterday + 1 deleted (TZ-independent local wall-clock timestamps)
  const localIso = (y, m, d, hh, mm = 0) => formatLocalISO(new Date(y, m - 1, d, hh, mm, 0));
  const todos = [
    { id: 'td_1', title: 'Todo 1', memo: 'メモ1', done: false, doneAt: null, createdAt: localIso(2026, 12, 26, 5), deletedAt: null },
    { id: 'td_2', title: 'Todo 2', memo: null, done: false, doneAt: null, createdAt: localIso(2026, 12, 26, 6), deletedAt: null },
    { id: 'td_3', title: 'Todo 3', memo: null, done: false, doneAt: null, createdAt: localIso(2026, 12, 26, 7), deletedAt: null },
    { id: 'td_4', title: 'Todo 4', memo: null, done: false, doneAt: null, createdAt: localIso(2026, 12, 26, 8), deletedAt: null },
    { id: 'td_5', title: 'Todo 5', memo: null, done: false, doneAt: null, createdAt: localIso(2026, 12, 26, 9), deletedAt: null },
    { id: 'td_6', title: 'Todo 6', memo: null, done: false, doneAt: null, createdAt: localIso(2026, 12, 26, 10), deletedAt: null },
    { id: 'td_7', title: 'Todo 7', memo: null, done: false, doneAt: null, createdAt: localIso(2026, 12, 26, 11), deletedAt: null },
    { id: 'td_done_today', title: '今日完了Todo', memo: null, done: true, doneAt: localIso(2026, 12, 26, 12), createdAt: localIso(2026, 12, 25, 10), deletedAt: null },
    { id: 'td_done_yest', title: '昨日完了Todo', memo: null, done: true, doneAt: localIso(2026, 12, 25, 20), createdAt: localIso(2026, 12, 24, 10), deletedAt: null },
    { id: 'td_deleted', title: '削除済みTodo', memo: null, done: false, doneAt: null, createdAt: localIso(2026, 12, 26, 12, 30), deletedAt: localIso(2026, 12, 26, 12, 35) },
  ];

  const unitProgress = [
    { id: 'sample-exam:u-3', packId: 'sample-exam', unitId: 'u-3', status: 'reviewing', review: { stage: 1, dueOn: '2026-12-25' } },
  ];

  // Legacy slotQuota {2, 2, 1} must NOT restrict new section limits (Todo 3 / Assignment 3 / Exam 3 / Research 2)
  const sections = computeTodaySections({
    tasks,
    todos,
    unitProgress,
    pack: samplePack,
    dayLog: null,
    settings: { slotQuota: { assignment: 2, exam: 2, research: 1 }, dayStartHour: 4 },
    todayKey,
  });

  // Section 1: Todo & Assignments
  assert.equal(ASSIGNMENT_SECTION_LIMIT, 3);
  assert.equal(TODO_VISIBLE_LIMIT, 3);
  assert.equal(EXAM_SECTION_LIMIT, 3);
  assert.equal(RESEARCH_SECTION_LIMIT, 2);
  assert.equal(sections.todoAndAssignments.assignmentLimit, ASSIGNMENT_SECTION_LIMIT);
  assert.equal(sections.todoAndAssignments.assignments.length, 3);
  assert.deepEqual(
    sections.todoAndAssignments.assignments.map((i) => i.ref.id),
    ['t_over', 't_1', 't_2']
  );
  assert.equal(sections.todoAndAssignments.assignments[0].badge, 'overdue');
  assert.equal(sections.todoAndAssignments.assignments[1].badge, 'dueToday');
  assert.equal(sections.todoAndAssignments.otherDeadlineCount, 4);
  assert.equal(sections.todoAndAssignments.otherAssignmentCount, 5);

  assert.equal(sections.todoAndAssignments.openTodos.length, 7);
  assert.equal(sections.todoAndAssignments.visibleTodos.length, TODO_VISIBLE_LIMIT);
  assert.equal(sections.todoAndAssignments.overflowTodos.length, 4);
  assert.equal(sections.todoAndAssignments.visibleTodos[0].id, 'td_7');
  assert.deepEqual(
    sections.todoAndAssignments.completedTodos.map((td) => td.id),
    ['td_done_today']
  );

  // Section 2: Exam (due review u-3 first, then next unmastered u-1, u-2; max 3)
  assert.equal(sections.exam.limit, EXAM_SECTION_LIMIT);
  assert.deepEqual(
    sections.exam.items.map((i) => i.ref.id),
    ['u-3', 'u-1', 'u-2']
  );
  assert.equal(sections.exam.items[0].isReview, true);
  assert.equal(sections.exam.items[1].isReview, false);

  // Section 3: Research (capped to RESEARCH_SECTION_LIMIT = 2, updatedAt desc)
  assert.equal(sections.research.limit, RESEARCH_SECTION_LIMIT);
  assert.deepEqual(
    sections.research.items.map((i) => i.ref.id),
    ['r_2', 'r_1']
  );
  assert.equal(sections.research.otherResearchCount, 1);
  assert.equal(sections.research.items[0].title, '研究テーマB');
  assert.equal(sections.research.items[0].nextStep, '先行研究を比較');
});

test('computeTodaySections: preserves completedToday stable roster without same-day backfill', () => {
  const todayKey = '2026-12-26';
  const tasks = [
    { id: 't_1', trackId: 'assignment', title: '課題1', dueOn: '2026-12-26', status: 'done', doneAt: '2026-12-26T10:00:00+09:00' },
    { id: 't_2', trackId: 'assignment', title: '課題2', dueOn: '2026-12-27', status: 'open' },
    { id: 't_3', trackId: 'assignment', title: '課題3', dueOn: '2026-12-28', status: 'open' },
    { id: 't_4', trackId: 'assignment', title: '課題4', dueOn: '2026-12-29', status: 'open' },
    { id: 't_5', trackId: 'assignment', title: '課題5', dueOn: '2026-12-30', status: 'open' },
    { id: 't_6', trackId: 'assignment', title: '課題6', dueOn: '2026-12-31', status: 'open' },
  ];
  const unitProgress = [
    { id: 'sample-exam:u-1', packId: 'sample-exam', unitId: 'u-1', status: 'reviewing', review: { stage: 0, dueOn: '2026-12-27' } },
  ];
  const dayLog = {
    id: todayKey,
    hidden: [],
    deferred: [],
    completedToday: [
      { itemId: 'task:t_1', excludeId: 't_1', slot: 'assignment', trackId: 'assignment', ref: { type: 'task', id: 't_1' }, title: '課題1' },
      { itemId: 'unit:sample-exam:u-1', excludeId: 'sample-exam:u-1', slot: 'exam', trackId: 'exam', ref: { type: 'unit', id: 'u-1', packId: 'sample-exam' }, title: '単元1' },
    ],
  };

  const sections = computeTodaySections({
    tasks,
    todos: [],
    unitProgress,
    pack: samplePack,
    dayLog,
    settings: { dayStartHour: 4 },
    todayKey,
  });

  // 1 completed + 2 open assignments = 3 total (ASSIGNMENT_SECTION_LIMIT)
  assert.deepEqual(sections.todoAndAssignments.completedAssignments.map((i) => i.ref.id), ['t_1']);
  assert.deepEqual(sections.todoAndAssignments.assignments.map((i) => i.ref.id), ['t_2', 't_3']);
  assert.equal(sections.todoAndAssignments.otherDeadlineCount, 3);

  // 1 completed + 2 open units = 3 total; u-4 must NOT backfill today
  assert.deepEqual(sections.exam.completedItems.map((i) => i.ref.id), ['u-1']);
  assert.deepEqual(sections.exam.items.map((i) => i.ref.id), ['u-2', 'u-3']);
});

test('computeTodaySections: handles 04:00 day boundary for completedTodos and excludes resumeCard from assignments/exam', () => {
  const todayKey = '2026-12-26';
  const sessions = [
    {
      id: 's_1',
      trackId: 'exam',
      ref: { type: 'unit', id: 'u-1', packId: 'sample-exam' },
      endedAt: '2026-12-25T22:00:00+09:00',
      nextStep: '復習から再開',
    },
  ];
  const resumeCard = computeResumeCard({ sessions, tasks: [], unitProgress: [], pack: samplePack });
  const todos = [
    // 03:30 on 12/27 belongs to 12/26 dayKey when dayStartHour = 4 (TZ-independent local time)
    { id: 'td_late_night', title: '深夜完了Todo', memo: null, done: true, doneAt: formatLocalISO(new Date(2026, 11, 27, 3, 30, 0)), deletedAt: null },
    // 03:30 on 12/26 belongs to 12/25 dayKey -> NOT in 12/26 completedTodos
    { id: 'td_prev_day', title: '前日深夜完了Todo', memo: null, done: true, doneAt: formatLocalISO(new Date(2026, 11, 26, 3, 30, 0)), deletedAt: null },
  ];

  const sections = computeTodaySections({
    tasks: [],
    todos,
    unitProgress: [],
    pack: samplePack,
    dayLog: null,
    settings: { dayStartHour: 4 },
    todayKey,
    resumeCard,
  });

  assert.deepEqual(sections.todoAndAssignments.completedTodos.map((td) => td.id), ['td_late_night']);
  assert.ok(!sections.exam.items.some((i) => i.ref.id === 'u-1'), 'Resume card unit must not duplicate in exam section');
  assert.deepEqual(sections.exam.items.map((i) => i.ref.id), ['u-2', 'u-3', 'u-4']);
});

test('Brief 7 / Swarm: late-night 01:00 separates calendar-day deadlines from 04:00 study-day reviews', () => {
  const lateNight = new Date(2026, 11, 27, 1, 15, 0); // 2026-12-27 01:15 local
  const studyDayKey = getDayKey(lateNight, 4);         // 2026-12-26
  const calendarDayKey = getCalendarDayKey(lateNight); // 2026-12-27

  assert.equal(studyDayKey, '2026-12-26');
  assert.equal(calendarDayKey, '2026-12-27');

  const tasks = [
    { id: 't_dec26', trackId: 'assignment', title: '12/26締切課題', dueOn: '2026-12-26', status: 'open' },
    { id: 't_dec27', trackId: 'assignment', title: '12/27締切課題', dueOn: '2026-12-27', status: 'open' },
    { id: 't_dec28', trackId: 'assignment', title: '12/28締切課題', dueOn: '2026-12-28', status: 'open' },
  ];
  const unitProgress = [
    // Review due on 12/26 is still dueToday (not overdue) in study-day 12/26
    { id: 'sample-exam:u-2', packId: 'sample-exam', unitId: 'u-2', status: 'reviewing', review: { stage: 1, dueOn: '2026-12-26' } },
  ];

  const sections = computeTodaySections({
    tasks,
    todos: [],
    unitProgress,
    pack: samplePack,
    dayLog: null,
    settings: { dayStartHour: 4 },
    todayKey: studyDayKey,
    deadlineDayKey: calendarDayKey,
  });

  // External assignment deadlines follow calendar day (12/27):
  // 12/26 -> overdue, 12/27 -> dueToday, 12/28 -> daysLeft 1
  const byId = new Map(sections.todoAndAssignments.assignments.map((a) => [a.ref.id, a]));
  assert.equal(byId.get('t_dec26').badge, 'overdue');
  assert.equal(byId.get('t_dec27').badge, 'dueToday');
  assert.equal(byId.get('t_dec28').daysLeft, 1);

  // Study-day review queue follows studyDayKey (12/26): u-2 due 12/26 is dueToday
  assert.equal(sections.exam.items[0].ref.id, 'u-2');
  assert.equal(sections.exam.items[0].badge, 'dueToday');
});

test('P1-4 (Audit): rapid completions + targeted Undo only reverts own item and preserves sibling completion', async () => {
  const map = new Map();
  const store = createStore(
    createLocalAdapter({
      storage: {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
      },
    })
  );
  await store.init();
  const dayKey = '2026-12-27';

  await addCompletedTodayEntry(store, dayKey, {
    itemId: 'task:t_1',
    ref: { type: 'task', id: 't_1' },
    title: '課題1',
  });
  await addCompletedTodayEntry(store, dayKey, {
    itemId: 'task:t_2',
    ref: { type: 'task', id: 't_2' },
    title: '課題2',
  });
  await addDayLogListId(store, dayKey, 'deferred', 't_3');

  // Undo ONLY task:t_1 -> task:t_2 and deferred t_3 MUST remain intact
  await removeCompletedTodayEntry(store, dayKey, 'task:t_1');
  const log = await store.get('dayLogs', dayKey);
  assert.deepEqual(log.completedToday.map((e) => e.itemId), ['task:t_2']);
  assert.deepEqual(log.deferred, ['t_3']);

  // Undo deferred t_3 -> task:t_2 MUST remain intact
  await removeDayLogListId(store, dayKey, 'deferred', 't_3');
  const log2 = await store.get('dayLogs', dayKey);
  assert.deepEqual(log2.completedToday.map((e) => e.itemId), ['task:t_2']);
  assert.deepEqual(log2.deferred, []);
});

test('P0-3 (Audit): shouldShowHomeScreenHint stays visible on iOS Safari tab and reappears 7 days after dismiss', () => {
  const t0 = Date.parse('2026-12-27T10:00:00+09:00');
  assert.equal(shouldShowHomeScreenHint({ isIOS: true, isStandalone: false, dismissedAt: null, nowMs: t0 }), true);
  assert.equal(shouldShowHomeScreenHint({ isIOS: true, isStandalone: true, dismissedAt: null, nowMs: t0 }), false);
  assert.equal(shouldShowHomeScreenHint({ isIOS: false, isStandalone: false, dismissedAt: null, nowMs: t0 }), false);

  const dismissedIso = '2026-12-27T10:00:00+09:00';
  assert.equal(
    shouldShowHomeScreenHint({
      isIOS: true,
      isStandalone: false,
      dismissedAt: dismissedIso,
      nowMs: t0 + HOME_SCREEN_HINT_COOLDOWN_MS - 1000,
    }),
    false
  );
  assert.equal(
    shouldShowHomeScreenHint({
      isIOS: true,
      isStandalone: false,
      dismissedAt: dismissedIso,
      nowMs: t0 + HOME_SCREEN_HINT_COOLDOWN_MS,
    }),
    true
  );
});

test('P1-12 & P2-10 (Audit): computeTodayTotals sums seconds before flooring and includes activeSession', () => {
  const dayKey = '2026-12-27';
  const sessions = [
    // 1 min 40 sec
    {
      id: 's1',
      trackId: 'exam',
      dayKey,
      startedAt: '2026-12-27T10:00:00+09:00',
      endedAt: '2026-12-27T10:01:40+09:00',
      pausedMs: 0,
      deletedAt: null,
    },
    // 1 min 40 sec -> sum is 3m 20s -> 3 min (not 1+1=2)
    {
      id: 's2',
      trackId: 'exam',
      dayKey,
      startedAt: '2026-12-27T11:00:00+09:00',
      endedAt: '2026-12-27T11:01:40+09:00',
      pausedMs: 0,
      deletedAt: null,
    },
  ];
  const nowMs = Date.parse('2026-12-27T12:02:50+09:00');
  const activeSession = {
    id: 's_act',
    trackId: 'exam',
    startedAtMs: Date.parse('2026-12-27T12:00:00+09:00'),
    pausedMs: 0,
    pausedAtMs: null,
  };
  const totals = computeTodayTotals({ sessions, todayKey: dayKey, activeSession, nowMs });
  assert.equal(totals.totalMin, 3);
  assert.equal(totals.includesActive, true);
  // 200s + 170s = 370s -> 6 min
  assert.equal(totals.totalMinWithActive, 6);
});

test('P1-14 (Audit): /dev/kit route is hidden unless ?dev=1', () => {
  assert.equal(parseRoute('#/dev/kit', { devMode: false }), '/today');
  assert.equal(parseRoute('#/dev/kit', { devMode: true }), '/dev/kit');
});

test('DK-07: todo doneAt at exact 04:00:00 belongs to new study day', () => {
  const exact4am = formatLocalISO(new Date(2026, 11, 27, 4, 0, 0));
  const sections = computeTodaySections({
    tasks: [],
    todos: [{ id: 'td_4am', title: '4時完了', done: true, doneAt: exact4am, deletedAt: null }],
    unitProgress: [],
    pack: samplePack,
    dayLog: null,
    settings: { dayStartHour: 4 },
    todayKey: '2026-12-27',
  });
  assert.deepEqual(sections.todoAndAssignments.completedTodos.map((td) => td.id), ['td_4am']);
});

test(
  'DL-01: malformed dueOn values should not crash computeTodaySections',
  { todo: '既知バグ: 形式外 dueOn で parseDayKey が例外を投げる（設計書§11）' },
  () => {
    const tasks = [
      { id: 't_bad1', trackId: 'assignment', title: 'スラッシュ', dueOn: '2026/12/27', status: 'open' },
      { id: 't_bad2', trackId: 'assignment', title: '不正月', dueOn: '2026-13-01', status: 'open' },
    ];
    assert.doesNotThrow(() =>
      computeTodaySections({ tasks, todos: [], unitProgress: [], pack: samplePack, todayKey: '2026-12-27' })
    );
  }
);

test('DL-02 & DL-04 & DL-05 & RV-05: urgent overflow boundaries, exclusions, assignment sort order, and unknown unitProgress safety', () => {
  // DL-02: at 01:15 (todayKey 12/26, deadlineDayKey 12/27), tasks due 12/26..12/30 with 2 displayed -> overflow is 2 (12/28 & 12/29)
  const dlTasks = [
    { id: 't26', trackId: 'assignment', title: '12/26', dueOn: '2026-12-26', status: 'open' },
    { id: 't27', trackId: 'assignment', title: '12/27', dueOn: '2026-12-27', status: 'open' },
    { id: 't28', trackId: 'assignment', title: '12/28', dueOn: '2026-12-28', status: 'open' },
    { id: 't29', trackId: 'assignment', title: '12/29', dueOn: '2026-12-29', status: 'open' },
    { id: 't30', trackId: 'assignment', title: '12/30', dueOn: '2026-12-30', status: 'open' },
  ];
  const displayed = [
    { slot: 'assignment', ref: { type: 'task', id: 't26' } },
    { slot: 'assignment', ref: { type: 'task', id: 't27' } },
  ];
  assert.equal(
    computeUrgentDeadlineOverflow({
      tasks: dlTasks,
      displayedItems: displayed,
      todayKey: '2026-12-26',
      deadlineDayKey: '2026-12-27',
    }),
    2
  );

  // DL-04: resumeCard target, deleted, research, done, no-due tasks are excluded from urgent overflow
  const dl04Tasks = [
    { id: 't_res', trackId: 'assignment', title: '前回カード', dueOn: '2026-12-27', status: 'open' },
    { id: 't_del', trackId: 'assignment', title: '削除済み', dueOn: '2026-12-27', status: 'open', deletedAt: '2026-12-26T10:00:00+09:00' },
    { id: 't_rsch', trackId: 'research', title: '研究', dueOn: '2026-12-27', status: 'open' },
    { id: 't_done', trackId: 'assignment', title: '完了', dueOn: '2026-12-27', status: 'done' },
    { id: 't_nodue', trackId: 'assignment', title: '締切なし', dueOn: null, status: 'open' },
  ];
  assert.equal(
    computeUrgentDeadlineOverflow({
      tasks: dl04Tasks,
      displayedItems: [],
      todayKey: '2026-12-27',
      deadlineDayKey: '2026-12-27',
      resumeCard: { ref: { type: 'task', id: 't_res' }, task: dl04Tasks[0] },
    }),
    0
  );

  // DL-05: overdue -> same dueOn sorted by createdAt asc -> noDue last (capped at ASSIGNMENT_SECTION_LIMIT=3)
  const sortTasks = [
    { id: 't_nodue', trackId: 'assignment', title: 'なし', dueOn: null, status: 'open', createdAt: '2026-12-20T09:00:00+09:00' },
    { id: 't_same_b', trackId: 'assignment', title: '同日B', dueOn: '2026-12-28', status: 'open', createdAt: '2026-12-25T12:00:00+09:00' },
    { id: 't_same_a', trackId: 'assignment', title: '同日A', dueOn: '2026-12-28', status: 'open', createdAt: '2026-12-25T08:00:00+09:00' },
    { id: 't_over', trackId: 'assignment', title: '期限切れ', dueOn: '2026-12-25', status: 'open', createdAt: '2026-12-26T10:00:00+09:00' },
  ];
  const secSorted = computeTodaySections({
    tasks: sortTasks,
    todos: [],
    unitProgress: [],
    pack: samplePack,
    todayKey: '2026-12-27',
    deadlineDayKey: '2026-12-27',
  });
  assert.deepEqual(
    secSorted.todoAndAssignments.assignments.map((a) => a.ref.id),
    ['t_over', 't_same_a', 't_same_b']
  );
  assert.equal(secSorted.todoAndAssignments.otherAssignmentCount, 1);

  // RV-05: overdue unitProgress for unit absent from pack does not throw and is omitted
  const secOrphan = computeTodaySections({
    tasks: [],
    todos: [],
    unitProgress: [
      { id: 'sample-exam:ghost-unit', packId: 'sample-exam', unitId: 'ghost-unit', status: 'reviewing', review: { stage: 0, dueOn: '2026-12-20' } },
    ],
    pack: samplePack,
    todayKey: '2026-12-27',
  });
  assert.ok(!secOrphan.exam.items.some((i) => i.ref.id === 'ghost-unit'));
});

test('Swarm Guard #2: computeCarryoverItems, carryOverItemsToToday, deferCarryoverItemsToPlan, and undoCarryoverAction', async () => {
  const { store } = createMemoryStore();
  await store.init();
  const todayKey = '2026-12-27';

  const todos = [
    { id: 'td_yest', title: '昨日のTodo', done: false, createdAt: formatLocalISO(new Date(2026, 11, 26, 20, 0, 0)), deletedAt: null },
    { id: 'td_today', title: '今日のTodo', done: false, createdAt: formatLocalISO(new Date(2026, 11, 27, 9, 0, 0)), deletedAt: null },
    { id: 'td_done', title: '完了済み', done: true, createdAt: formatLocalISO(new Date(2026, 11, 25, 20, 0, 0)), deletedAt: null },
  ];
  const tasks = [
    { id: 't_over', trackId: 'assignment', title: '前日締切課題', dueOn: '2026-12-26', status: 'open', deletedAt: null },
    { id: 't_today', trackId: 'assignment', title: '今日締切課題', dueOn: '2026-12-27', status: 'open', deletedAt: null },
  ];

  // Detects yesterday's open todo + overdue assignment (total 2)
  const co = computeCarryoverItems({
    tasks,
    todos,
    dayLog: null,
    todayKey,
    deadlineDayKey: todayKey,
    dayStartHour: 4,
  });
  assert.equal(co.total, 2);
  assert.deepEqual(co.todos.map((x) => x.id), ['td_yest']);
  assert.deepEqual(co.assignments.map((x) => x.id), ['t_over']);

  // Carry over dismisses bar while keeping both items visible in Today
  await carryOverItemsToToday(store, todayKey);
  const logCarry = await store.get('dayLogs', todayKey);
  assert.equal(computeCarryoverItems({ tasks, todos, dayLog: logCarry, todayKey, deadlineDayKey: todayKey }).total, 0);
  const secAfterCarry = computeTodaySections({ tasks, todos, unitProgress: [], pack: samplePack, dayLog: logCarry, todayKey });
  assert.ok(secAfterCarry.todoAndAssignments.openTodos.some((td) => td.id === 'td_yest'));
  assert.ok(secAfterCarry.todoAndAssignments.assignments.some((a) => a.ref.id === 't_over'));

  // Undo restores carryover bar
  await undoCarryoverAction(store, todayKey, []);
  const logUndone = await store.get('dayLogs', todayKey);
  assert.equal(computeCarryoverItems({ tasks, todos, dayLog: logUndone, todayKey, deadlineDayKey: todayKey }).total, 2);

  // Defer moves yesterday's items out of Today (hiding from Today while keeping tasks/todos intact for Plan)
  const addedHidden = await deferCarryoverItemsToPlan(store, todayKey, co);
  const logDeferred = await store.get('dayLogs', todayKey);
  assert.equal(computeCarryoverItems({ tasks, todos, dayLog: logDeferred, todayKey, deadlineDayKey: todayKey }).total, 0);
  const secAfterDefer = computeTodaySections({ tasks, todos, unitProgress: [], pack: samplePack, dayLog: logDeferred, todayKey });
  assert.deepEqual(secAfterDefer.todoAndAssignments.openTodos.map((td) => td.id), ['td_today']);
  assert.deepEqual(secAfterDefer.todoAndAssignments.assignments.map((a) => a.ref.id), ['t_today']);

  // Undo defer brings them right back to Today and re-enables bar
  await undoCarryoverAction(store, todayKey, addedHidden);
  const logRestored = await store.get('dayLogs', todayKey);
  const secRestored = computeTodaySections({ tasks, todos, unitProgress: [], pack: samplePack, dayLog: logRestored, todayKey });
  assert.equal(secRestored.todoAndAssignments.openTodos.length, 2);
  assert.equal(secRestored.todoAndAssignments.assignments.length, 2);
});

test('Audit2 P0-2: 全部完了の状態で「もう1つやる」を押すと、未着手の単元が選ばれる', () => {
  const miniPack = {
    packId: 'fe-sample',
    subjects: [{ id: 'A', label: '科目A' }],
    units: [
      { id: 'u1', subject: 'A', order: 1, title: '単元1' },
      { id: 'u2', subject: 'A', order: 2, title: '単元2' },
      { id: 'u3', subject: 'A', order: 3, title: '単元3' },
    ],
  };
  const unitProgress = [
    { id: 'fe-sample:u1', packId: 'fe-sample', unitId: 'u1', status: 'mastered' },
    { id: 'fe-sample:u2', packId: 'fe-sample', unitId: 'u2', status: 'learning' },
  ];
  const allDoneNextAction = { primary: null, swapCandidates: [], allDone: true };
  const target = pickMoreActionTarget({ nextAction: allDoneNextAction, pack: miniPack, unitProgress });
  assert.equal(target.ref.type, 'unit');
  assert.equal(target.ref.id, 'u3');
});

test('Audit2 P0-2: units[0] が完了済みなら、「もう1つやる」で units[0] は選ばれない', () => {
  const miniPack = {
    packId: 'fe-sample',
    subjects: [{ id: 'A', label: '科目A' }],
    units: [
      { id: 'u1', subject: 'A', order: 1, title: '単元1' },
      { id: 'u2', subject: 'A', order: 2, title: '単元2' },
    ],
  };
  const unitProgress = [
    { id: 'fe-sample:u1', packId: 'fe-sample', unitId: 'u1', status: 'mastered' },
  ];
  // Case A: no swapCandidates -> picks u2 (not u1)
  const t1 = pickMoreActionTarget({
    nextAction: { primary: null, swapCandidates: [], allDone: true },
    pack: miniPack,
    unitProgress,
  });
  assert.notEqual(t1.ref.id, 'u1');
  assert.equal(t1.ref.id, 'u2');

  // Case B: swapCandidates present -> prefers swapCandidates[0]
  const t2 = pickMoreActionTarget({
    nextAction: {
      primary: null,
      swapCandidates: [
        {
          trackId: 'exam',
          ref: { type: 'unit', id: 'u2', packId: 'fe-sample', title: '単元2' },
          position: 'p.10',
        },
      ],
      allDone: true,
    },
    pack: miniPack,
    unitProgress,
  });
  assert.equal(t2.ref.id, 'u2');
  assert.equal(t2.prevPosition, 'p.10');
});
