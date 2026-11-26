import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { analyzeSearchQueryInput } from '../../app/static/js/modules/mode-manager/services/search-syntax-service.js';

// The search rules exist twice: here in the browser (search-syntax-service.js), which decides
// as each key is typed what the box holds and what runs, and on the server
// (app/services/search_query.py), which parses what runs. This test writes down the browser's
// verdict on each search below; tests/unit/test_search_rules_agree.py checks the server agrees
// with every one. A change to either copy that the other does not follow fails one of the two.
//
// After an intended change to the browser's rules, write the verdicts again and let the
// Python test judge them:
//   UPDATE_SEARCH_RULE_CASES=1 node --test tests/unit/search_rules_agree.test.mjs

const CASES_PATH = fileURLToPath(new URL('./fixtures/search-rule-cases.json', import.meta.url));

// One of each shape a term can take, finished and still being typed.
const TERMS = [
    'tag', '-tag', '+tag', 'Tag', 'é', 'a_b', 'a-b', 'a.b', 'a,b', 'a/b', '#tag', 'tag!',
    'OR', '-OR', 'or',
    '"two words"', "-'x y'", '+"two words"', '""', '" "', '"', '"neur', "'it\\'s", '"a \\" b"',
    '/*help*/', '-/*help*/', '/* */', '/*hel', '/*', '/',
    '*burger*', 'burger*', 'a**b', '*', '-*',
    'jogging:miles>2', 'jogging:miles>=2', 'jogging:miles?', 'jogging:miles=3:duration<40', '-jogging:miles>2',
    ':version=0.24', ':x?', 'x>=3', 'a=b', 'a:b', 'a:1', 'a<', 'a=', 'a:', 'a?', 'a?b',
    'author="Le Guin"', 'author="Urs', 'author="', 'author=" "', 'book:title="a=b"', 'book:title=a=b',
    'MAX', 'jogging:miles=MAX', 'jogging:miles=MIN',
    '@sum:calories>2000', '@count:x', '@avg:x<3', '@sum', '@sum:', '@other:x',
    '-', '+',
];

// What each term is typed next to: a neighbour changes OR, a prefix and an open quote.
const NEIGHBOURS = ['tag', 'OR', '-', '"two words"', '/*help*/', 'jogging:miles>2'];

function typedSearches() {
    const typed = new Set(['', ' ']);
    for (const term of TERMS) {
        typed.add(term);
        typed.add(`${term} `);
        for (const neighbour of NEIGHBOURS) {
            typed.add(`${term} ${neighbour}`);
            typed.add(`${neighbour} ${term}`);
            typed.add(`${neighbour} OR ${term}`);
        }
    }
    return [...typed].sort();
}

function browserVerdicts() {
    return typedSearches().map((typed) => {
        const analysis = analyzeSearchQueryInput(typed);
        return {
            typed,
            complete: analysis.isComplete,
            closed: analysis.closedText,
            runs: analysis.sanitizedText,
            warns: analysis.warningMessage !== null,
        };
    });
}

function casesFileText(verdicts) {
    const lines = verdicts.map((verdict) => `  ${JSON.stringify(verdict)}`);
    return `[\n${lines.join(',\n')}\n]\n`;
}

test('the browser still gives each search the verdict the server was checked against', () => {
    const verdicts = browserVerdicts();
    if (process.env.UPDATE_SEARCH_RULE_CASES === '1') {
        fs.writeFileSync(CASES_PATH, casesFileText(verdicts));
    }
    const recorded = JSON.parse(fs.readFileSync(CASES_PATH, 'utf8'));
    assert.deepEqual(
        verdicts,
        recorded,
        'The browser\'s search rules changed. Write the verdicts again '
        + '(UPDATE_SEARCH_RULE_CASES=1 node --test tests/unit/search_rules_agree.test.mjs) '
        + 'and run tests/unit/test_search_rules_agree.py to see whether the server agrees.',
    );
});

test('the searches cover a finished search, one still being typed and one that is explained', () => {
    const verdicts = browserVerdicts();
    assert.ok(verdicts.some((verdict) => verdict.complete && verdict.runs !== ''));
    assert.ok(verdicts.some((verdict) => !verdict.complete && !verdict.warns));
    assert.ok(verdicts.some((verdict) => verdict.warns));
    assert.ok(verdicts.some((verdict) => verdict.closed !== verdict.typed.trim() && verdict.complete));
});

test('a search the browser explains is never run as complete', () => {
    for (const verdict of browserVerdicts()) {
        if (verdict.warns) {
            assert.equal(verdict.complete, false, verdict.typed);
        }
    }
});
