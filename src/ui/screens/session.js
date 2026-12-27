import {
  resolveEffectiveLinks,
  resolveLinkHref,
  resolveSessionLinks,
  resolveTrackLabel,
  sanitizeAllowedHref,
} from '../../content/loader.js';
import {
  formatDurationJa,
  formatElapsed,
  formatLocalISO,
  formatSessionDurationJa,
  formatTimeHHMM,
  formatTimeJa,
  getDurationMinutesFloor,
} from '../../domain/daykey.js';
import { resolveVisualHrefForUnit } from '../../domain/quiz.js';
import {
  computeActiveElapsedMs,
  discardActiveSession,
  isCompactLandscape,
  resolveSessionContext,
  saveSessionReflection,
} from '../../domain/session.js';
import {
  computeTodayTotals,
  removeCompletedTodayEntry,
  setDayLogMinLineDone,
} from '../../domain/today.js';
import { t } from '../../i18n/ja.js';
import { createIcon, createTrackShape, createUnitStatusIcon } from '../icon.js';
import { createChip, createChipGroup } from '../components/chip.js';
import { openAlertDialog, openSheet } from '../components/sheet.js';
import { showToast } from '../components/toast.js';

import { renderClockMode } from './clock.js';

let staleSheetOpen = false;

function isTouchDevice() {
  return Boolean(
    globalThis.matchMedia?.('(pointer: coarse)')?.matches ||
      (globalThis.navigator?.maxTouchPoints || 0) > 0
  );
}

function confirmDiscardActiveSession({ store, onDiscarded, closeParentSheet = null }) {
  openAlertDialog({
    title: t('session.discardConfirmTitle'),
    body: t('session.discardConfirmBody'),
    confirmLabel: t('session.discardConfirmOk'),
    cancelLabel: t('session.discardConfirmCancel'),
    onConfirm: async () => {
      await discardActiveSession(store);
      if (closeParentSheet) closeParentSheet('discarded');
      if (onDiscarded) onDiscarded();
      showToast(t('session.toastDiscarded'));
    },
  });
}

/**
 * Open the Stale Session confirmation sheet (Design 1-2) from any route.
 * Guarded by module-level staleSheetOpen so concurrent bootstrap/visibility events never stack sheets.
 */
export function openStaleSessionSheet({
  activeSession,
  lastActivityAtMs,
  staleMin,
  store,
  pack,
  onContinue,
  onSessionFinished,
  onSessionDiscarded = null,
  onSessionUndone = null,
}) {
  if (staleSheetOpen || !activeSession) return false;
  staleSheetOpen = true;
  const handleDiscarded = onSessionDiscarded || onSessionFinished;
  openSheet({
    title: t('session.staleTitle'),
    dismissible: false,
    onClose: () => {
      staleSheetOpen = false;
    },
    content: ({ close }) => {
      const col = document.createElement('div');
      col.className = 'sheet-actions-col';
      col.style.gap = '12px';

      const desc = document.createElement('p');
      desc.className = 't-subhead';
      desc.textContent = t('session.staleBody', { minutes: staleMin });

      const contBtn = document.createElement('button');
      contBtn.type = 'button';
      contBtn.className = 'btn btn-primary btn-lg pressable';
      contBtn.textContent = t('session.staleContinue');
      contBtn.addEventListener('click', async () => {
        if (onContinue) await onContinue();
        close('continue');
      });

      const endAtBtn = document.createElement('button');
      endAtBtn.type = 'button';
      endAtBtn.className = 'btn btn-secondary btn-lg pressable';
      endAtBtn.textContent = t('session.staleEndAt', {
        time: formatTimeJa(new Date(lastActivityAtMs)),
      });
      endAtBtn.addEventListener('click', () => {
        close('end-at');
        openReflectionSheet({
          activeSession,
          endedAtMs: lastActivityAtMs,
          store,
          pack,
          onSaved: onSessionFinished,
          onUndo: onSessionUndone,
          onDiscard: handleDiscarded,
        });
      });

      const discardBtn = document.createElement('button');
      discardBtn.type = 'button';
      discardBtn.className = 'btn btn-danger btn-lg pressable';
      discardBtn.textContent = t('session.discard');
      discardBtn.addEventListener('click', () => {
        confirmDiscardActiveSession({
          store,
          onDiscarded: handleDiscarded,
          closeParentSheet: close,
        });
      });

      col.append(desc, contBtn, endAtBtn, discardBtn);
      return col;
    },
  });
  return true;
}

/**
 * Open the Reflection Sheet (Design 1-2a) when ending a session.
 * The 3 rating buttons act as immediate Save buttons (with double-submit guard).
 */
export function openReflectionSheet({
  activeSession,
  endedAtMs,
  store,
  pack,
  initialNextStep = '',
  initialMarkDone = false,
  onSaved,
  onUndo = null,
  onDiscard = null,
  onCancel = null,
}) {
  const snap = store.snapshot();
  const settings = snap.settings || {};
  const dayStartHour = settings.dayStartHour ?? 4;

  const effectiveMs = computeActiveElapsedMs(activeSession, endedAtMs);
  const durationMin = getDurationMinutesFloor(effectiveMs);
  const durationLabel = formatSessionDurationJa(effectiveMs);
  const title = activeSession.ref?.title || resolveTrackLabel(activeSession.trackId, settings, pack);
  const isExam = activeSession.trackId === 'exam' && activeSession.ref?.type === 'unit';
  const isTask = activeSession.ref?.type === 'task';
  const isMinLine = activeSession.ref?.type === 'minline';

  const ratingLabels = isExam ? t('session.ratingExam') : t('session.ratingFocus');
  const isUnderOneMin = durationMin < 1;

  // Shared refs between scrollable body and pinned footer (P1-8, P2-3)
  let nextInput = null;
  let posInput = null;
  let doneCheckbox = null;
  const saveButtons = [];
  let saving = false;
  // Captured once before the first save attempt so retries after storage error never double-count (P1-C)
  const saveBaseline = {
    captured: false,
    prevUnitProgress: null,
    prevTask: null,
    prevMinLineDone: false,
  };

  async function saveWithRating(rating, close) {
    if (saving) return;
    saving = true;
    for (const b of saveButtons) b.disabled = true;

    const nextStepVal = nextInput?.value.trim() || null;
    const posVal = posInput?.value.trim() || null;
    const markDone = Boolean(doneCheckbox?.checked);

    let savedResult;
    try {
      savedResult = await saveSessionReflection({
        store,
        activeSession,
        endedAtMs,
        dayStartHour,
        rating,
        nextStep: nextStepVal,
        position: posVal,
        markDone,
        title,
        baseline: saveBaseline,
      });
    } catch (err) {
      console.error('Session save failed:', err);
      saving = false;
      for (const b of saveButtons) b.disabled = false;
      showToast(t('common.storageFullError'));
      return;
    }

    const {
      dayKey,
      progressId,
      prevUnitProgress,
      prevTask,
      addedCompletedItemId,
      prevMinLineDone,
    } = savedResult;

    const afterSnap = store.snapshot();
    const afterUp = isExam && progressId
      ? (afterSnap.unitProgress || []).find((u) => u && u.id === progressId)
      : null;
    const prevStatus = prevUnitProgress?.status || 'untouched';
    const nextStatus = afterUp?.status || prevStatus;
    const statusChangedLine =
      isExam && prevStatus !== nextStatus
        ? `${title} → ${t(`detail.unitStatus.${nextStatus}`)}`
        : null;
    const todayTotalsAfter = computeTodayTotals({
      sessions: afterSnap.sessions,
      todayKey: dayKey,
    });
    const prevDayMin = Math.max(0, todayTotalsAfter.totalMin - durationMin);

    close('saved');
    if (onSaved) onSaved();

    // P1-4a & P1-4b: 1.2s M-grow completion feedback overlay (no extra tap required)
    if (typeof document !== 'undefined' && durationMin >= 1) {
      const ov = document.createElement('div');
      ov.className = 'session-grow-banner';
      ov.setAttribute('role', 'status');
      const goalMin = Math.max(60, todayTotalsAfter.totalMin);
      const fromPct = Math.min(100, Math.round((prevDayMin / goalMin) * 100));
      const toPct = Math.min(100, Math.round((todayTotalsAfter.totalMin / goalMin) * 100));

      const headline = document.createElement('div');
      headline.className = 'session-grow-head tabular';
      headline.textContent = `＋${durationMin}分　今日 ${formatDurationJa(todayTotalsAfter.totalMin)}`;

      const track = document.createElement('div');
      track.className = 'session-grow-track';
      const fill = document.createElement('div');
      fill.className = 'session-grow-fill';
      fill.style.width = `${fromPct}%`;
      track.appendChild(fill);

      ov.append(headline, track);
      if (statusChangedLine) {
        const stLine = document.createElement('div');
        stLine.className = 'session-grow-status';
        stLine.textContent = statusChangedLine;
        ov.appendChild(stLine);
      }
      document.body.appendChild(ov);
      requestAnimationFrame(() => {
        fill.style.width = `${toPct}%`;
      });
      setTimeout(() => {
        ov.classList.add('is-leaving');
        setTimeout(() => ov.remove(), 180);
      }, 1200);
    }

    // Targeted Undo toast (P1-4: never overwrites unrelated dayLog mutations)
    showToast(t('session.toastSaved', { duration: durationLabel }), {
      actionLabel: t('today.toastUndo'),
      durationMs: 5000,
      onAction: async () => {
        await store.remove('sessions', activeSession.id);
        if (isExam && progressId) {
          if (prevUnitProgress) {
            await store.put('unitProgress', {
              ...prevUnitProgress,
              updatedAt: formatLocalISO(new Date()),
            });
          } else {
            await store.remove('unitProgress', progressId);
          }
        } else if (isTask && prevTask) {
          await store.put('tasks', {
            ...prevTask,
            updatedAt: formatLocalISO(new Date()),
          });
        }
        if (addedCompletedItemId) {
          await removeCompletedTodayEntry(store, dayKey, addedCompletedItemId);
        } else if (isMinLine) {
          await setDayLogMinLineDone(store, dayKey, prevMinLineDone);
        }
        if (onUndo) onUndo();
        showToast(t('session.toastSaveUndone'));
        openReflectionSheet({
          activeSession: {
            ...activeSession,
            prevPosition: posVal || activeSession.prevPosition || null,
          },
          endedAtMs,
          store,
          pack,
          initialNextStep: nextStepVal || '',
          initialMarkDone: markDone,
          onSaved,
          onUndo,
          onDiscard,
        });
      },
    });
  }

  openSheet({
    title: t('session.reflectTitle', {
      duration: durationLabel,
      title,
    }),
    dismissible: true,
    onClose: (reason) => {
      if (reason !== 'saved' && reason !== 'discarded' && onCancel) onCancel();
    },
    content: () => {
      const wrap = document.createElement('div');
      wrap.className = 'sheet-actions-col';
      wrap.style.gap = '16px';

      // UX §12 S8: Hero duration + title summary at top of reflection sheet body
      const summary = document.createElement('div');
      summary.className = 'reflect-summary';
      const durEl = document.createElement('div');
      durEl.className = 'reflect-summary-duration tabular';
      durEl.textContent = durationLabel;
      const titleSummaryEl = document.createElement('div');
      titleSummaryEl.className = 'reflect-summary-title';
      titleSummaryEl.textContent = title;
      summary.append(durEl, titleSummaryEl);
      wrap.appendChild(summary);

      // Next step input (17px; no auto-focus on touch devices, P1-8)
      const nextField = document.createElement('div');
      nextField.className = 'field';
      const nextLabel = document.createElement('label');
      nextLabel.className = 'field-label';
      nextLabel.htmlFor = 'reflect-next-step';
      nextLabel.textContent = t('session.reflectNextStep');
      nextInput = document.createElement('input');
      nextInput.id = 'reflect-next-step';
      nextInput.type = 'text';
      nextInput.className = 'text-input';
      nextInput.placeholder = t('session.reflectNextStepPlaceholder');
      nextInput.autocomplete = 'off';
      nextInput.value = initialNextStep || '';
      // P1-4c: 3 next-step candidate chips
      const nextChips = createChipGroup(
        ['続きから', '5問解く', '図で確認'].map((cand) =>
          createChip({
            label: cand,
            onClick: () => {
              nextInput.value = cand;
            },
          })
        )
      );
      nextField.append(nextLabel, nextInput, nextChips);
      wrap.appendChild(nextField);

      const reflectContext = resolveSessionContext({
        activeSession,
        sessions: snap.sessions,
        tasks: snap.tasks,
        unitProgress: snap.unitProgress,
        pack,
      });

      // Position input: visible if previous value exists, else collapsed in <details> (UX §12 S9)
      const initialPos = activeSession.prevPosition || reflectContext.prevPosition || '';
      const posField = document.createElement('div');
      posField.className = 'field';
      const posLabel = document.createElement('label');
      posLabel.className = 'field-label';
      posLabel.htmlFor = 'reflect-position';
      posLabel.textContent = t('session.reflectPosition');
      posInput = document.createElement('input');
      posInput.id = 'reflect-position';
      posInput.type = 'text';
      posInput.className = 'text-input';
      posInput.placeholder = t('session.reflectPositionPlaceholder');
      posInput.value = initialPos;
      posField.append(posLabel, posInput);

      if (initialPos) {
        wrap.appendChild(posField);
      } else {
        const posDetails = document.createElement('details');
        posDetails.className = 'collapse-details';
        const posSummary = document.createElement('summary');
        posSummary.className = 'collapse-summary pressable';
        posSummary.textContent = t('session.reflectPositionToggle');
        posDetails.append(posSummary, posField);
        wrap.appendChild(posDetails);
      }

      // Optional completion checkbox
      if (isExam || isTask) {
        const chkRow = document.createElement('label');
        chkRow.className = 'checkbox-row';
        doneCheckbox = document.createElement('input');
        doneCheckbox.type = 'checkbox';
        doneCheckbox.checked = Boolean(initialMarkDone);
        const chkText = document.createElement('span');
        chkText.className = 't-subhead';
        chkText.style.color = 'var(--ink)';
        if (isExam) chkText.textContent = t('session.reflectUnitDone');
        else if (activeSession.trackId === 'research') chkText.textContent = t('session.reflectResearchDone');
        else chkText.textContent = t('session.reflectTaskDone');
        chkRow.append(doneCheckbox, chkText);
        wrap.appendChild(chkRow);
      }

      if (!isTouchDevice()) {
        setTimeout(() => nextInput?.focus(), 60);
      }
      return wrap;
    },
    footer: ({ close }) => {
      const foot = document.createElement('div');
      foot.className = 'sheet-actions-col';
      foot.style.gap = '10px';

      // P2-3: When < 1 minute, make "記録せず破棄" the primary button
      if (isUnderOneMin && onDiscard) {
        const primaryDiscardBtn = document.createElement('button');
        primaryDiscardBtn.type = 'button';
        primaryDiscardBtn.className = 'btn btn-primary btn-lg pressable';
        primaryDiscardBtn.textContent = t('session.discard');
        primaryDiscardBtn.addEventListener('click', () => {
          confirmDiscardActiveSession({
            store,
            onDiscarded: onDiscard,
            closeParentSheet: close,
          });
        });
        saveButtons.push(primaryDiscardBtn);
        foot.appendChild(primaryDiscardBtn);
      }

      const ratingGrid = document.createElement('div');
      ratingGrid.className = 'rating-grid';
      ratingLabels.forEach((lbl, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `rating-btn pressable${isUnderOneMin && onDiscard ? ' rating-btn--secondary' : ''}`;
        btn.textContent = lbl;
        btn.addEventListener('click', () => saveWithRating(idx + 1, close));
        saveButtons.push(btn);
        ratingGrid.appendChild(btn);
      });
      foot.appendChild(ratingGrid);

      const footerWrap = document.createElement('div');
      footerWrap.className = 'reflect-footer-actions';

      if (onDiscard && !isUnderOneMin) {
        const discardLink = document.createElement('button');
        discardLink.type = 'button';
        discardLink.className = 'text-link-btn text-link-btn--danger pressable';
        discardLink.textContent = t('session.discard');
        discardLink.addEventListener('click', () => {
          confirmDiscardActiveSession({
            store,
            onDiscarded: onDiscard,
            closeParentSheet: close,
          });
        });
        saveButtons.push(discardLink);
        footerWrap.appendChild(discardLink);
      }

      const skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.className = 'text-link-btn pressable';
      skipBtn.textContent = t('session.reflectSkipRating');
      skipBtn.addEventListener('click', () => saveWithRating(null, close));
      saveButtons.push(skipBtn);
      footerWrap.appendChild(skipBtn);
      foot.appendChild(footerWrap);

      return foot;
    },
  });
}

/**
 * Render Full-Screen Learning Session (Design 1-2).
 */
export function renderSessionScreen(
  container,
  {
    store,
    pack,
    isEntering = false,
    expandRect = null,
    onMinimize,
    onOpenSettings = null,
    onTogglePause,
    onTouchActivity,
    onSessionFinished,
    onSessionDiscarded = null,
    onSessionUndone = null,
  }
) {
  const handleDiscarded = onSessionDiscarded || onSessionFinished || onMinimize;
  const snap = store.snapshot();
  const activeSession = snap.activeSession;
  const settings = snap.settings || {};

  const screen = document.createElement('div');
  screen.className = `session-screen${isEntering ? ' is-entering' : ''}`;

  if (!activeSession) {
    const empty = document.createElement('div');
    empty.className = 'session-center';
    const msg = document.createElement('p');
    msg.className = 't-headline';
    msg.textContent = t('session.noActiveTitle');
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'btn btn-primary btn-sm pressable';
    back.textContent = t('session.noActiveBack');
    back.addEventListener('click', () => onMinimize());
    empty.append(msg, back);
    screen.appendChild(empty);
    container.appendChild(screen);
    return { destroy() {} };
  }

  const trackLabel = resolveTrackLabel(activeSession.trackId, settings, pack);
  const title = activeSession.ref?.title || trackLabel;

  // 1. Top bar: Minimize, Track + Title, Clock button
  const topbar = document.createElement('header');
  topbar.className = 'session-topbar';

  const minBtn = document.createElement('button');
  minBtn.type = 'button';
  minBtn.className = 'icon-btn pressable';
  minBtn.setAttribute('aria-label', t('session.minimizeAria'));
  minBtn.appendChild(createIcon('chevron-down', { size: 22 }));
  minBtn.addEventListener('click', () => onMinimize());

  const targetEl = document.createElement('div');
  targetEl.className = 'session-target';
  targetEl.appendChild(createTrackShape(activeSession.trackId, { ariaLabel: trackLabel }));
  const targetText = document.createElement('span');
  targetText.className = 'session-target-text';
  targetText.textContent = `${trackLabel} · ${title}`;
  targetEl.appendChild(targetText);

  const clockBtn = document.createElement('button');
  clockBtn.type = 'button';
  clockBtn.className = 'session-clock-btn pressable';
  clockBtn.append(createIcon('clock', { size: 18 }), document.createTextNode(t('session.clockMode')));

  topbar.append(minBtn, targetEl, clockBtn);
  screen.appendChild(topbar);

  // Main layout wrapper (allows 2-col wide landscape when autoClockOnLandscape is OFF)
  const sessionBody = document.createElement('div');
  sessionBody.className = 'session-body';

  // 2. Center: Elapsed time (Hero), Current time, Pause label, External links (only if configured)
  const center = document.createElement('main');
  center.className = 'session-center';

  const elapsedEl = document.createElement('div');
  elapsedEl.className = 'session-elapsed tabular';
  elapsedEl.setAttribute('aria-label', t('session.elapsedAria'));

  const nowEl = document.createElement('div');
  nowEl.className = 'session-now';
  nowEl.setAttribute('aria-label', t('session.currentTimeAria'));

  const statusNote = document.createElement('div');
  statusNote.className = 'session-status-note';

  center.append(elapsedEl, nowEl, statusNote);

  // Resolve session target context (unit status, recommended duration, previous nextStep/position)
  const sessionCtx = resolveSessionContext({
    activeSession,
    sessions: snap.sessions,
    tasks: snap.tasks,
    unitProgress: snap.unitProgress,
    pack,
  });

  const contextBlock = document.createElement('div');
  contextBlock.className = 'session-context';

  // UX §12 S2: Order inside card: ①前回: … -> ②位置: … -> ③status & estimate
  if (sessionCtx.prevNextStep) {
    const nextLine = document.createElement('p');
    nextLine.className = 'session-context-line session-context-next';
    nextLine.textContent = t('session.prevNextStep', { text: sessionCtx.prevNextStep });
    contextBlock.appendChild(nextLine);
  }

  if (sessionCtx.prevPosition) {
    const posLine = document.createElement('p');
    posLine.className = 'session-context-line session-context-position tabular';
    posLine.textContent = t('session.prevPosition', { text: sessionCtx.prevPosition });
    contextBlock.appendChild(posLine);
  }

  // Meta line: unit status (○◐◎● + label) & estimated minutes, or task/minline estimate
  const metaItems = [];
  if (sessionCtx.targetType === 'unit' && sessionCtx.unitStatus) {
    const statusLabel = t(`detail.unitStatus.${sessionCtx.unitStatus}`);
    const statusChip = document.createElement('span');
    statusChip.className = 'session-meta-item';
    statusChip.append(
      createUnitStatusIcon(sessionCtx.unitStatus, { ariaLabel: statusLabel }),
      document.createTextNode(statusLabel)
    );
    metaItems.push(statusChip);
  }

  let estMinutes = sessionCtx.estimatedMin;
  if (sessionCtx.targetType === 'minline') {
    estMinutes =
      settings?.minLine?.minutes ??
      pack?.defaultMinLine?.minutes ??
      t('defaults.minLineMinutes');
  }
  if (estMinutes != null && Number(estMinutes) > 0) {
    const estEl = document.createElement('span');
    estEl.className = 'session-meta-item tabular';
    estEl.textContent = t('session.estimatedMin', { minutes: estMinutes });
    metaItems.push(estEl);
  }

  if (metaItems.length > 0) {
    const metaLine = document.createElement('div');
    metaLine.className = 'session-meta-line';
    metaItems.forEach((node, idx) => {
      if (idx > 0) {
        const sep = document.createElement('span');
        sep.className = 'session-meta-sep';
        sep.setAttribute('aria-hidden', 'true');
        sep.textContent = '·';
        metaLine.appendChild(sep);
      }
      metaLine.appendChild(node);
    });
    contextBlock.appendChild(metaLine);
  }

  if (contextBlock.childElementCount > 0) {
    center.appendChild(contextBlock);
  }

  // P0-4a & P0-4b: Fixed-order outline buttons [解説] [図で見る] [5問解く] for unit sessions (omit missing)
  const rawSessionLinks = resolveSessionLinks({
    unit: sessionCtx.unit,
    task: sessionCtx.task,
    minLine: sessionCtx.targetType === 'minline',
    settings,
    pack,
  });

  function appendNoteReturnParams(rawUrl) {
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

  let links = rawSessionLinks;
  if (sessionCtx.targetType === 'unit' && sessionCtx.unit) {
    const ordered = [];
    const guideLink = rawSessionLinks.find((l) => l.type === 'guide');
    if (guideLink) {
      ordered.push({
        type: 'guide',
        label: '解説',
        href: appendNoteReturnParams(guideLink.href),
        external: false,
      });
    }
    const visualHref = resolveVisualHrefForUnit(sessionCtx.unit.id, settings, pack);
    if (visualHref) {
      ordered.push({
        type: 'visual',
        label: '図で見る',
        href: appendNoteReturnParams(visualHref),
        external: false,
      });
    }
    const effectiveLinks = resolveEffectiveLinks(settings?.links, pack);
    const quizBase = sanitizeAllowedHref(effectiveLinks.quizBase);
    if (quizBase) {
      try {
        const qu = new URL(quizBase);
        qu.searchParams.set('unit', sessionCtx.unit.id);
        qu.searchParams.set('n', '5');
        qu.searchParams.set('from', 'note');
        if (typeof window !== 'undefined' && /^https?:|^file:/.test(window.location.href)) {
          qu.searchParams.set('back', window.location.href);
        }
        ordered.push({
          type: 'quiz',
          label: '5問解く',
          href: qu.href,
          external: false,
        });
      } catch {
        // ignore invalid base
      }
    }
    links = ordered;
  }

  const hasUnresolvedUnitLinks = Boolean(
    sessionCtx.targetType === 'unit' &&
      sessionCtx.unit &&
      Array.isArray(sessionCtx.unit.links) &&
      sessionCtx.unit.links.some((l) => !resolveLinkHref(l.href, settings?.links || {}, pack))
  );

  const linksArea = document.createElement('div');
  linksArea.className = 'session-links-area';

  if (links.length > 0) {
    const linksWrap = document.createElement('div');
    linksWrap.className = 'session-links';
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
      a.addEventListener('click', () => {
        onTouchActivity();
        showToast(t('session.toastTimerRunning'));
      });
      linksWrap.appendChild(a);
    }
    if (linksWrap.childElementCount > 0) {
      if (linksWrap.childElementCount === 2) {
        linksWrap.classList.add('session-links--pair');
      }
      linksArea.appendChild(linksWrap);
    }
    if (hasUnresolvedUnitLinks && onOpenSettings) {
      const partialBtn = document.createElement('button');
      partialBtn.type = 'button';
      partialBtn.className = 'session-settings-link pressable';
      partialBtn.textContent = t('session.linksPartialHint');
      partialBtn.addEventListener('click', () => {
        onTouchActivity();
        onOpenSettings();
      });
      linksArea.appendChild(partialBtn);
    }
  } else if (sessionCtx.targetType === 'unit' || sessionCtx.targetType === 'minline') {
    const emptyBox = document.createElement('div');
    emptyBox.className = 'session-links-empty';
    const hint = document.createElement('p');
    hint.className = 'session-links-hint';
    hint.textContent =
      sessionCtx.targetType === 'unit'
        ? t('session.linksUnsetUnitHint')
        : t('session.linksUnsetMinLineHint');
    emptyBox.appendChild(hint);

    if (onOpenSettings) {
      const settingsBtn = document.createElement('button');
      settingsBtn.type = 'button';
      settingsBtn.className = 'btn btn-ghost btn-sm pressable session-links-settings-btn';
      settingsBtn.textContent = t('session.linksOpenSettings');
      settingsBtn.addEventListener('click', () => {
        onTouchActivity();
        onOpenSettings();
      });
      emptyBox.appendChild(settingsBtn);
    }
    linksArea.appendChild(emptyBox);
  }

  if (linksArea.childElementCount > 0) {
    center.appendChild(linksArea);
  }

  sessionBody.appendChild(center);

  // 3. Controls: Primary row [Pause/Resume (2fr) | End (1fr)] + Discard text link (UX §12 S3-S4)
  const controls = document.createElement('div');
  controls.className = 'session-controls';

  const primaryRow = document.createElement('div');
  primaryRow.className = 'session-primary-row';

  const pauseBtn = document.createElement('button');
  pauseBtn.type = 'button';
  pauseBtn.className = 'btn btn-primary btn-lg pressable';

  const endBtn = document.createElement('button');
  endBtn.type = 'button';
  endBtn.className = 'btn btn-secondary btn-lg pressable';
  endBtn.textContent = t('session.end');

  primaryRow.append(pauseBtn, endBtn);

  const secondaryRow = document.createElement('div');
  secondaryRow.className = 'session-secondary-actions';

  const discardBtn = document.createElement('button');
  discardBtn.type = 'button';
  discardBtn.className = 'session-discard-btn pressable';
  discardBtn.textContent = t('session.discard');

  function getLatestSession() {
    return store.getActiveSession() || activeSession;
  }

  function renderClock() {
    const cur = getLatestSession();
    const nowMs = Date.now();
    const ms = computeActiveElapsedMs(cur, nowMs);
    const { text, isLong } = formatElapsed(ms);
    const isPaused = cur.pausedAtMs != null;

    elapsedEl.textContent = text;
    elapsedEl.classList.toggle('is-long', isLong);
    elapsedEl.classList.toggle('is-paused', isPaused);

    nowEl.textContent = formatTimeHHMM(new Date(nowMs));
    statusNote.textContent = isPaused ? t('session.pausedLabel') : '';
    pauseBtn.textContent = isPaused ? t('session.resume') : t('session.pause');
    // UX §12 S4: Swap primary/secondary roles while paused
    pauseBtn.classList.toggle('btn-primary', !isPaused);
    pauseBtn.classList.toggle('btn-secondary', isPaused);
    endBtn.classList.toggle('btn-primary', isPaused);
    endBtn.classList.toggle('btn-secondary', !isPaused);
  }

  pauseBtn.addEventListener('click', async () => {
    await onTogglePause();
    renderClock();
  });

  endBtn.addEventListener('click', () => {
    const cur = getLatestSession();
    openReflectionSheet({
      activeSession: cur,
      endedAtMs: Date.now(),
      store,
      pack,
      onSaved: onSessionFinished,
      onUndo: onSessionUndone,
      onDiscard: handleDiscarded,
    });
  });

  discardBtn.addEventListener('click', () => {
    confirmDiscardActiveSession({
      store,
      onDiscarded: handleDiscarded,
    });
  });

  // Optional Wake Lock toggle for normal session screen (P2-5)
  let keepAwakeOn = Boolean(settings?.session?.keepScreenAwake);
  let sessionWakeLock = null;
  let sessionDestroyed = false;

  const awakeBtn = document.createElement('button');
  awakeBtn.type = 'button';
  awakeBtn.className = `session-awake-toggle pressable${keepAwakeOn ? ' is-on' : ''}`;
  awakeBtn.setAttribute('aria-pressed', keepAwakeOn ? 'true' : 'false');

  function syncAwakeBtn() {
    awakeBtn.classList.toggle('is-on', keepAwakeOn);
    awakeBtn.setAttribute('aria-pressed', keepAwakeOn ? 'true' : 'false');
    awakeBtn.textContent = keepAwakeOn ? t('session.keepAwakeOn') : t('session.keepAwakeOff');
  }
  syncAwakeBtn();

  async function requestSessionWakeLock() {
    if (sessionDestroyed || !keepAwakeOn || clockHandle) return;
    if (!globalThis.navigator?.wakeLock?.request) return;
    try {
      if (sessionWakeLock && !sessionWakeLock.released) return;
      const sentinel = await navigator.wakeLock.request('screen');
      if (sessionDestroyed || !keepAwakeOn || clockHandle) {
        await sentinel.release().catch(() => {});
        return;
      }
      sessionWakeLock = sentinel;
      sessionWakeLock.addEventListener?.('release', () => {
        if (sessionWakeLock === sentinel) sessionWakeLock = null;
      });
    } catch {
      // Ignore Wake Lock denial on unsupported browsers
    }
  }

  async function releaseSessionWakeLock() {
    if (sessionWakeLock) {
      try {
        await sessionWakeLock.release();
      } catch {
        // Ignore release errors
      }
      sessionWakeLock = null;
    }
  }

  awakeBtn.addEventListener('click', async () => {
    keepAwakeOn = !keepAwakeOn;
    syncAwakeBtn();
    const latestSess = store.snapshot().settings?.session || {};
    await store.putSettings({
      session: { ...latestSess, keepScreenAwake: keepAwakeOn },
    });
    if (keepAwakeOn) {
      await requestSessionWakeLock();
    } else {
      await releaseSessionWakeLock();
    }
  });

  secondaryRow.append(discardBtn);
  controls.append(primaryRow, secondaryRow, awakeBtn);
  sessionBody.appendChild(controls);
  screen.appendChild(sessionBody);
  container.appendChild(screen);

  // P2-3 M-expand: FLIP 280ms ease-out from clicked card rect into full-screen session
  const reducedMotion = Boolean(
    globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
  );
  if (expandRect && !reducedMotion && typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0) {
    const scaleX = Math.max(0.2, expandRect.width / window.innerWidth);
    const scaleY = Math.max(0.15, expandRect.height / window.innerHeight);
    const dx = expandRect.left;
    const dy = expandRect.top;
    screen.classList.add('is-expanding');
    screen.style.transformOrigin = 'top left';
    screen.style.transform = `translate(${dx}px, ${dy}px) scale(${scaleX}, ${scaleY})`;
    screen.style.borderRadius = '16px';
    sessionBody.style.opacity = '0';
    requestAnimationFrame(() => {
      screen.style.transition = 'transform 280ms cubic-bezier(0.2, 0.8, 0.2, 1), border-radius 280ms ease-out';
      screen.style.transform = 'translate(0, 0) scale(1, 1)';
      screen.style.borderRadius = '0px';
      setTimeout(() => {
        screen.style.transition = '';
        screen.style.transform = '';
        screen.style.transformOrigin = '';
        screen.style.borderRadius = '';
        screen.classList.remove('is-expanding');
        sessionBody.style.transition = 'opacity 120ms ease-out';
        sessionBody.style.opacity = '1';
        setTimeout(() => {
          sessionBody.style.transition = '';
        }, 140);
      }, 280);
    });
  }

  // Clock Mode mounting & landscape auto-switch (Item 2: compact <600px only; manual button works at all widths)
  let clockHandle = null;
  let clockHost = null;
  let manualExitedInLandscape = false;
  let enteredManually = false;

  function checkCompactLandscapeNow() {
    return isCompactLandscape(window.innerWidth, window.innerHeight);
  }

  function enterClockMode({ manual = false } = {}) {
    if (clockHandle) return;
    enteredManually = manual;
    releaseSessionWakeLock();
    screen.hidden = true;
    clockHost = document.createElement('div');
    clockHost.className = 'clock-host';
    container.appendChild(clockHost);
    clockHandle = renderClockMode(clockHost, {
      store,
      pack,
      onExitClock: () => {
        if (checkCompactLandscapeNow()) {
          manualExitedInLandscape = true;
        }
        enteredManually = false;
        exitClockMode();
      },
      onTogglePause: async () => {
        await onTogglePause();
        renderClock();
      },
      onRequestEnd: () => {
        const cur = getLatestSession();
        enteredManually = false;
        exitClockMode();
        openReflectionSheet({
          activeSession: cur,
          endedAtMs: Date.now(),
          store,
          pack,
          onSaved: onSessionFinished,
          onUndo: onSessionUndone,
          onDiscard: handleDiscarded,
        });
      },
    });
  }

  function exitClockMode() {
    if (!clockHandle) return;
    clockHandle.destroy();
    clockHandle = null;
    if (clockHost) {
      clockHost.remove();
      clockHost = null;
    }
    screen.hidden = false;
    renderClock();
    requestSessionWakeLock();
  }

  clockBtn.addEventListener('click', () => {
    manualExitedInLandscape = false;
    enterClockMode({ manual: true });
  });

  function checkAutoClock() {
    const autoOn = settings?.session?.autoClockOnLandscape !== false;
    if (!autoOn) return;
    if (checkCompactLandscapeNow()) {
      if (!manualExitedInLandscape && !clockHandle) {
        enterClockMode({ manual: false });
      }
    } else {
      manualExitedInLandscape = false;
      if (clockHandle && !enteredManually) {
        exitClockMode();
      }
    }
  }

  function handleVisibility() {
    if (document.visibilityState === 'visible') {
      renderClock();
      requestSessionWakeLock();
    }
  }

  renderClock();
  checkAutoClock();
  requestSessionWakeLock();

  const tickId = setInterval(renderClock, 250);
  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('focus', handleVisibility);
  window.addEventListener('resize', checkAutoClock);
  window.addEventListener('orientationchange', checkAutoClock);

  return {
    destroy() {
      sessionDestroyed = true;
      clearInterval(tickId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleVisibility);
      window.removeEventListener('resize', checkAutoClock);
      window.removeEventListener('orientationchange', checkAutoClock);
      releaseSessionWakeLock();
      if (clockHandle) {
        clockHandle.destroy();
        clockHandle = null;
      }
      if (clockHost) {
        clockHost.remove();
        clockHost = null;
      }
    },
  };
}
