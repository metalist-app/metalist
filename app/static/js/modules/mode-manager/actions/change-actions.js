import { ModeContextInstance as ModeContext } from '../mode-context.js';
import { actionSaveNoteWith, editedNoteHoldsUnsavedWork } from './content-actions.js';
import { actionRefreshAndMaybeSelect, runBeforeListIsDrawn } from './ui-actions.js';
import { withCredit } from '../services/search-interaction-service.js';
import { expandedEditSessionChanges, restoreCollapsedStateLocallyIfNeeded } from '../services/edit-session-collapse-service.js';
import { findNoteElement } from '../../editing-surface.js';

// Everything one action changes and the list after it, in one request (docs/design/
// differential-view-protocol.md, "Changes and their view in one request"). Every action that
// changes notes and then shows the list goes through here, so none sends a request per step.

export const NO_NOTE_SAVED = null;
export const NO_CREDIT = null;

// Nothing more to do once the changes are applied.
export function nothingMore() {}

// The edited note, when an action on it finds edits in it: its text goes first.
export function editedNoteToSave(noteId) {
    if (ModeContext.editSessionHasEdits && ModeContext.isEditingNote(noteId)) return noteId;
    return NO_NOTE_SAVED;
}

/**
 * Sends the unsaved text of `savedNoteId` (the edited note, or NO_NOTE_SAVED), the changes
 * `listChanges()` names (NotesAPI.noteChange and its neighbours; asked once the text was read),
 * and search credit (`credit`: { noteId, type }, or NO_CREDIT), and draws the list they answer.
 * `onApplied(outcomes)` runs once they are applied and before the list is drawn; outcomes is null
 * when what they answered is lost. `refresh`: the list read's own options. Answers what it answers.
 */
export function actionChangeNotes({ savedNoteId, listChanges, credit, onApplied, refresh }) {
    if (typeof listChanges !== 'function' || typeof onApplied !== 'function') {
        throw new Error('actionChangeNotes requires listChanges and onApplied');
    }
    return actionRefreshAndMaybeSelect({
        ...refresh,
        async change(sendView) {
            const sendAll = (saves) => {
                const changes = [...saves, ...listChanges()];
                if (credit === NO_CREDIT) return sendView(changes);
                return withCredit(credit.noteId, credit.type, credits => sendView([...changes, ...credits]));
            };
            let answer;
            if (savedNoteId === NO_NOTE_SAVED) answer = await sendAll([]);
            else answer = await actionSaveNoteWith(savedNoteId, sendAll);
            runBeforeListIsDrawn(() => onApplied(answer.outcomes));
            return answer;
        },
    });
}

// What leaving the edited note still has to store besides its text: a collapsed note that was
// edited stays open.
export function changesOnLeaving(noteId) {
    const noteElement = findNoteElement(noteId);
    if (noteElement === null) return [];
    return expandedEditSessionChanges(noteElement);
}

/**
 * Leaves the edited note (`leave()`: out of edit mode, or on to another note) and makes an
 * action's changes, in one request with the note's save. The note is left only once its text is
 * stored: a save that fails keeps it open with its text. With nothing to store it is left at once.
 * `nextNoteId`: the note edited afterwards, or null. The rest is as for actionChangeNotes.
 */
export async function actionLeaveNoteAndChange({ leave, nextNoteId, listChanges, credit, onApplied, refresh }) {
    const leftNoteId = ModeContext.currentNoteId;
    if (!ModeContext.isEditingNote(leftNoteId)) throw new Error('No note is being edited to leave');
    const leaveNote = () => {
        const noteElement = findNoteElement(leftNoteId);
        if (noteElement !== null) restoreCollapsedStateLocallyIfNeeded(noteElement);
        leave();
    };
    const isStored = () => !editedNoteHoldsUnsavedWork(leftNoteId) && changesOnLeaving(leftNoteId).length === 0;
    if (isStored()) {
        leaveNote();
        return actionChangeNotes({ savedNoteId: NO_NOTE_SAVED, listChanges, credit, onApplied, refresh });
    }
    const receiveAnswer = () => {
        // Text can reach the note while the request is out (dictation sends it with no key press):
        // it is saved as well before the note is left.
        if (editedNoteHoldsUnsavedWork(leftNoteId)) return false;
        leaveNote();
        return true;
    };
    const answered = await actionChangeNotes({
        savedNoteId: leftNoteId,
        listChanges: () => [...changesOnLeaving(leftNoteId), ...listChanges()],
        credit,
        onApplied,
        refresh: { ...refresh, viewEditingNoteId: nextNoteId, receiveAnswer },
    });
    // Still open: such text, or changes that had nothing to do and so brought no list.
    if (!ModeContext.isEditingNote(leftNoteId)) return answered;
    return actionLeaveNoteAndChange({
        leave, nextNoteId, listChanges: () => [], credit: NO_CREDIT, onApplied: nothingMore, refresh,
    });
}
