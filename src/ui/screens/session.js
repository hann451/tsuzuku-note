import {
  resolveEffectiveLinks,
  resolveSessionLinks,
  resolveTrackLabel,
  sanitizeAllowedHref,
} from '../../content/loader.js';
import {
  addDays,
  formatDurationJa,
  formatElapsed,
  formatLocalISO,
  formatSessionDurationJa,
  formatTimeJa,
  getCalendarDayKey,
  getDayKey,
  getDurationMinutesFloor,
} from '../../domain/daykey.js';
import { computeUnitCoverage, isNoQuizUnit, isUnitPassed } from '../../domain/mastery.js';
import { extractFeSiteQuestionNumbers, resolveVisualHrefForUnit } from '../../domain/quiz.js';
import {
  shouldShowQuizImportBanner,
  tryImportQuizFromClipboardOrFallback,
} from '../../domain/quizBridge.js';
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
import { createIcon, createTrackShape } from '../icon.js';
import { createChip, createChipGroup } from '../components/chip.js';
import { openQuizImportSheet } from '../components/quiz-import.js';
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
      discardBtn.className = 'text-link-btn text-link-btn--danger pressable stale-discard-link';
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
  // Audit2 P1-3: Never make "記録せず破棄" the primary button on the first onboarding session
  const preferDiscard = isUnderOneMin && !activeSession?.fromOnboarding;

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

    // Audit2 P1-3: Record firstSessionDayKey on first real session so Today can offer exam-date link next day
    if (!afterSnap.meta?.firstSessionDayKey) {
      store.putMeta({ firstSessionDayKey: dayKey }).catch(() => {});
    }

    const matchedUnit = isExam
      ? (pack?.units || []).find((u) => u && u.id === activeSession.ref?.id) || null
      : null;
    const learnedKeyPoint = isExam && markDone && matchedUnit?.keyPoint ? matchedUnit.keyPoint : null;

    close('saved');
    if (onSaved) onSaved();

    // P3-2 & Audit2 P1-4: Completion feedback banner (+N分 今日合計, plus 分かったこと when unit marked done)
    if (typeof document !== 'undefined' && (durationMin >= 1 || learnedKeyPoint)) {
      const ov = document.createElement('div');
      ov.className = 'session-grow-banner';
      ov.setAttribute('role', 'status');

      const headline = document.createElement('div');
      headline.className = 'session-grow-head tabular';
      headline.textContent =
        durationMin >= 1
          ? `＋${durationMin}分　今日 ${formatDurationJa(todayTotalsAfter.totalMin)}`
          : `記録しました　今日 ${formatDurationJa(todayTotalsAfter.totalMin)}`;

      ov.appendChild(headline);
      if (learnedKeyPoint) {
        const kpLine = document.createElement('div');
        kpLine.className = 'session-grow-keypoint';
        kpLine.textContent = `分かったこと：${learnedKeyPoint}`;
        ov.appendChild(kpLine);
      } else if (statusChangedLine) {
        const stLine = document.createElement('div');
        stLine.className = 'session-grow-status';
        stLine.textContent = statusChangedLine;
        ov.appendChild(stLine);
      }
      document.body.appendChild(ov);
      setTimeout(() => {
        ov.classList.add('is-leaving');
        setTimeout(() => ov.remove(), 180);
      }, learnedKeyPoint ? 2400 : 1200);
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
      wrap.style.gap = '14px';

      // P3-1: Completion checkbox FIRST (only for unit or task)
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

      // Single visible input: "次はどこから？" + 3 quick chips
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

      // P3-1: Position input ALWAYS inside collapsed <details> (initialPos shown in summary & prefilled)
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

      const posDetails = document.createElement('details');
      posDetails.className = 'collapse-details';
      const posSummary = document.createElement('summary');
      posSummary.className = 'collapse-summary pressable';
      posSummary.textContent = initialPos
        ? `${t('session.reflectPositionToggle')}（前回: ${initialPos}）`
        : t('session.reflectPositionToggle');
      posDetails.append(posSummary, posField);
      wrap.appendChild(posDetails);

      // Audit2 P1-3: Exam date question removed from first reflection sheet (moved to Today next-day 1-line link)

      if (!isTouchDevice()) {
        setTimeout(() => nextInput?.focus(), 60);
      }
      return wrap;
    },
    footer: ({ close }) => {
      const foot = document.createElement('div');
      foot.className = 'sheet-actions-col';
      foot.style.gap = '10px';

      // P2-3 & Audit2 P1-3: When < 1 minute (and NOT first onboarding session), make "記録せず破棄" primary
      if (preferDiscard && onDiscard) {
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

      // P0-1: Show 1-line pass condition & progress above rating buttons for exam units
      if (isExam && activeSession.ref?.id) {
        const unitObj = (pack?.units || []).find((u) => u && u.id === activeSession.ref.id) || null;
        const unitId = activeSession.ref.id;
        const packId = activeSession.ref.packId || pack?.packId || null;
        const progressId = packId ? `${packId}:${unitId}` : null;
        const prevUp =
          (snap.unitProgress || []).find(
            (u) =>
              u &&
              !u.deletedAt &&
              ((progressId && u.id === progressId) || (u.unitId === unitId && (!packId || u.packId === packId)))
          ) || null;
        const passNote = document.createElement('p');
        passNote.className = 't-footnote reflect-pass-note';
        if (unitObj && isNoQuizUnit(unitObj, { pack })) {
          passNote.textContent = t('session.passConditionNoQuiz');
        } else if (isUnitPassed(prevUp)) {
          passNote.textContent = t('session.passConditionPassed');
        } else {
          const cov = computeUnitCoverage(unitId, snap.quizAttempts || [], {
            pack,
            cycleStartedAt: prevUp?.passCycle?.startedAt || null,
          });
          passNote.textContent = t('session.passConditionUnpassed', {
            n: cov.total,
            required: cov.requiredCorrect,
            answered: cov.answered,
            correct: cov.correct,
          });
        }
        foot.appendChild(passNote);
      }

      const ratingGrid = document.createElement('div');
      ratingGrid.className = 'rating-grid';
      ratingLabels.forEach((lbl, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `rating-btn pressable${preferDiscard && onDiscard ? ' rating-btn--secondary' : ''}`;
        btn.textContent = lbl;
        btn.addEventListener('click', () => saveWithRating(idx + 1, close));
        saveButtons.push(btn);
        ratingGrid.appendChild(btn);
      });
      foot.appendChild(ratingGrid);

      const footerWrap = document.createElement('div');
      footerWrap.className = 'reflect-footer-actions';

      const skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.className = 'text-link-btn pressable';
      skipBtn.textContent = t('session.reflectSkipRating');
      skipBtn.addEventListener('click', () => saveWithRating(null, close));
      saveButtons.push(skipBtn);
      footerWrap.appendChild(skipBtn);

      if (onDiscard && !preferDiscard) {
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

  // 1. P2-1 Top bar: Minimize, Title only (no track prefix), "…" menu button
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
  targetText.textContent = title;
  targetEl.appendChild(targetText);

  const moreBtn = document.createElement('button');
  moreBtn.type = 'button';
  moreBtn.className = 'icon-btn pressable session-more-btn';
  moreBtn.setAttribute('aria-label', 'その他');
  moreBtn.textContent = '…';

  topbar.append(minBtn, targetEl, moreBtn);
  screen.appendChild(topbar);

  // Main layout wrapper (allows 2-col wide landscape when autoClockOnLandscape is OFF)
  const sessionBody = document.createElement('div');
  sessionBody.className = 'session-body';

  // 2. P2-2 Center: Elapsed time (Hero), Estimate or Paused note (no nowEl), Prev-position card, Links
  const center = document.createElement('main');
  center.className = 'session-center';

  const elapsedEl = document.createElement('div');
  elapsedEl.className = 'session-elapsed tabular';
  elapsedEl.setAttribute('aria-label', t('session.elapsedAria'));

  const statusNote = document.createElement('div');
  statusNote.className = 'session-status-note tabular';

  center.append(elapsedEl, statusNote);

  // Resolve session target context (previous position / nextStep / estimate)
  const sessionCtx = resolveSessionContext({
    activeSession,
    sessions: snap.sessions,
    tasks: snap.tasks,
    unitProgress: snap.unitProgress,
    pack,
  });

  let estMinutes = sessionCtx.estimatedMin;
  if (sessionCtx.targetType === 'minline') {
    estMinutes =
      settings?.minLine?.minutes ??
      pack?.defaultMinLine?.minutes ??
      t('defaults.minLineMinutes');
  }
  const numericEstMin = estMinutes != null && Number(estMinutes) > 0 ? Number(estMinutes) : null;

  // P2-2 & Audit2 P1-2: First-time unit guides directly to the primary learning action
  const prevPos = sessionCtx.prevPosition?.trim() || null;
  const prevNext = sessionCtx.prevNextStep?.trim() || null;
  const isFirstVisitUnit = sessionCtx.targetType === 'unit' && !prevPos && !prevNext;
  const visualHrefForFirst =
    sessionCtx.targetType === 'unit' && sessionCtx.unit
      ? resolveVisualHrefForUnit(sessionCtx.unit.id, settings, pack)
      : null;
  const contextBlock = document.createElement('div');
  contextBlock.className = 'session-context';

  if (prevPos || prevNext) {
    const ctxHead = document.createElement('div');
    ctxHead.className = 'session-context-head';
    ctxHead.textContent = t('today.resumeHeading');
    contextBlock.appendChild(ctxHead);

    const line1 = document.createElement('p');
    line1.className = 'session-context-line session-context-next';
    line1.textContent = prevPos || prevNext;
    contextBlock.appendChild(line1);

    if (prevPos && prevNext && prevPos !== prevNext) {
      const line2 = document.createElement('p');
      line2.className = 'session-context-line session-context-position';
      line2.textContent = prevNext;
      contextBlock.appendChild(line2);
    }
    center.appendChild(contextBlock);
  } else if (sessionCtx.targetType === 'unit') {
    const firstNote = document.createElement('p');
    firstNote.className = 'session-first-unit-note';
    firstNote.textContent = visualHrefForFirst ? 'まず動きで見る（3分）' : 'まず読む（解説）から';
    center.appendChild(firstNote);
  }

  // Audit2 P1-2 & P1-8: Unified order [動きで見る] → [読む（解説）] → [解く（クイズ）];
  // on first visit, highlight ONLY the primary entry (visual if present, else guide) as filled button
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
  if (sessionCtx.targetType === 'review') {
    const ordered = [];
    const effectiveLinks = resolveEffectiveLinks(settings?.links, pack);
    const quizBase = sanitizeAllowedHref(effectiveLinks.quizBase);
    const reviewNums = extractFeSiteQuestionNumbers(activeSession.ref?.questionIds || []);
    if (quizBase && reviewNums.length > 0) {
      try {
        const qu = new URL(quizBase);
        qu.searchParams.set('ids', reviewNums.join(','));
        qu.searchParams.set('purpose', 'review');
        qu.searchParams.set('from', 'note');
        if (typeof window !== 'undefined' && /^https?:|^file:/.test(window.location.href)) {
          qu.searchParams.set('back', window.location.href);
        }
        ordered.push({
          type: 'quiz',
          label: `復習を解く（${reviewNums.length}問）`,
          href: qu.href,
          external: false,
          isPrimary: true,
        });
      } catch {
        // ignore invalid base
      }
    }
    links = ordered;
  } else if (sessionCtx.targetType === 'unit' && sessionCtx.unit) {
    const ordered = [];
    const visualHref = visualHrefForFirst;
    if (visualHref) {
      ordered.push({
        type: 'visual',
        label: '動きで見る',
        href: appendNoteReturnParams(visualHref),
        external: false,
        isPrimary: isFirstVisitUnit,
      });
    }
    const guideLink = rawSessionLinks.find((l) => l.type === 'guide');
    if (guideLink) {
      ordered.push({
        type: 'guide',
        label: '読む（解説）',
        href: appendNoteReturnParams(guideLink.href),
        external: false,
        isPrimary: isFirstVisitUnit && !visualHref,
      });
    }
    const effectiveLinks = resolveEffectiveLinks(settings?.links, pack);
    const quizBase = sanitizeAllowedHref(effectiveLinks.quizBase);
    const noQuiz = isNoQuizUnit(sessionCtx.unit, { pack });
    if (quizBase && sessionCtx.unit.quiz !== 'none' && !noQuiz) {
      try {
        const cov = computeUnitCoverage(sessionCtx.unit.id, snap.quizAttempts || [], {
          pack,
          cycleStartedAt: sessionCtx.unitProgress?.passCycle?.startedAt || null,
        });
        const remainingAll = cov.remainingIds.length > 0 ? cov.remainingIds : cov.questionIds;
        const batchNums = extractFeSiteQuestionNumbers(remainingAll.slice(0, 5));
        const qu = new URL(quizBase);
        qu.searchParams.set('unit', sessionCtx.unit.id);
        if (batchNums.length > 0) {
          qu.searchParams.set('ids', batchNums.join(','));
        }
        qu.searchParams.set('purpose', 'unit');
        qu.searchParams.set('from', 'note');
        if (typeof window !== 'undefined' && /^https?:|^file:/.test(window.location.href)) {
          qu.searchParams.set('back', window.location.href);
        }
        ordered.push({
          type: 'quiz',
          label: '解く（クイズ）',
          href: qu.href,
          external: false,
          isPrimary: false,
        });
      } catch {
        // ignore invalid base
      }
    }
    links = ordered;
  }

  const linksArea = document.createElement('div');
  linksArea.className = 'session-links-area';

  if (links.length > 0) {
    const linksWrap = document.createElement('div');
    linksWrap.className = 'session-links';
    for (const link of links) {
      const safeHref = sanitizeAllowedHref(link.href);
      if (!safeHref) continue;
      const a = document.createElement('a');
      a.className = `session-link-btn pressable pressable-surface${link.isPrimary ? ' session-link-btn--primary' : ''}`;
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
        if (link.type === 'quiz') {
          store.putMeta({ lastQuizOpenedAt: formatLocalISO(new Date()) }).catch(() => {});
        }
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
  } else if ((sessionCtx.targetType === 'unit' || sessionCtx.targetType === 'minline') && onOpenSettings) {
    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'text-link-btn pressable session-settings-link';
    settingsBtn.textContent = '教材リンクを設定 ›';
    settingsBtn.addEventListener('click', () => {
      onTouchActivity();
      onOpenSettings();
    });
    linksArea.appendChild(settingsBtn);
  }

  if (linksArea.childElementCount > 0) {
    center.appendChild(linksArea);
  }

  // P1-5 B: Fallback quiz import banner when returning within 2h with 0 auto-synced results
  if (
    pack &&
    shouldShowQuizImportBanner({
      meta: snap.meta,
      quizAttempts: snap.quizAttempts || [],
      nowMs: Date.now(),
    })
  ) {
    const dayStartHour = settings?.dayStartHour ?? 4;
    const importBanner = document.createElement('div');
    importBanner.className = 'quiz-import-banner';
    importBanner.setAttribute('role', 'status');

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'btn btn-secondary btn-sm pressable quiz-import-banner-btn';
    importBtn.textContent = t('today.quizImportBannerBtn');
    importBtn.addEventListener('click', async () => {
      onTouchActivity();
      const res = await tryImportQuizFromClipboardOrFallback({
        store,
        pack,
        dayStartHour,
        onFallbackSheet: () => {
          openQuizImportSheet({
            store,
            pack,
            onImported: () => {
              importBanner.remove();
            },
          });
        },
      });
      if (res.imported) {
        importBanner.remove();
        showToast(t('quiz.toastImported', { added: res.added, skipped: res.skipped }));
      }
    });

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'home-screen-dismiss-btn pressable';
    dismissBtn.textContent = t('today.quizImportBannerDismiss');
    dismissBtn.addEventListener('click', async () => {
      await store.putMeta({ lastQuizOpenedAt: null });
      importBanner.remove();
    });

    importBanner.append(importBtn, dismissBtn);
    center.appendChild(importBanner);
  }

  sessionBody.appendChild(center);

  // 3. P2-3 Controls: ONLY Pause (2fr) and End (1fr); NO session-secondary-actions, NO bottom discard/awake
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

  function getLatestSession() {
    return store.getActiveSession() || activeSession;
  }

  function renderClock() {
    const cur = getLatestSession();
    const nowMs = Date.now();
    const ms = computeActiveElapsedMs(cur, nowMs);
    const { text, isLong } = formatElapsed(ms);
    const isPaused = cur.pausedAtMs != null;
    const elapsedMin = Math.floor(ms / 60000);

    elapsedEl.textContent = text;
    elapsedEl.classList.toggle('is-long', isLong);
    elapsedEl.classList.toggle('is-paused', isPaused);

    // P2-2: Show 一時停止中 when paused; else show 目安 N分 ONLY until elapsed reaches estimate
    if (isPaused) {
      statusNote.textContent = t('session.pausedLabel');
    } else if (numericEstMin != null && elapsedMin < numericEstMin) {
      statusNote.textContent = t('session.estimatedMin', { minutes: numericEstMin });
    } else {
      statusNote.textContent = '';
    }

    pauseBtn.textContent = isPaused ? t('session.resume') : t('session.pause');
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

  // Wake Lock state (controlled via "…" menu sheet per P2-1)
  let keepAwakeOn = Boolean(settings?.session?.keepScreenAwake);
  let sessionWakeLock = null;
  let sessionDestroyed = false;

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

  controls.appendChild(primaryRow);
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

  moreBtn.addEventListener('click', () => {
    openSheet({
      title: 'その他',
      content: ({ close }) => {
        const col = document.createElement('div');
        col.className = 'sheet-actions-col';
        col.style.gap = '12px';

        // 1. 時計表示にする
        const clockItemBtn = document.createElement('button');
        clockItemBtn.type = 'button';
        clockItemBtn.className = 'btn btn-secondary btn-lg pressable';
        clockItemBtn.textContent = '時計表示にする';
        clockItemBtn.addEventListener('click', () => {
          close('clock');
          manualExitedInLandscape = false;
          enterClockMode({ manual: true });
        });
        col.appendChild(clockItemBtn);

        // 2. 画面を消さない (switch)
        const awakeRow = document.createElement('div');
        awakeRow.className = 'settings-row session-more-switch-row';
        const awakeLbl = document.createElement('span');
        awakeLbl.className = 'settings-row-label';
        awakeLbl.textContent = '画面を消さない';
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = `switch-control pressable${keepAwakeOn ? ' is-on' : ''}`;
        sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-checked', keepAwakeOn ? 'true' : 'false');
        sw.setAttribute('aria-label', '画面を消さない');
        const thumb = document.createElement('span');
        thumb.className = 'switch-thumb';
        sw.appendChild(thumb);
        sw.addEventListener('click', async () => {
          keepAwakeOn = !keepAwakeOn;
          sw.classList.toggle('is-on', keepAwakeOn);
          sw.setAttribute('aria-checked', keepAwakeOn ? 'true' : 'false');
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
        awakeRow.append(awakeLbl, sw);
        col.appendChild(awakeRow);

        // 3. 記録せずにやめる (red text)
        const discardLink = document.createElement('button');
        discardLink.type = 'button';
        discardLink.className = 'text-link-btn text-link-btn--danger pressable session-more-discard';
        discardLink.textContent = t('session.discard');
        discardLink.addEventListener('click', () => {
          confirmDiscardActiveSession({
            store,
            onDiscarded: handleDiscarded,
            closeParentSheet: close,
          });
        });
        col.appendChild(discardLink);

        return col;
      },
    });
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
