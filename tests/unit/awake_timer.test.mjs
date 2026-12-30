import assert from 'node:assert/strict';
import test from 'node:test';

import {afterAwakeTime} from '../../app/static/js/modules/awake-timer.js';

// The command gate's alarm for a command that never finishes counts the time the page is awake.
// One timer for the whole time fell due while a tab slept, and the page woke to "Something went
// wrong" over a command that was fine (2026-12-25).

const LIMIT_SECONDS = 15;
const SECOND_MS = 1000;

function started(t, awakeMs) {
    t.mock.timers.enable({apis: ['setTimeout']});
    const overdue = t.mock.fn();
    const cancel = afterAwakeTime(awakeMs, overdue);
    return {
        cancel,
        fired: () => overdue.mock.callCount(),
        awake: (seconds) => { for (let n = 0; n < seconds; n += 1) t.mock.timers.tick(SECOND_MS); },
        // Every timer that fell due meanwhile runs once the page wakes; none ran before.
        asleep: (seconds) => t.mock.timers.tick(seconds * SECOND_MS),
    };
}

test('it runs once the page has been awake that long, and only once', (t) => {
    const timer = started(t, LIMIT_SECONDS * SECOND_MS);
    timer.awake(LIMIT_SECONDS - 1);
    assert.equal(timer.fired(), 0);
    timer.awake(1);
    assert.equal(timer.fired(), 1);
    timer.awake(LIMIT_SECONDS);
    assert.equal(timer.fired(), 1);
});

test('a sleep of any length counts as one second', (t) => {
    const timer = started(t, LIMIT_SECONDS * SECOND_MS);
    timer.asleep(8 * 24 * 3600);
    assert.equal(timer.fired(), 0);
    timer.awake(LIMIT_SECONDS - 2);
    assert.equal(timer.fired(), 0);
    timer.awake(1);
    assert.equal(timer.fired(), 1, 'a command that is stuck is still called stuck');
});

test('a time that is not whole seconds ends when it says', (t) => {
    const timer = started(t, 1500);
    timer.awake(1);
    assert.equal(timer.fired(), 0);
    t.mock.timers.tick(499);
    assert.equal(timer.fired(), 0);
    t.mock.timers.tick(1);
    assert.equal(timer.fired(), 1);
});

test('cancelled in a later step, it never runs', (t) => {
    const timer = started(t, LIMIT_SECONDS * SECOND_MS);
    timer.awake(3);
    timer.cancel();
    timer.awake(LIMIT_SECONDS);
    assert.equal(timer.fired(), 0);
});

test('a time of nothing is refused', () => {
    for (const awakeMs of [0, -1, NaN, Infinity]) assert.throws(() => afterAwakeTime(awakeMs, () => {}));
});
