import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { actionSaveNote, editedNoteHoldsUnsavedWork } from '../actions/content-actions.js';
import { CommandGate } from '../services/command-gate-service.js';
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
function saveEditedNoteNow(noteId) {
    if (!ModeContext.isConnected) return;
    let saving = TypeAhead.NONE;
    void CommandGate.runWhenFree('save on leaving', async () => {
        if (!ModeContext.isEditingNote(noteId)) return;
        saving = TypeAhead.begin(noteId);
        await actionSaveNote(noteId);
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
    saveEditedNoteNow(noteId);
}

function handleVisibilityChange() {
    if (document.visibilityState !== 'hidden') return;
    saveUnsavedWork();
}

function handleBeforeUnload(event) {
    const noteId = noteWithUnsavedWork();
    if (noteId === NOBODY) return;
    saveEditedNoteNow(noteId);
    event.preventDefault();
    // Older browsers ask only when a return value is set.
    event.returnValue = '';
}

export function initLeavingEvents() {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    // Some browsers hide a closing page without saying so first.
    window.addEventListener('pagehide', saveUnsavedWork);
    window.addEventListener('beforeunload', handleBeforeUnload);
    Logger.logInit('Leaving events handler');
}
