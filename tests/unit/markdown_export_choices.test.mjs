import assert from 'node:assert/strict';
import test from 'node:test';

import {
    CONFIRMED, EMBEDS_AS_COPIES, FILES_LEFT_OUT, FILE_PER_NOTE, PASSWORDS_INCLUDED, TAGS_LEFT_OUT, exportOptionParams,
    filesSentence, markdownExportChoices, offersFilePerNote, questionApplies, summaryLines, validateExportFacts,
} from '../../app/static/js/modules/wizard/markdown-export-choices.js';

// The Markdown export's walkthrough (docs/design/markdown-export.md, "The walkthrough").

const NOTHING = {
    title: 'MetaList', root_count: 1, note_count: 1, notes_with_children: 0, tagged_notes: 0, embed_count: 0,
    password_count: 0, file_count: 0, file_bytes: 0, inline_image_count: 0,
};
const EVERYTHING = { ...NOTHING, root_count: 3, note_count: 40, notes_with_children: 9, tagged_notes: 12, embed_count: 2,
    password_count: 1, file_count: 4, file_bytes: 3200000000, inline_image_count: 1 };

test('every question starts at its default', () => {
    assert.deepEqual(exportOptionParams(markdownExportChoices(null, EVERYTHING)), {
        layout: 'outline', shows_tags: 'true', hidden_metadata: 'none', copies_embeds: 'false',
        one_file_per_root: 'false', includes_files: 'true', includes_passwords: 'false',
    });
    assert.equal(markdownExportChoices('note-1', EVERYTHING).title, 'MetaList');
    assert.throws(() => markdownExportChoices('', EVERYTHING));
    assert.throws(() => validateExportFacts({ ...NOTHING, embed_count: -1 }));
    assert.throws(() => validateExportFacts({ root_count: 1 }));
});

test('a question is asked only when the export has what it is about', () => {
    const asked = (facts) => ['layout', 'tags', 'embeds', 'files', 'passwords', 'save'].filter((question) => questionApplies(question, facts));
    assert.deepEqual(asked(NOTHING), ['layout', 'tags', 'save']);
    assert.deepEqual(asked(EVERYTHING), ['layout', 'tags', 'embeds', 'files', 'passwords', 'save']);
    assert.deepEqual(asked({ ...NOTHING, inline_image_count: 1 }), ['layout', 'tags', 'files', 'save']);
    assert.deepEqual(asked({ ...NOTHING, note_count: 0, root_count: 0 }), ['layout', 'save']);
    assert.throws(() => questionApplies('folders', NOTHING));
});

test('the choices become what the server is asked for', () => {
    const choices = {
        ...markdownExportChoices(null, EVERYTHING), layout: 'document', tags: TAGS_LEFT_OUT, hiddenMetadata: 'dates_and_tags',
        embeds: EMBEDS_AS_COPIES, files: FILES_LEFT_OUT, documents: FILE_PER_NOTE,
    };
    assert.deepEqual(exportOptionParams(choices), {
        layout: 'document', shows_tags: 'false', hidden_metadata: 'dates_and_tags', copies_embeds: 'true',
        one_file_per_root: 'true', includes_files: 'false', includes_passwords: 'false',
    });
});

test('passwords go in only when included and confirmed', () => {
    const included = { ...markdownExportChoices(null, EVERYTHING), passwords: PASSWORDS_INCLUDED };
    assert.equal(exportOptionParams(included).includes_passwords, 'false');
    assert.equal(exportOptionParams({ ...included, passwordsConfirmed: CONFIRMED }).includes_passwords, 'true');
});

test('one file per note is offered only with several notes at the top', () => {
    assert.equal(offersFilePerNote(NOTHING), false);
    assert.equal(offersFilePerNote(EVERYTHING), true);
    const one = { ...markdownExportChoices('note-1', NOTHING), documents: FILE_PER_NOTE };
    assert.equal(exportOptionParams(one).one_file_per_root, 'false');
});

test('the files sentence says how much the files come to', () => {
    assert.equal(filesSentence(EVERYTHING), 'This export has 4 files (3.0 GB) and 1 picture held in a note.');
    assert.equal(filesSentence({ ...NOTHING, inline_image_count: 3 }), 'This export has 3 pictures held in notes.');
});

test('the last screen says what was saved and what was written differently', () => {
    const plain = summaryLines({ note_count: 1, document_count: 1, file_count: 0, file_bytes: 0, left_out: {}, tags_not_standard: [], rule_count: 0 }, 'Trip.md');
    assert.deepEqual(plain, { saved: '1 note saved as Trip.md.', differently: [] });
    const full = summaryLines({
        note_count: 1200, document_count: 3, file_count: 2, file_bytes: 42000,
        left_out: { color: 2, link_outside: 1, file_left_out: 3, tag_not_standard: 2 }, tags_not_standard: ['node.js', 'c++'], rule_count: 2,
    }, 'Trip.zip');
    assert.equal(full.saved, '1,200 notes saved as Trip.zip, in 3 files, with 2 files beside them (41.0 KB), and 2 tag rules.');
    assert.deepEqual(full.differently, [
        '2 colours, written as plain text',
        '1 link to a note that is not in this export, written as its text',
        '3 files left out (their names stay)',
        '2 tags other apps may not read as a tag: #node.js, #c++',
    ]);
    assert.throws(() => summaryLines({ note_count: 1 }, 'x.md'));
    const one = summaryLines({ note_count: 4, document_count: 1, file_count: 0, file_bytes: 0, left_out: {}, tags_not_standard: [], rule_count: 1 }, 'Trip.md');
    assert.equal(one.saved, '4 notes saved as Trip.md, and 1 tag rule.');
    // A summary without the rule count is not one this page knows how to show.
    assert.throws(() => summaryLines({ note_count: 1, document_count: 1, file_count: 0, file_bytes: 0, left_out: {}, tags_not_standard: [] }, 'x.md'));
});
