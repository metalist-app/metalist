// What a paste does, from what the clipboard holds and where the caret is. The decision alone, so a
// test can run every case; keyboard-events.js reads the clipboard and carries it out
// (docs/future-plans/one-writer-refactoring.md, idea 6).

export const PASTE = Object.freeze({
    // A password copied from the password generator: put in the note being edited, or in a new top
    // note, without being drawn as text (password-insert-service.js).
    GENERATED_PASSWORD: 'generatedPassword',
    // Image files: stored as files or embedded, in the note being edited or a new top note.
    IMAGE_FILES: 'imageFiles',
    // A file's icon preview instead of image bytes: refused, with the reason shown.
    FILE_REFERENCE_REFUSED: 'fileReferenceRefused',
    // The three below look at the text and may decline; the next step is then tried.
    // Dictated text whose tag phrase starts tags.
    DICTATED: 'dictated',
    // A format the clipboard names (code from an editor).
    FORMAT_DETECTED: 'formatDetected',
    // A format guessed from the text.
    FORMAT_GUESSED: 'formatGuessed',
    // Text whose URLs lost their tracking parameters: MetaList inserts the cleaned text.
    CLEANED_TEXT: 'cleanedText',
    // A note copied in MetaList, pasted under or after the note being edited, or in a new top note.
    COPIED_NOTE_CHILD: 'copiedNoteChild',
    COPIED_NOTE_SIBLING: 'copiedNoteSibling',
    COPIED_NOTE_NEW_TOP: 'copiedNoteNewTop',
    // Another app's HTML, sanitized, in the note being edited.
    SANITIZED_HTML: 'sanitizedHtml',
    // Another app's content in a new top note.
    EXTERNAL_NEW_TOP: 'externalNewTop',
    // The browser pastes.
    BROWSER_DEFAULT: 'browserDefault',
});

function requireBooleans(facts) {
    for (const [name, value] of Object.entries(facts)) {
        if (typeof value !== 'boolean') {
            throw new Error(`Paste ${name} must be a boolean`);
        }
    }
}

/**
 * The steps a paste tries, in order; the first that takes the paste ends it. Only DICTATED,
 * FORMAT_DETECTED and FORMAT_GUESSED can decline. `offersFormat`: a SANITIZED_HTML paste may
 * offer a guessed format afterwards.
 *
 * `hasEditableTarget`: the caret is in editable note text. `createsTopNote`: nothing is being
 * edited and the paste makes a new top note (clipboard-shortcut-policy-service.js).
 * `isCopiedNote`: the HTML carries MetaList's note marker. `htmlHasImage`: the HTML holds an
 * image. `hasFileReference`: the clipboard names a file. `lostTracking`: cleaning the URLs
 * changed the text. `isPlainPaste`: ⇧⌘V. `isGeneratedPassword`: the text is the password copied
 * last from the password generator.
 */
export function decidePaste(facts) {
    const {
        isEditing, hasCurrentNote, hasEditableTarget, createsTopNote, hasImageFiles, hasFileReference,
        hasHtml, htmlHasImage, isCopiedNote, lostTracking, isPlainPaste, isGeneratedPassword,
    } = facts;
    requireBooleans({
        isEditing, hasCurrentNote, hasEditableTarget, createsTopNote, hasImageFiles, hasFileReference,
        hasHtml, htmlHasImage, isCopiedNote, lostTracking, isPlainPaste, isGeneratedPassword,
    });
    const hasActiveNote = isEditing && hasCurrentNote;
    const isInline = hasActiveNote && hasEditableTarget;
    const isFormatChecked = !isPlainPaste;
    const takesClipboard = [isInline, createsTopNote].includes(true);
    if (takesClipboard && isGeneratedPassword) {
        return { steps: [PASTE.GENERATED_PASSWORD], offersFormat: false };
    }
    if (takesClipboard && hasImageFiles) {
        return { steps: [PASTE.IMAGE_FILES], offersFormat: false };
    }
    if (takesClipboard && htmlHasImage && hasFileReference) {
        return { steps: [PASTE.FILE_REFERENCE_REFUSED], offersFormat: false };
    }
    const steps = [];
    if (isInline && !isCopiedNote) {
        steps.push(PASTE.DICTATED);
        if (isFormatChecked) {
            steps.push(PASTE.FORMAT_DETECTED, PASTE.FORMAT_GUESSED);
        }
        if (!hasHtml && lostTracking) {
            steps.push(PASTE.CLEANED_TEXT);
            return { steps, offersFormat: false };
        }
    }
    if (isCopiedNote) {
        steps.push(...copiedNoteSteps({ hasActiveNote, createsTopNote, isPlainPaste }));
        return { steps, offersFormat: false };
    }
    if (isEditing && hasEditableTarget && hasHtml) {
        steps.push(PASTE.SANITIZED_HTML);
        return { steps, offersFormat: isInline && isFormatChecked };
    }
    if (createsTopNote) {
        steps.push(PASTE.EXTERNAL_NEW_TOP);
        return { steps, offersFormat: false };
    }
    steps.push(PASTE.BROWSER_DEFAULT);
    return { steps, offersFormat: false };
}

// A copied note with nowhere to go (a dialog is open, or the caret is in a text box) does
// nothing, and the browser pastes its text.
function copiedNoteSteps({ hasActiveNote, createsTopNote, isPlainPaste }) {
    if (hasActiveNote && isPlainPaste) {
        return [PASTE.COPIED_NOTE_CHILD];
    }
    if (hasActiveNote) {
        return [PASTE.COPIED_NOTE_SIBLING];
    }
    if (createsTopNote) {
        return [PASTE.COPIED_NOTE_NEW_TOP];
    }
    return [];
}
