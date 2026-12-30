import { findNoteElement } from '../../editing-surface.js';
import { ErrorHandler } from '../../error-handler.js';
import { escapeHtml } from '../../html-escape.js';
import { passwordsFitSiteRules } from '../../password-site-rules.js';
import { MS_PER_SECOND } from '../../time-units.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import { addNoteWithTextAtTop } from '../actions/note-actions.js';
import { actionDeselectNote, refuseLeavingWhileDisconnected } from '../actions/selection-actions.js';
import { appendStyleTagToken } from './add-style-service.js';
import { readEditorText } from './editor-text-service.js';
import { insertPasswordPlan, pastePasswordPlan } from './password-insert-plan.js';
import { getTagBarValue, setTagBarValue } from './tag-bar-service.js';

// A password going into a note is never readable on screen, for anyone looking over the person's
// shoulder (the maintainer, 2026-12-25; docs/ui/content-formatting.md, "A password in a note's
// text"): a new one (Insert Password), or one copied from the password generator and pasted.
// - With no note being edited it becomes a new top note, shown as dots and not opened.
// - In the note being edited it is typed, covered before the page is drawn again, and the note is
//   saved and closed, which shows it as dots. When the save fails the note stays open, still
//   covered; while disconnected nothing is typed.
// Where a password would show even in the closed note (password-insert-plan.js), nothing is typed.

const COVER_HIGHLIGHT = 'metalist-password-cover';
const NOWHERE_TO_HIDE_MESSAGE = 'A password would show here. Put the caret outside the brackets, or in another note.';
const NOT_SHOWN_MESSAGE = 'The password was added as a new note. This view does not show it.';
const MESSAGE_SECONDS = 6;

function showMessage(message) {
    ErrorHandler.showInfoBanner(message, MESSAGE_SECONDS * MS_PER_SECOND);
}

function editedContent(noteElement) {
    const content = noteElement === null ? null : noteElement.querySelector(':scope > .note-content');
    if (!(content instanceof HTMLElement)) throw new Error('A password goes in the text of the note being edited');
    return content;
}

// Types `text` over `range` with the caret after it, and covers it. All in one step of the page:
// a typed password is never drawn uncovered. The cover goes with the text once the note closes.
function typeCovered(content, range, text) {
    content.focus({ preventScroll: true });
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    if (!document.execCommand('insertText', false, text)) throw new Error('The browser did not type the password');
    const typed = readEditorText(content);
    const end = typed.offsetOf(selection.focusNode, selection.focusOffset);
    CSS.highlights.set(COVER_HIGHLIGHT, new Highlight(typed.rangeOf(end - text.length, end)));
}

// Types what `planFor(note)` gives in the note being edited, in place of `range`, and closes it.
async function putInEditedNote(noteId, range, planFor) {
    if (!ModeContext.isEditingNote(noteId)) throw new Error(`A password needs the note being edited: ${noteId}`);
    const noteElement = findNoteElement(noteId);
    const content = editedContent(noteElement);
    if (!(range instanceof Range) || !content.contains(range.startContainer) || !content.contains(range.endContainer)) {
        throw new Error('A password goes in the text of the note being edited');
    }
    refuseLeavingWhileDisconnected(noteId);
    const tagBarText = getTagBarValue(noteElement);
    const editor = readEditorText(content);
    const selection = {
        start: editor.offsetOf(range.startContainer, range.startOffset),
        end: editor.offsetOf(range.endContainer, range.endOffset),
    };
    const isBlank = editor.text.trim() === '' && content.querySelector('img') === null;
    const plan = planFor({ tagBarText, contentText: editor.text, isBlank, selection });
    if (plan === null) {
        showMessage(NOWHERE_TO_HIDE_MESSAGE);
        return;
    }
    let place = range;
    if (plan.at !== selection) place = editor.rangeOf(plan.at.start, plan.at.end);
    typeCovered(content, place, plan.text);
    for (const tag of plan.addedTags) setTagBarValue(noteElement, appendStyleTagToken(tagBarText, tag));
    await actionDeselectNote();
    CSS.highlights.delete(COVER_HIGHLIGHT);
}

async function addAsNewNote(plan, context) {
    const { isAdded, isShown } = await addNoteWithTextAtTop({ content: escapeHtml(plan.text), tags: plan.addedTags.join(' '), context });
    if (isAdded && !isShown) showMessage(NOT_SHOWN_MESSAGE);
}

const EMPTY_NOTE = Object.freeze({ tagBarText: '', contentText: '', isBlank: true, selection: Object.freeze({ start: 0, end: 0 }) });

// As the password generator makes one: by its remembered checkbox, from the browser's random source.
function howPasswordsAreMade() {
    return { fitsSiteRules: passwordsFitSiteRules(), fillRandomValues: null };
}

/** Insert Password in the note being edited, in place of `range`. */
export async function insertNewPassword(noteId, range) {
    await putInEditedNote(noteId, range, (note) => insertPasswordPlan({ ...note, ...howPasswordsAreMade() }));
}

/** Insert Password with no note being edited. */
export async function addNewPasswordNote() {
    await addAsNewNote(insertPasswordPlan({ ...EMPTY_NOTE, ...howPasswordsAreMade() }), 'insertPassword');
}

/** A password copied from the password generator, pasted in the note being edited over `range`. */
export async function pastePassword(noteId, range, password) {
    await putInEditedNote(noteId, range, (note) => pastePasswordPlan({ ...note, password }));
}

/** One pasted with no note being edited. */
export async function pastePasswordAsNote(password) {
    await addAsNewNote(pastePasswordPlan({ ...EMPTY_NOTE, password }), 'pastePassword');
}
