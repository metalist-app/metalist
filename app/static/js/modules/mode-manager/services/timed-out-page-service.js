import { ApplicationState } from '../../application-state.js';
import { findNoteElement, isEditingInWindow, noteLookupRoot } from '../../editing-surface.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { editedNoteHoldsUnsavedWork } from '../actions/content-actions.js';
import { CommandGate } from './command-gate-service.js';
import { closeFloatingNotesNotEdited } from './floating-note-service.js';
import { clearCachedNotesDomForEveryTab } from './tab-dom-cache-service.js';

// A session that timed out while the note being edited held unsaved text (docs/ui/state-handling.md;
// agreed 2026-12-27). The page keeps that note alone, in the tab's memory and never in the browser's
// storage, behind the login screen; its text goes to the server after the login, against the
// revision it was typed over, so a note changed meanwhile refuses it as ever (edit-lock-service.js).
// The editor stays the one record of the draft: only the notes around it leave the page.

const moduleState = ApplicationState.createFields('timed-out-page-service', {
    // Set while the other notes are off the page, null otherwise: where the edited note's top was on
    // screen, to draw the list around it again (`hold`, null for a note edited in a window), and
    // where the page was scrolled.
    cleared: null,
    isShowingAgain: false,
});

// True when the edited note holds unsaved text; the other notes have then left the page. A command
// that the ended session refused finishes first: letters typed meanwhile go into the note.
export async function keepOnlyUnsavedNote() {
    await CommandGate.whenFree();
    if (!ModeContext.isEditing) return false;
    const noteId = ModeContext.currentNoteId;
    if (!editedNoteHoldsUnsavedWork(noteId)) return false;
    if (moduleState.cleared !== null) return true;
    const list = document.getElementById('notes-container');
    if (list === null) throw new Error('The notes list is not on the page');
    const editedNote = findNoteElement(noteId);
    if (editedNote === null) throw new Error('The note being edited is not shown');
    const cleared = { hold: null, scrollY: window.scrollY };
    if (isEditingInWindow()) {
        // The list's own copy of it goes with the others.
        clearNotesAround(list, null);
        clearNotesAround(noteLookupRoot(), editedNote);
    } else {
        cleared.hold = { kind: 'top', noteId, top: editedNote.getBoundingClientRect().top, keepVisible: true };
        clearNotesAround(list, editedNote);
    }
    closeFloatingNotesNotEdited();
    clearCachedNotesDomForEveryTab();
    // The next view is asked for in full: what the server last sent is no longer on the page.
    ModeContext.resetTabDiffCache(ModeContext.activeTabId, { preserveRootAnchor: true });
    moduleState.cleared = cleared;
    Logger.logDebug('Kept only the note with unsaved text', { noteId });
    return true;
}

// Removes the notes in `container`, all but `editedNote` (null: all). The notes it is under stay as
// empty shells, so that its element, with the caret, never moves.
function clearNotesAround(container, editedNote) {
    for (const note of [...container.children]) {
        if (note.dataset.noteId === undefined) continue;
        if (editedNote === null || !note.contains(editedNote)) {
            note.remove();
            continue;
        }
        const children = note.querySelector(':scope > .note-children');
        if (note === editedNote) {
            if (children !== null) children.replaceChildren();
            continue;
        }
        emptyShell(note);
        clearNotesAround(children, editedNote);
    }
}

// With its version forgotten, the note is drawn again by the next full view, in the list or a window.
function emptyShell(note) {
    note.querySelector(':scope > .note-content').replaceChildren();
    for (const field of ['snapshotHash', 'contentHash', 'isCollapsed', 'noteTags', 'noteMetadata']) delete note.dataset[field];
    note.dataset.noteProposedTags = '';
    note.dataset.noteNewProposedTags = '';
}

// Signed in again: the notes come back around the edited one, which stays where it was on screen.
// Asked again at every status check until it has worked, as the connection can go once more.
export async function showNotesAgain() {
    if (moduleState.cleared === null || moduleState.isShowingAgain) return;
    moduleState.isShowingAgain = true;
    await CommandGate.runWhenFree('timedOut.showNotesAgain', async () => {
        const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
        const { hold, scrollY } = moduleState.cleared;
        const options = { context: 'signed-in-after-timeout', keepEditingFocus: true };
        if (hold !== null) options.viewportHold = hold;
        await actionRefreshAndMaybeSelect(options);
        if (hold === null) window.scrollTo(window.scrollX, scrollY);
        moduleState.cleared = null;
    }).finally(() => {
        moduleState.isShowingAgain = false;
    });
}
