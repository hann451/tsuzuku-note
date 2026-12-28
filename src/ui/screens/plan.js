import { sanitizeAllowedHref, sanitizeHttpsHref } from '../../content/loader.js';
import {
  diffDays,
  formatLocalISO,
  formatShortDateJa,
  getCalendarDayKey,
} from '../../domain/daykey.js';
import { formatDueTimeForTask } from '../../domain/deadline-sync.js';
import {
  computeDailyPaceMin,
  groupAssignments,
  listResearchTasks,
  normalizeObsidianInput,
} from '../../domain/plan.js';
import { computePaceForecast } from '../../domain/phase.js';
import { t } from '../../i18n/ja.js';
import { createIcon, createTrackShape } from '../icon.js';
import { createRow } from '../components/row.js';
import { createSegmented } from '../components/segmented.js';
import { openAlertDialog, openSheet } from '../components/sheet.js';
import { showToast } from '../components/toast.js';
import { openAddTaskSheet, openTodoEditSheet } from './today.js';

let activeSegment = 'assignment';
let selectedTaskId = null;

export function setPlanActiveSegment(segment) {
  if (segment === 'assignment' || segment === 'research') {
    activeSegment = segment;
    selectedTaskId = null;
  }
}

function isSplitLayout() {
  return globalThis.matchMedia?.('(min-width: 600px)')?.matches ?? false;
}

function buildAssignmentSubtitle(
  task,
  todayKey,
  { badgeTakenByResub = false, badgeTakenByDue = false } = {}
) {
  const parts = [];
  if (task.sync?.courseName) {
    parts.push(task.sync.courseName);
  }
  if (task.dueOn) {
    const diff = diffDays(todayKey, task.dueOn);
    const shortDate = formatShortDateJa(task.dueOn);
    const dueTime = formatDueTimeForTask(task.dueAt, task.dueOn);
    const dateLabel = dueTime ? `${shortDate} ${dueTime}` : shortDate;
    // UX §8 P1: When overdue or dueToday, subtitle shows date only; right badge communicates status
    if (diff < 0 && badgeTakenByResub) {
      parts.push(`${dateLabel} ${t('today.badgeOverdue')}`);
    } else if (diff === 0 && badgeTakenByResub) {
      parts.push(`${dateLabel} ${t('today.badgeDueToday')}`);
    } else if (diff <= 0) {
      parts.push(dateLabel);
    } else {
      parts.push(`${dateLabel} ${t('today.daysLeft', { days: diff })}`);
    }
  }
  const pace = computeDailyPaceMin(task.estimateMin, todayKey, task.dueOn);
  if (pace != null) {
    parts.push(t('plan.dailyPace', { minutes: pace }));
  }
  if (task.status !== 'done' && task.sync?.remoteStatus === 'unverified_exam' && badgeTakenByDue) {
    parts.push(t('sync.unverifiedExamNote'));
  }
  if (task.status !== 'done' && task.sync?.missingSince) {
    parts.push(t('sync.missingNote'));
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

function createStartTaskButton({ task, onStartSession, closeSheet = null }) {
  const startBtn = document.createElement('button');
  startBtn.type = 'button';
  startBtn.className = 'btn btn-primary btn-lg pressable';
  startBtn.textContent = t('detail.startSession');
  startBtn.addEventListener('click', () => {
    if (closeSheet) closeSheet('start');
    onStartSession({
      trackId: task.trackId,
      ref: { type: 'task', id: task.id, title: task.title },
      prevPosition: task.position || null,
    });
  });
  return startBtn;
}

function createTaskDetailContent({
  task,
  settings,
  todayKey,
  store,
  onStartSession,
  onRefresh,
  closeSheet = null,
}) {
  const form = document.createElement('form');
  form.className = 'detail-form';
  form.noValidate = true;

  // ① Pace hint banner if estimate + dueOn present
  const pace = computeDailyPaceMin(task.estimateMin, todayKey, task.dueOn);
  if (pace != null && task.status !== 'done') {
    const paceNote = document.createElement('div');
    paceNote.className = 'pace-line tabular';
    paceNote.textContent = `${formatShortDateJa(task.dueOn)} · ${t('plan.dailyPace', { minutes: pace })}`;
    form.appendChild(paceNote);
  }

  // ①-b Read-only WebClass sync notice / external link (does not affect form save fields)
  if (task.sync?.source === 'webclass') {
    const remoteStatus = task.sync.remoteStatus || null;
    const notices = [];
    if (task.status !== 'done' && remoteStatus === 'resubmission_required') {
      notices.push(t('sync.resubmissionBanner'));
    } else if (task.status !== 'done' && remoteStatus === 'unverified_exam') {
      notices.push(t('sync.unverifiedExamBanner'));
    }
    if (task.status !== 'done' && task.sync.missingSince) {
      notices.push(t('sync.missingBanner'));
    }
    const safeWebClassHref = sanitizeHttpsHref(task.links?.external);
    if (notices.length > 0 || safeWebClassHref) {
      const noteBox = document.createElement('div');
      noteBox.className = `sync-detail-note${
        task.status !== 'done' && remoteStatus === 'resubmission_required'
          ? ' sync-detail-note--danger'
          : ''
      }`;
      if (task.sync.courseName) {
        const courseEl = document.createElement('strong');
        courseEl.textContent = task.sync.courseName;
        noteBox.appendChild(courseEl);
      }
      for (const msg of notices) {
        const p = document.createElement('span');
        p.textContent = msg;
        noteBox.appendChild(p);
      }
      if (safeWebClassHref) {
        const a = document.createElement('a');
        a.className = 'session-link-btn pressable pressable-surface';
        a.href = safeWebClassHref;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.append(
          document.createTextNode(t('sync.openWebClass')),
          createIcon('arrow-up-right', { size: 16 })
        );
        noteBox.appendChild(a);
      }
      form.appendChild(noteBox);
    }
  }

  // ② Title
  const titleField = document.createElement('div');
  titleField.className = 'field';
  const titleLabel = document.createElement('label');
  titleLabel.className = 'field-label';
  titleLabel.htmlFor = `plan-title-${task.id}`;
  titleLabel.textContent = t('plan.fieldTitle');
  const titleInput = document.createElement('input');
  titleInput.id = `plan-title-${task.id}`;
  titleInput.type = 'text';
  titleInput.className = 'text-input';
  titleInput.value = task.title || '';
  const titleErr = document.createElement('p');
  titleErr.className = 'field-error';
  titleErr.hidden = true;
  titleField.append(titleLabel, titleInput, titleErr);
  form.appendChild(titleField);

  // ③ Due date + clear button
  const dueField = document.createElement('div');
  dueField.className = 'field';
  const dueLabel = document.createElement('label');
  dueLabel.className = 'field-label';
  dueLabel.htmlFor = `plan-due-${task.id}`;
  dueLabel.textContent = t('plan.fieldDueOn');
  const dueRow = document.createElement('div');
  dueRow.className = 'input-inline-row';
  const dueInput = document.createElement('input');
  dueInput.id = `plan-due-${task.id}`;
  dueInput.type = 'date';
  dueInput.className = 'text-input';
  dueInput.value = task.dueOn || '';
  const clearDueBtn = document.createElement('button');
  clearDueBtn.type = 'button';
  clearDueBtn.className = 'btn btn-secondary btn-sm pressable';
  clearDueBtn.textContent = t('plan.clearDue');
  clearDueBtn.addEventListener('click', () => {
    dueInput.value = '';
  });
  dueRow.append(dueInput, clearDueBtn);
  dueField.append(dueLabel, dueRow);
  form.appendChild(dueField);

  // ④ Estimate minutes & Next step in 2-col grid (UX §8 P3)
  const estNextGrid = document.createElement('div');
  estNextGrid.className = 'field-grid-2';

  const estField = document.createElement('div');
  estField.className = 'field';
  const estLabel = document.createElement('label');
  estLabel.className = 'field-label';
  estLabel.htmlFor = `plan-est-${task.id}`;
  estLabel.textContent = t('plan.fieldEstimate');
  const estInput = document.createElement('input');
  estInput.id = `plan-est-${task.id}`;
  estInput.type = 'number';
  estInput.inputMode = 'numeric';
  estInput.min = '5';
  estInput.max = '9999';
  estInput.className = 'text-input tabular';
  estInput.placeholder = t('taskAdd.estimatePlaceholder');
  estInput.value = task.estimateMin != null ? String(task.estimateMin) : '';
  estField.append(estLabel, estInput);

  const nextField = document.createElement('div');
  nextField.className = 'field';
  const nextLabel = document.createElement('label');
  nextLabel.className = 'field-label';
  nextLabel.htmlFor = `plan-next-${task.id}`;
  nextLabel.textContent = t('plan.fieldNextStep');
  const nextInput = document.createElement('input');
  nextInput.id = `plan-next-${task.id}`;
  nextInput.type = 'text';
  nextInput.className = 'text-input';
  nextInput.placeholder = t('taskAdd.nextStepPlaceholder');
  nextInput.value = task.nextStep || '';
  nextField.append(nextLabel, nextInput);

  estNextGrid.append(estField, nextField);
  form.appendChild(estNextGrid);

  // ⑤ Obsidian link collapsed in <details> (UX §8 P3)
  const obsDetails = document.createElement('details');
  obsDetails.className = 'collapse-details';
  if (task.links?.obsidian) {
    obsDetails.open = true;
  }
  const obsSummary = document.createElement('summary');
  obsSummary.className = 'collapse-summary pressable';
  obsSummary.textContent = t('plan.fieldObsidianToggle');
  obsDetails.appendChild(obsSummary);

  const obsField = document.createElement('div');
  obsField.className = 'field';
  const obsLabel = document.createElement('label');
  obsLabel.className = 'field-label';
  obsLabel.htmlFor = `plan-obs-${task.id}`;
  obsLabel.textContent = t('plan.fieldObsidian');
  const obsInput = document.createElement('input');
  obsInput.id = `plan-obs-${task.id}`;
  obsInput.type = 'text';
  obsInput.className = 'text-input';
  obsInput.placeholder = t('plan.fieldObsidianPlaceholder');
  obsInput.value = task.links?.obsidian || '';
  const obsHelp = document.createElement('p');
  obsHelp.className = 't-footnote';
  const vault = settings?.links?.obsidianVault;
  obsHelp.textContent = vault
    ? t('plan.fieldObsidianHelpVault', { vault })
    : t('plan.fieldObsidianHelpNoVault');
  obsField.append(obsLabel, obsInput, obsHelp);

  const safeObsidianHref = sanitizeAllowedHref(task.links?.obsidian);
  if (safeObsidianHref) {
    const openLink = document.createElement('a');
    openLink.className = 'session-link-btn pressable pressable-surface';
    openLink.href = safeObsidianHref;
    openLink.append(
      document.createTextNode(t('plan.openObsidian')),
      createIcon('arrow-up-right', { size: 16 })
    );
    obsField.appendChild(openLink);
  }
  obsDetails.appendChild(obsField);
  form.appendChild(obsDetails);

  // ⑥ Save + Toggle Done row (Save stays btn-secondary; UX §8 P4)
  const actions = document.createElement('div');
  actions.className = 'sheet-actions-col';
  actions.style.gap = '10px';

  const saveRow = document.createElement('div');
  saveRow.className = 'detail-btn-row';

  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'btn btn-secondary pressable';
  saveBtn.textContent = t('plan.saveBtn');

  const toggleDoneBtn = document.createElement('button');
  toggleDoneBtn.type = 'button';
  toggleDoneBtn.className = 'btn btn-secondary pressable';
  toggleDoneBtn.textContent = task.status === 'done' ? t('plan.markOpen') : t('plan.markDone');

  let toggling = false;
  toggleDoneBtn.addEventListener('click', async () => {
    if (toggling) return;
    toggling = true;
    toggleDoneBtn.disabled = true;
    try {
      const nowIso = formatLocalISO(new Date());
      const nextDone = task.status !== 'done';
      await store.put('tasks', {
        ...task,
        status: nextDone ? 'done' : 'open',
        doneAt: nextDone ? nowIso : null,
        updatedAt: nowIso,
      });
      if (closeSheet) closeSheet('status');
      showToast(nextDone ? t('today.toastCompleted') : t('plan.toastReopened'));
      onRefresh();
    } catch (err) {
      toggling = false;
      toggleDoneBtn.disabled = false;
      showToast(t('common.storageFullError'));
    }
  });

  saveRow.append(saveBtn, toggleDoneBtn);
  actions.appendChild(saveRow);

  // ⑦ Delete button: right-aligned danger text link (UX §8 P5)
  const delRow = document.createElement('div');
  delRow.className = 'detail-delete-row';
  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'text-link-btn text-link-btn--danger pressable';
  delBtn.textContent = t('plan.deleteBtn');
  delBtn.addEventListener('click', () => {
    openAlertDialog({
      title: t('plan.deleteConfirmTitle'),
      body: t('plan.deleteConfirmBody', { title: task.title }),
      confirmLabel: t('plan.deleteConfirmOk'),
      tone: 'danger',
      onConfirm: async () => {
        await store.remove('tasks', task.id);
        if (selectedTaskId === task.id) selectedTaskId = null;
        if (closeSheet) closeSheet('deleted');
        showToast(t('plan.toastDeleted'));
        onRefresh();
      },
    });
  });
  delRow.appendChild(delBtn);
  actions.appendChild(delRow);

  form.appendChild(actions);

  let saving = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (saving) return;
    const nextTitle = titleInput.value.trim();
    if (!nextTitle) {
      titleErr.textContent = t('taskAdd.titleRequired');
      titleErr.hidden = false;
      titleInput.focus();
      return;
    }
    saving = true;
    saveBtn.disabled = true;

    const estVal = parseInt(estInput.value, 10);
    const obsUri = normalizeObsidianInput(obsInput.value, settings?.links?.obsidianVault);
    const nowIso = formatLocalISO(new Date());

    try {
      await store.put('tasks', {
        ...task,
        demo: false,
        title: nextTitle,
        dueOn: dueInput.value || null,
        estimateMin: Number.isFinite(estVal) && estVal > 0 ? estVal : null,
        nextStep: nextInput.value.trim() || null,
        links: {
          ...(task.links || {}),
          obsidian: obsUri,
        },
        updatedAt: nowIso,
      });

      if (closeSheet) closeSheet('saved');
      showToast(t('plan.toastSaved'));
      onRefresh();
    } catch (err) {
      saving = false;
      saveBtn.disabled = false;
      showToast(t('common.storageFullError'));
    }
  });

  return form;
}

/**
 * Render Plan tab screen (Design 1-4, 4-2).
 */
export function renderPlanScreen(
  container,
  { store, pack = null, onStartSession, onRefresh }
) {
  const snap = store.snapshot();
  const { tasks, todos = [], sessions = [], unitProgress = [], settings } = snap;
  // Deadlines (assignment dueOn, overdue/thisWeek grouping, daily pace) use calendar day
  const todayKey = getCalendarDayKey(new Date());

  // Header: 予定 + "+" button
  const header = document.createElement('header');
  header.className = 'screen-header';

  const h1 = document.createElement('h1');
  h1.className = 't-title2';
  h1.textContent = t('plan.title');

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'icon-btn pressable';
  addBtn.setAttribute('aria-label', t('plan.addAria'));
  addBtn.appendChild(createIcon('plus', { size: 22 }));
  addBtn.addEventListener('click', () => {
    openAddTaskSheet({
      store,
      todayKey,
      defaultTrack: activeSegment,
      onSaved: (rec) => {
        selectedTaskId = rec.id;
        onRefresh();
      },
    });
  });

  header.append(h1, addBtn);
  container.appendChild(header);

  // Pace forecast banner for exam pass roadmap (claude-pass.out.md §2)
  if (pack && Array.isArray(pack.units) && pack.units.length > 0) {
    const deferredUnitIds = Array.isArray(settings?.deferredUnitIds) ? settings.deferredUnitIds : [];
    const forecast = computePaceForecast({
      pack,
      unitProgress,
      sessions,
      examDate: settings?.examDate || null,
      todayKey,
      deferredUnitIds,
    });
    const forecastCard = document.createElement('div');
    forecastCard.className = 'card pace-forecast-card';
    const fp = document.createElement('p');
    fp.className = 't-footnote';
    fp.style.margin = '0';
    fp.textContent = forecast.message;
    forecastCard.appendChild(fp);
    container.appendChild(forecastCard);
  }

  // Segmented control: [課題 | 研究]
  const segWrap = document.createElement('div');
  segWrap.className = 'screen-segmented';
  const seg = createSegmented({
    ariaLabel: t('plan.segmentAria'),
    value: activeSegment,
    options: [
      { value: 'assignment', label: t('tracks.assignment') },
      { value: 'research', label: t('tracks.research') },
    ],
    onChange: (val) => {
      activeSegment = val;
      selectedTaskId = null;
      onRefresh();
    },
  });
  segWrap.appendChild(seg.el);
  container.appendChild(segWrap);

  const assignmentGroups = groupAssignments(tasks, todayKey);
  const researchLists = listResearchTasks(tasks);

  const visibleTasks =
    activeSegment === 'assignment'
      ? [
          ...assignmentGroups.overdue,
          ...assignmentGroups.thisWeek,
          ...assignmentGroups.later,
          ...assignmentGroups.noDue,
          ...assignmentGroups.completed,
        ]
      : [...researchLists.open, ...researchLists.completed];

  let selectedTask = visibleTasks.find((tk) => tk.id === selectedTaskId) || null;
  if (!selectedTask && isSplitLayout() && visibleTasks.length > 0) {
    selectedTask = visibleTasks[0];
    selectedTaskId = selectedTask.id;
  }

  const split = document.createElement('div');
  split.className = 'split-layout';

  const listPane = document.createElement('div');
  listPane.className = 'split-list';

  const detailPane = document.createElement('aside');
  detailPane.className = 'split-detail';

  const pendingRefreshTimers = [];

  function openTaskDetail(task) {
    selectedTaskId = task.id;
    if (isSplitLayout()) {
      onRefresh();
      return;
    }
    openSheet({
      title: task.title,
      content: ({ close }) =>
        createTaskDetailContent({
          task,
          settings,
          todayKey,
          store,
          onStartSession,
          onRefresh,
          closeSheet: close,
        }),
      footer:
        task.status !== 'done'
          ? ({ close }) =>
              createStartTaskButton({
                task,
                onStartSession,
                closeSheet: close,
              })
          : null,
    });
  }

  function makeTaskRow(task) {
    const isAssignment = task.trackId === 'assignment';
    let subtitle = null;
    let metaText = null;
    let metaIsBadge = false;
    let metaBadgeSolid = false;
    let metaBadgeDanger = false;

    if (isAssignment) {
      const remoteStatus = task.sync?.remoteStatus || null;
      const diff = task.dueOn ? diffDays(todayKey, task.dueOn) : null;
      let badgeTakenByResub = false;
      let badgeTakenByDue = false;
      if (task.status !== 'done') {
        if (remoteStatus === 'resubmission_required') {
          metaText = t('sync.badgeResubmission');
          metaIsBadge = true;
          metaBadgeDanger = true;
          badgeTakenByResub = true;
        } else if (diff != null && diff < 0) {
          metaText = t('today.badgeOverdue');
          metaIsBadge = true;
          metaBadgeSolid = true;
          badgeTakenByDue = true;
        } else if (diff === 0) {
          metaText = t('today.badgeDueToday');
          metaIsBadge = true;
          badgeTakenByDue = true;
        } else if (remoteStatus === 'unverified_exam') {
          metaText = t('sync.badgeUnverifiedExam');
          metaIsBadge = true;
        }
      }
      subtitle = buildAssignmentSubtitle(task, todayKey, {
        badgeTakenByResub,
        badgeTakenByDue,
      });
    } else {
      subtitle = task.nextStep || null;
    }

    const row = createRow({
      title: task.title,
      subtitle,
      trackId: task.trackId,
      trackLabel: t(isAssignment ? 'tracks.assignment' : 'tracks.research'),
      metaText,
      metaIsBadge,
      metaBadgeSolid,
      metaBadgeDanger,
      checked: task.status === 'done',
      checkAriaLabel: t('today.checkAria', { title: task.title }),
      onClick: () => openTaskDetail(task),
      onCheck: async ({ rowEl, checkBtn } = {}) => {
        const prev = { ...task };
        const nowIso = formatLocalISO(new Date());
        const nextDone = task.status !== 'done';
        if (checkBtn) {
          checkBtn.classList.toggle('is-checked', nextDone);
          checkBtn.setAttribute('aria-pressed', nextDone ? 'true' : 'false');
          if (nextDone) checkBtn.classList.add('just-checked');
        }
        if (rowEl) {
          rowEl.classList.toggle('is-completed', nextDone);
        }
        try {
          await store.put('tasks', {
            ...prev,
            status: nextDone ? 'done' : 'open',
            doneAt: nextDone ? nowIso : null,
            updatedAt: nowIso,
          });
          const refreshTimer = setTimeout(() => {
            onRefresh();
          }, 240);
          pendingRefreshTimers.push(refreshTimer);

          showToast(nextDone ? t('today.toastCompleted') : t('plan.toastReopened'), {
            actionLabel: t('today.toastUndo'),
            durationMs: 4000,
            onAction: async () => {
              clearTimeout(refreshTimer);
              await store.put('tasks', { ...prev, updatedAt: formatLocalISO(new Date()) });
              onRefresh();
            },
          });
        } catch {
          if (checkBtn) {
            checkBtn.classList.toggle('is-checked', task.status === 'done');
            checkBtn.classList.remove('just-checked');
            checkBtn.setAttribute('aria-pressed', task.status === 'done' ? 'true' : 'false');
          }
          if (rowEl) {
            rowEl.classList.toggle('is-completed', task.status === 'done');
          }
          showToast(t('common.storageFullError'));
        }
      },
    });

    if (isSplitLayout() && selectedTask && selectedTask.id === task.id) {
      row.classList.add('is-selected-row');
      row.setAttribute('aria-current', 'true');
    }
    return row;
  }

  function renderCompletedDetails(completedList) {
    if (completedList.length === 0) return;
    const details = document.createElement('details');
    details.className = 'collapse-details section-block';
    const summary = document.createElement('summary');
    summary.className = 'collapse-summary pressable';
    summary.textContent = t('plan.completedSummary', { count: completedList.length });
    details.appendChild(summary);

    const ul = document.createElement('ul');
    ul.className = 'row-list';
    for (const tk of completedList) {
      ul.appendChild(makeTaskRow(tk));
    }
    details.appendChild(ul);
    listPane.appendChild(details);
  }

  if (activeSegment === 'assignment') {
    const groupDefs = [
      { key: 'overdue', title: t('plan.groupOverdue'), items: assignmentGroups.overdue },
      { key: 'thisWeek', title: t('plan.groupThisWeek'), items: assignmentGroups.thisWeek },
      { key: 'later', title: t('plan.groupLater'), items: assignmentGroups.later },
      { key: 'noDue', title: t('plan.groupNoDue'), items: assignmentGroups.noDue },
    ];

    const hasOpen = groupDefs.some((g) => g.items.length > 0);
    if (!hasOpen) {
      const card = document.createElement('div');
      card.className = 'state-card';
      const p = document.createElement('p');
      p.className = 'state-card-text';
      p.textContent = t('plan.emptyAssignment');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary btn-sm pressable';
      btn.textContent = t('plan.emptyAssignmentAction');
      btn.addEventListener('click', () => {
        openAddTaskSheet({ store, todayKey, defaultTrack: 'assignment', onSaved: onRefresh });
      });
      card.append(p, btn);
      listPane.appendChild(card);
    } else {
      for (const g of groupDefs) {
        if (g.items.length === 0) continue;
        const sec = document.createElement('section');
        sec.className = 'section-block';
        const head = document.createElement('div');
        head.className = 'section-heading';
        const h2 = document.createElement('h2');
        h2.className = 'section-title';
        h2.textContent = g.title;
        const cnt = document.createElement('span');
        cnt.className = 'section-count';
        cnt.textContent = String(g.items.length);
        head.append(h2, cnt);
        sec.appendChild(head);

        const ul = document.createElement('ul');
        ul.className = 'row-list';
        for (const tk of g.items) {
          ul.appendChild(makeTaskRow(tk));
        }
        sec.appendChild(ul);
        listPane.appendChild(sec);
      }
    }

    renderCompletedDetails(assignmentGroups.completed);

    // Collapsible Todo list below assignments segment (optional convenience view)
    const activeTodos = (todos || [])
      .filter((td) => td && !td.deletedAt)
      .slice()
      .sort((a, b) => {
        if (Boolean(a.done) !== Boolean(b.done)) return a.done ? 1 : -1;
        const ca = a.createdAt || '';
        const cb = b.createdAt || '';
        return cb > ca ? 1 : cb < ca ? -1 : 0;
      });
    const openTodoCount = activeTodos.filter((td) => !td.done).length;
    if (activeTodos.length > 0) {
      const todoDetails = document.createElement('details');
      todoDetails.className = 'collapse-details section-block';
      const todoSummary = document.createElement('summary');
      todoSummary.className = 'collapse-summary pressable';
      todoSummary.textContent = t('plan.todoSummary', { count: openTodoCount });
      todoDetails.appendChild(todoSummary);

      const todoUl = document.createElement('ul');
      todoUl.className = 'row-list';
      for (const td of activeTodos) {
        todoUl.appendChild(
          createRow({
            title: td.title,
            subtitle: td.memo || null,
            trackId: null,
            checked: Boolean(td.done),
            showChevron: true,
            checkAriaLabel: td.done
              ? t('today.uncheckAria', { title: td.title })
              : t('today.checkAria', { title: td.title }),
            onClick: () => {
              openTodoEditSheet({ todo: td, store, onRefresh });
            },
            onCheck: async ({ rowEl, checkBtn } = {}) => {
              const prev = { ...td };
              const nowIso = formatLocalISO(new Date());
              const nextDone = !td.done;
              if (checkBtn) {
                checkBtn.classList.toggle('is-checked', nextDone);
                checkBtn.setAttribute('aria-pressed', nextDone ? 'true' : 'false');
                if (nextDone) checkBtn.classList.add('just-checked');
              }
              if (rowEl) {
                rowEl.classList.toggle('is-completed', nextDone);
              }
              try {
                await store.put('todos', {
                  ...prev,
                  done: nextDone,
                  doneAt: nextDone ? nowIso : null,
                  updatedAt: nowIso,
                });
                const refreshTimer = setTimeout(() => {
                  onRefresh();
                }, 240);
                pendingRefreshTimers.push(refreshTimer);

                showToast(nextDone ? t('today.toastCompleted') : t('today.toastUncompleted'), {
                  actionLabel: t('today.toastUndo'),
                  durationMs: 4000,
                  onAction: async () => {
                    clearTimeout(refreshTimer);
                    await store.put('todos', { ...prev, updatedAt: formatLocalISO(new Date()) });
                    onRefresh();
                  },
                });
              } catch {
                if (checkBtn) {
                  checkBtn.classList.toggle('is-checked', Boolean(td.done));
                  checkBtn.classList.remove('just-checked');
                  checkBtn.setAttribute('aria-pressed', td.done ? 'true' : 'false');
                }
                if (rowEl) {
                  rowEl.classList.toggle('is-completed', Boolean(td.done));
                }
                showToast(t('common.storageFullError'));
              }
            },
          })
        );
      }
      todoDetails.appendChild(todoUl);
      listPane.appendChild(todoDetails);
    }
  } else {
    if (researchLists.open.length === 0) {
      const card = document.createElement('div');
      card.className = 'state-card';
      const p = document.createElement('p');
      p.className = 'state-card-text';
      p.textContent = t('plan.emptyResearch');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary btn-sm pressable';
      btn.textContent = t('plan.emptyResearchAction');
      btn.addEventListener('click', () => {
        openAddTaskSheet({ store, todayKey, defaultTrack: 'research', onSaved: onRefresh });
      });
      card.append(p, btn);
      listPane.appendChild(card);
    } else {
      const ul = document.createElement('ul');
      ul.className = 'row-list';
      for (const tk of researchLists.open) {
        ul.appendChild(makeTaskRow(tk));
      }
      listPane.appendChild(ul);
    }

    renderCompletedDetails(researchLists.completed);
  }

  // Right detail pane (shown at >=600px)
  if (selectedTask) {
    const card = document.createElement('div');
    card.className = 'card split-detail-card';

    const dHead = document.createElement('div');
    dHead.className = 'split-detail-header';
    dHead.appendChild(createTrackShape(selectedTask.trackId));
    const dTitle = document.createElement('h2');
    dTitle.className = 't-headline';
    dTitle.textContent = selectedTask.title;
    dHead.appendChild(dTitle);
    card.appendChild(dHead);

    // UX §8 P4: In split layout, put Start CTA at the top of the detail card
    if (selectedTask.status !== 'done') {
      card.appendChild(
        createStartTaskButton({
          task: selectedTask,
          onStartSession,
        })
      );
    }

    card.appendChild(
      createTaskDetailContent({
        task: selectedTask,
        settings,
        todayKey,
        store,
        onStartSession,
        onRefresh,
      })
    );
    detailPane.appendChild(card);
  } else {
    const emptyDetail = document.createElement('div');
    emptyDetail.className = 'card split-detail-empty';
    const p = document.createElement('p');
    p.className = 't-subhead';
    p.textContent = t('plan.selectPrompt');
    emptyDetail.appendChild(p);
    detailPane.appendChild(emptyDetail);
  }

  split.append(listPane, detailPane);
  container.appendChild(split);

  const mq = globalThis.matchMedia?.('(min-width: 600px)');
  const onMqChange = () => onRefresh();
  mq?.addEventListener?.('change', onMqChange);

  return {
    destroy() {
      for (const timer of pendingRefreshTimers) clearTimeout(timer);
      mq?.removeEventListener?.('change', onMqChange);
    },
  };
}
