import assert from 'node:assert/strict';
import test from 'node:test';

import {
    FOLD_ARROW, FOLD_ARROW_PRESS, decideChildrenDotsClick, decideFoldArrowAction, decideFoldArrowPress,
} from '../../app/static/js/modules/mode-manager/services/fold-arrow-policy-service.js';

// Every case: [what it is, the press, what it does].
const PRESS_CASES = [
    ['connected', { isLoading: false, isConnected: true }, FOLD_ARROW_PRESS.ACT],
    ['while a view loads', { isLoading: true, isConnected: true }, FOLD_ARROW_PRESS.IGNORE_LOADING],
    ['while disconnected', { isLoading: false, isConnected: false }, FOLD_ARROW_PRESS.REFUSE_DISCONNECTED],
    // Loading comes first.
    ['while a view loads, disconnected', { isLoading: true, isConnected: false }, FOLD_ARROW_PRESS.IGNORE_LOADING],
];

for (const [what, press, action] of PRESS_CASES) {
    test(`a press on a fold arrow, ${what}: ${action}`, () => {
        assert.equal(decideFoldArrowPress(press), action);
    });
}

const open = { isCollapsed: false, canCollapse: true, isSearching: false };
// Every case: [what it is, the arrow, what it does, whether search mode is left].
const ACTION_CASES = [
    ['an open note', open, FOLD_ARROW.COLLAPSE, false],
    ['a collapsed note', { ...open, isCollapsed: true }, FOLD_ARROW.EXPAND, false],
    ['a note with nothing to hide', { ...open, canCollapse: false }, FOLD_ARROW.NOTHING, false],
    // A collapsed note opens even when it is marked as unable to collapse.
    ['a collapsed note that cannot collapse', { ...open, isCollapsed: true, canCollapse: false }, FOLD_ARROW.EXPAND, false],
    ['an open note while searching', { ...open, isSearching: true }, FOLD_ARROW.COLLAPSE, true],
    ['a collapsed note while searching', { ...open, isCollapsed: true, isSearching: true }, FOLD_ARROW.EXPAND, true],
    ['a note with nothing to hide while searching', { ...open, canCollapse: false, isSearching: true }, FOLD_ARROW.NOTHING, true],
];

for (const [what, arrow, action, leavesSearch] of ACTION_CASES) {
    test(`the fold arrow of ${what}: ${action}`, () => {
        assert.deepEqual(decideFoldArrowAction(arrow), { action, leavesSearch });
    });
}

// Every case: [what it is, the click, what it does, whether search mode is left].
const DOTS_CASES = [
    ['a collapsed note', { isCollapsed: true, isSearching: false }, FOLD_ARROW.EXPAND, false],
    ['a note already open', { isCollapsed: false, isSearching: false }, FOLD_ARROW.NOTHING, false],
    ['a collapsed note while searching', { isCollapsed: true, isSearching: true }, FOLD_ARROW.EXPAND, true],
    ['a note already open while searching', { isCollapsed: false, isSearching: true }, FOLD_ARROW.NOTHING, true],
];

for (const [what, click, action, leavesSearch] of DOTS_CASES) {
    test(`a click on the children dots of ${what}: ${action}`, () => {
        assert.deepEqual(decideChildrenDotsClick(click), { action, leavesSearch });
    });
}

test('a fact that is not a boolean is refused', () => {
    assert.throws(() => decideFoldArrowPress({ isLoading: undefined, isConnected: true }), /isLoading must be a boolean/);
    assert.throws(() => decideFoldArrowAction({ ...open, canCollapse: 'false' }), /canCollapse must be a boolean/);
    assert.throws(() => decideChildrenDotsClick({ isCollapsed: null, isSearching: false }), /isCollapsed must be a boolean/);
});
