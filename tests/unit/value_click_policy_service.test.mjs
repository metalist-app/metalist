import assert from 'node:assert/strict';
import test from 'node:test';

import {
    VALUE_CLICK, decideCopyableClick, decideEmailClick,
} from '../../app/static/js/modules/mode-manager/services/value-click-policy-service.js';

const plain = { isEditing: false, hasSelection: false, isOnLink: false, text: 'ABC-123' };

const COPYABLE_CASES = [
    ['a click on a copyable value', plain, VALUE_CLICK.COPY],
    ['while a note is edited the value is text', { ...plain, isEditing: true }, VALUE_CLICK.PASS],
    ['a click that ended a selection', { ...plain, hasSelection: true }, VALUE_CLICK.PASS],
    ['a click on a link inside the value', { ...plain, isOnLink: true }, VALUE_CLICK.PASS],
    ['a value with nothing to copy', { ...plain, text: '' }, VALUE_CLICK.PASS],
    ['editing, with a selection, on a link', { ...plain, isEditing: true, hasSelection: true, isOnLink: true }, VALUE_CLICK.PASS],
];

for (const [what, click, does] of COPYABLE_CASES) {
    test(`${what}: ${does}`, () => {
        assert.equal(decideCopyableClick(click), does);
    });
}

test('a copyable value is copied only when nothing stands against it', () => {
    for (const isEditing of [true, false]) {
        for (const hasSelection of [true, false]) {
            for (const isOnLink of [true, false]) {
                const copies = !isEditing && !hasSelection && !isOnLink;
                const does = decideCopyableClick({ isEditing, hasSelection, isOnLink, text: 'x' });
                assert.equal(does === VALUE_CLICK.COPY, copies, `${isEditing} ${hasSelection} ${isOnLink}`);
            }
        }
    }
});

test('an email address keeps its click, unless a note is being edited', () => {
    assert.equal(decideEmailClick({ isEditing: false }), VALUE_CLICK.KEEP);
    assert.equal(decideEmailClick({ isEditing: true }), VALUE_CLICK.PASS);
});

test('a missing fact is refused', () => {
    assert.throws(() => decideCopyableClick({ ...plain, text: null }), /requires the text to copy/);
    assert.throws(() => decideCopyableClick({ ...plain, hasSelection: undefined }), /hasSelection must be a boolean/);
    assert.throws(() => decideEmailClick({}), /isEditing must be a boolean/);
});
