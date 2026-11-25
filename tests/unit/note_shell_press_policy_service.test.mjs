import assert from 'node:assert/strict';
import test from 'node:test';

import {
    NOTE_SHELL_PRESS, decideNoteClick, decideNoteShellPress, opensNote,
} from '../../app/static/js/modules/mode-manager/services/note-shell-press-policy-service.js';

const {
    PASS, REFUSE_LOCKED, REVEAL_HIDDEN, SELECT_NOTE, SWITCH_NOTE, SHOW_CARET, NOTHING,
} = NOTE_SHELL_PRESS;
// Reading the list, nothing edited.
const reading = {
    isConnected: true, isLoading: false, isLocked: false, isHiddenBySearch: false, isSearching: false,
    isEditedHere: false, hasCurrentNote: false, isCaretHiddenInNote: false,
};
const editingAnother = { ...reading, hasCurrentNote: true };
const editingThis = { ...reading, hasCurrentNote: true, isEditedHere: true };

// Every case: [what it is, the press, what it does, whether search mode is left].
const CASES = [
    ['a press on a note, nothing edited', reading, SELECT_NOTE, false],
    ['a press on a note while another is edited', editingAnother, SWITCH_NOTE, false],
    ['a press on the note edited here', editingThis, NOTHING, false],
    ['a press on the note edited here, its caret hidden', { ...editingThis, isCaretHiddenInNote: true }, SHOW_CARET, false],
    // The note is edited in a floating window, and this is its copy in the list: it opens here.
    ['a press on a copy of the note edited elsewhere', { ...editingAnother, isCaretHiddenInNote: true }, SWITCH_NOTE, false],

    // From search mode: it is left, whatever the press then does.
    ['a press on a note while searching', { ...reading, isSearching: true }, SELECT_NOTE, true],
    ['a press on another note while searching', { ...editingAnother, isSearching: true }, SWITCH_NOTE, true],
    ['a press on the note edited here while searching', { ...editingThis, isSearching: true }, NOTHING, true],

    // A locked note refuses; search mode stays.
    ['a press on a locked note', { ...reading, isLocked: true }, REFUSE_LOCKED, false],
    ['a press on a locked note while searching', { ...reading, isLocked: true, isSearching: true }, REFUSE_LOCKED, false],
    ['a press on a locked note a search hides', { ...reading, isLocked: true, isHiddenBySearch: true }, REFUSE_LOCKED, false],
    // A note a search hides is shown, and no note is opened.
    ['a press on a note a search hides', { ...reading, isHiddenBySearch: true, isSearching: true }, REVEAL_HIDDEN, false],
    ['a press on a hidden note while another is edited', { ...editingAnother, isHiddenBySearch: true }, REVEAL_HIDDEN, false],

    ['a press while disconnected', { ...reading, isConnected: false }, PASS, false],
    ['a press on a locked note while disconnected', { ...reading, isConnected: false, isLocked: true }, PASS, false],
    ['a press while a view loads', { ...reading, isLoading: true }, PASS, false],
    ['a press while a view loads, searching', { ...reading, isLoading: true, isSearching: true }, PASS, false],
];

for (const [what, press, action, leavesSearch] of CASES) {
    test(`${what}: ${action}`, () => {
        assert.deepEqual(decideNoteShellPress(press), { action, leavesSearch });
    });
}

test('search mode is left exactly when the press reaches an open, shown note', () => {
    for (const [what, press] of CASES) {
        const decided = decideNoteShellPress({ ...press, isSearching: true });
        const reaches = [SELECT_NOTE, SWITCH_NOTE, SHOW_CARET, NOTHING].includes(decided.action);
        assert.equal(decided.leavesSearch, reaches, what);
    }
});

test('only selecting and switching open a note', () => {
    for (const action of Object.values(NOTE_SHELL_PRESS)) {
        assert.equal(opensNote(action), action === SELECT_NOTE || action === SWITCH_NOTE, action);
    }
});

test('what cannot be is refused', () => {
    assert.throws(() => decideNoteShellPress({ ...reading, isLoading: undefined }), /isLoading must be a boolean/);
    assert.throws(() => decideNoteShellPress({ ...reading, isEditedHere: true }), /is the note being edited/);
    assert.throws(() => decideNoteShellPress({ ...reading, isCaretHiddenInNote: true }), /is the note being edited/);
});

// A click on a note: [what it is, the click, what it does, whether search mode is left].
const clickReading = {
    isConnected: true, isLocked: false, isHiddenBySearch: false, isOnNote: true, isSearching: false, isEditing: false,
    isEditedHere: false, hasCurrentNote: false, isCaretHiddenInNote: false,
};
const clickEditingAnother = { ...clickReading, isEditing: true, hasCurrentNote: true };
const clickEditingThis = { ...clickEditingAnother, isEditedHere: true };
const { LEAVE_EDITING, MISSED, REFUSE_DISCONNECTED } = NOTE_SHELL_PRESS;

const CLICK_CASES = [
    ['a click in a note, nothing edited', clickReading, SELECT_NOTE, false],
    ['a click in a note while another is edited', clickEditingAnother, SWITCH_NOTE, false],
    ['a click in the note edited here', clickEditingThis, NOTHING, false],
    ['a click in the note edited here, its caret hidden', { ...clickEditingThis, isCaretHiddenInNote: true }, SHOW_CARET, false],
    ['a click in a note while searching', { ...clickReading, isSearching: true }, SELECT_NOTE, true],
    ['a click in another note while searching', { ...clickEditingAnother, isSearching: true }, SWITCH_NOTE, true],

    ['a click in a locked note', { ...clickReading, isLocked: true }, REFUSE_LOCKED, false],
    ['a click in a note a search hides', { ...clickReading, isHiddenBySearch: true, isSearching: true }, REVEAL_HIDDEN, false],

    // Disconnected: no note opens, on its text, its shell or beside it (found 2026-11-24: a
    // click on a note's bullet row opened it).
    ['a click on a note while disconnected', { ...clickReading, isConnected: false }, REFUSE_DISCONNECTED, false],
    ['a click on another note while disconnected', { ...clickEditingAnother, isConnected: false }, REFUSE_DISCONNECTED, false],
    ['a click on a locked note while disconnected', { ...clickReading, isConnected: false, isLocked: true }, REFUSE_DISCONNECTED, false],
    ['a click on a hidden note while disconnected', { ...clickReading, isConnected: false, isHiddenBySearch: true }, REFUSE_DISCONNECTED, false],
    ['a click beside a note while disconnected', { ...clickEditingAnother, isConnected: false, isOnNote: false }, REFUSE_DISCONNECTED, false],
    ['a click while disconnected and searching', { ...clickReading, isConnected: false, isSearching: true }, REFUSE_DISCONNECTED, false],

    // Beside the text, in its element but outside its box.
    ['a click beside a note, nothing edited', { ...clickReading, isOnNote: false }, MISSED, false],
    ['a click beside a note while searching', { ...clickReading, isOnNote: false, isSearching: true }, MISSED, false],
    ['a click beside a note while another is edited', { ...clickEditingAnother, isOnNote: false }, LEAVE_EDITING, false],
    ['a click beside the note edited here', { ...clickEditingThis, isOnNote: false }, LEAVE_EDITING, false],
    // Locked and hidden notes answer the same there.
    ['a click beside a locked note', { ...clickEditingAnother, isOnNote: false, isLocked: true }, REFUSE_LOCKED, false],
    ['a click beside a note a search hides', { ...clickReading, isOnNote: false, isHiddenBySearch: true }, REVEAL_HIDDEN, false],
];

for (const [what, click, action, leavesSearch] of CLICK_CASES) {
    test(`${what}: ${action}`, () => {
        assert.deepEqual(decideNoteClick(click), { action, leavesSearch });
    });
}

test('a click on a note does what a press on it does', () => {
    for (const [what, press] of CASES) {
        if (!press.isConnected || press.isLoading) {
            continue;
        }
        const { isLoading, ...facts } = press;
        const click = { ...facts, isOnNote: true, isEditing: press.hasCurrentNote };
        assert.deepEqual(decideNoteClick(click), decideNoteShellPress(press), what);
    }
});

test('a note click with a missing fact is refused', () => {
    assert.throws(() => decideNoteClick({ ...clickReading, isOnNote: undefined }), /must be booleans/);
    assert.throws(() => decideNoteClick({ ...clickReading, isLocked: undefined }), /isLocked must be a boolean/);
});
