import { ModeContextInstance as ModeContext } from '../mode-context.js';
import { CommandGate } from './command-gate-service.js';
import { NO_CREDIT, nothingMore } from '../actions/change-actions.js';
import { actionExitEditingAndChange } from '../actions/selection-actions.js';
import { NotesAPI } from '../../api-client.js';

// Convert to Note, from a text or Markdown file's card menu or its viewer
// (docs/ready-to-build/files-shown-not-copied.md §6): the card becomes the file's text in its
// note, as one saved change, so one Undo puts the card back. A note being edited is saved and
// left first, as before any action that redraws it.

const CONVERTED = 'converted';

/** Convert the card at `place` ({ noteId, occurrenceIndex }, file-to-note.js cardPlaceOf). */
export async function convertFileCardToNote(fileId, place) {
    if (typeof fileId !== 'string' || fileId === '') {
        throw new Error('convertFileCardToNote requires the file id');
    }
    if (place === null || typeof place !== 'object' || typeof place.noteId !== 'string' || !Number.isInteger(place.occurrenceIndex)) {
        throw new Error('convertFileCardToNote requires the card\'s note and its place in it');
    }
    if (ModeContext.isLoading || ModeContext.modalStack.length > 0) {
        return;
    }
    await CommandGate.run('file.convert_to_note', async () => {
        await actionExitEditingAndChange({
            listChanges: () => [{
                ...NotesAPI.convertFileChange(place.noteId, fileId, place.occurrenceIndex),
                answered(outcome) {
                    if (outcome.status !== CONVERTED) {
                        throw new Error('Convert to Note must answer that the card was converted');
                    }
                },
            }],
            credit: NO_CREDIT,
            onApplied: nothingMore,
            refresh: { startedAt: performance.now(), context: 'file.convertToNote' },
        });
    });
}
