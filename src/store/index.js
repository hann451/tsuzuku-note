import { formatLocalISO } from '../domain/daykey.js';
import { t } from '../i18n/ja.js';
import {
  CURRENT_SCHEMA_VERSION,
  COLLECTIONS,
  mergeRecords,
  mergeSettings,
  migrateData,
} from './migrate.js';
import { createLocalAdapter, createDefaultSettings, USER_ID } from './adapters/local.js';

export const PRE_IMPORT_BACKUP_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function isPreImportBackupExpired(backup, nowMs = Date.now()) {
  if (!backup || typeof backup !== 'object') return true;
  const savedMs = Date.parse(backup.savedAt || '');
  if (!Number.isFinite(savedMs)) return true;
  return nowMs - savedMs > PRE_IMPORT_BACKUP_TTL_MS;
}

/**
 * Create a Store instance wrapping an adapter (Design 5-2).
 * All mutating/reading methods are async so cloud adapters can replace local.js later,
 * while snapshot() provides a single synchronous read for flicker-free initial render.
 */
export function createStore(adapter = createLocalAdapter()) {
  const listeners = new Set();

  function emit(change) {
    for (const fn of listeners) {
      try {
        fn(change);
      } catch (err) {
        console.error('Store listener error:', err);
      }
    }
  }

  function assertCollection(col) {
    if (!COLLECTIONS.includes(col)) {
      throw new Error(`Unknown collection: ${col}`);
    }
  }

  return {
    async init() {
      const res = await adapter.init();
      // Auto-prune expired pre-import backup on startup (P1-D, P2-7)
      if (adapter.readPreImportBackupSync && adapter.writePreImportBackupSync) {
        const existingBackup = adapter.readPreImportBackupSync();
        if (existingBackup && isPreImportBackupExpired(existingBackup)) {
          adapter.writePreImportBackupSync(null);
        }
      }
      return res;
    },

    getPersistenceStatus() {
      return adapter.getPersistenceStatus();
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    /**
     * Synchronous snapshot for initial first-paint rendering without layout flicker.
     */
    snapshot() {
      return {
        tasks: adapter.readCollectionSync('tasks'),
        sessions: adapter.readCollectionSync('sessions'),
        unitProgress: adapter.readCollectionSync('unitProgress'),
        dayLogs: adapter.readCollectionSync('dayLogs'),
        todos: adapter.readCollectionSync('todos'),
        quizAttempts: adapter.readCollectionSync('quizAttempts'),
        mockResults: adapter.readCollectionSync('mockResults'),
        settings: adapter.readSettingsSync(),
        meta: adapter.readMetaSync(),
        activeSession: adapter.readActiveSessionSync(),
        customPack: adapter.readCustomPackSync ? adapter.readCustomPackSync() : null,
      };
    },

    async list(col, { includeDeleted = false } = {}) {
      assertCollection(col);
      const records = adapter.readCollectionSync(col);
      if (includeDeleted) return records.slice();
      return records.filter((r) => r && !r.deletedAt);
    },

    async get(col, id, { includeDeleted = false } = {}) {
      assertCollection(col);
      const records = adapter.readCollectionSync(col);
      const found = records.find((r) => r && r.id === id) || null;
      if (!found) return null;
      if (!includeDeleted && found.deletedAt) return null;
      return found;
    },

    async put(col, record) {
      assertCollection(col);
      if (!record || !record.id) {
        throw new Error(`Record in ${col} must have an id`);
      }
      const nowIso = formatLocalISO(new Date());
      const records = adapter.readCollectionSync(col);
      const idx = records.findIndex((r) => r && r.id === record.id);
      const existing = idx >= 0 ? records[idx] : null;
      const existingActive = existing && !existing.deletedAt;
      const deviceIdFallback =
        col === 'todos' ? adapter.readMetaSync()?.deviceId ?? null : undefined;
      const { demo: incomingDemo, ...recordWithoutDemo } = record;
      const next = {
        userId: USER_ID,
        ...(col === 'todos' ? { deviceId: deviceIdFallback } : {}),
        ...recordWithoutDemo,
        ...(incomingDemo === true ? { demo: true } : {}),
        createdAt: record.createdAt || (existingActive ? existing.createdAt : nowIso) || nowIso,
        updatedAt: record.updatedAt || nowIso,
        deletedAt: record.deletedAt ?? null,
      };
      // Ensure updatedAt is bumped when caller did not explicitly pass a newer timestamp
      if (!record.updatedAt) {
        next.updatedAt = nowIso;
      }
      if (idx >= 0) {
        records[idx] = next;
      } else {
        records.push(next);
      }
      adapter.writeCollectionSync(col, records);
      emit({ type: 'put', col, record: next });
      return next;
    },

    async remove(col, id) {
      assertCollection(col);
      const records = adapter.readCollectionSync(col);
      const idx = records.findIndex((r) => r && r.id === id);
      if (idx < 0) return false;
      const nowIso = formatLocalISO(new Date());
      records[idx] = {
        ...records[idx],
        deletedAt: nowIso,
        updatedAt: nowIso,
      };
      adapter.writeCollectionSync(col, records);
      emit({ type: 'remove', col, id });
      return true;
    },

    async getSettings() {
      return adapter.readSettingsSync();
    },

    async putSettings(partialOrFull) {
      const prev = adapter.readSettingsSync();
      const next = {
        ...prev,
        ...partialOrFull,
        userId: USER_ID,
        updatedAt: formatLocalISO(new Date()),
      };
      adapter.writeSettingsSync(next);
      emit({ type: 'settings', settings: next });
      return next;
    },

    async getMeta() {
      return adapter.readMetaSync();
    },

    async putMeta(partial) {
      const prev = adapter.readMetaSync();
      const next = { ...prev, ...partial };
      adapter.writeMetaSync(next);
      emit({ type: 'meta', meta: next });
      return next;
    },

    getActiveSession() {
      return adapter.readActiveSessionSync();
    },

    async setActiveSession(sessionState) {
      adapter.writeActiveSessionSync(sessionState);
      emit({ type: 'activeSession', activeSession: sessionState });
      return sessionState;
    },

    async clearActiveSession() {
      adapter.writeActiveSessionSync(null);
      emit({ type: 'activeSession', activeSession: null });
    },

    getCustomPack() {
      return adapter.readCustomPackSync ? adapter.readCustomPackSync() : null;
    },

    async putCustomPack(pack) {
      if (adapter.writeCustomPackSync) {
        adapter.writeCustomPackSync(pack);
      }
      emit({ type: 'customPack', pack });
      return pack;
    },

    getPreImportBackup(nowMs = Date.now()) {
      if (!adapter.readPreImportBackupSync) return null;
      const backup = adapter.readPreImportBackupSync();
      if (!backup) return null;
      if (isPreImportBackupExpired(backup, nowMs)) {
        if (adapter.writePreImportBackupSync) {
          adapter.writePreImportBackupSync(null);
        }
        return null;
      }
      return backup;
    },

    async clearPreImportBackup() {
      if (adapter.writePreImportBackupSync) {
        adapter.writePreImportBackupSync(null);
      }
      emit({ type: 'clearPreImportBackup' });
    },

    async restorePreImportBackup(nowMs = Date.now()) {
      if (!adapter.readPreImportBackupSync) return null;
      if (adapter.readActiveSessionSync()) {
        throw new Error('計測中のセッションがあるため取り消せません');
      }
      const backup = this.getPreImportBackup(nowMs);
      if (!backup || typeof backup !== 'object') {
        return null;
      }
      for (const col of COLLECTIONS) {
        adapter.writeCollectionSync(col, Array.isArray(backup[col]) ? backup[col] : []);
      }
      if (backup.settings) {
        adapter.writeSettingsSync(backup.settings);
      }
      if (backup.meta) {
        adapter.writeMetaSync(backup.meta);
      }
      if (adapter.writeCustomPackSync) {
        adapter.writeCustomPackSync(backup.customPack ?? null);
      }
      adapter.writeActiveSessionSync(null);
      if (adapter.writePreImportBackupSync) {
        adapter.writePreImportBackupSync(null);
      }
      emit({ type: 'restorePreImportBackup', backup });
      return backup;
    },

    async clearQuizAttempts() {
      adapter.writeCollectionSync('quizAttempts', []);
      emit({ type: 'clearQuizAttempts' });
    },

    async clearAllData({ keepSettings = true, keepCustomPack = true } = {}) {
      adapter.clearAllDataSync();
      if (!keepSettings) {
        adapter.writeSettingsSync(createDefaultSettings());
      }
      if (!keepCustomPack && adapter.writeCustomPackSync) {
        adapter.writeCustomPackSync(null);
      }
      emit({ type: 'clear' });
    },

    async markExported(exportedAt = formatLocalISO(new Date())) {
      const settings = adapter.readSettingsSync();
      adapter.writeSettingsSync({ ...settings, lastExportAt: exportedAt });
      // Drop older 1-gen preImportBackup once the user successfully exports a fresh backup (P1-D, P2-7)
      if (adapter.writePreImportBackupSync && adapter.readPreImportBackupSync?.()) {
        adapter.writePreImportBackupSync(null);
      }
      emit({ type: 'export', exportedAt });
      return exportedAt;
    },

    async exportAll() {
      const meta = adapter.readMetaSync();
      const exportedAt = formatLocalISO(new Date());
      const customPack = adapter.readCustomPackSync ? adapter.readCustomPackSync() : null;
      return {
        meta: {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          userId: USER_ID,
          deviceId: meta.deviceId,
          exportedAt,
          app: {
            name: t('app.name'),
            version: t('app.version'),
          },
        },
        tasks: adapter.readCollectionSync('tasks'),
        sessions: adapter.readCollectionSync('sessions'),
        unitProgress: adapter.readCollectionSync('unitProgress'),
        dayLogs: adapter.readCollectionSync('dayLogs'),
        todos: adapter.readCollectionSync('todos'),
        quizAttempts: adapter.readCollectionSync('quizAttempts'),
        mockResults: adapter.readCollectionSync('mockResults'),
        settings: adapter.readSettingsSync(),
        ...(customPack ? { customPack } : {}),
      };
    },

    async importAll(rawFile, mode = 'merge') {
      if (mode !== 'merge' && mode !== 'replace') {
        throw new Error(`Invalid import mode: ${mode}`);
      }
      if (mode === 'replace' && adapter.readActiveSessionSync()) {
        throw new Error('計測中のセッションがあるため置き換えできません');
      }
      const migrated = migrateData(rawFile);
      const report = {
        mode,
        collections: {},
      };

      // Save 1-generation pre-import backup before mutating any data (P0-1, P2-7: clear previous first to free space)
      if (adapter.writePreImportBackupSync) {
        adapter.writePreImportBackupSync(null);
        const preBackup = {
          savedAt: formatLocalISO(new Date()),
          mode,
          meta: adapter.readMetaSync(),
          settings: adapter.readSettingsSync(),
          customPack: adapter.readCustomPackSync ? adapter.readCustomPackSync() : null,
        };
        for (const col of COLLECTIONS) {
          preBackup[col] = adapter.readCollectionSync(col);
        }
        try {
          adapter.writePreImportBackupSync(preBackup);
        } catch (backupErr) {
          // If storage is nearly full, don't block the import itself on the optional undo snapshot
          adapter.writePreImportBackupSync(null);
          console.warn('Skipped preImportBackup due to storage limit:', backupErr);
        }
      }

      // Always exit demo mode and strip demo-seeded records before importing real data
      const prevMeta = adapter.readMetaSync();
      adapter.writeMetaSync({ ...prevMeta, demoMode: false, demoCleared: true });

      if (mode === 'replace') {
        for (const col of COLLECTIONS) {
          adapter.writeCollectionSync(col, migrated[col]);
          report.collections[col] = {
            added: migrated[col].length,
            updated: 0,
            kept: 0,
            total: migrated[col].length,
          };
        }
        if (migrated.settings) {
          adapter.writeSettingsSync({
            ...createDefaultSettings(),
            ...migrated.settings,
            userId: USER_ID,
          });
        }
        if (adapter.writeCustomPackSync) {
          adapter.writeCustomPackSync(migrated.customPack ?? null);
        }
        adapter.writeActiveSessionSync(null);
      } else {
        for (const col of COLLECTIONS) {
          const existing = adapter
            .readCollectionSync(col)
            .filter((r) => r && ((r.demo !== true && r.demoTrial !== true) || Boolean(r.deletedAt)));
          const { records, stats } = mergeRecords(existing, migrated[col]);
          adapter.writeCollectionSync(col, records);
          report.collections[col] = { ...stats, total: records.length };
        }
        if (migrated.settings) {
          const existingSettings = adapter.readSettingsSync();
          adapter.writeSettingsSync(mergeSettings(existingSettings, migrated.settings));
        }
        if (migrated.customPack && adapter.writeCustomPackSync) {
          adapter.writeCustomPackSync(migrated.customPack);
        }
      }

      emit({ type: 'import', mode, report });
      return report;
    },
  };
}

export const store = createStore();
