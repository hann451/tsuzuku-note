import { formatElapsed } from '../../domain/daykey.js';
import { t } from '../../i18n/ja.js';
import { createIcon, createTrackShape } from '../icon.js';

/**
 * Compute elapsed milliseconds directly from wall-clock timestamps (never accumulated via setInterval).
 */
export function computeActiveElapsedMs(activeSession, nowMs = Date.now()) {
  if (!activeSession) return 0;
  const startedAtMs = Number(activeSession.startedAtMs) || Date.parse(activeSession.startedAt) || nowMs;
  const pausedMs = Number(activeSession.pausedMs) || 0;
  const currentPause =
    activeSession.pausedAtMs != null ? Math.max(0, nowMs - Number(activeSession.pausedAtMs)) : 0;
  return Math.max(0, nowMs - startedAtMs - pausedMs - currentPause);
}

/**
 * Mount the running session mini-bar above the tab bar.
 * Returns a cleanup function that stops the display tick interval.
 */
export function createMiniBar({ activeSession, onOpenSession, onTogglePause }) {
  const slot = document.createElement('div');
  slot.className = 'minibar-slot';

  const bar = document.createElement('div');
  bar.className = 'minibar';

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'minibar-open pressable';
  openBtn.setAttribute('aria-label', t('session.minibarAria'));

  openBtn.appendChild(createTrackShape(activeSession.trackId || 'exam'));

  const titleEl = document.createElement('span');
  titleEl.className = 'minibar-title';
  titleEl.textContent = activeSession.ref?.title || t('app.name');
  openBtn.appendChild(titleEl);

  const timeEl = document.createElement('span');
  timeEl.className = 'minibar-time tabular';
  if (activeSession.pausedAtMs != null) timeEl.classList.add('is-paused');
  openBtn.appendChild(timeEl);

  openBtn.addEventListener('click', () => onOpenSession());

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'minibar-toggle pressable';
  const isPaused = activeSession.pausedAtMs != null;
  toggleBtn.setAttribute(
    'aria-label',
    isPaused ? t('session.minibarResumeAria') : t('session.minibarPauseAria')
  );
  toggleBtn.appendChild(createIcon(isPaused ? 'play' : 'pause', { size: 18 }));
  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    onTogglePause();
  });

  bar.appendChild(openBtn);
  bar.appendChild(toggleBtn);
  slot.appendChild(bar);

  function renderTick() {
    const ms = computeActiveElapsedMs(activeSession, Date.now());
    const { text } = formatElapsed(ms);
    timeEl.textContent = text;
  }

  renderTick();
  const intervalId = setInterval(renderTick, 250);

  return {
    el: slot,
    destroy() {
      clearInterval(intervalId);
    },
  };
}
