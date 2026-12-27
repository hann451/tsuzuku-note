/**
 * Pure helpers for Service Worker safe auto-reload decisions.
 */

/**
 * Determine whether it is safe to activate a waiting Service Worker and reload
 * immediately without disrupting user input or an active study session.
 *
 * Safe only when ALL three conditions are met:
 * 1. Current route is not '/session'
 * 2. There is no active session (even if minimized)
 * 3. No open <dialog> (bottom sheet or alert dialog) is visible
 */
export function isSafeToReload({ currentRoute, activeSession, hasOpenDialog } = {}) {
  if (currentRoute === '/session') return false;
  if (activeSession) return false;
  if (hasOpenDialog) return false;
  return true;
}

/**
 * Pure controller for Service Worker waiting-worker activation & reload decisions (SW-04).
 * Ensures SKIP_WAITING is posted at most once per waiting worker, only when safe,
 * and controllerchange never reloads while on '/session'.
 */
export function createSwUpdateManager({
  getCurrentRoute,
  getActiveSession,
  hasOpenDialog,
  onShowBanner = () => {},
  onReload = () => {},
}) {
  let waitingWorker = null;
  let reloading = false;
  const activatedWorkers = new WeakSet();

  function canReload() {
    return isSafeToReload({
      currentRoute: getCurrentRoute(),
      activeSession: getActiveSession(),
      hasOpenDialog: hasOpenDialog(),
    });
  }

  function postSkipWaitingOnce(worker) {
    if (!worker || activatedWorkers.has(worker)) return false;
    activatedWorkers.add(worker);
    waitingWorker = null;
    worker.postMessage({ type: 'SKIP_WAITING' });
    return true;
  }

  function tryAutoApply() {
    if (!waitingWorker) return false;
    if (!canReload()) return false;
    return postSkipWaitingOnce(waitingWorker);
  }

  function notifyWaiting(worker) {
    if (!worker || activatedWorkers.has(worker)) return false;
    waitingWorker = worker;
    if (tryAutoApply()) {
      return true;
    }
    if (getCurrentRoute() !== '/session') {
      onShowBanner();
    }
    return false;
  }

  function applyManually() {
    if (!waitingWorker) return false;
    return postSkipWaitingOnce(waitingWorker);
  }

  function handleControllerChange() {
    if (reloading) return false;
    if (getCurrentRoute() === '/session') return false;
    reloading = true;
    onReload();
    return true;
  }

  function hasWaiting() {
    return Boolean(waitingWorker);
  }

  return {
    notifyWaiting,
    tryAutoApply,
    applyManually,
    handleControllerChange,
    hasWaiting,
  };
}
