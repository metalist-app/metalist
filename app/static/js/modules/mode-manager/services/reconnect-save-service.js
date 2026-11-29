import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { actionSaveNote, editedNoteHoldsUnsavedWork } from '../actions/content-actions.js';
import { CommandGate } from './command-gate-service.js';
import { TypeAhead } from './type-ahead-service.js';

// Saves that survive a bad connection, step 1 (docs/ready-to-build/commit-and-shutdown-protocol.md
// §3.2; agreed 2026-11-28). While MetaList cannot reach its server, the note being edited stays
// open and keeps what is typed (error-handler.js). Once the server answers again, signed in, the
// note sends what the server lacks, in edit mode: the caret, the focus and the scroll position stay.
// Letters typed while the save runs are kept and typed in after it, as during the autosave.
export function sendUnsentTextAfterReconnecting() {
    if (!ModeContext.isEditing) return;
    const noteId = ModeContext.currentNoteId;
    if (!editedNoteHoldsUnsavedWork(noteId)) return;
    Logger.logDebug('Sending the edited note after reconnecting', { noteId });
    let saving = TypeAhead.NONE;
    // A command that ran first and left edit mode has saved the note; a drop meanwhile keeps it
    // for the next reconnect.
    void CommandGate.runWhenFree('save on reconnecting', async () => {
        if (!ModeContext.isEditingNote(noteId) || !ModeContext.isConnected) return;
        saving = TypeAhead.begin(noteId);
        await actionSaveNote(noteId);
    }).finally(() => TypeAhead.finish(saving));
}
