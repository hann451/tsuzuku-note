import {
  resolveEffectiveLinks,
  resolveMapTabLabel,
  resolveSessionLinks,
  resolveTrackLabel,
  sanitizeAllowedHref,
} from '../../content/loader.js';
import {
  addDays,
  diffDays,
  formatDayKeyJa,
  formatDurationJa,
  formatLocalISO,
  formatRelativeDateTimeJa,
  formatShortDateJa,
  getCalendarDayKey,
  getDayKey,
  getUpcomingFriday,
  isBeforeDayStart,
} from '../../domain/daykey.js';
import { summarizeDemoData } from '../../domain/demo.js';
import { formatDueTimeForTask } from '../../domain/deadline-sync.js';
import { createId } from '../../domain/id.js';
import { prepareExportPackage, runPreparedExport } from '../../domain/export.js';
import {
  countQuizAttemptsOnDay,
  MIN_LINE_QUIZ_THRESHOLD,
  resolveVisualHrefForUnit,
} from '../../domain/quiz.js';
import { applyReviewRating } from '../../domain/review.js';
import {
  countUnexportedSessions,
  UNEXPORTED_SESSION_WARN_THRESHOLD,
} from '../../domain/streak.js';
import {
  addCompletedTodayEntry,
  addDayLogListId,
  carryOverItemsToToday,
  computeCarryoverItems,
  computeResumeCard,
  computeTodaySections,
  computeTodayTotals,
  computeWeekDots,
  deferCarryoverItemsToPlan,
  pickNextAction,
  pickTodaysQuestion,
  removeCompletedTodayEntry,
  removeDayLogListId,
  setDayLogMinLineDone,
  shouldShowHomeScreenHint,
  undoCarryoverAction,
} from '../../domain/today.js';
import { t } from '../../i18n/ja.js';
import { createIcon, createTrackShape, createUnitStatusIcon } from '../icon.js';
import { attachLongPress } from '../press.js';
import { createChip, createChipGroup } from '../components/chip.js';
import { createRow } from '../components/row.js';
import { openQuizImportSheet } from '../components/quiz-import.js';
import { createSegmented } from '../components/segmented.js';
import { openAlertDialog, openSheet } from '../components/sheet.js';
import { showToast } from '../components/toast.js';

let heroOverrideKey = null;

function appendTodayBackParams(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return rawUrl;
    u.searchParams.set('from', 'note');
    if (typeof window !== 'undefined' && /^https?:|^file:/.test(window.location.href)) {
      u.searchParams.set('back', window.location.href);
    }
    return u.href;
  } catch {
    return rawUrl;
  }
}

function isStandaloneMode() {
  return Boolean(
    globalThis.matchMedia?.('(display-mode: standalone)')?.matches ||
      globalThis.navigator?.standalone === true
  );
}

function isIOSBrowser() {
  const ua = globalThis.navigator?.userAgent || '';
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  if (
    globalThis.navigator?.platform === 'MacIntel' &&
    (globalThis.navigator?.maxTouchPoints || 0) > 1
  ) {
    return true;
  }
  return false;
}

function getOrCreateDayLog(dayLogs, todayKey) {
  const existing = dayLogs.find((d) => d && !d.deletedAt && d.id === todayKey);
  if (existing) {
    return {
      completedToday: [],
      hidden: [],
      deferred: [],
      ...existing,
    };
  }
  return {
    id: todayKey,
    lightMode: false,
    minLineDone: false,
    hidden: [],
    deferred: [],
    completedToday: [],
  };
}

/**
 * Open quick-add task sheet (Design 2-C).
 * Enter submits (with e.isComposing guard for Japanese IME).
 */
export function openAddTaskSheet({ store, todayKey, defaultTrack = 'assignment', onSaved }) {
  let trackId = defaultTrack;
  let dueOn = null;
  let selectedDueChip = 'none';

  openSheet({
    title: t('taskAdd.title'),
    content: ({ close }) => {
      const form = document.createElement('form');
      form.className = 'sheet-actions-col';
      form.style.gap = '16px';
      form.noValidate = true;

      // Title field
      const titleField = document.createElement('div');
      titleField.className = 'field';
      const titleLabel = document.createElement('label');
      titleLabel.className = 'field-label';
      titleLabel.htmlFor = 'add-task-title';
      titleLabel.textContent = t('taskAdd.titleLabel');
      const titleInput = document.createElement('input');
      titleInput.id = 'add-task-title';
      titleInput.type = 'text';
      titleInput.className = 'text-input';
      titleInput.placeholder = t('taskAdd.titlePlaceholder');
      titleInput.autocomplete = 'off';
      const errorEl = document.createElement('p');
      errorEl.className = 'field-error';
      errorEl.hidden = true;
      titleField.append(titleLabel, titleInput, errorEl);
      form.appendChild(titleField);

      // Track segmented control
      const trackField = document.createElement('div');
      trackField.className = 'field';
      const trackLbl = document.createElement('span');
      trackLbl.className = 'field-label';
      trackLbl.textContent = t('taskAdd.trackLabel');
      const seg = createSegmented({
        ariaLabel: t('taskAdd.trackLabel'),
        value: trackId,
        options: [
          { value: 'assignment', label: t('tracks.assignment') },
          { value: 'research', label: t('tracks.research') },
        ],
        onChange: (val) => {
          trackId = val;
        },
      });
      trackField.append(trackLbl, seg.el);
      form.appendChild(trackField);

      // Due date chips (4 quick options + native date picker)
      const dueField = document.createElement('div');
      dueField.className = 'field';
      const dueLbl = document.createElement('span');
      dueLbl.className = 'field-label';
      dueLbl.textContent = t('taskAdd.dueLabel');

      const dateInput = document.createElement('input');
      dateInput.type = 'date';
      dateInput.className = 'text-input';
      dateInput.hidden = true;
      dateInput.setAttribute('aria-label', t('taskAdd.duePick'));

      const chipDefs = [
        { key: 'tomorrow', label: t('taskAdd.dueTomorrow'), resolve: () => addDays(todayKey, 1) },
        { key: 'friday', label: t('taskAdd.dueFriday'), resolve: () => getUpcomingFriday(todayKey) },
        { key: 'nextWeek', label: t('taskAdd.dueNextWeek'), resolve: () => addDays(todayKey, 7) },
        { key: 'pick', label: t('taskAdd.duePick'), resolve: () => dateInput.value || addDays(todayKey, 3) },
      ];

      const chipNodes = new Map();
      function syncChips() {
        for (const [k, btn] of chipNodes.entries()) {
          const on = selectedDueChip === k;
          btn.classList.toggle('is-selected', on);
          btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        dateInput.hidden = selectedDueChip !== 'pick';
      }

      const chipGroup = createChipGroup(
        chipDefs.map((def) => {
          const btn = createChip({
            label: def.label,
            selected: false,
            onClick: () => {
              if (selectedDueChip === def.key) {
                selectedDueChip = 'none';
                dueOn = null;
              } else {
                selectedDueChip = def.key;
                dueOn = def.resolve();
                if (def.key === 'pick') {
                  dateInput.value = dueOn;
                }
              }
              syncChips();
              if (selectedDueChip === 'pick') {
                dateInput.focus();
              }
            },
          });
          chipNodes.set(def.key, btn);
          return btn;
        })
      );

      dateInput.addEventListener('change', () => {
        dueOn = dateInput.value || null;
      });

      dueField.append(dueLbl, chipGroup, dateInput);
      form.appendChild(dueField);

      // Progressive disclosure details (UX §14)
      const details = document.createElement('details');
      details.className = 'collapse-details';
      const summary = document.createElement('summary');
      summary.className = 'collapse-summary pressable';
      summary.textContent = t('taskAdd.detailsToggle');
      details.appendChild(summary);

      const detailInner = document.createElement('div');
      detailInner.className = 'sheet-actions-col';
      detailInner.style.gap = '12px';
      detailInner.style.marginTop = '8px';

      const estField = document.createElement('div');
      estField.className = 'field';
      const estLabel = document.createElement('label');
      estLabel.className = 'field-label';
      estLabel.htmlFor = 'add-task-estimate';
      estLabel.textContent = t('taskAdd.estimateLabel');
      const estInput = document.createElement('input');
      estInput.id = 'add-task-estimate';
      estInput.type = 'number';
      estInput.inputMode = 'numeric';
      estInput.min = '5';
      estInput.max = '999';
      estInput.className = 'text-input';
      estInput.placeholder = t('taskAdd.estimatePlaceholder');
      estField.append(estLabel, estInput);

      const nextField = document.createElement('div');
      nextField.className = 'field';
      const nextLabel = document.createElement('label');
      nextLabel.className = 'field-label';
      nextLabel.htmlFor = 'add-task-next';
      nextLabel.textContent = t('taskAdd.nextStepLabel');
      const nextInput = document.createElement('input');
      nextInput.id = 'add-task-next';
      nextInput.type = 'text';
      nextInput.className = 'text-input';
      nextInput.placeholder = t('taskAdd.nextStepPlaceholder');
      nextField.append(nextLabel, nextInput);

      detailInner.append(estField, nextField);
      details.appendChild(detailInner);
      form.appendChild(details);

      // Submit button
      const submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'btn btn-primary btn-lg pressable';
      submitBtn.textContent = t('taskAdd.submit');
      form.appendChild(submitBtn);

      let submitting = false;
      async function handleSubmit() {
        if (submitting) return;
        const title = titleInput.value.trim();
        if (!title) {
          errorEl.textContent = t('taskAdd.titleRequired');
          errorEl.hidden = false;
          titleInput.focus();
          return;
        }
        submitting = true;
        submitBtn.disabled = true;

        const estVal = parseInt(estInput.value, 10);
        const nowIso = formatLocalISO(new Date());
        const record = {
          id: createId('t'),
          trackId,
          title,
          dueOn: selectedDueChip === 'pick' ? dateInput.value || null : dueOn,
          estimateMin: Number.isFinite(estVal) && estVal > 0 ? estVal : null,
          nextStep: nextInput.value.trim() || null,
          position: null,
          links: { obsidian: null, external: null },
          status: 'open',
          createdAt: nowIso,
          updatedAt: nowIso,
          doneAt: null,
          deletedAt: null,
        };
        try {
          await store.put('tasks', record);
          close('saved');
          showToast(t('taskAdd.toastAdded'));
          if (onSaved) onSaved(record);
        } catch {
          submitting = false;
          submitBtn.disabled = false;
          showToast(t('common.storageFullError'));
        }
      }

      titleInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          handleSubmit();
        }
      });

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        handleSubmit();
      });

      setTimeout(() => titleInput.focus(), 60);
      return form;
    },
  });
}

/**
 * Open Todo edit sheet (title, memo, completion toggle, delete).
 * Todos do not start study sessions.
 */
export function openTodoEditSheet({ todo, store, onRefresh }) {
  openSheet({
    title: t('today.todoEditTitle'),
    content: ({ close }) => {
      const form = document.createElement('form');
      form.className = 'sheet-actions-col';
      form.style.gap = '16px';
      form.noValidate = true;

      // Title
      const titleField = document.createElement('div');
      titleField.className = 'field';
      const titleLabel = document.createElement('label');
      titleLabel.className = 'field-label';
      titleLabel.htmlFor = `todo-edit-title-${todo.id}`;
      titleLabel.textContent = t('today.todoFieldTitle');
      const titleInput = document.createElement('input');
      titleInput.id = `todo-edit-title-${todo.id}`;
      titleInput.type = 'text';
      titleInput.className = 'text-input';
      titleInput.value = todo.title || '';
      titleInput.autocomplete = 'off';
      const titleErr = document.createElement('p');
      titleErr.className = 'field-error';
      titleErr.hidden = true;
      titleField.append(titleLabel, titleInput, titleErr);
      form.appendChild(titleField);

      // Memo
      const memoField = document.createElement('div');
      memoField.className = 'field';
      const memoLabel = document.createElement('label');
      memoLabel.className = 'field-label';
      memoLabel.htmlFor = `todo-edit-memo-${todo.id}`;
      memoLabel.textContent = t('today.todoFieldMemo');
      const memoInput = document.createElement('textarea');
      memoInput.id = `todo-edit-memo-${todo.id}`;
      memoInput.className = 'text-input todo-memo-textarea';
      memoInput.rows = 3;
      memoInput.placeholder = t('today.todoMemoPlaceholder');
      memoInput.value = todo.memo || '';
      memoField.append(memoLabel, memoInput);
      form.appendChild(memoField);

      // Save + Toggle Done buttons
      const saveRow = document.createElement('div');
      saveRow.className = 'detail-btn-row';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'btn btn-primary pressable';
      saveBtn.textContent = t('plan.saveBtn');

      const toggleDoneBtn = document.createElement('button');
      toggleDoneBtn.type = 'button';
      toggleDoneBtn.className = 'btn btn-secondary pressable';
      toggleDoneBtn.textContent = todo.done ? t('plan.markOpen') : t('plan.markDone');

      let toggling = false;
      toggleDoneBtn.addEventListener('click', async () => {
        if (toggling) return;
        toggling = true;
        toggleDoneBtn.disabled = true;
        try {
          const nowIso = formatLocalISO(new Date());
          const nextDone = !todo.done;
          await store.put('todos', {
            ...todo,
            done: nextDone,
            doneAt: nextDone ? nowIso : null,
            updatedAt: nowIso,
          });
          close('status');
          showToast(nextDone ? t('today.toastCompleted') : t('today.toastUncompleted'));
          if (onRefresh) onRefresh();
        } catch {
          toggling = false;
          toggleDoneBtn.disabled = false;
          showToast(t('common.storageFullError'));
        }
      });

      saveRow.append(saveBtn, toggleDoneBtn);
      form.appendChild(saveRow);

      // Delete button with confirmation dialog
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger pressable';
      delBtn.append(createIcon('trash-2', { size: 18 }), document.createTextNode(t('plan.deleteBtn')));
      delBtn.addEventListener('click', () => {
        openAlertDialog({
          title: t('today.todoDeleteConfirmTitle'),
          body: t('today.todoDeleteConfirmBody', { title: todo.title }),
          confirmLabel: t('plan.deleteConfirmOk'),
          onConfirm: async () => {
            await store.remove('todos', todo.id);
            close('deleted');
            showToast(t('today.todoToastDeleted'));
            if (onRefresh) onRefresh();
          },
        });
      });
      form.appendChild(delBtn);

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
        const nextMemo = memoInput.value.trim() || null;
        try {
          await store.put('todos', {
            ...todo,
            demo: false,
            title: nextTitle,
            memo: nextMemo,
            updatedAt: formatLocalISO(new Date()),
          });
          close('saved');
          showToast(t('today.todoToastSaved'));
          if (onRefresh) onRefresh();
        } catch {
          saving = false;
          saveBtn.disabled = false;
          showToast(t('common.storageFullError'));
        }
      });

      setTimeout(() => titleInput.focus(), 60);
      return form;
    },
  });
}

function openItemDetailSheet({ item, settings, pack, onStartSession }) {
  const isUnit = item.ref?.type === 'unit';
  const title = item.unit?.title || item.task?.title || item.title;

  openSheet({
    title,
    content: ({ close }) => {
      const wrap = document.createElement('div');
      wrap.className = 'sheet-actions-col';
      wrap.style.gap = '16px';

      const kv = document.createElement('div');
      kv.className = 'detail-kv';

      function addKv(label, valueNodeOrText) {
        const row = document.createElement('div');
        row.className = 'detail-kv-row';
        const l = document.createElement('span');
        l.className = 'detail-kv-label';
        l.textContent = label;
        const v = document.createElement('span');
        v.className = 'detail-kv-value';
        if (valueNodeOrText instanceof Node) v.appendChild(valueNodeOrText);
        else v.textContent = valueNodeOrText;
        row.append(l, v);
        kv.appendChild(row);
      }

      if (isUnit) {
        const st = item.unitProgress?.status || 'untouched';
        const stWrap = document.createElement('span');
        stWrap.style.display = 'inline-flex';
        stWrap.style.alignItems = 'center';
        stWrap.style.gap = '6px';
        stWrap.append(
          createUnitStatusIcon(st),
          document.createTextNode(t(`detail.unitStatus.${st}`))
        );
        addKv(t('detail.statusLabel'), stWrap);
        if (item.unit?.field) addKv(t('detail.fieldLabel'), item.unit.field);
        addKv(
          t('detail.nextReviewLabel'),
          item.unitProgress?.review?.dueOn
            ? formatShortDateJa(item.unitProgress.review.dueOn)
            : t('detail.none')
        );
        addKv(
          t('detail.totalTimeLabel'),
          formatDurationJa(item.unitProgress?.totalMin || 0)
        );
      } else if (item.task) {
        addKv(
          t('detail.dueOnLabel'),
          item.task.dueOn ? formatShortDateJa(item.task.dueOn) : t('detail.none')
        );
        if (item.task.estimateMin) {
          addKv(t('detail.estimateLabel'), formatDurationJa(item.task.estimateMin));
        }
        if (item.task.nextStep) {
          addKv(t('detail.nextStepLabel'), item.task.nextStep);
        }
      }

      if (item.position) {
        addKv(t('detail.positionLabel'), item.position);
      }
      if (item.nextStep && !item.task?.nextStep) {
        addKv(t('detail.nextStepLabel'), item.nextStep);
      }

      wrap.appendChild(kv);

      // Configured or pack-default external links (guide / quiz / obsidian)
      const links = resolveSessionLinks({
        unit: item.unit || null,
        task: item.task || null,
        settings,
        pack,
      });
      if (links.length > 0) {
        const linksWrap = document.createElement('div');
        linksWrap.className = 'unit-links-row';
        for (const link of links) {
          const safeHref = sanitizeAllowedHref(link.href);
          if (!safeHref) continue;
          const a = document.createElement('a');
          a.className = 'session-link-btn pressable pressable-surface';
          a.href = safeHref;
          if (link.external) {
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
          }
          a.append(
            document.createTextNode(link.label),
            createIcon('arrow-up-right', { size: 16 })
          );
          linksWrap.appendChild(a);
        }
        if (linksWrap.childElementCount > 0) {
          wrap.appendChild(linksWrap);
        }
      }

      const startBtn = document.createElement('button');
      startBtn.type = 'button';
      startBtn.className = 'btn btn-primary btn-lg pressable';
      startBtn.textContent = t('detail.startSession');
      startBtn.addEventListener('click', () => {
        close('start');
        onStartSession({
          trackId: item.trackId,
          ref: { ...item.ref, title },
          prevPosition: item.position || item.task?.position || null,
        });
      });
      wrap.appendChild(startBtn);
      return wrap;
    },
  });
}

function openRowContextSheet({
  item,
  store,
  dayLogs,
  todayKey,
  settings,
  pack,
  onStartSession,
  onRefresh,
}) {
  openSheet({
    title: item.title,
    content: ({ close }) => {
      const ul = document.createElement('ul');
      ul.className = 'row-list';

      function addActionRow(iconName, label, onSelect) {
        const li = document.createElement('li');
        li.className = 'row-item';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'row-body row-body--no-check pressable pressable-surface';

        const main = document.createElement('span');
        main.className = 'row-main';
        const iconWrap = document.createElement('span');
        iconWrap.className = 'row-shape-wrap';
        iconWrap.appendChild(createIcon(iconName, { size: 16 }));
        const textWrap = document.createElement('span');
        textWrap.className = 'row-text';
        const titleEl = document.createElement('span');
        titleEl.className = 'row-title';
        titleEl.textContent = label;
        textWrap.appendChild(titleEl);
        main.append(iconWrap, textWrap);
        btn.appendChild(main);
        btn.addEventListener('click', onSelect);
        li.appendChild(btn);
        ul.appendChild(li);
      }

      addActionRow('clock', t('today.menuDefer'), async () => {
        try {
          await addDayLogListId(store, todayKey, 'deferred', item.excludeId);
          close('defer');
          onRefresh();
          showToast(t('today.toastDeferred'), {
            actionLabel: t('today.toastUndo'),
            durationMs: 4000,
            onAction: async () => {
              await removeDayLogListId(store, todayKey, 'deferred', item.excludeId);
              onRefresh();
            },
          });
        } catch {
          showToast(t('common.storageFullError'));
        }
      });

      addActionRow('x', t('today.menuHide'), async () => {
        try {
          await addDayLogListId(store, todayKey, 'hidden', item.excludeId);
          close('hide');
          onRefresh();
          showToast(t('today.toastHidden'), {
            actionLabel: t('today.toastUndo'),
            durationMs: 4000,
            onAction: async () => {
              await removeDayLogListId(store, todayKey, 'hidden', item.excludeId);
              onRefresh();
            },
          });
        } catch {
          showToast(t('common.storageFullError'));
        }
      });

      addActionRow('chevron-right', t('today.menuDetail'), () => {
        close('detail');
        openItemDetailSheet({ item, settings, pack, onStartSession });
      });

      return ul;
    },
  });
}

function createCheckButton({ checked, ariaLabel, onClick }) {
  const checkBtn = document.createElement('button');
  checkBtn.type = 'button';
  checkBtn.className = `row-check-btn pressable${checked ? ' is-checked' : ''}`;
  checkBtn.setAttribute('aria-label', ariaLabel);
  checkBtn.setAttribute('aria-pressed', checked ? 'true' : 'false');

  const circle = document.createElement('span');
  circle.className = 'row-check-circle';
  circle.appendChild(createIcon('check', { size: 13 }));
  checkBtn.appendChild(circle);

  checkBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick({ checkBtn });
  });
  return checkBtn;
}

function createLinksRow(links) {
  if (!links || links.length === 0) return null;
  const wrap = document.createElement('div');
  wrap.className = 'action-row-links';
  for (const link of links) {
    const safeHref = sanitizeAllowedHref(link.href);
    if (!safeHref) continue;
    const a = document.createElement('a');
    a.className = 'action-link-btn pressable pressable-surface';
    a.href = safeHref;
    if (link.external) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    a.append(
      document.createTextNode(link.label),
      createIcon('arrow-up-right', { size: 14 })
    );
    wrap.appendChild(a);
  }
  return wrap.childElementCount > 0 ? wrap : null;
}

function openClearDemoConfirmSheet({ store, onConfirm }) {
  const summary = summarizeDemoData(store);
  const deleteParts = [];
  if (summary.demo.tasks > 0) deleteParts.push(`課題・研究 ${summary.demo.tasks}件`);
  if (summary.demo.todos > 0) deleteParts.push(`Todo ${summary.demo.todos}件`);
  if (summary.demo.sessions > 0) deleteParts.push(`記録 ${summary.demo.sessions}件`);
  if (summary.demo.unitProgress > 0) deleteParts.push(`単元進捗 ${summary.demo.unitProgress}件`);

  openSheet({
    title: t('today.demoClearTitle'),
    content: ({ close }) => {
      const wrap = document.createElement('div');
      wrap.className = 'sheet-actions-col';
      wrap.style.gap = '16px';

      const summaryWrap = document.createElement('div');
      summaryWrap.className = 'demo-clear-summary';

      // What will be deleted
      const delBox = document.createElement('div');
      delBox.className = 'demo-clear-box';
      const delLabel = document.createElement('div');
      delLabel.className = 'demo-clear-box-label';
      delLabel.textContent = t('today.demoClearWillDeleteLabel');
      const delText = document.createElement('p');
      delText.className = 'demo-clear-box-text';
      delText.textContent =
        deleteParts.length > 0
          ? `${t('today.demoClearWillDeleteDefault')}（${deleteParts.join(' / ')}）`
          : t('today.demoClearWillDeleteDefault');
      delBox.append(delLabel, delText);

      // What will be kept
      const keepBox = document.createElement('div');
      keepBox.className = 'demo-clear-box';
      const keepLabel = document.createElement('div');
      keepLabel.className = 'demo-clear-box-label';
      keepLabel.textContent = t('today.demoClearWillKeepLabel');
      const keepText = document.createElement('p');
      keepText.className = 'demo-clear-box-text';
      keepText.textContent =
        summary.user.total > 0
          ? t('today.demoClearWillKeepCount', { count: summary.user.total })
          : t('today.demoClearWillKeepDefault');
      keepBox.append(keepLabel, keepText);

      summaryWrap.append(delBox, keepBox);
      wrap.appendChild(summaryWrap);

      let trialCheckbox = null;
      if (summary.trialSessions > 0) {
        const trialRow = document.createElement('label');
        trialRow.className = 'checkbox-row';
        trialCheckbox = document.createElement('input');
        trialCheckbox.type = 'checkbox';
        trialCheckbox.checked = true;
        const trialText = document.createElement('span');
        trialText.className = 't-subhead';
        trialText.style.color = 'var(--ink)';
        trialText.textContent = t('today.demoClearTrialLabel', {
          count: summary.trialSessions,
        });
        trialRow.append(trialCheckbox, trialText);
        wrap.appendChild(trialRow);
      }

      const actions = document.createElement('div');
      actions.className = 'sheet-actions-col';
      actions.style.gap = '10px';

      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'btn btn-danger btn-lg pressable';
      confirmBtn.textContent = t('today.demoClearConfirm');

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-secondary btn-lg pressable';
      cancelBtn.textContent = t('today.demoClearCancel');
      cancelBtn.addEventListener('click', () => close('cancel'));

      let clearing = false;
      confirmBtn.addEventListener('click', async () => {
        if (clearing) return;
        clearing = true;
        confirmBtn.disabled = true;
        cancelBtn.disabled = true;
        try {
          const includeTrialSessions = trialCheckbox ? Boolean(trialCheckbox.checked) : true;
          if (onConfirm) await onConfirm({ includeTrialSessions });
        } finally {
          close('cleared');
        }
      });

      actions.append(confirmBtn, cancelBtn);
      wrap.appendChild(actions);
      return wrap;
    },
  });
}

function createSectionEmptyRow({ message, actionLabel = null, onAction = null }) {
  const row = document.createElement('div');
  row.className = 'section-empty-row';
  const p = document.createElement('p');
  p.className = 'section-empty-text';
  p.textContent = message;
  row.appendChild(p);
  if (actionLabel && onAction) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-secondary btn-sm pressable';
    btn.textContent = actionLabel;
    btn.addEventListener('click', onAction);
    row.appendChild(btn);
  }
  return row;
}

/**
 * Render Today screen (Brief 5: sectioned layout + Todo checklist).
 * 390px: 1-column (Resume -> Todo/Assignments -> Exam(tabLabel) -> Research -> MinLine)
 * 820px+: 2-column (Resume top -> Left: Todo/Assignments, Right: Exam(tabLabel) + Research -> MinLine)
 */
export function renderTodayScreen(
  container,
  {
    store,
    pack,
    swUpdateAvailable = false,
    onApplySwUpdate = null,
    onStartSession,
    onNavigate,
    onOpenPlanSegment = null,
    onStartOwnFromDemo = null,
    onClearDemo,
    onRefresh,
  }
) {
  const snap = store.snapshot();
  const { tasks, todos = [], sessions, unitProgress, quizAttempts = [], dayLogs, settings, meta } = snap;
  const now = new Date();
  const dayStartHour = settings?.dayStartHour ?? 4;
  const todayKey = getDayKey(now, dayStartHour);
  const calendarDayKey = getCalendarDayKey(now);
  const showPrevDayNote = isBeforeDayStart(now, dayStartHour);
  const dayLog = getOrCreateDayLog(dayLogs, todayKey);
  const mapTabLabel = resolveMapTabLabel(pack, settings);
  const todayQuizCount = countQuizAttemptsOnDay(quizAttempts, todayKey, dayStartHour);

  const resumeCard = computeResumeCard({ sessions, tasks, unitProgress, pack });
  const sections = computeTodaySections({
    tasks,
    todos,
    unitProgress,
    quizAttempts,
    pack,
    dayLog,
    settings,
    todayKey,
    deadlineDayKey: calendarDayKey,
    resumeCard,
    dayStartHour,
  });
  const unexportedCount = meta?.demoMode
    ? 0
    : countUnexportedSessions(sessions, settings?.lastExportAt);
  const standalone = isStandaloneMode();
  const activeSession = snap.activeSession || null;
  const totals = computeTodayTotals({
    sessions,
    todayKey,
    activeSession,
    nowMs: now.getTime(),
  });

  const carryover = computeCarryoverItems({
    tasks,
    todos,
    dayLog,
    todayKey,
    deadlineDayKey: calendarDayKey,
    dayStartHour,
  });

  const pendingRefreshTimers = [];
  let activeTotalTimer = null;

  function navigateToPlan(segment) {
    if (onOpenPlanSegment) {
      onOpenPlanSegment(segment);
    } else {
      onNavigate('/plan');
    }
  }

  // Helper: Toggle Todo done/undone with check pop & Undo toast (P1-A, UX M7-M9)
  async function handleToggleTodo(todo, { rowEl = null, checkBtn = null } = {}) {
    const prev = { ...todo };
    const nowIso = formatLocalISO(new Date());
    const nextDone = !todo.done;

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
          await store.put('todos', {
            ...prev,
            updatedAt: formatLocalISO(new Date()),
          });
          onRefresh();
        },
      });
    } catch {
      if (checkBtn) {
        checkBtn.classList.toggle('is-checked', Boolean(todo.done));
        checkBtn.classList.remove('just-checked');
        checkBtn.setAttribute('aria-pressed', todo.done ? 'true' : 'false');
      }
      if (rowEl) {
        rowEl.classList.toggle('is-completed', Boolean(todo.done));
      }
      showToast(t('common.storageFullError'));
    }
  }

  // Helper: Complete assignment/unit item (atomic read-modify-write on dayLogs, P1-4, UX M7-M9)
  async function handleCompleteItem(item, checkBtn) {
    if (checkBtn && checkBtn.dataset.done === '1') return;
    const parentLi = checkBtn?.closest?.('li') || null;
    if (checkBtn) {
      checkBtn.dataset.done = '1';
      checkBtn.classList.add('is-checked', 'just-checked');
      checkBtn.setAttribute('aria-pressed', 'true');
    }
    if (parentLi) {
      parentLi.classList.add('is-completed', 'is-checked');
    }

    const nowIso = formatLocalISO(new Date());
    let undoEntityFn = null;
    let completedEntry = null;

    try {
      if (item.ref.type === 'task' && item.task) {
        const prevTask = { ...item.task };
        await store.put('tasks', {
          ...prevTask,
          status: 'done',
          doneAt: nowIso,
          updatedAt: nowIso,
        });
        completedEntry = {
          itemId: item.itemId,
          excludeId: item.excludeId,
          slot: item.slot,
          trackId: item.trackId,
          ref: { type: 'task', id: item.task.id },
          title: item.title,
          subtitle: item.nextStep || null,
        };
        undoEntityFn = async () => {
          await store.put('tasks', { ...prevTask, updatedAt: formatLocalISO(new Date()) });
        };
      } else if (item.ref.type === 'unit' && item.unit) {
        const progressId = `${item.ref.packId}:${item.ref.id}`;
        const prevProgress = item.unitProgress ? { ...item.unitProgress } : null;
        const nextReview = applyReviewRating(prevProgress, 2, todayKey, {
          markCompleted: true,
        });
        await store.put('unitProgress', {
          id: progressId,
          packId: item.ref.packId,
          unitId: item.ref.id,
          ...(prevProgress?.demo === true ? { demo: true } : {}),
          status: nextReview.status,
          review: nextReview.review,
          lastStudiedAt: nowIso,
          totalMin: prevProgress?.totalMin || 0,
          updatedAt: nowIso,
        });
        completedEntry = {
          itemId: item.itemId,
          excludeId: progressId,
          slot: 'exam',
          trackId: 'exam',
          ref: { type: 'unit', id: item.ref.id, packId: item.ref.packId },
          title: item.title,
          isReview: Boolean(item.isReview),
          prevProgress,
        };
        undoEntityFn = async () => {
          if (prevProgress) {
            await store.put('unitProgress', {
              ...prevProgress,
              updatedAt: formatLocalISO(new Date()),
            });
          } else {
            await store.remove('unitProgress', progressId);
          }
        };
      }

      if (completedEntry) {
        await addCompletedTodayEntry(store, todayKey, completedEntry);
      }
    } catch {
      if (checkBtn) {
        delete checkBtn.dataset.done;
        checkBtn.classList.remove('is-checked', 'just-checked');
        checkBtn.setAttribute('aria-pressed', 'false');
      }
      if (parentLi) {
        parentLi.classList.remove('is-completed', 'is-checked');
      }
      showToast(t('common.storageFullError'));
      return;
    }

    const refreshTimer = setTimeout(() => {
      onRefresh();
    }, 240);
    pendingRefreshTimers.push(refreshTimer);

    const completedItemId = completedEntry?.itemId || null;
    showToast(t('today.toastCompleted'), {
      actionLabel: t('today.toastUndo'),
      durationMs: 4000,
      onAction: async () => {
        clearTimeout(refreshTimer);
        if (undoEntityFn) await undoEntityFn();
        if (completedItemId) {
          await removeCompletedTodayEntry(store, todayKey, completedItemId);
        }
        onRefresh();
      },
    });
  }

  // Helper: Uncomplete completedToday item (reads latest dayLog atomically, P1-4)
  async function handleUncompleteItem(item) {
    const nowIso = formatLocalISO(new Date());
    try {
      if (item.ref.type === 'task' && item.task) {
        await store.put('tasks', {
          ...item.task,
          status: 'open',
          doneAt: null,
          updatedAt: nowIso,
        });
      } else if (item.ref.type === 'unit') {
        const progressId = `${item.ref.packId}:${item.ref.id}`;
        const savedPrev = item.completedEntry?.prevProgress || null;
        if (savedPrev) {
          await store.put('unitProgress', {
            ...savedPrev,
            updatedAt: nowIso,
          });
        } else {
          await store.remove('unitProgress', progressId);
        }
      }
      await removeCompletedTodayEntry(store, todayKey, item.itemId);
      showToast(t('today.toastUncompleted'));
      onRefresh();
    } catch {
      showToast(t('common.storageFullError'));
    }
  }

  // Demo banner (P0-1b: primary CTA "自分で始める" -> onboarding step 2)
  if (meta?.demoMode) {
    const banner = document.createElement('div');
    banner.className = 'demo-banner';
    const bText = document.createElement('span');
    bText.className = 'demo-banner-text';
    bText.textContent = t('today.demoBanner');
    const bActions = document.createElement('div');
    bActions.className = 'demo-banner-actions';
    if (onStartOwnFromDemo) {
      const ownBtn = document.createElement('button');
      ownBtn.type = 'button';
      ownBtn.className = 'demo-banner-btn demo-banner-btn--primary pressable';
      ownBtn.textContent = '自分で始める';
      ownBtn.addEventListener('click', () => onStartOwnFromDemo());
      bActions.appendChild(ownBtn);
    }
    const bBtn = document.createElement('button');
    bBtn.type = 'button';
    bBtn.className = 'demo-banner-btn pressable';
    bBtn.textContent = t('today.demoClear');
    bBtn.addEventListener('click', () => {
      openClearDemoConfirmSheet({
        store,
        onConfirm: onClearDemo,
      });
    });
    bActions.appendChild(bBtn);
    banner.append(bText, bActions);
    container.appendChild(banner);
  }

  // P0-1c: Show iOS Safari "Add to Home Screen" 1-line notice only AFTER first session finishes
  const hasFinishedSession = sessions.some((s) => s && !s.deletedAt && !s.demo);
  if (
    hasFinishedSession &&
    shouldShowHomeScreenHint({
      isIOS: isIOSBrowser(),
      isStandalone: standalone,
      dismissedAt: meta?.homeScreenHintDismissedAt || null,
      nowMs: now.getTime(),
    })
  ) {
    const hsBanner = document.createElement('div');
    hsBanner.className = 'home-screen-banner';
    hsBanner.setAttribute('role', 'status');
    const hsHint = document.createElement('p');
    hsHint.className = 'home-screen-hint t-footnote';
    hsHint.textContent = 'ホーム画面に追加するとデータが消えにくくなります。';
    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'home-screen-dismiss-btn pressable';
    dismissBtn.textContent = t('today.homeScreenDismiss');
    dismissBtn.addEventListener('click', async () => {
      await store.putMeta({ homeScreenHintDismissedAt: formatLocalISO(new Date()) });
      hsBanner.remove();
    });
    hsBanner.append(hsHint, dismissBtn);
    container.appendChild(hsBanner);
  }

  // Top Header: Date (Title2) + late-night prev-day note + "+" add task button
  const header = document.createElement('header');
  header.className = 'today-header';

  const headerTitleWrap = document.createElement('div');
  headerTitleWrap.className = 'today-header-title';

  const dateH1 = document.createElement('h1');
  dateH1.className = 't-title2 tabular';
  dateH1.textContent = formatDayKeyJa(todayKey);
  headerTitleWrap.appendChild(dateH1);

  if (showPrevDayNote) {
    const cutoffNote = document.createElement('p');
    cutoffNote.className = 'today-day-cutoff-note tabular';
    cutoffNote.textContent = t('today.dayStartPrevNote', { hour: dayStartHour });
    headerTitleWrap.appendChild(cutoffNote);
  }

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'icon-btn pressable';
  addBtn.setAttribute('aria-label', t('today.addTaskAria'));
  addBtn.appendChild(createIcon('plus', { size: 22 }));
  addBtn.addEventListener('click', () => {
    openAddTaskSheet({ store, todayKey: calendarDayKey, onSaved: onRefresh });
  });

  header.append(headerTitleWrap, addBtn);
  container.appendChild(header);

  // Subline: optional exam countdown (calendar day) + today's total (tap -> Record tab)
  const subline = document.createElement('button');
  subline.type = 'button';
  subline.className = 'today-subline pressable';
  const parts = [];
  if (settings?.examDate) {
    const days = diffDays(calendarDayKey, settings.examDate);
    if (days >= 0) {
      parts.push(t('today.examCountdown', { days }));
    }
  }
  const totalSpan = document.createElement('span');
  totalSpan.className = 'today-subline-total tabular';
  function updateTodayTotalText() {
    const curActive = store.getActiveSession();
    const curTotals = computeTodayTotals({
      sessions: store.snapshot().sessions,
      todayKey,
      activeSession: curActive,
      nowMs: Date.now(),
    });
    totalSpan.textContent = curTotals.includesActive
      ? t('today.todayTotalWithActive', {
          duration: formatDurationJa(curTotals.totalMinWithActive),
        })
      : t('today.todayTotal', { duration: formatDurationJa(curTotals.totalMin) });
  }
  updateTodayTotalText();
  if (activeSession) {
    activeTotalTimer = setInterval(updateTodayTotalText, 15000);
  }

  if (parts.length > 0) {
    const cdSpan = document.createElement('span');
    cdSpan.textContent = `${parts[0]} · `;
    subline.append(cdSpan, totalSpan);
  } else {
    subline.appendChild(totalSpan);
  }
  subline.addEventListener('click', () => onNavigate('/record'));
  container.appendChild(subline);

  // P1-1: Week 7 dots (Mon-Sun: filled=studied, half=minline only, thick ring=today, no numbers/x)
  {
    const weekDots = computeWeekDots({ sessions, dayLogs, todayKey, dayStartHour });
    const dotsRow = document.createElement('div');
    dotsRow.className = 'week-dots-row';
    dotsRow.setAttribute('aria-label', '今週の学習状況');
    for (const d of weekDots) {
      const cell = document.createElement('div');
      cell.className = 'week-dot-cell';
      const dot = document.createElement('span');
      dot.className = `week-dot week-dot--${d.state}${d.isToday ? ' is-today' : ''}`;
      dot.setAttribute(
        'aria-label',
        `${d.label}曜日 ${d.state === 'studied' ? '学習済み' : d.state === 'minline' ? '最小ライン' : '未記録'}`
      );
      const lbl = document.createElement('span');
      lbl.className = `week-dot-label${d.isToday ? ' is-today' : ''}`;
      lbl.textContent = d.label;
      cell.append(dot, lbl);
      dotsRow.appendChild(cell);
    }
    container.appendChild(dotsRow);
  }

  // 0. Lightweight Carryover Reset Bar (P1-2d: default/first action is "予定へ戻す")
  if (!dayLog.lightMode && carryover.total > 0) {
    const bar = document.createElement('div');
    bar.className = 'carryover-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', t('today.carryoverText', { count: carryover.total }));

    const msg = document.createElement('span');
    msg.className = 'carryover-text tabular';
    msg.textContent = t('today.carryoverText', { count: carryover.total });

    const actions = document.createElement('div');
    actions.className = 'carryover-actions';

    const deferBtn = document.createElement('button');
    deferBtn.type = 'button';
    deferBtn.className = 'carryover-btn carryover-btn--defer carryover-btn--default pressable';
    deferBtn.textContent = '予定へ戻す';
    deferBtn.addEventListener('click', async () => {
      try {
        const addedHiddenIds = await deferCarryoverItemsToPlan(store, todayKey, carryover);
        onRefresh();
        showToast('予定へ戻しました', {
          actionLabel: t('today.toastUndo'),
          durationMs: 4000,
          onAction: async () => {
            await undoCarryoverAction(store, todayKey, addedHiddenIds);
            onRefresh();
          },
        });
      } catch {
        showToast(t('common.storageFullError'));
      }
    });

    const carryBtn = document.createElement('button');
    carryBtn.type = 'button';
    carryBtn.className = 'carryover-btn carryover-btn--carry pressable';
    carryBtn.textContent = t('today.carryoverCarry');
    carryBtn.addEventListener('click', async () => {
      try {
        await carryOverItemsToToday(store, todayKey);
        onRefresh();
        showToast(t('today.carryoverToastCarried'), {
          actionLabel: t('today.toastUndo'),
          durationMs: 4000,
          onAction: async () => {
            await undoCarryoverAction(store, todayKey, []);
            onRefresh();
          },
        });
      } catch {
        showToast(t('common.storageFullError'));
      }
    });

    actions.append(deferBtn, carryBtn);
    bar.append(msg, actions);
    container.appendChild(bar);
  }

  // 1. P0-2 Hero "次の一手" Card (always present; sole black CTA on Today screen; P1-2a Welcome-Back card)
  if (!dayLog.lightMode) {
    const nextAction = pickNextAction(
      {
        activeSession,
        sessions,
        tasks,
        todos,
        unitProgress,
        quizAttempts,
        pack,
        dayLog,
        settings,
        todayKey,
        deadlineDayKey: calendarDayKey,
        overrideKey: heroOverrideKey,
      },
      now
    );

    const heroSec = document.createElement('section');
    heroSec.className = 'section-block today-hero-wrap';
    heroSec.setAttribute('aria-label', '次の一手');

    const card = document.createElement('article');
    card.className = 'hero-next-card';

    if (nextAction.isWelcomeBack) {
      const head = document.createElement('div');
      head.className = 'hero-next-head';
      const titleEl = document.createElement('h2');
      titleEl.className = 'hero-next-title';
      titleEl.textContent = 'おかえりなさい';
      head.appendChild(titleEl);

      const sub = document.createElement('p');
      sub.className = 'hero-next-memo';
      sub.textContent = nextAction.primary
        ? `まずは「${nextAction.primary.title}」から軽く再開できます。`
        : 'まずは5分だけ、気軽に始めましょう。';

      const actions = document.createElement('div');
      actions.className = 'hero-next-actions';
      const startBtn = document.createElement('button');
      startBtn.type = 'button';
      startBtn.className = 'btn btn-primary btn-lg pressable hero-next-cta';
      startBtn.textContent = '▶ 5分だけ始める';
      startBtn.addEventListener('click', () => {
        const rect = card.getBoundingClientRect();
        const target = nextAction.primary;
        onStartSession({
          trackId: target?.trackId || 'exam',
          ref: target?.ref || { type: 'minline', id: 'minline', title: 'まずは5分だけ' },
          prevPosition: target?.position || null,
          expandRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
        });
      });
      actions.appendChild(startBtn);
      card.append(head, sub, actions);
    } else if (nextAction.allDone || !nextAction.primary) {
      const head = document.createElement('div');
      head.className = 'hero-next-head';
      const titleEl = document.createElement('h2');
      titleEl.className = 'hero-next-title';
      titleEl.textContent = '今日はここまでで十分です';
      head.appendChild(titleEl);

      const actions = document.createElement('div');
      actions.className = 'hero-next-actions';
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'btn btn-secondary pressable';
      moreBtn.textContent = 'もう1つやる';
      moreBtn.addEventListener('click', () => {
        const fallbackUnit = pack?.units?.[0];
        const rect = card.getBoundingClientRect();
        onStartSession({
          trackId: 'exam',
          ref: fallbackUnit
            ? { type: 'unit', id: fallbackUnit.id, packId: pack.packId, title: fallbackUnit.title }
            : { type: 'minline', id: 'minline', title: 'もう1つ進める' },
          expandRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
        });
      });
      actions.appendChild(moreBtn);
      card.append(head, actions);
    } else {
      const p = nextAction.primary;
      const line1 = document.createElement('div');
      line1.className = 'hero-next-head';
      const iconWrap = document.createElement('span');
      iconWrap.className = 'hero-next-icon';
      iconWrap.appendChild(createTrackShape(p.trackId || 'exam'));
      const titleEl = document.createElement('h2');
      titleEl.className = 'hero-next-title';
      titleEl.textContent = p.title;
      const reasonEl = document.createElement('span');
      reasonEl.className = 'hero-next-reason';
      reasonEl.textContent = p.reason;
      line1.append(iconWrap, titleEl, reasonEl);
      card.appendChild(line1);

      if (p.nextStep) {
        const line2 = document.createElement('p');
        line2.className = 'hero-next-memo';
        line2.textContent = t('today.nextStepPrefix', { text: p.nextStep });
        card.appendChild(line2);
      }

      const actions = document.createElement('div');
      actions.className = 'hero-next-actions';

      const startBtn = document.createElement('button');
      startBtn.type = 'button';
      startBtn.className = 'btn btn-primary btn-lg pressable hero-next-cta';
      startBtn.textContent = p.ctaLabel || '▶ 始める';
      startBtn.addEventListener('click', () => {
        const rect = card.getBoundingClientRect();
        if (p.tier === 'active') {
          onNavigate('/session');
          return;
        }
        onStartSession({
          trackId: p.trackId || 'exam',
          ref: p.ref,
          prevPosition: p.position || null,
          expandRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
        });
      });
      actions.appendChild(startBtn);

      const subRow = document.createElement('div');
      subRow.className = 'hero-next-subrow';

      const visualHref = p.unitId ? resolveVisualHrefForUnit(p.unitId, settings, pack) : null;
      if (visualHref) {
        const visLink = document.createElement('a');
        visLink.className = 'btn btn-secondary btn-sm pressable hero-visual-btn';
        visLink.href = appendTodayBackParams(visualHref);
        visLink.textContent = '▶ 図で見る（1分）';
        subRow.appendChild(visLink);
      }

      if (nextAction.swapCandidates.length > 0) {
        const swapBtn = document.createElement('button');
        swapBtn.type = 'button';
        swapBtn.className = 'text-link-btn pressable hero-swap-btn';
        swapBtn.textContent = '別のにする';
        swapBtn.addEventListener('click', () => {
          openSheet({
            title: '次の一手を選ぶ',
            content: ({ close }) => {
              const ul = document.createElement('ul');
              ul.className = 'row-list';
              for (const cand of nextAction.swapCandidates) {
                const li = document.createElement('li');
                li.className = 'row-item';
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'row-body row-body--no-check pressable pressable-surface';
                const main = document.createElement('span');
                main.className = 'row-main';
                const shape = document.createElement('span');
                shape.className = 'row-shape-wrap';
                shape.appendChild(createTrackShape(cand.trackId || 'exam'));
                const txt = document.createElement('span');
                txt.className = 'row-text';
                const tt = document.createElement('span');
                tt.className = 'row-title';
                tt.textContent = cand.title;
                const sb = document.createElement('span');
                sb.className = 'row-subtitle';
                sb.textContent = cand.reason;
                txt.append(tt, sb);
                main.append(shape, txt);
                btn.appendChild(main);
                btn.addEventListener('click', () => {
                  heroOverrideKey = cand.key;
                  close('swap');
                  onRefresh();
                });
                li.appendChild(btn);
                ul.appendChild(li);
              }
              return ul;
            },
          });
        });
        subRow.appendChild(swapBtn);
      }

      if (subRow.childElementCount > 0) {
        card.append(actions, subRow);
      } else {
        card.appendChild(actions);
      }
    }

    heroSec.appendChild(card);

    // P1-1: Today's 1 Question (rotates at 4am, checks off & collapses once solved today)
    const dailyQ = pickTodaysQuestion({
      unitProgress,
      quizAttempts,
      pack,
      todayKey,
      dayStartHour,
    });
    if (dailyQ) {
      const effectiveLinks = resolveEffectiveLinks(settings?.links, pack);
      const quizBase = sanitizeAllowedHref(effectiveLinks.quizBase);
      const solvedDailyToday =
        Boolean(dayLog?.dailyQuestionDone) ||
        quizAttempts.some((a) => {
          if (!a || a.deletedAt || a.u !== dailyQ.unitId || !a.at) return false;
          const d = new Date(a.at);
          return !Number.isNaN(d.getTime()) && getDayKey(d, dayStartHour) === todayKey;
        });

      const dqCard = document.createElement('div');
      dqCard.className = `daily-q-card${solvedDailyToday ? ' is-done' : ''}`;
      if (solvedDailyToday) {
        const doneLine = document.createElement('span');
        doneLine.className = 'daily-q-done';
        doneLine.textContent = `✓ 今日の1問（${dailyQ.title}）完了`;
        dqCard.appendChild(doneLine);
      } else {
        const dqInfo = document.createElement('div');
        dqInfo.className = 'daily-q-info';
        const dqLbl = document.createElement('span');
        dqLbl.className = 'daily-q-label';
        dqLbl.textContent = '今日の1問';
        const dqTitle = document.createElement('span');
        dqTitle.className = 'daily-q-title';
        dqTitle.textContent = dailyQ.title;
        dqInfo.append(dqLbl, dqTitle);

        if (quizBase) {
          const dqBtn = document.createElement('a');
          dqBtn.className = 'btn btn-secondary btn-sm pressable';
          try {
            const qu = new URL(quizBase);
            qu.searchParams.set('unit', dailyQ.unitId);
            qu.searchParams.set('n', '1');
            qu.searchParams.set('from', 'note');
            if (typeof window !== 'undefined' && /^https?:|^file:/.test(window.location.href)) {
              qu.searchParams.set('back', window.location.href);
            }
            dqBtn.href = qu.href;
          } catch {
            dqBtn.href = quizBase;
          }
          dqBtn.textContent = '1問解く ›';
          dqCard.append(dqInfo, dqBtn);
        } else {
          dqCard.appendChild(dqInfo);
        }
      }
      heroSec.appendChild(dqCard);
    }

    container.appendChild(heroSec);
  }

  // 2. Main 3 Sections (hidden in light mode)
  if (!dayLog.lightMode) {
    const grid = document.createElement('div');
    grid.className = 'today-grid';

    const leftCol = document.createElement('div');
    leftCol.className = 'today-col-left';

    const rightCol = document.createElement('div');
    rightCol.className = 'today-col-right';

    // === SECTION 1: Todo・課題 (Left Column on 820px+) ===
    {
      const sec = document.createElement('section');
      sec.className = 'section-block';
      sec.dataset.section = 'todo-assignments';

      const ta = sections.todoAndAssignments;
      const activeCount = ta.openTodos.length + ta.assignments.length;

      const secHead = document.createElement('div');
      secHead.className = 'section-heading';
      const h2 = document.createElement('h2');
      h2.className = 'section-title';
      h2.textContent = t('today.sectionTodoAssignment');
      if (activeCount > 0) {
        const countEl = document.createElement('span');
        countEl.className = 'section-count';
        countEl.textContent = `${activeCount}件`;
        secHead.append(h2, countEl);
      } else {
        secHead.appendChild(h2);
      }
      sec.appendChild(secHead);

      // Inline Todo add form (title 17px + optional memo 17px + submit >=44px)
      const todoForm = document.createElement('form');
      todoForm.className = 'todo-add-form';
      todoForm.noValidate = true;

      const titleRow = document.createElement('div');
      titleRow.className = 'todo-add-row';

      const titleInput = document.createElement('input');
      titleInput.type = 'text';
      titleInput.className = 'todo-add-input';
      titleInput.placeholder = t('today.todoAddPlaceholder');
      titleInput.setAttribute('aria-label', t('today.todoAddAria'));
      titleInput.autocomplete = 'off';

      const addTodoBtn = document.createElement('button');
      addTodoBtn.type = 'submit';
      addTodoBtn.className = 'btn btn-secondary btn-sm pressable todo-add-submit';
      addTodoBtn.textContent = t('today.todoAddBtn');

      titleRow.append(titleInput, addTodoBtn);

      const memoRow = document.createElement('div');
      memoRow.className = 'todo-memo-row';
      const memoInput = document.createElement('input');
      memoInput.type = 'text';
      memoInput.className = 'todo-memo-input';
      memoInput.placeholder = t('today.todoMemoPlaceholder');
      memoInput.setAttribute('aria-label', t('today.todoMemoAria'));
      memoInput.autocomplete = 'off';
      memoRow.appendChild(memoInput);

      todoForm.append(titleRow, memoRow);

      let submittingTodo = false;
      async function submitNewTodo() {
        if (submittingTodo) return;
        const title = titleInput.value.trim();
        if (!title) {
          titleInput.focus();
          return;
        }
        submittingTodo = true;
        addTodoBtn.disabled = true;
        const nowIso = formatLocalISO(new Date());
        const memo = memoInput.value.trim() || null;
        try {
          await store.put('todos', {
            id: createId('td'),
            deviceId: meta?.deviceId ?? null,
            title,
            memo,
            done: false,
            doneAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            deletedAt: null,
          });
          showToast(t('today.todoToastAdded'));
          onRefresh();
        } catch {
          submittingTodo = false;
          addTodoBtn.disabled = false;
          showToast(t('common.storageFullError'));
        }
      }

      titleInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          submitNewTodo();
        }
      });
      memoInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          submitNewTodo();
        }
      });
      todoForm.addEventListener('submit', (e) => {
        e.preventDefault();
        submitNewTodo();
      });

      sec.appendChild(todoForm);

      function makeTodoRow(todo) {
        return createRow({
          title: todo.title,
          subtitle: todo.memo || null,
          trackId: null,
          checked: Boolean(todo.done),
          showChevron: false,
          checkAriaLabel: todo.done
            ? t('today.uncheckAria', { title: todo.title })
            : t('today.checkAria', { title: todo.title }),
          onClick: () => {
            openTodoEditSheet({ todo, store, onRefresh });
          },
          onCheck: (ctx) => handleToggleTodo(todo, ctx),
        });
      }

      // Open Todos (visible up to 5)
      if (ta.visibleTodos.length > 0) {
        const todoUl = document.createElement('ul');
        todoUl.className = 'row-list today-sublist';
        for (const td of ta.visibleTodos) {
          todoUl.appendChild(makeTodoRow(td));
        }
        sec.appendChild(todoUl);
      }

      // 6th+ open Todos collapsed in native <details>
      if (ta.overflowTodos.length > 0) {
        const moreDetails = document.createElement('details');
        moreDetails.className = 'collapse-details today-sublist';
        const moreSummary = document.createElement('summary');
        moreSummary.className = 'collapse-summary pressable';
        moreSummary.textContent = t('today.todoMoreSummary', {
          count: ta.overflowTodos.length,
        });
        moreDetails.appendChild(moreSummary);

        const moreUl = document.createElement('ul');
        moreUl.className = 'row-list';
        for (const td of ta.overflowTodos) {
          moreUl.appendChild(makeTodoRow(td));
        }
        moreDetails.appendChild(moreUl);
        sec.appendChild(moreDetails);
      }

      // Assignments sub-block (max 5, sorted by dueOn asc including overdue)
      const assignSubHead = document.createElement('div');
      assignSubHead.className = 'subsection-heading';
      const assignLabel = document.createElement('h3');
      assignLabel.className = 'subsection-title';
      assignLabel.textContent = t('today.subAssignments');
      assignSubHead.appendChild(assignLabel);
      sec.appendChild(assignSubHead);

      if (ta.assignments.length > 0) {
        const assignUl = document.createElement('ul');
        assignUl.className = 'row-list';
        const trackLbl = resolveTrackLabel('assignment', settings, pack);

        for (const item of ta.assignments) {
          const li = document.createElement('li');
          li.className = 'action-row';

          const top = document.createElement('div');
          top.className = 'action-row-top';

          top.appendChild(
            createCheckButton({
              checked: false,
              ariaLabel: t('today.checkAria', { title: item.title }),
              onClick: ({ checkBtn }) => handleCompleteItem(item, checkBtn),
            })
          );

          const bodyBtn = document.createElement('button');
          bodyBtn.type = 'button';
          bodyBtn.className = 'action-row-body pressable pressable-surface';

          const shapeWrap = document.createElement('span');
          shapeWrap.className = 'row-shape-wrap';
          shapeWrap.appendChild(createTrackShape('assignment', { ariaLabel: trackLbl }));

          const textWrap = document.createElement('span');
          textWrap.className = 'row-text';

          const titleEl = document.createElement('span');
          titleEl.className = 'row-title';
          titleEl.textContent = item.title;
          textWrap.appendChild(titleEl);

          // Subtitle with inline badge first (UX §6, §7 T10)
          const remoteStatus = item.task?.sync?.remoteStatus || null;
          const hasResubBadge = remoteStatus === 'resubmission_required';
          const hasUnverifiedBadge = remoteStatus === 'unverified_exam';
          const hasDueBadge = item.badge === 'overdue' || item.badge === 'dueToday';
          const hasBadge = hasDueBadge || hasResubBadge || hasUnverifiedBadge;
          const dateParts = [];
          if (item.dueOn) {
            const shortDate = formatShortDateJa(item.dueOn);
            const dueTime = formatDueTimeForTask(item.task?.dueAt, item.dueOn);
            dateParts.push(dueTime ? `${shortDate} ${dueTime}` : shortDate);
          }
          if (!hasDueBadge && typeof item.daysLeft === 'number') {
            dateParts.push(t('today.daysLeft', { days: item.daysLeft }));
          }
          if (item.task?.sync?.missingSince) {
            dateParts.push(t('sync.missingNote'));
          }
          if (hasBadge || dateParts.length > 0) {
            const subEl = document.createElement('span');
            subEl.className = 'row-subtitle tabular';
            if (hasResubBadge) {
              const b = document.createElement('span');
              b.className = 'badge badge--danger';
              b.textContent = t('sync.badgeResubmission');
              subEl.appendChild(b);
            }
            if (item.badge === 'overdue') {
              const b = document.createElement('span');
              b.className = 'badge badge--solid';
              b.textContent = t('today.badgeOverdue');
              subEl.appendChild(b);
            } else if (item.badge === 'dueToday') {
              const b = document.createElement('span');
              b.className = 'badge badge--outline';
              b.textContent = t('today.badgeDueToday');
              subEl.appendChild(b);
            }
            if (hasUnverifiedBadge) {
              const b = document.createElement('span');
              b.className = 'badge badge--outline';
              b.textContent = t('sync.badgeUnverifiedExam');
              subEl.appendChild(b);
            }
            if (dateParts.length > 0) {
              const dt = document.createElement('span');
              dt.className = 'row-subtitle-text';
              dt.textContent = dateParts.join(' · ');
              subEl.appendChild(dt);
            }
            textWrap.appendChild(subEl);
          }

          bodyBtn.append(shapeWrap, textWrap);
          bodyBtn.addEventListener('click', () => {
            openItemDetailSheet({ item, settings, pack, onStartSession });
          });
          attachLongPress(bodyBtn, () => {
            openRowContextSheet({
              item,
              store,
              dayLogs,
              todayKey,
              settings,
              pack,
              onStartSession,
              onRefresh,
            });
          });
          top.appendChild(bodyBtn);

          const startBtn = document.createElement('button');
          startBtn.type = 'button';
          startBtn.className = 'btn btn-sm action-start-btn pressable';
          startBtn.append(createIcon('play', { size: 12 }), document.createTextNode(t('today.startBtn')));
          startBtn.addEventListener('click', () => {
            onStartSession({
              trackId: 'assignment',
              ref: { ...item.ref, title: item.title },
              prevPosition: item.task?.position || null,
            });
          });
          top.appendChild(startBtn);

          li.appendChild(top);
          assignUl.appendChild(li);
        }
        sec.appendChild(assignUl);
      } else if (ta.completedAssignments.length === 0) {
        sec.appendChild(
          createSectionEmptyRow({
            message: t('today.assignmentEmptyHint'),
            actionLabel: t('today.emptyAction'),
            onAction: () => {
              openAddTaskSheet({
                store,
                todayKey: calendarDayKey,
                defaultTrack: 'assignment',
                onSaved: onRefresh,
              });
            },
          })
        );
      }

      // Overflow link: "他N件の締切 ›" (or "他N件の課題 ›")
      if (ta.otherDeadlineCount > 0) {
        const overflowBtn = document.createElement('button');
        overflowBtn.type = 'button';
        overflowBtn.className = 'today-overflow-link pressable tabular';
        overflowBtn.textContent = t('today.otherDeadlinesLink', {
          count: ta.otherDeadlineCount,
        });
        overflowBtn.addEventListener('click', () => navigateToPlan('assignment'));
        sec.appendChild(overflowBtn);
      } else if (ta.otherAssignmentCount > 0) {
        const overflowBtn = document.createElement('button');
        overflowBtn.type = 'button';
        overflowBtn.className = 'today-overflow-link pressable tabular';
        overflowBtn.textContent = t('today.otherAssignmentsLink', {
          count: ta.otherAssignmentCount,
        });
        overflowBtn.addEventListener('click', () => navigateToPlan('assignment'));
        sec.appendChild(overflowBtn);
      }

      // Completed-today items (Todos + Assignments) collapsed in <details> (UX §7 T9)
      const totalCompletedTa = ta.completedTodos.length + ta.completedAssignments.length;
      if (totalCompletedTa > 0) {
        const compDetails = document.createElement('details');
        compDetails.className = 'collapse-details today-sublist';
        const compSummary = document.createElement('summary');
        compSummary.className = 'collapse-summary pressable';
        compSummary.textContent = t('today.completedSummary', { count: totalCompletedTa });
        compDetails.appendChild(compSummary);

        const compUl = document.createElement('ul');
        compUl.className = 'row-list';
        const trackLbl = resolveTrackLabel('assignment', settings, pack);

        for (const td of ta.completedTodos) {
          compUl.appendChild(makeTodoRow(td));
        }

        for (const item of ta.completedAssignments) {
          compUl.appendChild(
            createRow({
              title: item.title,
              trackId: 'assignment',
              trackLabel: trackLbl,
              checked: true,
              showChevron: false,
              checkAriaLabel: t('today.uncheckAria', { title: item.title }),
              onClick: () => {
                openItemDetailSheet({ item, settings, pack, onStartSession });
              },
              onCheck: () => handleUncompleteItem(item),
            })
          );
        }
        compDetails.appendChild(compUl);
        sec.appendChild(compDetails);
      }

      leftCol.appendChild(sec);
    }

    // === SECTION 2: Exam / pack.tabLabel (Right Column Top on 820px+) ===
    {
      const sec = document.createElement('section');
      sec.className = 'section-block';
      sec.dataset.section = 'exam';

      const ex = sections.exam;
      const secHead = document.createElement('div');
      secHead.className = 'section-heading';
      const h2 = document.createElement('h2');
      h2.className = 'section-title';
      h2.textContent = mapTabLabel;
      secHead.appendChild(h2);
      if (ex.items.length > 0) {
        const countEl = document.createElement('span');
        countEl.className = 'section-count';
        countEl.textContent = `${ex.items.length}件`;
        secHead.appendChild(countEl);
      }
      // Inline navigation link to Unit Map tab (UX §7 T8)
      const mapNavBtn = document.createElement('button');
      mapNavBtn.type = 'button';
      mapNavBtn.className = 'section-nav-link section-nav-link--inline pressable';
      mapNavBtn.textContent = t('today.examAllLink', { label: mapTabLabel });
      mapNavBtn.addEventListener('click', () => onNavigate('/map'));
      secHead.appendChild(mapNavBtn);
      sec.appendChild(secHead);

      if (ex.items.length > 0) {
        const ul = document.createElement('ul');
        ul.className = 'row-list';

        for (const item of ex.items) {
          const li = document.createElement('li');
          li.className = 'action-row';

          const top = document.createElement('div');
          top.className = 'action-row-top';

          const checkBtn = createCheckButton({
            checked: false,
            ariaLabel: t('today.checkAria', { title: item.title }),
            onClick: ({ checkBtn: btn }) => handleCompleteItem(item, btn),
          });
          top.appendChild(checkBtn);

          const bodyBtn = document.createElement('button');
          bodyBtn.type = 'button';
          bodyBtn.className = 'action-row-body pressable pressable-surface';

          const shapeWrap = document.createElement('span');
          shapeWrap.className = 'row-shape-wrap';
          shapeWrap.appendChild(createTrackShape('exam', { ariaLabel: mapTabLabel }));

          const textWrap = document.createElement('span');
          textWrap.className = 'row-text';

          const titleEl = document.createElement('span');
          titleEl.className = 'row-title';
          titleEl.textContent = item.title;
          textWrap.appendChild(titleEl);

          if (item.isReview) {
            const subEl = document.createElement('span');
            subEl.className = 'row-subtitle tabular';
            const reasons = Array.isArray(item.reviewReasons) ? item.reviewReasons : ['due'];
            if (reasons.includes('quiz_wrong')) {
              const qb = document.createElement('span');
              qb.className = 'badge badge--solid';
              qb.textContent = t('today.badgeQuizWrong');
              subEl.appendChild(qb);
            }
            if (reasons.includes('due')) {
              const b = document.createElement('span');
              b.className = item.badge === 'overdue' ? 'badge badge--solid' : 'badge badge--outline';
              b.textContent = item.badge === 'overdue' ? t('today.badgeOverdue') : t('today.badgeReviewDue');
              subEl.appendChild(b);
            }
            if (item.dueOn) {
              const dt = document.createElement('span');
              dt.className = 'row-subtitle-text';
              dt.textContent = formatShortDateJa(item.dueOn);
              subEl.appendChild(dt);
            }
            textWrap.appendChild(subEl);
          } else if (item.unit?.field) {
            const subEl = document.createElement('span');
            subEl.className = 'row-subtitle';
            const ft = document.createElement('span');
            ft.className = 'row-subtitle-text';
            ft.textContent = item.unit.field;
            subEl.appendChild(ft);
            textWrap.appendChild(subEl);
          }

          bodyBtn.append(shapeWrap, textWrap);
          bodyBtn.addEventListener('click', () => {
            openItemDetailSheet({ item, settings, pack, onStartSession });
          });
          attachLongPress(bodyBtn, () => {
            openRowContextSheet({
              item,
              store,
              dayLogs,
              todayKey,
              settings,
              pack,
              onStartSession,
              onRefresh,
            });
          });
          top.appendChild(bodyBtn);

          const startBtn = document.createElement('button');
          startBtn.type = 'button';
          startBtn.className = 'btn btn-sm action-start-btn pressable';
          startBtn.append(createIcon('play', { size: 12 }), document.createTextNode(t('today.startBtn')));
          startBtn.addEventListener('click', () => {
            onStartSession({
              trackId: 'exam',
              ref: { ...item.ref, title: item.title },
              prevPosition: null,
            });
          });
          top.appendChild(startBtn);

          li.appendChild(top);
          ul.appendChild(li);
        }

        sec.appendChild(ul);

        // P1-2b: When more than 3 review items exist, link remaining to Plan tab
        const extraReviews = Math.max(0, (ex.dueReviewCount || 0) - ex.items.length);
        if (extraReviews > 0) {
          const moreRevBtn = document.createElement('button');
          moreRevBtn.type = 'button';
          moreRevBtn.className = 'today-overflow-link pressable tabular';
          moreRevBtn.textContent = `ほかに ${extraReviews}件 ›`;
          moreRevBtn.addEventListener('click', () => onNavigate('/plan'));
          sec.appendChild(moreRevBtn);
        }
      } else if (ex.completedItems.length === 0) {
        const hasPack = Boolean(pack && Array.isArray(pack.units) && pack.units.length > 0);
        sec.appendChild(
          createSectionEmptyRow({
            message: hasPack ? t('today.examEmptyHint') : t('today.examNoPackHint'),
            actionLabel: hasPack ? t('today.examOpenMap') : t('today.examOpenSettings'),
            onAction: () => onNavigate(hasPack ? '/map' : '/settings'),
          })
        );
      }

      // Completed-today units collapsed in <details> (UX §7 T9)
      if (ex.completedItems.length > 0) {
        const compDetails = document.createElement('details');
        compDetails.className = 'collapse-details today-sublist';
        const compSummary = document.createElement('summary');
        compSummary.className = 'collapse-summary pressable';
        compSummary.textContent = t('today.completedSummary', { count: ex.completedItems.length });
        compDetails.appendChild(compSummary);

        const compUl = document.createElement('ul');
        compUl.className = 'row-list';
        for (const item of ex.completedItems) {
          const displayTitle = item.isReview
            ? t('today.reviewPrefix', { title: item.title })
            : item.title;
          compUl.appendChild(
            createRow({
              title: displayTitle,
              trackId: 'exam',
              trackLabel: mapTabLabel,
              checked: true,
              showChevron: false,
              checkAriaLabel: t('today.uncheckAria', { title: displayTitle }),
              onClick: () => {
                openItemDetailSheet({ item, settings, pack, onStartSession });
              },
              onCheck: () => handleUncompleteItem(item),
            })
          );
        }
        compDetails.appendChild(compUl);
        sec.appendChild(compDetails);
      }

      // Fallback clipboard import button for environments where localStorage isn't shared (e.g. iOS standalone PWA)
      if (standalone || quizAttempts.length === 0) {
        const importWrap = document.createElement('div');
        importWrap.className = 'quiz-import-inline-wrap';
        const importBtn = document.createElement('button');
        importBtn.type = 'button';
        importBtn.className = 'text-link-btn pressable';
        importBtn.textContent = t('today.quizImportLink');
        importBtn.addEventListener('click', () => {
          openQuizImportSheet({ store, pack, onImported: () => onRefresh() });
        });
        importWrap.appendChild(importBtn);
        sec.appendChild(importWrap);
      }

      rightCol.appendChild(sec);
    }

    // === SECTION 3: 研究 (Right Column Bottom on 820px+) ===
    {
      const sec = document.createElement('section');
      sec.className = 'section-block';
      sec.dataset.section = 'research';

      const res = sections.research;
      const secHead = document.createElement('div');
      secHead.className = 'section-heading';
      const h2 = document.createElement('h2');
      h2.className = 'section-title';
      h2.textContent = t('today.sectionResearch');
      secHead.appendChild(h2);
      if (res.items.length > 0) {
        const countEl = document.createElement('span');
        countEl.className = 'section-count';
        countEl.textContent = `${res.items.length}件`;
        secHead.appendChild(countEl);
      }
      // Inline navigation link to Plan tab (Research segment, UX §7 T8)
      const planNavBtn = document.createElement('button');
      planNavBtn.type = 'button';
      planNavBtn.className = 'section-nav-link section-nav-link--inline pressable';
      planNavBtn.textContent = t('today.researchAllLink');
      planNavBtn.addEventListener('click', () => navigateToPlan('research'));
      secHead.appendChild(planNavBtn);
      sec.appendChild(secHead);

      const researchLabel = resolveTrackLabel('research', settings, pack);

      if (res.items.length > 0) {
        const ul = document.createElement('ul');
        ul.className = 'row-list';

        for (const item of res.items) {
          const li = document.createElement('li');
          li.className = 'action-row';

          const top = document.createElement('div');
          top.className = 'action-row-top action-row-top--no-check';

          const bodyBtn = document.createElement('button');
          bodyBtn.type = 'button';
          bodyBtn.className = 'action-row-body action-row-body--no-check pressable pressable-surface';

          const shapeWrap = document.createElement('span');
          shapeWrap.className = 'row-shape-wrap';
          shapeWrap.appendChild(createTrackShape('research', { ariaLabel: researchLabel }));

          const textWrap = document.createElement('span');
          textWrap.className = 'row-text';

          const titleEl = document.createElement('span');
          titleEl.className = 'row-title';
          titleEl.textContent = item.title;
          textWrap.appendChild(titleEl);

          if (item.nextStep) {
            const nextEl = document.createElement('span');
            nextEl.className = 'row-subtitle';
            const nt = document.createElement('span');
            nt.className = 'row-subtitle-text';
            nt.textContent = t('today.nextStepPrefix', { text: item.nextStep });
            nextEl.appendChild(nt);
            textWrap.appendChild(nextEl);
          }

          bodyBtn.append(shapeWrap, textWrap);
          bodyBtn.addEventListener('click', () => {
            openItemDetailSheet({ item, settings, pack, onStartSession });
          });
          attachLongPress(bodyBtn, () => {
            openRowContextSheet({
              item,
              store,
              dayLogs,
              todayKey,
              settings,
              pack,
              onStartSession,
              onRefresh,
            });
          });
          top.appendChild(bodyBtn);

          const startBtn = document.createElement('button');
          startBtn.type = 'button';
          startBtn.className = 'btn btn-sm action-start-btn pressable';
          startBtn.append(createIcon('play', { size: 12 }), document.createTextNode(t('today.startBtn')));
          startBtn.addEventListener('click', () => {
            onStartSession({
              trackId: 'research',
              ref: { ...item.ref, title: item.title },
              prevPosition: item.task?.position || null,
            });
          });
          top.appendChild(startBtn);

          li.appendChild(top);
          ul.appendChild(li);
        }

        sec.appendChild(ul);
      } else if (res.completedItems.length === 0) {
        sec.appendChild(
          createSectionEmptyRow({
            message: t('today.researchEmptyHint'),
            actionLabel: t('today.researchAddBtn'),
            onAction: () => {
              openAddTaskSheet({
                store,
                todayKey: calendarDayKey,
                defaultTrack: 'research',
                onSaved: onRefresh,
              });
            },
          })
        );
      }

      // Completed-today research themes collapsed in <details> (UX §7 T9)
      if (res.completedItems.length > 0) {
        const compDetails = document.createElement('details');
        compDetails.className = 'collapse-details today-sublist';
        const compSummary = document.createElement('summary');
        compSummary.className = 'collapse-summary pressable';
        compSummary.textContent = t('today.completedSummary', { count: res.completedItems.length });
        compDetails.appendChild(compSummary);

        const compUl = document.createElement('ul');
        compUl.className = 'row-list';
        for (const item of res.completedItems) {
          compUl.appendChild(
            createRow({
              title: item.title,
              subtitle: item.nextStep ? t('today.nextStepPrefix', { text: item.nextStep }) : null,
              trackId: 'research',
              trackLabel: researchLabel,
              checked: true,
              showChevron: false,
              checkAriaLabel: t('today.uncheckAria', { title: item.title }),
              onClick: () => {
                openItemDetailSheet({ item, settings, pack, onStartSession });
              },
              onCheck: () => handleUncompleteItem(item),
            })
          );
        }
        compDetails.appendChild(compUl);
        sec.appendChild(compDetails);
      }

      // Fallback clipboard import button for environments where localStorage isn't shared (e.g. iOS standalone PWA)
      if (standalone || quizAttempts.length === 0) {
        const importWrap = document.createElement('div');
        importWrap.className = 'quiz-import-inline-wrap';
        const importBtn = document.createElement('button');
        importBtn.type = 'button';
        importBtn.className = 'text-link-btn pressable';
        importBtn.textContent = t('today.quizImportLink');
        importBtn.addEventListener('click', () => {
          openQuizImportSheet({ store, pack, onImported: () => onRefresh() });
        });
        importWrap.appendChild(importBtn);
        sec.appendChild(importWrap);
      }

      rightCol.appendChild(sec);
    }

    grid.append(leftCol, rightCol);
    container.appendChild(grid);
  }

  // 3. Minimal Line + Light Mode toggle (placed inside grid bottom-left on >=600px, bottom on 390px)
  const bottomGroup = document.createElement('div');
  bottomGroup.className = 'today-bottom-group';

  const minLineSec = document.createElement('section');
  minLineSec.className = 'section-block';

  const minHead = document.createElement('div');
  minHead.className = 'section-heading';
  const minH2 = document.createElement('h2');
  minH2.className = 'section-title';
  minH2.textContent = t('today.minLineHeading');
  minHead.appendChild(minH2);
  minLineSec.appendChild(minHead);

  // 1-tap minimal-line suggestion when >= 5 quiz attempts answered today (never auto-records)
  if (todayQuizCount >= MIN_LINE_QUIZ_THRESHOLD && !dayLog.minLineDone) {
    const promptBox = document.createElement('div');
    promptBox.className = 'quiz-minline-prompt tabular';
    promptBox.setAttribute('role', 'status');

    const promptText = document.createElement('p');
    promptText.className = 'quiz-minline-prompt-text';
    promptText.textContent = t('today.quizMinLinePrompt', { count: todayQuizCount });

    const recBtn = document.createElement('button');
    recBtn.type = 'button';
    recBtn.className = 'btn btn-secondary btn-sm pressable';
    recBtn.textContent = t('today.quizMinLineRecordBtn');
    recBtn.addEventListener('click', async () => {
      try {
        await setDayLogMinLineDone(store, todayKey, true);
        onRefresh();
        showToast(t('today.toastMinLineDone'), {
          actionLabel: t('today.toastUndo'),
          durationMs: 4000,
          onAction: async () => {
            await setDayLogMinLineDone(store, todayKey, false);
            onRefresh();
          },
        });
      } catch {
        showToast(t('common.storageFullError'));
      }
    });

    promptBox.append(promptText, recBtn);
    minLineSec.appendChild(promptBox);
  }

  const minLabel =
    settings?.minLine?.label ||
    pack?.defaultMinLine?.label ||
    t('defaults.minLineLabel');
  const minMinutes =
    settings?.minLine?.minutes ??
    pack?.defaultMinLine?.minutes ??
    t('defaults.minLineMinutes');
  const minTitle = `${minLabel} · ${t('today.minLineMeta', { minutes: minMinutes })}`;

  const minLineLinks = resolveSessionLinks({ minLine: true, settings, pack });
  const handleToggleMinLine = async ({ checkBtn } = {}) => {
    const prevDone = Boolean(dayLog.minLineDone);
    const nextDone = !prevDone;
    const parentLi = checkBtn?.closest?.('li') || null;
    if (checkBtn) {
      checkBtn.classList.toggle('is-checked', nextDone);
      checkBtn.setAttribute('aria-pressed', nextDone ? 'true' : 'false');
      if (nextDone) checkBtn.classList.add('just-checked');
    }
    if (parentLi) {
      parentLi.classList.toggle('is-checked', nextDone);
    }
    try {
      await setDayLogMinLineDone(store, todayKey, nextDone);
      const refreshTimer = setTimeout(() => {
        onRefresh();
      }, 240);
      pendingRefreshTimers.push(refreshTimer);
      showToast(nextDone ? t('today.toastMinLineDone') : t('today.toastMinLineUndone'), {
        actionLabel: t('today.toastUndo'),
        durationMs: 4000,
        onAction: async () => {
          clearTimeout(refreshTimer);
          await setDayLogMinLineDone(store, todayKey, prevDone);
          onRefresh();
        },
      });
    } catch {
      if (checkBtn) {
        checkBtn.classList.toggle('is-checked', prevDone);
        checkBtn.classList.remove('just-checked');
        checkBtn.setAttribute('aria-pressed', prevDone ? 'true' : 'false');
      }
      if (parentLi) {
        parentLi.classList.toggle('is-checked', prevDone);
      }
      showToast(t('common.storageFullError'));
    }
  };
  const startMinLineSession = () => {
    onStartSession({
      trackId: 'exam',
      ref: { type: 'minline', id: 'minline', title: minLabel },
      prevPosition: null,
    });
  };

  const minUl = document.createElement('ul');
  minUl.className = 'row-list';
  {
    const li = document.createElement('li');
    li.className = `action-row${dayLog.minLineDone ? ' is-checked' : ''}`;

    const top = document.createElement('div');
    top.className = 'action-row-top';

    top.appendChild(
      createCheckButton({
        checked: Boolean(dayLog.minLineDone),
        ariaLabel: t('today.minLineCheckAria'),
        onClick: handleToggleMinLine,
      })
    );

    const bodyStatic = document.createElement('div');
    bodyStatic.className = 'action-row-body action-row-body--static';
    const textWrap = document.createElement('span');
    textWrap.className = 'row-text';
    const titleEl = document.createElement('span');
    titleEl.className = 'row-title';
    titleEl.textContent = minTitle;
    textWrap.appendChild(titleEl);
    bodyStatic.appendChild(textWrap);
    top.appendChild(bodyStatic);

    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'btn btn-sm action-start-btn pressable';
    startBtn.append(createIcon('play', { size: 12 }), document.createTextNode(t('today.startBtn')));
    startBtn.addEventListener('click', startMinLineSession);
    top.appendChild(startBtn);

    li.appendChild(top);

    const linksEl = createLinksRow(minLineLinks);
    if (linksEl) {
      li.appendChild(linksEl);
    }
    minUl.appendChild(li);
  }
  minLineSec.appendChild(minUl);
  bottomGroup.appendChild(minLineSec);

  // 4. Light Mode toggle button
  const lightWrap = document.createElement('div');
  lightWrap.className = 'light-mode-wrap';
  const lightBtn = document.createElement('button');
  lightBtn.type = 'button';
  lightBtn.className = 'text-link-btn pressable';
  lightBtn.textContent = dayLog.lightMode ? t('today.lightModeOff') : t('today.lightModeOn');
  lightBtn.addEventListener('click', async () => {
    await store.put('dayLogs', { ...dayLog, lightMode: !dayLog.lightMode });
    onRefresh();
  });
  lightWrap.appendChild(lightBtn);
  bottomGroup.appendChild(lightWrap);

  const existingGrid = container.querySelector('.today-grid');
  if (existingGrid) {
    existingGrid.appendChild(bottomGroup);
  } else {
    bottomGroup.classList.add('today-bottom-group--standalone');
    container.appendChild(bottomGroup);
  }

  // 5. Unexported sessions backup notice at bottom of Today screen (1-line)
  if (unexportedCount >= UNEXPORTED_SESSION_WARN_THRESHOLD) {
    const preparedExport = prepareExportPackage(store);
    const backupBar = document.createElement('div');
    backupBar.className = 'backup-notice-bar backup-notice-bar--today tabular';
    backupBar.setAttribute('role', 'status');

    const msg = document.createElement('span');
    msg.className = 'backup-notice-text';
    msg.textContent = t('settings.unexportedBanner', { count: unexportedCount });

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-secondary btn-sm pressable';
    btn.textContent = t('settings.exportBtn');
    btn.addEventListener('click', () => {
      runPreparedExport(store, preparedExport).then((res) => {
        if (res.method === 'cancelled') return;
        if (res.method === 'clipboard') {
          showToast(t('settings.toastExportCopied'));
          onRefresh();
          return;
        }
        if (res.method === 'share' || res.method === 'download') {
          showToast(t('settings.toastExported'));
          onRefresh();
          return;
        }
        showToast(t('settings.toastExportFailed'));
      });
    });

    backupBar.append(msg, btn);
    container.appendChild(backupBar);
  }

  return {
    destroy() {
      for (const timer of pendingRefreshTimers) clearTimeout(timer);
      if (activeTotalTimer) clearInterval(activeTotalTimer);
    },
  };
}
