// What a click does on the title of a folding callout or of a <details> fold
// (docs/ui/content-formatting.md, Callouts and HTML). The browser opens or closes the fold on
// its own; the decision is whether that stands and whether it is written into the note.
// The decision alone, so a test can run every case; mouse-events.js reads the click and carries
// it out (docs/future-plans/one-writer-refactoring.md, idea 6).

export const FOLD_TITLE_CLICK = Object.freeze({
    // The browser folds it here, and nothing is written: it lasts until the list is drawn again.
    FOLD_HERE_ONLY: 'foldHereOnly',
    // The click is stopped: the fold stays as it is.
    REFUSE: 'refuse',
    // The browser folds it, and the fold is written into the note so it stays.
    FOLD_AND_WRITE: 'foldAndWrite',
});

/**
 * - Disconnected, or in an embed of the note: it folds here only.
 * - In a locked note or one a search hides (`isNoteLockedOrHidden`): nothing changes.
 * - Otherwise it folds and the note is written.
 */
export function decideFoldTitleClick({ isConnected, isInEmbed, isNoteLockedOrHidden }) {
    for (const [name, value] of Object.entries({ isConnected, isInEmbed, isNoteLockedOrHidden })) {
        if (typeof value !== 'boolean') {
            throw new Error(`Fold title click ${name} must be a boolean`);
        }
    }
    if (!isConnected || isInEmbed) {
        return FOLD_TITLE_CLICK.FOLD_HERE_ONLY;
    }
    if (isNoteLockedOrHidden) {
        return FOLD_TITLE_CLICK.REFUSE;
    }
    return FOLD_TITLE_CLICK.FOLD_AND_WRITE;
}
