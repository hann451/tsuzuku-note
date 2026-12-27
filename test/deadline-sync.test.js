import test from 'node:test';
import assert from 'node:assert/strict';
import { formatLocalISO } from '../src/domain/daykey.js';
import {
  AUTO_SYNC_VISIBLE_INTERVAL_MS,
  STALE_DATA_WARN_MS,
  deriveDueOn,
  externalIdToTaskId,
  fetchDeadlines,
  formatDueTimeForTask,
  isSyncPayloadStale,
  normalizeSyncUrl,
  planDeadlineMerge,
  runDeadlineSync,
  shouldAutoSyncOnVisible,
  validatePayload,
} from '../src/domain/deadline-sync.js';
import { validateExportPayload } from '../src/domain/export.js';
import { createMemoryStore } from './helpers/memory-storage.js';

const SAMPLE_SYNC_URL = 'https://sync.example.test/webclass/deadlines.json';
const NOW_ISO = '2027-01-05T12:00:00+09:00';
const NOW_MS = Date.parse(NOW_ISO);

function makeItem(overrides = {}) {
  return {
    externalId: 'webclass:course-101:item-001',
    courseName: 'サンプル情報理論',
    title: '第3回レポート（架空）',
    kind: 'report',
    dueAt: '2027-01-08T23:59:00+09:00',
    availableFrom: '2027-01-01T09:00:00+09:00',
    status: 'not_submitted',
    submitted: false,
    submittedAt: null,
    url: 'https://lms.example.test/webclass/course-101/item-001',
    ...overrides,
  };
}

function makePayload(overrides = {}) {
  return {
    schemaVersion: 1,
    generatedAt: '2027-01-05T11:50:00+09:00',
    authStatus: 'ok',
    items: [makeItem()],
    ...overrides,
  };
}

function makeOkFetch(jsonOrFn, status = 200) {
  let calls = 0;
  const seenOpts = [];
  const fetchImpl = async (url, opts) => {
    calls += 1;
    seenOpts.push({ url, opts });
    const bodyObj = typeof jsonOrFn === 'function' ? jsonOrFn(calls, url, opts) : jsonOrFn;
    const textBody = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
    return {
      ok: status >= 200 && status < 300,
      status,
      async text() {
        return textBody;
      },
    };
  };
  return {
    fetchImpl,
    getCalls: () => calls,
    getSeenOpts: () => seenOpts,
  };
}

test('U-01: normalizeSyncUrl allows https:// only and rejects http:, javascript:, obsidian:, blank', () => {
  assert.equal(normalizeSyncUrl(`  ${SAMPLE_SYNC_URL}  `), SAMPLE_SYNC_URL);
  assert.equal(normalizeSyncUrl(''), null);
  assert.equal(normalizeSyncUrl('   '), null);
  assert.equal(normalizeSyncUrl(null), null);
  assert.equal(normalizeSyncUrl('http://sync.example.test/deadlines.json'), null);
  assert.equal(normalizeSyncUrl('javascript:alert(1)'), null);
  assert.equal(normalizeSyncUrl('obsidian://open?file=test'), null);
});

test('V-01: validatePayload rejects unsupported schemaVersion, missing schemaVersion, non-array items, >2000 items without writing tasks', async () => {
  assert.equal(validatePayload(null).code, 'bad_schema');
  assert.equal(validatePayload([]).code, 'bad_schema');
  assert.equal(validatePayload({ schemaVersion: 2, items: [] }).code, 'unsupported_version');
  assert.equal(validatePayload({ schemaVersion: 0, items: [] }).code, 'bad_schema');
  assert.equal(validatePayload({ items: [] }).code, 'bad_schema');
  assert.equal(validatePayload({ schemaVersion: 1, items: 'not-array' }).code, 'bad_schema');
  assert.equal(
    validatePayload({ schemaVersion: 1, items: new Array(2001).fill(makeItem()) }).code,
    'bad_schema'
  );

  const { store } = createMemoryStore();
  await store.init();
  await store.putSettings({ deadlineSync: { url: SAMPLE_SYNC_URL } });

  const { fetchImpl } = makeOkFetch({ schemaVersion: 2, items: [] });
  const res = await runDeadlineSync({ store, fetchImpl, now: () => NOW_MS });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'unsupported_version');
  assert.equal((await store.list('tasks')).length, 0);
  assert.equal((await store.getMeta()).deadlineSync.lastResult, 'unsupported_version');
});

test('V-02: validatePayload drops only invalid items, counts invalid, trims/caps title, and nulls unsafe url', () => {
  const longTitle = 'あ'.repeat(250);
  const res = validatePayload({
    schemaVersion: 1,
    generatedAt: '2027-01-05T11:50:00+09:00',
    authStatus: 'weird_value',
    items: [
      makeItem({ externalId: 'bad-id' }), // invalid externalId
      makeItem({ externalId: 'webclass:c1:i2', title: '   ' }), // empty title
      makeItem({ externalId: 'webclass:c1:i3', kind: 'unknown_kind' }), // bad kind
      makeItem({ externalId: 'webclass:c1:i4', status: undefined, submitted: 'yes' }), // bad submitted
      makeItem({
        externalId: 'webclass:c1:i5',
        title: `  ${longTitle}  `,
        url: 'javascript:alert(1)',
        status: 'resubmission_required',
      }),
    ],
  });

  assert.equal(res.ok, true);
  assert.equal(res.payload.authStatus, 'unknown');
  assert.equal(res.invalid, 4);
  assert.equal(res.payload.items.length, 1);
  assert.equal(res.payload.items[0].title.length, 200);
  assert.equal(res.payload.items[0].url, null);
  assert.equal(res.payload.items[0].remoteStatus, 'resubmission_required');
  assert.equal(res.payload.items[0].submitted, false);
});

test('D-01: deriveDueOn & formatDueTimeForTask handle +09:00, local 00:00 shift, null, and offset-less JST (TZ-safe)', () => {
  assert.equal(deriveDueOn('2027-01-08T23:59:00+09:00'), '2027-01-08');
  assert.equal(deriveDueOn('2027-01-08T23:59:00'), '2027-01-08');
  assert.equal(deriveDueOn(null), null);
  assert.equal(deriveDueOn('not-a-date'), null);

  // Local midnight exact -> shifts to previous calendar day regardless of TZ
  const localMidnight = formatLocalISO(new Date(2027, 0, 9, 0, 0, 0, 0));
  assert.equal(deriveDueOn(localMidnight), '2027-01-08');
  assert.equal(formatDueTimeForTask(localMidnight, '2027-01-08'), '24:00');
  assert.equal(formatDueTimeForTask(localMidnight, '2027-01-10'), null);

  // Local non-midnight timestamp matches HH:MM when dueOn matches
  const localEvening = formatLocalISO(new Date(2027, 0, 8, 23, 59, 0, 0));
  assert.equal(deriveDueOn(localEvening), '2027-01-08');
  assert.equal(formatDueTimeForTask(localEvening, '2027-01-08'), '23:59');
  assert.equal(formatDueTimeForTask(localEvening, '2027-01-09'), null);
});

test('M-01 & M-02: imports only report/test with deterministic ID and is strictly idempotent on 2nd sync', async () => {
  const { store } = createMemoryStore();
  await store.init();
  await store.putSettings({ deadlineSync: { url: SAMPLE_SYNC_URL } });

  const payload1 = makePayload({
    items: [
      makeItem({ externalId: 'webclass:c1:r1', kind: 'report', title: '課題レポート1' }),
      makeItem({ externalId: 'webclass:c1:t1', kind: 'test', title: '小テスト1', status: 'unverified_exam', submitted: null }),
      makeItem({ externalId: 'webclass:c1:m1', kind: 'material', title: '配布資料1' }),
      makeItem({ externalId: 'webclass:c1:n1', kind: 'notice', title: 'お知らせ1' }),
    ],
  });

  const f1 = makeOkFetch(payload1);
  const res1 = await runDeadlineSync({ store, fetchImpl: f1.fetchImpl, now: () => NOW_MS });
  assert.equal(res1.ok, true);
  assert.equal(res1.changed, true);
  assert.equal(res1.stats.added, 2);

  const tasks1 = await store.list('tasks');
  assert.equal(tasks1.length, 2);
  const reportTask = tasks1.find((tk) => tk.externalId === 'webclass:c1:r1');
  const testTask = tasks1.find((tk) => tk.externalId === 'webclass:c1:t1');
  assert.equal(reportTask.id, externalIdToTaskId('webclass:c1:r1'));
  assert.match(reportTask.id, /^t_wc_[0-9a-f]{16}$/);
  assert.equal(reportTask.trackId, 'assignment');
  assert.equal(reportTask.demo, undefined);
  assert.equal(testTask.sync.remoteStatus, 'unverified_exam');

  const updatedAtBefore = reportTask.updatedAt;

  // M-02: 2nd sync with newer generatedAt but identical item content -> 0 writes, updatedAt unchanged
  const payload2 = makePayload({
    generatedAt: '2027-01-05T13:00:00+09:00',
    items: payload1.items,
  });
  const f2 = makeOkFetch(payload2);
  const res2 = await runDeadlineSync({
    store,
    fetchImpl: f2.fetchImpl,
    now: () => NOW_MS + 3600_000,
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.changed, false);
  assert.equal(res2.stats.added, 0);
  assert.equal(res2.stats.updated, 0);

  const reportAfter = await store.get('tasks', reportTask.id);
  assert.equal(reportAfter.updatedAt, updatedAtBefore);
});

test('M-03, M-04, M-05: follows unedited remote changes while preserving user edits (title, dueOn, estimateMin, nextStep, obsidian)', async () => {
  const { store } = createMemoryStore();
  await store.init();
  await store.putSettings({ deadlineSync: { url: SAMPLE_SYNC_URL } });

  const initial = makePayload({
    items: [
      makeItem({ externalId: 'webclass:c1:a', title: '元のタイトルA', dueAt: '2027-01-08T23:59:00+09:00' }),
      makeItem({ externalId: 'webclass:c1:b', title: '元のタイトルB', dueAt: '2027-01-09T23:59:00+09:00' }),
    ],
  });
  await runDeadlineSync({ store, fetchImpl: makeOkFetch(initial).fetchImpl, now: () => NOW_MS });

  const idA = externalIdToTaskId('webclass:c1:a');
  const idB = externalIdToTaskId('webclass:c1:b');

  // User edits task B (title, dueOn, estimateMin, nextStep, obsidian)
  const taskB = await store.get('tasks', idB);
  await store.put('tasks', {
    ...taskB,
    title: '自分で書き換えたB',
    dueOn: '2027-01-07',
    estimateMin: 90,
    nextStep: '序論を書く',
    links: { ...(taskB.links || {}), obsidian: 'obsidian://open?vault=Study&file=B' },
    updatedAt: formatLocalISO(new Date(NOW_MS + 10_000)),
  });

  // Remote changes both A and B
  const updated = makePayload({
    generatedAt: '2027-01-05T13:00:00+09:00',
    items: [
      makeItem({ externalId: 'webclass:c1:a', title: '更新されたA', dueAt: '2027-01-12T23:59:00+09:00' }),
      makeItem({ externalId: 'webclass:c1:b', title: 'リモート変更B', dueAt: '2027-01-15T23:59:00+09:00' }),
    ],
  });
  const res = await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch(updated).fetchImpl,
    now: () => NOW_MS + 60_000,
  });
  assert.equal(res.ok, true);
  assert.equal(res.changed, true);

  // M-03: Task A followed remote
  const afterA = await store.get('tasks', idA);
  assert.equal(afterA.title, '更新されたA');
  assert.equal(afterA.dueOn, '2027-01-12');
  assert.equal(afterA.dueAt, '2027-01-12T23:59:00+09:00');

  // M-04 & M-05: Task B kept user title, dueOn, estimateMin, nextStep, obsidian; dueAt & remote snapshot updated
  const afterB = await store.get('tasks', idB);
  assert.equal(afterB.title, '自分で書き換えたB');
  assert.equal(afterB.dueOn, '2027-01-07');
  assert.equal(afterB.dueAt, '2027-01-15T23:59:00+09:00');
  assert.equal(afterB.sync.remote.title, 'リモート変更B');
  assert.equal(afterB.sync.remote.dueOn, '2027-01-15');
  assert.equal(afterB.estimateMin, 90);
  assert.equal(afterB.nextStep, '序論を書く');
  assert.equal(afterB.links.obsidian, 'obsidian://open?vault=Study&file=B');
});

test('S-01..S-06 + status spec: submitted_confirmed, not_submitted, resubmission_required, unverified_exam, unknown transitions', async () => {
  const { store } = createMemoryStore();
  await store.init();
  await store.putSettings({ deadlineSync: { url: SAMPLE_SYNC_URL } });

  const idSub = externalIdToTaskId('webclass:c1:sub');
  const idResub = externalIdToTaskId('webclass:c1:resub');
  const idManual = externalIdToTaskId('webclass:c1:manual');
  const idReopenByUser = externalIdToTaskId('webclass:c1:reopen');
  const idExam = externalIdToTaskId('webclass:c1:exam');
  const idUnknown = externalIdToTaskId('webclass:c1:unk');

  // Round 1: initial open items
  await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch(
      makePayload({
        generatedAt: '2027-01-05T10:00:00+09:00',
        items: [
          makeItem({ externalId: 'webclass:c1:sub', status: 'not_submitted', submitted: false }),
          makeItem({ externalId: 'webclass:c1:resub', status: 'not_submitted', submitted: false }),
          makeItem({ externalId: 'webclass:c1:manual', status: 'not_submitted', submitted: false }),
          makeItem({ externalId: 'webclass:c1:reopen', status: 'not_submitted', submitted: false }),
          makeItem({
            externalId: 'webclass:c1:exam',
            kind: 'test',
            status: 'unverified_exam',
            submitted: null,
          }),
          makeItem({
            externalId: 'webclass:c1:unk',
            status: 'unknown',
            submitted: null,
          }),
        ],
      })
    ).fetchImpl,
    now: () => NOW_MS,
  });

  // User manually completes `manual`, `exam`, and `unk`
  const manualDoneIso = formatLocalISO(new Date(NOW_MS + 5_000));
  for (const id of [idManual, idExam, idUnknown]) {
    const cur = await store.get('tasks', id);
    await store.put('tasks', { ...cur, status: 'done', doneAt: manualDoneIso, updatedAt: manualDoneIso });
  }

  // Round 2:
  // - `sub` & `reopen`: not_submitted -> submitted_confirmed (auto-complete)
  // - `resub`: not_submitted -> resubmission_required (stays open, badge status stored)
  // - `manual`: not_submitted -> submitted_confirmed (already manually done -> keep manual doneAt, appliedDoneAt stays null)
  // - `exam`: stays unverified_exam (manual done respected)
  // - `unk`: stays unknown (manual done respected)
  const submittedIso = '2027-01-05T12:30:00+09:00';
  const r2 = await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch(
      makePayload({
        generatedAt: '2027-01-05T12:35:00+09:00',
        items: [
          makeItem({
            externalId: 'webclass:c1:sub',
            status: 'submitted_confirmed',
            submitted: true,
            submittedAt: submittedIso,
          }),
          makeItem({
            externalId: 'webclass:c1:resub',
            status: 'resubmission_required',
            submitted: false,
          }),
          makeItem({
            externalId: 'webclass:c1:manual',
            status: 'submitted_confirmed',
            submitted: true,
            submittedAt: submittedIso,
          }),
          makeItem({
            externalId: 'webclass:c1:reopen',
            status: 'submitted_confirmed',
            submitted: true,
            submittedAt: null,
          }),
          makeItem({
            externalId: 'webclass:c1:exam',
            kind: 'test',
            status: 'unverified_exam',
            submitted: null,
          }),
          makeItem({
            externalId: 'webclass:c1:unk',
            status: 'unknown',
            submitted: null,
          }),
        ],
      })
    ).fetchImpl,
    now: () => NOW_MS + 60_000,
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.stats.completed, 2);

  const sub2 = await store.get('tasks', idSub);
  assert.equal(sub2.status, 'done');
  assert.equal(Date.parse(sub2.doneAt), Date.parse(submittedIso));
  assert.equal(sub2.sync.appliedDoneAt, sub2.doneAt);

  const resub2 = await store.get('tasks', idResub);
  assert.equal(resub2.status, 'open');
  assert.equal(resub2.sync.remoteStatus, 'resubmission_required');

  const manual2 = await store.get('tasks', idManual);
  assert.equal(manual2.status, 'done');
  assert.equal(manual2.doneAt, manualDoneIso);
  assert.equal(manual2.sync.appliedDoneAt, null);

  const exam2 = await store.get('tasks', idExam);
  assert.equal(exam2.status, 'done');
  assert.equal(exam2.doneAt, manualDoneIso);
  assert.equal(exam2.sync.remoteStatus, 'unverified_exam');

  const unk2 = await store.get('tasks', idUnknown);
  assert.equal(unk2.status, 'done');
  assert.equal(unk2.doneAt, manualDoneIso);

  // S-06: User manually reopens `reopen`
  const reopenCur = await store.get('tasks', idReopenByUser);
  await store.put('tasks', {
    ...reopenCur,
    status: 'open',
    doneAt: null,
    updatedAt: formatLocalISO(new Date(NOW_MS + 90_000)),
  });

  // Round 3:
  // - `sub`: submitted_confirmed -> resubmission_required (auto-done reopens! S-05)
  // - `manual`: submitted_confirmed -> not_submitted (manual done NOT reopened! S-04)
  // - `reopen`: still submitted_confirmed (stays open because no transition! S-06)
  // - `resub`: resubmission_required -> unknown (status unchanged, remote.submitted stays false! S-02)
  const r3 = await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch(
      makePayload({
        generatedAt: '2027-01-05T14:00:00+09:00',
        items: [
          makeItem({
            externalId: 'webclass:c1:sub',
            status: 'resubmission_required',
            submitted: false,
          }),
          makeItem({
            externalId: 'webclass:c1:resub',
            status: 'unknown',
            submitted: null,
          }),
          makeItem({
            externalId: 'webclass:c1:manual',
            status: 'not_submitted',
            submitted: false,
          }),
          makeItem({
            externalId: 'webclass:c1:reopen',
            status: 'submitted_confirmed',
            submitted: true,
          }),
          makeItem({
            externalId: 'webclass:c1:exam',
            kind: 'test',
            status: 'unverified_exam',
            submitted: null,
          }),
          makeItem({
            externalId: 'webclass:c1:unk',
            status: 'unknown',
            submitted: null,
          }),
        ],
      })
    ).fetchImpl,
    now: () => NOW_MS + 120_000,
  });
  assert.equal(r3.ok, true);
  assert.equal(r3.stats.reopened, 1);

  const sub3 = await store.get('tasks', idSub);
  assert.equal(sub3.status, 'open');
  assert.equal(sub3.doneAt, null);
  assert.equal(sub3.sync.appliedDoneAt, null);
  assert.equal(sub3.sync.remoteStatus, 'resubmission_required');

  const manual3 = await store.get('tasks', idManual);
  assert.equal(manual3.status, 'done');
  assert.equal(manual3.doneAt, manualDoneIso);

  const reopen3 = await store.get('tasks', idReopenByUser);
  assert.equal(reopen3.status, 'open');

  const resub3 = await store.get('tasks', idResub);
  assert.equal(resub3.status, 'open');
  assert.equal(resub3.sync.remote.submitted, false);
});

test('Legacy payload without item.status falls back cleanly to item.submitted', () => {
  const v = validatePayload({
    schemaVersion: 1,
    generatedAt: '2027-01-05T11:50:00+09:00',
    authStatus: 'ok',
    items: [
      {
        externalId: 'webclass:c1:l1',
        title: '旧契約レポート',
        kind: 'report',
        dueAt: '2027-01-08T23:59:00+09:00',
        submitted: false,
        submittedAt: null,
        url: 'https://lms.example.test/1',
      },
      {
        externalId: 'webclass:c1:l2',
        title: '旧契約テスト',
        kind: 'test',
        dueAt: '2027-01-09T23:59:00+09:00',
        submitted: null,
        submittedAt: null,
        url: null,
      },
    ],
  });
  assert.equal(v.ok, true);
  assert.equal(v.payload.items[0].remoteStatus, 'not_submitted');
  assert.equal(v.payload.items[0].submitted, false);
  assert.equal(v.payload.items[1].remoteStatus, 'unknown');
  assert.equal(v.payload.items[1].submitted, null);
});

test('C-01 & X-01: skips initial submitted/old (>14d) items, still updates existing old items, and never resurrects deleted tombstones', async () => {
  const { store } = createMemoryStore();
  await store.init();
  await store.putSettings({ deadlineSync: { url: SAMPLE_SYNC_URL } });

  // Pre-seed an existing linked task whose dueAt is 30 days old, plus a deleted tombstone task
  const existingOldId = externalIdToTaskId('webclass:c1:old-linked');
  const deletedId = externalIdToTaskId('webclass:c1:deleted-one');

  await store.put('tasks', {
    id: existingOldId,
    trackId: 'assignment',
    title: '古い既登録課題',
    dueOn: '2026-12-01',
    dueAt: '2026-12-01T23:59:00+09:00',
    externalId: 'webclass:c1:old-linked',
    status: 'open',
    doneAt: null,
    links: { obsidian: null, external: null },
    sync: {
      source: 'webclass',
      kind: 'report',
      courseName: 'サンプル科目',
      remoteStatus: 'not_submitted',
      remote: { title: '古い既登録課題', dueOn: '2026-12-01', submitted: false, submittedAt: null },
      appliedDoneAt: null,
      missingSince: null,
    },
  });

  await store.put('tasks', {
    id: deletedId,
    trackId: 'assignment',
    title: '削除済み課題',
    dueOn: '2027-01-08',
    externalId: 'webclass:c1:deleted-one',
    status: 'open',
    doneAt: null,
  });
  await store.remove('tasks', deletedId);

  const payload = makePayload({
    items: [
      makeItem({ externalId: 'webclass:c1:already-done', status: 'submitted_confirmed', submitted: true }),
      makeItem({ externalId: 'webclass:c1:too-old', dueAt: '2026-12-01T23:59:00+09:00', status: 'not_submitted' }),
      makeItem({
        externalId: 'webclass:c1:old-linked',
        title: '古い既登録課題（更新後）',
        dueAt: '2026-12-01T23:59:00+09:00',
        status: 'submitted_confirmed',
        submitted: true,
      }),
      makeItem({ externalId: 'webclass:c1:deleted-one', title: '蘇ってはいけない', status: 'not_submitted' }),
    ],
  });

  const res = await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch(payload).fetchImpl,
    now: () => NOW_MS,
  });
  assert.equal(res.ok, true);
  assert.equal(res.stats.added, 0);
  assert.equal(res.stats.completed, 1);
  assert.equal(res.stats.skippedDeleted, 1);

  assert.equal(await store.get('tasks', externalIdToTaskId('webclass:c1:already-done')), null);
  assert.equal(await store.get('tasks', externalIdToTaskId('webclass:c1:too-old')), null);
  assert.equal(await store.get('tasks', deletedId), null);

  const updatedOld = await store.get('tasks', existingOldId);
  assert.equal(updatedOld.title, '古い既登録課題（更新後）');
  assert.equal(updatedOld.status, 'done');
});

test('G-01, G-02, G-03: missing item flagging respects authStatus=ok and empty-fetch guard, clears when reappearing', async () => {
  const { store } = createMemoryStore();
  await store.init();
  await store.putSettings({ deadlineSync: { url: SAMPLE_SYNC_URL } });

  const item1 = makeItem({ externalId: 'webclass:c1:i1', title: '課題1' });
  const item2 = makeItem({ externalId: 'webclass:c1:i2', title: '課題2' });
  const item3 = makeItem({ externalId: 'webclass:c1:i3', title: '課題3' });

  await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch(makePayload({ generatedAt: '2027-01-05T10:00:00+09:00', items: [item1, item2, item3] })).fetchImpl,
    now: () => NOW_MS,
  });

  // G-02: authStatus === 'expired' -> missingSince NOT set even if items missing
  const rExp = await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch(
      makePayload({ generatedAt: '2027-01-05T11:00:00+09:00', authStatus: 'expired', items: [item1] })
    ).fetchImpl,
    now: () => NOW_MS + 10_000,
  });
  assert.equal(rExp.code, 'auth_expired');
  assert.equal((await store.get('tasks', externalIdToTaskId('webclass:c1:i2'))).sync.missingSince, null);

  // G-03: authStatus === 'ok' with 0 report/test while >=3 linked open tasks -> guard prevents missingSince
  const rEmpty = await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch(
      makePayload({ generatedAt: '2027-01-05T11:30:00+09:00', authStatus: 'ok', items: [] })
    ).fetchImpl,
    now: () => NOW_MS + 20_000,
  });
  assert.equal(rEmpty.stats.missing, 0);
  assert.equal((await store.get('tasks', externalIdToTaskId('webclass:c1:i2'))).sync.missingSince, null);

  // G-01: authStatus === 'ok' with 2 items -> missing 3rd gets missingSince (not deleted, not completed)
  const rMiss = await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch(
      makePayload({ generatedAt: '2027-01-05T12:00:00+09:00', authStatus: 'ok', items: [item1, item2] })
    ).fetchImpl,
    now: () => NOW_MS + 30_000,
  });
  assert.equal(rMiss.stats.missing, 1);
  const missingTask = await store.get('tasks', externalIdToTaskId('webclass:c1:i3'));
  assert.equal(missingTask.status, 'open');
  assert.equal(missingTask.deletedAt, null);
  assert.equal(missingTask.sync.missingSince, '2027-01-05T12:00:00+09:00');

  // Reappears -> missingSince cleared back to null
  await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch(
      makePayload({ generatedAt: '2027-01-05T12:30:00+09:00', authStatus: 'ok', items: [item1, item2, item3] })
    ).fetchImpl,
    now: () => NOW_MS + 40_000,
  });
  const backTask = await store.get('tasks', externalIdToTaskId('webclass:c1:i3'));
  assert.equal(backTask.sync.missingSince, null);
});

test('R-01..R-05: fetch failures preserve previous tasks & lastSuccessAt, stale skipped, concurrency deduped, unset URL skipped, simple CORS options', async () => {
  const { store } = createMemoryStore();
  await store.init();

  // R-04: URL unset -> skips without calling fetch or writing meta.deadlineSync
  let calledWhenUnset = 0;
  const rUnset = await runDeadlineSync({
    store,
    fetchImpl: async () => {
      calledWhenUnset += 1;
      throw new Error('should not call');
    },
  });
  assert.equal(rUnset.skipped, 'no_url');
  assert.equal(calledWhenUnset, 0);
  assert.equal((await store.getMeta()).deadlineSync, undefined);

  // Set URL and do an initial successful sync
  await store.putSettings({ deadlineSync: { url: SAMPLE_SYNC_URL } });
  const fInit = makeOkFetch(makePayload({ generatedAt: '2027-01-05T12:00:00+09:00' }));
  const rInit = await runDeadlineSync({ store, fetchImpl: fInit.fetchImpl, now: () => NOW_MS });
  assert.equal(rInit.ok, true);

  // R-05: verify fetch options have NO custom headers, credentials:'omit', cache:'no-store', mode:'cors'
  const opt = fInit.getSeenOpts()[0].opts;
  assert.equal(opt.method, 'GET');
  assert.equal(opt.mode, 'cors');
  assert.equal(opt.credentials, 'omit');
  assert.equal(opt.cache, 'no-store');
  assert.equal('headers' in opt, false);

  const tasksAfterInit = await store.list('tasks');
  const prevSuccessAt = (await store.getMeta()).deadlineSync.lastSuccessAt;
  assert.ok(prevSuccessAt);

  // R-01a: TypeError -> network
  const rNet = await runDeadlineSync({
    store,
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
    now: () => NOW_MS + 10_000,
  });
  assert.equal(rNet.ok, false);
  assert.equal(rNet.code, 'network');
  assert.deepEqual(await store.list('tasks'), tasksAfterInit);
  assert.equal((await store.getMeta()).deadlineSync.lastResult, 'network');
  assert.equal((await store.getMeta()).deadlineSync.lastSuccessAt, prevSuccessAt);

  // R-01b: HTTP 500 -> http
  const rHttp = await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch('Internal Error', 500).fetchImpl,
    now: () => NOW_MS + 20_000,
  });
  assert.equal(rHttp.ok, false);
  assert.equal(rHttp.code, 'http');
  assert.equal(rHttp.httpStatus, 500);
  assert.deepEqual(await store.list('tasks'), tasksAfterInit);
  assert.equal((await store.getMeta()).deadlineSync.lastSuccessAt, prevSuccessAt);

  // R-01c: Timeout -> timeout
  const rTimeout = await runDeadlineSync({
    store,
    timeoutMs: 25,
    fetchImpl: (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
    now: () => NOW_MS + 30_000,
  });
  assert.equal(rTimeout.ok, false);
  assert.equal(rTimeout.code, 'timeout');
  assert.deepEqual(await store.list('tasks'), tasksAfterInit);
  assert.equal((await store.getMeta()).deadlineSync.lastSuccessAt, prevSuccessAt);

  // R-01d: Invalid JSON -> bad_json
  const rBadJson = await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch('{broken').fetchImpl,
    now: () => NOW_MS + 40_000,
  });
  assert.equal(rBadJson.ok, false);
  assert.equal(rBadJson.code, 'bad_json');
  assert.deepEqual(await store.list('tasks'), tasksAfterInit);

  // R-01e: Body > 1MB -> bad_json
  const hugeBody = JSON.stringify(makePayload({ items: [makeItem({ title: 'x'.repeat(1_100_000) })] }));
  const rHuge = await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch(hugeBody).fetchImpl,
    now: () => NOW_MS + 50_000,
  });
  assert.equal(rHuge.ok, false);
  assert.equal(rHuge.code, 'bad_json');
  assert.deepEqual(await store.list('tasks'), tasksAfterInit);

  // R-02: Older generatedAt -> stale, no writes
  const rStale = await runDeadlineSync({
    store,
    fetchImpl: makeOkFetch(
      makePayload({
        generatedAt: '2027-01-05T11:00:00+09:00',
        items: [makeItem({ title: '巻き戻ったタイトル' })],
      })
    ).fetchImpl,
    now: () => NOW_MS + 60_000,
  });
  assert.equal(rStale.ok, false);
  assert.equal(rStale.code, 'stale');
  assert.deepEqual(await store.list('tasks'), tasksAfterInit);

  // R-03: Concurrent calls trigger only 1 fetch
  let concurrentFetches = 0;
  const slowFetch = async () => {
    concurrentFetches += 1;
    await new Promise((r) => setTimeout(r, 30));
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify(makePayload({ generatedAt: '2027-01-05T12:10:00+09:00' }));
      },
    };
  };
  const [c1, c2] = await Promise.all([
    runDeadlineSync({ store, fetchImpl: slowFetch, now: () => NOW_MS + 70_000 }),
    runDeadlineSync({ store, fetchImpl: slowFetch, now: () => NOW_MS + 70_000 }),
  ]);
  assert.equal(concurrentFetches, 1);
  assert.equal(c1.ok, true);
  assert.equal(c2.ok, true);
});

test('E-01 & P-01: export/import roundtrip keeps deterministic IDs without duplicates, sanitizes sync URL, and plan-style save preserves sync fields', async () => {
  const { store: storeA } = createMemoryStore();
  const { store: storeB } = createMemoryStore();
  await storeA.init();
  await storeB.init();

  await storeA.putSettings({ deadlineSync: { url: SAMPLE_SYNC_URL } });
  await storeB.putSettings({ deadlineSync: { url: SAMPLE_SYNC_URL } });

  const payload = makePayload({
    items: [
      makeItem({
        externalId: 'webclass:c1:sync-roundtrip',
        status: 'resubmission_required',
        submitted: false,
      }),
    ],
  });

  // Both devices sync independently, then A exports and B merge-imports
  await runDeadlineSync({ store: storeA, fetchImpl: makeOkFetch(payload).fetchImpl, now: () => NOW_MS });
  await runDeadlineSync({ store: storeB, fetchImpl: makeOkFetch(payload).fetchImpl, now: () => NOW_MS + 5_000 });

  const exported = await storeA.exportAll();
  assert.doesNotThrow(() => validateExportPayload(exported));
  await storeB.importAll(exported, 'merge');

  const tasksB = await storeB.list('tasks');
  assert.equal(tasksB.length, 1);
  assert.equal(tasksB[0].externalId, 'webclass:c1:sync-roundtrip');
  assert.equal(tasksB[0].dueAt, '2027-01-08T23:59:00+09:00');
  assert.equal(tasksB[0].sync.remoteStatus, 'resubmission_required');
  assert.equal((await storeB.getSettings()).deadlineSync.url, SAMPLE_SYNC_URL);

  // Re-sync after merge still yields 0 duplicates and 0 changes
  const resAfterMerge = await runDeadlineSync({
    store: storeB,
    fetchImpl: makeOkFetch(payload).fetchImpl,
    now: () => NOW_MS + 10_000,
  });
  assert.equal(resAfterMerge.changed, false);
  assert.equal((await storeB.list('tasks')).length, 1);

  // Disallowed deadlineSync.url in imported backup is stripped
  const tampered = structuredClone(exported);
  tampered.settings.deadlineSync = { url: 'http://insecure.example.test/deadlines.json' };
  tampered.settings.updatedAt = formatLocalISO(new Date(NOW_MS + 60_000));
  await storeB.importAll(tampered, 'merge');
  assert.equal((await storeB.getSettings()).deadlineSync.url, null);

  // P-01: plan.js-style save `{ ...task, demo: false, title, dueOn, updatedAt }` preserves externalId, dueAt, sync
  const cur = (await storeB.list('tasks'))[0];
  await storeB.put('tasks', {
    ...cur,
    demo: false,
    title: '予定画面で編集したタイトル',
    dueOn: '2027-01-07',
    updatedAt: formatLocalISO(new Date(NOW_MS + 70_000)),
  });
  const afterPlanSave = await storeB.get('tasks', cur.id);
  assert.equal(afterPlanSave.externalId, 'webclass:c1:sync-roundtrip');
  assert.equal(afterPlanSave.dueAt, '2027-01-08T23:59:00+09:00');
  assert.equal(afterPlanSave.sync.remoteStatus, 'resubmission_required');
  assert.equal(afterPlanSave.sync.source, 'webclass');
});

test('Auto-sync visibility interval (30m) and stale payload check (24h)', () => {
  assert.equal(shouldAutoSyncOnVisible(null, NOW_MS), true);
  assert.equal(
    shouldAutoSyncOnVisible(
      { lastAttemptAt: formatLocalISO(new Date(NOW_MS - AUTO_SYNC_VISIBLE_INTERVAL_MS + 1000)) },
      NOW_MS
    ),
    false
  );
  assert.equal(
    shouldAutoSyncOnVisible(
      { lastAttemptAt: formatLocalISO(new Date(NOW_MS - AUTO_SYNC_VISIBLE_INTERVAL_MS)) },
      NOW_MS
    ),
    true
  );

  assert.equal(isSyncPayloadStale(null, NOW_MS), false);
  assert.equal(
    isSyncPayloadStale(
      { lastGeneratedAt: formatLocalISO(new Date(NOW_MS - STALE_DATA_WARN_MS + 1000)) },
      NOW_MS
    ),
    false
  );
  assert.equal(
    isSyncPayloadStale(
      { lastGeneratedAt: formatLocalISO(new Date(NOW_MS - STALE_DATA_WARN_MS)) },
      NOW_MS
    ),
    true
  );
});

test('fetchDeadlines handles missing fetch implementation gracefully', async () => {
  const res = await fetchDeadlines(SAMPLE_SYNC_URL, { fetchImpl: null });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'network');
});

test('planDeadlineMerge ignores duplicate externalId entries in the same payload', () => {
  const { upserts, stats } = planDeadlineMerge(
    [],
    {
      schemaVersion: 1,
      generatedAt: '2027-01-05T12:00:00+09:00',
      authStatus: 'ok',
      items: [
        { ...makeItem(), remoteStatus: 'not_submitted', submitted: false },
        { ...makeItem({ title: '重複エントリ' }), remoteStatus: 'not_submitted', submitted: false },
      ],
    },
    { nowMs: NOW_MS }
  );
  assert.equal(upserts.length, 1);
  assert.equal(stats.added, 1);
});
