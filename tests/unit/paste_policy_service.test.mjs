import assert from 'node:assert/strict';
import test from 'node:test';

import { PASTE, decidePaste } from '../../app/static/js/modules/mode-manager/services/paste-policy-service.js';

// Plain text pasted while nothing is edited and nothing can take it.
const NOTHING = Object.freeze({
    isEditing: false,
    hasCurrentNote: false,
    hasEditableTarget: false,
    createsTopNote: false,
    hasImageFiles: false,
    hasFileReference: false,
    hasHtml: false,
    htmlHasImage: false,
    isCopiedNote: false,
    lostTracking: false,
    isPlainPaste: false,
    isGeneratedPassword: false,
});
// The caret is in the text of the note being edited.
const IN_NOTE = Object.freeze({ ...NOTHING, isEditing: true, hasCurrentNote: true, hasEditableTarget: true });
// The note is being edited, the caret is in its tag bar.
const IN_TAG_BAR = Object.freeze({ ...NOTHING, isEditing: true, hasCurrentNote: true });
// Nothing is edited: the paste makes a new top note.
const NEW_TOP = Object.freeze({ ...NOTHING, createsTopNote: true });
const TEXT_TRIES = [PASTE.DICTATED, PASTE.FORMAT_DETECTED, PASTE.FORMAT_GUESSED];

const CASES = [
    ['plain text in the note: the text is looked at, then the browser pastes',
        IN_NOTE, [...TEXT_TRIES, PASTE.BROWSER_DEFAULT], false],
    ['a plain paste in the note skips the formats',
        { ...IN_NOTE, isPlainPaste: true }, [PASTE.DICTATED, PASTE.BROWSER_DEFAULT], false],
    ['a password from the generator goes in the note hidden, whatever else the clipboard says',
        { ...IN_NOTE, isGeneratedPassword: true }, [PASTE.GENERATED_PASSWORD], false],
    ['a plain paste of a password hides it too',
        { ...IN_NOTE, isGeneratedPassword: true, isPlainPaste: true, lostTracking: true }, [PASTE.GENERATED_PASSWORD], false],
    ['text whose URLs lost tracking is inserted cleaned',
        { ...IN_NOTE, lostTracking: true }, [...TEXT_TRIES, PASTE.CLEANED_TEXT], false],
    ['with HTML the sanitizer cleans the links instead',
        { ...IN_NOTE, lostTracking: true, hasHtml: true }, [...TEXT_TRIES, PASTE.SANITIZED_HTML], true],
    ['HTML in the note is sanitized and may offer a format',
        { ...IN_NOTE, hasHtml: true }, [...TEXT_TRIES, PASTE.SANITIZED_HTML], true],
    ['a plain paste of HTML offers no format',
        { ...IN_NOTE, hasHtml: true, isPlainPaste: true }, [PASTE.DICTATED, PASTE.SANITIZED_HTML], false],
    ['a password with HTML beside it goes in hidden',
        { ...IN_NOTE, hasHtml: true, isGeneratedPassword: true }, [PASTE.GENERATED_PASSWORD], false],
    ['a password with nothing edited makes a new top note, hidden',
        { ...NEW_TOP, isGeneratedPassword: true }, [PASTE.GENERATED_PASSWORD], false],
    ['a password in the tag bar is left to the browser',
        { ...IN_TAG_BAR, isGeneratedPassword: true }, [PASTE.BROWSER_DEFAULT], false],
    ['a password with nowhere to go (a dialog, a text box) is left to the browser',
        { ...NOTHING, isGeneratedPassword: true }, [PASTE.BROWSER_DEFAULT], false],
    ['image files in the note',
        { ...IN_NOTE, hasImageFiles: true, hasHtml: true }, [PASTE.IMAGE_FILES], false],
    ['image files make a new top note',
        { ...NEW_TOP, hasImageFiles: true }, [PASTE.IMAGE_FILES], false],
    ['image files with nowhere to go are left to the browser',
        { ...NOTHING, hasImageFiles: true }, [PASTE.BROWSER_DEFAULT], false],
    ['image files come before a copied note',
        { ...IN_NOTE, hasImageFiles: true, isCopiedNote: true }, [PASTE.IMAGE_FILES], false],
    ['a file icon instead of image bytes is refused in the note',
        { ...IN_NOTE, hasHtml: true, htmlHasImage: true, hasFileReference: true }, [PASTE.FILE_REFERENCE_REFUSED], false],
    ['a file icon is refused for a new top note',
        { ...NEW_TOP, hasHtml: true, htmlHasImage: true, hasFileReference: true }, [PASTE.FILE_REFERENCE_REFUSED], false],
    ['an image in HTML with no file named is sanitized',
        { ...IN_NOTE, hasHtml: true, htmlHasImage: true }, [...TEXT_TRIES, PASTE.SANITIZED_HTML], true],
    ['a file named without an image in the HTML is ordinary text',
        { ...IN_NOTE, hasFileReference: true }, [...TEXT_TRIES, PASTE.BROWSER_DEFAULT], false],
    ['a copied note goes after the note being edited',
        { ...IN_NOTE, hasHtml: true, isCopiedNote: true }, [PASTE.COPIED_NOTE_SIBLING], false],
    ['a plain paste of a copied note goes under it',
        { ...IN_NOTE, hasHtml: true, isCopiedNote: true, isPlainPaste: true }, [PASTE.COPIED_NOTE_CHILD], false],
    ['a copied note pasted from the tag bar still goes after the note',
        { ...IN_TAG_BAR, hasHtml: true, isCopiedNote: true }, [PASTE.COPIED_NOTE_SIBLING], false],
    ['a copied note with nothing edited makes a new top note',
        { ...NEW_TOP, hasHtml: true, isCopiedNote: true }, [PASTE.COPIED_NOTE_NEW_TOP], false],
    ['a copied note with nowhere to go does nothing',
        { ...NOTHING, hasHtml: true, isCopiedNote: true }, [], false],
    ['text in the tag bar is left to the browser',
        IN_TAG_BAR, [PASTE.BROWSER_DEFAULT], false],
    ['HTML in the tag bar is left to the browser',
        { ...IN_TAG_BAR, hasHtml: true }, [PASTE.BROWSER_DEFAULT], false],
    ['cleaned text in the tag bar is left to the browser',
        { ...IN_TAG_BAR, lostTracking: true }, [PASTE.BROWSER_DEFAULT], false],
    ['text with nothing edited makes a new top note',
        NEW_TOP, [PASTE.EXTERNAL_NEW_TOP], false],
    ['HTML with nothing edited makes a new top note',
        { ...NEW_TOP, hasHtml: true }, [PASTE.EXTERNAL_NEW_TOP], false],
    ['text with nowhere to go is left to the browser',
        NOTHING, [PASTE.BROWSER_DEFAULT], false],
    ['editing with no note named: HTML in editable text is still sanitized, with no offer',
        { ...NOTHING, isEditing: true, hasEditableTarget: true, hasHtml: true }, [PASTE.SANITIZED_HTML], false],
];

for (const [what, facts, steps, offersFormat] of CASES) {
    test(`paste: ${what}`, () => {
        assert.deepEqual(decidePaste(facts), { steps, offersFormat });
    });
}

test('paste: every step is reached by a case', () => {
    const reached = new Set(CASES.flatMap(([, , steps]) => steps));
    assert.deepEqual([...reached].sort(), Object.values(PASTE).sort());
});

test('paste: a fact that is not a boolean is refused', () => {
    for (const name of Object.keys(NOTHING)) {
        assert.throws(() => decidePaste({ ...NOTHING, [name]: 'yes' }), new RegExp(`Paste ${name} must be a boolean`));
    }
});
