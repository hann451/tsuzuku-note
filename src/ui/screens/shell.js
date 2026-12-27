import { resolveMapTabLabel } from '../../content/loader.js';
import { t } from '../../i18n/ja.js';
import { createIcon } from '../icon.js';
import { createMiniBar } from '../components/minibar.js';

/**
 * Render the main app shell:
 * - Bottom Tab Bar (5 tabs with icon + label) on <1024px
 * - Left Sidebar (240px) on >=1024px
 * - Running Session Mini-Bar above Tab Bar when an active session is minimized
 */
export function createShell({
  route,
  settings,
  pack,
  activeSession,
  swUpdateAvailable = false,
  onApplySwUpdate = null,
  onNavigate,
  onOpenSession,
  onTogglePause,
}) {
  const mapTabLabel = resolveMapTabLabel(pack, settings);
  const tabs = [
    { path: '/today', icon: 'calendar-check', label: t('nav.today') },
    { path: '/plan', icon: 'list-todo', label: t('nav.plan') },
    { path: '/map', icon: 'map', label: mapTabLabel },
    { path: '/record', icon: 'activity', label: t('nav.record') },
    { path: '/settings', icon: 'settings', label: t('nav.settings') },
  ];

  const shell = document.createElement('div');
  shell.className = 'app-shell';

  // Wide sidebar (>=1024px)
  const sidebar = document.createElement('aside');
  sidebar.className = 'shell-sidebar';
  sidebar.setAttribute('aria-label', t('nav.mainAria'));

  const brand = document.createElement('div');
  brand.className = 'sidebar-brand';
  brand.textContent = t('app.name');
  sidebar.appendChild(brand);

  const sideNav = document.createElement('nav');
  sideNav.className = 'sidebar-nav';
  for (const tab of tabs) {
    const a = document.createElement('a');
    a.href = `#${tab.path}`;
    a.className = 'sidebar-item pressable';
    if (route === tab.path) a.setAttribute('aria-current', 'page');
    a.appendChild(createIcon(tab.icon, { size: 20 }));
    const labelEl = document.createElement('span');
    labelEl.textContent = tab.label;
    a.appendChild(labelEl);
    a.addEventListener('click', (e) => {
      e.preventDefault();
      onNavigate(tab.path);
    });
    sideNav.appendChild(a);
  }
  sidebar.appendChild(sideNav);
  shell.appendChild(sidebar);

  // Main content region
  const main = document.createElement('main');
  main.className = 'shell-main';
  if (swUpdateAvailable && onApplySwUpdate) {
    const banner = document.createElement('div');
    banner.className = 'sw-update-banner sw-update-banner--shell';
    const msg = document.createElement('span');
    msg.className = 't-subhead';
    msg.style.color = 'var(--ink)';
    msg.textContent = t('sw.updateAvailable');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary btn-sm pressable';
    btn.append(createIcon('refresh-cw', { size: 16 }), document.createTextNode(t('sw.updateBtn')));
    btn.addEventListener('click', () => onApplySwUpdate());
    banner.append(msg, btn);
    main.appendChild(banner);
  }
  shell.appendChild(main);

  // Running Mini-Bar if active session exists
  let minibarHandle = null;
  if (activeSession) {
    document.body.classList.add('has-minibar');
    minibarHandle = createMiniBar({
      activeSession,
      onOpenSession,
      onTogglePause,
    });
    shell.appendChild(minibarHandle.el);
  } else {
    document.body.classList.remove('has-minibar');
  }

  // Bottom Tab Bar (<1024px)
  const tabbar = document.createElement('nav');
  tabbar.className = 'tabbar';
  tabbar.setAttribute('aria-label', t('nav.mainAria'));

  const tabList = document.createElement('div');
  tabList.className = 'tabbar-list';
  for (const tab of tabs) {
    const a = document.createElement('a');
    a.href = `#${tab.path}`;
    a.className = 'tabbar-item pressable';
    if (route === tab.path) a.setAttribute('aria-current', 'page');
    const iconWrap = document.createElement('span');
    iconWrap.className = 'tabbar-icon-wrap';
    iconWrap.appendChild(createIcon(tab.icon, { size: 22 }));
    a.appendChild(iconWrap);
    const labelEl = document.createElement('span');
    labelEl.className = 'tabbar-label';
    labelEl.textContent = tab.label;
    a.appendChild(labelEl);
    a.addEventListener('click', (e) => {
      e.preventDefault();
      onNavigate(tab.path);
    });
    tabList.appendChild(a);
  }
  tabbar.appendChild(tabList);
  shell.appendChild(tabbar);

  return {
    el: shell,
    main,
    destroy() {
      if (minibarHandle) minibarHandle.destroy();
    },
  };
}
