import { resolveTrackLabel } from '../../content/loader.js';
import {
  addDays,
  diffDays,
  formatDayKeyJa,
  formatDurationJa,
  formatLocalISO,
  formatRelativeDateTimeJa,
  formatShortDateJa,
  getDayKey,
  getUpcomingFriday,
} from '../../domain/daykey.js';
import { createId } from '../../domain/id.js';
import { prepareExportPackage, runPreparedExport } from '../../domain/export.js';
import { applyReviewRating } from '../../domain/review.js';
import {
  countUnexportedSessions,
  UNEXPORTED_SESSION_WARN_THRESHOLD,
} from '../../domain/streak.js';
import {
  computeResumeCard,
  computeTodayList,
  computeTodayTotals,
  computeUpcomingDeadlines,
  computeUrgentDeadlineOverflow,
} from '../../domain/today.js';
import { t } from '../../i18n/ja.js';
import { createIcon, createTrackShape, createUnitStatusIcon } from '../icon.js';
import { createChip, createChipGroup } from '../components/chip.js';
import { createRow } from '../components/row.js';
import { createSegmented } from '../components/segmented.js';
import { openSheet } from '../components/sheet.js';
import { showToast } from '../components/toast.js';

function isStandaloneMode() {
  return Boolean(
    globalThis.matchMedia?.('(display-mode: standalone)')?.matches ||
      globalThis.navigator?.standalone === true
  );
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

      // Progressive disclosure details
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.className = 'text-link-btn';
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
        await store.put('tasks', record);
        close('saved');
        showToast(t('taskAdd.toastAdded'));
        if (onSaved) onSaved(record);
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
        addKv(t('detail.dueOnLabel'), item.task.dueOn ? formatShortDateJa(item.task.dueOn) : t('detail.none'));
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

function openRowContextSheet({ item, store, dayLogs, todayKey, settings, pack, onStartSession, onRefresh }) {
  openSheet({
    title: item.title,
    content: ({ close }) => {
      const col = document.createElement('div');
      col.className = 'sheet-actions-col';

      const deferBtn = document.createElement('button');
      deferBtn.type = 'button';
      deferBtn.className = 'btn btn-secondary pressable';
      deferBtn.textContent = t('today.menuDefer');
      deferBtn.addEventListener('click', async () => {
        const prevLog = getOrCreateDayLog(dayLogs, todayKey);
        const nextLog = {
          ...prevLog,
          deferred: Array.from(new Set([...(prevLog.deferred || []), item.excludeId])),
        };
        await store.put('dayLogs', nextLog);
        close('defer');
        onRefresh();
        showToast(t('today.toastDeferred'), {
          actionLabel: t('today.toastUndo'),
          durationMs: 4000,
          onAction: async () => {
            await store.put('dayLogs', prevLog);
            onRefresh();
          },
        });
      });

      const hideBtn = document.createElement('button');
      hideBtn.type = 'button';
      hideBtn.className = 'btn btn-secondary pressable';
      hideBtn.textContent = t('today.menuHide');
      hideBtn.addEventListener('click', async () => {
        const prevLog = getOrCreateDayLog(dayLogs, todayKey);
        const nextLog = {
          ...prevLog,
          hidden: Array.from(new Set([...(prevLog.hidden || []), item.excludeId])),
        };
        await store.put('dayLogs', nextLog);
        close('hide');
        onRefresh();
        showToast(t('today.toastHidden'), {
          actionLabel: t('today.toastUndo'),
          durationMs: 4000,
          onAction: async () => {
            await store.put('dayLogs', prevLog);
            onRefresh();
          },
        });
      });

      const detailBtn = document.createElement('button');
      detailBtn.type = 'button';
      detailBtn.className = 'btn btn-ghost pressable';
      detailBtn.textContent = t('today.menuDetail');
      detailBtn.addEventListener('click', () => {
        close('detail');
        openItemDetailSheet({ item, settings, pack, onStartSession });
      });

      col.append(deferBtn, hideBtn, detailBtn);
      return col;
    },
  });
}

/**
 * Render Today screen (Design 1-1, 1-3, 4-2).
 */
export function renderTodayScreen(
  container,
  { store, pack, swUpdateAvailable = false, onApplySwUpdate = null, onStartSession, onNavigate, onClearDemo, onRefresh }
) {
  const snap = store.snapshot();
  const { tasks, sessions, unitProgress, dayLogs, settings, meta } = snap;
  const now = new Date();
  const dayStartHour = settings?.dayStartHour ?? 4;
  const todayKey = getDayKey(now, dayStartHour);
  const dayLog = getOrCreateDayLog(dayLogs, todayKey);
  const examLabel = resolveTrackLabel('exam', settings, pack);

  const resumeCard = computeResumeCard({ sessions, tasks, unitProgress, pack });
  const todayList = computeTodayList({
    tasks,
    unitProgress,
    pack,
    dayLog,
    settings,
    todayKey,
    resumeCard,
  });
  const urgentOverflow = computeUrgentDeadlineOverflow({
    tasks,
    displayedItems: todayList.items,
    todayKey,
    resumeCard,
  });
  const unexportedCount = meta?.demoMode
    ? 0
    : countUnexportedSessions(sessions, settings?.lastExportAt);
  const standalone = isStandaloneMode();
  const totals = computeTodayTotals({ sessions, todayKey });
  const upcoming = computeUpcomingDeadlines({ tasks, todayKey, limit: 3 });

  const nonDeletedTasks = tasks.filter((tk) => tk && !tk.deletedAt);
  const nonDeletedSessions = sessions.filter((s) => s && !s.deletedAt);
  const nonDeletedProgress = unitProgress.filter((u) => u && !u.deletedAt);
  const isFirstRunEmpty =
    !meta?.demoMode &&
    nonDeletedTasks.length === 0 &&
    nonDeletedSessions.length === 0 &&
    nonDeletedProgress.length === 0;

  const isAllDone =
    !isFirstRunEmpty &&
    !dayLog.lightMode &&
    !resumeCard &&
    todayList.items.length === 0;

  const pendingRefreshTimers = [];

  // Demo banner (when in first-run demo mode)
  if (meta?.demoMode) {
    const banner = document.createElement('div');
    banner.className = 'demo-banner';
    const bText = document.createElement('span');
    bText.className = 'demo-banner-text';
    bText.textContent = t('today.demoBanner');
    const bBtn = document.createElement('button');
    bBtn.type = 'button';
    bBtn.className = 'demo-banner-btn pressable';
    bBtn.textContent = t('today.demoClear');
    bBtn.addEventListener('click', () => onClearDemo());
    banner.append(bText, bBtn);
    container.appendChild(banner);

    if (!standalone) {
      const hsHint = document.createElement('p');
      hsHint.className = 'home-screen-hint t-footnote';
      hsHint.textContent = t('today.homeScreenHint');
      container.appendChild(hsHint);
    }
  }

  // Top Header: Date (Title2) + "+" button
  const header = document.createElement('header');
  header.className = 'today-header';

  const dateH1 = document.createElement('h1');
  dateH1.className = 't-title2 tabular';
  dateH1.textContent = formatDayKeyJa(todayKey);

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'icon-btn pressable';
  addBtn.setAttribute('aria-label', t('today.addTaskAria'));
  addBtn.appendChild(createIcon('plus', { size: 22 }));
  addBtn.addEventListener('click', () => {
    openAddTaskSheet({ store, todayKey, onSaved: onRefresh });
  });

  header.append(dateH1, addBtn);
  container.appendChild(header);

  // Subline: optional exam countdown + today's total (tap -> Record tab)
  const subline = document.createElement('button');
  subline.type = 'button';
  subline.className = 'today-subline pressable';
  const parts = [];
  if (settings?.examDate) {
    const days = diffDays(todayKey, settings.examDate);
    if (days >= 0) {
      parts.push(t('today.examCountdown', { days }));
    }
  }
  const totalSpan = document.createElement('span');
  totalSpan.className = 'today-subline-total tabular';
  totalSpan.textContent = t('today.todayTotal', { duration: formatDurationJa(totals.totalMin) });

  if (parts.length > 0) {
    const cdSpan = document.createElement('span');
    cdSpan.textContent = `${parts[0]} · `;
    subline.append(cdSpan, totalSpan);
  } else {
    subline.append(totalSpan);
  }
  subline.addEventListener('click', () => onNavigate('/record'));
  container.appendChild(subline);

  // Main 1-col / 2-col grid (Design 4-2)
  const grid = document.createElement('div');
  grid.className = 'today-grid';

  const primaryCol = document.createElement('div');
  primaryCol.className = 'today-primary';

  // 1. Empty State (first-run after clearing demo; Item 7 + Item 1a)
  if (isFirstRunEmpty) {
    const emptySec = document.createElement('section');
    emptySec.className = 'section-block';
    const card = document.createElement('div');
    card.className = 'state-card';
    const p = document.createElement('p');
    p.className = 'state-card-text';
    p.textContent = t('today.emptyMessage');

    const actions = document.createElement('div');
    actions.className = 'state-card-actions';

    const addCta = document.createElement('button');
    addCta.type = 'button';
    addCta.className = 'btn btn-primary btn-sm pressable';
    addCta.textContent = t('today.emptyAction');
    addCta.addEventListener('click', () => {
      openAddTaskSheet({ store, todayKey, onSaved: onRefresh });
    });

    const mapCta = document.createElement('button');
    mapCta.type = 'button';
    mapCta.className = 'btn btn-secondary btn-sm pressable';
    mapCta.textContent = t('today.emptyMapAction');
    mapCta.addEventListener('click', () => onNavigate('/map'));

    actions.append(addCta, mapCta);
    card.append(p, actions);

    if (!standalone) {
      const hsHint = document.createElement('p');
      hsHint.className = 'home-screen-hint home-screen-hint--inline t-footnote';
      hsHint.textContent = t('today.homeScreenHint');
      card.appendChild(hsHint);
    }

    emptySec.appendChild(card);
    primaryCol.appendChild(emptySec);
  }

  // 2. Resume Card ("前回ここまで" — Hero of Today screen)
  if (resumeCard && !dayLog.lightMode) {
    const resumeSec = document.createElement('section');
    resumeSec.className = 'section-block';

    const secHead = document.createElement('div');
    secHead.className = 'section-heading';
    const h2 = document.createElement('h2');
    h2.className = 'section-title';
    h2.textContent = t('today.resumeHeading');
    secHead.appendChild(h2);
    resumeSec.appendChild(secHead);

    const card = document.createElement('article');
    card.className = 'resume-card';

    const cardBodyBtn = document.createElement('button');
    cardBodyBtn.type = 'button';
    cardBodyBtn.className = 'resume-card-body pressable pressable-surface';

    const trackLine = document.createElement('div');
    trackLine.className = 'resume-track-line';
    const trackLbl = resolveTrackLabel(resumeCard.trackId, settings, pack);
    trackLine.appendChild(createTrackShape(resumeCard.trackId, { ariaLabel: trackLbl }));
    const titleSpan = document.createElement('span');
    titleSpan.className = 'resume-title-text';
    titleSpan.textContent = `${trackLbl} · ${resumeCard.title}`;
    trackLine.appendChild(titleSpan);
    cardBodyBtn.appendChild(trackLine);

    if (resumeCard.position) {
      const posEl = document.createElement('div');
      posEl.className = 'resume-position';
      posEl.textContent = resumeCard.position;
      cardBodyBtn.appendChild(posEl);
    }

    const nextEl = document.createElement('div');
    nextEl.className = 'resume-next-step';
    nextEl.textContent = t('today.nextStepPrefix', { text: resumeCard.nextStep });
    cardBodyBtn.appendChild(nextEl);

    cardBodyBtn.addEventListener('click', () => {
      openItemDetailSheet({ item: resumeCard, settings, pack, onStartSession });
    });

    const footer = document.createElement('div');
    footer.className = 'resume-footer';

    const whenEl = document.createElement('span');
    whenEl.className = 'resume-when';
    whenEl.textContent = formatRelativeDateTimeJa(resumeCard.endedAt, now, dayStartHour);

    const contBtn = document.createElement('button');
    contBtn.type = 'button';
    contBtn.className = 'btn btn-primary btn-sm pressable';
    contBtn.appendChild(createIcon('play', { size: 14 }));
    const contText = document.createElement('span');
    contText.textContent = t('today.resumeContinue');
    contBtn.appendChild(contText);
    contBtn.addEventListener('click', () => {
      onStartSession({
        trackId: resumeCard.trackId,
        ref: { ...resumeCard.ref, title: resumeCard.title },
        prevPosition: resumeCard.position || null,
      });
    });

    footer.append(whenEl, contBtn);
    card.append(cardBodyBtn, footer);
    resumeSec.appendChild(card);
    primaryCol.appendChild(resumeSec);
  }

  // 3. All-Done state
  if (isAllDone) {
    const doneSec = document.createElement('section');
    doneSec.className = 'section-block';
    const card = document.createElement('div');
    card.className = 'state-card';
    const title = document.createElement('p');
    title.className = 't-headline';
    title.textContent = t('today.allDoneTitle');
    const sub = document.createElement('p');
    sub.className = 't-subhead tabular';
    sub.textContent = t('today.todayTotal', { duration: formatDurationJa(totals.totalMin) });
    card.append(title, sub);
    doneSec.appendChild(card);
    primaryCol.appendChild(doneSec);
  }

  // 4. Today list (up to 5 items; completed items remain dimmed at bottom; Item 5 & 12)
  const hasTodayRows =
    todayList.items.length > 0 || todayList.completedItems.length > 0;
  if (!dayLog.lightMode && (hasTodayRows || urgentOverflow > 0)) {
    const listSec = document.createElement('section');
    listSec.className = 'section-block';

    if (hasTodayRows) {
      const secHead = document.createElement('div');
      secHead.className = 'section-heading';
      const h2 = document.createElement('h2');
      h2.className = 'section-title';
      h2.textContent = t('today.listHeading');
      const countEl = document.createElement('span');
      countEl.className = 'section-count';
      countEl.textContent = `${todayList.items.length + todayList.completedItems.length} / ${todayList.maxSlots}`;
      secHead.append(h2, countEl);
      listSec.appendChild(secHead);

      const ul = document.createElement('ul');
      ul.className = 'row-list';

      for (const item of todayList.items) {
        const displayTitle = item.isReview
          ? t('today.reviewPrefix', { title: item.title })
          : item.title;

        let metaText = null;
        let metaIsBadge = false;
        if (item.badge === 'overdue') {
          metaText = t('today.badgeOverdue');
          metaIsBadge = true;
        } else if (item.badge === 'dueToday') {
          metaText = t('today.badgeDueToday');
          metaIsBadge = true;
        } else if (typeof item.daysLeft === 'number') {
          metaText = t('today.daysLeft', { days: item.daysLeft });
        } else if (item.isReview) {
          metaText = t('today.badgeReview');
          metaIsBadge = true;
        }

        const trackLbl = resolveTrackLabel(item.trackId, settings, pack);
        const row = createRow({
          title: displayTitle,
          subtitle: item.subtitle || null,
          trackId: item.trackId,
          trackLabel: trackLbl,
          metaText,
          metaIsBadge,
          checkAriaLabel: t('today.checkAria', { title: displayTitle }),
          onClick: () => {
            onStartSession({
              trackId: item.trackId,
              ref: { ...item.ref, title: item.title },
              prevPosition: item.task?.position || null,
            });
          },
          onLongPress: () => {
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
          },
          onCheck: async ({ checkBtn }) => {
            if (checkBtn.dataset.done === '1') return;
            checkBtn.dataset.done = '1';
            checkBtn.classList.add('is-checked');
            checkBtn.setAttribute('aria-pressed', 'true');

            const nowIso = formatLocalISO(new Date());
            const prevLog = {
              ...dayLog,
              completedToday: [...(dayLog.completedToday || [])],
            };
            let undoEntityFn = null;
            let completedEntry = null;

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
                subtitle: item.subtitle || null,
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
              const nextCompleted = (prevLog.completedToday || []).filter(
                (e) => e && e.itemId !== completedEntry.itemId
              );
              nextCompleted.push(completedEntry);
              await store.put('dayLogs', {
                ...prevLog,
                completedToday: nextCompleted,
                updatedAt: nowIso,
              });
            }

            const refreshTimer = setTimeout(() => {
              onRefresh();
            }, 260);
            pendingRefreshTimers.push(refreshTimer);

            showToast(t('today.toastCompleted'), {
              actionLabel: t('today.toastUndo'),
              durationMs: 4000,
              onAction: async () => {
                clearTimeout(refreshTimer);
                if (undoEntityFn) await undoEntityFn();
                await store.put('dayLogs', {
                  ...prevLog,
                  updatedAt: formatLocalISO(new Date()),
                });
                onRefresh();
              },
            });
          },
        });
        ul.appendChild(row);
      }

      // Completed-today rows stay dimmed at the bottom of the Today list (Item 12)
      for (const item of todayList.completedItems) {
        const displayTitle = item.isReview
          ? t('today.reviewPrefix', { title: item.title })
          : item.title;
        const trackLbl = resolveTrackLabel(item.trackId, settings, pack);

        const row = createRow({
          title: displayTitle,
          subtitle: item.subtitle || null,
          trackId: item.trackId,
          trackLabel: trackLbl,
          checked: true,
          showChevron: false,
          checkAriaLabel: t('today.uncheckAria', { title: displayTitle }),
          onClick: () => {
            openItemDetailSheet({ item, settings, pack, onStartSession });
          },
          onCheck: async () => {
            const nowIso = formatLocalISO(new Date());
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
            const nextCompleted = (dayLog.completedToday || []).filter(
              (e) => e && e.itemId !== item.itemId
            );
            await store.put('dayLogs', {
              ...dayLog,
              completedToday: nextCompleted,
              updatedAt: nowIso,
            });
            showToast(t('today.toastUncompleted'));
            onRefresh();
          },
        });
        ul.appendChild(row);
      }

      listSec.appendChild(ul);
    }

    // Overflow notice when incomplete assignments due within 48h exceed displayed assignment slots (Item 5)
    if (urgentOverflow > 0) {
      const overflowBtn = document.createElement('button');
      overflowBtn.type = 'button';
      overflowBtn.className = 'today-overflow-link pressable tabular';
      overflowBtn.textContent = t('today.urgentOverflowLink', { count: urgentOverflow });
      overflowBtn.addEventListener('click', () => onNavigate('/plan'));
      listSec.appendChild(overflowBtn);
    }

    primaryCol.appendChild(listSec);
  }

  // 5. Minimal Line section (always visible — even in light mode)
  const minLineSec = document.createElement('section');
  minLineSec.className = 'section-block';

  const minHead = document.createElement('div');
  minHead.className = 'section-heading';
  const minH2 = document.createElement('h2');
  minH2.className = 'section-title';
  minH2.textContent = t('today.minLineHeading');
  minHead.appendChild(minH2);
  minLineSec.appendChild(minHead);

  const minLabel =
    settings?.minLine?.label ||
    pack?.defaultMinLine?.label ||
    t('defaults.minLineLabel');
  const minMinutes =
    settings?.minLine?.minutes ??
    pack?.defaultMinLine?.minutes ??
    t('defaults.minLineMinutes');
  const minTitle = `${minLabel} · ${t('today.minLineMeta', { minutes: minMinutes })}`;

  const minUl = document.createElement('ul');
  minUl.className = 'row-list';
  minUl.appendChild(
    createRow({
      title: minTitle,
      trackId: null,
      checked: Boolean(dayLog.minLineDone),
      checkAriaLabel: t('today.minLineCheckAria'),
      onClick: () => {
        onStartSession({
          trackId: 'exam',
          ref: { type: 'minline', id: 'minline', title: minLabel },
          prevPosition: null,
        });
      },
      onCheck: async () => {
        const prevLog = { ...dayLog };
        const nextDone = !dayLog.minLineDone;
        await store.put('dayLogs', { ...prevLog, minLineDone: nextDone });
        onRefresh();
        showToast(nextDone ? t('today.toastMinLineDone') : t('today.toastMinLineUndone'), {
          actionLabel: t('today.toastUndo'),
          durationMs: 4000,
          onAction: async () => {
            await store.put('dayLogs', prevLog);
            onRefresh();
          },
        });
      },
    })
  );
  minLineSec.appendChild(minUl);
  primaryCol.appendChild(minLineSec);

  // 6. Light Mode toggle button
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
  primaryCol.appendChild(lightWrap);

  grid.appendChild(primaryCol);

  // 7. Right column for iPad 820px+ (regular/wide, Design 4-2)
  const sideCol = document.createElement('aside');
  sideCol.className = 'today-side';

  // 7a. Today summary card (total + stacked track bar + text legend)
  const sumSec = document.createElement('section');
  const sumHead = document.createElement('div');
  sumHead.className = 'section-heading';
  const sumH2 = document.createElement('h2');
  sumH2.className = 'section-title';
  sumH2.textContent = t('today.summaryHeading');
  sumHead.appendChild(sumH2);
  sumSec.appendChild(sumHead);

  const sumCard = document.createElement('div');
  sumCard.className = 'card summary-card';

  const bigTotal = document.createElement('div');
  bigTotal.className = 't-title1 tabular';
  bigTotal.textContent = formatDurationJa(totals.totalMin);
  sumCard.appendChild(bigTotal);

  const bar = document.createElement('div');
  bar.className = 'stacked-bar';
  bar.setAttribute('aria-hidden', 'true');
  if (totals.totalMin > 0) {
    for (const trId of ['exam', 'research', 'assignment']) {
      const m = totals.byTrack[trId] || 0;
      if (m <= 0) continue;
      const seg = document.createElement('div');
      seg.className = `stacked-seg-${trId}`;
      seg.style.width = `${(m / totals.totalMin) * 100}%`;
      bar.appendChild(seg);
    }
  }
  sumCard.appendChild(bar);

  const legend = document.createElement('div');
  legend.className = 'summary-legend';
  for (const trId of ['exam', 'research', 'assignment']) {
    const itemEl = document.createElement('span');
    itemEl.className = 'legend-item';
    itemEl.append(
      createTrackShape(trId),
      document.createTextNode(
        `${resolveTrackLabel(trId, settings, pack)} ${formatDurationJa(totals.byTrack[trId] || 0)}`
      )
    );
    legend.appendChild(itemEl);
  }
  sumCard.appendChild(legend);
  sumSec.appendChild(sumCard);
  sideCol.appendChild(sumSec);

  // 7b. Upcoming 3 deadlines
  const upSec = document.createElement('section');
  const upHead = document.createElement('div');
  upHead.className = 'section-heading';
  const upH2 = document.createElement('h2');
  upH2.className = 'section-title';
  upH2.textContent = t('today.upcomingHeading');
  upHead.appendChild(upH2);
  upSec.appendChild(upHead);

  if (upcoming.length === 0) {
    const emptyCard = document.createElement('div');
    emptyCard.className = 'card';
    const p = document.createElement('p');
    p.className = 't-subhead';
    p.textContent = t('today.noUpcoming');
    emptyCard.appendChild(p);
    upSec.appendChild(emptyCard);
  } else {
    const upUl = document.createElement('ul');
    upUl.className = 'row-list';
    for (const { task, diff } of upcoming) {
      let metaText = formatShortDateJa(task.dueOn);
      let metaIsBadge = false;
      if (diff < 0) {
        metaText = t('today.badgeOverdue');
        metaIsBadge = true;
      } else if (diff === 0) {
        metaText = t('today.badgeDueToday');
        metaIsBadge = true;
      } else {
        metaText = t('today.daysLeft', { days: diff });
      }
      upUl.appendChild(
        createRow({
          title: task.title,
          trackId: task.trackId,
          metaText,
          metaIsBadge,
          showCheck: false,
          onClick: () => {
            onStartSession({
              trackId: task.trackId,
              ref: { type: 'task', id: task.id, title: task.title },
              prevPosition: task.position || null,
            });
          },
        })
      );
    }
    upSec.appendChild(upUl);
  }

  sideCol.appendChild(upSec);
  grid.appendChild(sideCol);
  container.appendChild(grid);

  // Unexported sessions backup notice at bottom of Today screen (Item 8 + Item 4)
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

  // SW Update Banner at bottom of Today screen (Design 6-3)
  if (swUpdateAvailable && onApplySwUpdate) {
    const swBanner = document.createElement('div');
    swBanner.className = 'sw-update-banner sw-update-banner--today';
    const msg = document.createElement('span');
    msg.className = 't-subhead';
    msg.style.color = 'var(--ink)';
    msg.textContent = t('sw.updateAvailable');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary btn-sm pressable';
    btn.append(createIcon('refresh-cw', { size: 16 }), document.createTextNode(t('sw.updateBtn')));
    btn.addEventListener('click', () => onApplySwUpdate());
    swBanner.append(msg, btn);
    container.appendChild(swBanner);
  }

  return {
    destroy() {
      for (const timer of pendingRefreshTimers) clearTimeout(timer);
    },
  };
}
