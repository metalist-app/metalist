import assert from 'node:assert/strict';
import test from 'node:test';

import {
    MOVE_DRAG_RELEASE, SELECTION_DRAG_PRESS, decideMoveDragRelease, decideSelectionDragPress,
    ignoresClickAfterSelectionDrag, startsMoveDrag,
} from '../../app/static/js/modules/mode-manager/services/note-drag-policy-service.js';

// The main button pressed on the text of a note being viewed.
const ON_TEXT = Object.freeze({
    isMainButton: true,
    isOnOwnControl: false,
    isLoading: false,
    isEditing: false,
    isOnNoteText: true,
    isNoteLockedOrHidden: false,
    isWindowsOwnNote: false,
});

const START_CASES = [
    ['on a viewed note\'s text', ON_TEXT, true],
    ['another button', { ...ON_TEXT, isMainButton: false }, false],
    ['on a link, task box or shell block', { ...ON_TEXT, isOnOwnControl: true }, false],
    ['while loading', { ...ON_TEXT, isLoading: true }, false],
    ['while a note is edited', { ...ON_TEXT, isEditing: true }, false],
    ['off any note\'s text', { ...ON_TEXT, isOnNoteText: false }, false],
    ['on a note locked or hidden by a search', { ...ON_TEXT, isNoteLockedOrHidden: true }, false],
    ['on a floating window\'s own note', { ...ON_TEXT, isWindowsOwnNote: true }, false],
];

for (const [what, facts, expected] of START_CASES) {
    test(`move drag start: ${what}`, () => {
        assert.equal(startsMoveDrag(facts), expected);
    });
}

const RELEASE_CASES = [
    ['a long drag, connected', { isLongEnough: true, isEditing: false, isConnected: true }, MOVE_DRAG_RELEASE.DROP],
    ['too short a drag', { isLongEnough: false, isEditing: false, isConnected: true }, MOVE_DRAG_RELEASE.NOTHING],
    ['too short a drag, disconnected', { isLongEnough: false, isEditing: false, isConnected: false }, MOVE_DRAG_RELEASE.NOTHING],
    ['a note became edited meanwhile', { isLongEnough: true, isEditing: true, isConnected: true }, MOVE_DRAG_RELEASE.NOTHING],
    ['editing and disconnected', { isLongEnough: true, isEditing: true, isConnected: false }, MOVE_DRAG_RELEASE.NOTHING],
    ['disconnected', { isLongEnough: true, isEditing: false, isConnected: false }, MOVE_DRAG_RELEASE.REFUSE_DISCONNECTED],
];

for (const [what, facts, expected] of RELEASE_CASES) {
    test(`move drag release: ${what}`, () => {
        assert.equal(decideMoveDragRelease(facts), expected);
    });
}

// The main button pressed on the text of the note being edited.
const IN_EDITED_TEXT = Object.freeze({
    isMainButton: true, isEditing: true, hasCurrentNote: true, isOnNoteText: true, isOnEditedNote: true,
});

const PRESS_CASES = [
    ['in the edited note\'s text', IN_EDITED_TEXT, SELECTION_DRAG_PRESS.START],
    ['another button', { ...IN_EDITED_TEXT, isMainButton: false }, SELECTION_DRAG_PRESS.NOTHING],
    ['nothing edited', { ...IN_EDITED_TEXT, isEditing: false, isOnEditedNote: false }, SELECTION_DRAG_PRESS.FORGET],
    ['editing with no note named', { ...IN_EDITED_TEXT, hasCurrentNote: false, isOnEditedNote: false }, SELECTION_DRAG_PRESS.FORGET],
    ['off any note\'s text', { ...IN_EDITED_TEXT, isOnNoteText: false, isOnEditedNote: false }, SELECTION_DRAG_PRESS.FORGET],
    ['in another note\'s text', { ...IN_EDITED_TEXT, isOnEditedNote: false }, SELECTION_DRAG_PRESS.FORGET],
];

for (const [what, facts, expected] of PRESS_CASES) {
    test(`selection drag press: ${what}`, () => {
        assert.equal(decideSelectionDragPress(facts), expected);
    });
}

const CLICK_CASES = [
    ['text selected, let go outside the text', { isStillEditingNote: true, hasSelectionInText: true, isReleasedInText: false }, true],
    ['let go inside the text', { isStillEditingNote: true, hasSelectionInText: true, isReleasedInText: true }, false],
    ['nothing selected', { isStillEditingNote: true, hasSelectionInText: false, isReleasedInText: false }, false],
    ['the note is no longer edited', { isStillEditingNote: false, hasSelectionInText: true, isReleasedInText: false }, false],
];

for (const [what, facts, expected] of CLICK_CASES) {
    test(`click after a selection drag: ${what}`, () => {
        assert.equal(ignoresClickAfterSelectionDrag(facts), expected);
    });
}

test('drag decisions refuse a fact that is not a boolean', () => {
    assert.throws(() => startsMoveDrag({ ...ON_TEXT, isLoading: 0 }), /isLoading must be a boolean/);
    assert.throws(() => decideMoveDragRelease({ isLongEnough: true, isEditing: false, isConnected: null }), /isConnected must be a boolean/);
    assert.throws(() => decideSelectionDragPress({ ...IN_EDITED_TEXT, hasCurrentNote: 'n1' }), /hasCurrentNote must be a boolean/);
    assert.throws(() => ignoresClickAfterSelectionDrag({ isStillEditingNote: true, hasSelectionInText: 1, isReleasedInText: false }), /hasSelectionInText must be a boolean/);
});
