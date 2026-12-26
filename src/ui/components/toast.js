let activeTimer = null;

/**
 * Show a non-blocking status toast (with optional Undo action).
 * Design 1-1: Undo toast stays for 4000ms.
 */
export function showToast(message, { actionLabel = null, onAction = null, durationMs = null } = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return () => {};

  if (activeTimer) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
  root.innerHTML = '';

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.setAttribute('role', 'status');

  const text = document.createElement('span');
  text.textContent = message;
  toast.appendChild(text);

  function dismiss() {
    if (activeTimer) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    toast.remove();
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
