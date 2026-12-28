import { loadPack } from './content/loader.js';
import {
  formatLocalISO,
  getCalendarDayKey,
  getDayKey,
  shouldRerenderOnVisible,
} from './domain/daykey.js';
import { clearDemoData, restoreDemoData, seedDemoIfNeeded } from './domain/demo.js';
import { runDeadlineSync, shouldAutoSyncOnVisible } from './domain/deadline-sync.js';
import { createId } from './domain/id.js';
import { PASS_RULE_VERSION } from './domain/mastery.js';
import { computeTodayOneMove, syncMinLineFromPlan } from './domain/phase.js';
import { QUIZ_LOG_KEY, QUIZ_WRONG_KEY } from './domain/quiz.js';
import {
  normalizeAndPersistUnitPassStates,
  shouldShowQuizImportBanner,
  syncAndBridgeQuizResults,
} from './domain/quizBridge.js';
import { detectStaleSession } from './domain/session.js';
import { createSwUpdateManager } from './domain/sw.js';
import { t } from './i18n/ja.js';
import { createRouter, navigate } from './router.js';
import { store } from './store/index.js';
import { ensureIconSprite } from './ui/icon.js';
import { initPressFeedback } from './ui/press.js';
import { showToast } from './ui/components/toast.js';
import { renderKeypointsScreen } from './ui/screens/keypoints.js';
import { renderKitScreen } from './ui/screens/kit.js';
import { renderMapScreen } from './ui/screens/map.js';
import { renderOnboardingScreen } from './ui/screens/onboarding.js';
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
let swRegistration = null;
let lastRenderedRoute = null;
let lastRenderedDayKey = null;
let lastRenderedCalendarDayKey = null;
let pendingExpandRect = null;
let onboardingOverlayStep = null;

function shouldShowOnboarding(snap) {
  if (onboardingOverlayStep != null) return true;
  const meta = snap?.meta || {};
  if (meta.onboardingCompleted || meta.demoMode || meta.demoCleared) return false;
  const hasAnyData =
    (snap.tasks || []).length > 0 ||
    (snap.sessions || []).length > 0 ||
    (snap.unitProgress || []).length > 0 ||
    (snap.todos || []).length > 0;
  return !hasAnyData;
}

function syncThemeColorMeta(theme = 'system') {
  if (typeof document === 'undefined') return;
  const prefersDark = Boolean(
    globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.matches
  );
  const effectiveDark = theme === 'dark' || (theme !== 'light' && prefersDark);
  const color = effectiveDark ? '#0E0E0E' : '#F6F6F3';

  let metas = Array.from(document.querySelectorAll('meta[name="theme-color"]'));
  if (metas.length === 0) {
    const m = document.createElement('meta');
    m.setAttribute('name', 'theme-color');
    document.head.appendChild(m);
    metas = [m];
  }
  if (theme === 'light' || theme === 'dark') {
    // Manual override: keep a single unconditional theme-color meta matching the chosen theme
    const primary = metas[0];
    primary.removeAttribute('media');
    primary.setAttribute('content', color);
    for (let i = 1; i < metas.length; i += 1) {
      metas[i].remove();
    }
  } else {
    // System theme: restore light/dark media metas and keep active color synced
    const primary = metas[0];
    primary.setAttribute('media', '(prefers-color-scheme: light)');
    primary.setAttribute('content', '#F6F6F3');
    let darkMeta = metas[1];
    if (!darkMeta) {
      darkMeta = document.createElement('meta');
      darkMeta.setAttribute('name', 'theme-color');
      primary.after(darkMeta);
    }
    darkMeta.setAttribute('media', '(prefers-color-scheme: dark)');
    darkMeta.setAttribute('content', '#0E0E0E');
    for (let i = 2; i < metas.length; i += 1) {
      metas[i].remove();
    }
  }
}

function applyTheme(theme = 'system') {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') {
    root.dataset.theme = theme;
  } else {
    delete root.dataset.theme;
  }
  syncThemeColorMeta(theme);
}

function isSwDisabledByQuery() {
  const searchParams = new URLSearchParams(window.location.search || '');
  if (searchParams.get('nosw') === '1') return true;
  const hashQuery = (window.location.hash || '').split('?')[1] || '';
  const hashParams = new URLSearchParams(hashQuery);
  return hashParams.get('nosw') === '1';
}

const swUpdateManager = createSwUpdateManager({
  getCurrentRoute: () => (router ? router.getCurrent() : null),
  getActiveSession: () => store.getActiveSession(),
  hasOpenDialog: () => Boolean(document.querySelector('dialog[open]:not(.is-closing)')),
  onShowBanner: () => renderCurrentRoute(),
  onReload: () => window.location.reload(),
});

function tryAutoApplyWaitingSw() {
  return swUpdateManager.tryAutoApply();
}

function notifySwWaiting(worker) {
  swUpdateManager.notifyWaiting(worker);
}

function applySwUpdate() {
  swUpdateManager.applyManually();
}

async function checkSwUpdateOnVisible() {
  if (document.visibilityState !== 'visible') return;
  if (swRegistration) {
    try {
      await swRegistration.update();
    } catch {
      // Offline or transient failure: still re-evaluate any already-waiting worker
    }
    if (swRegistration.waiting && navigator.serviceWorker.controller && !swUpdateManager.hasWaiting()) {
      notifySwWaiting(swRegistration.waiting);
    }
  }
  tryAutoApplyWaitingSw();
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
    swUpdateManager.handleControllerChange();
  });

  const doRegister = async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      swRegistration = reg;
      // Trigger an explicit update check on startup (iOS PWA update checks can lag)
      reg.update().catch(() => {});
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

async function startSession({ trackId, ref, prevPosition = null, expandRect = null, fromOnboarding = false }) {
  const existing = store.getActiveSession();
  if (existing) {
    pendingExpandRect = expandRect || null;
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
    fromOnboarding: Boolean(fromOnboarding),
  };
  await store.setActiveSession(activeSession);
  pendingExpandRect = expandRect || null;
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

  const isRouteChanged = lastRenderedRoute !== null && lastRenderedRoute !== route;
  lastRenderedRoute = route;

  applyTheme(settings.theme);

  // Usable2 O-1/O-2: 1-screen Onboarding when empty and not completed
  if (route !== '/session' && route !== '/dev/kit' && shouldShowOnboarding(snap)) {
    document.body.classList.add('is-fullscreen');
    document.body.classList.remove('has-minibar');
    const handle = renderOnboardingScreen(appRoot, {
      pack: loadedPack,
      onSelectSample: async () => {
        onboardingOverlayStep = null;
        await seedDemoIfNeeded(store, loadedPack);
        renderCurrentRoute();
      },
      onFinishAndStart: async ({ examDate, unit, expandRect }) => {
        onboardingOverlayStep = null;
        if (store.snapshot().meta?.demoMode) {
          await clearDemoData(store, { includeTrialSessions: true });
        }
        if (examDate !== undefined) {
          await store.putSettings({ examDate: examDate || null });
        }
        await store.putMeta({ onboardingCompleted: true, demoMode: false, demoCleared: true });
        await startSession({
          trackId: 'exam',
          ref: unit
            ? { type: 'unit', id: unit.id, packId: loadedPack?.packId || 'fe-sample', title: unit.title }
            : { type: 'minline', title: 'まずは5分だけ' },
          expandRect,
          fromOnboarding: true,
        });
      },
      onChooseFromMap: async () => {
        onboardingOverlayStep = null;
        if (store.snapshot().meta?.demoMode) {
          await clearDemoData(store, { includeTrialSessions: true });
        }
        await store.putMeta({ onboardingCompleted: true, demoMode: false, demoCleared: true });
        navigate('/map');
      },
      onSkipToToday: async ({ examDate }) => {
        onboardingOverlayStep = null;
        if (store.snapshot().meta?.demoMode) {
          await clearDemoData(store, { includeTrialSessions: true });
        }
        if (examDate !== undefined) {
          await store.putSettings({ examDate: examDate || null });
        }
        await store.putMeta({ onboardingCompleted: true, demoMode: false, demoCleared: true });
        renderCurrentRoute();
      },
    });
    currentCleanup = () => handle.destroy();
    return;
  }

  // Full-screen Session route (no tab bar, no mini-bar)
  if (route === '/session') {
    document.body.classList.add('is-fullscreen');
    document.body.classList.remove('has-minibar');
    const expandRect = pendingExpandRect;
    pendingExpandRect = null;
    const handle = renderSessionScreen(appRoot, {
      store,
      pack: loadedPack,
      isEntering: isRouteChanged,
      expandRect,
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

  const swUpdateAvailable = swUpdateManager.hasWaiting();

  const shell = createShell({
    route,
    settings,
    pack: loadedPack,
    activeSession,
    swUpdateAvailable,
    onApplySwUpdate: applySwUpdate,
    onNavigate: (path) => navigate(path),
    onOpenSession: () => navigate('/session', { transition: true }),
    onTogglePause: () => toggleActiveSessionPause({ rerender: true }),
  });

  if (isRouteChanged) {
    shell.main.classList.add('is-entering');
  }

  appRoot.appendChild(shell.el);

  let screenHandle = null;

  if (route === '/today') {
    screenHandle = renderTodayScreen(shell.main, {
      store,
      pack: loadedPack,
      onStartSession: startSession,
      onNavigate: (path) => navigate(path),
      onOpenPlanSegment: (seg) => {
        setPlanActiveSegment(seg);
        navigate('/plan');
      },
      onStartOwnFromDemo: () => {
        onboardingOverlayStep = 2;
        renderCurrentRoute();
      },
      onClearDemo: async ({ includeTrialSessions = true } = {}) => {
        const receipt = await clearDemoData(store, { includeTrialSessions });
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
      pack: loadedPack,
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
      onSyncNow: () => runDeadlineSync({ store, reason: 'manual' }),
      onNavigate: (path) => navigate(path),
      onRefresh: () => renderCurrentRoute(),
    });
  } else if (route === '/keypoints') {
    screenHandle = renderKeypointsScreen(shell.main, {
      store,
      pack: loadedPack,
      onNavigate: (path) => navigate(path),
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
    onSessionDiscarded: handleSessionFinished,
    onSessionUndone: () => renderCurrentRoute(),
  });
}

async function syncTodayMinLineFromPlan() {
  if (!loadedPack) return;
  try {
    const snap = store.snapshot();
    const settings = snap.settings || {};
    const dayStartHour = settings.dayStartHour ?? 4;
    const todayKey = getDayKey(new Date(), dayStartHour);
    const deferredUnitIds = Array.isArray(settings.deferredUnitIds) ? settings.deferredUnitIds : [];
    const oneMove = computeTodayOneMove({
      pack: loadedPack,
      unitProgress: snap.unitProgress || [],
      quizAttempts: snap.quizAttempts || [],
      mockResults: snap.mockResults || [],
      sessions: snap.sessions || [],
      dayLogs: snap.dayLogs || [],
      settings,
      todayKey,
      dayStartHour,
      deferredUnitIds,
    });
    await syncMinLineFromPlan(store, { todayKey, oneMove });
  } catch {
    // Non-fatal
  }
}

async function syncExternalQuizLogs({ rerender = false, announce = true } = {}) {
  if (!loadedPack) return { added: 0 };
  try {
    const snap = store.snapshot();
    const dayStartHour = snap.settings?.dayStartHour ?? 4;
    const res = await syncAndBridgeQuizResults(store, loadedPack, {
      urlOrHash: window.location.href,
      dayStartHour,
    });
    if (res.added > 0) {
      await store.putMeta({
        lastQuizOpenedAt: null,
        lastQuizSyncedAt: formatLocalISO(new Date()),
      });
      await syncTodayMinLineFromPlan();
      if (rerender) renderCurrentRoute();
      if (announce) {
        showToast(`クイズ ${res.added}問を反映しました`, {
          actionLabel: '見る',
          durationMs: 5000,
          onAction: () => navigate('/map'),
        });
      }
    } else if (rerender) {
      const latestSnap = store.snapshot();
      if (
        shouldShowQuizImportBanner({
          meta: latestSnap.meta,
          quizAttempts: latestSnap.quizAttempts,
          syncAdded: 0,
        })
      ) {
        renderCurrentRoute();
      }
    }
    return res;
  } catch (err) {
    console.warn('Quiz log sync skipped:', err);
    return { added: 0 };
  }
}

const SYNC_RERENDER_ROUTES = new Set(['/today', '/plan', '/settings']);

function kickDeadlineSync(reason) {
  runDeadlineSync({ store, reason })
    .then((res) => {
      if (!res?.changed) return;
      const route = router ? router.getCurrent() : null;
      if (!SYNC_RERENDER_ROUTES.has(route)) return;
      if (document.querySelector('dialog[open]:not(.is-closing)')) return;
      renderCurrentRoute();
    })
    .catch(() => {
      // Silent failure: keep previous data without toast or console warning
    });
}

function handleAppVisible() {
  if (document.visibilityState !== 'visible') return;
  syncExternalQuizLogs({ rerender: true, announce: true });
  const snap = store.snapshot();
  // P0-4d: If returning while a session is running, open Session directly instead of minibar
  if (
    snap.activeSession &&
    router &&
    router.getCurrent() !== '/session' &&
    !document.querySelector('dialog[open]:not(.is-closing)')
  ) {
    navigate('/session');
    return;
  }
  if (
    snap.settings?.deadlineSync?.url &&
    shouldAutoSyncOnVisible(snap.meta?.deadlineSync, Date.now())
  ) {
    kickDeadlineSync('visible');
  }
  const dayStartHour = snap.settings?.dayStartHour ?? 4;
  if (
    shouldRerenderOnVisible({
      lastRenderedDayKey,
      lastRenderedCalendarDayKey,
      now: new Date(),
      dayStartHour,
      currentRoute: router ? router.getCurrent() : null,
    })
  ) {
    renderCurrentRoute();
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

  // Sync same-origin quiz logs & optional `#r=` hash results and bridge to unitProgress before initial render
  const initialSync = loadedPack
    ? await syncAndBridgeQuizResults(store, loadedPack, {
        urlOrHash: window.location.href,
        dayStartHour: settings?.dayStartHour ?? 4,
      }).catch(() => ({ added: 0, updatedUnits: [] }))
    : { added: 0, updatedUnits: [] };

  // 0-4: Normalize unit pass states right after initial quiz sync (idempotent)
  const normResult = await normalizeAndPersistUnitPassStates(store, loadedPack, {
    dayStartHour: settings?.dayStartHour ?? 4,
  }).catch(() => ({ changed: [], demotedCount: 0, promotedCount: 0 }));

  const metaBeforeNorm = await store.getMeta();
  const shouldToastPassRuleNorm =
    metaBeforeNorm?.passRuleVersion !== PASS_RULE_VERSION && normResult.demotedCount > 0;
  if (metaBeforeNorm?.passRuleVersion !== PASS_RULE_VERSION) {
    await store.putMeta({ passRuleVersion: PASS_RULE_VERSION });
  }

  // Support explicit ?demo=1 preview URL; otherwise empty first launch shows P0-1 onboarding
  const urlParams = new URLSearchParams(window.location.search || '');
  if (urlParams.get('demo') === '1') {
    await seedDemoIfNeeded(store, loadedPack);
  }

  router = createRouter((route) => {
    tryAutoApplyWaitingSw();
    renderRoute(route);
  });
  router.start();

  // P0-4d: If opening back into the app while a session is active, go straight to /session
  if (store.getActiveSession() && router.getCurrent() !== '/session') {
    navigate('/session');
  }

  // 0-4: One-time toast when pass rule normalization reverted self-eval/borderline passes
  if (shouldToastPassRuleNorm) {
    showToast(t('passRule.normalizedToast', { n: normResult.demotedCount }), {
      durationMs: 6000,
    });
  }

  // P0-3d: Notify when startup synced new quiz answers
  if (initialSync && initialSync.added > 0) {
    await store.putMeta({
      lastQuizOpenedAt: null,
      lastQuizSyncedAt: formatLocalISO(new Date()),
    });
    await syncTodayMinLineFromPlan();
    showToast(`クイズ ${initialSync.added}問を反映しました`, {
      actionLabel: '見る',
      durationMs: 5000,
      onAction: () => navigate('/map'),
    });
  }

  // Global stale session check on startup and whenever returning to foreground (Design 1-2)
  checkGlobalStaleSession();
  kickDeadlineSync('startup');
  document.addEventListener('visibilitychange', () => {
    handleAppVisible();
    checkSwUpdateOnVisible();
  });
  window.addEventListener('focus', handleAppVisible);
  window.addEventListener('storage', (e) => {
    if (e.key === QUIZ_LOG_KEY || e.key === QUIZ_WRONG_KEY) {
      syncExternalQuizLogs({ rerender: true });
    }
  });

  registerServiceWorker();
}

bootstrap();
