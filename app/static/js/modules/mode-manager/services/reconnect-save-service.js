import { isVaultReadOnly } from '../../deployment-profile.js';
import { findNoteContentElement } from '../../editing-surface.js';
import { FloatingMessages } from '../../floating-messages.js';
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
//
// A vault that came back read-only (its account lapsed and the hosted service restarted it;
// deployment-profile.js, noteVaultAccess) takes no save: see leaveEditingInReadOnlyVault.
export function sendUnsentTextAfterReconnecting() {
    if (!ModeContext.isEditing) return;
    if (isVaultReadOnly()) {
        leaveEditingInReadOnlyVault();
        return;
    }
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

const NOT_SAVED_READ_ONLY_KEY = 'read-only-vault-not-saved';
export const NOT_SAVED_READ_ONLY_MESSAGE = 'Not saved: this vault is read-only';

// The vault became read-only while a note was edited here. The server refuses its save, so edit
// mode ends without one and the note shows as it was last saved; what was typed since waits on a
// lasting card for copying, as when a note was changed elsewhere (edit-lock-service.js). With
// nothing unsaved, edit mode just ends.
export function leaveEditingInReadOnlyVault() {
    if (!ModeContext.isEditing) return;
    const noteId = ModeContext.currentNoteId;
    void CommandGate.runWhenFree('readOnlyVault.leaveEditing', async () => {
        if (!ModeContext.isEditingNote(noteId)) return;
        const editor = findNoteContentElement(noteId);
        if (!(editor instanceof HTMLElement)) {
            throw new Error('The note being edited is not shown');
        }
        const holdsUnsavedWork = editedNoteHoldsUnsavedWork(noteId);
        const unsaved = editor.innerText;
        // The typing goes onto the card below; the note itself is left as saved.
        if (ModeContext.isDirty) ModeContext.setDirty(false);
        const { actionExitEditingWithoutSavingOrRefreshing } = await import('../actions/selection-actions.js');
        actionExitEditingWithoutSavingOrRefreshing();
        const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
        await actionRefreshAndMaybeSelect({ context: 'vault-became-read-only' });
        if (!holdsUnsavedWork) return;
        FloatingMessages.show({
            text: NOT_SAVED_READ_ONLY_MESSAGE, type: 'error', detail: '',
            isClosable: true, isLasting: true, key: NOT_SAVED_READ_ONLY_KEY,
            action: { label: 'Copy', onSelect: () => navigator.clipboard.writeText(unsaved) },
        });
    });
}
