// Convert to Note (docs/ready-to-build/files-shown-not-copied.md §6): which files it is offered
// for, and which card of a note was meant. The server decides again when asked
// (app/services/file_to_note.py); tests/unit/file_to_note.test.mjs holds the two to the same names.

const CONVERTS_TO_NOTE = /\.(txt|md|markdown)$/i;

/** Whether a file of this name can become a note: text and Markdown. */
export function convertsToNote(fileName) {
    if (typeof fileName !== 'string') {
        throw new Error('convertsToNote requires the file name');
    }
    return CONVERTS_TO_NOTE.test(fileName);
}

/**
 * Where a file's card (or its Open button) stands: the note that holds it and which of that
 * note's references it is, as the server counts them. Null for a file shown some other way (a
 * gallery tile), which has no card to replace.
 */
export function cardPlaceOf(element) {
    const reference = element.closest('[data-ref-occurrence]');
    if (reference === null) {
        return null;
    }
    const noteId = reference.dataset.refHostNoteId;
    const occurrenceIndex = Number(reference.dataset.refOccurrence);
    if (typeof noteId !== 'string' || noteId === '' || !Number.isInteger(occurrenceIndex) || occurrenceIndex < 0) {
        throw new Error('A file card is missing its note or its place in it');
    }
    return { noteId, occurrenceIndex };
}

/** The name a card shows, '' when it shows none. */
export function cardFileName(card) {
    const name = card.querySelector('.note-file-reference-name');
    if (name === null) {
        return '';
    }
    return name.textContent;
}

/**
 * The card whose box holds the point, among `cards`, or null. An embedded card takes the pointer
 * only on its Open and Download buttons (a click elsewhere on it edits the note), so a
 * right-click on its name or badge reaches the note: the menu finds the card by where it is.
 */
export function cardAtPoint(cards, clientX, clientY) {
    for (const card of cards) {
        const box = card.getBoundingClientRect();
        if (clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom) {
            return card;
        }
    }
    return null;
}
