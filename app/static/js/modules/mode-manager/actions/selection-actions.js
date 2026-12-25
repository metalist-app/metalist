import { findNoteElement, isEditingInWindow, switchesInWindow } from '../../editing-surface.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { DOMUtils } from '../../dom-utils.js';
import { detachEditorSurface } from '../../editor-toolbar.js';
import { actionSaveNote, editedNoteHoldsUnsavedWork } from './content-actions.js';
import { NotesAPI } from '../../api-client.js';
import {
    actionChangeNotes, actionLeaveNoteAndChange, changesOnLeaving, NO_CREDIT, NO_NOTE_SAVED, nothingMore,
} from './change-actions.js';
import { clearTagBar } from '../services/tag-bar-service.js';
import { showGalleriesAboveAsOutline } from '../services/gallery-view-service.js';
import { restoreCollapsedStateLocallyIfNeeded } from '../services/edit-session-collapse-service.js';
import { clearSelectionStateForDeselect } from '../services/deselect-selection-state-service.js';
import { captureNoteAnchor, captureSortedExitAnchor, captureWindowTopNote, holdViewportRoot } from '../services/viewport-hold-service.js';
import { isEditedRootMovedElsewhere, takeOverInsteadOfEditing } from '../services/edit-lock-service.js';
import { isRootReorderLocked } from '../services/root-sort-service.js';
import { NOTE_MADE_BEFORE } from '../services/search-interaction-service.js';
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
export function refuseLeavingWhileDisconnected(noteId) {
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
    DOMUtils.setNoteEditable(DOMUtils.getNoteById(leftNoteId), false);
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

    const refreshOptions = {startedAt: startedAt};
    if (clickAnchor !== null) {
        refreshOptions.viewportHold = clickAnchor;
        refreshOptions.clickAnchor = clickAnchor;
    }
    const newContent = await actionChangeNotes({
        savedNoteId: NO_NOTE_SAVED,
        listChanges: () => [],
        credit: shouldRecordEditInteraction ? { noteId, type: 'edit' } : NO_CREDIT,
        onApplied: nothingMore,
        refresh: refreshOptions,
    });

    if (ModeContext.currentContent !== newContent) {
        ModeContext.setCurrentContent(newContent);
    }

    ModeContext.validate();
}

export function actionDeselectNote() {
    return actionDeselectNoteAndChange({ context: 'deselectNote', listChanges: () => [], refresh: {} });
}

// Leaves edit mode, and makes an action's changes with it in one request (change-actions.js):
// the edited note's save goes first, the list comes back with the note as it is shown.
export async function actionDeselectNoteAndChange({ context, listChanges, refresh }) {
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
    if (noteElement !== null) {
        // Keep the user's place (the caret, or the line being read) through
        // everything leaving edit mode changes: re-collapsing, the tag bar
        // closing, and the note re-rendering for viewing.
        // In a sorted tab the note may then move to its sorted place; the
        // surrounding notes stay on screen instead (docs/ui/controls.md).
        if (isEditingInWindow()) {
            // A note edited in a floating window: the list behind it stays where it is.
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
    } else {
        Logger.logDebug('Deselecting after note disappeared from DOM', { noteId });
        if (ModeContext.isDirty) {
            ModeContext.setDirty(false);
        }
    }

    const refreshOptions = { ...refresh, startedAt, context };
    if (viewportHold !== null) {
        refreshOptions.viewportHold = viewportHold;
    }
    await actionLeaveNoteAndChange({
        // A floating window it was edited in shows its notes again (floating-note-editing.js listens).
        leave: () => clearSelectionStateForDeselect(ModeContext),
        nextNoteId: null,
        listChanges,
        credit: NO_CREDIT,
        onApplied: nothingMore,
        refresh: refreshOptions,
    });

    ModeContext.validate();
}

/**
 * Makes an action's changes and shows the list after them, leaving edit mode first when a note is
 * being edited: its save, the changes and the list in one request (change-actions.js, whose
 * options these are). For an action on the list that does not keep the edited note open.
 */
export async function actionExitEditingAndChange({ listChanges, credit, onApplied, refresh }) {
    if (!ModeContext.isEditing) {
        return actionChangeNotes({ savedNoteId: NO_NOTE_SAVED, listChanges, credit, onApplied, refresh });
    }
    refuseLeavingWhileDisconnected(ModeContext.currentNoteId);
    return actionLeaveNoteAndChange({
        leave: actionExitEditingWithoutSavingOrRefreshing,
        nextNoteId: null,
        listChanges,
        credit,
        onApplied,
        refresh,
    });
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
    for (const change of changesOnLeaving(noteId)) {
        await NotesAPI.expandNote(change.noteId);
        change.answered();
    }
    const noteElement = getNoteElementIfPresent(noteId);
    if (noteElement !== null) {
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

    const refreshOptions = {startedAt: startedAt};
    if (viewportHold !== null) {
        refreshOptions.viewportHold = viewportHold;
    }
    if (clickAnchor !== null) {
        refreshOptions.clickAnchor = clickAnchor;
    }
    const newContent = await actionLeaveNoteAndChange({
        leave: () => moveEditingTo(newNoteId, initialCaretVisibility),
        nextNoteId: newNoteId,
        listChanges: () => [],
        credit: { noteId: newNoteId, type: 'edit' },
        onApplied: nothingMore,
        refresh: refreshOptions,
    });
    
    if (ModeContext.currentContent !== newContent) {
        ModeContext.setCurrentContent(newContent);
    }
  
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

// A new note, and the list with it open for editing, in one request (change-actions.js). `change`:
// what NotesAPI sends; `create()` only makes the note, for a floating window, which opens its new
// notes itself. Answers the new note's id.
export async function actionCreateAndEditNote({ context, change, create }) {
    if (isEditingInWindow()) {
        await actionSaveNote(ModeContext.currentNoteId);
        const made = await create();
        await openCreatedNote(made.id);
        return made.id;
    }
    let createdNoteId = null;
    const { isOpened, newContent } = await actionChangeAndOpenNote({
        context,
        change,
        // Opening it from another note is its edit credit in this search.
        credit: ModeContext.isEditing ? { noteId: NOTE_MADE_BEFORE, type: 'edit' } : NO_CREDIT,
        caret: NEW_NOTE_CARET.initialCaretVisibility,
        receiveOutcome(outcome) {
            createdNoteId = outcome.id;
            return createdNoteId;
        },
    });

    // Made, but its answer was lost: the list shows it, and which one it is is not known here.
    if (createdNoteId === null) throw new ChangeAlreadyApplied(context, null);
    if (!isOpened) {
        await openCreatedNote(createdNoteId);
        return createdNoteId;
    }
    if (ModeContext.currentContent !== newContent) ModeContext.setCurrentContent(newContent);
    ModeContext.validate();
    return createdNoteId;
}

/**
 * Makes a note (`change`: a new one, or a pasted one) and opens it, in one request with the save
 * of the note edited until then and its search credit. `receiveOutcome(outcome)` reads what the change answered and
 * names the note to open, or null to go on editing the same one. Answers whether that note was
 * opened, and its text. It is not opened when text reached the note being left meanwhile: the
 * caller opens it as a click would, which saves that text first.
 */
export async function actionChangeAndOpenNote({ context, change, credit, caret, receiveOutcome }) {
    const leftNoteId = ModeContext.isEditing ? ModeContext.currentNoteId : null;
    let openedNoteId = null;
    let isOpened = false;
    const isLeaving = leftNoteId !== null;
    const newContent = await actionChangeNotes({
        // The view shows the note being left as the server has it, so everything of it goes first.
        savedNoteId: isLeaving ? leftNoteId : NO_NOTE_SAVED,
        listChanges: () => [
            ...(isLeaving ? changesOnLeaving(leftNoteId) : []),
            { ...change, answered(outcome) { openedNoteId = receiveOutcome(outcome); } },
        ],
        credit,
        onApplied: nothingMore,
        refresh: {
            startedAt: performance.now(),
            context,
            editsAnsweredNote: true,
            // An answer that never came back opens nothing: the note being edited keeps its caret.
            keepEditingFocus: true,
            receiveAnswer() {
                if (openedNoteId === null) return true;
                if (!isLeaving) {
                    enterEditing(openedNoteId, caret);
                } else if (editedNoteHoldsUnsavedWork(leftNoteId)) {
                    return false;
                } else {
                    restoreCollapsedStateLocallyIfNeeded(DOMUtils.getNoteById(leftNoteId));
                    moveEditingTo(openedNoteId, caret);
                }
                isOpened = true;
                return true;
            },
        },
    });
    return { isOpened, newContent };
}
