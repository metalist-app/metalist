import assert from 'node:assert/strict';
import test from 'node:test';
import {
    cancelDebouncedSearchExecution, isDebouncedSearchPending, scheduleDebouncedSearchExecution, scheduleInputSearch,
} from '../../app/static/js/modules/mode-manager/services/search-debounce-service.js';

function clock(t) {
    const calls = [];
    t.mock.method(globalThis, 'setTimeout', (run, delay) => {
        calls.push({run, delay, cancelled: false});
        return calls.length;
    });
    t.mock.method(globalThis, 'clearTimeout', id => { calls[id - 1].cancelled = true; });
    t.after(cancelDebouncedSearchExecution);
    const executed = [];
    const key = (tabId, at, pasted) => {
        scheduleInputSearch({tabId, at, pasted}, () => executed.push(at));
        return calls.at(-1).delay;
    };
    return {calls, executed, key};
}

test('typing adapts to the longest of only the last three intervals, within the agreed limits', t => {
    const {key, calls, executed} = clock(t);
    const times = [0, 260, 425, 505, 590, 680];
    assert.deepEqual(times.map(at => key('a', at, false)), [300, 300, 300, 300, 198, 120]);
    assert.ok(calls.slice(0, -1).every(call => call.cancelled));
    calls.at(-1).run();
    assert.deepEqual(executed, [680]);
    assert.equal(isDebouncedSearchPending(), false);
    assert.equal(key('a', 900, false), 300);
});

test('a paste, a tab change and explicit cancellation all end the previous typing burst', t => {
    const {key, calls, executed} = clock(t);
    assert.equal(key('a', 0, false), 300);
    assert.equal(key('a', 85, false), 120);
    assert.equal(key('b', 110, false), 300);
    assert.equal(key('b', 150, true), 0);
    calls.at(-1).run();
    assert.deepEqual(executed, [150]);
    assert.equal(key('b', 165, false), 300);
    cancelDebouncedSearchExecution();
    assert.equal(key('b', 200, false), 300);
});

test('waiting for the command gate is independent of typing speed', t => {
    const {key, calls} = clock(t);
    key('a', 0, false);
    key('a', 85, false);
    scheduleDebouncedSearchExecution(50, () => assert.fail('superseded gate retry'));
    assert.equal(calls.at(-1).delay, 50);
    assert.equal(key('a', 140, false), 300);
    assert.equal(calls.at(-2).cancelled, true);
});
