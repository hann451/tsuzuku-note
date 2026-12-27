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
