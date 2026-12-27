import { createIcon } from '../icon.js';
import { t } from '../../i18n/ja.js';
import { showToast } from './toast.js';

const REDUCED_MOTION = () =>
  globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;

const KEYBOARD_LIFT_THRESHOLD_PX = 120;
const PINCH_ZOOM_MAX_SCALE = 1.01;
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable]';

/**
 * Determine whether an element is an editable field inside the sheet panel.
 */
export function isEditableInPanel(el, panel) {
  if (!el || !panel) return false;
  if (typeof panel.contains === 'function' && !panel.contains(el)) return false;
  if (el.isContentEditable) return true;
  if (typeof el.matches === 'function' && el.matches(EDITABLE_SELECTOR)) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('contenteditable')) return true;
  return false;
}

/**
 * Compute keyboard lift offset (px) for the bottom sheet.
 * Returns 0 unless an input inside the panel is focused, viewport is not pinch-zoomed,
 * and the obscured viewport height exceeds 120px (ignoring Safari toolbar transitions).
 */
export function computeKeyboardLift({ innerHeight, vv, activeElement, panel }) {
  if (!vv) return 0;
  if (!isEditableInPanel(activeElement, panel)) return 0;
  const scale = typeof vv.scale === 'number' ? vv.scale : 1;
  if (scale >= PINCH_ZOOM_MAX_SCALE) return 0;
  const diff = innerHeight - vv.height - (vv.offsetTop || 0);
  return diff > KEYBOARD_LIFT_THRESHOLD_PX ? Math.round(diff) : 0;
}

/**
 * Compute visible max-height (px) for the sheet when lifted above the software keyboard (P1-7).
 * Returns null when no keyboard lift is active.
 */
export function computeSheetMaxHeight({ vv, keyboardHeight }) {
  if (!vv || !keyboardHeight || keyboardHeight <= 0) return null;
  const visible = Number(vv.height) || 0;
  if (visible <= 0) return null;
  return Math.max(200, Math.floor(visible - 16));
}

/**
 * Determine whether a click event targeted the dialog backdrop (outside dialog's bounding box).
 */
export function isBackdropClick(event, dialog) {
  if (!event || !dialog) return false;
  if (event.target !== dialog) return false;
  const rect = dialog.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return false;
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

function isSheetDebugEnabled() {
  try {
    return new URLSearchParams(window.location?.search || '').get('debug') === 'sheet';
  } catch {
    return false;
  }
}

/**
 * Open a native <dialog> bottom sheet with Escape/backdrop dismissal and visualViewport keyboard lift.
 */
export function openSheet({
  title = '',
  content,
  footer = null,
  dismissible = true,
  onClose = null,
}) {
  const prevFocus = document.activeElement;
  const dialog = document.createElement('dialog');
  dialog.className = 'sheet-dialog';
  dialog.setAttribute('aria-modal', 'true');

  const panel = document.createElement('div');
  panel.className = 'sheet-panel';
  panel.setAttribute('tabindex', '-1');

  const handle = document.createElement('div');
  handle.className = 'sheet-handle';
  handle.setAttribute('aria-hidden', 'true');
  panel.appendChild(handle);

  let header = null;
  if (title || dismissible) {
    header = document.createElement('div');
    header.className = 'sheet-header';

    const titleEl = document.createElement('h2');
    titleEl.className = 'sheet-title';
    titleEl.textContent = title;
    header.appendChild(titleEl);

    if (dismissible) {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'icon-btn pressable';
      closeBtn.setAttribute('aria-label', t('detail.close'));
      closeBtn.appendChild(createIcon('x', { size: 20 }));
      closeBtn.addEventListener('click', () => close('close-button'));
      header.appendChild(closeBtn);
    }

    panel.appendChild(header);
  }

  let debugEl = null;
  if (isSheetDebugEnabled()) {
    debugEl = document.createElement('pre');
    debugEl.className = 'sheet-debug';
    panel.appendChild(debugEl);
  }

  const body = document.createElement('div');
  body.className = 'sheet-body';
  if (typeof content === 'function') {
    const node = content({ close });
    if (node) body.appendChild(node);
  } else if (content instanceof Node) {
    body.appendChild(content);
  }
  panel.appendChild(body);

  function syncHeaderScrolled() {
    if (!header) return;
    header.classList.toggle('is-scrolled', body.scrollTop > 0);
  }
  body.addEventListener('scroll', syncHeaderScrolled, { passive: true });

  let footerEl = null;
  if (footer) {
    footerEl = document.createElement('div');
    footerEl.className = 'sheet-footer';
    const fNode = typeof footer === 'function' ? footer({ close }) : footer;
    if (fNode) footerEl.appendChild(fNode);
    if (footerEl.childElementCount > 0) {
      panel.appendChild(footerEl);
    }
  }
  dialog.appendChild(panel);
  document.body.appendChild(dialog);

  function updateDebug() {
    if (!debugEl) return;
    const vv = window.visualViewport;
    const rect = dialog.getBoundingClientRect();
    const pRect = panel.getBoundingClientRect();
    const dStyle = window.getComputedStyle(dialog);
    debugEl.textContent = [
      `innerHeight=${window.innerHeight}`,
      vv
        ? `vv.height=${Math.round(vv.height)} vv.offsetTop=${Math.round(vv.offsetTop)} vv.scale=${vv.scale}`
        : 'vv=none',
      `dialog.style.bottom=${dialog.style.bottom || '0px (css)'} panel.rect.bottom=${Math.round(pRect.bottom)}`,
      `dialog.rect=t:${Math.round(rect.top)} b:${Math.round(rect.bottom)} w:${Math.round(rect.width)} h:${Math.round(rect.height)}`,
      `dialog.computed=position:${dStyle.position} top:${dStyle.top} bottom:${dStyle.bottom}`,
    ].join('\n');
  }

  // Lift sheet above software keyboard using visualViewport and shrink max-height to visible area (P1-7)
  let rafId = 0;
  function syncViewport() {
    rafId = 0;
    const keyboardHeight = computeKeyboardLift({
      innerHeight: window.innerHeight,
      vv: window.visualViewport,
      activeElement: document.activeElement,
      panel,
    });
    const maxHeight = computeSheetMaxHeight({
      vv: window.visualViewport,
      keyboardHeight,
    });
    dialog.style.bottom = keyboardHeight > 0 ? `${keyboardHeight}px` : '';
    dialog.style.maxHeight = maxHeight != null ? `${maxHeight}px` : '';
    updateDebug();
  }

  function scheduleSyncViewport() {
    if (rafId) return;
    rafId = window.requestAnimationFrame(syncViewport);
  }

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', scheduleSyncViewport);
    window.visualViewport.addEventListener('scroll', scheduleSyncViewport);
  }
  panel.addEventListener('focusin', scheduleSyncViewport);
  panel.addEventListener('focusout', scheduleSyncViewport);

  // Swipe-down gesture to dismiss bottom sheet (P2-6)
  let swipeStartY = null;
  let swipeStartTime = 0;
  let swipeDeltaY = 0;
  let swipeActive = false;

  function canStartSwipe(target) {
    if (!dismissible) return false;
    if (target === handle || (header && header.contains(target) && !target.closest('button'))) {
      return true;
    }
    if (body.scrollTop <= 0 && !isEditableInPanel(target, panel)) {
      return true;
    }
    return false;
  }

  function onTouchStart(e) {
    if (!dismissible || e.touches.length !== 1) return;
    if (!canStartSwipe(e.target)) return;
    swipeStartY = e.touches[0].clientY;
    swipeStartTime = Date.now();
    swipeDeltaY = 0;
    swipeActive = false;
  }

  function onTouchMove(e) {
    if (swipeStartY == null || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - swipeStartY;
    if (dy <= 0) {
      if (swipeActive) {
        swipeDeltaY = 0;
        panel.style.transform = '';
      }
      return;
    }
    if (!swipeActive && dy > 10 && body.scrollTop <= 0) {
      swipeActive = true;
      panel.style.transition = 'none';
    }
    if (swipeActive) {
      swipeDeltaY = dy;
      panel.style.transform = `translateY(${Math.round(dy)}px)`;
    }
  }

  function onTouchEnd() {
    if (swipeStartY == null) return;
    const dy = swipeDeltaY;
    const dt = Math.max(1, Date.now() - swipeStartTime);
    const velocity = dy / dt;
    swipeStartY = null;
    swipeDeltaY = 0;
    if (!swipeActive) return;
    swipeActive = false;
    panel.style.transition = '';
    if (dy > 90 || (dy > 40 && velocity > 0.5)) {
      close('swipe');
    } else {
      panel.style.transform = '';
    }
  }

  panel.addEventListener('touchstart', onTouchStart, { passive: true });
  panel.addEventListener('touchmove', onTouchMove, { passive: true });
  panel.addEventListener('touchend', onTouchEnd, { passive: true });
  panel.addEventListener('touchcancel', onTouchEnd, { passive: true });

  let closed = false;
  function cleanup(reason) {
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (window.visualViewport) {
      window.visualViewport.removeEventListener('resize', scheduleSyncViewport);
      window.visualViewport.removeEventListener('scroll', scheduleSyncViewport);
    }
    panel.removeEventListener('focusin', scheduleSyncViewport);
    panel.removeEventListener('focusout', scheduleSyncViewport);
    panel.removeEventListener('touchstart', onTouchStart);
    panel.removeEventListener('touchmove', onTouchMove);
    panel.removeEventListener('touchend', onTouchEnd);
    panel.removeEventListener('touchcancel', onTouchEnd);
    body.removeEventListener('scroll', syncHeaderScrolled);
    if (dialog.open) dialog.close();
    dialog.remove();
    if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
      prevFocus.focus({ preventScroll: true });
    }
    if (onClose) onClose(reason);
  }

  function close(reason = 'programmatic') {
    if (closed) return;
    closed = true;
    if (REDUCED_MOTION()) {
      cleanup(reason);
      return;
    }
    dialog.classList.add('is-closing');
    setTimeout(() => cleanup(reason), 220);
  }

  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (dismissible) close('escape');
  });

  dialog.addEventListener('click', (e) => {
    if (dismissible && isBackdropClick(e, dialog)) {
      close('backdrop');
    }
  });

  dialog.showModal();
  panel.focus({ preventScroll: true });
  if (debugEl) {
    window.requestAnimationFrame(updateDebug);
    panel.addEventListener('animationend', updateDebug, { once: true });
  }

  return { dialog, panel, body, close };
}

/**
 * Open a native <dialog> Alert Dialog for destructive confirmations (Design 1-4, 1-7, 3-2).
 * Supports optional required confirmation phrase (for full data wipe).
 */
export function openAlertDialog({
  title,
  body,
  confirmLabel,
  cancelLabel = t('plan.deleteConfirmCancel'),
  tone = 'danger',
  requirePhrase = null,
  inputLabel = null,
  extraAction = null,
  onConfirm,
}) {
  const prevFocus = document.activeElement;
  const dialog = document.createElement('dialog');
  dialog.className = 'alert-dialog';
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-modal', 'true');

  const panel = document.createElement('div');
  panel.className = 'alert-panel';

  const titleEl = document.createElement('h2');
  titleEl.className = 't-headline';
  titleEl.textContent = title;
  panel.appendChild(titleEl);

  if (body) {
    const bodyEl = document.createElement('p');
    bodyEl.className = 't-subhead';
    bodyEl.textContent = body;
    panel.appendChild(bodyEl);
  }

  if (extraAction && extraAction.label && typeof extraAction.onClick === 'function') {
    const extraBtn = document.createElement('button');
    extraBtn.type = 'button';
    extraBtn.className = 'btn btn-secondary pressable';
    extraBtn.textContent = extraAction.label;
    extraBtn.addEventListener('click', () => {
      extraAction.onClick();
    });
    panel.appendChild(extraBtn);
  }

  let phraseInput = null;
  if (requirePhrase) {
    const field = document.createElement('div');
    field.className = 'field';
    if (inputLabel) {
      const lbl = document.createElement('label');
      lbl.className = 'field-label';
      lbl.htmlFor = 'alert-confirm-phrase';
      lbl.textContent = inputLabel;
      field.appendChild(lbl);
    }
    phraseInput = document.createElement('input');
    phraseInput.id = 'alert-confirm-phrase';
    phraseInput.type = 'text';
    phraseInput.className = 'text-input';
    phraseInput.autocomplete = 'off';
    phraseInput.placeholder = requirePhrase;
    field.appendChild(phraseInput);
    panel.appendChild(field);
  }

  const actions = document.createElement('div');
  actions.className = 'alert-actions';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-secondary pressable';
  cancelBtn.textContent = cancelLabel;

  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className =
    tone === 'default'
      ? 'btn btn-primary pressable'
      : 'btn btn-danger btn-danger--solid pressable';
  confirmBtn.textContent = confirmLabel;
  if (requirePhrase) {
    confirmBtn.disabled = true;
  }

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    if (dialog.open) dialog.close();
    dialog.remove();
    if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
      prevFocus.focus();
    }
  }

  if (phraseInput) {
    phraseInput.addEventListener('input', () => {
      confirmBtn.disabled = phraseInput.value.trim() !== requirePhrase;
    });
  }

  cancelBtn.addEventListener('click', close);

  let submitting = false;
  confirmBtn.addEventListener('click', async () => {
    if (submitting || confirmBtn.disabled) return;
    submitting = true;
    confirmBtn.disabled = true;
    try {
      if (onConfirm) await onConfirm();
      close();
    } catch (err) {
      console.error('Alert dialog action failed:', err);
      submitting = false;
      confirmBtn.disabled = false;
      close();
      showToast(
        t('common.actionFailed', {
          message: err?.message || t('common.unknownError'),
        })
      );
    }
  });

  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });

  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });

  actions.append(cancelBtn, confirmBtn);
  panel.appendChild(actions);
  dialog.appendChild(panel);
  document.body.appendChild(dialog);
  dialog.showModal();

  if (phraseInput) {
    setTimeout(() => phraseInput.focus(), 40);
  }

  return { dialog, close };
}
