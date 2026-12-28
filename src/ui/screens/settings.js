import {
  resolveTrackLabel,
  sanitizeAllowedHref,
  sanitizeHttpsHref,
  validatePack,
} from '../../content/loader.js';
import { formatTimeHHMM } from '../../domain/daykey.js';
import {
  isSyncPayloadStale,
  normalizeSyncUrl,
  runDeadlineSync,
} from '../../domain/deadline-sync.js';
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
import {
  getPackUnitIdSet,
  QUIZ_CODE_PREFIX,
  sanitizePrivateLinksMap,
} from '../../domain/quiz.js';
import { importQuizTransferCodeAndBridge } from '../../domain/quizBridge.js';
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

function createLinkRow(labelText, valueText, onOpen, { unset = false, warn = false } = {}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'settings-row settings-row--link pressable';

  const lbl = document.createElement('span');
  lbl.className = 'settings-row-label';
  lbl.textContent = labelText;
  btn.appendChild(lbl);

  if (valueText) {
    const val = document.createElement('span');
    val.className = `settings-row-value tabular${unset ? ' is-unset' : ''}${warn ? ' settings-sync-warn' : ''}`;
    val.textContent = valueText;
    btn.appendChild(val);
  }

  btn.appendChild(createIcon('chevron-right', { size: 16, className: 'icon row-chevron' }));
  btn.addEventListener('click', onOpen);
  return btn;
}

function createFieldRow(id, labelText, inputEl, { hint = null } = {}) {
  const row = document.createElement('div');
  row.className = 'field';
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

function formatExportTimestamp(iso) {
  if (!iso) return t('settings.lastExportNever');
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return t('settings.lastExportNever');
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day} ${formatTimeHHMM(d)}`;
}

function formatExportShortDate(iso) {
  if (!iso) return t('settings.lastExportNever');
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return t('settings.lastExportNever');
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function formatSyncShortTimestamp(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getMonth() + 1}/${d.getDate()} ${formatTimeHHMM(d)}`;
}

function extractUrlHostname(rawUrl) {
  const safe = normalizeSyncUrl(rawUrl);
  if (!safe) return null;
  try {
    return new URL(safe).hostname || null;
  } catch {
    return null;
  }
}

function formatSyncFailReason(code, httpStatus = null) {
  if (code === 'http' && httpStatus) {
    return t('settings.deadlineSyncFail_httpStatus', { status: httpStatus });
  }
  const key = `settings.deadlineSyncFail_${code}`;
  const msg = t(key);
  return msg === key ? t('settings.deadlineSyncFail_network') : msg;
}

function formatSyncResultToast(res) {
  if (!res) {
    return t('settings.deadlineSyncFailPrefix', {
      reason: t('settings.deadlineSyncFail_network'),
    });
  }
  if (res.ok) {
    if (res.code === 'auth_expired') {
      return t('settings.deadlineSyncAuthExpired');
    }
    const st = res.stats || {};
    const parts = [];
    if (st.added > 0) parts.push(t('settings.deadlineSyncToastAdded', { count: st.added }));
    if (st.updated > 0) parts.push(t('settings.deadlineSyncToastUpdated', { count: st.updated }));
    if (st.completed > 0) {
      parts.push(t('settings.deadlineSyncToastCompleted', { count: st.completed }));
    }
    if (st.reopened > 0) {
      parts.push(t('settings.deadlineSyncToastReopened', { count: st.reopened }));
    }
    if (parts.length === 0) {
      return t('settings.deadlineSyncToastNoChange');
    }
    return t('settings.deadlineSyncToastOk', { summary: parts.join('・') });
  }
  return t('settings.deadlineSyncFailPrefix', {
    reason: formatSyncFailReason(res.code, res.httpStatus),
  });
}

/**
 * Usable2 S-2: Auto-detect TQR1: quiz transfer code vs JSON backup in unified paste import.
 */
export function detectImportPasteKind(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return 'empty';
  if (trimmed.startsWith(QUIZ_CODE_PREFIX)) return 'quiz';
  return 'backup';
}

/**
 * Render Settings screen (Usable2 S-1..S-5):
 * 3 compact groups (学習 / データ / 連携) + collapsed <details> (詳細).
 * On wide desktop (>=1024px), 2-column layout (left: 1-3, right: 詳細).
 */
export function renderSettingsScreen(
  container,
  {
    store,
    pack,
    isCustomPack = false,
    onPackChanged,
    onThemeChanged,
    onSyncNow = null,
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

  const header = document.createElement('header');
  header.className = 'screen-header';
  const h1 = document.createElement('h1');
  h1.className = 't-title2';
  h1.textContent = t('settings.title');
  header.appendChild(h1);
  page.appendChild(header);

  const layout = document.createElement('div');
  layout.className = 'settings-layout';
  const mainCol = document.createElement('div');
  mainCol.className = 'settings-col-main';
  const detailCol = document.createElement('div');
  detailCol.className = 'settings-col-details';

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

  // =========================================================================
  // Group 1: 学習 (試験日 › / 最小ライン › / テーマ)
  // =========================================================================
  {
    const { sec, card } = createGroup(t('settings.groupLearning'));

    // 1. Exam Date ›
    card.appendChild(
      createLinkRow(
        t('settings.examDate'),
        settings.examDate || t('settings.weeklyTargetPlaceholder'),
        () => {
          let dirty = false;
          openSheet({
            title: t('settings.examDate'),
            onClose: () => {
              if (dirty) onRefresh();
            },
            content: () => {
              const col = document.createElement('div');
              col.className = 'sheet-actions-col';
              col.style.gap = '16px';
              const examDateRow = document.createElement('div');
              examDateRow.className = 'input-inline-row';
              const examDateInput = document.createElement('input');
              examDateInput.id = 'set-exam-date';
              examDateInput.type = 'date';
              examDateInput.className = 'text-input';
              examDateInput.value = settings.examDate || '';
              examDateInput.addEventListener('change', async () => {
                dirty = true;
                await patchSettings(
                  { examDate: examDateInput.value || null },
                  { refresh: false, toast: true }
                );
              });
              const clearDateBtn = document.createElement('button');
              clearDateBtn.type = 'button';
              clearDateBtn.className = 'btn btn-secondary btn-sm pressable';
              clearDateBtn.textContent = t('settings.examDateClear');
              clearDateBtn.addEventListener('click', async () => {
                dirty = true;
                examDateInput.value = '';
                await patchSettings({ examDate: null }, { refresh: false, toast: true });
              });
              examDateRow.append(examDateInput, clearDateBtn);
              col.appendChild(createFieldRow('set-exam-date', t('settings.examDate'), examDateRow));
              return col;
            },
          });
        },
        { unset: !settings.examDate }
      )
    );

    // 2. Min Line ›
    const minLabel =
      settings.minLine?.label || pack?.defaultMinLine?.label || t('defaults.minLineLabel');
    const minMinutes =
      settings.minLine?.minutes ?? pack?.defaultMinLine?.minutes ?? t('defaults.minLineMinutes');
    card.appendChild(
      createLinkRow(
        t('settings.minLineTitle'),
        t('settings.minLineSummary', { label: minLabel, minutes: minMinutes }),
        () => {
          let dirty = false;
          openSheet({
            title: t('settings.minLineTitle'),
            onClose: () => {
              if (dirty) onRefresh();
            },
            content: () => {
              const col = document.createElement('div');
              col.className = 'sheet-actions-col';
              col.style.gap = '16px';

              const minLabelInput = document.createElement('input');
              minLabelInput.id = 'set-minline-label';
              minLabelInput.type = 'text';
              minLabelInput.className = 'text-input';
              minLabelInput.placeholder = pack?.defaultMinLine?.label || t('defaults.minLineLabel');
              minLabelInput.value = settings.minLine?.label || '';
              minLabelInput.addEventListener('change', async () => {
                dirty = true;
                await patchNestedSetting(
                  'minLine',
                  { label: minLabelInput.value.trim() || null },
                  { refresh: false, toast: true }
                );
              });
              col.appendChild(
                createFieldRow('set-minline-label', t('settings.minLineLabel'), minLabelInput)
              );

              const minMinsInput = document.createElement('input');
              minMinsInput.id = 'set-minline-mins';
              minMinsInput.type = 'number';
              minMinsInput.inputMode = 'numeric';
              minMinsInput.min = '1';
              minMinsInput.max = '120';
              minMinsInput.className = 'text-input tabular';
              minMinsInput.value = String(minMinutes);
              minMinsInput.addEventListener('change', async () => {
                dirty = true;
                const v = Math.max(1, Math.floor(parseInt(minMinsInput.value, 10) || 5));
                minMinsInput.value = String(v);
                await patchNestedSetting('minLine', { minutes: v }, { refresh: false, toast: true });
              });
              col.appendChild(
                createFieldRow('set-minline-mins', t('settings.minLineMinutes'), minMinsInput)
              );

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
                  dirty = true;
                  minUrlInput.value = '';
                  await patchNestedSetting('minLine', { url: null }, { refresh: false, toast: true });
                  return;
                }
                const safeUrl = sanitizeAllowedHref(raw);
                if (!safeUrl) {
                  showToast(t('settings.toastInvalidUrl'));
                  return;
                }
                dirty = true;
                minUrlInput.value = safeUrl;
                await patchNestedSetting('minLine', { url: safeUrl }, { refresh: false, toast: true });
              });
              col.appendChild(
                createFieldRow('set-minline-url', t('settings.minLineUrl'), minUrlInput)
              );

              return col;
            },
          });
        }
      )
    );

    // 3. Theme (3-choice segmented control)
    const segWrap = document.createElement('div');
    segWrap.className = 'settings-field-row';
    const themeLbl = document.createElement('div');
    themeLbl.className = 'settings-row-label';
    themeLbl.style.marginBottom = '8px';
    themeLbl.textContent = t('settings.themeLabel');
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
    segWrap.append(themeLbl, seg.el);
    card.appendChild(segWrap);

    mainCol.appendChild(sec);
  }

  // =========================================================================
  // Group 2: データ (書き出す + 最終 M/D / 読み込む › (ファイル・JSON・TQR1:統合) / 条件付き警告・Undo)
  // =========================================================================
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
        if (res.method === 'cancelled') return;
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
          ? formatExportTimestamp(incomingSummary.exportedAt)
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
          const report = await importBackupText(store, rawText, mode, { pack });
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
            confirmReplaceBtn.className = 'btn btn-danger btn-danger--solid btn-lg pressable';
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

    const importFileInput = document.createElement('input');
    importFileInput.type = 'file';
    importFileInput.accept = '.json,application/json';
    importFileInput.className = 'sr-only';
    importFileInput.setAttribute('aria-label', t('settings.importBtn'));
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

    // S-2: Single unified import sheet (File + Paste handling both JSON backups and TQR1: quiz codes)
    function openUnifiedImportSheet() {
      openSheet({
        title: t('settings.importOpen'),
        content: ({ close }) => {
          const form = document.createElement('form');
          form.className = 'sheet-actions-col';
          form.style.gap = '14px';
          form.noValidate = true;

          const fileBtn = document.createElement('button');
          fileBtn.type = 'button';
          fileBtn.className = 'btn btn-secondary btn-lg pressable';
          fileBtn.textContent = t('settings.importBtn');
          fileBtn.addEventListener('click', () => {
            close('file');
            importFileInput.value = '';
            importFileInput.click();
          });
          form.appendChild(fileBtn);

          const field = document.createElement('div');
          field.className = 'field';
          const lbl = document.createElement('label');
          lbl.className = 'field-label';
          lbl.htmlFor = 'import-paste-unified';
          lbl.textContent = '貼り付けて読み込む（バックアップJSON・クイズのTQR1:コード）';
          const textarea = document.createElement('textarea');
          textarea.id = 'import-paste-unified';
          textarea.className = 'text-input import-paste-textarea';
          textarea.placeholder = 'JSONデータ または TQR1:... を貼り付け';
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
                // Clipboard permission denied — manual paste fallback
              }
            });
            form.appendChild(clipBtn);
          }

          const submitBtn = document.createElement('button');
          submitBtn.type = 'submit';
          submitBtn.className = 'btn btn-primary btn-lg pressable';
          submitBtn.textContent = '読み込む';
          form.appendChild(submitBtn);

          form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const raw = textarea.value.trim();
            const kind = detectImportPasteKind(raw);
            if (kind === 'empty') {
              errEl.textContent = 'JSONデータまたは TQR1: コードを貼り付けてください';
              errEl.hidden = false;
              textarea.focus();
              return;
            }
            if (kind === 'quiz') {
              try {
                const res = await importQuizTransferCodeAndBridge(store, pack, raw, {
                  dayStartHour: settings?.dayStartHour ?? 4,
                });
                close('quiz-imported');
                showToast(
                  t('quiz.toastImported', {
                    added: res.added,
                    skipped: res.skipped,
                  })
                );
                onRefresh();
              } catch (err) {
                errEl.textContent = err?.message || 'TQR1: コードの読み取りに失敗しました';
                errEl.hidden = false;
              }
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

    // Conditional unexported warning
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

    // P1-5 A + Swarm #4: One-time iOS Home Screen re-add & data-separation migration notice
    if (!meta?.iosPwaReaddNoticeDismissed) {
      const pwaNotice = document.createElement('div');
      pwaNotice.className = 'settings-ios-pwa-notice';
      pwaNotice.setAttribute('role', 'status');

      const nTitle = document.createElement('p');
      nTitle.className = 'settings-ios-pwa-title';
      nTitle.textContent = 'iOSでホーム画面から使っている方へ（案内）';

      const nBody = document.createElement('p');
      nBody.className = 't-footnote';
      nBody.textContent =
        'クイズ結果の自動連携を有効にするには、一度ホーム画面のアイコンを削除し、Safariからホーム画面に追加し直す必要があります。' +
        'なお、Safariとホーム画面アプリは保存場所が分かれるため、進捗がある場合は追加し直す前に「書き出す」でバックアップを保存（またはコピー）し、追加し直したアプリの設定＞「読み込む」で貼り付けて引き継いでください（クイズ履歴はTQR1:コードでも移行できます）。';

      const nActions = document.createElement('div');
      nActions.className = 'settings-ios-pwa-actions';

      const nExportBtn = document.createElement('button');
      nExportBtn.type = 'button';
      nExportBtn.className = 'btn btn-secondary btn-sm pressable';
      nExportBtn.textContent = '先に書き出す';
      nExportBtn.addEventListener('click', handleExportClick);

      const nCloseBtn = document.createElement('button');
      nCloseBtn.type = 'button';
      nCloseBtn.className = 'text-link-btn pressable';
      nCloseBtn.textContent = '確認した（閉じる）';
      nCloseBtn.addEventListener('click', async () => {
        await store.putMeta({ iosPwaReaddNoticeDismissed: true });
        pwaNotice.remove();
      });

      nActions.append(nExportBtn, nCloseBtn);
      pwaNotice.append(nTitle, nBody, nActions);
      card.appendChild(pwaNotice);
    }

    // [書き出す] + compact "最終 M/D" directly underneath
    const exportWrap = document.createElement('div');
    exportWrap.className = 'settings-export-wrap';
    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'btn btn-primary btn-lg pressable';
    exportBtn.textContent = t('settings.exportBtn');
    exportBtn.addEventListener('click', handleExportClick);

    const lastExpNote = document.createElement('p');
    lastExpNote.className = 't-footnote tabular settings-export-meta';
    lastExpNote.textContent = `最終 ${formatExportShortDate(settings.lastExportAt)}`;
    exportWrap.append(exportBtn, lastExpNote, importFileInput);
    card.appendChild(exportWrap);

    // 読み込む › (unified File + JSON + TQR1:)
    card.appendChild(createLinkRow(t('settings.importOpen'), '', openUnifiedImportSheet));

    // Conditional Pre-import Undo row
    const preImportBackup = store.getPreImportBackup ? store.getPreImportBackup() : null;
    if (preImportBackup) {
      const savedDateLabel = formatExportTimestamp(preImportBackup.savedAt);
      const undoWrap = document.createElement('div');
      undoWrap.className = 'settings-field-row';

      const undoBtnRow = document.createElement('div');
      undoBtnRow.className = 'settings-data-actions';
      undoBtnRow.style.padding = '0';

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
          tone: 'danger',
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

    mainCol.appendChild(sec);
  }

  // =========================================================================
  // Group 3: 連携 (WebClass › 1行 + リンク先 › 1枚シート)
  // =========================================================================
  {
    const { sec, card } = createGroup('連携');

    // S-3: WebClass single summary row -> opens sheet with URL, sync now, status & warnings
    const syncUrl = normalizeSyncUrl(settings.deadlineSync?.url);
    const syncHost = extractUrlHostname(syncUrl);
    const syncMeta = meta?.deadlineSync || null;
    const executeSyncNow = () =>
      onSyncNow ? onSyncNow() : runDeadlineSync({ store, reason: 'manual' });

    const attemptShort = formatSyncShortTimestamp(syncMeta?.lastAttemptAt);
    const isSyncFailed = Boolean(
      syncMeta?.lastAttemptAt &&
        syncMeta.lastResult &&
        syncMeta.lastResult !== 'ok'
    );
    let wcSummary = t('settings.weeklyTargetPlaceholder');
    if (isSyncFailed) {
      wcSummary = '同期できませんでした';
    } else if (syncHost && attemptShort) {
      wcSummary = `${syncHost} · ${attemptShort} ${t('settings.deadlineSyncOk')}`;
    } else if (syncHost) {
      wcSummary = syncHost;
    }

    card.appendChild(
      createLinkRow(
        'WebClass',
        wcSummary,
        () => {
          let dirty = false;
          let savedUrl = normalizeSyncUrl(store.snapshot().settings?.deadlineSync?.url);
          let needsSyncOnClose = false;
          let syncedViaSubmit = false;

          openSheet({
            title: t('settings.groupDeadlineSync'),
            onClose: () => {
              if (needsSyncOnClose && !syncedViaSubmit && savedUrl) {
                executeSyncNow()
                  .then((res) => {
                    showToast(formatSyncResultToast(res));
                    onRefresh();
                  })
                  .catch(() => onRefresh());
                return;
              }
              if (dirty) onRefresh();
            },
            content: ({ close }) => {
              const form = document.createElement('form');
              form.className = 'sheet-actions-col';
              form.style.gap = '16px';
              form.noValidate = true;

              const urlInput = document.createElement('input');
              urlInput.id = 'set-deadline-sync-url';
              urlInput.type = 'url';
              urlInput.className = 'text-input';
              urlInput.placeholder = t('settings.deadlineSyncUrlPlaceholder');
              urlInput.value = savedUrl || '';

              form.appendChild(
                createFieldRow('set-deadline-sync-url', t('settings.deadlineSyncUrl'), urlInput, {
                  hint: t('settings.deadlineSyncUrlHint'),
                })
              );

              const btnRow = document.createElement('div');
              btnRow.className = 'detail-btn-row';

              const saveBtn = document.createElement('button');
              saveBtn.type = 'submit';
              saveBtn.className = 'btn btn-primary pressable';
              saveBtn.textContent = t('settings.deadlineSyncUrlSave');

              const clearBtn = document.createElement('button');
              clearBtn.type = 'button';
              clearBtn.className = 'btn btn-secondary pressable';
              clearBtn.textContent = t('settings.deadlineSyncUrlClear');

              async function saveUrlValue(rawValue) {
                const trimmed = String(rawValue || '').trim();
                if (!trimmed) {
                  if (savedUrl === null) return { ok: true, cleared: false, url: null };
                  savedUrl = null;
                  urlInput.value = '';
                  dirty = true;
                  needsSyncOnClose = false;
                  await patchNestedSetting('deadlineSync', { url: null }, { refresh: false, toast: true });
                  return { ok: true, cleared: true, url: null };
                }
                const safeUrl = normalizeSyncUrl(trimmed);
                if (!safeUrl) {
                  showToast(t('settings.toastInvalidUrl'));
                  return { ok: false, cleared: false, url: null };
                }
                const changed = safeUrl !== savedUrl;
                savedUrl = safeUrl;
                urlInput.value = safeUrl;
                if (changed) {
                  dirty = true;
                  needsSyncOnClose = true;
                  await patchNestedSetting('deadlineSync', { url: safeUrl }, { refresh: false, toast: false });
                }
                return { ok: true, cleared: false, changed, url: safeUrl };
              }

              urlInput.addEventListener('change', () => saveUrlValue(urlInput.value));
              clearBtn.addEventListener('click', async () => {
                urlInput.value = '';
                await saveUrlValue('');
              });

              form.addEventListener('submit', async (e) => {
                e.preventDefault();
                const res = await saveUrlValue(urlInput.value);
                if (!res.ok) return;
                if (!res.url) {
                  dirty = false;
                  close('cleared');
                  onRefresh();
                  return;
                }
                syncedViaSubmit = true;
                needsSyncOnClose = false;
                dirty = false;
                close('saved');
                const syncRes = await executeSyncNow();
                showToast(formatSyncResultToast(syncRes));
                onRefresh();
              });

              btnRow.append(saveBtn, clearBtn);
              form.appendChild(btnRow);

              // Sync now button
              const syncNowBtn = document.createElement('button');
              syncNowBtn.type = 'button';
              syncNowBtn.className = 'btn btn-secondary btn-lg pressable';
              syncNowBtn.textContent = t('settings.deadlineSyncNow');
              syncNowBtn.disabled = !savedUrl;
              let syncingNow = false;
              syncNowBtn.addEventListener('click', async () => {
                if (syncingNow || !savedUrl) return;
                syncingNow = true;
                syncNowBtn.disabled = true;
                syncNowBtn.textContent = t('settings.deadlineSyncRunning');
                try {
                  const res = await executeSyncNow();
                  showToast(formatSyncResultToast(res));
                } catch {
                  showToast(
                    t('settings.deadlineSyncFailPrefix', {
                      reason: t('settings.deadlineSyncFail_network'),
                    })
                  );
                } finally {
                  syncingNow = false;
                  close('synced');
                  onRefresh();
                }
              });
              form.appendChild(syncNowBtn);

              // Status & warnings inside sheet
              const statusP = document.createElement('p');
              statusP.className = 't-footnote tabular';
              if (!attemptShort) {
                statusP.textContent = `${t('settings.deadlineSyncLast')}: ${t('settings.deadlineSyncNever')}`;
              } else if (syncMeta.lastResult === 'ok') {
                statusP.textContent = `${t('settings.deadlineSyncLast')}: ${attemptShort} ${t('settings.deadlineSyncOk')}`;
              } else if (syncMeta.lastResult === 'auth_expired') {
                statusP.textContent = `${attemptShort} ${t('settings.deadlineSyncAuthExpired')}`;
                statusP.classList.add('settings-sync-warn');
              } else {
                const failReason = formatSyncFailReason(syncMeta.lastResult, syncMeta.lastHttpStatus);
                statusP.textContent = `${attemptShort} ${t('settings.deadlineSyncFailPrefix', { reason: failReason })}`;
                statusP.classList.add('settings-sync-warn');
              }
              form.appendChild(statusP);

              if (syncMeta?.lastAuthStatus && syncMeta.lastAuthStatus !== 'ok') {
                const authWarn = document.createElement('p');
                authWarn.className = 't-footnote settings-sync-warn';
                authWarn.textContent = t('settings.deadlineSyncAuthExpired');
                form.appendChild(authWarn);
              }
              if (isSyncPayloadStale(syncMeta)) {
                const staleWarn = document.createElement('p');
                staleWarn.className = 't-footnote';
                staleWarn.textContent = t('settings.deadlineSyncDataStale');
                form.appendChild(staleWarn);
              }

              return form;
            },
          });
        },
        { unset: !syncHost && !isSyncFailed, warn: isSyncFailed }
      )
    );

    // S-4: Combined リンク先 › sheet (教材URL + Obsidian + 個人リンク private-links.json)
    const links = settings.links || {};
    const privateLinksMap = settings.privateLinks || {};
    const privateCount = Object.keys(privateLinksMap).length;
    const setCount = ['quizBase', 'guideBase', 'obsidianVault'].filter((k) => Boolean(links[k])).length;
    const linksSummaryText =
      privateCount > 0
        ? `個人リンク ${privateCount}単元`
        : setCount > 0
          ? t('settings.linksSummary', { set: setCount, total: 3 })
          : '初期値を使用';

    card.appendChild(
      createLinkRow(
        t('settings.groupLinks'),
        linksSummaryText,
        () => {
          let dirty = false;
          openSheet({
            title: t('settings.groupLinks'),
            onClose: () => {
              if (dirty) onRefresh();
            },
            content: ({ close }) => {
              const col = document.createElement('div');
              col.className = 'sheet-actions-col';
              col.style.gap = '16px';

              const curLinks = store.snapshot().settings?.links || {};
              const packDefaultQuiz = sanitizeHttpsHref(pack?.defaultLinks?.quizBase);
              const packDefaultGuide = sanitizeHttpsHref(pack?.defaultLinks?.guideBase);
              const packDefaultOfficial = sanitizeHttpsHref(pack?.officialResources?.publicExamUrl);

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
                  key: 'officialExamUrl',
                  id: 'set-link-official-exam',
                  label: t('settings.officialExamUrl'),
                  type: 'url',
                  httpsOnly: true,
                  ph: packDefaultOfficial || t('settings.urlPlaceholder'),
                  hint: packDefaultOfficial ? t('settings.linkDefaultValue', { url: packDefaultOfficial }) : null,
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
                inp.value = curLinks[f.key] || '';
                inp.addEventListener('change', async () => {
                  const raw = inp.value.trim();
                  if (f.type === 'url') {
                    if (!raw) {
                      dirty = true;
                      inp.value = '';
                      await patchNestedSetting('links', { [f.key]: null }, { refresh: false, toast: true });
                      return;
                    }
                    const safeUrl = f.httpsOnly ? sanitizeHttpsHref(raw) : sanitizeAllowedHref(raw);
                    if (!safeUrl) {
                      showToast(t('settings.toastInvalidUrl'));
                      return;
                    }
                    dirty = true;
                    inp.value = safeUrl;
                    await patchNestedSetting('links', { [f.key]: safeUrl }, { refresh: false, toast: true });
                    return;
                  }
                  dirty = true;
                  await patchNestedSetting('links', { [f.key]: raw || null }, { refresh: false, toast: true });
                });
                col.appendChild(createFieldRow(f.id, f.label, inp, { hint: f.hint }));
              }

              // Personal private-links.json inside the same sheet (S-4)
              const privSec = document.createElement('div');
              privSec.className = 'field settings-private-links-block';
              const privLbl = document.createElement('span');
              privLbl.className = 'field-label';
              privLbl.textContent =
                privateCount > 0
                  ? `個人リンク（${privateCount}単元登録済み）`
                  : '個人リンク（解説書など）';
              const privNote = document.createElement('p');
              privNote.className = 't-footnote';
              privNote.textContent =
                'private-links.json を端末内のみに読み込みます。公開パックには含まれません。';

              const fileInput = document.createElement('input');
              fileInput.type = 'file';
              fileInput.accept = 'application/json,.json';
              fileInput.hidden = true;

              const loadBtn = document.createElement('button');
              loadBtn.type = 'button';
              loadBtn.className = 'btn btn-secondary pressable';
              loadBtn.textContent = 'private-links.json を選ぶ';
              loadBtn.addEventListener('click', () => fileInput.click());

              fileInput.addEventListener('change', async () => {
                const f = fileInput.files?.[0];
                if (!f) return;
                try {
                  const text = await f.text();
                  const parsed = JSON.parse(text);
                  const clean = sanitizePrivateLinksMap(parsed, getPackUnitIdSet(pack));
                  const count = Object.keys(clean).length;
                  if (count === 0) {
                    showToast('有効な https リンクが見つかりませんでした');
                    return;
                  }
                  await store.putSettings({ privateLinks: clean });
                  close('imported');
                  showToast(`個人リンクを${count}単元読み込みました`);
                  onRefresh();
                } catch {
                  showToast('JSONファイルの読み込みに失敗しました');
                }
              });

              privSec.append(privLbl, privNote, loadBtn, fileInput);
              if (privateCount > 0) {
                const clearPrivBtn = document.createElement('button');
                clearPrivBtn.type = 'button';
                clearPrivBtn.className = 'text-link-btn text-link-btn--danger pressable';
                clearPrivBtn.textContent = '個人リンクを消去';
                clearPrivBtn.addEventListener('click', async () => {
                  await store.putSettings({ privateLinks: {} });
                  close('cleared');
                  showToast('個人リンクを消去しました');
                  onRefresh();
                });
                privSec.appendChild(clearPrivBtn);
              }
              col.appendChild(privSec);

              return col;
            },
          });
        },
        { unset: setCount === 0 && privateCount === 0 }
      )
    );

    mainCol.appendChild(sec);
  }

  // =========================================================================
  // Group 4: 詳細 ▾ (closed <details> on mobile; open right column on >=1024px)
  // =========================================================================
  {
    const detailsEl = document.createElement('details');
    detailsEl.className = 'collapse-details settings-advanced-details';
    if (globalThis.matchMedia?.('(min-width: 1024px)')?.matches) {
      detailsEl.open = true;
    }

    const detailsSummary = document.createElement('summary');
    detailsSummary.className = 'collapse-summary settings-advanced-summary pressable';
    detailsSummary.textContent = '詳細';
    detailsEl.appendChild(detailsSummary);

    const card = document.createElement('div');
    card.className = 'settings-card';

    // 1. 試験名 ›
    const examTrack = (settings.tracks || []).find((tr) => tr.id === 'exam');
    const examNameValue =
      examTrack?.label || pack?.shortName || pack?.examName || t('settings.weeklyTargetPlaceholder');
    card.appendChild(
      createLinkRow(
        t('settings.examName'),
        examNameValue,
        () => {
          let dirty = false;
          openSheet({
            title: t('settings.examName'),
            onClose: () => {
              if (dirty) onRefresh();
            },
            content: () => {
              const col = document.createElement('div');
              col.className = 'sheet-actions-col';
              col.style.gap = '16px';
              const examNameInput = document.createElement('input');
              examNameInput.id = 'set-exam-name';
              examNameInput.type = 'text';
              examNameInput.className = 'text-input';
              examNameInput.placeholder =
                pack?.shortName || pack?.examName || t('settings.examNamePlaceholder');
              examNameInput.value = examTrack?.label || '';
              examNameInput.addEventListener('change', async () => {
                dirty = true;
                const latestTracks = store.snapshot().settings?.tracks || [];
                const tracks = latestTracks.map((tr) =>
                  tr.id === 'exam' ? { ...tr, label: examNameInput.value.trim() } : tr
                );
                await patchSettings({ tracks }, { refresh: false, toast: true });
              });
              col.appendChild(createFieldRow('set-exam-name', t('settings.examName'), examNameInput));
              return col;
            },
          });
        },
        { unset: !examTrack?.label }
      )
    );

    // 2. 週の目標 ›
    const wt = settings.weeklyTargetMin || {};
    const wtSum = ['exam', 'research', 'assignment'].reduce(
      (acc, k) => acc + (Number(wt[k]) > 0 ? Number(wt[k]) : 0),
      0
    );
    card.appendChild(
      createLinkRow(
        t('settings.weeklyTargetTitle'),
        wtSum > 0
          ? t('settings.weeklyTargetTotalSummary', { minutes: wtSum })
          : t('settings.weeklyTargetPlaceholder'),
        () => {
          let dirty = false;
          openSheet({
            title: t('settings.groupWeeklyTarget'),
            onClose: () => {
              if (dirty) onRefresh();
            },
            content: () => {
              const col = document.createElement('div');
              col.className = 'sheet-actions-col';
              col.style.gap = '16px';
              const curWt = store.snapshot().settings?.weeklyTargetMin || {};
              for (const trId of ['exam', 'research', 'assignment']) {
                const inp = document.createElement('input');
                inp.id = `set-wt-${trId}`;
                inp.type = 'number';
                inp.inputMode = 'numeric';
                inp.min = '0';
                inp.max = '10080';
                inp.className = 'text-input tabular';
                inp.placeholder = t('settings.weeklyTargetPlaceholder');
                inp.value = curWt[trId] != null ? String(curWt[trId]) : '';
                inp.addEventListener('change', async () => {
                  dirty = true;
                  const raw = inp.value.trim();
                  const val = raw === '' ? null : Math.max(0, Math.floor(parseInt(raw, 10) || 0));
                  const normalized = val && val > 0 ? val : null;
                  inp.value = normalized != null ? String(normalized) : '';
                  await patchNestedSetting('weeklyTargetMin', { [trId]: normalized }, { refresh: false, toast: true });
                });
                col.appendChild(
                  createFieldRow(`set-wt-${trId}`, resolveTrackLabel(trId, settings, pack), inp)
                );
              }
              const hint = document.createElement('p');
              hint.className = 't-footnote';
              hint.textContent = t('settings.weeklyTargetHint');
              col.appendChild(hint);
              return col;
            },
          });
        },
        { unset: wtSum === 0 }
      )
    );

    // 3. 1日の区切り (with note "4:00より前は前日として記録")
    const dayStartHour = settings.dayStartHour ?? 4;
    const hourSelect = document.createElement('select');
    hourSelect.id = 'set-day-start';
    hourSelect.className = 'text-input text-input--compact settings-select tabular';
    hourSelect.setAttribute('aria-label', t('settings.dayStartHour'));
    for (let h = 0; h <= 6; h += 1) {
      const opt = document.createElement('option');
      opt.value = String(h);
      opt.textContent = t('settings.dayStartHourOption', { hour: h });
      if (dayStartHour === h) opt.selected = true;
      hourSelect.appendChild(opt);
    }
    hourSelect.addEventListener('change', async () => {
      const v = Math.max(0, Math.min(6, parseInt(hourSelect.value, 10) || 0));
      await patchSettings({ dayStartHour: v }, { refresh: true, toast: true });
    });
    card.appendChild(
      createSettingRow(t('settings.dayStartHour'), hourSelect, {
        hint: `${dayStartHour}:00より前は前日として記録`,
      })
    );

    // 4. 放置判定 (staleMin)
    const sess = settings.session || { staleMin: 120, autoClockOnLandscape: true };
    const staleInput = document.createElement('input');
    staleInput.id = 'set-stale-min';
    staleInput.type = 'number';
    staleInput.inputMode = 'numeric';
    staleInput.min = '10';
    staleInput.max = '480';
    staleInput.className = 'text-input text-input--compact tabular';
    staleInput.setAttribute('aria-label', t('settings.staleMin'));
    staleInput.value = String(sess.staleMin ?? 120);
    staleInput.addEventListener('change', async () => {
      const v = Math.max(10, Math.floor(parseInt(staleInput.value, 10) || 120));
      staleInput.value = String(v);
      await patchNestedSetting('session', { staleMin: v }, { refresh: false, toast: true });
    });
    card.appendChild(createSettingRow(t('settings.staleMin'), staleInput));

    // 5. 横向きで時計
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
      switchBtn.classList.toggle('is-on', next);
      switchBtn.setAttribute('aria-checked', next ? 'true' : 'false');
      await patchNestedSetting('session', { autoClockOnLandscape: next }, { refresh: false });
    });
    card.appendChild(createSettingRow(t('settings.autoClock'), switchBtn));

    // 6. 画面を消さない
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
      awakeSwitchBtn.classList.toggle('is-on', next);
      awakeSwitchBtn.setAttribute('aria-checked', next ? 'true' : 'false');
      await patchNestedSetting('session', { keepScreenAwake: next }, { refresh: false });
    });
    card.appendChild(createSettingRow(t('settings.keepScreenAwake'), awakeSwitchBtn));

    // 7. コンテンツパック
    const packFileInput = document.createElement('input');
    packFileInput.type = 'file';
    packFileInput.accept = '.json,application/json';
    packFileInput.className = 'sr-only';
    packFileInput.setAttribute('aria-label', t('settings.packLoadBtn'));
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
    card.appendChild(
      createLinkRow(
        t('settings.groupContent'),
        pack ? `${pack.title} v${pack.version}` : '',
        () => {
          openSheet({
            title: t('settings.groupContent'),
            content: ({ close }) => {
              const col = document.createElement('div');
              col.className = 'sheet-actions-col';
              col.style.gap = '10px';
              if (pack) {
                const info = document.createElement('p');
                info.className = 't-footnote';
                info.textContent = `${pack.title} · v${pack.version} · ${pack.license}`;
                col.appendChild(info);
              }
              const loadBtn = document.createElement('button');
              loadBtn.type = 'button';
              loadBtn.className = 'btn btn-primary btn-lg pressable';
              loadBtn.textContent = t('settings.packLoadBtn');
              loadBtn.addEventListener('click', () => {
                close('load');
                packFileInput.value = '';
                packFileInput.click();
              });
              col.appendChild(loadBtn);
              if (isCustomPack) {
                const resetBtn = document.createElement('button');
                resetBtn.type = 'button';
                resetBtn.className = 'btn btn-secondary btn-lg pressable';
                resetBtn.textContent = t('settings.packResetBtn');
                resetBtn.addEventListener('click', async () => {
                  close('reset');
                  await store.putCustomPack(null);
                  showToast(t('settings.toastPackReset'));
                  if (onPackChanged) await onPackChanged(null);
                });
                col.appendChild(resetBtn);
              }
              return col;
            },
          });
        }
      )
    );
    card.appendChild(packFileInput);

    // 8. 保存のしくみ
    const persistStatus = store.getPersistenceStatus();
    const persistText =
      persistStatus === true
        ? t('settings.persistGranted')
        : persistStatus === false
          ? t('settings.persistStandard')
          : t('settings.persistUnsupported');
    const persistSpan = document.createElement('span');
    persistSpan.className = 't-subhead';
    persistSpan.textContent = persistText;
    card.appendChild(
      createSettingRow(t('settings.storageDetails'), persistSpan, {
        hint: !isStandaloneMode()
          ? `${t('today.homeScreenHint')}（進捗がある場合は先に「書き出す」でコピーし、ホーム画面追加後に「読み込む」で引き継いでください）`
          : 'Safariとホーム画面アプリはデータが別保存です。移行時は「書き出す」→「読み込む」（またはTQR1:コード）を使ってください。',
      })
    );

    // 9. バージョン
    const devMode = isDevMode();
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

    // 10. クイズ履歴を消す (if any)
    const activeQuizCount = (snap.quizAttempts || []).filter((a) => a && !a.deletedAt).length;
    if (activeQuizCount > 0) {
      const clearQuizRow = document.createElement('div');
      clearQuizRow.className = 'settings-field-row';
      const clearQuizBtn = document.createElement('button');
      clearQuizBtn.type = 'button';
      clearQuizBtn.className = 'text-link-btn text-link-btn--danger pressable';
      clearQuizBtn.textContent = `${t('quiz.settingsClearBtn')}（${activeQuizCount}件）`;
      clearQuizBtn.addEventListener('click', () => {
        openAlertDialog({
          title: t('quiz.settingsClearTitle'),
          body: t('quiz.settingsClearBody', { count: activeQuizCount }),
          confirmLabel: t('quiz.settingsClearConfirm'),
          tone: 'danger',
          onConfirm: async () => {
            await store.clearQuizAttempts();
            showToast(t('quiz.toastCleared'));
            onRefresh();
          },
        });
      });
      clearQuizRow.appendChild(clearQuizBtn);
      card.appendChild(clearQuizRow);
    }

    // 11. すべてのデータを消す
    const wipeWrap = document.createElement('div');
    wipeWrap.className = 'settings-field-row';
    const wipeBtn = document.createElement('button');
    wipeBtn.type = 'button';
    wipeBtn.className = 'btn btn-danger pressable';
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
        tone: 'danger',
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

    detailsEl.appendChild(card);
    detailCol.appendChild(detailsEl);

    if (devMode) {
      const swVersionEl = document.createElement('p');
      swVersionEl.className = 'settings-sw-version t-footnote tabular';
      swVersionEl.textContent = t('settings.swVersionInactive');
      detailCol.appendChild(swVersionEl);

      let disposed = false;
      cleanups.push(() => {
        disposed = true;
      });
      fetchSwVersion().then((version) => {
        if (disposed || !version) return;
        swVersionEl.textContent = t('settings.swVersion', { version });
      });
    }
  }

  layout.append(mainCol, detailCol);
  page.appendChild(layout);
  container.appendChild(page);
  return {
    destroy() {
      for (const fn of cleanups) fn();
    },
  };
}
