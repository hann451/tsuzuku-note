import { sanitizeAllowedHref } from '../content/loader.js';
import { diffDays, isValidDayKey } from './daykey.js';

/**
 * Compute daily pace in minutes required to finish estimateMin by dueOn (Design 1-4).
 * Formula: ceil(estimateMin / remainingDays), where remainingDays = max(1, diffDays(todayKey, dueOn)).
 * Returns null if estimateMin is missing/<=0 or dueOn is absent.
 */
export function computeDailyPaceMin(estimateMin, todayKey, dueOn) {
  const est = Number(estimateMin);
  if (!Number.isFinite(est) || est <= 0 || !isValidDayKey(dueOn) || !isValidDayKey(todayKey)) {
    return null;
  }
  const diff = diffDays(todayKey, dueOn);
  const remainingDays = diff <= 0 ? 1 : diff;
  return Math.max(1, Math.ceil(est / remainingDays));
}

/**
 * Group assignment tasks into overdue / thisWeek / later / noDue / completed (Design 1-4).
 */
export function groupAssignments(tasks = [], todayKey) {
  const groups = {
    overdue: [],
    thisWeek: [],
    later: [],
    noDue: [],
    completed: [],
  };

  for (const tk of tasks) {
    if (!tk || tk.deletedAt || tk.trackId !== 'assignment') continue;
    if (tk.status === 'done') {
      groups.completed.push(tk);
      continue;
    }
    if (!isValidDayKey(tk.dueOn)) {
      groups.noDue.push(tk);
      continue;
    }
    const diff = diffDays(todayKey, tk.dueOn);
    if (diff < 0) {
      groups.overdue.push(tk);
    } else if (diff <= 6) {
      groups.thisWeek.push(tk);
    } else {
      groups.later.push(tk);
    }
  }

  const sortByDue = (a, b) => {
    if (a.dueOn && b.dueOn && a.dueOn !== b.dueOn) {
      return a.dueOn < b.dueOn ? -1 : 1;
    }
    const ca = a.createdAt || '';
    const cb = b.createdAt || '';
    return ca < cb ? -1 : ca > cb ? 1 : 0;
  };

  groups.overdue.sort(sortByDue);
  groups.thisWeek.sort(sortByDue);
  groups.later.sort(sortByDue);
  groups.noDue.sort(sortByDue);
  groups.completed.sort((a, b) => {
    const da = a.doneAt || a.updatedAt || '';
    const db = b.doneAt || b.updatedAt || '';
    return db > da ? 1 : db < da ? -1 : 0;
  });

  return groups;
}

/**
 * Split research tasks into open and completed, sorted by updatedAt descending.
 */
export function listResearchTasks(tasks = []) {
  const open = [];
  const completed = [];
  for (const tk of tasks) {
    if (!tk || tk.deletedAt || tk.trackId !== 'research') continue;
    if (tk.status === 'done') completed.push(tk);
    else open.push(tk);
  }
  const byUpdatedDesc = (a, b) => {
    const ua = a.updatedAt || a.createdAt || '';
    const ub = b.updatedAt || b.createdAt || '';
    return ub > ua ? 1 : ub < ua ? -1 : 0;
  };
  open.sort(byUpdatedDesc);
  completed.sort(byUpdatedDesc);
  return { open, completed };
}

/**
 * Build a properly URL-encoded obsidian://open URI (Design 1-4, 9-3).
 * Both vault and file are always encoded with encodeURIComponent.
 */
export function buildObsidianUri(vault, file) {
  const v = typeof vault === 'string' ? vault.trim() : '';
  const f = typeof file === 'string' ? file.trim() : '';
  if (!f) return null;
  if (v) {
    return `obsidian://open?vault=${encodeURIComponent(v)}&file=${encodeURIComponent(f)}`;
  }
  return `obsidian://open?file=${encodeURIComponent(f)}`;
}

/**
 * Normalize user input for an Obsidian link field.
 * Accepts either an existing obsidian:// URI (re-encoding vault/file safely)
 * or a plain note name/path combined with settings.links.obsidianVault.
 */
export function normalizeObsidianInput(rawInput, defaultVault = null) {
  const text = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!text) return null;

  // Reject disallowed URI schemes (javascript:, data:, http:, etc.)
  if (/^(javascript|data|vbscript|file|blob|http):/i.test(text)) {
    return null;
  }

  if (/^obsidian:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      if (url.hostname === 'open' || url.pathname === '//open') {
        const vault = url.searchParams.get('vault');
        const file = url.searchParams.get('file');
        if (file) {
          return sanitizeAllowedHref(buildObsidianUri(vault || '', file));
        }
      }
      return sanitizeAllowedHref(text);
    } catch {
      return null;
    }
  }

  return sanitizeAllowedHref(buildObsidianUri(defaultVault || '', text));
}
