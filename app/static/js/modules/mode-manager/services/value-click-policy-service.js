// What a click does on a value a note shows for copying (a copyable value, an email address).
// The decision alone, so a test can run every case; mouse-events.js reads the click and carries
// it out (docs/future-plans/one-writer-refactoring.md, idea 6).

export const VALUE_CLICK = Object.freeze({
    // Not the value's to take: the click goes on to whatever else handles it.
    PASS: 'pass',
    // The value is copied.
    COPY: 'copy',
    // The click is the value's and goes no further: the note is not selected for editing.
    KEEP: 'keep',
});

/**
 * A copyable value: a click copies `text` (already tidied for copying), unless a note is being
 * edited (the value is text there), something is selected (the click ended a selection), the
 * click is on a link inside the value, or there is nothing to copy.
 */
export function decideCopyableClick({ isEditing, hasSelection, isOnLink, text }) {
    for (const [name, value] of Object.entries({ isEditing, hasSelection, isOnLink })) {
        if (typeof value !== 'boolean') {
            throw new Error(`Copyable click ${name} must be a boolean`);
        }
    }
    if (typeof text !== 'string') {
        throw new Error('Copyable click requires the text to copy');
    }
    if (isEditing || hasSelection || isOnLink || text === '') {
        return VALUE_CLICK.PASS;
    }
    return VALUE_CLICK.COPY;
}

/** An email address: the browser follows it; the click selects no note, unless one is edited. */
export function decideEmailClick({ isEditing }) {
    if (typeof isEditing !== 'boolean') {
        throw new Error('Email click isEditing must be a boolean');
    }
    if (isEditing) {
        return VALUE_CLICK.PASS;
    }
    return VALUE_CLICK.KEEP;
}
