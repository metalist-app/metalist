import assert from 'node:assert/strict';
import test from 'node:test';

import { listChangedDuringRequest, whileMarkedPending } from '../../app/static/js/modules/mode-manager/services/infinite-scroll-band-check.js';

test('notes deleted elsewhere during a band request count as a changed list, not a blocked scroll', () => {
    // Another tab (or a direct request) deleted roots: this view's counter did not move, the total did.
    assert.equal(listChangedDuringRequest({ uuidBefore: 'a', uuidAfter: 'a', totalBefore: 40, totalAfter: 25 }), true);
    // A change this view made itself.
    assert.equal(listChangedDuringRequest({ uuidBefore: 'a', uuidAfter: 'b', totalBefore: 40, totalAfter: 40 }), true);
    // Nothing changed: the band check applies.
    assert.equal(listChangedDuringRequest({ uuidBefore: 'a', uuidAfter: 'a', totalBefore: 40, totalAfter: 40 }), false);
});

test('a band request that is rejected leaves no "request under way" mark behind', async () => {
    const state = { pendingFetch: false, lastFetchTime: 0 };
    const refusal = new Error('Authentication required');
    const marks = [];
    await assert.rejects(whileMarkedPending(state, async () => {
        marks.push(state.pendingFetch);
        throw refusal;
    }), refusal);
    assert.deepEqual(marks, [true], 'the mark is set while the request is out');
    assert.equal(state.pendingFetch, false, 'and off again once it was rejected');
});

test('a band request that succeeds takes its mark off too', async () => {
    const state = { pendingFetch: false, lastFetchTime: 0 };
    await whileMarkedPending(state, async () => {});
    assert.equal(state.pendingFetch, false);
});
