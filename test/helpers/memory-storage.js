import { createLocalAdapter } from '../../src/store/adapters/local.js';
import { createStore } from '../../src/store/index.js';

/**
 * Shared deterministic in-memory Storage double for unit tests (Test Design §0).
 * Supports:
 * - `raw`: direct access to underlying Map<string, string>
 * - `failOn(keyPredicate, { times })`: throws QuotaExceededError on matching setItem calls
 */
export function createMemoryStorage() {
  const raw = new Map();
  const rules = [];

  function matchesRule(key) {
    for (const rule of rules) {
      if (rule.remaining <= 0) continue;
      const hit =
        typeof rule.predicate === 'function'
          ? rule.predicate(key)
          : typeof rule.predicate === 'string'
            ? key === rule.predicate
            : rule.predicate instanceof RegExp
              ? rule.predicate.test(key)
              : false;
      if (hit) {
        rule.remaining -= 1;
        return true;
      }
    }
    return false;
  }

  return {
    raw,
    failOn(keyPredicate, { times = 1 } = {}) {
      rules.push({ predicate: keyPredicate, remaining: times });
    },
    clearFailures() {
      rules.length = 0;
    },
    getItem(k) {
      return raw.has(k) ? raw.get(k) : null;
    },
    setItem(k, v) {
      if (matchesRule(k)) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      raw.set(k, String(v));
    },
    removeItem(k) {
      raw.delete(k);
    },
  };
}

export function createMemoryStore({ storage = null, navigatorObj = null } = {}) {
  const mem = storage || createMemoryStorage();
  const store = createStore(createLocalAdapter({ storage: mem, navigatorObj }));
  return { store, storage: mem };
}
