import assert from 'node:assert/strict';
import test from 'node:test';

import {
    ROBOT_EDIT, decideAddNoteClick, decideOutsidePress, decideRobotEdit, decideSearchFieldPress, decideTrashClick,
} from '../../app/static/js/modules/mode-manager/services/page-press-policy-service.js';

// Every case: [what it is, the press, whether search mode is entered].
const SEARCH_FIELD_CASES = [
    ['reading the list', { isEditing: false, isSearching: false }, true],
    ['editing a note', { isEditing: true, isSearching: false }, true],
    // A note edited while the search field still shows its search.
    ['editing a note, the search showing', { isEditing: true, isSearching: true }, true],
    ['searching already', { isEditing: false, isSearching: true }, false],
];

for (const [what, press, entersSearch] of SEARCH_FIELD_CASES) {
    test(`a press in the search field, ${what}: enters search mode ${entersSearch}`, () => {
        assert.deepEqual(decideSearchFieldPress(press), { entersSearch });
    });
}

const outside = { isOnNote: false, isOnOwnControl: false, isEditing: false, isSearching: false };
const nothing = { leavesEditing: false, leavesSearch: false, isTaken: false };

// Every case: [what it is, the press, what it does].
const OUTSIDE_CASES = [
    ['outside, reading the list', outside, nothing],
    ['outside, editing a note', { ...outside, isEditing: true }, { leavesEditing: true, leavesSearch: false, isTaken: true }],
    ['outside, searching', { ...outside, isSearching: true }, { leavesEditing: false, leavesSearch: true, isTaken: true }],
    ['outside, editing and searching', { ...outside, isEditing: true, isSearching: true },
        { leavesEditing: true, leavesSearch: true, isTaken: true }],

    ['on a note, editing', { ...outside, isOnNote: true, isEditing: true }, nothing],
    ['on a note, searching', { ...outside, isOnNote: true, isSearching: true }, nothing],
    ['on a control of its own, editing', { ...outside, isOnOwnControl: true, isEditing: true }, nothing],
    ['on a control of its own, searching', { ...outside, isOnOwnControl: true, isSearching: true }, nothing],
    ['on a control of its own, editing and searching',
        { ...outside, isOnOwnControl: true, isEditing: true, isSearching: true }, nothing],
    ['on a control inside a note, editing', { ...outside, isOnNote: true, isOnOwnControl: true, isEditing: true }, nothing],
];

for (const [what, press, decided] of OUTSIDE_CASES) {
    test(`a press ${what}`, () => {
        assert.deepEqual(decideOutsidePress(press), decided);
    });
}

test('a press outside is taken exactly when it changed something', () => {
    for (const [what, press] of OUTSIDE_CASES) {
        const decided = decideOutsidePress(press);
        assert.equal(decided.isTaken, decided.leavesEditing || decided.leavesSearch, what);
    }
});

// Every case: [what it is, the press, what it does].
const ROBOT_CASES = [
    ['nothing edited', { isEditingThatNote: false, hasCurrentNote: false }, ROBOT_EDIT.SELECT_NOTE],
    ['another note edited', { isEditingThatNote: false, hasCurrentNote: true }, ROBOT_EDIT.SWITCH_NOTE],
    ['that note edited already', { isEditingThatNote: true, hasCurrentNote: true }, ROBOT_EDIT.NOTHING],
];

for (const [what, press, action] of ROBOT_CASES) {
    test(`a press on a robot count, ${what}: ${action}`, () => {
        assert.equal(decideRobotEdit(press), action);
    });
}

test('a note edited with no current note is refused', () => {
    assert.throws(() => decideRobotEdit({ isEditingThatNote: true, hasCurrentNote: false }), /current note/);
});

test('a fact that is not a boolean is refused', () => {
    assert.throws(() => decideSearchFieldPress({ isEditing: undefined, isSearching: false }), /isEditing must be a boolean/);
    assert.throws(() => decideOutsidePress({ ...outside, isOnNote: null }), /isOnNote must be a boolean/);
    assert.throws(() => decideRobotEdit({ isEditingThatNote: false, hasCurrentNote: 'yes' }), /hasCurrentNote must be a boolean/);
});

test('the trash can deletes the note being edited and leaves search mode', () => {
    assert.deepEqual(decideTrashClick({ hasCurrentNote: true, isSearching: false }), { deletesNote: true, leavesSearch: false });
    assert.deepEqual(decideTrashClick({ hasCurrentNote: false, isSearching: false }), { deletesNote: false, leavesSearch: false });
    assert.deepEqual(decideTrashClick({ hasCurrentNote: true, isSearching: true }), { deletesNote: true, leavesSearch: true });
    assert.deepEqual(decideTrashClick({ hasCurrentNote: false, isSearching: true }), { deletesNote: false, leavesSearch: true });
    assert.throws(() => decideTrashClick({ hasCurrentNote: 'note-1', isSearching: false }), /hasCurrentNote must be a boolean/);
});

test('the + creates a note and leaves search mode, unless disconnected', () => {
    assert.deepEqual(decideAddNoteClick({ isConnected: true, isSearching: false }), { createsNote: true, leavesSearch: false });
    assert.deepEqual(decideAddNoteClick({ isConnected: true, isSearching: true }), { createsNote: true, leavesSearch: true });
    assert.deepEqual(decideAddNoteClick({ isConnected: false, isSearching: false }), { createsNote: false, leavesSearch: false });
    assert.deepEqual(decideAddNoteClick({ isConnected: false, isSearching: true }), { createsNote: false, leavesSearch: false });
    assert.throws(() => decideAddNoteClick({ isConnected: undefined, isSearching: false }), /isConnected must be a boolean/);
});
