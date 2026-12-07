import assert from 'node:assert/strict';
import test from 'node:test';

// Importing a MetaList export through the import walkthrough (docs/ready-to-build/
// metalist-html-exchange.md §2): the file recognised by its first line, the counts the Summary
// shows matching what the import does (import_metalist_export._plan), and tags named as the
// server names them (Naming.renamed).

function withPageGlobals(t) {
    const originalSessionStorage = globalThis.sessionStorage;
    globalThis.sessionStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
    const hadWindow = typeof globalThis.window !== 'undefined';
    if (!hadWindow) globalThis.window = {};
    t.after(() => {
        if (!hadWindow) delete globalThis.window;
        if (typeof originalSessionStorage === 'undefined') {
            delete globalThis.sessionStorage;
        } else {
            globalThis.sessionStorage = originalSessionStorage;
        }
    });
}

// What the server read of an export with 10 notes, 4 of them already here: 3 changed since,
// 1 of those edited here.
const SUMMARY = Object.freeze({
    title: 'Kyoto trip', exportedAt: '2026-12-07T15:00:00+00:00', noteCount: 10, fileCount: 2, filesLeftOut: 0,
    secretsLeftOut: 0, ruleCount: 1, tagCount: 5, exampleTag: 'Travel/Japan/', overlappingTags: ['travel'],
    overlappingTagCount: 1, levels: ['notes', 'tags', 'rules'], alreadyHere: 4, changedHere: 3, editedHere: 1,
});

test('a MetaList export is recognised by its first line, never by its name', async (t) => {
    withPageGlobals(t);
    const { exportKindOf, isMetalistExportText } = await import('../../app/static/js/modules/wizard/export-file.js');
    assert.equal(isMetalistExportText('<!-- MetaList export, format 1 -->\n<!DOCTYPE html>'), true);
    assert.equal(isMetalistExportText('﻿<!-- MetaList export, format 7 -->'), true, 'a newer format is still one: the server says so');
    assert.equal(isMetalistExportText('<!DOCTYPE html>\n<!-- MetaList export, format 1 -->'), false);
    assert.equal(await exportKindOf(new File(['<!-- MetaList export, format 1 -->\n'], 'renamed.html')), 'metalist');
    assert.equal(await exportKindOf(new File(['<!DOCTYPE NETSCAPE-Bookmark-file-1>'], 'export.htm')), 'bookmarks');
    assert.equal(await exportKindOf(new File(['<!DOCTYPE html><p>page</p>'], 'page.html')), '');
    assert.equal(await exportKindOf(new File(['<!-- MetaList export, format 1 -->\n'], 'export.txt')), '');
});

test('the Summary counts what the import does with notes already here', async (t) => {
    withPageGlobals(t);
    const { AGAIN, metalistPlan } = await import('../../app/static/js/modules/wizard/metalist-import-steps.js');
    const plan = (metalistAgain, metalistReplacesEdited) => metalistPlan({ metalist: SUMMARY, metalistAgain, metalistReplacesEdited });
    // Keep both: every note comes in, the 4 already here as copies.
    assert.deepEqual(plan(AGAIN.KEEP, false), { comingIn: 10, replaced: 0, left: 0 });
    // Replace: the 1 unchanged stays, 2 changed are replaced, the 1 edited here comes in as a copy.
    assert.deepEqual(plan(AGAIN.REPLACE, false), { comingIn: 7, replaced: 2, left: 1 });
    // Also replacing the one edited here.
    assert.deepEqual(plan(AGAIN.REPLACE, true), { comingIn: 6, replaced: 3, left: 1 });
});

test('incoming tags are named as the server names them; a folder keeps its slash at its end', async (t) => {
    withPageGlobals(t);
    const { NAMINGS, renamedTag } = await import('../../app/static/js/modules/wizard/metalist-import-steps.js');
    assert.equal(renamedTag('travel', NAMINGS.AS_IS, ''), 'travel');
    assert.equal(renamedTag('travel', NAMINGS.PREFIX, 'alex.'), 'alex.travel');
    assert.equal(renamedTag('Travel/Japan/', NAMINGS.SUFFIX, '.alex'), 'Travel/Japan.alex/');
});

test('the What screen offers what the file carries, the most of it chosen, and asks for a prefix', async (t) => {
    withPageGlobals(t);
    const { chosenFileChoices } = await import('../../app/static/js/modules/wizard/import-wizard-steps.js');
    const { metalistWhatMissing, NAMINGS } = await import('../../app/static/js/modules/wizard/metalist-import-steps.js');
    const chosen = chosenFileChoices({
        source: 'exported-file', fileKind: 'metalist', exportFileName: 'Kyoto trip.html', exportFileProblem: '',
        metalistUploadId: 'held', metalist: { ...SUMMARY, levels: ['notes', 'tags'] },
    });
    assert.equal(chosen.metalistLevel, 'tags');
    assert.equal(metalistWhatMissing(chosen), '');
    assert.equal(metalistWhatMissing({ ...chosen, metalistNaming: NAMINGS.PREFIX }), 'Type the prefix.');
    assert.equal(metalistWhatMissing({ ...chosen, metalistNaming: NAMINGS.SUFFIX, metalistNamingText: '.a b' }),
        'Type a suffix without spaces or quotes.');
    // Notes only: no tags come in, so nothing about their names is asked.
    assert.equal(metalistWhatMissing({ ...chosen, metalistLevel: 'notes', metalistNaming: NAMINGS.PREFIX }), '');
});

test('choosing another file leaves nothing of the one chosen before', async (t) => {
    withPageGlobals(t);
    const { chosenFileChoices } = await import('../../app/static/js/modules/wizard/import-wizard-steps.js');
    const bookmarks = chosenFileChoices({
        source: 'exported-file', fileKind: 'bookmarks', exportFileName: 'bookmarks.html', prefixText: 'Bookmarks',
        bookmarksText: '<DL></DL>', bookmarkCount: 5, bookmarkFolderCount: 1, exportFileProblem: '',
    });
    assert.equal(bookmarks.metalist, null);
    assert.equal(bookmarks.metalistUploadId, '');
    const notAnExport = chosenFileChoices({ source: 'exported-file', fileKind: '', exportFileName: 'page.html', exportFileProblem: 'no' });
    assert.equal(notAnExport.bookmarksText, '');
    assert.equal(notAnExport.bookmarkCount, 0);
});

test('the message when it is done says what came in and what was replaced', async (t) => {
    withPageGlobals(t);
    const { metalistFinishedMessage } = await import('../../app/static/js/modules/wizard/metalist-import-steps.js');
    const result = { importedNotes: 7, replacedNotes: 2, unchangedNotes: 1, files: 2, rules: 0, sourceTag: 'imported:source=metalist' };
    assert.equal(metalistFinishedMessage(result), 'Imported 7 notes, replaced 2 notes.');
    assert.equal(metalistFinishedMessage({ ...result, importedNotes: 1, replacedNotes: 0, rules: 1 }), 'Imported 1 note, added 1 tag rule.');
});
