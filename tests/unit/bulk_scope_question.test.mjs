import assert from 'node:assert/strict';
import test from 'node:test';

import {
    describeScopeQuestion,
    scopeAnswerValue,
} from '../../app/static/js/modules/ai-chat/bulk-scope-question.js';


// Every note is tagged, in as many batches as it takes: the card asks only which tags
// (ai-reads-whole-view.md, decided 2026-11-08).
const TAGS = {
    kind: 'tag_scope_confirmation',
    root_count: 562,
    batch_count: 4,
    focus: 'both',
};


test('the tag card offers all notes and the focus, never a first part', () => {
    assert.deepEqual(describeScopeQuestion(TAGS), { allLabel: 'Tag all 562', focusDefault: 'both' });
});


test('answers carry the selected tag focus', () => {
    assert.equal(scopeAnswerValue(TAGS, 'all', 'new'), 'focus_new');
    assert.equal(scopeAnswerValue(TAGS, 'cancel', 'new'), 'cancel');
});


test('invalid scope questions and answers fail loudly', () => {
    assert.throws(() => describeScopeQuestion({ ...TAGS, kind: 'focus' }), /Unknown bulk question kind/);
    assert.throws(() => describeScopeQuestion({ ...TAGS, focus: 'all' }), /valid focus/);
    assert.throws(() => scopeAnswerValue(TAGS, 'all', null), /selected focus/);
    assert.throws(() => scopeAnswerValue(TAGS, 'prefix', 'new'), /Unknown scope choice/);
});
