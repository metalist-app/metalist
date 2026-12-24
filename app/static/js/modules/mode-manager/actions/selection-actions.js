import { findNoteElement, isEditingInWindow, switchesInWindow } from '../../editing-surface.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { DOMUtils } from '../../dom-utils.js';
import { detachEditorSurface } from '../../editor-toolbar.js';
import { actionSaveNote, editedNoteHoldsUnsavedWork } from './content-actions.js';
import { NotesAPI } from '../../api-client.js';
import { actionRefreshAndMaybeSelect } from './ui-actions.js';
import { clearTagBar } from '../services/tag-bar-service.js';
import { showGalleriesAboveAsOutline } from '../services/gallery-view-service.js';
import { persistExpandedEditSessionIfNeeded, restoreCollapsedStateLocallyIfNeeded } from '../services/edit-session-collapse-service.js';
import { clearSelectionStateForDeselect } from '../services/deselect-selection-state-service.js';
import { captureNoteAnchor, captureSortedExitAnchor, captureWindowTopNote, holdViewportRoot } from '../services/viewport-hold-service.js';
import { isEditedRootMovedElsewhere, takeOverInsteadOfEditing } from '../services/edit-lock-service.js';
import { isRootReorderLocked } from '../services/root-sort-service.js';
import {
    recordNoteInteractionIfNew,
    withNewNoteCredit,
} from '../services/search-interaction-service.js';
import { ChangeAlreadyApplied, KeptWhileDisconnected } from '../../expected-errors.js';
import { isVaultReadOnly } from '../../deployment-profile.js';
import { ReadOnlyVault } from '../../read-only-vault.js';

function getNoteElementIfPresent(noteId) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('getNoteElementIfPresent requires noteId');
    }
    return findNoteElement(noteId);
}

// Leaving the note being edited needs its save: while the server can't be reached, the note stays
// open with its text, nothing on screen changes, and the text is sent once it answers again.
function refuseLeavingWhileDisconnected(noteId) {
    if (ModeContext.isConnected) return;
    Logger.logNoop('Leaving the edited note waits for the connection', { noteId, isConnected: false });
    throw new KeptWhileDisconnected(noteId);
}

function applyInitialCaretVisibility(initialCaretVisibility) {
    if (initialCaretVisibility === 'hidden') {
        // Entering edit mode starts visible; a note selected without a click spot (a paste, a robot press) hides it.
        if (!ModeContext.isCaretHidden) {
            ModeContext.markCaretHidden();
        }
        return;
    }
    // Selecting an ordinary note usually keeps the default visible caret from setEditing(true).
    if (ModeContext.isCaretHidden) {
        ModeContext.markCaretVisible();
    }
}

// A click that enters edit mode passes `clickAnchor` (captureClickAnchor, taken
// before anything changes) so the clicked spot stays under the pointer and
// the caret lands there; other ways of entering edit mode pass none.
function clickAnchorOption(options, noteId) {
    if (!Object.prototype.hasOwnProperty.call(options, 'clickAnchor')) {
        return null;
    }
    const clickAnchor = options.clickAnchor;
    if (clickAnchor === null || typeof clickAnchor !== 'object' || clickAnchor.noteId !== noteId) {
        throw new Error('clickAnchor must be a click anchor for the note being entered');
    }
    return clickAnchor;
}

// A root taken over from another view is edited where clicked: by switching to it when this view
// edits another note by then, by entering edit mode otherwise.
export function actionEditTakenOverNote(noteId, options) {
    if (ModeContext.isEditing) {
        return actionSwitchNotes(noteId, options);
    }
    return actionSelectNote(noteId, options);
}

// Editing starts on a note, with no other being edited.
function enterEditing(noteId, initialCaretVisibility) {
    ModeContext.setCurrentNoteId(noteId);
    ModeContext.setEditing(true);
    applyInitialCaretVisibility(initialCaretVisibility);
}

// Editing goes from one note, saved by now, to another in a new editing pass.
function moveEditingTo(newNoteId, initialCaretVisibility) {
    const leftNoteId = ModeContext.currentNoteId;
    const leftNoteElement = DOMUtils.getNoteById(leftNoteId);
    restoreCollapsedStateLocallyIfNeeded(leftNoteElement);
    DOMUtils.setNoteEditable(leftNoteElement, false);
    clearTagBar();
    if (ModeContext.currentContent === null) {
        throw new Error(`Programming error: Switching from note ${leftNoteId} but currentContent is null`);
    }
    ModeContext.setCurrentContent(null);
    ModeContext.setCurrentNoteId(newNoteId);
    ModeContext.resetEditSessionState({ startedCollapsed: false });
    applyInitialCaretVisibility(initialCaretVisibility);
}

export async function actionSelectNote(noteId, options) {
    if (options === null || typeof options !== 'object') {
        throw new Error('actionSelectNote requires options object');
    }
    // A read-only vault's notes are not edited: the click is answered by its card (read-only-vault.js).
    if (isVaultReadOnly()) {
        ReadOnlyVault.show();
        return;
    }
    // A root another view edits: taken over, then edited here once the other view lets go (multi-view step 4).
    if (takeOverInsteadOfEditing(noteId, () => actionEditTakenOverNote(noteId, options))) {
        return;
    }
    if (!Object.prototype.hasOwnProperty.call(options, 'initialCaretVisibility')) {
        throw new Error('actionSelectNote requires options.initialCaretVisibility');
    }
    const initialCaretVisibility = options.initialCaretVisibility;
    if (
        Object.prototype.hasOwnProperty.call(options, 'recordEditInteraction')
        && typeof options.recordEditInteraction !== 'boolean'
    ) {
        throw new Error('actionSelectNote options.recordEditInteraction must be boolean when provided');
    }
    const shouldRecordEditInteraction = options.recordEditInteraction !== false;
    // Before the note edited now is left: a gallery above the new one stays an outline, so the
    // note about to be edited is not hidden behind its grid (gallery-view-service.js).
    await showGalleriesAboveAsOutline(noteId);
    const startedAt = performance.now();
    Logger.logAction('selectNote', { 
        noteId, 
        currentNoteId: ModeContext.currentNoteId 
    });

    if (!noteId) {
        throw new Error('Cannot select note: noteId is required');
    }

    if (ModeContext.isEditing) {
        if (ModeContext.currentNoteId === noteId) {
            Logger.logDebug('Note already selected, skipping', { noteId });
            return; 
        }

        await actionDeselectNote();
    }

    const clickAnchor = clickAnchorOption(options, noteId);
    if (clickAnchor !== null) {
        holdViewportRoot(clickAnchor);
    }

    enterEditing(noteId, initialCaretVisibility);

    if (shouldRecordEditInteraction) {
        await recordNoteInteractionIfNew(noteId, 'edit');
    }

    const refreshOptions = {startedAt: startedAt};
    if (clickAnchor !== null) {
        refreshOptions.viewportHold = clickAnchor;
        refreshOptions.clickAnchor = clickAnchor;
    }
    const newContent = await actionRefreshAndMaybeSelect(refreshOptions);

    if (ModeContext.currentContent !== newContent) {
        ModeContext.setCurrentContent(newContent);
    }

    ModeContext.validate();
}

export async function actionDeselectNote() {
    let startedAt = performance.now();
    Logger.logAction('deselectNote', { 
        currentNoteId: ModeContext.currentNoteId,
        isEditing: ModeContext.isEditing,
        isDirty: ModeContext.isDirty
    });

    const noteId = ModeContext.currentNoteId;

    if (!ModeContext.isEditing) {
        throw new Error('Cannot deselect note: not currently editing');
    }
    refuseLeavingWhileDisconnected(noteId);

    const noteElement = getNoteElementIfPresent(noteId);
    let viewportHold = null;
    // A note edited in a floating window: the list behind it stays where it is.
    const isInWindow = isEditingInWindow();
    if (noteElement !== null) {
        // Keep the user's place (the caret, or the line being read) through
        // everything leaving edit mode changes: re-collapsing, the tag bar
        // closing, and the note re-rendering for viewing.
        // In a sorted tab the note may then move to its sorted place; the
        // surrounding notes stay on screen instead (docs/ui/controls.md).
        if (isInWindow) {
            viewportHold = null;
        } else if (isRootReorderLocked(ModeContext.activeTabSortMode)) {
            viewportHold = captureSortedExitAnchor(noteElement);
        } else if (isEditedRootMovedElsewhere()) {
            // Another view moved it meanwhile (multi-view step 4, case 9): it goes to its new place,
            // and the note at the window's top (the one taking its spot, if it was there) stays.
            viewportHold = captureWindowTopNote();
        } else {
            viewportHold = captureNoteAnchor(noteElement);
        }
        if (viewportHold !== null) {
            holdViewportRoot(viewportHold);
        }
        await actionSaveNote(noteId);
        await persistExpandedEditSessionIfNeeded(noteElement);
        restoreCollapsedStateLocallyIfNeeded(noteElement);
    } else {
        Logger.logDebug('Deselecting after note disappeared from DOM', { noteId });
        if (ModeContext.isDirty) {
            ModeContext.setDirty(false);
        }
    }

    // A floating window it was edited in shows its notes again (floating-note-editing.js listens).
    clearSelectionStateForDeselect(ModeContext);

    const refreshOptions = {startedAt: startedAt};
    if (viewportHold !== null) {
        refreshOptions.viewportHold = viewportHold;
    }
    await actionRefreshAndMaybeSelect(refreshOptions);

    ModeContext.validate();
}

export async function actionSaveAndExitEditingWithoutRefreshing() {
    Logger.logAction('save_and_exit_editing_without_refresh', {
        currentNoteId: ModeContext.currentNoteId,
        isEditing: ModeContext.isEditing,
        isDirty: ModeContext.isDirty,
    });

    if (!ModeContext.isEditing) {
        throw new Error('Cannot save and exit editing locally: not currently editing');
    }

    const noteId = ModeContext.currentNoteId;
    if (!noteId) {
        throw new Error('Cannot save and exit editing locally: currentNoteId is missing');
    }
    refuseLeavingWhileDisconnected(noteId);

    await actionSaveNote(noteId);
    const noteElement = getNoteElementIfPresent(noteId);
    if (noteElement !== null) {
        await persistExpandedEditSessionIfNeeded(noteElement);
        restoreCollapsedStateLocallyIfNeeded(noteElement);
    }

    actionExitEditingWithoutSavingOrRefreshing();
}

export function actionExitEditingWithoutSavingOrRefreshing() {
    Logger.logAction('exit_editing_without_saving_or_refreshing', {
        currentNoteId: ModeContext.currentNoteId,
        isEditing: ModeContext.isEditing,
        isDirty: ModeContext.isDirty
    });

    if (!ModeContext.isEditing) {
        throw new Error('Cannot exit editing locally: not currently editing');
    }
    if (ModeContext.isDirty) {
        throw new Error('Cannot exit editing locally while dirty');
    }

    const noteId = ModeContext.currentNoteId;
    if (!noteId) {
        throw new Error('Cannot exit editing locally: currentNoteId is missing');
    }

    const noteElement = getNoteElementIfPresent(noteId);
    if (noteElement !== null) {
        DOMUtils.setNoteEditable(noteElement, false);
    }
    detachEditorSurface();
    clearTagBar();

    ModeContext.setEditing(false);
    ModeContext.setCurrentNoteId(null);

    if (ModeContext.currentContent !== null) {
        ModeContext.setCurrentContent(null);
    }

    ModeContext.validate();
}

export async function actionSwitchNotes(newNoteId, options) {
	if (options === null || typeof options !== 'object') {
		throw new Error('actionSwitchNotes requires options object');
	}
    // A root another view edits: taken over, then edited here once the other view lets go; the
    // note edited here meanwhile stays as it is.
    if (takeOverInsteadOfEditing(newNoteId, () => actionEditTakenOverNote(newNoteId, options))) {
        return;
    }
	if (!Object.prototype.hasOwnProperty.call(options, 'initialCaretVisibility')) {
		throw new Error('actionSwitchNotes requires options.initialCaretVisibility');
	}
	const initialCaretVisibility = options.initialCaretVisibility;
    // A note edited in a floating window: another of its notes is edited there after a press in
    // it; any other note is edited in the list, after the window's is saved and left.
    if (await switchesInWindow(newNoteId, clickAnchorOption(options, newNoteId))) {
        return;
    }
    if (isEditingInWindow()) {
        await actionDeselectNote();
        await actionSelectNote(newNoteId, options);
        return;
    }
    await showGalleriesAboveAsOutline(newNoteId);
	let startedAt = performance.now();
    Logger.logAction('switchNotes', { 
        currentNoteId: ModeContext.currentNoteId,
        newNoteId,
        isEditing: ModeContext.isEditing,
        isDirty: ModeContext.isDirty
    });

	    if (!newNoteId) {
	        throw new Error('Cannot switch notes: newNoteId is required');
	    }
	        
	    const currentNoteId = ModeContext.currentNoteId;
	    if (!ModeContext.isEditing) {
	        throw new Error('Cannot switch notes: not currently editing');
	    }
	    if (!currentNoteId) {
	        throw new Error('Cannot switch notes: currentNoteId is missing');
	    }

    if (currentNoteId === newNoteId) {
        Logger.logDebug('Already on this note, not switching', { noteId: newNoteId });
        return;
	    }
    refuseLeavingWhileDisconnected(currentNoteId);

    // Keep the clicked note (and so the clicked text) under the pointer while
    // the note being left saves, closes its tag bar, and re-renders above it.
    const clickAnchor = clickAnchorOption(options, newNoteId);
    const clickedNoteElement = getNoteElementIfPresent(newNoteId);
    let viewportHold = null;
    if (clickAnchor !== null) {
        viewportHold = clickAnchor;
        holdViewportRoot(viewportHold);
    } else if (clickedNoteElement !== null) {
        viewportHold = {
            kind: 'top', noteId: newNoteId, top: clickedNoteElement.getBoundingClientRect().top, keepVisible: false,
        };
        holdViewportRoot(viewportHold);
    }

        await actionSaveNote(currentNoteId);
        await recordNoteInteractionIfNew(newNoteId, 'edit');

    await persistExpandedEditSessionIfNeeded(DOMUtils.getNoteById(currentNoteId));
    moveEditingTo(newNoteId, initialCaretVisibility);

    const refreshOptions = {startedAt: startedAt};
    if (viewportHold !== null) {
        refreshOptions.viewportHold = viewportHold;
    }
    if (clickAnchor !== null) {
        refreshOptions.clickAnchor = clickAnchor;
    }
    const newContent = await actionRefreshAndMaybeSelect(refreshOptions);
    
    ModeContext.setCurrentContent(newContent);
  
    ModeContext.validate();
}

const NEW_NOTE_CARET = Object.freeze({ initialCaretVisibility: 'visible' });

// Opens a note that is made already, as a click on it would.
async function openCreatedNote(noteId) {
    if (ModeContext.isEditing) {
        await actionSwitchNotes(noteId, NEW_NOTE_CARET);
        return;
    }
    await actionSelectNote(noteId, { ...NEW_NOTE_CARET, recordEditInteraction: false });
}

// A new note, and the list with it open for editing, in one request (docs/design/
// differential-view-protocol.md, "A change and its view in one request"). `buildChange(
// recordInteraction)` answers what NotesAPI sends; `create()` only makes the note, for a floating
// window, which opens its new notes itself. Answers the new note's id.
export async function actionCreateAndEditNote({ context, buildChange, create }) {
    if (isEditingInWindow()) {
        const made = await create();
        await openCreatedNote(made.id);
        return made.id;
    }
    const startedAt = performance.now();
    const leftNoteId = ModeContext.isEditing ? ModeContext.currentNoteId : null;
    if (leftNoteId !== null) {
        // The view shows the note being left as the server has it, so everything of it goes first.
        await actionSaveNote(leftNoteId);
        await persistExpandedEditSessionIfNeeded(DOMUtils.getNoteById(leftNoteId));
    }

    let createdNoteId = null;
    let isOpened = false;
    const newContent = await actionRefreshAndMaybeSelect({
        startedAt,
        context,
        // An answer that never came back opens nothing: the note being edited keeps its caret.
        keepEditingFocus: true,
        async change(sendView) {
            let answer;
            if (leftNoteId === null) answer = await sendView(buildChange(false));
            else answer = await withNewNoteCredit(recordInteraction => sendView(buildChange(recordInteraction)));
            if (answer.alreadyApplied !== true) createdNoteId = answer.id;
            return answer;
        },
        // Text can reach the note being left while the request is out (dictation sends it with no
        // key press). It is saved there first, and then the new note opens.
        openAnsweredNote(noteId) {
            if (leftNoteId === null) {
                enterEditing(noteId, NEW_NOTE_CARET.initialCaretVisibility);
            } else if (editedNoteHoldsUnsavedWork(leftNoteId)) {
                return false;
            } else {
                moveEditingTo(noteId, NEW_NOTE_CARET.initialCaretVisibility);
            }
            isOpened = true;
            return true;
        },
    });

    // Made, but its answer was lost: the list shows it, and which one it is is not known here.
    if (createdNoteId === null) throw new ChangeAlreadyApplied(context);
    if (!isOpened) {
        await openCreatedNote(createdNoteId);
        return createdNoteId;
    }
    if (ModeContext.currentContent !== newContent) ModeContext.setCurrentContent(newContent);
    ModeContext.validate();
    return createdNoteId;
}
