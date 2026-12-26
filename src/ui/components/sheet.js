import { createIcon } from '../icon.js';
import { t } from '../../i18n/ja.js';

const REDUCED_MOTION = () =>
  globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;

/**
 * Open a native <dialog> bottom sheet with Escape/backdrop dismissal and visualViewport keyboard lift.
 */
export function openSheet({
  title = '',
  content,
  dismissible = true,
  onClose = null,
}) {
  const prevFocus = document.activeElement;
  const dialog = document.createElement('dialog');
  dialog.className = 'sheet-dialog';
  dialog.setAttribute('aria-modal', 'true');

  const panel = document.createElement('div');
  panel.className = 'sheet-panel';

  const handle = document.createElement('div');
  handle.className = 'sheet-handle';
  handle.setAttribute('aria-hidden', 'true');
  panel.appendChild(handle);

  if (title || dismissible) {
    const header = document.createElement('div');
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

  const body = document.createElement('div');
  body.className = 'sheet-body';
  if (typeof content === 'function') {
    const node = content({ close });
    if (node) body.appendChild(node);
  } else if (content instanceof Node) {
    body.appendChild(content);
  }
  panel.appendChild(body);
  dialog.appendChild(panel);
  document.body.appendChild(dialog);

  // Lift sheet above software keyboard using visualViewport (Design 1-2a, 4-3)
  function syncViewport() {
    const vv = window.visualViewport;
    if (!vv) return;
    const keyboardHeight = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    panel.style.marginBottom = keyboardHeight > 0 ? `${keyboardHeight}px` : '';
  }

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewport);
    window.visualViewport.addEventListener('scroll', syncViewport);
  }

  let closed = false;
  function cleanup(reason) {
    if (window.visualViewport) {
      window.visualViewport.removeEventListener('resize', syncViewport);
      window.visualViewport.removeEventListener('scroll', syncViewport);
    }
    if (dialog.open) dialog.close();
    dialog.remove();
    if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
      prevFocus.focus();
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
    if (dismissible && e.target === dialog) {
      close('backdrop');
    }
  });

  dialog.showModal();
  syncViewport();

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
  requirePhrase = null,
  inputLabel = null,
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
  confirmBtn.className = 'btn btn-danger pressable';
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
    } finally {
      close();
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
