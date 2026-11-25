import assert from 'node:assert/strict';
import test from 'node:test';

import {
    FILTER_CHIP_CLICK, decideFilterChipClick, refusesClickWhileDisconnected,
} from '../../app/static/js/modules/mode-manager/services/page-press-policy-service.js';

const CHIP_CASES = [
    ['elsewhere', { isOnChip: false, isOnClear: false }, FILTER_CHIP_CLICK.PASS],
    ['on the chip', { isOnChip: true, isOnClear: false }, FILTER_CHIP_CLICK.TAKE],
    ['on its ×', { isOnChip: true, isOnClear: true }, FILTER_CHIP_CLICK.CLEAR],
];

for (const [what, facts, expected] of CHIP_CASES) {
    test(`filter chip click: ${what}`, () => {
        assert.equal(decideFilterChipClick(facts), expected);
    });
}

// A click on nothing that needs the server.
const ELSEWHERE = Object.freeze({
    isConnected: false, isOnNoteText: false, isOnAddNote: false, isOnFoldArrow: false, isOnChildrenDots: false,
});

const DISCONNECTED_CASES = [
    ['elsewhere (the search box)', ELSEWHERE, false],
    ['on a note\'s text', { ...ELSEWHERE, isOnNoteText: true }, true],
    ['on the +', { ...ELSEWHERE, isOnAddNote: true }, true],
    ['on a fold arrow', { ...ELSEWHERE, isOnFoldArrow: true }, true],
    ['on a folded note\'s dots', { ...ELSEWHERE, isOnChildrenDots: true }, true],
    ['on a note\'s text, connected', { ...ELSEWHERE, isConnected: true, isOnNoteText: true }, false],
    ['on the +, connected', { ...ELSEWHERE, isConnected: true, isOnAddNote: true }, false],
];

for (const [what, facts, expected] of DISCONNECTED_CASES) {
    test(`click while disconnected: ${what}`, () => {
        assert.equal(refusesClickWhileDisconnected(facts), expected);
    });
}

test('chip and disconnected clicks refuse a fact that is not a boolean', () => {
    assert.throws(() => decideFilterChipClick({ isOnChip: null, isOnClear: false }), /isOnChip must be a boolean/);
    assert.throws(() => refusesClickWhileDisconnected({ ...ELSEWHERE, isOnAddNote: 'x' }), /isOnAddNote must be a boolean/);
});
