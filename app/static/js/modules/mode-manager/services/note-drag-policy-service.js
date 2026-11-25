// Whether a press starts a drag, and what its release does. The decisions alone, so a test can
// run every case; mouse-events.js reads the page and carries them out
// (docs/future-plans/one-writer-refactoring.md, idea 6).

function requireBooleans(what, facts) {
    for (const [name, value] of Object.entries(facts)) {
        if (typeof value !== 'boolean') {
            throw new Error(`${what} ${name} must be a boolean`);
        }
    }
}

/**
 * Whether a press may become a drag that moves the note. Only a press with the main button on
 * the text of a note being viewed can: not on a control of its own (a link, a task box, a shell
 * block), not while loading or editing, not on a note locked or hidden by a search, and not on a
 * floating window's own note, which stays in its window.
 */
export function startsMoveDrag(facts) {
    const {
        isMainButton, isOnOwnControl, isLoading, isEditing, isOnNoteText, isNoteLockedOrHidden, isWindowsOwnNote,
    } = facts;
    requireBooleans('Move drag start', {
        isMainButton, isOnOwnControl, isLoading, isEditing, isOnNoteText, isNoteLockedOrHidden, isWindowsOwnNote,
    });
    if (!isMainButton || isOnOwnControl || isLoading || isEditing) {
        return false;
    }
    return isOnNoteText && !isNoteLockedOrHidden && !isWindowsOwnNote;
}

export const MOVE_DRAG_RELEASE = Object.freeze({
    // Too short a drag, or a note is being edited: nothing moves.
    NOTHING: 'nothing',
    // Disconnected: nothing moves.
    REFUSE_DISCONNECTED: 'refuseDisconnected',
    // The note is moved to where it was dropped, if a move is possible there.
    DROP: 'drop',
});

/** What letting go of a dragged note does. `isLongEnough`: the drag went far enough to count. */
export function decideMoveDragRelease({ isLongEnough, isEditing, isConnected }) {
    requireBooleans('Move drag release', { isLongEnough, isEditing, isConnected });
    if (!isLongEnough || isEditing) {
        return MOVE_DRAG_RELEASE.NOTHING;
    }
    if (!isConnected) {
        return MOVE_DRAG_RELEASE.REFUSE_DISCONNECTED;
    }
    return MOVE_DRAG_RELEASE.DROP;
}

export const SELECTION_DRAG_PRESS = Object.freeze({
    // Another button: nothing changes.
    NOTHING: 'nothing',
    // No selection can start here: a drag remembered from before is forgotten.
    FORGET: 'forget',
    // A selection may start in the text of the note being edited.
    START: 'start',
});

/**
 * Whether a press may start selecting text by dragging. `isOnNoteText`: the press is on a note's
 * text; `isOnEditedNote`: that note is the one being edited.
 */
export function decideSelectionDragPress({ isMainButton, isEditing, hasCurrentNote, isOnNoteText, isOnEditedNote }) {
    requireBooleans('Selection drag press', { isMainButton, isEditing, hasCurrentNote, isOnNoteText, isOnEditedNote });
    if (!isMainButton) {
        return SELECTION_DRAG_PRESS.NOTHING;
    }
    if (isEditing && hasCurrentNote && isOnNoteText && isOnEditedNote) {
        return SELECTION_DRAG_PRESS.START;
    }
    return SELECTION_DRAG_PRESS.FORGET;
}

/**
 * Whether the click that follows a release is ignored: text of the note still being edited was
 * selected by a drag that was let go outside the text, where the click would otherwise end the
 * editing and lose the selection.
 */
export function ignoresClickAfterSelectionDrag({ isStillEditingNote, hasSelectionInText, isReleasedInText }) {
    requireBooleans('Selection drag release', { isStillEditingNote, hasSelectionInText, isReleasedInText });
    return isStillEditingNote && hasSelectionInText && !isReleasedInText;
}
