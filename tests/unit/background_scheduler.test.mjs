import assert from 'node:assert/strict';
import test from 'node:test';

import { AppClock } from '../../app/static/js/modules/clock.js';
import { BackgroundScheduler } from '../../app/static/js/modules/background-scheduler.js';
import { takeTurn } from '../../app/static/js/modules/mode-manager/services/turns.js';

test('BackgroundScheduler runs tasks in registration order and honors free-turn and visibility gates', async (t) => {
    const originalDocument = globalThis.document;
    t.after(() => {
        BackgroundScheduler.unregisterAll();
        AppClock.restoreSystem();
        if (originalDocument === undefined) {
            delete globalThis.document;
        } else {
            globalThis.document = originalDocument;
        }
    });

    globalThis.document = { hidden: false };
    AppClock.installVirtual({ startEpochMs: 1000, startMonotonicMs: 0 });

    const ran = [];
    BackgroundScheduler.register({
        name: 'fast-turn-gated',
        intervalMs: 250,
        run: () => ran.push(`fast:${AppClock.monotonicNow()}`),
        requiresFreeTurn: true,
        runWhenHidden: false,
    });
    BackgroundScheduler.register({
        name: 'always-on-heartbeat',
        intervalMs: 500,
        run: () => ran.push(`heartbeat:${AppClock.monotonicNow()}`),
        requiresFreeTurn: false,
        runWhenHidden: true,
    });

    await AppClock.advanceAsync(500);
    assert.deepEqual(ran, ['fast:250', 'fast:500', 'heartbeat:500']);

    let releaseTurn;
    const held = new Promise((resolve) => { releaseTurn = resolve; });
    const pendingTurn = takeTurn('held-command', () => held);
    await AppClock.advanceAsync(500);
    assert.deepEqual(ran, ['fast:250', 'fast:500', 'heartbeat:500', 'heartbeat:1000']);
    releaseTurn();
    await pendingTurn;

    globalThis.document.hidden = true;
    await AppClock.advanceAsync(500);
    assert.deepEqual(ran, ['fast:250', 'fast:500', 'heartbeat:500', 'heartbeat:1000', 'heartbeat:1500']);

    BackgroundScheduler.unregisterAll();
    assert.equal(AppClock.pendingTimerCount(), 0);
});
