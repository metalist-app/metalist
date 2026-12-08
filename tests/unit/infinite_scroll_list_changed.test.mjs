import assert from 'node:assert/strict';
import test from 'node:test';

import { listChangedDuringRequest } from '../../app/static/js/modules/mode-manager/services/infinite-scroll-band-check.js';

test('notes deleted elsewhere during a band request count as a changed list, not a blocked scroll', () => {
    // Another tab (or a direct request) deleted roots: this view's counter did not move, the total did.
    assert.equal(listChangedDuringRequest({ uuidBefore: 'a', uuidAfter: 'a', totalBefore: 40, totalAfter: 25 }), true);
    // A change this view made itself.
    assert.equal(listChangedDuringRequest({ uuidBefore: 'a', uuidAfter: 'b', totalBefore: 40, totalAfter: 40 }), true);
    // Nothing changed: the band check applies.
    assert.equal(listChangedDuringRequest({ uuidBefore: 'a', uuidAfter: 'a', totalBefore: 40, totalAfter: 40 }), false);
});
