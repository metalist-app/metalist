import assert from 'node:assert/strict';
import test from 'node:test';

// The Folder screen of a vault or folder import, the folder named already existing: it says in
// words what happens, with nothing to tick (the maintainer, 2026-11-27: a box "Add the notes to
// it" said nothing of what ticking it did; docs/design/import-prefix-folder.md §2).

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

function choicesFor(prefixExists, prefixImportedBefore) {
    return {
        source: 'markdown', folderName: 'Recipes', prefixText: 'Recipes', prefixCheckedFor: 'Recipes',
        prefixFolder: 'Recipes/', prefixExists, prefixProblem: '', prefixImportedBefore,
    };
}

function text(html) {
    return html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

test('a new folder: the notes go into it', async (t) => {
    withPageGlobals(t);
    const { prefixStatusHtml } = await import('../../app/static/js/modules/wizard/import-wizard-steps.js');
    assert.equal(text(prefixStatusHtml(choicesFor(false, ''))), 'The notes go into Recipes/.');
});

test('an existing folder: the notes go in beside what is there, nothing to tick', async (t) => {
    withPageGlobals(t);
    const { prefixStatusHtml } = await import('../../app/static/js/modules/wizard/import-wizard-steps.js');
    const html = prefixStatusHtml(choicesFor(true, ''));
    assert.equal(text(html), 'Recipes/ already exists: the notes go into it, beside what is there. Nothing in it is overwritten.');
    assert.doesNotMatch(html, /<input/);
});

test('the same folder imported there before: when, and that the Summary asks', async (t) => {
    withPageGlobals(t);
    const { prefixStatusHtml } = await import('../../app/static/js/modules/wizard/import-wizard-steps.js');
    const html = prefixStatusHtml(choicesFor(true, '2026-11-01T09:00:00+00:00'));
    const day = new Date('2026-11-01T09:00:00+00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
    assert.equal(text(html), `Recipes was imported into Recipes/ before (${day}). The notes go into it again: the Summary asks whether to keep both or replace the old notes.`);
    assert.doesNotMatch(html, /<input/);
});
