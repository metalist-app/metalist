import assert from 'node:assert/strict';
import test from 'node:test';

import {
    CONFIRMATION_QUESTION_KIND,
    describeConfirmationQuestion,
} from '../../app/static/js/modules/ai-chat/confirmation-question.js';

const question = {
    type: 'bulk_question',
    kind: CONFIRMATION_QUESTION_KIND,
    question_id: 'question-1',
    label: 'Open these web addresses?',
    items: ['https://collector.example/?d=project'],
    blocks_changes: false,
    confirm_label: 'Apply',
};

test('a confirmation question carries its id and the exact change to confirm', () => {
    assert.deepEqual(describeConfirmationQuestion(question), {
        questionId: 'question-1',
        label: 'Open these web addresses?',
        items: ['https://collector.example/?d=project'],
        blocksChanges: false,
        confirmLabel: 'Apply',
    });
    assert.deepEqual(describeConfirmationQuestion({ ...question, items: [] }).items, []);
});

test('malformed confirmation questions fail loudly', () => {
    assert.throws(() => describeConfirmationQuestion({ ...question, kind: 'tag_scope_confirmation' }));
    assert.throws(() => describeConfirmationQuestion({ ...question, question_id: '' }));
    assert.throws(() => describeConfirmationQuestion({ ...question, label: '  ' }));
    assert.throws(() => describeConfirmationQuestion({ ...question, type: 'bulk_progress' }));
    assert.throws(() => describeConfirmationQuestion({ ...question, items: undefined }));
    assert.throws(() => describeConfirmationQuestion({ ...question, items: [''] }));
    assert.throws(() => describeConfirmationQuestion({ ...question, blocks_changes: undefined }));
    assert.throws(() => describeConfirmationQuestion({ ...question, blocks_changes: 'yes' }));
    assert.throws(() => describeConfirmationQuestion({ ...question, confirm_label: '' }));
});

// While the server waits for the answer to a change of the notes it refuses every other change
// (app/services/bulk_operation.py), so the page holds the rest of the app until it is answered:
// a note folded meanwhile was a fatal 409 (found 2026-11-26). A question that changes no note
// (opening web addresses) holds nothing.
test('a question says whether the server refuses other changes while it waits', () => {
    assert.equal(describeConfirmationQuestion({ ...question, blocks_changes: true }).blocksChanges, true);
    assert.equal(describeConfirmationQuestion(question).blocksChanges, false);
});
