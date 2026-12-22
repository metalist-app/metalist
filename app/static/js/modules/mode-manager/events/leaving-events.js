import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { actionSaveNote, editedNoteHoldsUnsavedWork } from '../actions/content-actions.js';
import { CommandGate } from '../services/command-gate-service.js';
import { releaseDepartingEditor } from '../services/edit-lock-service.js';
import { TypeAhead } from '../services/type-ahead-service.js';

// Leaving the page (docs/ui/state-handling.md, "Leaving the page"; agreed 2026-11-27).
// Hiding it (another tab, a minimized window, a phone app in the background) saves the note
// being edited at once, and the note stays in edit mode. Closing or reloading it with unsaved
// typing asks first, in the browser's own words, and starts the same save: Stay finds the
// typing saved, and Leave still sends it (a note save outlives its page, api-client.js).

const NOBODY = null;

function noteWithUnsavedWork() {
    if (!ModeContext.isEditing) return NOBODY;
    const noteId = ModeContext.currentNoteId;
    if (!editedNoteHoldsUnsavedWork(noteId)) return NOBODY;
    return noteId;
}

// The save waits for a command that is running; one that left edit mode has saved the note.
// Letters typed while the save runs are kept and typed in after it, as during the autosave.
// While disconnected nothing is sent: closing still asks, and the text is sent on reconnecting.
function saveEditedNoteNow(noteId, { departing }) {
    if (!ModeContext.isConnected) return;
    let saving = TypeAhead.NONE;
    const passId = ModeContext.editPassId;
    void CommandGate.runWhenFree('save on leaving', async () => {
        if (!ModeContext.isEditingNote(noteId) || ModeContext.editPassId !== passId) return;
        saving = TypeAhead.begin(noteId);
        const save = actionSaveNote(noteId);
        if (departing) await Promise.all([save, releaseDepartingEditor(ModeContext.pendingEditorSaveId)]);
        else await save;
    }).then(() => TypeAhead.finish(saving));
}

// Reload on the error card (error-overlay.js): the note being edited is saved first, and this
// settles once it is (at once when nothing is unsaved, or while disconnected, when reloading asks).
export async function saveEditedNoteBeforeLeaving() {
    const noteId = noteWithUnsavedWork();
    if (noteId === NOBODY || !ModeContext.isConnected) return;
    let saving = TypeAhead.NONE;
    await CommandGate.runWhenFree('save before reloading', async () => {
        if (!ModeContext.isEditingNote(noteId)) return;
        saving = TypeAhead.begin(noteId);
        await actionSaveNote(noteId);
    });
    TypeAhead.finish(saving);
}

function saveUnsavedWork() {
    const noteId = noteWithUnsavedWork();
    if (noteId === NOBODY) return;
    Logger.logDebug('Saving the edited note as the page is left', { noteId });
    saveEditedNoteNow(noteId, { departing: false });
}

function handlePageHide(event) {
    if (event.persisted) {
        saveUnsavedWork();
        return;
    }
    if (!ModeContext.isEditing || !ModeContext.isConnected) return;
    const pending = ModeContext.pendingEditorSaveId;
    if (pending !== null || noteWithUnsavedWork() === NOBODY) {
        return releaseDepartingEditor(pending);
    }
    saveEditedNoteNow(ModeContext.currentNoteId, { departing: true });
}

function handleVisibilityChange() {
    if (document.visibilityState !== 'hidden') return;
    saveUnsavedWork();
}

function handleBeforeUnload(event) {
    const noteId = noteWithUnsavedWork();
    if (noteId === NOBODY) return;
    saveEditedNoteNow(noteId, { departing: false });
    event.preventDefault();
    // Older browsers ask only when a return value is set.
    event.returnValue = '';
}

export function initLeavingEvents() {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    // Firefox can interrupt a pagehide listener during tab teardown while
    // still invoking a later one. Give the same event a second chance only
    // if the first listener never finished dispatching the save or release.
    const dispatched = new WeakSet();
    const dispatchOnce = event => {
        if (dispatched.has(event)) return;
        const result = handlePageHide(event);
        dispatched.add(event);
        return result;
    };
    window.addEventListener('pagehide', dispatchOnce, { capture: true });
    window.addEventListener('pagehide', dispatchOnce);
    window.addEventListener('beforeunload', handleBeforeUnload);
    Logger.logInit('Leaving events handler');
}
