// Which shortcut a key names, and which keys wait for the server. The decisions alone, so a test
// can run every case; keyboard-events.js reads the key and carries it out
// (docs/future-plans/one-writer-refactoring.md, idea 6).

export const SHORTCUT = Object.freeze({
    NONE: 'none',
    TAG_BAR_FOCUS: 'tagBarFocus',
    SEARCH_FOCUS: 'searchFocus',
    ESCAPE: 'escape',
    NEW_NOTE_AFTER_PARENT: 'newNoteAfterParent',
    NEW_CHILD_NOTE: 'newChildNote',
    NEW_NOTE: 'newNote',
    ENTER: 'enter',
    DELETE_NOTE: 'deleteNote',
    COMMAND_PALETTE: 'commandPalette',
    MOVE_TO_TOP: 'moveToTop',
    MOVE_UP: 'moveUp',
    MOVE_TO_BOTTOM: 'moveToBottom',
    MOVE_DOWN: 'moveDown',
    OUTDENT: 'outdent',
    INDENT: 'indent',
    UNDO: 'undo',
    REDO: 'redo',
    COPY_NOTE: 'copyNote',
    CUT_NOTE: 'cutNote',
    RETIRED_REFERENCE: 'retiredReference',
    SPLIT_NOTE: 'splitNote',
    UNFORMAT_NOTE: 'unformatNote',
    HELP: 'help',
});

const DELETE_KEYS = Object.freeze(['Backspace', 'Delete']);
const MOVE_KEYS = Object.freeze(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
// With ⌘ or Control held: the keys that change notes on the server.
const SERVER_LETTERS = Object.freeze(['v', 'u', 's', 'c', 'z', 'y']);

// With ⌘ or Control held, whatever Shift and Alt do.
const COMMAND_LETTERS = Object.freeze({
    '/': SHORTCUT.COMMAND_PALETTE,
    ArrowLeft: SHORTCUT.OUTDENT,
    ArrowRight: SHORTCUT.INDENT,
    c: SHORTCUT.COPY_NOTE,
    r: SHORTCUT.RETIRED_REFERENCE,
    s: SHORTCUT.SPLIT_NOTE,
    u: SHORTCUT.UNFORMAT_NOTE,
    x: SHORTCUT.CUT_NOTE,
    y: SHORTCUT.REDO,
});

// With ⌘ or Control held: [without Shift, with Shift].
const COMMAND_KEYS_BY_SHIFT = Object.freeze({
    ArrowUp: [SHORTCUT.MOVE_UP, SHORTCUT.MOVE_TO_TOP],
    ArrowDown: [SHORTCUT.MOVE_DOWN, SHORTCUT.MOVE_TO_BOTTOM],
    z: [SHORTCUT.UNDO, SHORTCUT.REDO],
});

function requireKey(what, key, facts) {
    if (typeof key !== 'string') {
        throw new Error(`${what} key must be a string`);
    }
    for (const [name, value] of Object.entries(facts)) {
        if (typeof value !== 'boolean') {
            throw new Error(`${what} ${name} must be a boolean`);
        }
    }
}

/**
 * The shortcut a key names. `key`: the key, a letter in lower case when ⌘ or Control is held
 * (`metaOrCtrl`). `deletesSelectedNote`: Backspace or Delete would delete the note being edited
 * (note-delete-shortcut-policy-service.js).
 */
export function decideShortcut({ key, metaOrCtrl, shiftKey, altKey, isEditing, deletesSelectedNote }) {
    requireKey('Shortcut', key, { metaOrCtrl, shiftKey, altKey, isEditing, deletesSelectedNote });
    if (key === 'Tab') {
        return oneOf(isEditing, SHORTCUT.TAG_BAR_FOCUS, SHORTCUT.SEARCH_FOCUS);
    }
    if (key === 'Escape') {
        return SHORTCUT.ESCAPE;
    }
    if (key === 'Enter') {
        return enterShortcut({ metaOrCtrl, shiftKey, altKey });
    }
    if (DELETE_KEYS.includes(key)) {
        return oneOf(deletesSelectedNote, SHORTCUT.DELETE_NOTE, SHORTCUT.NONE);
    }
    if (key === '?') {
        return oneOf(metaOrCtrl, SHORTCUT.NONE, SHORTCUT.HELP);
    }
    if (!metaOrCtrl) {
        return SHORTCUT.NONE;
    }
    if (Object.hasOwn(COMMAND_KEYS_BY_SHIFT, key)) {
        const [plain, shifted] = COMMAND_KEYS_BY_SHIFT[key];
        return oneOf(shiftKey, shifted, plain);
    }
    if (Object.hasOwn(COMMAND_LETTERS, key)) {
        return COMMAND_LETTERS[key];
    }
    return SHORTCUT.NONE;
}

function oneOf(isFirst, first, second) {
    if (isFirst) {
        return first;
    }
    return second;
}

function enterShortcut({ metaOrCtrl, shiftKey, altKey }) {
    if (!metaOrCtrl) {
        return SHORTCUT.ENTER;
    }
    if (altKey && !shiftKey) {
        return SHORTCUT.NEW_NOTE_AFTER_PARENT;
    }
    if (shiftKey) {
        return SHORTCUT.NEW_CHILD_NOTE;
    }
    return SHORTCUT.NEW_NOTE;
}

/**
 * Whether a key is refused while disconnected, because what it does needs the server: Enter
 * (unless it only types a line in the note being edited), deleting the note, moving it, and
 * paste, unformat, split, copy, undo and redo. Escape and the search still work.
 */
export function needsServer({ key, metaOrCtrl, isEditing, deletesSelectedNote }) {
    requireKey('Server key', key, { metaOrCtrl, isEditing, deletesSelectedNote });
    if (key === 'Enter') {
        return [metaOrCtrl, !isEditing].includes(true);
    }
    if (deletesSelectedNote) {
        return true;
    }
    return metaOrCtrl && [...MOVE_KEYS, ...SERVER_LETTERS].includes(key);
}
