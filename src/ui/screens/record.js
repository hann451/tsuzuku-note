import { resolveTrackLabel } from '../../content/loader.js';
import {
  diffDays,
  formatDurationJa,
  formatLocalISO,
  formatSessionDurationJa,
  formatShortDateJa,
  formatTimeHHMM,
  getCalendarDayKey,
  getDayKey,
  parseDayKey,
} from '../../domain/daykey.js';
import { createId } from '../../domain/id.js';
import { generateDailyMarkdown } from '../../domain/markdown.js';
import {
  aggregateOfficialMocks,
  computePassReadiness,
  detectWeakUnits,
  MAX_SCORE,
  PASS_LINE_SCORE,
} from '../../domain/estimate.js';
import { computeStreakWithRestAllowance } from '../../domain/phase.js';
import {
  computeMonthlyStudyDays,
  computeStreak,
  computeWeeklySummary,
} from '../../domain/streak.js';
import {
  computeTodayTotals,
  computeWeekDots,
  getSessionDurationMin,
  getSessionEffectiveMs,
} from '../../domain/today.js';
import { t } from '../../i18n/ja.js';
import { createIcon, createTrackShape } from '../icon.js';
import { attachLongPress } from '../press.js';
import { createChip, createChipGroup } from '../components/chip.js';
import { createHeatmap } from '../components/heatmap.js';
import { createSegmented } from '../components/segmented.js';
import { openAlertDialog, openSheet } from '../components/sheet.js';
import { showToast } from '../components/toast.js';

let selectedRecordDayKey = null;

function openCopyPreviewSheet({ dayKey, markdown }) {
  openSheet({
    title: `${formatShortDateJa(dayKey)} の記録をコピー`,
    content: ({ close }) => {
      const col = document.createElement('div');
      col.className = 'sheet-actions-col';
      col.style.gap = '12px';

      const pre = document.createElement('textarea');
      pre.className = 'text-input record-copy-preview tabular';
      pre.readOnly = true;
      pre.rows = 8;
      pre.value = markdown;
      pre.setAttribute('aria-label', 'コピーする内容');

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-primary btn-lg pressable';
      copyBtn.textContent = 'コピー';
      copyBtn.addEventListener('click', async () => {
        const ok = await copyTextToClipboard(markdown);
        close('copied');
        showToast(ok ? t('record.toastCopied') : t('record.toastCopyFailed'));
      });

      col.append(pre, copyBtn);
      return col;
    },
  });
}

async function copyTextToClipboard(text) {
  if (globalThis.navigator?.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function getLatestTrackId(sessions = []) {
  const valid = sessions
    .filter((s) => s && !s.deletedAt && s.trackId)
    .slice()
    .sort((a, b) => {
      const ta = new Date(a.endedAt || a.createdAt || 0).getTime();
      const tb = new Date(b.endedAt || b.createdAt || 0).getTime();
      return tb - ta;
    });
  return valid[0]?.trackId || 'exam';
}

function resolveSessionDisplayTitle(session, { tasks = [], pack = null, settings = {} }) {
  const ref = session?.ref;
  if (ref?.type === 'unit') {
    const unit = pack?.units?.find((u) => u.id === ref.id);
    if (unit?.title) return unit.title;
  }
  if (ref?.type === 'task') {
    const task = tasks.find((tk) => tk && tk.id === ref.id);
    if (task?.title) return task.title;
  }
  if (ref?.type === 'minline') {
    return settings?.minLine?.label || pack?.defaultMinLine?.label || t('defaults.minLineLabel');
  }
  if (ref?.title) return ref.title;
  return resolveTrackLabel(session.trackId, settings, pack);
}

/**
 * Open retroactive manual log sheet (Design 1-6, 2-E).
 * Defaults: track = same as latest session, minutes = 30, date = todayKey.
 */
export function openManualSessionSheet({ store, pack, settings, sessions, todayKey, onSaved }) {
  let trackId = getLatestTrackId(sessions);
  let minutes = 30;
  let dayKeyVal = todayKey;

  const trackOptions = [
    { value: 'exam', label: resolveTrackLabel('exam', settings, pack) },
    { value: 'research', label: resolveTrackLabel('research', settings, pack) },
    { value: 'assignment', label: resolveTrackLabel('assignment', settings, pack) },
  ];

  openSheet({
    title: t('record.manualTitle'),
    content: ({ close }) => {
      const form = document.createElement('form');
      form.className = 'sheet-actions-col';
      form.style.gap = '16px';
      form.noValidate = true;

      // Track segmented control
      const trackField = document.createElement('div');
      trackField.className = 'field';
      const trackLbl = document.createElement('span');
      trackLbl.className = 'field-label';
      trackLbl.textContent = t('record.fieldTrack');
      const seg = createSegmented({
        ariaLabel: t('record.fieldTrack'),
        value: trackId,
        options: trackOptions,
        onChange: (v) => {
          trackId = v;
        },
      });
      trackField.append(trackLbl, seg.el);
      form.appendChild(trackField);

      // Duration chips (15 / 30 / 45 / 60) + custom input
      const durField = document.createElement('div');
      durField.className = 'field';
      const durLbl = document.createElement('label');
      durLbl.className = 'field-label';
      durLbl.htmlFor = 'manual-minutes';
      durLbl.textContent = t('record.fieldDuration');

      const minInput = document.createElement('input');
      minInput.id = 'manual-minutes';
      minInput.type = 'number';
      minInput.inputMode = 'numeric';
      minInput.min = '1';
      minInput.max = '720';
      minInput.className = 'text-input tabular';
      minInput.value = String(minutes);

      const presets = [15, 30, 45, 60];
      const chipBtns = new Map();
      function syncChips() {
        for (const [m, btn] of chipBtns.entries()) {
          const on = minutes === m;
          btn.classList.toggle('is-selected', on);
          btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
      }

      const chips = createChipGroup(
        presets.map((m) => {
          const btn = createChip({
            label: t('time.minutes', { m }),
            selected: m === minutes,
            onClick: () => {
              minutes = m;
              minInput.value = String(m);
              syncChips();
            },
          });
          chipBtns.set(m, btn);
          return btn;
        })
      );

      minInput.addEventListener('input', () => {
        const parsed = parseInt(minInput.value, 10);
        minutes = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
        syncChips();
      });

      durField.append(durLbl, chips, minInput);
      form.appendChild(durField);

      // Date input (default todayKey)
      const dateField = document.createElement('div');
      dateField.className = 'field';
      const dateLbl = document.createElement('label');
      dateLbl.className = 'field-label';
      dateLbl.htmlFor = 'manual-date';
      dateLbl.textContent = t('record.fieldDate');
      const dateInput = document.createElement('input');
      dateInput.id = 'manual-date';
      dateInput.type = 'date';
      dateInput.className = 'text-input';
      dateInput.value = dayKeyVal;
      dateInput.addEventListener('change', () => {
        dayKeyVal = dateInput.value || todayKey;
      });
      dateField.append(dateLbl, dateInput);
      form.appendChild(dateField);

      // Optional next step
      const nextField = document.createElement('div');
      nextField.className = 'field';
      const nextLbl = document.createElement('label');
      nextLbl.className = 'field-label';
      nextLbl.htmlFor = 'manual-next';
      nextLbl.textContent = t('record.fieldNextStep');
      const nextInput = document.createElement('input');
      nextInput.id = 'manual-next';
      nextInput.type = 'text';
      nextInput.className = 'text-input';
      nextInput.placeholder = t('session.reflectNextStepPlaceholder');
      nextField.append(nextLbl, nextInput);
      form.appendChild(nextField);

      const submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'btn btn-primary btn-lg pressable';
      submitBtn.textContent = t('record.saveSession');
      form.appendChild(submitBtn);

      let saving = false;
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (saving) return;
        const mins = Math.max(1, Math.floor(parseInt(minInput.value, 10) || 0));
        saving = true;
        submitBtn.disabled = true;

        const chosenDay = dateInput.value || todayKey;
        const endDate =
          chosenDay === todayKey ? new Date() : parseDayKey(chosenDay);
        const startDate = new Date(endDate.getTime() - mins * 60000);
        const nowIso = formatLocalISO(new Date());

        try {
          await store.put('sessions', {
            id: createId('s'),
            trackId,
            ref: null,
            startedAt: formatLocalISO(startDate),
            endedAt: formatLocalISO(endDate),
            pausedMs: 0,
            pauses: [],
            rating: null,
            nextStep: nextInput.value.trim() || null,
            position: null,
            source: 'manual',
            dayKey: chosenDay,
            createdAt: nowIso,
            updatedAt: nowIso,
            deletedAt: null,
          });

          close('saved');
          showToast(t('record.toastManualSaved', { duration: formatDurationJa(mins) }));
          if (onSaved) onSaved();
        } catch {
          saving = false;
          submitBtn.disabled = false;
          showToast(t('common.storageFullError'));
        }
      });

      return form;
    },
  });
}

function openEditSessionSheet({ session, store, pack, settings, onRefresh }) {
  let trackId = session.trackId || 'exam';
  const currentMins = getSessionDurationMin(session);
  const currentEffMs = getSessionEffectiveMs(session);

  const trackOptions = [
    { value: 'exam', label: resolveTrackLabel('exam', settings, pack) },
    { value: 'research', label: resolveTrackLabel('research', settings, pack) },
    { value: 'assignment', label: resolveTrackLabel('assignment', settings, pack) },
  ];

  openSheet({
    title: t('record.editSessionTitle'),
    content: ({ close }) => {
      const form = document.createElement('form');
      form.className = 'sheet-actions-col';
      form.style.gap = '16px';
      form.noValidate = true;

      const trackField = document.createElement('div');
      trackField.className = 'field';
      const trackLbl = document.createElement('span');
      trackLbl.className = 'field-label';
      trackLbl.textContent = t('record.fieldTrack');
      const seg = createSegmented({
        ariaLabel: t('record.fieldTrack'),
        value: trackId,
        options: trackOptions,
        onChange: (v) => {
          trackId = v;
        },
      });
      trackField.append(trackLbl, seg.el);
      form.appendChild(trackField);

      const durField = document.createElement('div');
      durField.className = 'field';
      const durLbl = document.createElement('label');
      durLbl.className = 'field-label';
      durLbl.htmlFor = 'edit-session-min';
      durLbl.textContent = t('record.fieldDuration');
      const minInput = document.createElement('input');
      minInput.id = 'edit-session-min';
      minInput.type = 'number';
      minInput.inputMode = 'numeric';
      minInput.min = '0';
      minInput.max = '720';
      minInput.className = 'text-input tabular';
      minInput.value = String(currentMins);
      durField.append(durLbl, minInput);
      form.appendChild(durField);

      const nextField = document.createElement('div');
      nextField.className = 'field';
      const nextLbl = document.createElement('label');
      nextLbl.className = 'field-label';
      nextLbl.htmlFor = 'edit-session-next';
      nextLbl.textContent = t('record.fieldNextStep');
      const nextInput = document.createElement('input');
      nextInput.id = 'edit-session-next';
      nextInput.type = 'text';
      nextInput.className = 'text-input';
      nextInput.value = session.nextStep || '';
      nextField.append(nextLbl, nextInput);
      form.appendChild(nextField);

      const posField = document.createElement('div');
      posField.className = 'field';
      const posLbl = document.createElement('label');
      posLbl.className = 'field-label';
      posLbl.htmlFor = 'edit-session-pos';
      posLbl.textContent = t('record.fieldPosition');
      const posInput = document.createElement('input');
      posInput.id = 'edit-session-pos';
      posInput.type = 'text';
      posInput.className = 'text-input';
      posInput.value = session.position || '';
      posField.append(posLbl, posInput);
      form.appendChild(posField);

      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'btn btn-primary btn-lg pressable';
      saveBtn.textContent = t('record.saveSession');
      form.appendChild(saveBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger pressable';
      delBtn.append(
        createIcon('trash-2', { size: 18 }),
        document.createTextNode(t('record.deleteSession'))
      );
      delBtn.addEventListener('click', () => {
        openAlertDialog({
          title: t('record.deleteSessionConfirmTitle'),
          body: t('record.deleteSessionConfirmBody', {
            duration: formatSessionDurationJa(currentEffMs),
          }),
          confirmLabel: t('plan.deleteConfirmOk'),
          onConfirm: async () => {
            await store.remove('sessions', session.id);
            close('deleted');
            showToast(t('record.toastSessionDeleted'));
            onRefresh();
          },
        });
      });
      form.appendChild(delBtn);

      let saving = false;
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (saving) return;
        saving = true;
        saveBtn.disabled = true;

        const nextMins = Math.max(0, Math.floor(parseInt(minInput.value, 10) || 0));
        const endDate = session.endedAt ? new Date(session.endedAt) : new Date();
        const startDate = new Date(endDate.getTime() - nextMins * 60000);
        const nowIso = formatLocalISO(new Date());

        try {
          const { demoTrial: _dropTrial, ...sessionRest } = session;
          await store.put('sessions', {
            ...sessionRest,
            demo: false,
            trackId,
            startedAt: formatLocalISO(startDate),
            endedAt: formatLocalISO(endDate),
            pausedMs: 0,
            nextStep: nextInput.value.trim() || null,
            position: posInput.value.trim() || null,
            updatedAt: nowIso,
          });

          close('saved');
          showToast(t('record.toastSessionUpdated'));
          onRefresh();
        } catch {
          saving = false;
          saveBtn.disabled = false;
          showToast(t('common.storageFullError'));
        }
      });

      return form;
    },
  });
}

function formatCompactHM(totalMinutes) {
  const mins = Math.max(0, Math.floor(Number(totalMinutes) || 0));
  const h = Math.floor(mins / 60);
  const m = String(mins % 60).padStart(2, '0');
  return `${h}:${m}`;
}

/**
 * Render Record tab screen (Usable2 P0-3, R-1..R-5 + Usable1 P0-3 week dots).
 */
export function renderRecordScreen(
  container,
  { store, pack, onRefresh }
) {
  const snap = store.snapshot();
  const { sessions, tasks, dayLogs, unitProgress = [], quizAttempts = [], activeSession = null, settings } = snap;
  const dayStartHour = settings?.dayStartHour ?? 4;
  const now = new Date();
  const todayKey = getDayKey(now, dayStartHour);
  const calendarDayKey = getCalendarDayKey(now);

  if (!selectedRecordDayKey || selectedRecordDayKey > todayKey) {
    selectedRecordDayKey = todayKey;
  }

  const totals = computeTodayTotals({ sessions, todayKey, activeSession, nowMs: now.getTime() });
  const weekly = computeWeeklySummary({
    sessions,
    todayKey,
    weeklyTargetMin: settings?.weeklyTargetMin,
  });
  const streak = computeStreak({ sessions, dayLogs, todayKey });
  const continuity = computeStreakWithRestAllowance({ sessions, dayLogs, todayKey });
  const monthDays = computeMonthlyStudyDays({ sessions, dayLogs, todayKey });
  const deferredUnitIds = Array.isArray(settings?.deferredUnitIds) ? settings.deferredUnitIds : [];
  const officialMocks = aggregateOfficialMocks(snap.mockResults || [], { packId: pack?.packId });
  const readiness = pack
    ? computePassReadiness({
        pack,
        unitProgress,
        quizAttempts,
        officialMocks,
        deferredUnitIds,
        dayStartHour,
      })
    : null;
  const weakUnits = pack
    ? detectWeakUnits({ pack, unitProgress, quizAttempts, dayStartHour })
    : [];

  // Cumulative monthly total minutes (never drops to 0 on a rest day)
  const monthPrefix = todayKey.slice(0, 7);
  let monthTotalSec = 0;
  for (const s of sessions || []) {
    if (!s || s.deletedAt) continue;
    if (s.dayKey && s.dayKey.startsWith(monthPrefix)) {
      monthTotalSec += Math.floor(getSessionEffectiveMs(s) / 1000);
    }
  }
  const monthTotalMin = Math.floor(monthTotalSec / 60);
  const monthHours = Math.floor(monthTotalMin / 60);
  const monthRemMin = monthTotalMin % 60;
  const monthTimeLabel =
    monthHours > 0
      ? (monthRemMin >= 30 ? `${monthHours}.5時間` : `${monthHours}時間`)
      : `${monthTotalMin}分`;

  // Header
  const header = document.createElement('header');
  header.className = 'screen-header';
  const h1 = document.createElement('h1');
  h1.className = 't-title2';
  h1.textContent = t('record.title');
  header.appendChild(h1);
  container.appendChild(header);

  // Responsive 2-column grid at >=600px
  const grid = document.createElement('div');
  grid.className = 'record-grid';

  const primaryCol = document.createElement('div');
  primaryCol.className = 'record-primary';

  // 1. Monthly Hero (P0-3: no today stacked bar; R-1: 1-line 今日·今週; R-2: no mastered card)
  const heroCard = document.createElement('section');
  heroCard.className = 'card record-hero-card';

  const bigTotal = document.createElement('div');
  bigTotal.className = 'tabular record-hero-total';
  bigTotal.textContent = `${continuity.weekLabel}・今月 ${monthDays}日（${monthTimeLabel}）`;
  heroCard.appendChild(bigTotal);

  const todayDisplayMin = totals.includesActive ? totals.totalMinWithActive : totals.totalMin;
  const subStats = document.createElement('p');
  subStats.className = 'record-hero-sub tabular';
  const todayLabel = totals.includesActive ? `今日 ${formatDurationJa(todayDisplayMin)}（計測中）` : `今日 ${formatDurationJa(todayDisplayMin)}`;
  subStats.textContent = `${todayLabel} · 今週 ${formatDurationJa(weekly.totalMin)} · ${continuity.totalLabel}`;
  heroCard.appendChild(subStats);

  // Footnote: streak with weekly 2-day rest allowance · exam countdown (never shows scary "0日")
  const footNotes = [];
  if (continuity.streakWithRestDays >= 2) {
    footNotes.push(`休み枠込みで ${continuity.streakWithRestDays}日継続`);
  } else if (streak.streakDays >= 2) {
    footNotes.push(`連続 ${streak.streakDays}日`);
  }
  if (settings?.examDate) {
    const daysLeft = diffDays(calendarDayKey, settings.examDate);
    if (daysLeft >= 0) {
      footNotes.push(`試験まで ${daysLeft}日`);
    }
  }
  if (footNotes.length > 0) {
    const footP = document.createElement('p');
    footP.className = 't-footnote tabular';
    footP.textContent = footNotes.join(' · ');
    heroCard.appendChild(footP);
  }

  // Usable1 P0-3: Week 7 dots moved here from Today tab
  {
    const weekDots = computeWeekDots({ sessions, dayLogs, todayKey, dayStartHour });
    const dotsRow = document.createElement('div');
    dotsRow.className = 'week-dots-row record-week-dots';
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
    heroCard.appendChild(dotsRow);
  }

  primaryCol.appendChild(heroCard);

  // 1-b. Pass Readiness & Distance to 600-point Pass Line (claude-pass.out.md §3)
  if (readiness) {
    const passCard = document.createElement('section');
    passCard.className = 'card pass-readiness-card';
    passCard.setAttribute('aria-label', '到達度と合格ラインまでの距離');

    const pTitle = document.createElement('h2');
    pTitle.className = 't-headline';
    pTitle.style.margin = '0 0 10px';
    pTitle.textContent = '到達度と合格ライン（600点）';
    passCard.appendChild(pTitle);

    const buildScoreBar = (label, est) => {
      const row = document.createElement('div');
      row.className = 'pass-bar-block';
      const head = document.createElement('div');
      head.className = 'pass-bar-head tabular';
      const lEl = document.createElement('strong');
      lEl.textContent = label;
      const vEl = document.createElement('span');
      if (est.insufficientData) {
        vEl.textContent = est.statusText || 'データが足りません';
      } else if (est.primaryDisplay === 'official' && est.officialScoreRate != null) {
        vEl.textContent = `公開模試 ${est.officialScoreRate}%（推定 ${est.score}±${est.margin}点）`;
      } else {
        vEl.textContent = `推定 ${est.score}点（${est.lower}〜${est.upper}）`;
      }
      head.append(lEl, vEl);
      row.appendChild(head);

      const track = document.createElement('div');
      track.className = 'pass-bar-track';
      const passLinePct = (PASS_LINE_SCORE / MAX_SCORE) * 100;
      const lineMark = document.createElement('span');
      lineMark.className = 'pass-bar-line';
      lineMark.style.left = `${passLinePct}%`;
      lineMark.title = '合格ライン 600点';
      track.appendChild(lineMark);

      if (!est.insufficientData) {
        const range = document.createElement('span');
        range.className = 'pass-bar-range';
        const leftPct = (est.lower / MAX_SCORE) * 100;
        const widthPct = Math.max(2, ((est.upper - est.lower) / MAX_SCORE) * 100);
        range.style.left = `${leftPct}%`;
        range.style.width = `${widthPct}%`;
        track.appendChild(range);

        const dot = document.createElement('span');
        dot.className = 'pass-bar-point';
        dot.style.left = `${(est.score / MAX_SCORE) * 100}%`;
        track.appendChild(dot);
      }
      row.appendChild(track);

      if (est.topImpactUnit && !est.insufficientData) {
        const tip = document.createElement('p');
        tip.className = 'pass-bar-tip t-footnote';
        tip.textContent = est.topImpactUnit.tipText;
        row.appendChild(tip);
      }
      return row;
    };

    passCard.append(
      buildScoreBar('科目A', readiness.estimateA),
      buildScoreBar('科目B', readiness.estimateB)
    );

    // 4-item Passing Readiness Checklist
    const checkList = document.createElement('ul');
    checkList.className = 'pass-check-list';
    for (const item of readiness.items) {
      const li = document.createElement('li');
      li.className = `pass-check-item${item.met ? ' is-met' : ''}`;
      li.textContent = `${item.met ? '✓' : '○'} ${item.label}`;
      checkList.appendChild(li);
    }
    passCard.appendChild(checkList);

    const promiseP = document.createElement('p');
    promiseP.className = 'pass-promise-note t-footnote';
    promiseP.textContent = readiness.message;
    passCard.appendChild(promiseP);

    if (weakUnits.length > 0) {
      const weakHead = document.createElement('h3');
      weakHead.className = 'pass-weak-head';
      weakHead.textContent = `弱点（最大${weakUnits.length}単元）`;
      passCard.appendChild(weakHead);

      const weakUl = document.createElement('ul');
      weakUl.className = 'pass-weak-list';
      for (const w of weakUnits) {
        const li = document.createElement('li');
        li.className = 'pass-weak-item';
        const acc = w.accuracy != null ? `（正答率 ${w.accuracy}%）` : '（要再訪）';
        li.textContent = `${w.title}${acc} — 解説→解き直し→類題2問`;
        weakUl.appendChild(li);
      }
      passCard.appendChild(weakUl);
    }

    primaryCol.appendChild(passCard);
  }

  // 2. Heatmap Card (R-3: cells are buttons that switch selectedRecordDayKey)
  const hmCard = document.createElement('section');
  hmCard.className = 'card';

  // 3. Selected-day session list container (R-4 & R-5)
  const sideCol = document.createElement('div');
  sideCol.className = 'record-side';

  function renderSelectedDayPanel(dayKey) {
    sideCol.innerHTML = '';

    const daySessions = sessions
      .filter((s) => s && !s.deletedAt && s.dayKey === dayKey)
      .slice()
      .sort((a, b) => {
        const ta = new Date(a.endedAt || a.startedAt || a.createdAt || 0).getTime();
        const tb = new Date(b.endedAt || b.startedAt || b.createdAt || 0).getTime();
        return tb - ta;
      });

    const dayTotals = computeTodayTotals({
      sessions,
      todayKey: dayKey,
      activeSession: dayKey === todayKey ? activeSession : null,
      nowMs: now.getTime(),
    });
    const dayMin = dayTotals.includesActive ? dayTotals.totalMinWithActive : dayTotals.totalMin;

    const dayDate = parseDayKey(dayKey);
    const weekday = t('time.weekdays')[dayDate.getDay()];
    const mdStr = `${dayDate.getMonth() + 1}/${dayDate.getDate()}`;
    const dayTitleStr =
      dayKey === todayKey
        ? `${mdStr}（今日）`
        : `${mdStr}（${weekday}）`;

    const dayHead = document.createElement('div');
    dayHead.className = 'record-day-header';

    const dayHeading = document.createElement('h2');
    dayHeading.className = 'record-day-title tabular';
    dayHeading.textContent = `${dayTitleStr} ${formatDurationJa(dayMin)}`;

    const dayActions = document.createElement('div');
    dayActions.className = 'record-day-actions';

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-secondary btn-sm pressable';
    addBtn.textContent = '＋記録を足す';
    addBtn.addEventListener('click', () => {
      openManualSessionSheet({
        store,
        pack,
        settings,
        sessions,
        todayKey: dayKey,
        onSaved: onRefresh,
      });
    });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-secondary btn-sm pressable';
    copyBtn.textContent = 'コピー';
    copyBtn.addEventListener('click', () => {
      const md = generateDailyMarkdown({ todayKey: dayKey, sessions, tasks, pack, settings });
      openCopyPreviewSheet({ dayKey, markdown: md });
    });

    dayActions.append(addBtn, copyBtn);
    dayHead.append(dayHeading, dayActions);
    sideCol.appendChild(dayHead);

    if (daySessions.length === 0) {
      const emptyRow = document.createElement('div');
      emptyRow.className = 'section-empty-row';
      const p = document.createElement('p');
      p.className = 'section-empty-text';
      p.textContent = dayKey === todayKey ? t('record.noSessionsToday') : 'この日の記録はありません';
      emptyRow.appendChild(p);
      sideCol.appendChild(emptyRow);
      return;
    }

    const ul = document.createElement('ul');
    ul.className = 'row-list';

    for (const s of daySessions) {
      const li = document.createElement('li');
      li.className = 'row-item';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'row-body row-body--no-check pressable pressable-surface';

      const main = document.createElement('span');
      main.className = 'row-main';

      const shapeWrap = document.createElement('span');
      shapeWrap.className = 'row-shape-wrap';
      shapeWrap.appendChild(
        createTrackShape(s.trackId, {
          ariaLabel: resolveTrackLabel(s.trackId, settings, pack),
        })
      );
      main.appendChild(shapeWrap);

      const textWrap = document.createElement('span');
      textWrap.className = 'row-text';

      const titleEl = document.createElement('span');
      titleEl.className = 'row-title';
      titleEl.textContent = resolveSessionDisplayTitle(s, { tasks, pack, settings });
      textWrap.appendChild(titleEl);

      const subParts = [];
      if (s.startedAt && s.endedAt) {
        subParts.push(`${formatTimeHHMM(new Date(s.startedAt))}–${formatTimeHHMM(new Date(s.endedAt))}`);
      }
      if (s.nextStep) {
        subParts.push(t('today.nextStepPrefix', { text: s.nextStep }));
      }
      if (subParts.length > 0) {
        const subEl = document.createElement('span');
        subEl.className = 'row-subtitle tabular';
        subEl.textContent = subParts.join(' · ');
        textWrap.appendChild(subEl);
      }

      main.appendChild(textWrap);
      btn.appendChild(main);

      const meta = document.createElement('span');
      meta.className = 'row-meta tabular';
      const durSpan = document.createElement('span');
      durSpan.textContent = formatSessionDurationJa(getSessionEffectiveMs(s));
      meta.append(durSpan, createIcon('chevron-right', { size: 16, className: 'icon row-chevron' }));
      btn.appendChild(meta);

      const openEdit = () =>
        openEditSessionSheet({ session: s, store, pack, settings, onRefresh });

      attachLongPress(btn, openEdit);
      btn.addEventListener('click', openEdit);

      li.appendChild(btn);
      ul.appendChild(li);
    }

    sideCol.appendChild(ul);
  }

  const heatmapHandle = createHeatmap({
    sessions,
    dayLogs,
    todayKey,
    selectedDayKey: selectedRecordDayKey,
    onSelectDay: (dayKey) => {
      selectedRecordDayKey = dayKey;
      renderSelectedDayPanel(dayKey);
    },
  });
  hmCard.appendChild(heatmapHandle.el);
  primaryCol.appendChild(hmCard);

  renderSelectedDayPanel(selectedRecordDayKey);

  grid.append(primaryCol, sideCol);
  container.appendChild(grid);

  return {
    destroy() {
      heatmapHandle.destroy();
    },
  };
}
