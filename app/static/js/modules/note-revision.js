// The revision of the note being edited, which its saves start from (saves that survive a bad
// connection, step 4; docs/ready-to-build/commit-and-shutdown-protocol.md §3.3). The server raises
// it with every change to the note's text or tags and refuses a save made from an older one. The
// page keeps it on the note's element: from the view or the floating window that opened the note,
// then from each save's answer.
const FIRST_REVISION = 1;

function requireRevision(revision) {
    if (!Number.isInteger(revision) || revision < FIRST_REVISION) {
        throw new Error(`A note revision is a positive integer, not ${revision}`);
    }
    return revision;
}

export function recordNoteRevision(noteElement, revision) {
    if (!(noteElement instanceof HTMLElement)) {
        throw new Error('recordNoteRevision requires the note element');
    }
    const text = String(requireRevision(revision));
    if (noteElement.dataset.noteRevision !== text) noteElement.dataset.noteRevision = text;
}

export function noteRevisionOf(noteElement) {
    if (!(noteElement instanceof HTMLElement) || typeof noteElement.dataset.noteRevision !== 'string') {
        throw new Error('The note being saved has no revision: the view that opened it gives one');
    }
    return requireRevision(Number(noteElement.dataset.noteRevision));
}
