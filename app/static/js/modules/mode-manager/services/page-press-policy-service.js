// What a press does on the page around the notes: in the search field, outside every note, and on
// a note's robot count. The decisions alone, so a test can run every case; mouse-events.js reads
// the press and carries it out (docs/future-plans/one-writer-refactoring.md, idea 6).

function requireBooleans(what, facts) {
    for (const [name, value] of Object.entries(facts)) {
        if (typeof value !== 'boolean') {
            throw new Error(`${what} ${name} must be a boolean`);
        }
    }
}

/**
 * A press in the search field enters search mode (saving and leaving a note being edited),
 * unless the search field is in use already: searching, with no note edited.
 */
export function decideSearchFieldPress({ isEditing, isSearching }) {
    requireBooleans('Search field press', { isEditing, isSearching });
    return { entersSearch: isEditing || !isSearching };
}

/**
 * A press outside every note saves and leaves the note being edited (`leavesEditing`) and leaves
 * search mode (`leavesSearch`). A press on a note (`isOnNote`: its text or its shell) is not
 * outside, and a control that acts on its own (`isOnOwnControl`: a dialog, a menu, the tag bar,
 * a link, ...) changes neither. The press is taken (`isTaken`) when it changed either.
 */
export function decideOutsidePress({ isOnNote, isOnOwnControl, isEditing, isSearching }) {
    requireBooleans('Outside press', { isOnNote, isOnOwnControl, isEditing, isSearching });
    if (isOnNote || isOnOwnControl) {
        return { leavesEditing: false, leavesSearch: false, isTaken: false };
    }
    return { leavesEditing: isEditing, leavesSearch: isSearching, isTaken: isEditing || isSearching };
}

export const ROBOT_EDIT = Object.freeze({
    // The note with the proposals is edited already.
    NOTHING: 'nothing',
    // It is opened for editing: from no note edited, or from another one, saved first.
    SELECT_NOTE: 'selectNote',
    SWITCH_NOTE: 'switchNote',
});

/**
 * What a press on a robot count does to the note it leads to, once the way to it is open
 * (docs/ui/tag-bar.md). `isEditingThatNote`: that note is the one being edited.
 * `hasCurrentNote`: some note is being edited.
 */
export function decideRobotEdit({ isEditingThatNote, hasCurrentNote }) {
    requireBooleans('Robot press', { isEditingThatNote, hasCurrentNote });
    if (isEditingThatNote && !hasCurrentNote) {
        throw new Error('The note being edited is a current note');
    }
    if (isEditingThatNote) {
        return ROBOT_EDIT.NOTHING;
    }
    if (hasCurrentNote) {
        return ROBOT_EDIT.SWITCH_NOTE;
    }
    return ROBOT_EDIT.SELECT_NOTE;
}

/**
 * A click on the trash can deletes the note being edited (`hasCurrentNote`); with none, nothing
 * is deleted. Search mode is left either way.
 */
export function decideTrashClick({ hasCurrentNote, isSearching }) {
    requireBooleans('Trash click', { hasCurrentNote, isSearching });
    return { deletesNote: hasCurrentNote, leavesSearch: isSearching };
}

/**
 * A click on the + that adds a note: refused while disconnected (the click is taken and nothing
 * happens); otherwise search mode is left and the note is created.
 */
export function decideAddNoteClick({ isConnected, isSearching }) {
    requireBooleans('Add note click', { isConnected, isSearching });
    if (!isConnected) {
        return { createsNote: false, leavesSearch: false };
    }
    return { createsNote: true, leavesSearch: isSearching };
}

export const FILTER_CHIP_CLICK = Object.freeze({
    // Not on the chip: the click goes on to what it is on.
    PASS: 'pass',
    // On the chip itself: the click is taken and nothing happens.
    TAKE: 'take',
    // On the chip's ×: the filter is cleared.
    CLEAR: 'clear',
});

/** A click on a filter chip beside the search box (sort, date range, files, untagged). */
export function decideFilterChipClick({ isOnChip, isOnClear }) {
    requireBooleans('Filter chip click', { isOnChip, isOnClear });
    if (!isOnChip) {
        return FILTER_CHIP_CLICK.PASS;
    }
    if (isOnClear) {
        return FILTER_CHIP_CLICK.CLEAR;
    }
    return FILTER_CHIP_CLICK.TAKE;
}

/**
 * Whether a click is taken and dropped because the server cannot be reached: one on a note's
 * text, the + that adds a note, a fold arrow or a folded note's dots. The search box and the
 * rest of the page still work.
 */
export function refusesClickWhileDisconnected({ isConnected, isOnNoteText, isOnAddNote, isOnFoldArrow, isOnChildrenDots }) {
    requireBooleans('Disconnected click', { isConnected, isOnNoteText, isOnAddNote, isOnFoldArrow, isOnChildrenDots });
    if (isConnected) {
        return false;
    }
    return [isOnNoteText, isOnAddNote, isOnFoldArrow, isOnChildrenDots].includes(true);
}
