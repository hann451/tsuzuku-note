import { t } from '../../i18n/ja.js';

/**
 * Placeholder screen for tabs deferred to Brief #2 (予定 / 試験マップ / 記録 / 設定).
 * Keeps the authentic layout frame and tab transitions intact.
 */
export function renderPlaceholderScreen(container, { title, showKitLink = false, onNavigate }) {
  const header = document.createElement('header');
  header.className = 'screen-header';

  const h1 = document.createElement('h1');
  h1.className = 't-title2';
  h1.textContent = title;
  header.appendChild(h1);
  container.appendChild(header);

  const card = document.createElement('section');
  card.className = 'card placeholder-card';

  const badge = document.createElement('span');
  badge.className = 'placeholder-badge';
  badge.textContent = t('placeholder.wipBadge');
  card.appendChild(badge);

  const body = document.createElement('p');
  body.className = 't-subhead';
  body.textContent = t('placeholder.wipBody');
  card.appendChild(body);

  if (showKitLink) {
    const kitBtn = document.createElement('button');
    kitBtn.type = 'button';
    kitBtn.className = 'btn btn-secondary btn-sm pressable';
    kitBtn.textContent = t('placeholder.kitLink');
    kitBtn.addEventListener('click', () => onNavigate('/dev/kit'));
    card.appendChild(kitBtn);
  }

  container.appendChild(card);
}
