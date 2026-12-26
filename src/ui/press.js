/**
 * Global pointerdown press feedback delegation (Design 3-3 & 9-3).
 * iOS Safari does not reliably apply :active on tap, so we attach .is-pressed on pointerdown.
 */
export function initPressFeedback() {
  let activeEl = null;

  function clear() {
    if (activeEl) {
      activeEl.classList.remove('is-pressed');
      activeEl = null;
    }
  }

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button && e.button !== 0) return;
      const target = e.target?.closest?.('.pressable');
      if (!target || target.disabled) return;
      clear();
      activeEl = target;
      activeEl.classList.add('is-pressed');
    },
    { passive: true }
  );

  document.addEventListener('pointerup', clear, { passive: true });
  document.addEventListener('pointercancel', clear, { passive: true });
  window.addEventListener('blur', clear);
}

/**
 * Attach long-press (touch/mouse hold ~500ms) + right-click contextmenu handler to an element.
 * Suppresses the click that follows a triggered long-press.
 */
export function attachLongPress(el, onTrigger, { delayMs = 500 } = {}) {
  let timer = null;
  let startX = 0;
  let startY = 0;
  let fired = false;

  function cancel() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  el.addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return;
    fired = false;
    startX = e.clientX;
    startY = e.clientY;
    cancel();
    timer = setTimeout(() => {
      fired = true;
      timer = null;
      onTrigger(e);
    }, delayMs);
  });

  el.addEventListener('pointermove', (e) => {
    if (!timer) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) {
      cancel();
    }
  });

  el.addEventListener('pointerup', cancel);
  el.addEventListener('pointercancel', cancel);

  el.addEventListener(
    'click',
    (e) => {
      if (fired) {
        e.preventDefault();
        e.stopImmediatePropagation();
        fired = false;
      }
    },
    true
  );

  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    cancel();
    onTrigger(e);
  });
}
