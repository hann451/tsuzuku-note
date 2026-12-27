import { resolveTrackLabel } from '../../content/loader.js';
import { formatElapsed, formatTimeHHMM } from '../../domain/daykey.js';
import { t } from '../../i18n/ja.js';
import { createIcon } from '../icon.js';
import { computeActiveElapsedMs } from '../components/minibar.js';

let wakeLockNoticeShown = false;

const SHIFT_STEPS = [
  [0, 0],
  [2, 0],
  [2, 2],
  [0, 2],
  [-2, 2],
  [-2, 0],
  [-2, -2],
  [0, -2],
];

/**
 * Render Desk Clock Mode overlay (Design 1-2, 4-3, 6-4).
 * - Always pure black background (#000000) regardless of theme.
 * - Large current time HH:MM + elapsed time & title (side-by-side when height < 420px).
 * - Controls fade out after 5s; tapping anywhere restores them.
 * - Shifts content by ±2px every minute for OLED burn-in protection.
 * - Requests Screen Wake Lock, re-acquires on visibilitychange, releases on exit.
 *   Shows guidance notice at most once if Wake Lock is unavailable or rejected.
 */
export function renderClockMode(
  container,
  { store, pack, onExitClock, onTogglePause, onRequestEnd }
) {
  const snap = store.snapshot();
  const activeSession = snap.activeSession;
  const settings = snap.settings || {};

  const screen = document.createElement('div');
  screen.className = 'clock-screen';
  screen.setAttribute('role', 'region');
  screen.setAttribute('aria-label', t('session.clockMode'));

  const trackLabel = resolveTrackLabel(activeSession?.trackId || 'exam', settings, pack);
  const title = activeSession?.ref?.title || trackLabel;

  // Top controls (fade out after 5s)
  const topControls = document.createElement('div');
  topControls.className = 'clock-controls clock-controls--top';

  const exitBtn = document.createElement('button');
  exitBtn.type = 'button';
  exitBtn.className = 'clock-btn clock-exit-btn pressable';
  exitBtn.setAttribute('aria-label', t('clock.exitClockAria'));
  exitBtn.append(
    createIcon('x', { size: 18 }),
    document.createTextNode(t('clock.exitClock'))
  );
  exitBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    onExitClock();
  });
  topControls.appendChild(exitBtn);

  // Main clock display (burn-in shift target)
  const display = document.createElement('div');
  display.className = 'clock-display';

  const timeEl = document.createElement('div');
  timeEl.className = 'clock-now tabular';
  timeEl.setAttribute('aria-label', t('session.currentTimeAria'));

  const metaWrap = document.createElement('div');
  metaWrap.className = 'clock-meta';

  const elapsedEl = document.createElement('div');
  elapsedEl.className = 'clock-elapsed tabular';
  elapsedEl.setAttribute('aria-label', t('session.elapsedAria'));

  const titleEl = document.createElement('div');
  titleEl.className = 'clock-title';
  titleEl.textContent = title;

  metaWrap.append(elapsedEl, titleEl);
  display.append(timeEl, metaWrap);

  // Wake Lock failure notice slot (shown at most once, dimmed after 3s per UX §13 C5)
  const noticeSlot = document.createElement('div');
  noticeSlot.className = 'clock-notice-slot';
  let noticeDimTimer = null;

  function showWakeLockNoticeOnce() {
    if (wakeLockNoticeShown) return;
    wakeLockNoticeShown = true;
    const notice = document.createElement('div');
    notice.className = 'clock-notice';
    notice.setAttribute('role', 'status');

    const msg = document.createElement('span');
    msg.textContent = t('clock.wakeLockHint');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'clock-notice-close pressable';
    closeBtn.textContent = t('clock.wakeLockDismiss');
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (noticeDimTimer) {
        clearTimeout(noticeDimTimer);
        noticeDimTimer = null;
      }
      notice.remove();
    });

    notice.append(msg, closeBtn);
    noticeSlot.appendChild(notice);
    noticeDimTimer = setTimeout(() => {
      noticeDimTimer = null;
      notice.classList.add('is-dimmed');
    }, 3000);
  }

  // Bottom controls (Pause/Resume + End; fade out after 5s)
  const bottomControls = document.createElement('div');
  bottomControls.className = 'clock-controls clock-controls--bottom';

  const pauseBtn = document.createElement('button');
  pauseBtn.type = 'button';
  pauseBtn.className = 'clock-btn clock-btn--primary pressable';

  const endBtn = document.createElement('button');
  endBtn.type = 'button';
  endBtn.className = 'clock-btn pressable';
  endBtn.textContent = t('session.end');

  pauseBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    resetControlsTimer();
    await onTogglePause();
    renderTick();
  });

  endBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    resetControlsTimer();
    onRequestEnd();
  });

  bottomControls.append(pauseBtn, endBtn);

  screen.append(topControls, display, noticeSlot, bottomControls);
  container.appendChild(screen);

  // Controls fade-out after 5s of inactivity, restore on tap
  let hideTimer = null;
  function showControls() {
    screen.classList.remove('is-controls-hidden');
  }
  function resetControlsTimer() {
    showControls();
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      screen.classList.add('is-controls-hidden');
    }, 5000);
  }

  screen.addEventListener('click', () => {
    resetControlsTimer();
  });

  // Render clock & elapsed time
  function renderTick() {
    const cur = store.getActiveSession() || activeSession;
    const now = new Date();
    timeEl.textContent = formatTimeHHMM(now);
    if (cur) {
      const ms = computeActiveElapsedMs(cur, now.getTime());
      const { text } = formatElapsed(ms);
      const isPaused = cur.pausedAtMs != null;
      elapsedEl.textContent = text;
      elapsedEl.classList.toggle('is-paused', isPaused);
      pauseBtn.textContent = isPaused ? t('session.resume') : t('session.pause');
    }
  }

  // Burn-in shift: ±2px every 60 seconds
  let shiftIdx = 0;
  function applyBurnInShift() {
    shiftIdx = (shiftIdx + 1) % SHIFT_STEPS.length;
    const [dx, dy] = SHIFT_STEPS[shiftIdx];
    display.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  // Wake Lock lifecycle (Design 6-4)
  let wakeLockSentinel = null;
  let destroyed = false;

  async function requestWakeLock() {
    if (destroyed) return;
    if (!globalThis.navigator?.wakeLock?.request) {
      showWakeLockNoticeOnce();
      return;
    }
    try {
      if (wakeLockSentinel && !wakeLockSentinel.released) return;
      const sentinel = await navigator.wakeLock.request('screen');
      if (destroyed) {
        await sentinel.release().catch(() => {});
        return;
      }
      wakeLockSentinel = sentinel;
      wakeLockSentinel.addEventListener?.('release', () => {
        if (wakeLockSentinel === sentinel) {
          wakeLockSentinel = null;
        }
      });
    } catch {
      showWakeLockNoticeOnce();
    }
  }

  async function releaseWakeLock() {
    if (wakeLockSentinel) {
      try {
        await wakeLockSentinel.release();
      } catch {
        // Ignore release errors
      }
      wakeLockSentinel = null;
    }
  }

  function handleVisibilityChange() {
    if (document.visibilityState === 'visible') {
      renderTick();
      requestWakeLock();
    }
  }

  renderTick();
  resetControlsTimer();
  requestWakeLock();

  const tickId = setInterval(renderTick, 250);
  const shiftId = setInterval(applyBurnInShift, 60000);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  return {
    destroy() {
      destroyed = true;
      clearInterval(tickId);
      clearInterval(shiftId);
      if (hideTimer) clearTimeout(hideTimer);
      if (noticeDimTimer) clearTimeout(noticeDimTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      releaseWakeLock();
    },
  };
}
