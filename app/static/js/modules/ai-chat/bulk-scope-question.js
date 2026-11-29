/**
 * Pure description of tag proposals' question (ai-reads-whole-view.md, decided 2026-11-08):
 * which tags to suggest (existing, new or both, the last answer chosen at first), "Tag all N",
 * and Cancel last. Every note is tagged, in as many batches as it takes.
 */

export const TAG_FOCUS_CHOICES = Object.freeze([
    Object.freeze(['existing', 'Existing tags only']),
    Object.freeze(['new', 'New tags only']),
    Object.freeze(['both', 'Both, favoring existing tags']),
]);

export function describeScopeQuestion(event) {
    if (typeof event !== 'object' || event === null) {
        throw new TypeError('Scope question must be an object');
    }
    if (event.kind !== 'tag_scope_confirmation') throw new Error(`Unknown bulk question kind ${event.kind}`);
    for (const field of ['root_count', 'batch_count']) {
        if (!Number.isInteger(event[field]) || event[field] < 0) {
            throw new TypeError(`Scope question requires non-negative ${field}`);
        }
    }
    if (!TAG_FOCUS_CHOICES.some(([value]) => value === event.focus)) {
        throw new Error('Tag scope question requires a valid focus');
    }
    return { allLabel: `Tag all ${event.root_count}`, focusDefault: event.focus };
}

/** Answer value the server expects for a button, given the selected focus. */
export function scopeAnswerValue(event, choice, focusValue) {
    describeScopeQuestion(event);
    if (choice === 'cancel') return 'cancel';
    if (choice !== 'all') throw new Error(`Unknown scope choice ${choice}`);
    if (!TAG_FOCUS_CHOICES.some(([value]) => value === focusValue)) {
        throw new Error('Tag scope answer requires a selected focus');
    }
    return `focus_${focusValue}`;
}
