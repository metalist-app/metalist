import assert from 'node:assert/strict';
import test from 'node:test';

import {
    REFERENCE_CLICK, REFERENCE_LINK, decideReferenceClick,
} from '../../app/static/js/modules/mode-manager/services/reference-click-policy-service.js';

const { NOTE, AI_REFERENCE, AI_ALL_REFERENCES } = REFERENCE_LINK;
const reading = { isEditing: false, isInCopiedAiAnswer: false, isConnected: true };
// A link in the AI chat's own answer, or in an answer copied into a note nobody edits.
const readingAiAnswer = { ...reading, isInCopiedAiAnswer: true };
const editing = { isEditing: true, isInCopiedAiAnswer: false, isConnected: true };
const editingCopiedAnswer = { isEditing: true, isInCopiedAiAnswer: true, isConnected: true };

// Every case: [what it is, the click, what it does, whether the edit is saved and left first].
const CASES = [
    ['a link written in a note', { ...reading, link: NOTE }, REFERENCE_CLICK.OPEN_NOTE, false],
    ['an AI reference', { ...reading, link: AI_REFERENCE }, REFERENCE_CLICK.OPEN_QUERY, false],
    ['Open all references', { ...reading, link: AI_ALL_REFERENCES }, REFERENCE_CLICK.OPEN_QUERY, false],
    ['an AI reference in a copied answer', { ...readingAiAnswer, link: AI_REFERENCE }, REFERENCE_CLICK.OPEN_QUERY, false],

    // While a note is edited a link is text.
    ['a link written in a note, while editing', { ...editing, link: NOTE }, REFERENCE_CLICK.IGNORE, false],
    ['an AI reference in the chat, while editing', { ...editing, link: AI_REFERENCE }, REFERENCE_CLICK.IGNORE, false],
    ['Open all references in the chat, while editing', { ...editing, link: AI_ALL_REFERENCES }, REFERENCE_CLICK.IGNORE, false],

    // An AI answer copied into a note: its links act, the edit saved and left first.
    ['an AI reference in a copied answer, while editing', { ...editingCopiedAnswer, link: AI_REFERENCE }, REFERENCE_CLICK.OPEN_QUERY, true],
    ['Open all references in a copied answer, while editing', { ...editingCopiedAnswer, link: AI_ALL_REFERENCES }, REFERENCE_CLICK.OPEN_QUERY, true],
    ['a note link in a copied answer, while editing', { ...editingCopiedAnswer, link: NOTE }, REFERENCE_CLICK.OPEN_NOTE, true],

    ['a link written in a note, disconnected', { ...reading, isConnected: false, link: NOTE }, REFERENCE_CLICK.IGNORE_DISCONNECTED, false],
    ['an AI reference, disconnected', { ...reading, isConnected: false, link: AI_REFERENCE }, REFERENCE_CLICK.IGNORE_DISCONNECTED, false],
    ['an AI reference in a copied answer, editing and disconnected', { ...editingCopiedAnswer, isConnected: false, link: AI_REFERENCE }, REFERENCE_CLICK.IGNORE_DISCONNECTED, false],
    // Editing is looked at first: nothing is said about the connection.
    ['a link written in a note, editing and disconnected', { ...editing, isConnected: false, link: NOTE }, REFERENCE_CLICK.IGNORE, false],
];

for (const [what, click, action, leavesEditing] of CASES) {
    test(`${what}: ${action}`, () => {
        assert.deepEqual(decideReferenceClick(click), { action, leavesEditing });
    });
}

test('a click that acts while a note is edited always saves and leaves the edit first', () => {
    for (const link of Object.values(REFERENCE_LINK)) {
        for (const isInCopiedAiAnswer of [true, false]) {
            const decided = decideReferenceClick({ link, isEditing: true, isInCopiedAiAnswer, isConnected: true });
            const acts = [REFERENCE_CLICK.OPEN_NOTE, REFERENCE_CLICK.OPEN_QUERY].includes(decided.action);
            assert.equal(decided.leavesEditing, acts, `${link} ${isInCopiedAiAnswer}`);
        }
    }
});

test('what cannot be is refused', () => {
    assert.throws(() => decideReferenceClick({ ...reading, link: 'tag' }), /requires a link to a note/);
    assert.throws(() => decideReferenceClick({ ...reading, link: NOTE, isEditing: null }), /isEditing must be a boolean/);
});
