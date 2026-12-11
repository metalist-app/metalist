import assert from 'node:assert/strict';
import test from 'node:test';

import { AppClock } from '../../app/static/js/modules/clock.js';
import { UiScope } from '../../app/static/js/modules/ui-scope.js';

test('UiScope cancels child tasks, timers, and LIFO cleanups deterministically on abort', async (t) => {
    t.after(() => AppClock.restoreSystem());
    AppClock.installVirtual({ startEpochMs: 5000, startMonotonicMs: 0 });

    const scope = new UiScope('modal');
    assert.equal(scope.isActive, false);
    assert.equal(scope.signal.aborted, true);

    const { signal: openSignal, generation: openGen } = scope.begin();
    assert.equal(scope.isActive, true);
    assert.equal(openSignal.aborted, false);
    assert.equal(scope.isCurrent(openGen), true);

    const events = [];
    scope.onDispose(() => events.push('cleanup-1'));
    scope.onDispose(() => events.push('cleanup-2'));
    scope.setTimeout(() => events.push('modal-timer'), 100);

    const task1 = scope.replaceTask('search');
    task1.setTimeout(() => events.push('task1-timer'), 50);
    const task1Signal = task1.signal;

    const task2 = scope.replaceTask('search');
    assert.equal(task1Signal.aborted, true);
    assert.equal(task2.signal.aborted, false);

    scope.abort('closed');
    assert.equal(openSignal.aborted, true);
    assert.equal(task2.signal.aborted, true);
    assert.equal(scope.isCurrent(openGen), false);
    assert.deepEqual(events, ['cleanup-2', 'cleanup-1']);

    await AppClock.advanceAsync(500);
    assert.deepEqual(events, ['cleanup-2', 'cleanup-1']);
    assert.equal(AppClock.pendingTimerCount(), 0);
});

test('UiScope restart invalidates prior generation tokens cleanly', (t) => {
    t.after(() => AppClock.restoreSystem());
    AppClock.installVirtual({ startEpochMs: 1000, startMonotonicMs: 0 });

    const scope = new UiScope('find');
    const first = scope.begin();
    const second = scope.begin();
    assert.equal(first.signal.aborted, true);
    assert.equal(scope.isCurrent(first.generation), false);
    assert.equal(second.signal.aborted, false);
    assert.equal(scope.isCurrent(second.generation), true);
    scope.abort('done');
});
