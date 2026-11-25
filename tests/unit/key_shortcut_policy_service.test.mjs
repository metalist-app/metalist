import assert from 'node:assert/strict';
import test from 'node:test';

import {
    ENTER, ESCAPE, SHORTCUT, decideEnter, decideEscape, decideShortcut, isKeyLeftToTextBox, needsServer,
} from '../../app/static/js/modules/mode-manager/services/key-shortcut-policy-service.js';

const plain = { metaOrCtrl: false, shiftKey: false, altKey: false, isEditing: false, deletesSelectedNote: false };
const command = { ...plain, metaOrCtrl: true };
const shifted = { ...command, shiftKey: true };

// Every case: [the key, how it is pressed, the shortcut it names].
const CASES = [
    ['Tab', plain, SHORTCUT.SEARCH_FOCUS],
    ['Tab', { ...plain, isEditing: true }, SHORTCUT.TAG_BAR_FOCUS],
    ['Tab', { ...plain, shiftKey: true, isEditing: true }, SHORTCUT.TAG_BAR_FOCUS],
    ['Escape', plain, SHORTCUT.ESCAPE],
    ['Escape', { ...command, isEditing: true }, SHORTCUT.ESCAPE],

    ['Enter', plain, SHORTCUT.ENTER],
    ['Enter', { ...plain, isEditing: true }, SHORTCUT.ENTER],
    ['Enter', { ...plain, shiftKey: true }, SHORTCUT.ENTER],
    ['Enter', { ...plain, altKey: true }, SHORTCUT.ENTER],
    ['Enter', command, SHORTCUT.NEW_NOTE],
    ['Enter', shifted, SHORTCUT.NEW_CHILD_NOTE],
    ['Enter', { ...command, altKey: true }, SHORTCUT.NEW_NOTE_AFTER_PARENT],
    // Shift wins over Alt.
    ['Enter', { ...shifted, altKey: true }, SHORTCUT.NEW_CHILD_NOTE],

    ['Backspace', plain, SHORTCUT.NONE],
    ['Backspace', { ...command, isEditing: true, deletesSelectedNote: true }, SHORTCUT.DELETE_NOTE],
    ['Delete', { ...command, isEditing: true, deletesSelectedNote: true }, SHORTCUT.DELETE_NOTE],
    ['Delete', { ...plain, isEditing: true }, SHORTCUT.NONE],

    ['/', command, SHORTCUT.COMMAND_PALETTE],
    ['/', plain, SHORTCUT.NONE],
    ['?', plain, SHORTCUT.HELP],
    ['?', { ...plain, shiftKey: true }, SHORTCUT.HELP],
    ['?', command, SHORTCUT.NONE],

    ['ArrowUp', command, SHORTCUT.MOVE_UP],
    ['ArrowUp', shifted, SHORTCUT.MOVE_TO_TOP],
    ['ArrowDown', command, SHORTCUT.MOVE_DOWN],
    ['ArrowDown', shifted, SHORTCUT.MOVE_TO_BOTTOM],
    ['ArrowLeft', command, SHORTCUT.OUTDENT],
    ['ArrowLeft', shifted, SHORTCUT.OUTDENT],
    ['ArrowRight', command, SHORTCUT.INDENT],
    ['ArrowUp', plain, SHORTCUT.NONE],
    ['ArrowLeft', { ...plain, isEditing: true }, SHORTCUT.NONE],

    ['z', command, SHORTCUT.UNDO],
    ['z', shifted, SHORTCUT.REDO],
    ['y', command, SHORTCUT.REDO],
    ['c', command, SHORTCUT.COPY_NOTE],
    ['x', command, SHORTCUT.CUT_NOTE],
    ['r', command, SHORTCUT.RETIRED_REFERENCE],
    ['r', shifted, SHORTCUT.RETIRED_REFERENCE],
    ['s', command, SHORTCUT.SPLIT_NOTE],
    ['u', command, SHORTCUT.UNFORMAT_NOTE],
    // The browser pastes; the paste event decides.
    ['v', command, SHORTCUT.NONE],
    // Letters typed are no shortcut, in a note or out of one.
    ['c', plain, SHORTCUT.NONE],
    ['z', { ...plain, isEditing: true }, SHORTCUT.NONE],
    ['C', { ...plain, shiftKey: true }, SHORTCUT.NONE],
    ['a', command, SHORTCUT.NONE],
    ['toString', command, SHORTCUT.NONE],
];

for (const [key, press, shortcut] of CASES) {
    test(`${key} ${JSON.stringify(press)}: ${shortcut}`, () => {
        assert.equal(decideShortcut({ key, ...press }), shortcut);
    });
}

const reading = { metaOrCtrl: false, isEditing: false, deletesSelectedNote: false };
const editing = { ...reading, isEditing: true };

// Every case: [the key, how it is pressed, whether it waits for the server].
const SERVER_CASES = [
    ['Enter', reading, true],
    // In the note being edited, Enter only types a line.
    ['Enter', editing, false],
    ['Enter', { ...editing, metaOrCtrl: true }, true],
    ['Enter', { ...reading, metaOrCtrl: true }, true],
    ['Backspace', { ...editing, metaOrCtrl: true, deletesSelectedNote: true }, true],
    ['Backspace', editing, false],
    ['ArrowUp', { ...editing, metaOrCtrl: true }, true],
    ['ArrowLeft', { ...editing, metaOrCtrl: true }, true],
    ['ArrowUp', editing, false],
    ['v', { ...editing, metaOrCtrl: true }, true],
    ['u', { ...editing, metaOrCtrl: true }, true],
    ['s', { ...editing, metaOrCtrl: true }, true],
    ['c', { ...reading, metaOrCtrl: true }, true],
    ['z', { ...reading, metaOrCtrl: true }, true],
    ['y', { ...reading, metaOrCtrl: true }, true],
    ['z', editing, false],
    // Escape, the search, the command palette and typing still work.
    ['Escape', editing, false],
    ['Tab', reading, false],
    ['/', { ...reading, metaOrCtrl: true }, false],
    ['a', editing, false],
];

for (const [key, press, waits] of SERVER_CASES) {
    test(`${key} ${JSON.stringify(press)} waits for the server: ${waits}`, () => {
        assert.equal(needsServer({ key, ...press }), waits);
    });
}

test('a key or fact of the wrong kind is refused', () => {
    assert.throws(() => decideShortcut({ key: undefined, ...plain }), /key must be a string/);
    assert.throws(() => decideShortcut({ key: 'a', ...plain, shiftKey: undefined }), /shiftKey must be a boolean/);
    assert.throws(() => needsServer({ key: 'a', ...reading, isEditing: null }), /isEditing must be a boolean/);
});

const typed = { isEscape: false, isInTextBox: true, isSearchBoxEnter: false, isCommandPaletteKey: false, isTagBarShortcut: false };
// Every case: [what it is, the key, whether the text box keeps it].
const TEXT_BOX_CASES = [
    ['a letter typed in a text box', typed, true],
    ['Backspace in the search box', typed, true],
    ['a key typed outside any text box', { ...typed, isInTextBox: false }, false],
    ['Escape in a text box', { ...typed, isEscape: true }, false],
    ['Enter in the search box', { ...typed, isSearchBoxEnter: true }, false],
    ['the command palette key in a text box', { ...typed, isCommandPaletteKey: true }, false],
    ['a note shortcut in the edited note\'s tag bar', { ...typed, isTagBarShortcut: true }, false],
];

for (const [what, key, keeps] of TEXT_BOX_CASES) {
    test(`${what}: the text box keeps it ${keeps}`, () => {
        assert.equal(isKeyLeftToTextBox(key), keeps);
    });
}

const idle = { closedTabList: false, isEditing: false, isOnReferencePage: false, isSearchBoxFocused: false, isSearching: false };
// Every case: [what it is, the state, what Escape does, whether search mode is left].
const ESCAPE_CASES = [
    ['nothing going on', idle, ESCAPE.NOTHING, false],
    ['editing a note', { ...idle, isEditing: true }, ESCAPE.LEAVE_EDITING, false],
    ['searching, the caret elsewhere', { ...idle, isSearching: true }, ESCAPE.CANCEL_SEARCH, false],
    // Search mode comes first: the note stays edited on this press.
    ['searching and editing', { ...idle, isSearching: true, isEditing: true }, ESCAPE.CANCEL_SEARCH, false],
    ['the caret in the search box, searching', { ...idle, isSearchBoxFocused: true, isSearching: true }, ESCAPE.LEAVE_SEARCH_BOX, true],
    ['the caret in the search box, not searching', { ...idle, isSearchBoxFocused: true }, ESCAPE.LEAVE_SEARCH_BOX, false],
    ['the list of tabs was open', { ...idle, closedTabList: true }, ESCAPE.TAB_LIST_ONLY, false],
    ['the list of tabs was open while editing', { ...idle, closedTabList: true, isEditing: true }, ESCAPE.TAB_LIST_ONLY, false],
    ['the list of tabs was open while searching', { ...idle, closedTabList: true, isSearching: true }, ESCAPE.TAB_LIST_ONLY, false],
    // The search box still loses focus on the press that closes the list.
    ['the list of tabs was open, the caret in the search box',
        { ...idle, closedTabList: true, isSearchBoxFocused: true, isSearching: true }, ESCAPE.LEAVE_SEARCH_BOX, true],
    ['on a reference page', { ...idle, isOnReferencePage: true }, ESCAPE.REFERENCE_BACK, false],
    ['on a reference page, the caret in the search box',
        { ...idle, isOnReferencePage: true, isSearchBoxFocused: true, isSearching: true }, ESCAPE.REFERENCE_BACK, false],
    ['on a reference page, editing a note', { ...idle, isOnReferencePage: true, isEditing: true }, ESCAPE.LEAVE_EDITING, false],
    ['on a reference page, the list of tabs was open', { ...idle, isOnReferencePage: true, closedTabList: true }, ESCAPE.TAB_LIST_ONLY, false],
];

for (const [what, state, action, leavesSearch] of ESCAPE_CASES) {
    test(`Escape, ${what}: ${action}`, () => {
        assert.deepEqual(decideEscape(state), { action, leavesSearch });
    });
}

const list = { isEditing: false, isSearchBoxFocused: false, isTabListCreateActive: false, isSearching: false };
// Every case: [what it is, the state, what Enter does, whether search mode is left].
const ENTER_CASES = [
    ['reading the list', list, ENTER.NEW_NOTE, false],
    ['searching', { ...list, isSearching: true }, ENTER.NEW_NOTE, true],
    ['the caret in the search box', { ...list, isSearchBoxFocused: true, isSearching: true }, ENTER.NEW_NOTE, true],
    ['the pointer on the open list of tabs', { ...list, isTabListCreateActive: true }, ENTER.NEW_BLANK_TAB, false],
    ['the pointer on the list of tabs while searching', { ...list, isTabListCreateActive: true, isSearching: true }, ENTER.NEW_BLANK_TAB, false],
    // The caret in the search box wins over the pointer.
    ['the caret in the search box, the pointer on the list of tabs',
        { ...list, isSearchBoxFocused: true, isTabListCreateActive: true, isSearching: true }, ENTER.NEW_NOTE, true],
    ['editing a note', { ...list, isEditing: true }, ENTER.TYPES, false],
    ['editing a note, the pointer on the list of tabs', { ...list, isEditing: true, isTabListCreateActive: true }, ENTER.TYPES, false],
];

for (const [what, state, action, leavesSearch] of ENTER_CASES) {
    test(`Enter, ${what}: ${action}`, () => {
        assert.deepEqual(decideEnter(state), { action, leavesSearch });
    });
}

test('Escape, Enter and the text box rule refuse a missing fact', () => {
    assert.throws(() => decideEscape({ ...idle, closedTabList: undefined }), /closedTabList must be a boolean/);
    assert.throws(() => decideEnter({ ...list, isSearching: null }), /isSearching must be a boolean/);
    assert.throws(() => isKeyLeftToTextBox({ ...typed, isInTextBox: undefined }), /isInTextBox must be a boolean/);
});
