import assert from 'node:assert/strict';
import test from 'node:test';

import {
    NOTE_SHELL_PRESS, decideNoteShellPress, opensNote,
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
