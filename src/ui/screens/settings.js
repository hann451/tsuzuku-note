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
import { getPackUnitIdSet, sanitizePrivateLinksMap } from '../../domain/quiz.js';
import { t } from '../../i18n/ja.js';
import { isDevMode } from '../../router.js';
import { createIcon } from '../icon.js';
import { openQuizImportSheet } from '../components/quiz-import.js';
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

function createLinkRow(labelText, valueText, onOpen, { unset = false } = {}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'settings-row settings-row--link pressable';

  const lbl = document.createElement('span');
  lbl.className = 'settings-row-label';
  lbl.textContent = labelText;
  btn.appendChild(lbl);

  if (valueText) {
    const val = document.createElement('span');
    val.className = `settings-row-value tabular${unset ? ' is-unset' : ''}`;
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

function formatSyncTimestamp(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day} ${formatTimeHHMM(d)}`;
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
 * Render Settings & Data Import/Export tab (Design 1-7, 4-2, UX §11).
 * Progressive disclosure: compact summary rows that open sheets for editing.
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

  // 1. 学習 (Learning: Exam name, Exam date, Min line, Weekly targets — UX §11 #1)
  {
    const { sec, card } = createGroup(t('settings.groupLearning'));
    const examTrack = (settings.tracks || []).find((tr) => tr.id === 'exam');
    const examNameValue =
      examTrack?.label || pack?.shortName || pack?.examName || t('settings.weeklyTargetPlaceholder');

    // Exam Name ›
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

    // Exam Date ›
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

    // Min Line ›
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

    // Weekly Target ›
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
                  await patchNestedSetting(
                    'weeklyTargetMin',
                    { [trId]: normalized },
                    { refresh: false, toast: true }
                  );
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

    page.appendChild(sec);
  }

  // 1.5 WebClass連携 (Deadline auto-sync via tailnet HTTPS JSON)
  {
    const { sec, card } = createGroup(t('settings.groupDeadlineSync'));
    const syncUrl = normalizeSyncUrl(settings.deadlineSync?.url);
    const syncHost = extractUrlHostname(syncUrl);
    const syncMeta = meta?.deadlineSync || null;
    const executeSyncNow = () =>
      onSyncNow ? onSyncNow() : runDeadlineSync({ store, reason: 'manual' });

    // Row 1: 同期URL ›
    card.appendChild(
      createLinkRow(
        t('settings.deadlineSyncUrl'),
        syncHost || t('settings.weeklyTargetPlaceholder'),
        () => {
          let dirty = false;
          let savedUrl = normalizeSyncUrl(store.snapshot().settings?.deadlineSync?.url);
          let needsSyncOnClose = false;
          let syncedViaSubmit = false;
          openSheet({
            title: t('settings.deadlineSyncUrl'),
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
                  await patchNestedSetting(
                    'deadlineSync',
                    { url: safeUrl },
                    { refresh: false, toast: false }
                  );
                }
                return { ok: true, cleared: false, changed, url: safeUrl };
              }

              urlInput.addEventListener('change', () => {
                saveUrlValue(urlInput.value);
              });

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
              return form;
            },
          });
        },
        { unset: !syncHost }
      )
    );

    // Row 2: 今すぐ同期
    const syncNowWrap = document.createElement('div');
    syncNowWrap.className = 'settings-field-row';
    const syncNowBtn = document.createElement('button');
    syncNowBtn.type = 'button';
    syncNowBtn.className = 'btn btn-secondary btn-lg pressable';
    syncNowBtn.textContent = t('settings.deadlineSyncNow');
    syncNowBtn.disabled = !syncUrl;
    let syncingNow = false;
    syncNowBtn.addEventListener('click', async () => {
      if (syncingNow || !syncUrl) return;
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
        onRefresh();
      }
    });
    syncNowWrap.appendChild(syncNowBtn);
    card.appendChild(syncNowWrap);

    // Row 3: 最終同期
    const statusBox = document.createElement('div');
    statusBox.className = 'settings-sync-status';

    const mainStatus = document.createElement('span');
    mainStatus.className = 't-subhead tabular';

    const attemptTs = formatSyncTimestamp(syncMeta?.lastAttemptAt);
    if (!attemptTs) {
      mainStatus.textContent = t('settings.deadlineSyncNever');
      mainStatus.style.color = 'var(--ink-3)';
      statusBox.appendChild(mainStatus);
    } else if (syncMeta.lastResult === 'ok') {
      mainStatus.textContent = `${attemptTs} ${t('settings.deadlineSyncOk')}`;
      statusBox.appendChild(mainStatus);
    } else if (syncMeta.lastResult === 'auth_expired') {
      mainStatus.textContent = `${attemptTs} ${t('settings.deadlineSyncAuthExpiredShort')}`;
      mainStatus.classList.add('settings-sync-warn');
      statusBox.appendChild(mainStatus);
    } else {
      const failReason = formatSyncFailReason(syncMeta.lastResult, syncMeta.lastHttpStatus);
      mainStatus.textContent = `${attemptTs} ${t('settings.deadlineSyncFailPrefix', { reason: failReason })}`;
      mainStatus.classList.add('settings-sync-warn');
      statusBox.appendChild(mainStatus);

      const prevSuccessTs = formatSyncTimestamp(syncMeta.lastSuccessAt);
      if (prevSuccessTs) {
        const showingEl = document.createElement('span');
        showingEl.className = 't-footnote tabular';
        showingEl.textContent = t('settings.deadlineSyncShowingData', { date: prevSuccessTs });
        statusBox.appendChild(showingEl);
      }
    }

    card.appendChild(createSettingRow(t('settings.deadlineSyncLast'), statusBox));

    if (syncMeta?.lastAuthStatus && syncMeta.lastAuthStatus !== 'ok') {
      const authWarn = document.createElement('p');
      authWarn.className = 'settings-card-footnote t-footnote settings-sync-warn';
      authWarn.textContent = t('settings.deadlineSyncAuthExpired');
      card.appendChild(authWarn);
    }

    if (isSyncPayloadStale(syncMeta)) {
      const staleWarn = document.createElement('p');
      staleWarn.className = 'settings-card-footnote t-footnote';
      staleWarn.textContent = t('settings.deadlineSyncDataStale');
      card.appendChild(staleWarn);
    }

    page.appendChild(sec);
  }

  // 2. セッション (Session: 2 inline switches + compact staleMin + compact dayStartHour — UX §11 #2)
  {
    const { sec, card } = createGroup(t('settings.groupSession'));
    const sess = settings.session || { staleMin: 120, autoClockOnLandscape: true };

    // Switch for autoClockOnLandscape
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

    // Switch for keepScreenAwake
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

    // Compact staleMin input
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

    // Compact dayStartHour select (0:00..6:00)
    const hourSelect = document.createElement('select');
    hourSelect.id = 'set-day-start';
    hourSelect.className = 'text-input text-input--compact settings-select tabular';
    hourSelect.setAttribute('aria-label', t('settings.dayStartHour'));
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
    card.appendChild(createSettingRow(t('settings.dayStartHour'), hourSelect));

    page.appendChild(sec);
  }

  // 3. 表示 (Display: Theme segmented control — UX §11 #3)
  {
    const { sec, card } = createGroup(t('settings.groupDisplay'));
    const segWrap = document.createElement('div');
    segWrap.className = 'settings-field-row';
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
    segWrap.appendChild(seg.el);
    card.appendChild(segWrap);
    page.appendChild(sec);
  }

  // 4. データ (Data Export/Import, Last export, Import ›, Undo, Storage details — UX §11 #4)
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

    // Hidden file input for import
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

    function openImportOptionsSheet() {
      openSheet({
        title: t('settings.importOpen'),
        content: ({ close }) => {
          const col = document.createElement('div');
          col.className = 'sheet-actions-col';
          col.style.gap = '10px';

          const fileBtn = document.createElement('button');
          fileBtn.type = 'button';
          fileBtn.className = 'btn btn-primary btn-lg pressable';
          fileBtn.textContent = t('settings.importBtn');
          fileBtn.addEventListener('click', () => {
            close('file');
            importFileInput.value = '';
            importFileInput.click();
          });

          const pasteBtn = document.createElement('button');
          pasteBtn.type = 'button';
          pasteBtn.className = 'btn btn-secondary btn-lg pressable';
          pasteBtn.textContent = t('settings.importPasteBtn');
          pasteBtn.addEventListener('click', () => {
            close('paste');
            openPasteImportSheet();
          });

          col.append(fileBtn, pasteBtn);
          return col;
        },
      });
    }

    // Unexported warning (only when applicable)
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

    // [書き出す] primary full-width
    const exportWrap = document.createElement('div');
    exportWrap.className = 'settings-export-wrap';
    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'btn btn-primary btn-lg pressable';
    exportBtn.textContent = t('settings.exportBtn');
    exportBtn.addEventListener('click', handleExportClick);
    exportWrap.append(exportBtn, importFileInput);
    card.appendChild(exportWrap);

    // 最終書き出し日
    const lastExpVal = document.createElement('span');
    lastExpVal.className = 't-subhead tabular';
    lastExpVal.textContent = formatExportTimestamp(settings.lastExportAt);
    card.appendChild(createSettingRow(t('settings.lastExportLabel'), lastExpVal));

    // 読み込む › (opens sheet with File & Paste options)
    card.appendChild(createLinkRow(t('settings.importOpen'), '', openImportOptionsSheet));

    // クイズ結果を取り込む › (TQR1: clipboard transfer code)
    const activeQuizCount = (snap.quizAttempts || []).filter((a) => a && !a.deletedAt).length;
    card.appendChild(
      createLinkRow(
        t('quiz.settingsImportRow'),
        activeQuizCount > 0 ? t('quiz.settingsImportCount', { count: activeQuizCount }) : '',
        () => openQuizImportSheet({ store, pack, onImported: () => onRefresh() })
      )
    );

    if (activeQuizCount > 0) {
      const clearQuizRow = document.createElement('div');
      clearQuizRow.className = 'settings-field-row';
      const clearQuizBtn = document.createElement('button');
      clearQuizBtn.type = 'button';
      clearQuizBtn.className = 'btn btn-ghost pressable';
      clearQuizBtn.textContent = t('quiz.settingsClearBtn');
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

    // Pre-import undo row (when applicable)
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

    // <details> 保存のしくみ: persistence status + home screen guidance (UX §11 #4, Swarm guard #1)
    const storageDetails = document.createElement('details');
    storageDetails.className = 'collapse-details settings-details';
    const storageSummary = document.createElement('summary');
    storageSummary.className = 'collapse-summary pressable';
    storageSummary.textContent = t('settings.storageDetails');
    storageDetails.appendChild(storageSummary);

    const detailsBody = document.createElement('div');
    detailsBody.className = 'settings-details-body';

    const persistRow = document.createElement('div');
    persistRow.className = 'settings-details-row';
    const persistLbl = document.createElement('span');
    persistLbl.className = 't-subhead';
    persistLbl.textContent = t('settings.persistLabel');
    const persistStatus = store.getPersistenceStatus();
    const persistVal = document.createElement('span');
    persistVal.className = 't-subhead';
    persistVal.style.color = 'var(--ink)';
    if (persistStatus === true) persistVal.textContent = t('settings.persistGranted');
    else if (persistStatus === false) persistVal.textContent = t('settings.persistStandard');
    else persistVal.textContent = t('settings.persistUnsupported');
    persistRow.append(persistLbl, persistVal);
    detailsBody.appendChild(persistRow);

    if (!isStandaloneMode()) {
      const hintRow = document.createElement('p');
      hintRow.className = 't-footnote';
      hintRow.textContent = t('today.homeScreenHint');
      detailsBody.appendChild(hintRow);
    }

    storageDetails.appendChild(detailsBody);
    card.appendChild(storageDetails);

    page.appendChild(sec);
  }

  // 5. リンク先 (Links: single summary row opening sheet with 3 fields — UX §11 #5)
  {
    const { sec, card } = createGroup(t('settings.groupLinks'));
    const links = settings.links || {};
    const setCount = ['quizBase', 'guideBase', 'obsidianVault'].filter((k) => Boolean(links[k])).length;

    card.appendChild(
      createLinkRow(
        t('settings.groupLinks'),
        t('settings.linksSummary', { set: setCount, total: 3 }),
        () => {
          let dirty = false;
          openSheet({
            title: t('settings.groupLinks'),
            onClose: () => {
              if (dirty) onRefresh();
            },
            content: () => {
              const col = document.createElement('div');
              col.className = 'sheet-actions-col';
              col.style.gap = '16px';

              const curLinks = store.snapshot().settings?.links || {};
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
                  hint: packDefaultGuide
                    ? t('settings.linkDefaultValue', { url: packDefaultGuide })
                    : null,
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
                    const safeUrl = sanitizeAllowedHref(raw);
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
                  const val = raw || null;
                  await patchNestedSetting('links', { [f.key]: val }, { refresh: false, toast: true });
                });
                col.appendChild(createFieldRow(f.id, f.label, inp, { hint: f.hint }));
              }

              const linksHint = document.createElement('p');
              linksHint.className = 't-footnote';
              linksHint.textContent = t('settings.linksDefaultHint');
              col.appendChild(linksHint);

              return col;
            },
          });
        },
        { unset: setCount === 0 }
      )
    );

    // Personal layer: private-links.json import (big3 §3-4 #5, stored locally only, never committed)
    const privateLinksMap = settings.privateLinks || {};
    const privateCount = Object.keys(privateLinksMap).length;
    card.appendChild(
      createLinkRow(
        '個人リンク（解説書など）',
        privateCount > 0 ? `${privateCount}単元登録済み` : '未登録',
        () => {
          openSheet({
            title: '個人リンクの読み込み',
            content: ({ close }) => {
              const col = document.createElement('div');
              col.className = 'sheet-actions-col';
              col.style.gap = '12px';

              const note = document.createElement('p');
              note.className = 't-footnote';
              note.textContent =
                'private-links.json（単元IDごとの解説書・動画URL）を端末内のみに読み込みます。公開パックには含まれません。';

              const fileInput = document.createElement('input');
              fileInput.type = 'file';
              fileInput.accept = 'application/json,.json';
              fileInput.hidden = true;

              const loadBtn = document.createElement('button');
              loadBtn.type = 'button';
              loadBtn.className = 'btn btn-primary pressable';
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

              col.append(note, loadBtn, fileInput);
              if (privateCount > 0) {
                const clearBtn = document.createElement('button');
                clearBtn.type = 'button';
                clearBtn.className = 'btn btn-danger pressable';
                clearBtn.textContent = '個人リンクを消去';
                clearBtn.addEventListener('click', async () => {
                  await store.putSettings({ privateLinks: {} });
                  close('cleared');
                  showToast('個人リンクを消去しました');
                  onRefresh();
                });
                col.appendChild(clearBtn);
              }
              return col;
            },
          });
        },
        { unset: privateCount === 0 }
      )
    );

    page.appendChild(sec);
  }

  // 6. コンテンツ (Content Pack: title, combined version · license, import › — UX §11 #6)
  {
    const { sec, card } = createGroup(t('settings.groupContent'));

    if (pack) {
      const titleVal = document.createElement('span');
      titleVal.className = 't-subhead';
      titleVal.textContent = pack.title;
      card.appendChild(createSettingRow(t('settings.packTitleLabel'), titleVal));

      const verLicVal = document.createElement('span');
      verLicVal.className = 't-subhead tabular';
      verLicVal.textContent = `v${pack.version} · ${pack.license}`;
      card.appendChild(createSettingRow(t('settings.packVersionLabel'), verLicVal));
    }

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
      createLinkRow(t('settings.importOpen'), '', () => {
        if (!isCustomPack) {
          packFileInput.value = '';
          packFileInput.click();
          return;
        }
        openSheet({
          title: t('settings.groupContent'),
          content: ({ close }) => {
            const col = document.createElement('div');
            col.className = 'sheet-actions-col';
            col.style.gap = '10px';

            const loadBtn = document.createElement('button');
            loadBtn.type = 'button';
            loadBtn.className = 'btn btn-primary btn-lg pressable';
            loadBtn.textContent = t('settings.packLoadBtn');
            loadBtn.addEventListener('click', () => {
              close('load');
              packFileInput.value = '';
              packFileInput.click();
            });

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

            col.append(loadBtn, resetBtn);
            return col;
          },
        });
      })
    );
    card.appendChild(packFileInput);

    page.appendChild(sec);
  }

  // 7. このアプリについて (About — UX §11 #7)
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

  // 8. 危険な操作 (Danger Wipe — UX §11 #8)
  {
    const { sec, card } = createGroup(t('settings.groupDanger'));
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
