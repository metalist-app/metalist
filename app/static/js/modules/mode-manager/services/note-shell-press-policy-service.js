// What a press on a note does, outside its text: on its shell, its bullet's row, its margin
// (docs/ui/interaction-principles.md, "Click into a note"). The decision alone, so a test can run
// every case; mouse-events.js reads the press and carries it out
// (docs/future-plans/one-writer-refactoring.md, idea 6).

export const NOTE_SHELL_PRESS = Object.freeze({
    // Not the note's to take: the press goes on to whatever else handles it.
    PASS: 'pass',
    // A locked note: the press is taken and nothing happens; the caller notes it.
    REFUSE_LOCKED: 'refuseLocked',
    // A note a search hides is shown.
    REVEAL_HIDDEN: 'revealHidden',
    // The note is opened for editing: from no note edited, or from another one, saved first.
    SELECT_NOTE: 'selectNote',
    SWITCH_NOTE: 'switchNote',
    // The note is edited here already and its caret was hidden: the caret shows again.
    SHOW_CARET: 'showCaret',
    // The note is edited here already: the press is taken and nothing changes.
    NOTHING: 'nothing',
    // A click only (decideNoteClick), beside the note's text and not on it: the note being
    // edited is saved and left, or, with none edited, nothing happens (MISSED).
    LEAVE_EDITING: 'leaveEditing',
    MISSED: 'missed',
    // A click only, while disconnected: the click is taken and nothing happens; the caller
    // notes it.
    REFUSE_DISCONNECTED: 'refuseDisconnected',
});

const OPENS_NOTE = Object.freeze([NOTE_SHELL_PRESS.SELECT_NOTE, NOTE_SHELL_PRESS.SWITCH_NOTE]);

/**
 * - Disconnected, or while a view loads: the press passes.
 * - A locked note refuses it; a note a search hides is shown, and nothing else changes.
 * - Otherwise search mode is left (`leavesSearch`) and the note is opened for editing, unless
 *   it is edited here already (`isEditedHere`: in this list or this floating window).
 * `hasCurrentNote`: some note is being edited, here or elsewhere. `isCaretHiddenInNote`: this
 * note is the one edited and its caret is hidden.
 */
export function decideNoteShellPress({
    isConnected, isLoading, isLocked, isHiddenBySearch, isSearching, isEditedHere, hasCurrentNote, isCaretHiddenInNote,
}) {
    const facts = {
        isConnected, isLoading, isLocked, isHiddenBySearch, isSearching, isEditedHere, hasCurrentNote, isCaretHiddenInNote,
    };
    for (const [name, value] of Object.entries(facts)) {
        if (typeof value !== 'boolean') {
            throw new Error(`Note shell press ${name} must be a boolean`);
        }
    }
    if (!hasCurrentNote && (isEditedHere || isCaretHiddenInNote)) {
        throw new Error('A note edited here, or with a hidden caret, is the note being edited');
    }
    if (!isConnected || isLoading) {
        return { action: NOTE_SHELL_PRESS.PASS, leavesSearch: false };
    }
    if (isLocked) {
        return { action: NOTE_SHELL_PRESS.REFUSE_LOCKED, leavesSearch: false };
    }
    if (isHiddenBySearch) {
        return { action: NOTE_SHELL_PRESS.REVEAL_HIDDEN, leavesSearch: false };
    }
    return { action: actionOnOpenNote({ isEditedHere, hasCurrentNote, isCaretHiddenInNote }), leavesSearch: isSearching };
}

function actionOnOpenNote({ isEditedHere, hasCurrentNote, isCaretHiddenInNote }) {
    if (!isEditedHere && hasCurrentNote) {
        return NOTE_SHELL_PRESS.SWITCH_NOTE;
    }
    if (!isEditedHere) {
        return NOTE_SHELL_PRESS.SELECT_NOTE;
    }
    if (isCaretHiddenInNote) {
        return NOTE_SHELL_PRESS.SHOW_CARET;
    }
    return NOTE_SHELL_PRESS.NOTHING;
}

/**
 * What a click on a note does: in its text, or on its shell when no press took it first. As the
 * press, without its pass: a click reaches here only once the view has loaded, and while
 * disconnected it is refused wherever it lands, so no note opens that could not be saved.
 * `isOnNote`: the click is on the text or the shell itself; false for a click in the text's
 * element but outside its box, which opens nothing and leaves the note being edited
 * (`isEditing`).
 */
export function decideNoteClick({
    isConnected, isLocked, isHiddenBySearch, isOnNote, isSearching, isEditing, isEditedHere, hasCurrentNote, isCaretHiddenInNote,
}) {
    if (typeof isOnNote !== 'boolean' || typeof isEditing !== 'boolean') {
        throw new Error('Note click isOnNote and isEditing must be booleans');
    }
    const press = decideNoteShellPress({
        isConnected, isLoading: false,
        isLocked, isHiddenBySearch, isSearching, isEditedHere, hasCurrentNote, isCaretHiddenInNote,
    });
    if (!isConnected) {
        return { action: NOTE_SHELL_PRESS.REFUSE_DISCONNECTED, leavesSearch: false };
    }
    if (isOnNote || !opensOrKeepsNote(press.action)) {
        return press;
    }
    if (isEditing) {
        return { action: NOTE_SHELL_PRESS.LEAVE_EDITING, leavesSearch: false };
    }
    return { action: NOTE_SHELL_PRESS.MISSED, leavesSearch: false };
}

function opensOrKeepsNote(action) {
    return [
        NOTE_SHELL_PRESS.SELECT_NOTE, NOTE_SHELL_PRESS.SWITCH_NOTE, NOTE_SHELL_PRESS.SHOW_CARET, NOTE_SHELL_PRESS.NOTHING,
    ].includes(action);
}

/** Whether the press opens the note for editing. */
export function opensNote(action) {
    return OPENS_NOTE.includes(action);
}
