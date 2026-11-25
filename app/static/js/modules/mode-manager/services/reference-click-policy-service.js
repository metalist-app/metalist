// What a click on a link to a note does: the decision alone, so a test can run every case;
// mouse-events.js reads the click and carries it out
// (docs/future-plans/one-writer-refactoring.md, idea 6).

// The links to notes: one written in a note ([[note]]), a reference in an AI answer (it carries
// the search that found its evidence), and an AI answer's "Open all references".
export const REFERENCE_LINK = Object.freeze({
    NOTE: 'note',
    AI_REFERENCE: 'aiReference',
    AI_ALL_REFERENCES: 'aiAllReferences',
});

export const REFERENCE_CLICK = Object.freeze({
    // Nothing happens, and nothing is said.
    IGNORE: 'ignore',
    // Nothing happens while the server cannot be reached; the caller notes it.
    IGNORE_DISCONNECTED: 'ignoreDisconnected',
    // The linked note, on a page of its own.
    OPEN_NOTE: 'openNote',
    // The reference's search, on a page of its own.
    OPEN_QUERY: 'openQuery',
});

/**
 * What a click on `link` (a REFERENCE_LINK) does.
 * - While a note is edited a link is text and the click is ignored, except in an AI answer
 *   copied into a note (`isInCopiedAiAnswer`): there the link acts, the edit saved and left
 *   first, as before any dialog.
 * - Disconnected, nothing acts.
 * - An AI reference opens its search; a link written in a note opens that note.
 */
export function decideReferenceClick({ link, isEditing, isInCopiedAiAnswer, isConnected }) {
    if (!Object.values(REFERENCE_LINK).includes(link)) {
        throw new Error(`Reference click requires a link to a note, got ${link}`);
    }
    for (const [name, value] of Object.entries({ isEditing, isInCopiedAiAnswer, isConnected })) {
        if (typeof value !== 'boolean') {
            throw new Error(`Reference click ${name} must be a boolean`);
        }
    }
    if (isEditing && !isInCopiedAiAnswer) {
        return { action: REFERENCE_CLICK.IGNORE, leavesEditing: false };
    }
    if (!isConnected) {
        return { action: REFERENCE_CLICK.IGNORE_DISCONNECTED, leavesEditing: false };
    }
    if (link === REFERENCE_LINK.NOTE) {
        return { action: REFERENCE_CLICK.OPEN_NOTE, leavesEditing: isEditing };
    }
    return { action: REFERENCE_CLICK.OPEN_QUERY, leavesEditing: isEditing };
}
