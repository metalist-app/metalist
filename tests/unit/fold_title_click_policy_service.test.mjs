import assert from 'node:assert/strict';
import test from 'node:test';

import {
    FOLD_TITLE_CLICK, decideFoldTitleClick,
} from '../../app/static/js/modules/mode-manager/services/fold-title-click-policy-service.js';

const { FOLD_HERE_ONLY, REFUSE, FOLD_AND_WRITE } = FOLD_TITLE_CLICK;
// Every combination: [connected, in an embed, note locked or hidden by a search, what the click does].
const CASES = [
    [true, false, false, FOLD_AND_WRITE],
    // A locked or hidden note changes nothing.
    [true, false, true, REFUSE],
    // An embed folds there only, whatever its holder is.
    [true, true, false, FOLD_HERE_ONLY],
    [true, true, true, FOLD_HERE_ONLY],
    // Disconnected, nothing can be written: it folds here only.
    [false, false, false, FOLD_HERE_ONLY],
    [false, false, true, FOLD_HERE_ONLY],
    [false, true, false, FOLD_HERE_ONLY],
    [false, true, true, FOLD_HERE_ONLY],
];

for (const [isConnected, isInEmbed, isNoteLockedOrHidden, does] of CASES) {
    test(`connected ${isConnected}, in an embed ${isInEmbed}, locked or hidden ${isNoteLockedOrHidden}: ${does}`, () => {
        assert.equal(decideFoldTitleClick({ isConnected, isInEmbed, isNoteLockedOrHidden }), does);
    });
}

test('every combination has a row', () => {
    const rows = new Set(CASES.map(([connected, embed, locked]) => `${connected} ${embed} ${locked}`));
    assert.equal(rows.size, 2 ** 3);
});

test('a missing fact is refused', () => {
    assert.throws(() => decideFoldTitleClick({ isConnected: true, isInEmbed: false }), /isNoteLockedOrHidden must be a boolean/);
});
