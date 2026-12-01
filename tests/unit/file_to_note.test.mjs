// Convert to Note is offered for the files the server converts (tests/unit/test_file_to_note.py,
// test_only_text_and_markdown_files_convert: the same names).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { cardFileName, cardPlaceOf, convertsToNote } from '../../app/static/js/modules/mode-manager/services/file-to-note.js';

test('only text and Markdown files are offered Convert to Note', () => {
    for (const [name, converts] of [
        ['notes.txt', true], ['Plan.MD', true], ['readme.markdown', true],
        ['table.csv', false], ['data.json', false], ['report.pdf', false], ['script.py', false], ['txt', false],
    ]) {
        assert.equal(convertsToNote(name), converts, name);
    }
});

test('a card is found by the note that holds it and its place among that note\'s references', () => {
    const inNote = (dataset) => ({ closest: (selector) => (selector === '[data-ref-occurrence]' ? { dataset } : null) });
    assert.deepEqual(cardPlaceOf(inNote({ refHostNoteId: 'note-1', refOccurrence: '2' })), { noteId: 'note-1', occurrenceIndex: 2 });
    // A gallery tile has no card to replace.
    assert.equal(cardPlaceOf({ closest: () => null }), null);
    assert.throws(() => cardPlaceOf(inNote({ refHostNoteId: '', refOccurrence: '0' })), /missing its note/);
    assert.throws(() => cardPlaceOf(inNote({ refHostNoteId: 'note-1', refOccurrence: 'x' })), /missing its note/);
});

test('a card names its file', () => {
    assert.equal(cardFileName({ querySelector: () => ({ textContent: 'plan.md' }) }), 'plan.md');
    assert.equal(cardFileName({ querySelector: () => null }), '');
});

test('a right-click anywhere on a card finds it, though the card lets the pointer through to its note', async () => {
    // Found 2026-11-30: an embedded card takes the pointer only on its Open and Download buttons
    // (a click elsewhere edits the note), so a right-click on its name reached the note alone and
    // the menu had no Rename File….
    const { cardAtPoint } = await import('../../app/static/js/modules/mode-manager/services/file-to-note.js');
    const card = (name, box) => ({ name, getBoundingClientRect: () => box });
    const first = card('first', { left: 100, top: 50, right: 700, bottom: 80 });
    const second = card('second', { left: 100, top: 120, right: 700, bottom: 150 });
    assert.equal(cardAtPoint([first, second], 180, 65), first);
    assert.equal(cardAtPoint([first, second], 700, 150), second, 'its edges are part of it');
    assert.equal(cardAtPoint([first, second], 180, 100), null, 'between two cards is the note');
    assert.equal(cardAtPoint([], 180, 65), null);
});
