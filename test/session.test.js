import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeActiveElapsedMs,
  detectStaleSession,
  isCompactLandscape,
} from '../src/domain/session.js';

test('computeActiveElapsedMs: handles running, paused, resumed, and backward clock safely', () => {
  const start = 1_700_000_000_000;
  // Running for 10 min with 2 min accumulated pause -> 8 min
  assert.equal(
    computeActiveElapsedMs({ startedAtMs: start, pausedMs: 2 * 60000, pausedAtMs: null }, start + 10 * 60000),
    8 * 60000
  );
  // Currently paused since +5 min, checked at +15 min -> stays 5 min
  assert.equal(
    computeActiveElapsedMs({ startedAtMs: start, pausedMs: 0, pausedAtMs: start + 5 * 60000 }, start + 15 * 60000),
    5 * 60000
  );
  // Clock rolled backward (now < startedAt) -> clamped to 0
  assert.equal(
    computeActiveElapsedMs({ startedAtMs: start, pausedMs: 0, pausedAtMs: null }, start - 60000),
    0
  );
});

test('P1-3: detectStaleSession triggers only when running AND both elapsed and idle >= staleMin', () => {
  const start = 1_700_000_000_000;
  const min = 60000;

  // Both elapsed (130m) and idle (130m) >= 120m -> stale
  const stale = detectStaleSession(
    { startedAtMs: start, pausedMs: 0, pausedAtMs: null, lastActivityAtMs: start },
    { staleMin: 120, nowMs: start + 130 * min }
  );
  assert.equal(stale.isStale, true);
  assert.equal(stale.lastActivityAtMs, start);

  // Elapsed 130m, but user touched activity 10m ago -> NOT stale
  const recentActivity = detectStaleSession(
    { startedAtMs: start, pausedMs: 0, pausedAtMs: null, lastActivityAtMs: start + 120 * min },
    { staleMin: 120, nowMs: start + 130 * min }
  );
  assert.equal(recentActivity.isStale, false);

  // Paused session even after 5 hours -> NOT stale
  const paused = detectStaleSession(
    { startedAtMs: start, pausedMs: 0, pausedAtMs: start + 10 * min, lastActivityAtMs: start },
    { staleMin: 120, nowMs: start + 300 * min }
  );
  assert.equal(paused.isStale, false);

  // No active session -> NOT stale
  assert.equal(detectStaleSession(null, { staleMin: 120, nowMs: start }).isStale, false);
});

test('P1-6: isCompactLandscape matches iPhone landscape only, never iPad or portrait', () => {
  assert.equal(isCompactLandscape(852, 393), true); // iPhone 15 Pro landscape
  assert.equal(isCompactLandscape(667, 375), true); // iPhone SE landscape
  assert.equal(isCompactLandscape(390, 844), false); // iPhone portrait
  assert.equal(isCompactLandscape(1180, 820), false); // iPad Air landscape
  assert.equal(isCompactLandscape(820, 1180), false); // iPad Air portrait
  assert.equal(isCompactLandscape(1024, 768), false); // iPad landscape
  assert.equal(isCompactLandscape(1280, 800), false); // Desktop landscape
});
