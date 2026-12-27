/**
 * Global pointerdown & keyboard press feedback delegation (Design 3-3 & 9-3, UX §4-4).
 * - Ensures .is-pressed stays visible for at least 90ms even on quick taps.
 * - Cancels immediately when pointer moves > 10px (scroll start).
 * - Supports Enter / Space keyboard press feedback.
 */
const MIN_PRESS_MS = 90;
const MOVE_CANCEL_PX = 10;

export function initPressFeedback() {
  let activeEl = null;
  let pressedAt = 0;
  let startX = 0;
  let startY = 0;
  let releaseTimer = null;
  let keyActiveEl = null;

  function cancelReleaseTimer() {
    if (releaseTimer) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
  }

  function clearImmediate() {
    cancelReleaseTimer();
    if (activeEl) {
      activeEl.classList.remove('is-pressed');
      activeEl = null;
    }
    pressedAt = 0;
  }

  function releaseWithMinDuration() {
    if (!activeEl) return;
    const elapsed = Date.now() - pressedAt;
    const remaining = MIN_PRESS_MS - elapsed;
    if (remaining <= 0) {
      clearImmediate();
      return;
    }
    const elToClear = activeEl;
    cancelReleaseTimer();
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      elToClear.classList.remove('is-pressed');
      if (activeEl === elToClear) {
        activeEl = null;
        pressedAt = 0;
      }
    }, remaining);
  }

  function clearKeyPress() {
    if (keyActiveEl) {
      keyActiveEl.classList.remove('is-pressed');
      keyActiveEl = null;
    }
  }

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button && e.button !== 0) return;
      const target = e.target?.closest?.('.pressable');
      if (!target || target.disabled) return;
      clearImmediate();
      activeEl = target;
      pressedAt = Date.now();
      startX = e.clientX;
      startY = e.clientY;
      activeEl.classList.add('is-pressed');
    },
    { passive: true }
  );

  document.addEventListener(
    'pointermove',
    (e) => {
      if (!activeEl) return;
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > MOVE_CANCEL_PX) {
        clearImmediate();
      }
    },
    { passive: true }
  );

  document.addEventListener('pointerup', releaseWithMinDuration, { passive: true });
  document.addEventListener('pointercancel', clearImmediate, { passive: true });

  document.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const target = e.target?.closest?.('.pressable');
    if (!target || target.disabled) return;
    clearKeyPress();
    keyActiveEl = target;
    keyActiveEl.classList.add('is-pressed');
  });

  document.addEventListener('keyup', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      clearKeyPress();
    }
  });

  window.addEventListener('blur', () => {
    clearImmediate();
    clearKeyPress();
  });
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
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > MOVE_CANCEL_PX) {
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
