import assert from 'node:assert/strict';
import test from 'node:test';

import {
    SHORTCUT, decideShortcut, needsServer,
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
