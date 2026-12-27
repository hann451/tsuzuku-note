let activeTimer = null;
let leaveTimer = null;

const REDUCED_MOTION = () =>
  globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;

/**
 * Show a non-blocking status toast (with optional Undo action).
 * Design 1-1: Undo toast stays for 4000ms. UX M5/M6: animated enter & 160ms exit.
 */
export function showToast(message, { actionLabel = null, onAction = null, durationMs = null } = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return () => {};

  if (activeTimer) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
  if (leaveTimer) {
    clearTimeout(leaveTimer);
    leaveTimer = null;
  }
  root.innerHTML = '';

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.setAttribute('role', 'status');

  const text = document.createElement('span');
  text.textContent = message;
  toast.appendChild(text);

  let dismissed = false;
  function dismiss() {
    if (dismissed) return;
    dismissed = true;
    if (activeTimer) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    if (REDUCED_MOTION() || !toast.isConnected) {
      toast.remove();
      return;
    }
    toast.classList.add('is-leaving');
    leaveTimer = setTimeout(() => {
      leaveTimer = null;
      toast.remove();
    }, 160);
  }

  if (actionLabel && typeof onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action pressable';
    btn.textContent = actionLabel;
    btn.addEventListener('click', () => {
      dismiss();
      onAction();
    });
    toast.appendChild(btn);
  }

  root.appendChild(toast);

  const ms = durationMs ?? (actionLabel ? 4000 : 3000);
  activeTimer = setTimeout(dismiss, ms);

  return dismiss;
}
