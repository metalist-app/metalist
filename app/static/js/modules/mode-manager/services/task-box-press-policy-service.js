// What a press on a task's box does: the @todo box of a note, and a Markdown task's box
// (`- [ ]`). The decision alone, so a test can run every case; mouse-events.js reads the press
// and carries it out (docs/future-plans/one-writer-refactoring.md, idea 6).

export const TASK_BOX_PRESS = Object.freeze({
    // Not the box's to take: the press goes on to whatever else handles it (selecting the note,
    // say), as if the box were not there.
    PASS: 'pass',
    // The press is the box's and does nothing: no toggle, no edit mode, and a note being edited
    // keeps its focus.
    NOTHING: 'nothing',
    // The task is ticked or emptied.
    TOGGLE: 'toggle',
});

/**
 * - Disconnected, or in a locked note or one a search hides (`isNoteLockedOrHidden`): the press
 *   passes.
 * - In an embed (an embedded note or an embedded search): the box shows its source's state and
 *   never changes it.
 * - Otherwise the task is toggled.
 */
export function decideTaskBoxPress({ isConnected, isNoteLockedOrHidden, isInEmbed }) {
    for (const [name, value] of Object.entries({ isConnected, isNoteLockedOrHidden, isInEmbed })) {
        if (typeof value !== 'boolean') {
            throw new Error(`Task box press ${name} must be a boolean`);
        }
    }
    if (!isConnected || isNoteLockedOrHidden) {
        return TASK_BOX_PRESS.PASS;
    }
    if (isInEmbed) {
        return TASK_BOX_PRESS.NOTHING;
    }
    return TASK_BOX_PRESS.TOGGLE;
}
