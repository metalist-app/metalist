import { findNoteElement } from '../../editing-surface.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { NotesAPI } from '../../api-client.js';
import { DOMUtils } from '../../dom-utils.js';
import { getTagBarValue, setTagBarValue } from '../services/tag-bar-service.js';
import { sanitizeNoteHtmlForStorage } from '../../note-html-sanitizer.js';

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

// Whether the note being edited holds text or tags the server does not have (the close
// warning and the save on hiding the page, leaving-events.js). The editor itself is compared,
// as a save does, since text can arrive with no input recorded; asking records nothing.
export function editedNoteHoldsUnsavedWork(noteId) {
    if (ModeContext.currentNoteId !== noteId) {
        throw new Error(`Cannot ask about note ${noteId} - not the current note being edited (${ModeContext.currentNoteId})`);
    }
    // Selecting a note sets editing before its editable HTML arrives. Until then
    // the DOM holds the read-only preview, which must never become a draft.
    if (ModeContext.currentContent === null) return false;
    const noteElement = getNoteElementIfPresent(noteId);
    if (noteElement === null) return false;
    if (ModeContext.isDirty) return true;
    const rawHTML = DOMUtils.getNoteContentHTML(noteElement);
    if (rawHTML !== ModeContext.currentContent
        && sanitizeNoteHtmlForStorage(rawHTML) !== sanitizeNoteHtmlForStorage(ModeContext.currentContent)) {
        return true;
    }
    return getTagBarValue(noteElement) !== ModeContext.savedEditorTags;
}

// A tag command acknowledges only the saved tags in its own editing pass.
export function applyEditorTagChange(noteElement, passId, answer) {
    const previousTags = ModeContext.savedEditorTags;
    if (ModeContext.receiveEditorTagChange(noteElement.dataset.noteId, passId, answer)
        && getTagBarValue(noteElement) === previousTags) {
        setTagBarValue(noteElement, answer.tags);
    }
}

// Every editor save uses the same base, in-flight snapshot and acknowledgement.
async function sendEditorSave(save) {
    const response = await NotesAPI.saveNote(save.noteId, save.content, save.tags, save.revision, save.passId, save.id);
    if (!ModeContext.isPendingEditorSave(save)) return response;
    const element = getNoteElementIfPresent(save.noteId);
    if (element === null) throw new Error('The active editor disappeared during its save');
    const html = DOMUtils.getNoteContentHTML(element);
    const hasUnsentText = sanitizeNoteHtmlForStorage(html) !== save.content;
    const tagsChanged = ModeContext.savedEditorTags !== save.tags;
    ModeContext.acknowledgeEditorSave(save, response.revision, html, hasUnsentText);
    // Dictation, autocorrect and a tag edit can reach the editor while the request runs.
    if (tagsChanged && getTagBarValue(element) === save.tags) setTagBarValue(element, save.tags);
    return response;
}

async function saveEditor(noteId, idle) {
    if (!ModeContext.isEditingNote(noteId)) throw new Error(`Cannot save inactive note ${noteId}`);
    const element = getNoteElementIfPresent(noteId);
    if (element === null) {
        Logger.logDebug('Skipping save for missing note element', { noteId });
        return;
    }
    const content = reconcileContentBeforeSave(element);
    const save = ModeContext.beginEditorSave(noteId, content, getTagBarValue(element), idle);
    if (save === null) return;
    return sendEditorSave(save).finally(() => ModeContext.finishEditorSave(save));
}

export async function actionSaveNote(noteId) {
    Logger.logAction('saveNote', { noteId });
    return saveEditor(noteId, false);
}

export async function actionSaveNoteOnIdle(noteId) {
    Logger.logAction('saveNoteOnIdle', { noteId, idle: !ModeContext.isActive });
    return saveEditor(noteId, true);
}
