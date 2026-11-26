import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { sanitizeNoteAttribute } from '../../app/static/js/modules/note-html-sanitizer.js';

// What a note's HTML may hold is one list (app/static/note-html-policy.json), but the check of
// each attribute's value is written twice: in the browser (note-html-sanitizer.js, which cleans
// a note before it is sent) and on the server (app/security/note_html.py, which cleans it again
// before it is stored). Where they differ, a note looks one way until it is saved and another
// after. This test writes down what the browser keeps of each value below;
// tests/unit/test_note_attribute_rules_agree.py checks the server keeps the same.
//
// After an intended change to the browser's rules, write its verdicts again and let the
// Python test judge them:
//   UPDATE_NOTE_ATTRIBUTE_CASES=1 node --test tests/unit/note_attribute_rules_agree.test.mjs

const CASES_PATH = fileURLToPath(new URL('./fixtures/note-attribute-cases.json', import.meta.url));
const policy = JSON.parse(fs.readFileSync(new URL('../../app/static/note-html-policy.json', import.meta.url), 'utf8'));

const STYLES = [
    'font-weight: bold', 'font-weight:700', 'font-weight: 950', 'font-weight: bold !important', 'FONT-WEIGHT: BOLD',
    'font-weight : bold ;', 'font-weight', 'font-style: italic', 'font-style: oblique 10deg',
    'margin-left: 40px', 'margin-left: -5px', 'margin-left: 10PX', 'padding-left: 2em', 'text-indent: 1.5em',
    'text-decoration: underline', 'text-decoration: line-through underline', 'text-decoration: underline red',
    'text-decoration-line: underline', 'vertical-align: super', 'vertical-align: -0.25em', 'vertical-align: baseline',
    'white-space: pre', 'white-space: pre-wrap', 'white-space: nowrap',
    'width: 100px', 'width: 0', 'width: 10', 'width: 1e3px', 'width: calc(1px)', 'width: expression(1)', 'width: 10px<',
    'height: 50%', 'max-width: 100%', 'max-height: 10vh', 'height: auto',
    'color: red', 'background: url(x)', 'position: fixed',
    'font-weight: bold; color: red', 'color: red; font-weight: bold', 'margin-left: 40px; margin-left: 10px',
    'font-weight: bold; font-style: italic', '', ';', ' ', 'font-weight: &#x62;old', 'font-weight: bold/*x*/',
];
const LINKS = [
    'https://example.com/a?b=1&c=2', 'http://example.com', 'HTTPS://EXAMPLE.COM', 'mailto:someone@example.com', 'tel:+15550100',
    'javascript:alert(1)', ' JaVaScript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x', 'ftp://example.com',
    'file:///etc/hosts', '/relative/path', 'relative', '#fragment', '//example.com/x', '', ' https://example.com ',
];
const IMAGE_SOURCES = [
    'https://example.com/a.png', 'data:image/png;base64,AAAA', 'DATA:image/png;base64,AAAA', ' data:image/png;base64,AAAA',
    'data:image/svg+xml;base64,AAAA', 'data:image/jpeg;base64,AAAA', 'data:text/html;base64,AAAA', 'data:image/png,AAAA',
    'javascript:alert(1)', '/api/files/abc', 'relative.png', '',
];
const CLASSES = [
    ...policy.allowed_class_names, 'language-python', 'language-', 'unwanted', 'meta-latex unwanted', 'Meta-Latex',
    'language-python language-sql', '', ' meta-latex ',
];
const PLAIN_VALUES = [
    'true', 'false', 'TRUE', '1', '0', '-1', '2', '03', '+3', '1.5', '1e2', ' 3 ', 'a', 'A', 'i', 'x', '',
    'row', 'ROW', 'col', 'colgroup', 'References', 'Reference 3', 'Reference 0', 'Reference 03',
    '123e4567-e89b-12d3-a456-426614174000', '123E4567-E89B-12D3-A456-426614174000', 'not-a-uuid',
    'tag', 'tag OR "two words"', 'block', 'inline', 'normal', 'bold', 'italic', 'double-struck',
    '1em', '0.5em 1em', '-1px', '50%', '#fff', '#12345', 'red', 'rgb(1,2,3)', 'solid', 'none', 'left', 'center',
    'longdiv', 'box circle', 'box nonsense', 'prefix', 'infix', 'newline', 'http://www.w3.org/1998/Math/MathML',
    'x'.repeat(100), 'some title', '<b>title</b>', 'a "quoted" title',
];
// Every tag takes style; these stand for a block, an inline piece, an image and a formula.
const STYLED_TAGS = ['div', 'p', 'span', 'img', 'td', 'mo'];

function valuesFor(attributeName) {
    if (attributeName === 'style') return STYLES;
    if (attributeName === 'href' || attributeName === 'cite') return LINKS;
    if (attributeName === 'src') return IMAGE_SOURCES;
    if (attributeName === 'class') return CLASSES;
    return PLAIN_VALUES;
}

function attributeCases() {
    const cases = [];
    for (const [tagName, attributeNames] of Object.entries(policy.allowed_attributes)) {
        const tagNames = tagName === '*' ? STYLED_TAGS : [tagName];
        for (const tag of tagNames) {
            for (const attributeName of attributeNames) {
                for (const value of valuesFor(attributeName)) {
                    cases.push([tag, attributeName, value]);
                }
            }
        }
    }
    return cases;
}

function browserVerdicts() {
    return attributeCases().map(([tag, attributeName, value]) => (
        [tag, attributeName, value, sanitizeNoteAttribute(tag, attributeName, value, policy)]
    ));
}

function casesFileText(verdicts) {
    const lines = verdicts.map((verdict) => `  ${JSON.stringify(verdict)}`);
    return `[\n${lines.join(',\n')}\n]\n`;
}

test('the browser still keeps of each attribute what the server was checked against', () => {
    const verdicts = browserVerdicts();
    if (process.env.UPDATE_NOTE_ATTRIBUTE_CASES === '1') {
        fs.writeFileSync(CASES_PATH, casesFileText(verdicts));
    }
    const recorded = JSON.parse(fs.readFileSync(CASES_PATH, 'utf8'));
    assert.deepEqual(
        verdicts,
        recorded,
        'The browser\'s attribute rules, or the policy, changed. Write the verdicts again '
        + '(UPDATE_NOTE_ATTRIBUTE_CASES=1 node --test tests/unit/note_attribute_rules_agree.test.mjs) '
        + 'and run tests/unit/test_note_attribute_rules_agree.py to see whether the server agrees.',
    );
});

test('the cases hold values the browser keeps, changes and drops', () => {
    const verdicts = browserVerdicts();
    assert.ok(verdicts.some(([, , value, kept]) => kept === value));
    assert.ok(verdicts.some(([, , value, kept]) => kept !== null && kept !== value));
    assert.ok(verdicts.some(([, , , kept]) => kept === null));
});
