import { createId } from '../../domain/id.js';
import { formatLocalISO } from '../../domain/daykey.js';
import { CURRENT_SCHEMA_VERSION, COLLECTIONS, convertLegacyOfficialMocks, mergeRecords } from '../migrate.js';

export const USER_ID = 'local';
export const KEY_PREFIX = `sp:v1:${USER_ID}`;

export function keyFor(collection) {
  return `${KEY_PREFIX}:${collection}`;
}

export function createDefaultSettings() {
  return {
    userId: USER_ID,
    tracks: [
      { id: 'exam', kind: 'exam', label: '', shape: 'square', packId: 'fe-sample' },
      { id: 'research', kind: 'research', label: '', shape: 'circle' },
      { id: 'assignment', kind: 'assignment', label: '', shape: 'triangle' },
    ],
    slotQuota: { assignment: 2, exam: 2, research: 1 },
    weeklyTargetMin: { exam: null, research: null, assignment: null },
    examDate: null,
    minLine: { label: null, minutes: 5, url: null },
    links: { quizBase: null, guideBase: null, obsidianVault: null },
    deadlineSync: { url: null },
    session: { staleMin: 120, autoClockOnLandscape: true, keepScreenAwake: false },
    dayStartHour: 4,
    theme: 'system',
    contentPacks: [{ packId: 'fe-sample', src: './content/packs/fe-sample.json' }],
    lastExportAt: null,
    updatedAt: formatLocalISO(new Date()),
  };
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

/**
 * LocalStorage adapter for Store (MVP).
 * Accepts an optional `storage` override for deterministic unit testing in Node.
 */
export function createLocalAdapter({ storage = null, navigatorObj = null } = {}) {
  const backing = storage || globalThis.localStorage || createMemoryStorage();
  const nav = navigatorObj || globalThis.navigator || null;

  let persisted = null;

  function readJSON(name, fallback) {
    try {
      const raw = backing.getItem(keyFor(name));
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function isQuotaExceededError(err) {
    if (!err) return false;
    return (
      err.name === 'QuotaExceededError' ||
      err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      err.code === 22 ||
      err.code === 1014
    );
  }

  function writeJSON(name, value) {
    const serialized = JSON.stringify(value);
    try {
      backing.setItem(keyFor(name), serialized);
    } catch (err) {
      // P2-7: When storage is full, drop disposable preImportBackup and retry once
      if (
        name !== 'preImportBackup' &&
        isQuotaExceededError(err) &&
        backing.getItem(keyFor('preImportBackup')) != null
      ) {
        removeKey('preImportBackup');
        backing.setItem(keyFor(name), serialized);
        return;
      }
      throw err;
    }
  }

  function removeKey(name) {
    backing.removeItem(keyFor(name));
  }

  function ensureMeta() {
    let meta = readJSON('meta', null);
    if (!meta || typeof meta !== 'object') {
      meta = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        userId: USER_ID,
        deviceId: createId('d'),
        demoMode: false,
        demoCleared: false,
        createdAt: formatLocalISO(new Date()),
      };
      writeJSON('meta', meta);
    } else if ((meta.schemaVersion ?? 1) < CURRENT_SCHEMA_VERSION) {
      if (Array.isArray(meta.officialMocks) && meta.officialMocks.length > 0) {
        const existingMocks = readJSON('mockResults', []);
        const converted = convertLegacyOfficialMocks(meta.officialMocks, formatLocalISO(new Date()));
        const merged = mergeRecords(Array.isArray(existingMocks) ? existingMocks : [], converted).records;
        writeJSON('mockResults', merged);
      }
      const nextMeta = {
        ...meta,
        schemaVersion: CURRENT_SCHEMA_VERSION,
      };
      if ('officialMocks' in nextMeta) {
        delete nextMeta.officialMocks;
      }
      meta = nextMeta;
      writeJSON('meta', meta);
    }
    return meta;
  }

  function ensureSettings() {
    let settings = readJSON('settings', null);
    if (!settings || typeof settings !== 'object') {
      settings = createDefaultSettings();
      writeJSON('settings', settings);
    }
    return settings;
  }

  return {
    async init() {
      ensureMeta();
      ensureSettings();
      for (const col of COLLECTIONS) {
        if (backing.getItem(keyFor(col)) == null) {
          writeJSON(col, []);
        }
      }
      if (nav?.storage) {
        try {
          if (typeof nav.storage.persisted === 'function') {
            const already = await nav.storage.persisted();
            if (already) {
              persisted = true;
            } else if (typeof nav.storage.persist === 'function') {
              persisted = Boolean(await nav.storage.persist());
            } else {
              persisted = false;
            }
          } else if (typeof nav.storage.persist === 'function') {
            persisted = Boolean(await nav.storage.persist());
          }
        } catch {
          persisted = false;
        }
      }
      return { persisted };
    },

    getPersistenceStatus() {
      return persisted;
    },

    readCollectionSync(col) {
      const data = readJSON(col, []);
      return Array.isArray(data) ? data : [];
    },

    writeCollectionSync(col, records) {
      writeJSON(col, records);
    },

    readSettingsSync() {
      return ensureSettings();
    },

    writeSettingsSync(settings) {
      writeJSON('settings', settings);
    },

    readMetaSync() {
      return ensureMeta();
    },

    writeMetaSync(meta) {
      writeJSON('meta', meta);
    },

    readActiveSessionSync() {
      return readJSON('activeSession', null);
    },

    writeActiveSessionSync(activeSession) {
      if (activeSession == null) {
        removeKey('activeSession');
      } else {
        writeJSON('activeSession', activeSession);
      }
    },

    readCustomPackSync() {
      return readJSON('customPack', null);
    },

    writeCustomPackSync(pack) {
      if (pack == null) {
        removeKey('customPack');
      } else {
        writeJSON('customPack', pack);
      }
    },

    readPreImportBackupSync() {
      return readJSON('preImportBackup', null);
    },

    writePreImportBackupSync(backup) {
      if (backup == null) {
        removeKey('preImportBackup');
      } else {
        writeJSON('preImportBackup', backup);
      }
    },

    clearAllDataSync() {
      for (const col of COLLECTIONS) {
        writeJSON(col, []);
      }
      removeKey('activeSession');
      removeKey('preImportBackup');
    },
  };
}
