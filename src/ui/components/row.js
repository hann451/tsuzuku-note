import { createIcon, createTrackShape } from '../icon.js';
import { attachLongPress } from '../press.js';

/**
 * Create a list row component (Design 1-1, 3-2, 3-3, 4-3).
 * Whole row body is a button target; optional check button on the left has >=44px target.
 */
export function createRow({
  title,
  subtitle = null,
  trackId = null,
  trackLabel = null,
  metaText = null,
  metaIsBadge = false,
  metaBadgeSolid = false,
  metaBadgeDanger = false,
  showCheck = true,
  checked = false,
  checkAriaLabel = '',
  showChevron = true,
  onClick = null,
  onCheck = null,
  onLongPress = null,
}) {
  const li = document.createElement('li');
  li.className = 'row-item';
  if (checked) li.classList.add('is-completed');

  if (showCheck) {
    const checkBtn = document.createElement('button');
    checkBtn.type = 'button';
    checkBtn.className = 'row-check-btn pressable';
    if (checked) checkBtn.classList.add('is-checked');
    checkBtn.setAttribute('aria-label', checkAriaLabel || title);
    checkBtn.setAttribute('aria-pressed', checked ? 'true' : 'false');

    const circle = document.createElement('span');
    circle.className = 'row-check-circle';
    circle.appendChild(createIcon('check', { size: 13 }));
    checkBtn.appendChild(circle);

    if (onCheck) {
      checkBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        onCheck({ rowEl: li, checkBtn });
      });
    }
    li.appendChild(checkBtn);
  }

  const bodyBtn = document.createElement('button');
  bodyBtn.type = 'button';
  bodyBtn.className = `row-body pressable pressable-surface${showCheck ? '' : ' row-body--no-check'}`;

  const main = document.createElement('span');
  main.className = 'row-main';

  if (trackId) {
    const shapeWrap = document.createElement('span');
    shapeWrap.className = 'row-shape-wrap';
    shapeWrap.appendChild(createTrackShape(trackId, { ariaLabel: trackLabel || null }));
    main.appendChild(shapeWrap);
  }

  const textWrap = document.createElement('span');
  textWrap.className = 'row-text';

  const titleEl = document.createElement('span');
  titleEl.className = 'row-title';
  titleEl.textContent = title;
  textWrap.appendChild(titleEl);

  if (subtitle) {
    const subEl = document.createElement('span');
    subEl.className = 'row-subtitle';
    subEl.textContent = subtitle;
    textWrap.appendChild(subEl);
  }

  main.appendChild(textWrap);
  bodyBtn.appendChild(main);

  if (metaText || showChevron) {
    const meta = document.createElement('span');
    meta.className = 'row-meta';
    if (metaText) {
      const mText = document.createElement('span');
      if (metaIsBadge) {
        if (metaBadgeDanger) {
          mText.className = 'row-meta-badge badge--danger';
        } else if (metaBadgeSolid) {
          mText.className = 'row-meta-badge badge--solid';
        } else {
          mText.className = 'row-meta-badge';
        }
      }
      mText.textContent = metaText;
      meta.appendChild(mText);
    }
    if (showChevron) {
      meta.appendChild(createIcon('chevron-right', { size: 16, className: 'icon row-chevron' }));
    }
    bodyBtn.appendChild(meta);
  }

  if (onClick) {
    bodyBtn.addEventListener('click', (e) => onClick(e));
  }

  if (onLongPress) {
    attachLongPress(bodyBtn, (e) => onLongPress(e));
  }

  li.appendChild(bodyBtn);
  return li;
}
