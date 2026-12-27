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
  computeMonthlyStudyDays,
  computeStreak,
  computeWeeklySummary,
} from '../../domain/streak.js';
import {
  computeTodayTotals,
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
 * Render Record tab screen (Design 1-6, 4-2, UX §10).
 */
export function renderRecordScreen(
  container,
  { store, pack, onRefresh }
) {
  const snap = store.snapshot();
  const { sessions, tasks, dayLogs, unitProgress = [], activeSession = null, settings } = snap;
  const dayStartHour = settings?.dayStartHour ?? 4;
  const now = new Date();
  const todayKey = getDayKey(now, dayStartHour);
  const calendarDayKey = getCalendarDayKey(now);

  const totals = computeTodayTotals({ sessions, todayKey, activeSession, nowMs: now.getTime() });
  const weekly = computeWeeklySummary({
    sessions,
    todayKey,
    weeklyTargetMin: settings?.weeklyTargetMin,
  });
  const streak = computeStreak({ sessions, dayLogs, todayKey });
  const monthDays = computeMonthlyStudyDays({ sessions, dayLogs, todayKey });

  // P1-5: Monthly total minutes (cumulative — never drops to 0 on a rest day)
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

  // Mastered units (newest 5 for P1-5)
  const unitById = new Map((pack?.units || []).map((u) => [u.id, u]));
  const masteredUnits = (unitProgress || [])
    .filter((up) => up && !up.deletedAt && up.status === 'mastered')
    .slice()
    .sort((a, b) => {
      const ta = new Date(a.updatedAt || a.lastStudiedAt || 0).getTime();
      const tb = new Date(b.updatedAt || b.lastStudiedAt || 0).getTime();
      return tb - ta;
    });
  const totalPackUnits = pack?.units?.length || 55;

  const todaySessions = sessions
    .filter((s) => s && !s.deletedAt && s.dayKey === todayKey)
    .slice()
    .sort((a, b) => {
      const ta = new Date(a.endedAt || a.startedAt || a.createdAt || 0).getTime();
      const tb = new Date(b.endedAt || b.startedAt || b.createdAt || 0).getTime();
      return tb - ta;
    });

  // Check if today has only <1 min session(s)
  const todayHasSubMinuteOnly =
    totals.totalMin === 0 &&
    todaySessions.some((s) => getSessionEffectiveMs(s) > 0);

  // Header
  const header = document.createElement('header');
  header.className = 'screen-header';
  const h1 = document.createElement('h1');
  h1.className = 't-title2';
  h1.textContent = t('record.title');
  header.appendChild(h1);
  container.appendChild(header);

  // Responsive 2-column grid at >=600px (Design 4-2)
  const grid = document.createElement('div');
  grid.className = 'record-grid';

  const primaryCol = document.createElement('div');
  primaryCol.className = 'record-primary';

  // 1. P1-5 Cumulative Hero: "今月 N日・H時間" (never drops to 0 on a rest day)
  const heroCard = document.createElement('section');
  heroCard.className = 'card record-hero-card';

  const monthLbl = document.createElement('div');
  monthLbl.className = 'section-title';
  monthLbl.textContent = '今月の積み上がり';

  const bigTotal = document.createElement('div');
  bigTotal.className = 'tabular record-hero-total';
  bigTotal.textContent = `今月 ${monthDays}日・${monthTimeLabel}`;

  // Stacked bar (today's breakdown)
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

  heroCard.append(monthLbl, bigTotal, bar);

  // Small tiles: 今日 (incl. active) / 今週 / 定着単元
  const statsGrid = document.createElement('div');
  statsGrid.className = 'record-stats';

  function addStatTile(label, value) {
    const tile = document.createElement('div');
    tile.className = 'stat-tile';
    const valEl = document.createElement('span');
    valEl.className = 'stat-tile-value tabular';
    valEl.textContent = value;
    const lblEl = document.createElement('span');
    lblEl.className = 'stat-tile-label';
    lblEl.textContent = label;
    tile.append(valEl, lblEl);
    statsGrid.appendChild(tile);
  }

  const todayDisplayMin = totals.includesActive ? totals.totalMinWithActive : totals.totalMin;
  const todayTileVal = todayHasSubMinuteOnly && !totals.includesActive
    ? t('time.underOneMinute')
    : formatDurationJa(todayDisplayMin);
  addStatTile(totals.includesActive ? '今日（計測中）' : '今日', todayTileVal);
  addStatTile('今週', formatDurationJa(weekly.totalMin));
  addStatTile('定着単元', `${masteredUnits.length} / ${totalPackUnits}`);
  heroCard.appendChild(statsGrid);

  // P1-5: Show streak small ONLY when >= 2 days (omit zero-day streak)
  const footNotes = [];
  if (streak.streakDays >= 2) {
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

  primaryCol.appendChild(heroCard);

  // P1-5: Recently mastered units (newest 5: "MM/DD 単元名")
  if (masteredUnits.length > 0) {
    const mastCard = document.createElement('section');
    mastCard.className = 'card record-mastered-card';
    const mTitle = document.createElement('h2');
    mTitle.className = 'section-title';
    mTitle.textContent = '定着した単元';
    const mList = document.createElement('ul');
    mList.className = 'record-mastered-list tabular';
    for (const up of masteredUnits.slice(0, 5)) {
      const li = document.createElement('li');
      const iso = up.updatedAt || up.lastStudiedAt;
      let dateStr = '';
      if (iso) {
        const d = new Date(iso);
        if (!Number.isNaN(d.getTime())) {
          dateStr = `${d.getMonth() + 1}/${d.getDate()} `;
        }
      }
      const uTitle = unitById.get(up.unitId)?.title || up.unitId;
      li.textContent = `${dateStr}${uTitle}`;
      mList.appendChild(li);
    }
    mastCard.append(mTitle, mList);
    primaryCol.appendChild(mastCard);
  }

  // 2. Action buttons ABOVE heatmap (UX §10 R5)
  const actionRow = document.createElement('div');
  actionRow.className = 'record-actions';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn btn-secondary pressable';
  copyBtn.append(
    createIcon('copy', { size: 18 }),
    document.createTextNode(t('record.copyMarkdown'))
  );
  copyBtn.addEventListener('click', async () => {
    const md = generateDailyMarkdown({ todayKey, sessions, tasks, pack, settings });
    const ok = await copyTextToClipboard(md);
    showToast(ok ? t('record.toastCopied') : t('record.toastCopyFailed'));
  });

  const manualBtn = document.createElement('button');
  manualBtn.type = 'button';
  manualBtn.className = 'btn btn-primary pressable';
  manualBtn.append(
    createIcon('plus', { size: 18 }),
    document.createTextNode(t('record.addManual'))
  );
  manualBtn.addEventListener('click', () => {
    openManualSessionSheet({
      store,
      pack,
      settings,
      sessions,
      todayKey,
      onSaved: onRefresh,
    });
  });

  actionRow.append(copyBtn, manualBtn);
  primaryCol.appendChild(actionRow);

  // 3. Heatmap Card (12 weeks at 390px, 26 weeks at 820px+)
  const hmCard = document.createElement('section');
  hmCard.className = 'card';
  const heatmapHandle = createHeatmap({ sessions, dayLogs, todayKey });
  hmCard.appendChild(heatmapHandle.el);
  primaryCol.appendChild(hmCard);

  // 4. Secondary column: Today's sessions (<details>)
  const sideCol = document.createElement('div');
  sideCol.className = 'record-side';

  const details = document.createElement('details');
  details.className = 'collapse-details';
  if (globalThis.matchMedia?.('(min-width: 600px)')?.matches && todaySessions.length > 0) {
    details.open = true;
  }

  const summary = document.createElement('summary');
  summary.className = 'collapse-summary pressable tabular';
  summary.textContent = t('record.todaySessionsSummary', { count: todaySessions.length });
  details.appendChild(summary);

  if (todaySessions.length === 0) {
    const emptyRow = document.createElement('div');
    emptyRow.className = 'section-empty-row';
    const p = document.createElement('p');
    p.className = 'section-empty-text';
    p.textContent = t('record.noSessionsToday');
    emptyRow.appendChild(p);
    details.appendChild(emptyRow);
  } else {
    const ul = document.createElement('ul');
    ul.className = 'row-list';

    for (const s of todaySessions) {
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

      // Long-press / contextmenu for edit & delete (Design 1-6)
      attachLongPress(btn, openEdit);
      // Also open edit on keyboard Enter/Space or explicit tap so touch & keyboard both work
      btn.addEventListener('click', openEdit);

      li.appendChild(btn);
      ul.appendChild(li);
    }

    details.appendChild(ul);
  }

  sideCol.appendChild(details);
  grid.append(primaryCol, sideCol);
  container.appendChild(grid);

  return {
    destroy() {
      heatmapHandle.destroy();
    },
  };
}
