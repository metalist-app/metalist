// Date terms in the search box (app/services/note_date_terms.py): @created, @updated and
// @datetime compared with a date. The box says how to finish one, as the server would.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
    analyzeSearchQueryInput,
    findUnfillableSearchTerm,
} from '../../app/static/js/modules/mode-manager/services/search-syntax-service.js';

test('a date term is searched as written', () => {
    for (const query of [
        '@created>=2016', 'apartment @created<2026-12-13 @created>2016', '@updated<=2026-01',
        '@updated>2026-12-13T10:30', '@datetime<2026-12-13', '-@created<2020', '@created=2026-12-13',
        '@Created>=2016-01-05',
    ]) {
        const analysis = analyzeSearchQueryInput(query);
        assert.equal(analysis.isComplete, true, query);
        assert.equal(analysis.warningMessage, null, query);
        assert.equal(analysis.sanitizedText, query, query);
    }
});

test('@datetime alone and with a value stays the tag', () => {
    for (const query of ['@datetime', '@datetime=2026-10-24', 'journal @datetime=2026-10-24']) {
        const analysis = analyzeSearchQueryInput(query);
        assert.equal(analysis.isComplete, true, query);
        assert.equal(analysis.sanitizedText, query, query);
        assert.equal(findUnfillableSearchTerm(query), null, query);
    }
});

test('an unfinished date term is left out of the search until it is finished', () => {
    for (const query of ['apartment @created', 'apartment @created>', 'apartment @created>20', 'apartment @datetime<']) {
        const analysis = analyzeSearchQueryInput(query);
        assert.equal(analysis.isComplete, false, query);
        assert.equal(analysis.warningMessage, null, query);
        assert.equal(analysis.sanitizedText, 'apartment', query);
    }
});

test('a date term left unfinished says how to write it', () => {
    const cases = [
        ['@created ', 'Compare @created with a date (for example @created>=2026-01)'],
        ['@updated>soon ', 'Compare @updated with a date (for example @updated>=2026-01)'],
        ['@datetime<3 ', 'Compare @datetime with a date (for example @datetime>=2026-01)'],
        ['@created:on>2016 ', 'Compare @created with a date (for example @created>=2026-01)'],
        ['@created=2026-12 ', 'After =, write one whole day (for example @created=2026-12-13)'],
        ['@updated=2026 ', 'After =, write one whole day (for example @updated=2026-12-13)'],
    ];
    for (const [query, message] of cases) {
        assert.equal(analyzeSearchQueryInput(query).warningMessage, message, query);
    }
});

test('a search by a date takes no new note at its top', () => {
    assert.equal(findUnfillableSearchTerm('apartment @created>=2016'), '@created>=2016');
    assert.equal(findUnfillableSearchTerm('@updated=2026-12-13'), '@updated=2026-12-13');
    assert.equal(findUnfillableSearchTerm('@datetime<2026-12-13'), '@datetime<2026-12-13');
    // An excluded term never blocks, as with any value term.
    assert.equal(findUnfillableSearchTerm('apartment -@created<2020'), null);
});

test('another @ word is not a date term', () => {
    for (const query of ['@created-by', '@todo', '@updatedx']) {
        assert.equal(analyzeSearchQueryInput(query).sanitizedText, query, query);
    }
});
