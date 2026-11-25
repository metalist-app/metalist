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

function requireBooleans(what, facts) {
    requireKey(what, '', facts);
}

/**
 * Whether a key belongs to the text box it is typed in (the search box, a tag bar, any input)
 * and is no shortcut. Escape never is; nor Enter in the search box, the command palette's key,
 * or a note shortcut typed in the tag bar of the note being edited (`isTagBarShortcut`).
 */
export function isKeyLeftToTextBox({ isEscape, isInTextBox, isSearchBoxEnter, isCommandPaletteKey, isTagBarShortcut }) {
    requireBooleans('Text box key', { isEscape, isInTextBox, isSearchBoxEnter, isCommandPaletteKey, isTagBarShortcut });
    if (isEscape || !isInTextBox) {
        return false;
    }
    return ![isSearchBoxEnter, isCommandPaletteKey, isTagBarShortcut].includes(true);
}

export const ESCAPE = Object.freeze({
    // On a reference page: back to where it was opened from.
    REFERENCE_BACK: 'referenceBack',
    // The search box loses focus, and search mode is left (`leavesSearch`).
    LEAVE_SEARCH_BOX: 'leaveSearchBox',
    // The list of tabs was closed: that is all this Escape does.
    TAB_LIST_ONLY: 'tabListOnly',
    // Search mode is cancelled where it stands.
    CANCEL_SEARCH: 'cancelSearch',
    // The note being edited is saved and left.
    LEAVE_EDITING: 'leaveEditing',
    NOTHING: 'nothing',
});

/**
 * What Escape does, one thing per press. `closedTabList`: this press closed the list of tabs.
 * `isOnReferencePage`: a reference page shows. `isSearchBoxFocused`: the caret is in the search box.
 */
export function decideEscape({ closedTabList, isEditing, isOnReferencePage, isSearchBoxFocused, isSearching }) {
    requireBooleans('Escape', { closedTabList, isEditing, isOnReferencePage, isSearchBoxFocused, isSearching });
    if (!closedTabList && !isEditing && isOnReferencePage) {
        return { action: ESCAPE.REFERENCE_BACK, leavesSearch: false };
    }
    if (isSearchBoxFocused) {
        return { action: ESCAPE.LEAVE_SEARCH_BOX, leavesSearch: isSearching };
    }
    if (closedTabList) {
        return { action: ESCAPE.TAB_LIST_ONLY, leavesSearch: false };
    }
    if (isSearching) {
        return { action: ESCAPE.CANCEL_SEARCH, leavesSearch: false };
    }
    if (isEditing) {
        return { action: ESCAPE.LEAVE_EDITING, leavesSearch: false };
    }
    return { action: ESCAPE.NOTHING, leavesSearch: false };
}

export const ENTER = Object.freeze({
    // In the note being edited, Enter types a line: the key is left alone.
    TYPES: 'types',
    // The pointer is on the open list of tabs: a new blank tab.
    NEW_BLANK_TAB: 'newBlankTab',
    // A new note; search mode is left first (`leavesSearch`).
    NEW_NOTE: 'newNote',
});

/**
 * What Enter does without ⌘ or Control. With the caret in the search box, Enter does what it
 * does there even when the pointer drifted over the open list of tabs (`isTabListCreateActive`).
 */
export function decideEnter({ isEditing, isSearchBoxFocused, isTabListCreateActive, isSearching }) {
    requireBooleans('Enter', { isEditing, isSearchBoxFocused, isTabListCreateActive, isSearching });
    if (isEditing) {
        return { action: ENTER.TYPES, leavesSearch: false };
    }
    if (!isSearchBoxFocused && isTabListCreateActive) {
        return { action: ENTER.NEW_BLANK_TAB, leavesSearch: false };
    }
    return { action: ENTER.NEW_NOTE, leavesSearch: isSearching };
}

export const TAG_BAR_FOCUS = Object.freeze({
    // Nothing is being edited: Tab is left alone.
    NOTHING: 'nothing',
    // From the tag bar back to the note's text.
    TO_TEXT: 'toText',
    // From the note's text to its tag bar.
    TO_TAG_BAR: 'toTagBar',
});

/** Where Tab moves the caret while a note is edited. `isInTagBar`: the caret is in a tag bar. */
export function decideTagBarFocus({ isEditing, hasCurrentNote, isInTagBar }) {
    requireBooleans('Tag bar focus', { isEditing, hasCurrentNote, isInTagBar });
    if (!isEditing || !hasCurrentNote) {
        return TAG_BAR_FOCUS.NOTHING;
    }
    return oneOf(isInTagBar, TAG_BAR_FOCUS.TO_TEXT, TAG_BAR_FOCUS.TO_TAG_BAR);
}

export const CARET_BACK = Object.freeze({
    // The selection the text had when Tab left it.
    SAVED_RANGE: 'savedRange',
    // The same place counted in characters: the saved selection's nodes were redrawn.
    SAVED_OFFSET: 'savedOffset',
    END: 'end',
});

/**
 * Where the caret lands in the text when Tab comes back from the tag bar. `hasSavedForThisNote`:
 * a selection was saved when Tab left this note's text. `isRangeStillInText`: both its ends are
 * still in the text. `hasOffset`: its place was also counted in characters.
 */
export function decideCaretBack({ hasSavedForThisNote, isRangeStillInText, hasOffset }) {
    requireBooleans('Caret back', { hasSavedForThisNote, isRangeStillInText, hasOffset });
    if (!hasSavedForThisNote) {
        return CARET_BACK.END;
    }
    if (isRangeStillInText) {
        return CARET_BACK.SAVED_RANGE;
    }
    return oneOf(hasOffset, CARET_BACK.SAVED_OFFSET, CARET_BACK.END);
}
