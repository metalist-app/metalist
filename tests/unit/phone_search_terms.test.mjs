import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_TERM, termBoundsAt } from '../../app/static/js/modules/phone/phone-search-terms.js';

// On the phone a tap on a tag selects the whole tag (phone-same-app.md §4).

test('a tap inside a tag selects the tag', () => {
    assert.deepEqual(termBoundsAt('upcoming recipes', 11), { start: 9, end: 16 });
    assert.deepEqual(termBoundsAt('upcoming recipes', 0), { start: 0, end: 8 });
});

test('a tap at a tag\'s end selects it', () => {
    assert.deepEqual(termBoundsAt('upcoming recipes', 16), { start: 9, end: 16 });
});

test('an exclusion, a quoted phrase and a quoted value stay whole', () => {
    assert.deepEqual(termBoundsAt('-journal ramen', 3), { start: 0, end: 8 });
    assert.deepEqual(termBoundsAt('"spaced repetition" ramen', 8), { start: 0, end: 19 });
    assert.deepEqual(termBoundsAt('author="Ursula Le Guin" books', 15), { start: 0, end: 23 });
});

test('a tap between tags or on an empty field selects nothing', () => {
    assert.equal(termBoundsAt('ramen   books', 7), NO_TERM);
    assert.equal(termBoundsAt('', 0), NO_TERM);
});

test('a caret outside the text fails loudly', () => {
    assert.throws(() => termBoundsAt('ramen', 6), /not in the text/);
});
