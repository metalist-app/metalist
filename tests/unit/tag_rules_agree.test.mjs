import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    analyzeTagBarInput,
    enforceTagBarInputForEditing,
    splitTagsForDisplay,
    tagPartOfToken,
} from '../../app/static/js/modules/mode-manager/services/tag-syntax-service.js';

// A note's tag text is read twice: in the browser (tag-syntax-service.js), which decides what
// is saved and draws its pieces, and on the server (app/services/content_formatting.py and
// tag_properties.py), which reads the saved text for search and drawing. This test writes down
// how the browser reads each text below; tests/unit/test_tag_rules_agree.py checks the server
// reads every one the same way. A change to either copy that the other does not follow fails
// one of the two.
//
// After an intended change to the browser's rules, write its readings again and let the
// Python test judge them:
//   UPDATE_TAG_RULE_CASES=1 node --test tests/unit/tag_rules_agree.test.mjs

const CASES_PATH = fileURLToPath(new URL('./fixtures/tag-rule-cases.json', import.meta.url));

// One of each shape a piece of tag text can take, finished and still being typed.
const PIECES = [
    'tag', 'Tag', 'é', 'a/b', 'a-b', 'a_b', 'tag,', 'OR',
    '@code', '@code=python', '@table', '@datetime=2026-01-01', '@datetime=soon', '@unknown',
    '[x]', '[x y]', '[[a b]]', '[[[a]]]', '[[[[a]]]]', '{x y}', '(x)', '[@code]', '[[@code @table]]', '{@password}',
    '[x', '[[x]', 'x]', '[]', '[[]]', '[a]b', 'a[b]', '[a /*c*/ b]', '[a/*c*/b]', '[a "b c"]',
    '/*c*/', '/* c d */', '/**/', '/*open', '/*', '*/',
    'jogging=3', 'jogging:miles=3', 'jogging:miles=3:duration=30', 'jogging:', 'a:1', 'a=b=c',
    'author="Le Guin"', 'author="Urs', 'author="', 'author=""', 'book:title="Dune: Messiah"', 'book:title="a [b] c"',
    'book:title="a /*b*/ c"', '"q r"', 'a"b', '=x',
];

// What each piece stands next to: a neighbour changes where a scope, a comment or a quote ends.
const NEIGHBOURS = ['tag', '/*c*/', '[x y]', 'author="Le Guin"', '[x', 'author="Urs'];

function tagTexts() {
    const texts = new Set(['', ' ']);
    for (const piece of PIECES) {
        texts.add(piece);
        texts.add(` ${piece} `);
        for (const neighbour of NEIGHBOURS) {
            texts.add(`${piece} ${neighbour}`);
            texts.add(`${neighbour} ${piece}`);
            texts.add(`${piece}${neighbour}`);
            texts.add(`${neighbour}${piece}`);
        }
    }
    return [...texts].sort();
}

function piecesOf(text) {
    return splitTagsForDisplay(text).map((piece) => {
        if (piece.kind === 'tag') {
            return { kind: piece.kind, text: piece.text, tag: tagPartOfToken(piece.text) };
        }
        return { kind: piece.kind, text: piece.text };
    });
}

function browserReadings() {
    return tagTexts().map((typed) => {
        // As the tag bar does it: the field is rewritten as each key is typed, and what
        // it then holds is what is saved (tag-bar-service.js getTagBarValue).
        const saved = analyzeTagBarInput(enforceTagBarInputForEditing(typed)).sanitizedText;
        return { typed, saved, pieces: piecesOf(saved) };
    });
}

function casesFileText(readings) {
    const lines = readings.map((reading) => `  ${JSON.stringify(reading)}`);
    return `[\n${lines.join(',\n')}\n]\n`;
}

test('the browser still reads each tag text the way the server was checked against', () => {
    const readings = browserReadings();
    if (process.env.UPDATE_TAG_RULE_CASES === '1') {
        fs.writeFileSync(CASES_PATH, casesFileText(readings));
    }
    const recorded = JSON.parse(fs.readFileSync(CASES_PATH, 'utf8'));
    assert.deepEqual(
        readings,
        recorded,
        'The browser\'s tag rules changed. Write its readings again '
        + '(UPDATE_TAG_RULE_CASES=1 node --test tests/unit/tag_rules_agree.test.mjs) '
        + 'and run tests/unit/test_tag_rules_agree.py to see whether the server agrees.',
    );
});

test('the tag texts cover every kind of piece', () => {
    const kinds = new Set(browserReadings().flatMap((reading) => reading.pieces.map((piece) => piece.kind)));
    assert.deepEqual([...kinds].sort(), ['comment', 'meta', 'scope', 'tag']);
});

test('what the browser saves is saved unchanged the next time', () => {
    for (const reading of browserReadings()) {
        assert.equal(analyzeTagBarInput(reading.saved).sanitizedText, reading.saved, reading.typed);
    }
});

// Agreed 2026-11-26: a comment inside a scope used to end the scope early, and the scope with
// the tags before the comment was lost without a word. It arrives by paste: typed key by key,
// the / of a comment inside a scope is removed.
test('a comment pasted inside a scope leaves the scope whole and follows it', () => {
    const saved = (typed) => analyzeTagBarInput(enforceTagBarInputForEditing(typed)).sanitizedText;
    assert.equal(saved('[a /*why*/ b]'), '[a b] /*why*/');
    assert.equal(saved('[a/*why*/b]'), '[a b] /*why*/');
    assert.equal(saved('[[a b /*why*/ c]] tag'), '[[a b c]] /*why*/ tag');
    assert.equal(saved('[a /*one*/ b /*two*/ c]'), '[a b c] /*one*/ /*two*/');
    assert.equal(saved('[/*why*/ a]'), '[a] /*why*/');
    assert.equal(saved('[a /*why*/]'), '[a] /*why*/');
    assert.equal(saved('tag [@bold /*why*/ @italic] /*after*/'), 'tag [@bold @italic] /*why*/ /*after*/');
});

test('a comment outside a scope stays where it was typed', () => {
    const saved = (typed) => analyzeTagBarInput(enforceTagBarInputForEditing(typed)).sanitizedText;
    assert.equal(saved('/*why*/ [a b]'), '/*why*/ [a b]');
    assert.equal(saved('[a b] /*why*/ tag'), '[a b] /*why*/ tag');
    assert.equal(saved('a /*why*/ b'), 'a /*why*/ b');
});

test('the tag bar itself shows the scope whole after such a paste', () => {
    assert.equal(enforceTagBarInputForEditing('[a /*why*/ b]'), '[a b] /*why*/');
    assert.equal(enforceTagBarInputForEditing('[a /*why*/ b] tag'), '[a b] /*why*/ tag');
    assert.equal(enforceTagBarInputForEditing('[a /*why'), '[a /*why');
});
