import assert from 'node:assert/strict';
import test from 'node:test';

import { AppClock } from '../../app/static/js/modules/clock.js';
import { BackgroundScheduler } from '../../app/static/js/modules/background-scheduler.js';
import { takeTurn } from '../../app/static/js/modules/mode-manager/services/turns.js';

test('BackgroundScheduler runs due tasks in fair round-robin order and honors free-turn and visibility gates', async (t) => {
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
    assert.deepEqual(ran, ['fast:250', 'heartbeat:500', 'fast:500']);

    let releaseTurn;
    const held = new Promise((resolve) => { releaseTurn = resolve; });
    const pendingTurn = takeTurn('held-command', () => held);
    await AppClock.advanceAsync(500);
    assert.deepEqual(ran, ['fast:250', 'heartbeat:500', 'fast:500', 'heartbeat:1000']);
    releaseTurn();
    await pendingTurn;

    globalThis.document.hidden = true;
    await AppClock.advanceAsync(500);
    assert.deepEqual(ran, ['fast:250', 'heartbeat:500', 'fast:500', 'heartbeat:1000', 'heartbeat:1500']);

    BackgroundScheduler.unregisterAll();
    assert.equal(AppClock.pendingTimerCount(), 0);
});

test('BackgroundScheduler rotates due tasks so a turn-taking poller cannot starve a later poller', async (t) => {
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
    const takeShortTurn = (label) => {
        ran.push(`${label}:${AppClock.monotonicNow()}`);
        void takeTurn(label, () => Promise.resolve());
    };
    BackgroundScheduler.register({
        name: 'poller-a',
        intervalMs: 1000,
        run: () => takeShortTurn('a'),
        requiresFreeTurn: true,
        runWhenHidden: false,
    });
    BackgroundScheduler.register({
        name: 'poller-b',
        intervalMs: 1000,
        run: () => takeShortTurn('b'),
        requiresFreeTurn: true,
        runWhenHidden: false,
    });

    // At t=1000: a runs and takes the turn, so b skips; a rotates behind b.
    // At t=2000: b runs first and takes the turn, so a skips; b rotates behind a.
    // Neither poller is ever starved.
    await AppClock.advanceAsync(2000);
    assert.deepEqual(ran, ['a:1000', 'b:2000']);
});
