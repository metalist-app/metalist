import assert from 'node:assert/strict';
import test from 'node:test';

import { AppClock } from '../../app/static/js/modules/clock.js';

function createStorage() {
    const entries = new Map();
    return {
        getItem(key) {
            return entries.has(key) ? entries.get(key) : null;
        },
        setItem(key, value) {
            entries.set(key, String(value));
        },
        removeItem(key) {
            entries.delete(key);
        },
        clear() {
            entries.clear();
        },
    };
}

test('CommandGate.runWhenFree serializes behind busy commands and cleans up virtual watchdog timer', async (t) => {
    const originalSessionStorage = globalThis.sessionStorage;
    const originalDocument = globalThis.document;
    t.after(() => {
        AppClock.restoreSystem();
        if (originalSessionStorage === undefined) {
            delete globalThis.sessionStorage;
        } else {
            globalThis.sessionStorage = originalSessionStorage;
        }
        if (originalDocument === undefined) {
            delete globalThis.document;
        } else {
            globalThis.document = originalDocument;
        }
    });

    globalThis.sessionStorage = createStorage();
    globalThis.document = { body: { classList: { add() {}, remove() {} } } };
    const { CommandGate } = await import('../../app/static/js/modules/mode-manager/services/command-gate-service.js');
    const { ModeContextInstance: ModeContext } = await import('../../app/static/js/modules/mode-manager/mode-context.js');

    AppClock.installVirtual({ startEpochMs: 1000, startMonotonicMs: 0 });
    assert.equal(ModeContext.isLoading, false);

    const log = [];
    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });

    const first = CommandGate.run('cmd.first', async () => {
        log.push(`first:start@${AppClock.monotonicNow()}`);
        await firstGate;
        log.push(`first:end@${AppClock.monotonicNow()}`);
        return 'one';
    });

    assert.equal(CommandGate.isBusy(), true);
    assert.equal(AppClock.pendingTimerCount(), 1, 'watchdog timer should be registered on AppClock');

    const second = CommandGate.runWhenFree('cmd.second', async () => {
        log.push(`second@${AppClock.monotonicNow()}`);
        return 'two';
    });

    const dropped = await CommandGate.run('cmd.dropped', async () => {
        log.push('dropped:should-never-run');
    });
    assert.equal(dropped, null);

    await AppClock.advanceAsync(150);
    releaseFirst();
    assert.equal(await first, 'one');
    await AppClock.advanceAsync(50);
    assert.equal(await second, 'two');

    assert.equal(CommandGate.isBusy(), false);
    assert.equal(AppClock.pendingTimerCount(), 0);
    assert.deepEqual(log, ['first:start@0', 'first:end@150', 'second@200']);
});
