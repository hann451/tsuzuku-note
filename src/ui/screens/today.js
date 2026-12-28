import {
  resolveEffectiveLinks,
  resolveMapTabLabel,
  resolveOfficialExamResource,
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
  computeDailyScoreDelta,
  validateMockResult,
} from '../../domain/estimate.js';
import {
  computeTodayOneMove,
  persistTodayOneMovePlan,
  shouldShowStandaloneMinLineRow,
  syncMinLineFromPlan,
} from '../../domain/phase.js';
import {
  countQuizAttemptsOnDay,
  MIN_LINE_QUIZ_THRESHOLD,
  resolveVisualHrefForUnit,
} from '../../domain/quiz.js';
import {
  shouldShowQuizImportBanner,
  tryImportQuizFromClipboardOrFallback,
} from '../../domain/quizBridge.js';
import { applySelfRatingToSchedule } from '../../domain/review.js';
import { resolveStepAction } from './today-actions.js';
import {
  countUnexportedSessions,
  UNEXPORTED_SESSION_WARN_THRESHOLD,
} from '../../domain/streak.js';
import {
  addCompletedTodayEntry,
  addDayLogListId,
  carryOverItemsToToday,
  computeCarryoverItems,
  computeTodaySections,
  computeTodayTotals,
  deferCarryoverItemsToPlan,
  mutateDayLog,
  pickMoreActionTarget,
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
import { openQuizImportSheet } from '../components/quiz-import.js';
import { createRow } from '../components/row.js';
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
 * Open unified quick-add sheet (Usable1 P1-7: Todo | 課題 | 研究 segmented control, Todo default).
 * For Todo, Enter saves and keeps the sheet open so multiple Todos can be entered back-to-back.
 */
export function openAddTaskSheet({ store, todayKey, defaultTrack = 'todo', onSaved }) {
  let mode = defaultTrack || 'todo';
  let dueOn = null;
  let selectedDueChip = 'none';
  let anyTodoAdded = false;

  openSheet({
    title: '追加',
    onClose: () => {
      if (anyTodoAdded && onSaved) onSaved();
    },
    content: ({ close }) => {
      const form = document.createElement('form');
      form.className = 'sheet-actions-col';
      form.style.gap = '16px';
      form.noValidate = true;

      // Mode segmented control at top: Todo | 課題 | 研究
      const seg = createSegmented({
        ariaLabel: '追加する種類',
        value: mode,
        options: [
          { value: 'todo', label: 'Todo' },
          { value: 'assignment', label: t('tracks.assignment') },
          { value: 'research', label: t('tracks.research') },
        ],
        onChange: (val) => {
          mode = val;
          syncModeFields();
        },
      });
      form.appendChild(seg.el);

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
      titleInput.autocomplete = 'off';
      const errorEl = document.createElement('p');
      errorEl.className = 'field-error';
      errorEl.hidden = true;
      titleField.append(titleLabel, titleInput, errorEl);
      form.appendChild(titleField);

      // Todo optional memo field
      const todoMemoField = document.createElement('div');
      todoMemoField.className = 'field';
      const todoMemoLbl = document.createElement('label');
      todoMemoLbl.className = 'field-label';
      todoMemoLbl.htmlFor = 'add-todo-memo';
      todoMemoLbl.textContent = t('today.todoFieldMemo');
      const todoMemoInput = document.createElement('input');
      todoMemoInput.id = 'add-todo-memo';
      todoMemoInput.type = 'text';
      todoMemoInput.className = 'text-input';
      todoMemoInput.placeholder = t('today.todoMemoPlaceholder');
      todoMemoInput.autocomplete = 'off';
      todoMemoField.append(todoMemoLbl, todoMemoInput);
      form.appendChild(todoMemoField);

      // Due date chips (only for 課題 / 研究)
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

      // Progressive disclosure details (for 課題 / 研究)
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

      function syncModeFields() {
        const isTodo = mode === 'todo';
        titleInput.placeholder = isTodo
          ? t('today.todoAddPlaceholder')
          : t('taskAdd.titlePlaceholder');
        todoMemoField.hidden = !isTodo;
        dueField.hidden = isTodo;
        details.hidden = isTodo;
        errorEl.hidden = true;
      }
      syncModeFields();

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
        errorEl.hidden = true;

        const nowIso = formatLocalISO(new Date());
        if (mode === 'todo') {
          const memo = todoMemoInput.value.trim() || null;
          const snapMeta = store.snapshot()?.meta || {};
          try {
            await store.put('todos', {
              id: createId('td'),
              deviceId: snapMeta.deviceId ?? null,
              title,
              memo,
              done: false,
              doneAt: null,
              createdAt: nowIso,
              updatedAt: nowIso,
              deletedAt: null,
            });
            anyTodoAdded = true;
            titleInput.value = '';
            todoMemoInput.value = '';
            submitting = false;
            submitBtn.disabled = false;
            showToast(t('today.todoToastAdded'));
            titleInput.focus();
          } catch {
            submitting = false;
            submitBtn.disabled = false;
            showToast(t('common.storageFullError'));
          }
          return;
        }

        const estVal = parseInt(estInput.value, 10);
        const record = {
          id: createId('t'),
          trackId: mode,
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
          anyTodoAdded = false;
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
      todoMemoInput.addEventListener('keydown', (e) => {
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

  const activeSession = snap.activeSession || null;
  // P0-2: Call pickNextAction BEFORE computeTodaySections and pass ONLY heroKey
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
  const heroKey = !dayLog.lightMode ? (nextAction.primary?.key || null) : null;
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
    heroKey,
    dayStartHour,
  });
  const unexportedCount = meta?.demoMode
    ? 0
    : countUnexportedSessions(sessions, settings?.lastExportAt);
  const standalone = isStandaloneMode();
  const totals = computeTodayTotals({
    sessions,
    todayKey,
    activeSession,
    nowMs: now.getTime(),
  });
  const isFirstRunEmpty = sessions.filter((s) => s && !s.deletedAt).length === 0;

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
        const reviewed = applySelfRatingToSchedule(prevProgress, 2, todayKey);
        const prevStatus = prevProgress?.status || 'untouched';
        await store.put('unitProgress', {
          ...(prevProgress || {
            passed: false,
            passedAt: null,
            masteredAt: null,
            revisit: false,
            failStreak: 0,
            mandatoryNextDayReview: false,
            lastQuizOutcome: null,
            passSource: null,
            passCycle: { startedAt: null },
            coverage: null,
            legacyReview: null,
          }),
          id: progressId,
          packId: item.ref.packId,
          unitId: item.ref.id,
          ...(prevProgress?.demo === true ? { demo: true } : {}),
          status: prevStatus === 'untouched' ? 'learning' : prevStatus,
          review: reviewed.review,
          lastSelfRating: reviewed.lastSelfRating,
          lastStudiedAt: nowIso,
          totalMin: prevProgress?.totalMin || 0,
          updatedAt: nowIso,
          deletedAt: null,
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

  // P0-1c & Usable2 O-4: Show iOS Safari "Add to Home Screen" 1-line notice AFTER first session,
  // deferred to next day if exam-date prompt was shown today.
  const hasFinishedSession = sessions.some((s) => s && !s.deletedAt && !s.demo);
  if (
    hasFinishedSession &&
    meta?.examPromptDayKey !== todayKey &&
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
    openAddTaskSheet({ store, todayKey: calendarDayKey, defaultTrack: 'todo', onSaved: onRefresh });
  });

  header.append(headerTitleWrap, addBtn);
  container.appendChild(header);

  // Pass roadmap: daily computed 1-move card + anti-laziness continuity metrics
  const deferredUnitIds = Array.isArray(settings?.deferredUnitIds) ? settings.deferredUnitIds : [];
  const oneMove = pack
    ? computeTodayOneMove({
        pack,
        unitProgress,
        quizAttempts,
        mockResults: snap.mockResults || [],
        sessions,
        dayLogs,
        dayLog,
        settings,
        todayKey,
        dayStartHour,
        deferredUnitIds,
      })
    : null;

  // P1-3: Persist locked daily plan once per day (or when phase/examDate changes)
  if (oneMove?.planToPersist) {
    persistTodayOneMovePlan(store, todayKey, oneMove.planToPersist).catch(() => {});
  }
  // P1-4: Idempotently mark minLineDone when step 1 is finished
  if (oneMove?.firstStepDone && !dayLog.minLineDone) {
    syncMinLineFromPlan(store, { todayKey, oneMove }).catch(() => {});
  }

  const dailyScoreDelta = pack
    ? computeDailyScoreDelta({ pack, quizAttempts, todayKey, dayStartHour })
    : { delta: 0, label: null };

  // P1-9 Subline: "今日 {duration}" · "今週 X/7日" · optional exam countdown
  const subline = document.createElement('button');
  subline.type = 'button';
  subline.className = 'today-subline pressable';
  const examCountdownText = settings?.examDate
    ? (() => {
        const days = diffDays(calendarDayKey, settings.examDate);
        return days >= 0 ? t('today.examCountdown', { days }) : null;
      })()
    : null;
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

  subline.appendChild(totalSpan);
  if (oneMove?.continuity) {
    const weekSpan = document.createElement('span');
    weekSpan.className = 'today-subline-week tabular';
    weekSpan.textContent = ` · ${oneMove.continuity.weekLabel}`;
    subline.appendChild(weekSpan);
  }
  if (examCountdownText) {
    const cdSpan = document.createElement('span');
    cdSpan.textContent = ` · ${examCountdownText}`;
    subline.appendChild(cdSpan);
  }
  subline.addEventListener('click', () => onNavigate('/record'));
  container.appendChild(subline);

  // P1-5 B: Fallback quiz import banner when returning within 2 hours with 0 synced attempts
  if (
    pack &&
    shouldShowQuizImportBanner({
      meta,
      quizAttempts,
      nowMs: now.getTime(),
    })
  ) {
    const qBanner = document.createElement('div');
    qBanner.className = 'quiz-import-banner';
    qBanner.setAttribute('role', 'status');

    const qBtn = document.createElement('button');
    qBtn.type = 'button';
    qBtn.className = 'btn btn-secondary btn-sm pressable quiz-import-banner-btn';
    qBtn.textContent = t('today.quizImportBannerBtn');
    qBtn.addEventListener('click', async () => {
      const res = await tryImportQuizFromClipboardOrFallback({
        store,
        pack,
        dayStartHour,
        todayKey,
        onFallbackSheet: () => {
          openQuizImportSheet({
            store,
            pack,
            onImported: () => onRefresh(),
          });
        },
      });
      if (res.imported) {
        showToast(t('quiz.toastImported', { added: res.added, skipped: res.skipped }));
        onRefresh();
      }
    });

    const qDismiss = document.createElement('button');
    qDismiss.type = 'button';
    qDismiss.className = 'home-screen-dismiss-btn pressable';
    qDismiss.textContent = t('today.quizImportBannerDismiss');
    qDismiss.addEventListener('click', async () => {
      await store.putMeta({ lastQuizOpenedAt: null });
      qBanner.remove();
    });

    qBanner.append(qBtn, qDismiss);
    container.appendChild(qBanner);
  }

  // One-time 3rd-day habit prompt ("いつやることが多いですか") — dismissible, never nagging
  if (
    oneMove?.continuity?.showThirdDayPrompt &&
    !meta?.thirdDayHabitDismissed &&
    !settings?.preferredStudySlot
  ) {
    const habitBar = document.createElement('div');
    habitBar.className = 'habit-prompt-bar';
    const habitQ = document.createElement('span');
    habitQ.className = 't-footnote';
    habitQ.textContent = '3日目です。いつやることが多いですか？（任意）';
    const habitBtns = document.createElement('div');
    habitBtns.className = 'habit-prompt-chips';
    for (const slot of ['朝', '昼', '夜', '答えない']) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-secondary btn-sm pressable';
      b.textContent = slot;
      b.addEventListener('click', async () => {
        if (slot !== '答えない') {
          await store.putSettings({ preferredStudySlot: slot });
        }
        await store.putMeta({ thirdDayHabitDismissed: true });
        habitBar.remove();
      });
      habitBtns.appendChild(b);
    }
    habitBar.append(habitQ, habitBtns);
    container.appendChild(habitBar);
  }

  // Audit2 P1-3: Show 1-line exam date prompt on the day after the first session (instead of first reflection sheet)
  if (!settings?.examDate && hasFinishedSession && meta?.firstSessionDayKey && meta.firstSessionDayKey < todayKey) {
    const examLink = document.createElement('button');
    examLink.type = 'button';
    examLink.className = 'today-exam-prompt-link pressable';
    examLink.textContent = '試験日を入れると残り日数が出ます ›';
    examLink.addEventListener('click', () => onNavigate('/settings'));
    container.appendChild(examLink);
  }

  // 1. Hero Card: When exam pack is loaded, render the unified "今日の1手" card (1 primary CTA on 390px)
  // If an active session is running, show quick-return banner above it.
  if (!dayLog.lightMode && oneMove && oneMove.steps.length > 0) {
    const heroSec = document.createElement('section');
    heroSec.className = 'section-block today-hero-wrap';
    heroSec.setAttribute('aria-label', '今日の1手');

    const card = document.createElement('article');
    card.className = 'hero-next-card one-move-card';

    // Top kicker: phase label + total minutes (or finished heading when all daily steps done)
    const headRow = document.createElement('div');
    headRow.className = 'one-move-head';
    const titleEl = document.createElement('h2');
    titleEl.className = 'hero-next-title one-move-title';
    titleEl.textContent = oneMove.dailyDone
      ? t('today.oneMoveDoneTitle')
      : `今日の1手（約${oneMove.totalMinutes}分）`;
    const phaseBadge = document.createElement('span');
    phaseBadge.className = 'badge badge--outline tabular';
    phaseBadge.textContent = oneMove.phase.label;
    headRow.append(titleEl, phaseBadge);
    card.appendChild(headRow);

    // Return-after-absence 1-line calm greeting (3+ days: no red, no backlog count)
    if (!oneMove.dailyDone && oneMove.gap.message) {
      const gapLine = document.createElement('div');
      gapLine.className = 'one-move-gap-row';
      const gapText = document.createElement('span');
      gapText.className = 't-footnote';
      gapText.textContent = oneMove.gap.message;
      gapLine.appendChild(gapText);
      if (oneMove.gap.offerReplan && oneMove.replanSuggestion.length > 0) {
        const replanBtn = document.createElement('button');
        replanBtn.type = 'button';
        replanBtn.className = 'text-link-btn pressable';
        replanBtn.textContent = '計画を引き直す ›';
        replanBtn.addEventListener('click', () => {
          openSheet({
            title: '計画を引き直す',
            content: ({ close }) => {
              const col = document.createElement('div');
              col.className = 'sheet-actions-col';
              col.style.gap = '12px';
              const intro = document.createElement('p');
              intro.className = 't-footnote';
              intro.textContent =
                '出題の重みが小さい単元を後回しにすると、無理なく間に合わせられます（いつでも戻せます）。';
              col.appendChild(intro);
              const ul = document.createElement('ul');
              ul.className = 'row-list';
              for (const u of oneMove.replanSuggestion) {
                const li = document.createElement('li');
                li.className = 'carryover-sheet-item';
                li.textContent = u.title;
                ul.appendChild(li);
              }
              col.appendChild(ul);
              const applyBtn = document.createElement('button');
              applyBtn.type = 'button';
              applyBtn.className = 'btn btn-primary btn-lg pressable';
              applyBtn.textContent = `${oneMove.replanSuggestion.length}単元を後回しにする`;
              applyBtn.addEventListener('click', async () => {
                const nextDeferred = Array.from(
                  new Set([...deferredUnitIds, ...oneMove.replanSuggestion.map((u) => u.id)])
                );
                await store.putSettings({ deferredUnitIds: nextDeferred });
                await mutateDayLog(store, todayKey, (log) => ({
                  ...log,
                  oneMovePlan: null,
                }));
                close('replanned');
                showToast(`${oneMove.replanSuggestion.length}単元を後回しにしました`);
                onRefresh();
              });
              col.appendChild(applyBtn);
              return col;
            },
          });
        });
        gapLine.appendChild(replanBtn);
      }
      card.appendChild(gapLine);
    }

    if (oneMove.dailyDone) {
      // P1-3: Finished state — "今日はここまで。おつかれさまでした" + tomorrow preview + optional link
      const doneSteps = document.createElement('ol');
      doneSteps.className = 'one-move-steps one-move-steps--done';
      oneMove.steps.forEach((st) => {
        const li = document.createElement('li');
        li.className = 'one-move-step is-done';
        const mainLine = document.createElement('div');
        mainLine.className = 'one-move-step-row';
        const lbl = document.createElement('span');
        lbl.className = 'one-move-step-label';
        lbl.textContent = `✓ ${st.label}`;
        mainLine.appendChild(lbl);
        li.appendChild(mainLine);
        doneSteps.appendChild(li);
      });
      card.appendChild(doneSteps);

      if (oneMove.tomorrowPreview) {
        const tomEl = document.createElement('p');
        tomEl.className = 'one-move-tomorrow';
        tomEl.textContent = oneMove.tomorrowPreview;
        card.appendChild(tomEl);
      }

      const moreLinkWrap = document.createElement('div');
      moreLinkWrap.className = 'one-move-done-more';
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'text-link-btn pressable';
      moreBtn.textContent = t('today.oneMoveMoreLink');
      moreBtn.addEventListener('click', () => onNavigate('/map'));
      moreLinkWrap.appendChild(moreBtn);
      card.appendChild(moreLinkWrap);
    } else {
      // Steps list (max 3 ~5min chunks)
      const stepList = document.createElement('ol');
      stepList.className = 'one-move-steps';
      oneMove.steps.forEach((st, idx) => {
        const li = document.createElement('li');
        li.className = `one-move-step${idx === 0 ? ' is-first' : ''}${st.done ? ' is-done' : ''}`;
        const mainLine = document.createElement('div');
        mainLine.className = 'one-move-step-row';
        const lbl = document.createElement('span');
        lbl.className = 'one-move-step-label';
        lbl.textContent = st.done ? `✓ ${st.label}` : `${idx + 1}. ${st.label}`;
        const min = document.createElement('span');
        min.className = 'one-move-step-min tabular';
        min.textContent = st.done ? '完了' : `${st.minutes}分`;
        mainLine.append(lbl, min);
        li.appendChild(mainLine);
        if (idx === 0 && st.isMinLine) {
          const hint = document.createElement('p');
          hint.className = 'one-move-min-note';
          hint.textContent = `↑ ${oneMove.minLineHint}`;
          li.appendChild(hint);
        }
        stepList.appendChild(li);
      });
      card.appendChild(stepList);

      // Single primary CTA button resolved via pure resolveStepAction (no pack.units[0] fallback)
      const primaryAction = resolveStepAction(oneMove.primaryStep);
      const startBtn = document.createElement('button');
      startBtn.type = 'button';
      startBtn.className = 'btn btn-primary btn-lg pressable hero-next-cta';
      startBtn.textContent = activeSession ? '▶ 計測中の学習に戻る' : primaryAction.ctaLabel;
      startBtn.disabled = !activeSession && Boolean(primaryAction.disabled);
      startBtn.addEventListener('click', () => {
        if (activeSession) {
          onNavigate('/session');
          return;
        }
        if (primaryAction.disabled || primaryAction.type === 'error') {
          return;
        }
        if (primaryAction.type === 'navigate') {
          onNavigate(primaryAction.path);
          return;
        }
        if (primaryAction.type === 'open_mock_sheet') {
          openMockResultSheet({
            store,
            pack,
            settings,
            todayKey,
            mock: primaryAction.mock,
            onSaved: onRefresh,
          });
          return;
        }
        const rect = card.getBoundingClientRect();
        if (primaryAction.type === 'start_review') {
          onStartSession({
            trackId: 'exam',
            ref: {
              type: 'review',
              id: 'review',
              packId: pack.packId,
              title: primaryAction.label,
              unitIds: primaryAction.unitIds,
              questionIds: primaryAction.questionIds,
            },
            prevPosition: null,
            expandRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
          });
          return;
        }
        const targetUnit = pack.units.find((u) => u && u.id === primaryAction.unitId) || null;
        if (!targetUnit) return;
        onStartSession({
          trackId: 'exam',
          ref: {
            type: 'unit',
            id: targetUnit.id,
            packId: pack.packId,
            title: targetUnit.title,
            ...(Array.isArray(primaryAction.questionIds) && primaryAction.questionIds.length > 0
              ? { questionIds: primaryAction.questionIds.slice() }
              : {}),
          },
          prevPosition: null,
          expandRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
        });
      });
      card.appendChild(startBtn);
    }

    // Swarm #3: In final phase, keep normal unit learning accessible when unpassed units remain
    if (oneMove.finalUnpassedNotice) {
      const notice = oneMove.finalUnpassedNotice;
      const noticeBox = document.createElement('div');
      noticeBox.className = 'one-move-final-notice';
      const noticeP = document.createElement('p');
      noticeP.className = 't-footnote';
      noticeP.textContent = notice.message;
      noticeBox.appendChild(noticeP);

      const linkRow = document.createElement('div');
      linkRow.className = 'one-move-final-links';
      if (notice.nextUnitId) {
        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'text-link-btn pressable';
        nextBtn.textContent = `通常学習を進める（『${notice.nextUnitTitle}』）`;
        nextBtn.addEventListener('click', () => {
          const targetUnit = pack.units.find((u) => u && u.id === notice.nextUnitId) || null;
          if (!targetUnit) return;
          onStartSession({
            trackId: 'exam',
            ref: { type: 'unit', id: targetUnit.id, packId: pack.packId, title: targetUnit.title },
            prevPosition: null,
          });
        });
        linkRow.appendChild(nextBtn);
      }
      const mapBtn = document.createElement('button');
      mapBtn.type = 'button';
      mapBtn.className = 'text-link-btn pressable';
      mapBtn.textContent = '単元一覧を見る ›';
      mapBtn.addEventListener('click', () => onNavigate('/map'));
      linkRow.appendChild(mapBtn);

      noticeBox.appendChild(linkRow);
      card.appendChild(noticeBox);
    }

    // Footer: Positive score delta (only when increased) + cumulative days + tomorrow preview
    const footParts = [];
    if (dailyScoreDelta.label) footParts.push(dailyScoreDelta.label);
    if (oneMove.continuity.totalStudyDays > 0) {
      footParts.push(oneMove.continuity.totalLabel);
    }
    if (footParts.length > 0) {
      const statLine = document.createElement('p');
      statLine.className = 'one-move-foot tabular';
      statLine.textContent = footParts.join(' · ');
      card.appendChild(statLine);
    }
    if (!oneMove.dailyDone && oneMove.tomorrowPreview) {
      const tomEl = document.createElement('p');
      tomEl.className = 'one-move-tomorrow';
      tomEl.textContent = oneMove.tomorrowPreview;
      card.appendChild(tomEl);
    }

    heroSec.appendChild(card);
    container.appendChild(heroSec);
  } else if (!dayLog.lightMode) {
    const heroSec = document.createElement('section');
    heroSec.className = 'section-block today-hero-wrap';
    heroSec.setAttribute('aria-label', '次の一手');

    const card = document.createElement('article');
    card.className = 'hero-next-card';

    if (nextAction.isWelcomeBack) {
      const reasonEl = document.createElement('div');
      reasonEl.className = 'hero-next-kicker';
      reasonEl.textContent = 'おかえりなさい';

      const titleEl = document.createElement('h2');
      titleEl.className = 'hero-next-title';
      titleEl.textContent = nextAction.primary?.title || 'まずは5分だけ';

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

      card.append(reasonEl, titleEl);
      const wbResumeText = nextAction.primary?.position || nextAction.primary?.nextStep;
      if (wbResumeText) {
        const memoEl = document.createElement('p');
        memoEl.className = 'hero-next-memo';
        memoEl.textContent = `前回ここまで：${wbResumeText}`;
        card.appendChild(memoEl);
      }
      card.appendChild(startBtn);
    } else if (nextAction.allDone || !nextAction.primary) {
      const titleEl = document.createElement('h2');
      titleEl.className = 'hero-next-title';
      titleEl.textContent = '今日はここまでで十分です';

      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'btn btn-secondary pressable';
      moreBtn.textContent = 'もう1つやる';
      moreBtn.addEventListener('click', () => {
        const target = pickMoreActionTarget({
          nextAction,
          pack,
          unitProgress: snap.unitProgress || [],
        });
        const rect = card.getBoundingClientRect();
        onStartSession({
          trackId: target.trackId,
          ref: target.ref,
          prevPosition: target.prevPosition,
          expandRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
        });
      });
      card.append(titleEl, moreBtn);
    } else {
      const p = nextAction.primary;

      // Row 1: Reason kicker (13px ink-3)
      const reasonEl = document.createElement('div');
      reasonEl.className = 'hero-next-kicker';
      reasonEl.textContent = p.reason;
      card.appendChild(reasonEl);

      // Row 2: Track shape + Title (20px 600)
      const titleRow = document.createElement('div');
      titleRow.className = 'hero-next-head';
      const iconWrap = document.createElement('span');
      iconWrap.className = 'hero-next-icon';
      iconWrap.appendChild(createTrackShape(p.trackId || 'exam'));
      const titleEl = document.createElement('h2');
      titleEl.className = 'hero-next-title';
      titleEl.textContent = p.title;
      titleRow.append(iconWrap, titleEl);
      card.appendChild(titleRow);

      // Row 3: 前回ここまで：{position || nextStep} (omit if neither)
      const resumeLineText = p.position || p.nextStep;
      if (resumeLineText) {
        const memoEl = document.createElement('p');
        memoEl.className = 'hero-next-memo';
        memoEl.textContent = `前回ここまで：${resumeLineText}`;
        card.appendChild(memoEl);
      }

      // Row 4: Full-width black CTA + subtle "別のにする"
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
      card.appendChild(startBtn);

      if (nextAction.swapCandidates.length > 0) {
        const subRow = document.createElement('div');
        subRow.className = 'hero-next-subrow';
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
        card.appendChild(subRow);
      }
    }

    heroSec.appendChild(card);
    container.appendChild(heroSec);
  }

  // P1-2: Shared 3-part action row helper [check | body | round ▶ icon button]
  function createActionRow({
    title,
    subtitleNode = null,
    trackId = null,
    trackLabel = '',
    showCheck = true,
    checked = false,
    checkAriaLabel = '',
    onCheck = null,
    onBodyClick = null,
    onLongPress = null,
    onPlay = null,
    playAriaLabel = '',
  }) {
    const li = document.createElement('li');
    li.className = `action-row${checked ? ' is-checked' : ''}`;

    const top = document.createElement('div');
    top.className = `action-row-top${showCheck ? '' : ' action-row-top--no-check'}`;

    if (showCheck) {
      top.appendChild(
        createCheckButton({
          checked,
          ariaLabel: checkAriaLabel || t('today.checkAria', { title }),
          onClick: onCheck,
        })
      );
    }

    const bodyEl = onBodyClick ? document.createElement('button') : document.createElement('div');
    if (onBodyClick) {
      bodyEl.type = 'button';
      bodyEl.className = `action-row-body${showCheck ? '' : ' action-row-body--no-check'} pressable pressable-surface`;
      bodyEl.addEventListener('click', onBodyClick);
      if (onLongPress) attachLongPress(bodyEl, onLongPress);
    } else {
      bodyEl.className = `action-row-body action-row-body--static${showCheck ? '' : ' action-row-body--no-check'}`;
    }

    if (trackId) {
      const shapeWrap = document.createElement('span');
      shapeWrap.className = 'row-shape-wrap';
      shapeWrap.appendChild(createTrackShape(trackId, { ariaLabel: trackLabel }));
      bodyEl.appendChild(shapeWrap);
    }

    const textWrap = document.createElement('span');
    textWrap.className = 'row-text';
    const titleEl = document.createElement('span');
    titleEl.className = 'row-title';
    titleEl.textContent = title;
    textWrap.appendChild(titleEl);
    if (subtitleNode) {
      textWrap.appendChild(subtitleNode);
    }
    bodyEl.appendChild(textWrap);
    top.appendChild(bodyEl);

    if (onPlay) {
      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'action-play-circle pressable';
      playBtn.setAttribute('aria-label', playAriaLabel || `${title}を始める`);
      const circle = document.createElement('span');
      circle.className = 'action-play-circle-inner';
      circle.appendChild(createIcon('play', { size: 13 }));
      playBtn.appendChild(circle);
      playBtn.addEventListener('click', onPlay);
      top.appendChild(playBtn);
    }

    li.appendChild(top);
    return li;
  }

  // P1-5: Daily 1 question data (placed inside 基本情報 section, or moved to 今日できたこと when solved)
  const dailyQ = pickTodaysQuestion({
    unitProgress,
    quizAttempts,
    pack,
    todayKey,
    dayStartHour,
  });
  const solvedDailyToday = Boolean(
    dailyQ &&
      (Boolean(dayLog?.dailyQuestionDone) ||
        quizAttempts.some((a) => {
          if (!a || a.deletedAt || a.u !== dailyQ.unitId || !a.at) return false;
          const d = new Date(a.at);
          return !Number.isNaN(d.getTime()) && getDayKey(d, dayStartHour) === todayKey;
        }))
  );

  // 2. Main 3 Sections (hidden in light mode)
  if (!dayLog.lightMode) {
    const grid = document.createElement('div');
    grid.className = 'today-grid';

    const leftCol = document.createElement('div');
    leftCol.className = 'today-col-left';

    const rightCol = document.createElement('div');
    rightCol.className = 'today-col-right';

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

    // === SECTION 1: Todo・課題 (Left Column on 820px+) ===
    {
      const sec = document.createElement('section');
      sec.className = 'section-block';
      sec.dataset.section = 'todo-assignments';

      const ta = sections.todoAndAssignments;

      const secHead = document.createElement('div');
      secHead.className = 'section-heading';
      const h2 = document.createElement('h2');
      h2.className = 'section-title';
      h2.textContent = t('today.sectionTodoAssignment');
      const taAllBtn = document.createElement('button');
      taAllBtn.type = 'button';
      taAllBtn.className = 'section-nav-link section-nav-link--inline pressable';
      taAllBtn.textContent = t('today.researchAllLink');
      taAllBtn.addEventListener('click', () => navigateToPlan('assignment'));
      secHead.append(h2, taAllBtn);
      sec.appendChild(secHead);

      const hasAnyTa = ta.visibleTodos.length > 0 || ta.assignments.length > 0;
      if (hasAnyTa) {
        const ul = document.createElement('ul');
        ul.className = 'row-list';

        for (const td of ta.visibleTodos) {
          ul.appendChild(makeTodoRow(td));
        }

        const trackLbl = resolveTrackLabel('assignment', settings, pack);
        for (const item of ta.assignments) {
          // P0-4: Past-due shows plain ink-3 "締切 M/D" (no solid black badge); dueToday shows outline "今日まで"
          const remoteStatus = item.task?.sync?.remoteStatus || null;
          const hasResubBadge = remoteStatus === 'resubmission_required';
          const hasUnverifiedBadge = remoteStatus === 'unverified_exam';
          const subEl = document.createElement('span');
          subEl.className = 'row-subtitle tabular';

          if (hasResubBadge) {
            const b = document.createElement('span');
            b.className = 'badge badge--danger';
            b.textContent = t('sync.badgeResubmission');
            subEl.appendChild(b);
          } else if (item.badge === 'dueToday') {
            const b = document.createElement('span');
            b.className = 'badge badge--outline';
            b.textContent = t('today.badgeDueToday');
            subEl.appendChild(b);
          } else if (item.badge === 'overdue' && item.dueOn) {
            const dt = document.createElement('span');
            dt.className = 'row-subtitle-text row-subtitle-muted';
            const [, dm, dd] = String(item.dueOn).split('-');
            dt.textContent = dm && dd ? `締切 ${Number(dm)}/${Number(dd)}` : `締切 ${formatShortDateJa(item.dueOn)}`;
            subEl.appendChild(dt);
          } else if (hasUnverifiedBadge) {
            const b = document.createElement('span');
            b.className = 'badge badge--outline';
            b.textContent = t('sync.badgeUnverifiedExam');
            subEl.appendChild(b);
          } else if (item.dueOn) {
            const shortDate = formatShortDateJa(item.dueOn);
            const dueTime = formatDueTimeForTask(item.task?.dueAt, item.dueOn);
            const dt = document.createElement('span');
            dt.className = 'row-subtitle-text';
            dt.textContent = dueTime ? `${shortDate} ${dueTime}` : shortDate;
            subEl.appendChild(dt);
          }

          ul.appendChild(
            createActionRow({
              title: item.title,
              subtitleNode: subEl.childElementCount > 0 ? subEl : null,
              trackId: 'assignment',
              trackLabel: trackLbl,
              showCheck: true,
              onCheck: ({ checkBtn }) => handleCompleteItem(item, checkBtn),
              onBodyClick: () => openItemDetailSheet({ item, settings, pack, onStartSession }),
              onLongPress: () =>
                openRowContextSheet({
                  item,
                  store,
                  dayLogs,
                  todayKey,
                  settings,
                  pack,
                  onStartSession,
                  onRefresh,
                }),
              onPlay: () =>
                onStartSession({
                  trackId: 'assignment',
                  ref: { ...item.ref, title: item.title },
                  prevPosition: item.task?.position || null,
                }),
            })
          );
        }

        sec.appendChild(ul);
      } else if (isFirstRunEmpty) {
        sec.appendChild(
          createSectionEmptyRow({
            message: t('today.assignmentEmptyHint'),
            actionLabel: '＋追加',
            onAction: () => {
              openAddTaskSheet({
                store,
                todayKey: calendarDayKey,
                defaultTrack: 'todo',
                onSaved: onRefresh,
              });
            },
          })
        );
      } else {
        const addQuickBtn = document.createElement('button');
        addQuickBtn.type = 'button';
        addQuickBtn.className = 'text-link-btn pressable section-quick-add';
        addQuickBtn.textContent = '＋追加';
        addQuickBtn.addEventListener('click', () => {
          openAddTaskSheet({
            store,
            todayKey: calendarDayKey,
            defaultTrack: 'todo',
            onSaved: onRefresh,
          });
        });
        sec.appendChild(addQuickBtn);
      }

      // P1-3: 1-line carryover link at bottom of Todo・課題 section
      if (carryover.total > 0) {
        const carryLink = document.createElement('button');
        carryLink.type = 'button';
        carryLink.className = 'today-overflow-link pressable tabular';
        carryLink.textContent = `${t('today.carryoverText', { count: carryover.total })} ›`;
        carryLink.addEventListener('click', () => {
          openSheet({
            title: t('today.carryoverText', { count: carryover.total }),
            content: ({ close }) => {
              const col = document.createElement('div');
              col.className = 'sheet-actions-col';
              col.style.gap = '12px';

              const list = document.createElement('ul');
              list.className = 'row-list';
              for (const td of carryover.todos) {
                const li = document.createElement('li');
                li.className = 'carryover-sheet-item';
                li.textContent = td.title;
                list.appendChild(li);
              }
              for (const tk of carryover.assignments) {
                const li = document.createElement('li');
                li.className = 'carryover-sheet-item';
                li.textContent = tk.dueOn
                  ? `${tk.title}（締切 ${formatShortDateJa(tk.dueOn)}）`
                  : tk.title;
                list.appendChild(li);
              }
              col.appendChild(list);

              const doTodayBtn = document.createElement('button');
              doTodayBtn.type = 'button';
              doTodayBtn.className = 'btn btn-primary btn-lg pressable';
              doTodayBtn.textContent = t('today.carryoverCarry');
              doTodayBtn.addEventListener('click', async () => {
                try {
                  await carryOverItemsToToday(store, todayKey);
                  close('carry');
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

              const deferBtn = document.createElement('button');
              deferBtn.type = 'button';
              deferBtn.className = 'btn btn-secondary btn-lg pressable';
              deferBtn.textContent = t('today.carryoverDefer');
              deferBtn.addEventListener('click', async () => {
                try {
                  const addedHiddenIds = await deferCarryoverItemsToPlan(store, todayKey, carryover);
                  close('defer');
                  onRefresh();
                  showToast(t('today.carryoverToastDeferred'), {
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

              col.append(doTodayBtn, deferBtn);
              return col;
            },
          });
        });
        sec.appendChild(carryLink);
      }

      leftCol.appendChild(sec);
    }

    // === SECTION 2: Exam / pack.tabLabel — replaced by "今日の1手" hero above when pack is loaded; keep compact link row ===
    if (!oneMove || oneMove.steps.length === 0) {
      const sec = document.createElement('section');
      sec.className = 'section-block';
      sec.dataset.section = 'exam';

      const ex = sections.exam;
      const secHead = document.createElement('div');
      secHead.className = 'section-heading';
      const h2 = document.createElement('h2');
      h2.className = 'section-title';
      h2.textContent = mapTabLabel;
      const mapNavBtn = document.createElement('button');
      mapNavBtn.type = 'button';
      mapNavBtn.className = 'section-nav-link section-nav-link--inline pressable';
      mapNavBtn.textContent = t('today.examAllLink', { label: mapTabLabel });
      mapNavBtn.addEventListener('click', () => onNavigate('/map'));
      secHead.append(h2, mapNavBtn);
      sec.appendChild(secHead);

      const showDailyRow = Boolean(dailyQ && !solvedDailyToday);
      if (showDailyRow || ex.items.length > 0) {
        const ul = document.createElement('ul');
        ul.className = 'row-list';

        // P1-5: Today's 1 Question as the first row of the FE section
        if (showDailyRow) {
          const effectiveLinks = resolveEffectiveLinks(settings?.links, pack);
          const quizBase = sanitizeAllowedHref(effectiveLinks.quizBase);
          const li = document.createElement('li');
          li.className = 'action-row';
          const top = document.createElement('div');
          top.className = 'action-row-top';

          const qMark = document.createElement('span');
          qMark.className = 'daily-q-mark';
          qMark.setAttribute('aria-hidden', 'true');
          qMark.textContent = '?';

          const dqLink = document.createElement(quizBase ? 'a' : 'div');
          dqLink.className = 'action-row-body pressable pressable-surface daily-q-row-link';
          if (quizBase) {
            try {
              const qu = new URL(quizBase);
              qu.searchParams.set('unit', dailyQ.unitId);
              qu.searchParams.set('n', '1');
              qu.searchParams.set('from', 'note');
              if (typeof window !== 'undefined' && /^https?:|^file:/.test(window.location.href)) {
                qu.searchParams.set('back', window.location.href);
              }
              dqLink.href = qu.href;
            } catch {
              dqLink.href = quizBase;
            }
            dqLink.addEventListener('click', () => {
              store.putMeta({ lastQuizOpenedAt: formatLocalISO(new Date()) }).catch(() => {});
            });
          }

          const txt = document.createElement('span');
          txt.className = 'row-text';
          const tt = document.createElement('span');
          tt.className = 'row-title';
          tt.textContent = `今日の1問 · ${dailyQ.title}`;
          txt.appendChild(tt);
          dqLink.appendChild(txt);

          const chev = document.createElement('span');
          chev.className = 'action-row-chev';
          chev.appendChild(createIcon('chevron-right', { size: 16, className: 'icon row-chevron' }));
          dqLink.appendChild(chev);

          top.append(qMark, dqLink);
          li.appendChild(top);
          ul.appendChild(li);
        }

        for (const item of ex.items) {
          // P0-4: Unified outline badges — "解き直し" for quiz wrong, "復習" for review due (never solid black overdue)
          let subEl = null;
          if (item.isReview) {
            subEl = document.createElement('span');
            subEl.className = 'row-subtitle tabular';
            const reasons = Array.isArray(item.reviewReasons) ? item.reviewReasons : ['due'];
            const b = document.createElement('span');
            b.className = 'badge badge--outline';
            b.textContent = reasons.includes('quiz_wrong')
              ? t('today.badgeQuizWrong')
              : t('today.badgeReview');
            subEl.appendChild(b);
          } else if (item.unit?.field) {
            subEl = document.createElement('span');
            subEl.className = 'row-subtitle';
            const ft = document.createElement('span');
            ft.className = 'row-subtitle-text';
            ft.textContent = item.unit.field;
            subEl.appendChild(ft);
          }

          ul.appendChild(
            createActionRow({
              title: item.title,
              subtitleNode: subEl,
              trackId: 'exam',
              trackLabel: mapTabLabel,
              showCheck: true,
              onCheck: ({ checkBtn }) => handleCompleteItem(item, checkBtn),
              onBodyClick: () => openItemDetailSheet({ item, settings, pack, onStartSession }),
              onLongPress: () =>
                openRowContextSheet({
                  item,
                  store,
                  dayLogs,
                  todayKey,
                  settings,
                  pack,
                  onStartSession,
                  onRefresh,
                }),
              onPlay: () =>
                onStartSession({
                  trackId: 'exam',
                  ref: { ...item.ref, title: item.title },
                  prevPosition: null,
                }),
            })
          );
        }

        sec.appendChild(ul);
      } else if (isFirstRunEmpty) {
        const hasPack = Boolean(pack && Array.isArray(pack.units) && pack.units.length > 0);
        sec.appendChild(
          createSectionEmptyRow({
            message: hasPack ? t('today.examEmptyHint') : t('today.examNoPackHint'),
            actionLabel: hasPack ? t('today.examOpenMap') : t('today.examOpenSettings'),
            onAction: () => onNavigate(hasPack ? '/map' : '/settings'),
          })
        );
      } else {
        const openMapBtn = document.createElement('button');
        openMapBtn.type = 'button';
        openMapBtn.className = 'text-link-btn pressable section-quick-add';
        openMapBtn.textContent = '＋追加';
        openMapBtn.addEventListener('click', () => onNavigate('/map'));
        sec.appendChild(openMapBtn);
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
      const planNavBtn = document.createElement('button');
      planNavBtn.type = 'button';
      planNavBtn.className = 'section-nav-link section-nav-link--inline pressable';
      planNavBtn.textContent = t('today.researchAllLink');
      planNavBtn.addEventListener('click', () => navigateToPlan('research'));
      secHead.append(h2, planNavBtn);
      sec.appendChild(secHead);

      const researchLabel = resolveTrackLabel('research', settings, pack);

      if (res.items.length > 0) {
        const ul = document.createElement('ul');
        ul.className = 'row-list';

        // P1-2: No subtitle on research rows
        for (const item of res.items) {
          ul.appendChild(
            createActionRow({
              title: item.title,
              subtitleNode: null,
              trackId: 'research',
              trackLabel: researchLabel,
              showCheck: false,
              onBodyClick: () => openItemDetailSheet({ item, settings, pack, onStartSession }),
              onLongPress: () =>
                openRowContextSheet({
                  item,
                  store,
                  dayLogs,
                  todayKey,
                  settings,
                  pack,
                  onStartSession,
                  onRefresh,
                }),
              onPlay: () =>
                onStartSession({
                  trackId: 'research',
                  ref: { ...item.ref, title: item.title },
                  prevPosition: item.task?.position || null,
                }),
            })
          );
        }

        sec.appendChild(ul);
      } else if (isFirstRunEmpty) {
        sec.appendChild(
          createSectionEmptyRow({
            message: t('today.researchEmptyHint'),
            actionLabel: '＋追加',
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
      } else {
        const addResBtn = document.createElement('button');
        addResBtn.type = 'button';
        addResBtn.className = 'text-link-btn pressable section-quick-add';
        addResBtn.textContent = '＋追加';
        addResBtn.addEventListener('click', () => {
          openAddTaskSheet({
            store,
            todayKey: calendarDayKey,
            defaultTrack: 'research',
            onSaved: onRefresh,
          });
        });
        sec.appendChild(addResBtn);
      }

      rightCol.appendChild(sec);
    }

    grid.append(leftCol, rightCol);
    container.appendChild(grid);
  }

  // 3. P1-4: Minimal Line row is shown ONLY when no exam pack or lightMode is ON
  // (when "今日の1手" card is active, step 1 IS the single minimal line)
  const bottomGroup = document.createElement('div');
  bottomGroup.className = 'today-bottom-group';

  if (shouldShowStandaloneMinLineRow({ lightMode: dayLog.lightMode, oneMove })) {
    const minLabel =
      settings?.minLine?.label ||
      pack?.defaultMinLine?.label ||
      t('defaults.minLineLabel');
    const minMinutes =
      settings?.minLine?.minutes ??
      pack?.defaultMinLine?.minutes ??
      t('defaults.minLineMinutes');
    const minTitle = `最小ライン：${minLabel}（${t('today.minLineMeta', { minutes: minMinutes })}）`;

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

    let minSubEl = null;
    if (todayQuizCount > 0) {
      minSubEl = document.createElement('span');
      minSubEl.className = 'row-subtitle tabular';
      minSubEl.textContent = t('today.quizMinLineSub', { count: todayQuizCount });
    }

    const minUl = document.createElement('ul');
    minUl.className = 'row-list today-minline-list';
    minUl.appendChild(
      createActionRow({
        title: minTitle,
        subtitleNode: minSubEl,
        showCheck: true,
        checked: Boolean(dayLog.minLineDone),
        checkAriaLabel: t('today.minLineCheckAria'),
        onCheck: handleToggleMinLine,
        onPlay: () =>
          onStartSession({
            trackId: 'exam',
            ref: { type: 'minline', id: 'minline', title: minLabel },
            prevPosition: null,
          }),
      })
    );
    bottomGroup.appendChild(minUl);
  }

  // Light Mode toggle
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

  // P1-6: Single collapsed "今日できたこと N" <details> below minimal line
  const taCompleted = sections.todoAndAssignments;
  const completedCount =
    taCompleted.completedTodos.length +
    taCompleted.completedAssignments.length +
    sections.exam.completedItems.length +
    sections.research.completedItems.length +
    (solvedDailyToday ? 1 : 0);

  if (completedCount > 0) {
    const doneDetails = document.createElement('details');
    doneDetails.className = 'collapse-details today-done-details';
    const doneSummary = document.createElement('summary');
    doneSummary.className = 'collapse-summary pressable tabular';
    doneSummary.textContent = t('today.completedTodaySummary', { count: completedCount });
    doneDetails.appendChild(doneSummary);

    const doneUl = document.createElement('ul');
    doneUl.className = 'row-list';

    if (solvedDailyToday && dailyQ) {
      const li = document.createElement('li');
      li.className = 'row-item is-completed';
      const inner = document.createElement('div');
      inner.className = 'row-body row-body--no-check';
      inner.textContent = `✓ 今日の1問 · ${dailyQ.title}`;
      li.appendChild(inner);
      doneUl.appendChild(li);
    }

    for (const td of taCompleted.completedTodos) {
      doneUl.appendChild(
        createRow({
          title: td.title,
          subtitle: td.memo || null,
          trackId: null,
          checked: true,
          showChevron: false,
          checkAriaLabel: t('today.uncheckAria', { title: td.title }),
          onClick: () => openTodoEditSheet({ todo: td, store, onRefresh }),
          onCheck: (ctx) => handleToggleTodo(td, ctx),
        })
      );
    }

    const assignTrackLbl = resolveTrackLabel('assignment', settings, pack);
    for (const item of taCompleted.completedAssignments) {
      doneUl.appendChild(
        createRow({
          title: item.title,
          trackId: 'assignment',
          trackLabel: assignTrackLbl,
          checked: true,
          showChevron: false,
          checkAriaLabel: t('today.uncheckAria', { title: item.title }),
          onClick: () => openItemDetailSheet({ item, settings, pack, onStartSession }),
          onCheck: () => handleUncompleteItem(item),
        })
      );
    }

    for (const item of sections.exam.completedItems) {
      const displayTitle = item.isReview
        ? t('today.reviewPrefix', { title: item.title })
        : item.title;
      doneUl.appendChild(
        createRow({
          title: displayTitle,
          trackId: 'exam',
          trackLabel: mapTabLabel,
          checked: true,
          showChevron: false,
          checkAriaLabel: t('today.uncheckAria', { title: displayTitle }),
          onClick: () => openItemDetailSheet({ item, settings, pack, onStartSession }),
          onCheck: () => handleUncompleteItem(item),
        })
      );
    }

    const resTrackLbl = resolveTrackLabel('research', settings, pack);
    for (const item of sections.research.completedItems) {
      doneUl.appendChild(
        createRow({
          title: item.title,
          trackId: 'research',
          trackLabel: resTrackLbl,
          checked: true,
          showChevron: false,
          checkAriaLabel: t('today.uncheckAria', { title: item.title }),
          onClick: () => openItemDetailSheet({ item, settings, pack, onStartSession }),
          onCheck: () => handleUncompleteItem(item),
        })
      );
    }

    doneDetails.appendChild(doneUl);
    bottomGroup.appendChild(doneDetails);
  }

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

/**
 * Open Official Mock Exam sheet (P0-3):
 * - Opens IPA public exam resource (https: only)
 * - Records chunked part score (A: 20q, B: 5q) or toggles to full round (A: 60q, B: 20q)
 * - Persists validated record into store.mockResults
 */
export function openMockResultSheet({
  store,
  pack,
  settings = {},
  todayKey,
  mock = {},
  onSaved = null,
}) {
  const subject = mock.subject === 'B' ? 'B' : 'A';
  const round = mock.round === 2 ? 2 : 1;
  const partNum = Number(mock.part) || 1;
  const totalParts = Number(mock.totalParts) || (subject === 'A' ? 3 : 4);
  const partQuestions = Number(mock.questions) || (subject === 'A' ? 20 : 5);
  const fullQuestions = subject === 'A' ? 60 : 20;
  const officialRes = resolveOfficialExamResource({ settings, pack });

  let isBulkMode = mock.part === 'all';

  function currentTitle() {
    if (isBulkMode) {
      return `公開問題 科目${subject}（${fullQuestions}問まとめ）`;
    }
    return mock.title || `公開問題 科目${subject}（${partNum}/${totalParts}・${partQuestions}問）`;
  }

  openSheet({
    title: currentTitle(),
    content: ({ close }) => {
      const form = document.createElement('form');
      form.className = 'sheet-actions-col';
      form.style.gap = '14px';
      form.noValidate = true;

      const desc = document.createElement('p');
      desc.className = 't-subhead mock-sheet-desc';
      form.appendChild(desc);

      if (officialRes.url) {
        const openBtn = document.createElement('a');
        openBtn.className = 'btn btn-primary btn-lg pressable mock-sheet-open-btn';
        openBtn.href = officialRes.url;
        openBtn.target = '_blank';
        openBtn.rel = 'noopener noreferrer';
        openBtn.textContent = t('mock.openOfficialBtn');
        form.appendChild(openBtn);

        const resNote = document.createElement('p');
        resNote.className = 't-footnote mock-sheet-source-note';
        resNote.textContent = officialRes.label;
        form.appendChild(resNote);
      }

      if (officialRes.secondary?.url) {
        const secWrap = document.createElement('div');
        secWrap.className = 'mock-sheet-secondary';

        const secNote = document.createElement('p');
        secNote.className = 't-footnote mock-sheet-secondary-note';
        secNote.textContent = t('mock.secondaryHint');

        const secLink = document.createElement('a');
        secLink.className = 'text-link-btn pressable mock-sheet-secondary-link';
        secLink.href = officialRes.secondary.url;
        secLink.target = '_blank';
        secLink.rel = 'noopener noreferrer';
        secLink.textContent = `${officialRes.secondary.label} ↗`;

        secWrap.append(secNote, secLink);
        form.appendChild(secWrap);
      }

      const fieldsRow = document.createElement('div');
      fieldsRow.className = 'mock-sheet-fields';

      const correctField = document.createElement('div');
      correctField.className = 'field';
      const correctLabel = document.createElement('label');
      correctLabel.className = 'field-label';
      correctLabel.htmlFor = 'mock-correct-input';
      correctLabel.textContent = t('mock.correctLabel');
      const correctInput = document.createElement('input');
      correctInput.id = 'mock-correct-input';
      correctInput.type = 'number';
      correctInput.inputMode = 'numeric';
      correctInput.min = '0';
      correctInput.max = String(isBulkMode ? fullQuestions : partQuestions);
      correctInput.className = 'text-input tabular';
      correctInput.placeholder = '0';
      correctField.append(correctLabel, correctInput);

      const totalField = document.createElement('div');
      totalField.className = 'field';
      const totalLabel = document.createElement('label');
      totalLabel.className = 'field-label';
      totalLabel.htmlFor = 'mock-total-input';
      totalLabel.textContent = t('mock.totalLabel');
      const totalInput = document.createElement('input');
      totalInput.id = 'mock-total-input';
      totalInput.type = 'number';
      totalInput.inputMode = 'numeric';
      totalInput.min = '1';
      totalInput.max = '100';
      totalInput.className = 'text-input tabular';
      totalInput.value = String(isBulkMode ? fullQuestions : partQuestions);
      totalField.append(totalLabel, totalInput);

      fieldsRow.append(correctField, totalField);
      form.appendChild(fieldsRow);

      const errEl = document.createElement('p');
      errEl.className = 'field-error';
      errEl.hidden = true;
      form.appendChild(errEl);

      const submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'btn btn-secondary btn-lg pressable';
      submitBtn.textContent = t('mock.saveBtn');
      form.appendChild(submitBtn);

      const bulkBtn = document.createElement('button');
      bulkBtn.type = 'button';
      bulkBtn.className = 'text-link-btn pressable mock-sheet-bulk-link';
      form.appendChild(bulkBtn);

      function syncModeUI() {
        const qCount = isBulkMode ? fullQuestions : partQuestions;
        desc.textContent = t('mock.desc', { questions: qCount });
        totalInput.value = String(qCount);
        correctInput.max = String(qCount);
        bulkBtn.textContent = isBulkMode
          ? t('mock.partLink', { questions: partQuestions })
          : subject === 'A'
            ? t('mock.bulkLinkA')
            : t('mock.bulkLinkB');
        errEl.hidden = true;
        const sheetHeading = form.closest('dialog')?.querySelector('.sheet-title');
        if (sheetHeading) sheetHeading.textContent = currentTitle();
      }
      syncModeUI();

      bulkBtn.addEventListener('click', () => {
        isBulkMode = !isBulkMode;
        syncModeUI();
      });

      let saving = false;
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (saving) return;
        const rawCorrect = correctInput.value.trim();
        const rawTotal = totalInput.value.trim();
        if (rawCorrect === '') {
          errEl.textContent = '正解数を入力してください';
          errEl.hidden = false;
          correctInput.focus();
          return;
        }
        let validated;
        try {
          validated = validateMockResult({
            subject,
            round,
            part: isBulkMode ? 'all' : partNum,
            correct: Number(rawCorrect),
            total: Number(rawTotal),
            takenOn: todayKey,
            source: 'ipa-public',
          });
        } catch (err) {
          errEl.textContent = err?.message || t('common.unknownError');
          errEl.hidden = false;
          return;
        }

        saving = true;
        submitBtn.disabled = true;
        try {
          const nowIso = formatLocalISO(new Date());
          await store.put('mockResults', {
            id: createId('mr'),
            packId: pack?.packId || 'fe-sample',
            ...validated,
            createdAt: nowIso,
            updatedAt: nowIso,
            deletedAt: null,
          });
          const rate = Math.round((validated.correct / validated.total) * 100);
          close('saved');
          showToast(
            validated.part === 'all'
              ? t('mock.toastSavedAll', {
                  subject: validated.subject,
                  correct: validated.correct,
                  total: validated.total,
                  rate,
                })
              : t('mock.toastSaved', {
                  subject: validated.subject,
                  part: validated.part,
                  totalParts,
                  correct: validated.correct,
                  total: validated.total,
                  rate,
                })
          );
          if (onSaved) onSaved();
        } catch (err) {
          console.error('Mock result save failed:', err);
          saving = false;
          submitBtn.disabled = false;
          showToast(t('common.storageFullError'));
        }
      });

      return form;
    },
  });
}
