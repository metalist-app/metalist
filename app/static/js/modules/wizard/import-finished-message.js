// The floating message when an import finishes: what came in, the folder it went into, and
// how many bookmarks were already there and so left out (never silently).
export function importFinishedMessage(noteCount, prefixFolder, skippedCount) {
    if (!Number.isInteger(noteCount) || !Number.isInteger(skippedCount) || typeof prefixFolder !== 'string') {
        throw new Error('importFinishedMessage requires the notes added, the folder and how many were skipped');
    }
    const notes = `${noteCount} ${noteCount === 1 ? 'note' : 'notes'}`;
    let message = `Imported ${notes}.`;
    if (prefixFolder !== '') message = `Imported ${notes} into ${prefixFolder}.`;
    if (skippedCount === 0) return message;
    const already = skippedCount === 1 ? '1 bookmark was' : `${skippedCount} bookmarks were`;
    return `${message.slice(0, -1)}; ${already} already there.`;
}
