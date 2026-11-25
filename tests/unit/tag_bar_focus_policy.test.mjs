import assert from 'node:assert/strict';
import test from 'node:test';

import {
    CARET_BACK, TAG_BAR_FOCUS, decideCaretBack, decideTagBarFocus,
} from '../../app/static/js/modules/mode-manager/services/key-shortcut-policy-service.js';

const FOCUS_CASES = [
    ['nothing edited', { isEditing: false, hasCurrentNote: false, isInTagBar: false }, TAG_BAR_FOCUS.NOTHING],
    ['nothing edited, caret in a tag bar', { isEditing: false, hasCurrentNote: false, isInTagBar: true }, TAG_BAR_FOCUS.NOTHING],
    ['editing with no note named', { isEditing: true, hasCurrentNote: false, isInTagBar: true }, TAG_BAR_FOCUS.NOTHING],
    ['a note selected but not edited', { isEditing: false, hasCurrentNote: true, isInTagBar: false }, TAG_BAR_FOCUS.NOTHING],
    ['from the text', { isEditing: true, hasCurrentNote: true, isInTagBar: false }, TAG_BAR_FOCUS.TO_TAG_BAR],
    ['from the tag bar', { isEditing: true, hasCurrentNote: true, isInTagBar: true }, TAG_BAR_FOCUS.TO_TEXT],
];

for (const [what, facts, expected] of FOCUS_CASES) {
    test(`Tab: ${what}`, () => {
        assert.equal(decideTagBarFocus(facts), expected);
    });
}

const CARET_CASES = [
    ['nothing saved', { hasSavedForThisNote: false, isRangeStillInText: false, hasOffset: false }, CARET_BACK.END],
    ['the saved selection still stands', { hasSavedForThisNote: true, isRangeStillInText: true, hasOffset: false }, CARET_BACK.SAVED_RANGE],
    ['the saved selection wins over its count', { hasSavedForThisNote: true, isRangeStillInText: true, hasOffset: true }, CARET_BACK.SAVED_RANGE],
    ['the text was redrawn: the count', { hasSavedForThisNote: true, isRangeStillInText: false, hasOffset: true }, CARET_BACK.SAVED_OFFSET],
    ['the text was redrawn and nothing was counted', { hasSavedForThisNote: true, isRangeStillInText: false, hasOffset: false }, CARET_BACK.END],
];

for (const [what, facts, expected] of CARET_CASES) {
    test(`caret back from the tag bar: ${what}`, () => {
        assert.equal(decideCaretBack(facts), expected);
    });
}

test('Tab focus and caret back refuse a fact that is not a boolean', () => {
    assert.throws(() => decideTagBarFocus({ isEditing: true, hasCurrentNote: 'n1', isInTagBar: false }), /hasCurrentNote must be a boolean/);
    assert.throws(() => decideCaretBack({ hasSavedForThisNote: true, isRangeStillInText: null, hasOffset: false }), /isRangeStillInText must be a boolean/);
});
