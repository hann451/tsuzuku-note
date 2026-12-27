import {
  resolveTrackLabel,
  sanitizeAllowedHref,
  sanitizeHttpsHref,
  validatePack,
} from '../../content/loader.js';
import { formatTimeHHMM } from '../../domain/daykey.js';
import {
  importBackupText,
  prepareExportPackage,
  runPreparedExport,
  summarizePayloadCounts,
  summarizePostImportChanges,
  validateExportPayload,
} from '../../domain/export.js';
import {
  countUnexportedSessions,
  UNEXPORTED_SESSION_WARN_THRESHOLD,
} from '../../domain/streak.js';
import { t } from '../../i18n/ja.js';
import { isDevMode } from '../../router.js';
import { createIcon } from '../icon.js';
import { createSegmented } from '../components/segmented.js';
import { openAlertDialog, openSheet } from '../components/sheet.js';
import { showToast } from '../components/toast.js';

function isStandaloneMode() {
  return Boolean(
    globalThis.matchMedia?.('(display-mode: standalone)')?.matches ||
      globalThis.navigator?.standalone === true
  );
}

function fetchSwVersion(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const controller = globalThis.navigator?.serviceWorker?.controller;
    if (!controller || typeof MessageChannel === 'undefined') {
      resolve(null);
      return;
    }
    const channel = new MessageChannel();
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    channel.port1.onmessage = (event) => {
      const data = event?.data;
      const version = typeof data === 'string' ? data : data?.version || null;
      done(version);
    };
    try {
      controller.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
    } catch {
      done(null);
    }
  });
}

function createGroup(title) {
  const sec = document.createElement('section');
  sec.className = 'settings-group';
  const h2 = document.createElement('h2');
  h2.className = 'section-title settings-group-title';
  h2.textContent = title;
  const card = document.createElement('div');
  card.className = 'settings-card';
  sec.append(h2, card);
  return { sec, card };
}

function createSettingRow(labelText, controlEl, { hint = null } = {}) {
  const row = document.createElement('div');
  row.className = 'settings-row';
  const left = document.createElement('div');
  left.className = 'settings-row-label-wrap';
  const lbl = document.createElement('span');
  lbl.className = 'settings-row-label';
  lbl.textContent = labelText;
  left.appendChild(lbl);
  if (hint) {
    const h = document.createElement('span');
    h.className = 't-footnote';
    h.textContent = hint;
    left.appendChild(h);
  }
  const right = document.createElement('div');
  right.className = 'settings-row-control';
  right.appendChild(controlEl);
  row.append(left, right);
  return row;
}

function createFieldRow(id, labelText, inputEl, { hint = null } = {}) {
  const row = document.createElement('div');
  row.className = 'settings-field-row';
  const lbl = document.createElement('label');
  lbl.className = 'field-label';
  lbl.htmlFor = id;
  lbl.textContent = labelText;
  row.append(lbl, inputEl);
  if (hint) {
    const h = document.createElement('p');
    h.className = 't-footnote';
    h.textContent = hint;
    row.appendChild(h);
  }
  return row;
}

function formatExportTimestamp(iso, dayStartHour) {
  if (!iso) return t('settings.lastExportNever');
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return t('settings.lastExportNever');
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day} ${formatTimeHHMM(d)}`;
}

/**
 * Render Settings & Data Import/Export tab (Design 1-7, 4-2).
 * Left-aligned max-width 640px on iPad.
 */
export function renderSettingsScreen(
  container,
  {
    store,
    pack,
    isCustomPack = false,
    swUpdateAvailable = false,
    onApplySwUpdate = null,
    onPackChanged,
    onThemeChanged,
    onNavigate,
    onRefresh,
  }
) {
  const snap = store.snapshot();
  const { settings, sessions, meta } = snap;
  const unexportedCount = meta?.demoMode
    ? 0
    : countUnexportedSessions(sessions, settings.lastExportAt);

  const page = document.createElement('div');
  page.className = 'settings-page';
  const cleanups = [];

  // Header
  const header = document.createElement('header');
  header.className = 'screen-header';
  const h1 = document.createElement('h1');
  h1.className = 't-title2';
  h1.textContent = t('settings.title');
  header.appendChild(h1);
  page.appendChild(header);

  async function patchSettings(partial, { refresh = true, toast = false } = {}) {
    await store.putSettings(partial);
    if (toast) showToast(t('settings.toastSaved'));
    if (refresh) onRefresh();
  }

  async function patchNestedSetting(sectionKey, partialObj, opts = {}) {
    const latest = store.snapshot().settings || {};
    const merged = { ...(latest[sectionKey] || {}), ...partialObj };
    await patchSettings({ [sectionKey]: merged }, opts);
  }

  // 1. 試験 (Exam)
  {
    const { sec, card } = createGroup(t('settings.groupExam'));
    const examTrack = (settings.tracks || []).find((tr) => tr.id === 'exam');

    const examNameInput = document.createElement('input');
    examNameInput.id = 'set-exam-name';
    examNameInput.type = 'text';
    examNameInput.className = 'text-input';
    examNameInput.placeholder = pack?.shortName || pack?.examName || t('settings.examNamePlaceholder');
    examNameInput.value = examTrack?.label || '';
    examNameInput.addEventListener('change', async () => {
      const latestTracks = store.snapshot().settings?.tracks || [];
      const tracks = latestTracks.map((tr) =>
        tr.id === 'exam' ? { ...tr, label: examNameInput.value.trim() } : tr
      );
      await patchSettings({ tracks }, { refresh: true, toast: true });
    });
    card.appendChild(createFieldRow('set-exam-name', t('settings.examName'), examNameInput));

    const examDateRow = document.createElement('div');
    examDateRow.className = 'input-inline-row';
    const examDateInput = document.createElement('input');
    examDateInput.id = 'set-exam-date';
    examDateInput.type = 'date';
    examDateInput.className = 'text-input';
    examDateInput.value = settings.examDate || '';
    examDateInput.addEventListener('change', async () => {
      await patchSettings({ examDate: examDateInput.value || null }, { refresh: true, toast: true });
    });
    const clearDateBtn = document.createElement('button');
    clearDateBtn.type = 'button';
    clearDateBtn.className = 'btn btn-secondary btn-sm pressable';
    clearDateBtn.textContent = t('settings.examDateClear');
    clearDateBtn.addEventListener('click', async () => {
      examDateInput.value = '';
      await patchSettings({ examDate: null }, { refresh: true, toast: true });
    });
    examDateRow.append(examDateInput, clearDateBtn);
    card.appendChild(createFieldRow('set-exam-date', t('settings.examDate'), examDateRow));

    const minLabelInput = document.createElement('input');
    minLabelInput.id = 'set-minline-label';
    minLabelInput.type = 'text';
    minLabelInput.className = 'text-input';
    minLabelInput.placeholder = pack?.defaultMinLine?.label || t('defaults.minLineLabel');
    minLabelInput.value = settings.minLine?.label || '';
    minLabelInput.addEventListener('change', async () => {
      await patchNestedSetting(
        'minLine',
        { label: minLabelInput.value.trim() || null },
        { refresh: false, toast: true }
      );
    });
    card.appendChild(createFieldRow('set-minline-label', t('settings.minLineLabel'), minLabelInput));

    const minMinsInput = document.createElement('input');
    minMinsInput.id = 'set-minline-mins';
    minMinsInput.type = 'number';
    minMinsInput.inputMode = 'numeric';
    minMinsInput.min = '1';
    minMinsInput.max = '120';
    minMinsInput.className = 'text-input tabular';
    minMinsInput.value = String(
      settings.minLine?.minutes ?? pack?.defaultMinLine?.minutes ?? t('defaults.minLineMinutes')
    );
    minMinsInput.addEventListener('change', async () => {
      const v = Math.max(1, Math.floor(parseInt(minMinsInput.value, 10) || 5));
      minMinsInput.value = String(v);
      await patchNestedSetting('minLine', { minutes: v }, { refresh: false, toast: true });
    });
    card.appendChild(createFieldRow('set-minline-mins', t('settings.minLineMinutes'), minMinsInput));

    const minUrlInput = document.createElement('input');
    minUrlInput.id = 'set-minline-url';
    minUrlInput.type = 'url';
    minUrlInput.className = 'text-input';
    minUrlInput.placeholder =
      sanitizeAllowedHref(pack?.defaultMinLine?.url) ||
      sanitizeHttpsHref(pack?.defaultLinks?.quizBase) ||
      t('settings.minLineUrlPlaceholder');
    minUrlInput.value = settings.minLine?.url || '';
    minUrlInput.addEventListener('change', async () => {
      const raw = minUrlInput.value.trim();
      if (!raw) {
        minUrlInput.value = '';
        await patchNestedSetting('minLine', { url: null }, { refresh: false, toast: true });
        return;
      }
      const safeUrl = sanitizeAllowedHref(raw);
      if (!safeUrl) {
        showToast(t('settings.toastInvalidUrl'));
        return;
      }
      minUrlInput.value = safeUrl;
      await patchNestedSetting('minLine', { url: safeUrl }, { refresh: false, toast: true });
    });
    card.appendChild(createFieldRow('set-minline-url', t('settings.minLineUrl'), minUrlInput));

    page.appendChild(sec);
  }

  // 2. 週の目安時間 (Weekly Targets per Track)
  // Note: settings.slotQuota is intentionally preserved in storage without UI exposure
  // after replacing the mixed 5-item list with per-section limits.
  {
    const { sec, card } = createGroup(t('settings.groupWeeklyTarget'));
    const wt = settings.weeklyTargetMin || {};

    for (const trId of ['exam', 'research', 'assignment']) {
      const inp = document.createElement('input');
      inp.id = `set-wt-${trId}`;
      inp.type = 'number';
      inp.inputMode = 'numeric';
      inp.min = '0';
      inp.max = '10080';
      inp.className = 'text-input tabular';
      inp.placeholder = t('settings.weeklyTargetPlaceholder');
      inp.value = wt[trId] != null ? String(wt[trId]) : '';
      inp.addEventListener('change', async () => {
        const raw = inp.value.trim();
        const val = raw === '' ? null : Math.max(0, Math.floor(parseInt(raw, 10) || 0));
        const normalized = val && val > 0 ? val : null;
        inp.value = normalized != null ? String(normalized) : '';
        await patchNestedSetting(
          'weeklyTargetMin',
          { [trId]: normalized },
          { refresh: false, toast: true }
        );
      });
      card.appendChild(
        createFieldRow(
          `set-wt-${trId}`,
          resolveTrackLabel(trId, settings, pack),
          inp
        )
      );
    }

    const hint = document.createElement('p');
    hint.className = 't-footnote settings-card-footnote';
    hint.textContent = t('settings.weeklyTargetHint');
    card.appendChild(hint);

    page.appendChild(sec);
  }

  // 4. リンク先 (Links)
  {
    const { sec, card } = createGroup(t('settings.groupLinks'));
    const links = settings.links || {};
    const packDefaultQuiz = sanitizeHttpsHref(pack?.defaultLinks?.quizBase);
    const packDefaultGuide = sanitizeHttpsHref(pack?.defaultLinks?.guideBase);

    const fields = [
      {
        key: 'quizBase',
        id: 'set-link-quiz',
        label: t('settings.quizBase'),
        type: 'url',
        ph: packDefaultQuiz || t('settings.urlPlaceholder'),
        hint: packDefaultQuiz ? t('settings.linkDefaultValue', { url: packDefaultQuiz }) : null,
      },
      {
        key: 'guideBase',
        id: 'set-link-guide',
        label: t('settings.guideBase'),
        type: 'url',
        ph: packDefaultGuide || t('settings.urlPlaceholder'),
        hint: packDefaultGuide ? t('settings.linkDefaultValue', { url: packDefaultGuide }) : null,
      },
      {
        key: 'obsidianVault',
        id: 'set-link-vault',
        label: t('settings.obsidianVault'),
        type: 'text',
        ph: t('settings.obsidianVaultPlaceholder'),
        hint: null,
      },
    ];

    for (const f of fields) {
      const inp = document.createElement('input');
      inp.id = f.id;
      inp.type = f.type;
      inp.className = 'text-input';
      inp.placeholder = f.ph;
      inp.value = links[f.key] || '';
      inp.addEventListener('change', async () => {
        const raw = inp.value.trim();
        if (f.type === 'url') {
          if (!raw) {
            inp.value = '';
            await patchNestedSetting('links', { [f.key]: null }, { refresh: false, toast: true });
            return;
          }
          const safeUrl = sanitizeAllowedHref(raw);
          if (!safeUrl) {
            showToast(t('settings.toastInvalidUrl'));
            return;
          }
          inp.value = safeUrl;
          await patchNestedSetting('links', { [f.key]: safeUrl }, { refresh: false, toast: true });
          return;
        }
        const val = raw || null;
        await patchNestedSetting('links', { [f.key]: val }, { refresh: false, toast: true });
      });
      card.appendChild(createFieldRow(f.id, f.label, inp, { hint: f.hint }));
    }

    const linksHint = document.createElement('p');
    linksHint.className = 't-footnote settings-card-footnote';
    linksHint.textContent = t('settings.linksDefaultHint');
    card.appendChild(linksHint);

    page.appendChild(sec);
  }

  // 5. セッション (Session)
  {
    const { sec, card } = createGroup(t('settings.groupSession'));
    const sess = settings.session || { staleMin: 120, autoClockOnLandscape: true };

    const staleInput = document.createElement('input');
    staleInput.id = 'set-stale-min';
    staleInput.type = 'number';
    staleInput.inputMode = 'numeric';
    staleInput.min = '10';
    staleInput.max = '480';
    staleInput.className = 'text-input tabular';
    staleInput.value = String(sess.staleMin ?? 120);
    staleInput.addEventListener('change', async () => {
      const v = Math.max(10, Math.floor(parseInt(staleInput.value, 10) || 120));
      staleInput.value = String(v);
      await patchNestedSetting('session', { staleMin: v }, { refresh: false, toast: true });
    });
    card.appendChild(createFieldRow('set-stale-min', t('settings.staleMin'), staleInput));

    // Switch for autoClockOnLandscape (role="switch" per app-ui-design)
    const autoClockOn = sess.autoClockOnLandscape !== false;
    const switchBtn = document.createElement('button');
    switchBtn.type = 'button';
    switchBtn.className = `switch-control pressable${autoClockOn ? ' is-on' : ''}`;
    switchBtn.setAttribute('role', 'switch');
    switchBtn.setAttribute('aria-checked', autoClockOn ? 'true' : 'false');
    switchBtn.setAttribute('aria-label', t('settings.autoClock'));
    const thumb = document.createElement('span');
    thumb.className = 'switch-thumb';
    switchBtn.appendChild(thumb);
    switchBtn.addEventListener('click', async () => {
      const latestSess = store.snapshot().settings?.session || {};
      const next = !(latestSess.autoClockOnLandscape !== false);
      await patchNestedSetting('session', { autoClockOnLandscape: next }, { refresh: true });
    });
    card.appendChild(createSettingRow(t('settings.autoClock'), switchBtn));

    // Switch for keepScreenAwake during normal session (P2-5)
    const keepAwakeOn = Boolean(sess.keepScreenAwake);
    const awakeSwitchBtn = document.createElement('button');
    awakeSwitchBtn.type = 'button';
    awakeSwitchBtn.className = `switch-control pressable${keepAwakeOn ? ' is-on' : ''}`;
    awakeSwitchBtn.setAttribute('role', 'switch');
    awakeSwitchBtn.setAttribute('aria-checked', keepAwakeOn ? 'true' : 'false');
    awakeSwitchBtn.setAttribute('aria-label', t('settings.keepScreenAwake'));
    const awakeThumb = document.createElement('span');
    awakeThumb.className = 'switch-thumb';
    awakeSwitchBtn.appendChild(awakeThumb);
    awakeSwitchBtn.addEventListener('click', async () => {
      const latestSess = store.snapshot().settings?.session || {};
      const next = !Boolean(latestSess.keepScreenAwake);
      await patchNestedSetting('session', { keepScreenAwake: next }, { refresh: true });
    });
    card.appendChild(createSettingRow(t('settings.keepScreenAwake'), awakeSwitchBtn));

    // dayStartHour select (0:00..6:00)
    const hourSelect = document.createElement('select');
    hourSelect.id = 'set-day-start';
    hourSelect.className = 'text-input settings-select tabular';
    for (let h = 0; h <= 6; h += 1) {
      const opt = document.createElement('option');
      opt.value = String(h);
      opt.textContent = t('settings.dayStartHourOption', { hour: h });
      if ((settings.dayStartHour ?? 4) === h) opt.selected = true;
      hourSelect.appendChild(opt);
    }
    hourSelect.addEventListener('change', async () => {
      const v = Math.max(0, Math.min(6, parseInt(hourSelect.value, 10) || 0));
      await patchSettings({ dayStartHour: v }, { refresh: true, toast: true });
    });
    card.appendChild(createFieldRow('set-day-start', t('settings.dayStartHour'), hourSelect));

    page.appendChild(sec);
  }

  // 6. データ (Data Export/Import, Unexported Count Notice, Persistence, Home Screen Guidance)
  {
    const { sec, card } = createGroup(t('settings.groupData'));

    let preparedExport = prepareExportPackage(store);
    const unsubscribeExportPrep = store.subscribe(() => {
      preparedExport = prepareExportPackage(store);
    });
    cleanups.push(unsubscribeExportPrep);

    function handleExportClick() {
      const pkg = preparedExport;
      runPreparedExport(store, pkg).then((res) => {
        if (res.method === 'cancelled') {
          return;
        }
        if (res.method === 'clipboard') {
          showToast(t('settings.toastExportCopied'));
          return;
        }
        if (res.method === 'share' || res.method === 'download') {
          showToast(t('settings.toastExported'));
          onRefresh();
          return;
        }
        showToast(t('settings.toastExportFailed'));
      });
    }

    async function syncAfterStoreReplacement() {
      const latestSnap = store.snapshot();
      if (onThemeChanged) onThemeChanged(latestSnap.settings?.theme || 'system');
      if (onPackChanged) {
        await onPackChanged(store.getCustomPack());
      } else {
        onRefresh();
      }
    }

    async function runUndoPreImportBackup() {
      try {
        const restored = await store.restorePreImportBackup();
        if (!restored) return;
        showToast(t('settings.toastImportUndone'));
        await syncAfterStoreReplacement();
      } catch (err) {
        showToast(
          t('common.actionFailed', {
            message: err?.message || t('common.unknownError'),
          })
        );
      }
    }

    function buildComparisonSummary(incomingSummary, currentSummary) {
      const grid = document.createElement('div');
      grid.className = 'import-summary-grid';

      const fileBox = document.createElement('div');
      fileBox.className = 'import-summary-box';
      const fileTitle = document.createElement('div');
      fileTitle.className = 'import-summary-title';
      fileTitle.textContent = t('settings.importSummaryFile');
      const fileDate = document.createElement('p');
      fileDate.className = 'import-summary-line tabular';
      fileDate.textContent = t('settings.importSummaryExportedAt', {
        date: incomingSummary.exportedAt
          ? formatExportTimestamp(incomingSummary.exportedAt, settings.dayStartHour ?? 4)
          : t('settings.importSummaryUnknownDate'),
      });
      const fileCounts = document.createElement('p');
      fileCounts.className = 'import-summary-line tabular';
      fileCounts.textContent =
        t('settings.importSummaryCounts', incomingSummary) +
        (incomingSummary.hasCustomPack ? ` · ${t('settings.importSummaryCustomPack')}` : '');
      fileBox.append(fileTitle, fileDate, fileCounts);

      const curBox = document.createElement('div');
      curBox.className = 'import-summary-box';
      const curTitle = document.createElement('div');
      curTitle.className = 'import-summary-title';
      curTitle.textContent = t('settings.importSummaryCurrent');
      const curCounts = document.createElement('p');
      curCounts.className = 'import-summary-line tabular';
      curCounts.textContent =
        t('settings.importSummaryCounts', currentSummary) +
        (currentSummary.hasCustomPack ? ` · ${t('settings.importSummaryCustomPack')}` : '');
      curBox.append(curTitle, curCounts);

      grid.append(fileBox, curBox);
      return grid;
    }

    function openImportFlow(rawText) {
      let parsed;
      try {
        parsed = JSON.parse(rawText);
        validateExportPayload(parsed);
      } catch (err) {
        showToast(t('settings.toastImportError', { message: err?.message || 'JSON' }));
        return;
      }

      const incomingSummary = summarizePayloadCounts(parsed);
      const currentSummary = summarizePayloadCounts(store.snapshot());
      const hasActiveSession = Boolean(store.getActiveSession());

      async function executeImport(mode, closeSheetFn) {
        try {
          const report = await importBackupText(store, rawText, mode);
          let added = 0;
          let updated = 0;
          for (const stats of Object.values(report.collections || {})) {
            added += stats.added || 0;
            updated += stats.updated || 0;
          }
          closeSheetFn('imported');
          await syncAfterStoreReplacement();
          showToast(t('settings.toastImported', { added, updated }), {
            actionLabel: t('today.toastUndo'),
            durationMs: 6000,
            onAction: runUndoPreImportBackup,
          });
        } catch (err) {
          closeSheetFn('error');
          showToast(t('settings.toastImportError', { message: err?.message || 'error' }));
        }
      }

      function openReplaceConfirmSheet() {
        openSheet({
          title: t('settings.importReplaceConfirmTitle'),
          content: ({ close: closeConfirm }) => {
            const col = document.createElement('div');
            col.className = 'sheet-actions-col';
            col.style.gap = '12px';

            const desc = document.createElement('p');
            desc.className = 't-subhead';
            desc.textContent = t('settings.importReplaceConfirmBody');

            const exportFirstBtn = document.createElement('button');
            exportFirstBtn.type = 'button';
            exportFirstBtn.className = 'btn btn-secondary btn-lg pressable';
            exportFirstBtn.textContent = t('settings.importExportFirstBtn');
            exportFirstBtn.addEventListener('click', handleExportClick);

            const confirmReplaceBtn = document.createElement('button');
            confirmReplaceBtn.type = 'button';
            confirmReplaceBtn.className = 'btn btn-danger btn-lg pressable';
            confirmReplaceBtn.textContent = t('settings.importReplaceConfirmBtn');
            confirmReplaceBtn.addEventListener('click', () =>
              executeImport('replace', closeConfirm)
            );

            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'btn btn-ghost btn-lg pressable';
            cancelBtn.textContent = t('today.demoClearCancel');
            cancelBtn.addEventListener('click', () => closeConfirm('cancel'));

            col.append(
              desc,
              buildComparisonSummary(incomingSummary, currentSummary),
              exportFirstBtn,
              confirmReplaceBtn,
              cancelBtn
            );
            return col;
          },
        });
      }

      openSheet({
        title: t('settings.importSheetTitle'),
        content: ({ close }) => {
          const col = document.createElement('div');
          col.className = 'sheet-actions-col';
          col.style.gap = '12px';

          col.appendChild(buildComparisonSummary(incomingSummary, currentSummary));

          const mergeBtn = document.createElement('button');
          mergeBtn.type = 'button';
          mergeBtn.className = 'btn btn-primary btn-lg pressable';
          mergeBtn.textContent = t('settings.importModeMerge');
          mergeBtn.addEventListener('click', () => executeImport('merge', close));

          const mergeDesc = document.createElement('p');
          mergeDesc.className = 't-footnote';
          mergeDesc.textContent = t('settings.importModeMergeDesc');

          const replaceBtn = document.createElement('button');
          replaceBtn.type = 'button';
          replaceBtn.className = 'btn btn-secondary btn-lg pressable';
          replaceBtn.textContent = t('settings.importModeReplace');
          if (hasActiveSession) {
            replaceBtn.disabled = true;
          } else {
            replaceBtn.addEventListener('click', () => {
              close('confirm-replace');
              openReplaceConfirmSheet();
            });
          }

          const replaceDesc = document.createElement('p');
          replaceDesc.className = 't-footnote';
          replaceDesc.textContent = hasActiveSession
            ? t('settings.importReplaceDisabledActive')
            : t('settings.importModeReplaceDesc');

          col.append(mergeBtn, mergeDesc, replaceBtn, replaceDesc);
          return col;
        },
      });
    }

    function openPasteImportSheet() {
      openSheet({
        title: t('settings.importPasteTitle'),
        content: ({ close }) => {
          const form = document.createElement('form');
          form.className = 'sheet-actions-col';
          form.style.gap = '12px';
          form.noValidate = true;

          const field = document.createElement('div');
          field.className = 'field';
          const lbl = document.createElement('label');
          lbl.className = 'field-label';
          lbl.htmlFor = 'import-paste-json';
          lbl.textContent = t('settings.importPasteLabel');
          const textarea = document.createElement('textarea');
          textarea.id = 'import-paste-json';
          textarea.className = 'text-input import-paste-textarea';
          textarea.placeholder = t('settings.importPastePlaceholder');
          const errEl = document.createElement('p');
          errEl.className = 'field-error';
          errEl.hidden = true;
          field.append(lbl, textarea, errEl);
          form.appendChild(field);

          if (globalThis.navigator?.clipboard?.readText) {
            const clipBtn = document.createElement('button');
            clipBtn.type = 'button';
            clipBtn.className = 'btn btn-secondary pressable';
            clipBtn.textContent = t('settings.importPasteFromClipboard');
            clipBtn.addEventListener('click', async () => {
              try {
                const clip = await navigator.clipboard.readText();
                if (clip) {
                  textarea.value = clip;
                  errEl.hidden = true;
                }
              } catch {
                // Clipboard permission denied — user can paste manually
              }
            });
            form.appendChild(clipBtn);
          }

          const nextBtn = document.createElement('button');
          nextBtn.type = 'submit';
          nextBtn.className = 'btn btn-primary btn-lg pressable';
          nextBtn.textContent = t('settings.importPasteNext');
          form.appendChild(nextBtn);

          form.addEventListener('submit', (e) => {
            e.preventDefault();
            const raw = textarea.value.trim();
            if (!raw) {
              errEl.textContent = t('settings.importPasteEmpty');
              errEl.hidden = false;
              textarea.focus();
              return;
            }
            try {
              const parsed = JSON.parse(raw);
              validateExportPayload(parsed);
            } catch (err) {
              errEl.textContent = err?.message || 'JSON';
              errEl.hidden = false;
              return;
            }
            close('next');
            openImportFlow(raw);
          });

          return form;
        },
      });
    }

    if (unexportedCount >= UNEXPORTED_SESSION_WARN_THRESHOLD) {
      const warnBar = document.createElement('div');
      warnBar.className = 'backup-notice-row tabular';
      warnBar.setAttribute('role', 'status');

      const warnText = document.createElement('span');
      warnText.className = 'backup-notice-text';
      warnText.textContent = t('settings.unexportedBanner', { count: unexportedCount });

      const warnExportBtn = document.createElement('button');
      warnExportBtn.type = 'button';
      warnExportBtn.className = 'btn btn-secondary btn-sm pressable';
      warnExportBtn.textContent = t('settings.exportBtn');
      warnExportBtn.addEventListener('click', handleExportClick);

      warnBar.append(warnText, warnExportBtn);
      card.appendChild(warnBar);
    }

    if (!isStandaloneMode()) {
      const hintRow = document.createElement('p');
      hintRow.className = 't-footnote settings-data-hint';
      hintRow.textContent = t('today.homeScreenHint');
      card.appendChild(hintRow);
    }

    const dataActions = document.createElement('div');
    dataActions.className = 'settings-data-actions';

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'btn btn-primary pressable';
    exportBtn.textContent = t('settings.exportBtn');
    exportBtn.addEventListener('click', handleExportClick);

    const importFileInput = document.createElement('input');
    importFileInput.type = 'file';
    importFileInput.accept = '.json,application/json';
    importFileInput.className = 'sr-only';
    importFileInput.setAttribute('aria-label', t('settings.importBtn'));

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'btn btn-secondary pressable';
    importBtn.textContent = t('settings.importBtn');
    importBtn.addEventListener('click', () => {
      importFileInput.value = '';
      importFileInput.click();
    });

    const pasteImportBtn = document.createElement('button');
    pasteImportBtn.type = 'button';
    pasteImportBtn.className = 'btn btn-secondary pressable';
    pasteImportBtn.textContent = t('settings.importPasteBtn');
    pasteImportBtn.addEventListener('click', openPasteImportSheet);

    importFileInput.addEventListener('change', async () => {
      const file = importFileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        openImportFlow(text);
      } catch (err) {
        showToast(t('settings.toastImportError', { message: err?.message || 'JSON' }));
      }
    });

    dataActions.append(exportBtn, importBtn, pasteImportBtn, importFileInput);
    card.appendChild(dataActions);

    const preImportBackup = store.getPreImportBackup ? store.getPreImportBackup() : null;
    if (preImportBackup) {
      const savedDateLabel = formatExportTimestamp(
        preImportBackup.savedAt,
        settings.dayStartHour ?? 4
      );
      const undoWrap = document.createElement('div');
      undoWrap.className = 'settings-field-row';

      const undoBtnRow = document.createElement('div');
      undoBtnRow.className = 'settings-data-actions';

      const undoImportBtn = document.createElement('button');
      undoImportBtn.type = 'button';
      undoImportBtn.className = 'btn btn-secondary pressable';
      undoImportBtn.textContent = t('settings.importUndoBtn');
      undoImportBtn.addEventListener('click', () => {
        const postChanges = summarizePostImportChanges(store.snapshot(), preImportBackup.savedAt);
        const bodyText =
          postChanges.total > 0
            ? t('settings.importUndoBody', {
                date: savedDateLabel,
                ...postChanges,
              })
            : t('settings.importUndoBodyNoChanges', {
                date: savedDateLabel,
              });
        openAlertDialog({
          title: t('settings.importUndoTitle'),
          body: bodyText,
          confirmLabel: t('settings.importUndoConfirm'),
          onConfirm: runUndoPreImportBackup,
        });
      });

      const discardBackupBtn = document.createElement('button');
      discardBackupBtn.type = 'button';
      discardBackupBtn.className = 'btn btn-ghost pressable';
      discardBackupBtn.textContent = t('settings.importUndoDiscardBtn');
      discardBackupBtn.addEventListener('click', async () => {
        if (store.clearPreImportBackup) {
          await store.clearPreImportBackup();
          showToast(t('settings.toastPreImportCleared'));
          onRefresh();
        }
      });

      const undoHint = document.createElement('p');
      undoHint.className = 't-footnote';
      undoHint.textContent = t('settings.importUndoHint', { date: savedDateLabel });

      undoBtnRow.append(undoImportBtn, discardBackupBtn);
      undoWrap.append(undoBtnRow, undoHint);
      card.appendChild(undoWrap);
    }

    const lastExpVal = document.createElement('span');
    lastExpVal.className = 't-subhead tabular';
    lastExpVal.textContent = formatExportTimestamp(settings.lastExportAt, settings.dayStartHour ?? 4);
    card.appendChild(createSettingRow(t('settings.lastExportLabel'), lastExpVal));

    const persistStatus = store.getPersistenceStatus();
    const persistVal = document.createElement('span');
    persistVal.className = 't-subhead';
    if (persistStatus === true) persistVal.textContent = t('settings.persistGranted');
    else if (persistStatus === false) persistVal.textContent = t('settings.persistStandard');
    else persistVal.textContent = t('settings.persistUnsupported');
    card.appendChild(createSettingRow(t('settings.persistLabel'), persistVal));

    page.appendChild(sec);
  }

  // 7. コンテンツ (Content Pack)
  {
    const { sec, card } = createGroup(t('settings.groupContent'));

    if (pack) {
      const titleVal = document.createElement('span');
      titleVal.className = 't-subhead';
      titleVal.textContent = pack.title;
      card.appendChild(createSettingRow(t('settings.packTitleLabel'), titleVal));

      const verVal = document.createElement('span');
      verVal.className = 't-subhead tabular';
      verVal.textContent = pack.version;
      card.appendChild(createSettingRow(t('settings.packVersionLabel'), verVal));

      const licVal = document.createElement('span');
      licVal.className = 't-subhead';
      licVal.textContent = pack.license;
      card.appendChild(createSettingRow(t('settings.packLicenseLabel'), licVal));
    }

    const packActions = document.createElement('div');
    packActions.className = 'settings-data-actions';

    const packFileInput = document.createElement('input');
    packFileInput.type = 'file';
    packFileInput.accept = '.json,application/json';
    packFileInput.className = 'sr-only';
    packFileInput.setAttribute('aria-label', t('settings.packLoadBtn'));

    const loadPackBtn = document.createElement('button');
    loadPackBtn.type = 'button';
    loadPackBtn.className = 'btn btn-secondary pressable';
    loadPackBtn.textContent = t('settings.packLoadBtn');
    loadPackBtn.addEventListener('click', () => {
      packFileInput.value = '';
      packFileInput.click();
    });

    packFileInput.addEventListener('change', async () => {
      const file = packFileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const validated = validatePack(parsed);
        await store.putCustomPack(validated);
        showToast(t('settings.toastPackLoaded', { title: validated.title }));
        if (onPackChanged) await onPackChanged(validated);
      } catch (err) {
        showToast(t('settings.toastPackError', { message: err?.message || 'JSON' }));
      }
    });

    packActions.append(loadPackBtn, packFileInput);

    if (isCustomPack) {
      const resetPackBtn = document.createElement('button');
      resetPackBtn.type = 'button';
      resetPackBtn.className = 'btn btn-ghost pressable';
      resetPackBtn.textContent = t('settings.packResetBtn');
      resetPackBtn.addEventListener('click', async () => {
        await store.putCustomPack(null);
        showToast(t('settings.toastPackReset'));
        if (onPackChanged) await onPackChanged(null);
      });
      packActions.appendChild(resetPackBtn);
    }

    card.appendChild(packActions);
    page.appendChild(sec);
  }

  // 8. 表示 (Theme)
  {
    const { sec, card } = createGroup(t('settings.groupDisplay'));
    const segWrap = document.createElement('div');
    segWrap.className = 'settings-field-row';
    const lbl = document.createElement('span');
    lbl.className = 'field-label';
    lbl.textContent = t('settings.themeLabel');
    const seg = createSegmented({
      ariaLabel: t('settings.themeLabel'),
      value: settings.theme || 'system',
      options: [
        { value: 'system', label: t('kit.themeSystem') },
        { value: 'light', label: t('kit.themeLight') },
        { value: 'dark', label: t('kit.themeDark') },
      ],
      onChange: async (theme) => {
        await store.putSettings({ theme });
        if (onThemeChanged) onThemeChanged(theme);
      },
    });
    segWrap.append(lbl, seg.el);
    card.appendChild(segWrap);
    page.appendChild(sec);
  }

  // 9. このアプリについて (About)
  const devMode = isDevMode();
  {
    const { sec, card } = createGroup(t('settings.groupAbout'));

    const verVal = document.createElement('span');
    verVal.className = 't-subhead tabular';
    verVal.textContent = `${t('app.name')} v${t('app.version')}`;
    card.appendChild(createSettingRow(t('settings.versionLabel'), verVal));

    if (devMode) {
      const kitBtn = document.createElement('button');
      kitBtn.type = 'button';
      kitBtn.className = 'text-link-btn pressable';
      kitBtn.textContent = t('settings.kitLinkLabel');
      kitBtn.addEventListener('click', () => onNavigate('/dev/kit'));
      card.appendChild(createSettingRow(t('kit.title'), kitBtn));
    }

    page.appendChild(sec);
  }

  // 10. すべてのデータを消去 (Danger Wipe)
  {
    const { sec, card } = createGroup(t('settings.groupDanger'));
    const wipeWrap = document.createElement('div');
    wipeWrap.className = 'settings-field-row';

    const wipeBtn = document.createElement('button');
    wipeBtn.type = 'button';
    wipeBtn.className = 'btn btn-danger btn-lg pressable';
    wipeBtn.textContent = t('settings.wipeBtn');
    wipeBtn.addEventListener('click', () => {
      const phrase = t('settings.wipePhrase');
      const hasActive = Boolean(store.getActiveSession());
      openAlertDialog({
        title: t('settings.wipeDialogTitle'),
        body: hasActive
          ? t('settings.wipeDialogBodyActive', { phrase })
          : t('settings.wipeDialogBody', { phrase }),
        confirmLabel: t('settings.wipeConfirmBtn'),
        requirePhrase: phrase,
        inputLabel: t('settings.wipeInputLabel'),
        extraAction: {
          label: t('settings.importExportFirstBtn'),
          onClick: () => {
            const pkg = prepareExportPackage(store);
            runPreparedExport(store, pkg).then((res) => {
              if (res.method === 'cancelled') return;
              if (res.method === 'clipboard') showToast(t('settings.toastExportCopied'));
              else if (res.method === 'share' || res.method === 'download') {
                showToast(t('settings.toastExported'));
              } else {
                showToast(t('settings.toastExportFailed'));
              }
            });
          },
        },
        onConfirm: async () => {
          await store.clearAllData({ keepSettings: false, keepCustomPack: false });
          await store.putMeta({ demoMode: false, demoCleared: true });
          if (onThemeChanged) onThemeChanged('system');
          if (onPackChanged) await onPackChanged(null);
          showToast(t('settings.toastWiped'));
          onNavigate('/today');
        },
      });
    });

    wipeWrap.appendChild(wipeBtn);
    card.appendChild(wipeWrap);
    page.appendChild(sec);
  }

  // SW cache version at the very bottom — shown only in ?dev=1 mode (P1-14)
  if (devMode) {
    const swVersionEl = document.createElement('p');
    swVersionEl.className = 'settings-sw-version t-footnote tabular';
    swVersionEl.textContent = t('settings.swVersionInactive');
    page.appendChild(swVersionEl);

    let disposed = false;
    cleanups.push(() => {
      disposed = true;
    });
    fetchSwVersion().then((version) => {
      if (disposed || !version) return;
      swVersionEl.textContent = t('settings.swVersion', { version });
    });
  }

  container.appendChild(page);
  return {
    destroy() {
      for (const fn of cleanups) fn();
    },
  };
}
