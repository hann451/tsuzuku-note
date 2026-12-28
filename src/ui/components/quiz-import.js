import { parseQuizTransferCode, getPackUnitIdSet } from '../../domain/quiz.js';
import { importQuizTransferCodeAndBridge } from '../../domain/quizBridge.js';
import { t } from '../../i18n/ja.js';
import { openSheet } from './sheet.js';
import { showToast } from './toast.js';

/**
 * Open sheet for importing TQR1: clipboard transfer codes from fe-exam-site quiz.html.
 * All data stays strictly on-device; untrusted input is validated against the loaded pack.
 */
export function openQuizImportSheet({ store, pack, onImported }) {
  openSheet({
    title: t('quiz.importTitle'),
    content: ({ close }) => {
      const form = document.createElement('form');
      form.className = 'sheet-actions-col';
      form.style.gap = '12px';
      form.noValidate = true;

      const hint = document.createElement('p');
      hint.className = 't-footnote';
      hint.textContent = t('quiz.importHint');
      form.appendChild(hint);

      const field = document.createElement('div');
      field.className = 'field';
      const lbl = document.createElement('label');
      lbl.className = 'field-label';
      lbl.htmlFor = 'quiz-import-code';
      lbl.textContent = t('quiz.importLabel');

      const textarea = document.createElement('textarea');
      textarea.id = 'quiz-import-code';
      textarea.className = 'text-input import-paste-textarea';
      textarea.placeholder = t('quiz.importPlaceholder');
      textarea.spellcheck = false;

      const errEl = document.createElement('p');
      errEl.className = 'field-error';
      errEl.hidden = true;

      field.append(lbl, textarea, errEl);
      form.appendChild(field);

      if (globalThis.navigator?.clipboard?.readText) {
        const clipBtn = document.createElement('button');
        clipBtn.type = 'button';
        clipBtn.className = 'btn btn-secondary pressable';
        clipBtn.textContent = t('quiz.importFromClipboard');
        clipBtn.addEventListener('click', async () => {
          try {
            const clip = await navigator.clipboard.readText();
            if (clip) {
              textarea.value = clip;
              errEl.hidden = true;
            }
          } catch {
            // Clipboard permission denied — user can paste manually
          }
        });
        form.appendChild(clipBtn);
      }

      const submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'btn btn-primary btn-lg pressable';
      submitBtn.textContent = t('quiz.importSubmit');
      form.appendChild(submitBtn);

      let submitting = false;
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (submitting) return;
        const raw = textarea.value.trim();
        if (!raw) {
          errEl.textContent = t('quiz.importEmpty');
          errEl.hidden = false;
          textarea.focus();
          return;
        }
        try {
          parseQuizTransferCode(raw, getPackUnitIdSet(pack));
        } catch (err) {
          errEl.textContent = err?.message || t('common.unknownError');
          errEl.hidden = false;
          return;
        }
        submitting = true;
        submitBtn.disabled = true;
        try {
          const settings = await store.getSettings();
          const res = await importQuizTransferCodeAndBridge(store, pack, raw, {
            dayStartHour: settings?.dayStartHour ?? 4,
          });
          close('imported');
          showToast(
            t('quiz.toastImported', {
              added: res.added,
              skipped: res.skipped,
            })
          );
          if (onImported) onImported(res);
        } catch (err) {
          submitting = false;
          submitBtn.disabled = false;
          errEl.textContent = err?.message || t('common.unknownError');
          errEl.hidden = false;
        }
      });

      return form;
    },
  });
}
