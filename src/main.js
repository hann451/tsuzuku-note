import { loadPack } from './content/loader.js';
import { formatLocalISO, getCalendarDayKey, getDayKey } from './domain/daykey.js';
import { clearDemoData, restoreDemoData, seedDemoIfNeeded } from './domain/demo.js';
import { createId } from './domain/id.js';
import { detectStaleSession } from './domain/session.js';
import { t } from './i18n/ja.js';
import { createRouter, navigate } from './router.js';
import { store } from './store/index.js';
import { ensureIconSprite } from './ui/icon.js';
import { initPressFeedback } from './ui/press.js';
import { showToast } from './ui/components/toast.js';
import { renderKitScreen } from './ui/screens/kit.js';
import { renderMapScreen } from './ui/screens/map.js';
import { renderPlanScreen, setPlanActiveSegment } from './ui/screens/plan.js';
import { renderRecordScreen } from './ui/screens/record.js';
import { openStaleSessionSheet, renderSessionScreen } from './ui/screens/session.js';
import { renderSettingsScreen } from './ui/screens/settings.js';
import { createShell } from './ui/screens/shell.js';
import { renderTodayScreen } from './ui/screens/today.js';

let loadedPack = null;
let isCustomPack = false;
let currentCleanup = null;
let router = null;
let waitingSw = null;
let swReloading = false;
let lastRenderedDayKey = null;
let lastRenderedCalendarDayKey = null;

function applyTheme(theme = 'system') {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') {
    root.dataset.theme = theme;
  } else {
    delete root.dataset.theme;
  }
}

function isSwDisabledByQuery() {
  const searchParams = new URLSearchParams(window.location.search || '');
  if (searchParams.get('nosw') === '1') return true;
  const hashQuery = (window.location.hash || '').split('?')[1] || '';
  const hashParams = new URLSearchParams(hashQuery);
  return hashParams.get('nosw') === '1';
}

function notifySwWaiting(worker) {
  waitingSw = worker;
  // Never interrupt an active session route; banner appears on Today and Settings (Design 6-3)
  if (router && router.getCurrent() !== '/session') {
    renderCurrentRoute();
  }
}

function applySwUpdate() {
  if (!waitingSw) return;
  if (store.getActiveSession()) {
    // Do not disrupt an active session automatically; user clicked explicitly so only proceed if desired
  }
  waitingSw.postMessage({ type: 'SKIP_WAITING' });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (isSwDisabledByQuery()) {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => {});
    return;
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (swReloading) return;
    if (router && router.getCurrent() === '/session') return;
    swReloading = true;
    window.location.reload();
  });

  const doRegister = async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      if (reg.waiting && navigator.serviceWorker.controller) {
        notifySwWaiting(reg.waiting);
      }
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            notifySwWaiting(installing);
          }
        });
      });
    } catch (err) {
      console.warn('Service Worker registration failed:', err);
    }
  };

  if (document.readyState === 'complete') {
    doRegister();
  } else {
    window.addEventListener('load', doRegister, { once: true });
  }
}

async function loadActivePack(settings) {
  const custom = store.getCustomPack();
  if (custom) {
    loadedPack = custom;
    isCustomPack = true;
    return loadedPack;
  }
  isCustomPack = false;
  const packEntry = settings?.contentPacks?.[0];
  if (packEntry?.src) {
    try {
      loadedPack = await loadPack(packEntry.src);
    } catch (err) {
      console.warn('Content pack load failed:', err);
    }
  }
  return loadedPack;
}

async function startSession({ trackId, ref, prevPosition = null }) {
  const existing = store.getActiveSession();
  if (existing) {
    navigate('/session', { transition: true });
    return;
  }

  const nowMs = Date.now();
  const activeSession = {
    id: createId('s'),
    trackId: trackId || 'exam',
    ref: ref || null,
    startedAt: formatLocalISO(new Date(nowMs)),
    startedAtMs: nowMs,
    pausedMs: 0,
    pauses: [],
    pausedAtMs: null,
    lastActivityAtMs: nowMs,
    prevPosition: prevPosition || null,
  };
  await store.setActiveSession(activeSession);
  navigate('/session', { transition: true });
}

async function toggleActiveSessionPause({ rerender = true } = {}) {
  const cur = store.getActiveSession();
  if (!cur) return;
  const nowMs = Date.now();
  if (cur.pausedAtMs != null) {
    const extraPause = Math.max(0, nowMs - Number(cur.pausedAtMs));
    const pauses = Array.isArray(cur.pauses) ? cur.pauses.slice() : [];
    pauses.push({
      at: formatLocalISO(new Date(cur.pausedAtMs)),
      resumedAt: formatLocalISO(new Date(nowMs)),
    });
    await store.setActiveSession({
      ...cur,
      pausedMs: (Number(cur.pausedMs) || 0) + extraPause,
      pauses,
      pausedAtMs: null,
      lastActivityAtMs: nowMs,
    });
  } else {
    await store.setActiveSession({
      ...cur,
      pausedAtMs: nowMs,
      lastActivityAtMs: nowMs,
    });
  }
  if (rerender) {
    renderCurrentRoute();
  }
}

async function touchActiveSessionActivity() {
  const cur = store.getActiveSession();
  if (!cur) return;
  await store.setActiveSession({
    ...cur,
    lastActivityAtMs: Date.now(),
  });
}

function renderRoute(route) {
  if (currentCleanup) {
    currentCleanup();
    currentCleanup = null;
  }

  const appRoot = document.getElementById('app');
  if (!appRoot) return;
  appRoot.innerHTML = '';

  const snap = store.snapshot();
  const settings = snap.settings || {};
  const activeSession = snap.activeSession;
  const nowForRoute = new Date();
  lastRenderedDayKey = getDayKey(nowForRoute, settings.dayStartHour ?? 4);
  lastRenderedCalendarDayKey = getCalendarDayKey(nowForRoute);

  applyTheme(settings.theme);

  // Full-screen Session route (no tab bar, no mini-bar)
  if (route === '/session') {
    document.body.classList.add('is-fullscreen');
    document.body.classList.remove('has-minibar');
    const handle = renderSessionScreen(appRoot, {
      store,
      pack: loadedPack,
      onMinimize: () => navigate('/today'),
      onOpenSettings: () => navigate('/settings'),
      onTogglePause: () => toggleActiveSessionPause({ rerender: false }),
      onTouchActivity: touchActiveSessionActivity,
      onSessionFinished: () => {
        if (router && router.getCurrent() === '/today') {
          renderCurrentRoute();
        } else {
          navigate('/today');
        }
      },
      onSessionDiscarded: () => {
        if (router && router.getCurrent() === '/today') {
          renderCurrentRoute();
        } else {
          navigate('/today');
        }
      },
      onSessionUndone: () => renderCurrentRoute(),
    });
    currentCleanup = () => handle.destroy();
    return;
  }

  document.body.classList.remove('is-fullscreen');

  const shell = createShell({
    route,
    settings,
    pack: loadedPack,
    activeSession,
    onNavigate: (path) => navigate(path),
    onOpenSession: () => navigate('/session', { transition: true }),
    onTogglePause: () => toggleActiveSessionPause({ rerender: true }),
  });

  appRoot.appendChild(shell.el);

  const swUpdateAvailable = Boolean(waitingSw);
  let screenHandle = null;

  if (route === '/today') {
    screenHandle = renderTodayScreen(shell.main, {
      store,
      pack: loadedPack,
      swUpdateAvailable,
      onApplySwUpdate: applySwUpdate,
      onStartSession: startSession,
      onNavigate: (path) => navigate(path),
      onOpenPlanSegment: (seg) => {
        setPlanActiveSegment(seg);
        navigate('/plan');
      },
      onClearDemo: async () => {
        const receipt = await clearDemoData(store);
        renderCurrentRoute();
        showToast(t('today.toastDemoCleared'), {
          actionLabel: t('today.toastUndo'),
          durationMs: 6000,
          onAction: async () => {
            await restoreDemoData(store, receipt);
            renderCurrentRoute();
            showToast(t('today.toastDemoRestored'));
          },
        });
      },
      onRefresh: () => renderCurrentRoute(),
    });
  } else if (route === '/plan') {
    screenHandle = renderPlanScreen(shell.main, {
      store,
      onStartSession: startSession,
      onRefresh: () => renderCurrentRoute(),
    });
  } else if (route === '/map') {
    screenHandle = renderMapScreen(shell.main, {
      store,
      pack: loadedPack,
      onStartSession: startSession,
      onNavigate: (path) => navigate(path),
      onRefresh: () => renderCurrentRoute(),
    });
  } else if (route === '/record') {
    screenHandle = renderRecordScreen(shell.main, {
      store,
      pack: loadedPack,
      onRefresh: () => renderCurrentRoute(),
    });
  } else if (route === '/settings') {
    screenHandle = renderSettingsScreen(shell.main, {
      store,
      pack: loadedPack,
      isCustomPack,
      swUpdateAvailable,
      onApplySwUpdate: applySwUpdate,
      onPackChanged: async (nextPack) => {
        if (nextPack) {
          loadedPack = nextPack;
          isCustomPack = true;
        } else {
          const latestSettings = await store.getSettings();
          await loadActivePack(latestSettings);
        }
        renderCurrentRoute();
      },
      onThemeChanged: (theme) => {
        applyTheme(theme);
      },
      onNavigate: (path) => navigate(path),
      onRefresh: () => renderCurrentRoute(),
    });
  } else if (route === '/dev/kit') {
    renderKitScreen(shell.main, {
      settings,
      pack: loadedPack,
      onThemeChange: async (theme) => {
        await store.putSettings({ theme });
        applyTheme(theme);
      },
      onNavigate: (path) => navigate(path),
    });
  }

  currentCleanup = () => {
    if (screenHandle?.destroy) screenHandle.destroy();
    shell.destroy();
  };
}

function renderCurrentRoute() {
  if (!router) return;
  renderRoute(router.getCurrent());
}

function handleSessionFinished() {
  if (router && router.getCurrent() === '/today') {
    renderCurrentRoute();
  } else {
    navigate('/today');
  }
}

function checkGlobalStaleSession() {
  const snap = store.snapshot();
  const activeSession = snap.activeSession;
  const staleMin = snap.settings?.session?.staleMin ?? 120;
  const status = detectStaleSession(activeSession, { staleMin });
  if (!status.isStale) return false;

  return openStaleSessionSheet({
    activeSession,
    lastActivityAtMs: status.lastActivityAtMs,
    staleMin: status.staleMin,
    store,
    pack: loadedPack,
    onContinue: async () => {
      await touchActiveSessionActivity();
      if (router && router.getCurrent() !== '/session') {
        renderCurrentRoute();
      }
    },
    onSessionFinished: handleSessionFinished,
    onSessionUndone: () => renderCurrentRoute(),
  });
}

function handleAppVisible() {
  if (document.visibilityState !== 'visible') return;
  const snap = store.snapshot();
  const dayStartHour = snap.settings?.dayStartHour ?? 4;
  const nowVisible = new Date();
  const currentDayKey = getDayKey(nowVisible, dayStartHour);
  const currentCalendarDayKey = getCalendarDayKey(nowVisible);
  if (
    (lastRenderedDayKey && currentDayKey !== lastRenderedDayKey) ||
    (lastRenderedCalendarDayKey && currentCalendarDayKey !== lastRenderedCalendarDayKey)
  ) {
    if (router && router.getCurrent() !== '/session') {
      renderCurrentRoute();
    }
  }
  checkGlobalStaleSession();
}

async function bootstrap() {
  initPressFeedback();
  await store.init();
  await ensureIconSprite();

  const settings = await store.getSettings();
  applyTheme(settings.theme);

  await loadActivePack(settings);

  // Seed fictional demo data on very first launch
  await seedDemoIfNeeded(store, loadedPack);

  router = createRouter((route) => {
    renderRoute(route);
  });
  router.start();

  // Global stale session check on startup and whenever returning to foreground (Design 1-2)
  checkGlobalStaleSession();
  document.addEventListener('visibilitychange', handleAppVisible);
  window.addEventListener('focus', handleAppVisible);

  registerServiceWorker();
}

bootstrap();
