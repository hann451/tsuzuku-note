import { createIcon } from '../icon.js';

/**
 * Create an interactive Chip button (>=44px height, aria-pressed).
 */
export function createChip({ label, selected = false, iconName = null, onClick = null }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'chip pressable';
  if (selected) btn.classList.add('is-selected');
  btn.setAttribute('aria-pressed', selected ? 'true' : 'false');

  if (iconName) {
    btn.appendChild(createIcon(iconName, { size: 16 }));
  }
  const text = document.createElement('span');
  text.textContent = label;
  btn.appendChild(text);

  if (onClick) {
    btn.addEventListener('click', (e) => onClick(e, btn));
  }
  return btn;
}

export function createChipGroup(chips = []) {
  const group = document.createElement('div');
  group.className = 'chip-group';
  for (const ch of chips) {
    group.appendChild(ch instanceof Node ? ch : createChip(ch));
  }
  return group;
}
