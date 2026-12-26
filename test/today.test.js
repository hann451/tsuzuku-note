import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMapTabLabel } from '../src/content/loader.js';
import {
  computeResumeCard,
  computeTodayList,
  computeUrgentDeadlineOverflow,
} from '../src/domain/today.js';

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
