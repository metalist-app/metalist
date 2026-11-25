import assert from 'node:assert/strict';
import test from 'node:test';

import {
    TASK_BOX_PRESS, decideTaskBoxPress,
} from '../../app/static/js/modules/mode-manager/services/task-box-press-policy-service.js';

const { PASS, NOTHING, TOGGLE } = TASK_BOX_PRESS;
// Every combination: [connected, note locked or hidden by a search, in an embed, what the press does].
const CASES = [
    [true, false, false, TOGGLE],
    // An embed shows its source and never changes it.
    [true, false, true, NOTHING],
    // A locked or hidden note: the press is not the box's, in an embed or not.
    [true, true, false, PASS],
    [true, true, true, PASS],
    // Disconnected: the same, whatever else holds.
    [false, false, false, PASS],
    [false, false, true, PASS],
    [false, true, false, PASS],
    [false, true, true, PASS],
];

for (const [isConnected, isNoteLockedOrHidden, isInEmbed, does] of CASES) {
    test(`connected ${isConnected}, locked or hidden ${isNoteLockedOrHidden}, in an embed ${isInEmbed}: ${does}`, () => {
        assert.equal(decideTaskBoxPress({ isConnected, isNoteLockedOrHidden, isInEmbed }), does);
    });
}

test('every combination has a row', () => {
    const rows = new Set(CASES.map(([connected, locked, embed]) => `${connected} ${locked} ${embed}`));
    assert.equal(rows.size, 2 ** 3);
});

test('a missing fact is refused', () => {
    assert.throws(() => decideTaskBoxPress({ isConnected: true, isNoteLockedOrHidden: false }), /isInEmbed must be a boolean/);
});
