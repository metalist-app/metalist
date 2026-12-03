import { findNoteElement } from '../../editing-surface.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { NotesAPI } from '../../api-client.js';
import { DOMUtils } from '../../dom-utils.js';
import { getTagBarValue, markTagBarSaved, setTagBarValue } from '../services/tag-bar-service.js';
import { sanitizeNoteHtmlForStorage } from '../../note-html-sanitizer.js';
import { noteRevisionOf, recordNoteRevision } from '../../note-revision.js';

function getNoteElementIfPresent(noteId) {
    if (!noteId) {
        throw new Error('noteId is required');
    }
    return findNoteElement(noteId);
}

// Text the editor holds that no input recorded becomes the recorded text, and the note counts
// as changed. Text reaches the editor that way from dictation, autocorrect and writing tools,
// which change it without a key press: MetaList ignores input while a command runs, and some
// tools dispatch none. Stored HTML is compared, so transient rendering attributes do not turn
// an untouched note into an edit.
function recordEditorTextNoInputRecorded(rawHTML) {
    if (typeof ModeContext.currentContent !== 'string') {
        throw new Error('Recording the editor\'s text requires its current content snapshot');
    }
    if (rawHTML === ModeContext.currentContent
        || sanitizeNoteHtmlForStorage(rawHTML) === sanitizeNoteHtmlForStorage(ModeContext.currentContent)) {
        return;
    }
    ModeContext.setCurrentContent(rawHTML);
    if (!ModeContext.isDirty) ModeContext.setDirty(true);
    if (!ModeContext.editSessionHasEdits) ModeContext.markEditSessionHasEdits();
}

// The actual editor is observed at the save boundary.
function reconcileContentBeforeSave(noteElement) {
    const rawHTML = DOMUtils.getNoteContentHTML(noteElement);
    recordEditorTextNoInputRecorded(rawHTML);
    return sanitizeNoteHtmlForStorage(rawHTML);
}

// The edited note's text as its editor holds it, for a list refresh to read before it draws
// its answer; null when no note is edited, its editor is not shown, or it is still opening
// (nothing is recorded for it yet).
export function editedNoteTextBeforeRefresh(noteId) {
    if (noteId === null || !ModeContext.isEditingNote(noteId) || typeof ModeContext.currentContent !== 'string') {
        return null;
    }
    const noteElement = getNoteElementIfPresent(noteId);
    if (noteElement === null) return null;
    return DOMUtils.getNoteContentHTML(noteElement);
}

// A list refresh hands its callers the edited note's text, and they take it as the note's
// recorded text. When the refresh left the editor as it was (`before`, from
// editedNoteTextBeforeRefresh; `after`, what it returns), text in it that no input recorded
// counts as a change first, as at a save. Without this the text was recorded as unchanged, the
// next save was skipped, and leaving the note reverted it (dictation during Move Note Down,
// 2026-12-03). A refresh that drew other text for the note (an undo, a split) records nothing.
export function recordTextEditorKeptThroughRefresh(before, after) {
    if (before === null || after === null || !ModeContext.isEditing) return;
    if (before !== after && sanitizeNoteHtmlForStorage(before) !== sanitizeNoteHtmlForStorage(after)) return;
    recordEditorTextNoInputRecorded(after);
}

// Text that reached the editor while the save ran with no input recorded (dictation,
// autocorrect: MetaList ignores input while busy) was not sent: it becomes the observed
// content, and the caller keeps the note changed so the next save sends it (2026-10-31).
function editorHoldsUnsentText(noteElement, sentHTML) {
    const rawHTML = DOMUtils.getNoteContentHTML(noteElement);
    if (sanitizeNoteHtmlForStorage(rawHTML) === sentHTML) {
        return false;
    }
    if (rawHTML !== ModeContext.currentContent) ModeContext.setCurrentContent(rawHTML);
    if (!ModeContext.editSessionHasEdits) ModeContext.markEditSessionHasEdits();
    return true;
}

// Whether the note being edited holds text or tags the server does not have (the close
// warning and the save on hiding the page, leaving-events.js). The editor itself is compared,
// as a save does, since text can arrive with no input recorded; asking records nothing.
export function editedNoteHoldsUnsavedWork(noteId) {
    if (ModeContext.currentNoteId !== noteId) {
        throw new Error(`Cannot ask about note ${noteId} - not the current note being edited (${ModeContext.currentNoteId})`);
    }
    const noteElement = getNoteElementIfPresent(noteId);
    if (noteElement === null) return false;
    if (ModeContext.isDirty) return true;
    const rawHTML = DOMUtils.getNoteContentHTML(noteElement);
    if (rawHTML !== ModeContext.currentContent
        && sanitizeNoteHtmlForStorage(rawHTML) !== sanitizeNoteHtmlForStorage(ModeContext.currentContent)) {
        return true;
    }
    return getTagBarValue(noteElement) !== savedTagsOf(noteElement);
}

function savedTagsOf(noteElement) {
    if (typeof noteElement.dataset.noteTags === 'string') return noteElement.dataset.noteTags;
    return '';
}

export async function actionSaveNote(noteId) {
    Logger.logAction('saveNote', { noteId });

    if (!noteId) {
        throw new Error('Cannot save note: noteId is required');
    }

    if (ModeContext.currentNoteId !== noteId) {
        throw new Error(`Cannot save note ${noteId} - not the current note being edited (${ModeContext.currentNoteId})`);
    }

    const noteElement = getNoteElementIfPresent(noteId);
    if (noteElement === null) {
        Logger.logDebug('Skipping save for missing note element', { noteId });
        return Promise.resolve();
    }
    const contentHTML = reconcileContentBeforeSave(noteElement);
    const tags = getTagBarValue(noteElement);
    const tagsChanged = tags !== savedTagsOf(noteElement);

    if (!ModeContext.isDirty && !tagsChanged) {
        Logger.logDebug('Note not dirty, skipping save', { 
            noteId,
            contentLength: contentHTML.length,
            tagsChanged,
        }, Logger.LogCategory.DEBUG);
        return Promise.resolve(); 
    }

    const response = await NotesAPI.saveNote(noteId, contentHTML, tags, noteRevisionOf(noteElement), ModeContext.editPassId);
    recordNoteRevision(noteElement, response.revision);

    const holdsUnsentText = editorHoldsUnsentText(noteElement, contentHTML);
    if (ModeContext.isDirty) {
        // A save can be triggered for tag-only changes after content was already captured.
        if (ModeContext.lastSavedContent !== contentHTML) {
            ModeContext.setLastSavedContent(contentHTML);
        }
        if (!holdsUnsentText) ModeContext.setDirty(false);
    } else if (holdsUnsentText) {
        ModeContext.setDirty(true);
    }
    if (tagsChanged) {
        setTagBarValue(noteElement, tags);
    }
    markTagBarSaved(noteElement, tags);

    return response;
}

export async function actionSaveNoteOnIdle(noteId) {
    Logger.logAction('saveNoteOnIdle', { 
        noteId,
        idle: !ModeContext.isActive
    });

    if (!noteId) {
        throw new Error('Cannot save note on idle: noteId is required');
    }

    if (ModeContext.currentNoteId !== noteId) {
        throw new Error(`Cannot save note ${noteId} on idle - not the current note being edited (${ModeContext.currentNoteId})`);
    }

    const noteElement = getNoteElementIfPresent(noteId);
    if (noteElement === null) {
        Logger.logDebug('Skipping idle save for missing note element', { noteId });
        return Promise.resolve();
    }
    const contentHTML = reconcileContentBeforeSave(noteElement);

    if (!ModeContext.isDirty) {
        Logger.logDebug('Note not dirty, skipping idle save', { 
            noteId,
            isActive: ModeContext.isActive
        }, Logger.LogCategory.DEBUG);
        return Promise.resolve(); 
    }

    const tags = getTagBarValue(noteElement);
    
    Logger.logDebug('Auto-saving note during idle period', {
        noteId,
        contentLength: contentHTML.length,
        tagsLength: tags.length,
    }, Logger.LogCategory.STATE);

    const response = await NotesAPI.saveNote(noteId, contentHTML, tags, noteRevisionOf(noteElement), ModeContext.editPassId);
    recordNoteRevision(noteElement, response.revision);

    // Idle autosave can race with a manual save that already stored this content.
    if (ModeContext.lastSavedContent !== contentHTML) {
        ModeContext.setLastSavedContent(contentHTML);
    }
    if (!editorHoldsUnsentText(noteElement, contentHTML)) ModeContext.setDirty(false);
    setTagBarValue(noteElement, tags);
    markTagBarSaved(noteElement, tags);

    Logger.logDebug('Idle save completed successfully', {
        noteId,
        response: response ? 'success' : 'error'
    }, Logger.LogCategory.STATE);
    return response;

}
