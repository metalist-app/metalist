/**
 * Pure description of a Yes/No confirmation question from the server (kept free
 * of DOM and network imports so it can be unit tested).
 */

export const CONFIRMATION_QUESTION_KIND = 'change_confirmation';

/** The validated question, or a loud error for a malformed server event. */
export function describeConfirmationQuestion(event) {
    if (typeof event !== 'object' || event === null || event.type !== 'bulk_question') {
        throw new TypeError('Confirmation requires a bulk_question event');
    }
    if (event.kind !== CONFIRMATION_QUESTION_KIND) {
        throw new Error(`Not a confirmation question: ${event.kind}`);
    }
    if (typeof event.question_id !== 'string' || event.question_id === '') {
        throw new Error('Confirmation question requires question_id');
    }
    if (typeof event.label !== 'string' || event.label.trim() === '') {
        throw new Error('Confirmation question requires a label');
    }
    // Items are what the change applies to, such as web addresses; often none.
    if (!Array.isArray(event.items)
        || event.items.some((item) => typeof item !== 'string' || item === '')) {
        throw new Error('Confirmation question requires a list of non-empty items');
    }
    // Whether the server refuses every other change while it waits for the answer: the page
    // then holds the rest of the app (confirmation-card.js).
    if (typeof event.blocks_changes !== 'boolean') {
        throw new Error('Confirmation question requires blocks_changes');
    }
    // The main button's words: Apply for a change, Go ahead for a large send (ai-reads-whole-view.md §4).
    if (typeof event.confirm_label !== 'string' || event.confirm_label.trim() === '') {
        throw new Error('Confirmation question requires confirm_label');
    }
    return {
        questionId: event.question_id, label: event.label, items: [...event.items], blocksChanges: event.blocks_changes,
        confirmLabel: event.confirm_label,
    };
}
