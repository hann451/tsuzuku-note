import {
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
  getDayKey,
  getDurationMinutesFloor,
} from '../../domain/daykey.js';
import { applyReviewRating } from '../../domain/review.js';
import {
  computeActiveElapsedMs,
  discardActiveSession,
  isCompactLandscape,
  resolveSessionContext,
} from '../../domain/session.js';
import {
  addCompletedTodayEntry,
  removeCompletedTodayEntry,
  setDayLogMinLineDone,
} from '../../domain/today.js';
import { t } from '../../i18n/ja.js';
import { createIcon, createTrackShape, createUnitStatusIcon } from '../icon.js';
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

  async function saveWithRating(rating, close) {
    if (saving) return;
    saving = true;
    for (const b of saveButtons) b.disabled = true;

    const endDate = new Date(endedAtMs);
    const endIso = formatLocalISO(endDate);
    const startDate = new Date(activeSession.startedAtMs);
    const startIso = activeSession.startedAt || formatLocalISO(startDate);
    const dayKey = getDayKey(endDate, dayStartHour);

    const nextStepVal = nextInput?.value.trim() || null;
    const posVal = posInput?.value.trim() || null;
    const markDone = Boolean(doneCheckbox?.checked);

    // Finalize pauses array if ended while paused
    let totalPausedMs = Number(activeSession.pausedMs) || 0;
    const pauses = Array.isArray(activeSession.pauses) ? activeSession.pauses.slice() : [];
    if (activeSession.pausedAtMs != null) {
      const extraPause = Math.max(0, endedAtMs - Number(activeSession.pausedAtMs));
      totalPausedMs += extraPause;
      pauses.push({
        at: formatLocalISO(new Date(activeSession.pausedAtMs)),
        resumedAt: endIso,
      });
    }

    const refClean = activeSession.ref
      ? {
          type: activeSession.ref.type,
          id: activeSession.ref.id || null,
          packId: activeSession.ref.packId || null,
        }
      : null;

    const progressId =
      isExam && activeSession.ref?.id && activeSession.ref?.packId
        ? `${activeSession.ref.packId}:${activeSession.ref.id}`
        : null;
    const isDemoMode = Boolean(store.snapshot().meta?.demoMode);

    let prevUnitProgress = null;
    let prevTask = null;
    let addedCompletedItemId = null;
    let prevMinLineDone = null;

    try {
      prevUnitProgress = progressId
        ? await store.get('unitProgress', progressId)
        : null;
      prevTask =
        isTask && activeSession.ref?.id
          ? await store.get('tasks', activeSession.ref.id)
          : null;
      const existingDayLog = await store.get('dayLogs', dayKey);
      prevMinLineDone = Boolean(existingDayLog?.minLineDone);

      // P1-1: Write related entities FIRST, then write session body LAST
      if (isExam && progressId) {
        const reviewed = applyReviewRating(prevUnitProgress, rating, dayKey, {
          markCompleted: markDone,
        });
        await store.put('unitProgress', {
          id: progressId,
          packId: activeSession.ref.packId,
          unitId: activeSession.ref.id,
          status: reviewed.status,
          review: reviewed.review,
          lastStudiedAt: endIso,
          totalMin: (prevUnitProgress?.totalMin || 0) + durationMin,
          updatedAt: endIso,
        });
        if (markDone) {
          const itemId = `unit:${activeSession.ref.packId}:${activeSession.ref.id}`;
          await addCompletedTodayEntry(store, dayKey, {
            itemId,
            excludeId: progressId,
            slot: 'exam',
            trackId: 'exam',
            ref: { type: 'unit', id: activeSession.ref.id, packId: activeSession.ref.packId },
            title,
            isReview: false,
            prevProgress: prevUnitProgress ? { ...prevUnitProgress } : null,
          });
          addedCompletedItemId = itemId;
        }
      } else if (isTask && prevTask) {
        await store.put('tasks', {
          ...prevTask,
          demo: false,
          nextStep: nextStepVal ?? prevTask.nextStep,
          position: posVal ?? prevTask.position,
          status: markDone ? 'done' : prevTask.status,
          doneAt: markDone ? endIso : prevTask.doneAt,
          updatedAt: endIso,
        });
        if (markDone) {
          const itemId = `task:${prevTask.id}`;
          const slot = prevTask.trackId === 'research' ? 'research' : 'assignment';
          await addCompletedTodayEntry(store, dayKey, {
            itemId,
            excludeId: prevTask.id,
            slot,
            trackId: prevTask.trackId,
            ref: { type: 'task', id: prevTask.id },
            title:
              prevTask.trackId === 'research' && (nextStepVal || prevTask.nextStep)
                ? nextStepVal || prevTask.nextStep
                : prevTask.title,
            subtitle:
              prevTask.trackId === 'research' && (nextStepVal || prevTask.nextStep)
                ? prevTask.title
                : null,
          });
          addedCompletedItemId = itemId;
        }
      } else if (isMinLine) {
        await setDayLogMinLineDone(store, dayKey, true);
      }

      // Write session record LAST (idempotent via pre-generated session ID, P0-2 demoTrial tag)
      await store.put('sessions', {
        id: activeSession.id,
        trackId: activeSession.trackId,
        ref: refClean,
        startedAt: startIso,
        endedAt: endIso,
        pausedMs: totalPausedMs,
        pauses,
        rating,
        nextStep: nextStepVal,
        position: posVal,
        source: 'timer',
        dayKey,
        ...(isDemoMode ? { demoTrial: true } : {}),
        createdAt: endIso,
        updatedAt: endIso,
        deletedAt: null,
      });

      await store.clearActiveSession();
    } catch (err) {
      console.error('Session save failed:', err);
      saving = false;
      for (const b of saveButtons) b.disabled = false;
      showToast(t('common.storageFullError'));
      return;
    }

    close('saved');
    if (onSaved) onSaved();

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
      nextField.append(nextLabel, nextInput);
      wrap.appendChild(nextField);

      const reflectContext = resolveSessionContext({
        activeSession,
        sessions: snap.sessions,
        tasks: snap.tasks,
        unitProgress: snap.unitProgress,
        pack,
      });

      // Position input (optional, prefilled from previous value)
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
      posInput.value = activeSession.prevPosition || reflectContext.prevPosition || '';
      posField.append(posLabel, posInput);
      wrap.appendChild(posField);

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
  screen.className = 'session-screen';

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
  elapsedEl.className = 'session-elapsed';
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

  if (sessionCtx.prevPosition) {
    const posLine = document.createElement('p');
    posLine.className = 'session-context-line session-context-position tabular';
    posLine.textContent = t('session.prevPosition', { text: sessionCtx.prevPosition });
    contextBlock.appendChild(posLine);
  }

  if (sessionCtx.prevNextStep) {
    const nextLine = document.createElement('p');
    nextLine.className = 'session-context-line session-context-next';
    nextLine.textContent = t('session.prevNextStep', { text: sessionCtx.prevNextStep });
    contextBlock.appendChild(nextLine);
  }

  if (contextBlock.childElementCount > 0) {
    center.appendChild(contextBlock);
  }

  // Resolve external links (unit guide/quiz, task Obsidian, min-line quiz/url)
  const links = resolveSessionLinks({
    unit: sessionCtx.unit,
    task: sessionCtx.task,
    minLine: sessionCtx.targetType === 'minline',
    settings,
    pack,
  });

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
      settingsBtn.className = 'btn btn-secondary btn-sm pressable session-links-settings-btn';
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

  // 3. Controls: Primary Pause/Resume (56px), Secondary End + Discard (with confirm)
  const controls = document.createElement('div');
  controls.className = 'session-controls';

  const pauseBtn = document.createElement('button');
  pauseBtn.type = 'button';
  pauseBtn.className = 'btn btn-primary btn-lg pressable';

  const secondaryRow = document.createElement('div');
  secondaryRow.className = 'session-secondary-actions';

  const endBtn = document.createElement('button');
  endBtn.type = 'button';
  endBtn.className = 'session-end-btn pressable';
  endBtn.textContent = t('session.end');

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

  secondaryRow.append(endBtn, discardBtn);
  controls.append(pauseBtn, secondaryRow, awakeBtn);
  sessionBody.appendChild(controls);
  screen.appendChild(sessionBody);
  container.appendChild(screen);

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
