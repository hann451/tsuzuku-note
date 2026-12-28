import { formatLocalISO, getDayKey } from './daykey.js';
import { normalizeAndPersistUnitPassStates } from './quizBridge.js';
import { t } from '../i18n/ja.js';
import { CURRENT_SCHEMA_VERSION } from '../store/migrate.js';
import { USER_ID } from '../store/adapters/local.js';

/**
 * Validate an imported JSON backup file before passing to store.importAll.
 * Requires meta.app.name === 'つづくノート', valid schemaVersion <= CURRENT_SCHEMA_VERSION,
 * and at least one collection array (P0-1).
 */
export function validateExportPayload(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('JSONデータの形式が正しくありません');
  }
  const meta = data.meta;
  if (!meta || typeof meta !== 'object') {
    throw new Error('つづくノートのバックアップ形式ではありません（meta が見つかりません）');
  }
  if (meta.app?.name !== t('app.name')) {
    throw new Error(`つづくノートのバックアップファイルではありません`);
  }
  if (
    typeof meta.schemaVersion !== 'number' ||
    !Number.isInteger(meta.schemaVersion) ||
    meta.schemaVersion < 1
  ) {
    throw new Error('バックアップの形式バージョン（schemaVersion）が不正です');
  }
  if (meta.schemaVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `新しい版のアプリ（v${meta.schemaVersion}）で書き出されたファイルのため読み込めません`
    );
  }
  const hasAnyCollection =
    Array.isArray(data.tasks) ||
    Array.isArray(data.sessions) ||
    Array.isArray(data.unitProgress) ||
    Array.isArray(data.dayLogs) ||
    Array.isArray(data.todos) ||
    Array.isArray(data.quizAttempts) ||
    Array.isArray(data.mockResults);
  if (!hasAnyCollection) {
    throw new Error('バックアップ対象のデータが見つかりません');
  }
  return data;
}

/**
 * Summarize active (non-deleted, non-demo, non-demoTrial) record counts for a backup or store snapshot.
 */
export function summarizePayloadCounts(data) {
  const countActive = (arr) =>
    Array.isArray(arr)
      ? arr.filter((r) => r && !r.deletedAt && r.demo !== true && r.demoTrial !== true).length
      : 0;
  const tasks = countActive(data?.tasks);
  const todos = countActive(data?.todos);
  const sessions = countActive(data?.sessions);
  const unitProgress = countActive(data?.unitProgress);
  return {
    exportedAt: data?.meta?.exportedAt || null,
    tasks,
    todos,
    sessions,
    unitProgress,
    total: tasks + todos + sessions + unitProgress,
    hasCustomPack: Boolean(data?.customPack),
  };
}

/**
 * Summarize active records created or updated strictly after a given ISO timestamp
 * (used to warn the user what will be lost if they undo a previous import, P1-D).
 */
export function summarizePostImportChanges(snapshot, savedAtIso) {
  const savedMs = Date.parse(savedAtIso || '');
  const hasValidCutoff = Number.isFinite(savedMs);

  const countModifiedAfter = (arr) => {
    if (!Array.isArray(arr)) return 0;
    let count = 0;
    for (const r of arr) {
      if (!r || r.deletedAt || r.demo === true) continue;
      if (!hasValidCutoff) {
        count += 1;
        continue;
      }
      const ts = Date.parse(r.updatedAt || r.createdAt || '');
      if (Number.isFinite(ts) && ts > savedMs) {
        count += 1;
      }
    }
    return count;
  };

  const tasks = countModifiedAfter(snapshot?.tasks);
  const todos = countModifiedAfter(snapshot?.todos);
  const sessions = countModifiedAfter(snapshot?.sessions);
  const unitProgress = countModifiedAfter(snapshot?.unitProgress);
  return {
    tasks,
    todos,
    sessions,
    unitProgress,
    total: tasks + todos + sessions + unitProgress,
  };
}

/**
 * Build default backup filename using local dayKey (never toISOString().slice(0,10)).
 */
export function buildBackupFilename(now = new Date(), dayStartHour = 4) {
  const dayKey = getDayKey(now, dayStartHour);
  return `tsuzuku-note-backup-${dayKey}.json`;
}

/**
 * Build export JSON payload synchronously from a store snapshot.
 */
export function buildExportPayload(snap, exportedAt = formatLocalISO(new Date())) {
  const customPack = snap?.customPack || null;
  return {
    meta: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      userId: USER_ID,
      deviceId: snap?.meta?.deviceId || null,
      exportedAt,
      app: {
        name: t('app.name'),
        version: t('app.version'),
      },
    },
    tasks: Array.isArray(snap?.tasks) ? snap.tasks : [],
    sessions: Array.isArray(snap?.sessions) ? snap.sessions : [],
    unitProgress: Array.isArray(snap?.unitProgress) ? snap.unitProgress : [],
    dayLogs: Array.isArray(snap?.dayLogs) ? snap.dayLogs : [],
    todos: Array.isArray(snap?.todos) ? snap.todos : [],
    quizAttempts: Array.isArray(snap?.quizAttempts) ? snap.quizAttempts : [],
    mockResults: Array.isArray(snap?.mockResults) ? snap.mockResults : [],
    settings: snap?.settings || {},
    ...(customPack ? { customPack } : {}),
  };
}

/**
 * Pre-generate export File object + JSON text ahead of a click event
 * so iOS Safari can call navigator.share({ files }) synchronously in the tap handler.
 */
export function prepareExportPackage(store, now = new Date()) {
  const snap = store.snapshot();
  const exportedAt = formatLocalISO(now);
  const payload = buildExportPayload(snap, exportedAt);
  const json = JSON.stringify(payload, null, 2);
  const filename = buildBackupFilename(now, payload.settings?.dayStartHour ?? 4);

  let file = null;
  if (typeof globalThis.File === 'function') {
    try {
      file = new File([json], filename, { type: 'application/json' });
    } catch {
      file = null;
    }
  }

  let canShareFile = false;
  if (file && typeof globalThis.navigator?.canShare === 'function') {
    try {
      canShareFile = Boolean(navigator.canShare({ files: [file] }));
    } catch {
      canShareFile = false;
    }
  }

  return { payload, exportedAt, json, filename, file, canShareFile };
}

async function copyJsonToClipboard(json) {
  if (globalThis.navigator?.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(json);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const ta = document.createElement('textarea');
      ta.value = json;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }
  return false;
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

function triggerBlobDownload(json, filename) {
  if (typeof document === 'undefined' || typeof URL?.createObjectURL !== 'function') {
    return false;
  }
  try {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

async function runFallbackExport(store, pkg) {
  // On non-iOS browsers, trigger file download; on all browsers copy JSON as fallback
  const downloaded = !isIOSBrowser() ? triggerBlobDownload(pkg.json, pkg.filename) : false;
  const copied = await copyJsonToClipboard(pkg.json);

  // Only mark exported when a file download actually happened (P1-3: clipboard copy alone does NOT clear warning)
  if (downloaded) {
    await store.markExported(pkg.exportedAt);
    return { method: 'download', filename: pkg.filename, downloaded: true, copied };
  }
  if (copied) {
    return { method: 'clipboard', filename: pkg.filename, downloaded: false, copied: true };
  }
  return { method: 'failed', filename: pkg.filename, downloaded: false, copied: false };
}

/**
 * Execute export from a pre-prepared package.
 * IMPORTANT: When navigator.canShare({ files }) is true, navigator.share({ files })
 * is invoked SYNCHRONOUSLY before any await so iOS Safari preserves user activation.
 * AbortError (user dismissed share sheet) returns { method: 'cancelled' } silently.
 */
export function runPreparedExport(store, preparedPkg) {
  const pkg = preparedPkg || prepareExportPackage(store);

  if (pkg.file && pkg.canShareFile && typeof globalThis.navigator?.share === 'function') {
    let sharePromise;
    try {
      sharePromise = navigator.share({ files: [pkg.file], title: pkg.filename });
    } catch (err) {
      if (err?.name === 'AbortError') {
        return Promise.resolve({ method: 'cancelled', filename: pkg.filename });
      }
      return runFallbackExport(store, pkg);
    }

    return sharePromise.then(
      async () => {
        await store.markExported(pkg.exportedAt);
        return { method: 'share', filename: pkg.filename };
      },
      async (err) => {
        if (err?.name === 'AbortError') {
          return { method: 'cancelled', filename: pkg.filename };
        }
        return runFallbackExport(store, pkg);
      }
    );
  }

  return runFallbackExport(store, pkg);
}

/**
 * Convenience export helper (prepares and runs synchronously up to navigator.share).
 */
export function triggerExportDownload(store, preparedPkg = null) {
  return runPreparedExport(store, preparedPkg);
}

/**
 * Parse a File / string and import into store using 'merge' or 'replace'.
 * Automatically runs normalizeUnitPassStates after import (0-4).
 */
export async function importBackupText(store, jsonText, mode = 'merge', options = {}) {
  const parsed = JSON.parse(jsonText);
  validateExportPayload(parsed);
  const report = await store.importAll(parsed, mode);
  const normPack = options.pack ?? store.getCustomPack() ?? null;
  const settings = await store.getSettings();
  const normalization = await normalizeAndPersistUnitPassStates(store, normPack, {
    todayKey: options.todayKey || null,
    dayStartHour: options.dayStartHour ?? settings?.dayStartHour ?? 4,
    now: options.now || new Date(),
  });
  return { ...report, normalization };
}
