import test from 'node:test';
import assert from 'node:assert/strict';
import { createSwUpdateManager } from '../src/domain/sw.js';

function createFakeWorker() {
  const messages = [];
  return {
    messages,
    postMessage(msg) {
      messages.push(msg);
    },
  };
}

test('SW-04: createSwUpdateManager sends SKIP_WAITING once when safe, shows banner when busy, and never reloads in /session', () => {
  // (a) /today, no activeSession, no open dialog -> posts SKIP_WAITING once
  {
    let banners = 0;
    const worker = createFakeWorker();
    const mgr = createSwUpdateManager({
      getCurrentRoute: () => '/today',
      getActiveSession: () => null,
      hasOpenDialog: () => false,
      onShowBanner: () => {
        banners += 1;
      },
    });
    assert.equal(mgr.notifyWaiting(worker), true);
    assert.equal(worker.messages.length, 1);
    assert.deepEqual(worker.messages[0], { type: 'SKIP_WAITING' });
    assert.equal(banners, 0);
    // Calling again never sends a second time
    assert.equal(mgr.notifyWaiting(worker), false);
    assert.equal(mgr.tryAutoApply(), false);
    assert.equal(worker.messages.length, 1);
  }

  // (b) + (d) Minimized activeSession on /today -> shows banner without SKIP_WAITING;
  // once session ends and route changes -> sends SKIP_WAITING exactly once
  {
    let route = '/today';
    let activeSession = { id: 's_1', trackId: 'exam' };
    let banners = 0;
    const worker = createFakeWorker();
    const mgr = createSwUpdateManager({
      getCurrentRoute: () => route,
      getActiveSession: () => activeSession,
      hasOpenDialog: () => false,
      onShowBanner: () => {
        banners += 1;
      },
    });

    assert.equal(mgr.notifyWaiting(worker), false);
    assert.equal(worker.messages.length, 0);
    assert.equal(banners, 1);
    assert.equal(mgr.hasWaiting(), true);

    // Session finishes and user navigates
    activeSession = null;
    route = '/plan';
    assert.equal(mgr.tryAutoApply(), true);
    assert.equal(worker.messages.length, 1);
    assert.deepEqual(worker.messages[0], { type: 'SKIP_WAITING' });
    assert.equal(mgr.hasWaiting(), false);
    assert.equal(mgr.tryAutoApply(), false);
    assert.equal(worker.messages.length, 1);
  }

  // (c) controllerchange while on /session -> does NOT reload; reloads when on /today once
  {
    let route = '/session';
    let reloads = 0;
    const mgr = createSwUpdateManager({
      getCurrentRoute: () => route,
      getActiveSession: () => null,
      hasOpenDialog: () => false,
      onReload: () => {
        reloads += 1;
      },
    });
    assert.equal(mgr.handleControllerChange(), false);
    assert.equal(reloads, 0);

    route = '/today';
    assert.equal(mgr.handleControllerChange(), true);
    assert.equal(reloads, 1);
    // Never reloads twice
    assert.equal(mgr.handleControllerChange(), false);
    assert.equal(reloads, 1);
  }
});
