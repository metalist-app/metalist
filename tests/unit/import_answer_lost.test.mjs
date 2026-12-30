import assert from 'node:assert/strict';
import test from 'node:test';

// An import takes as long as its files, and the connection can drop meanwhile. The page asks again
// with the same change ID, and the server says what the import did (routes/imports.py). Until
// 2026-12-26 it said only that the change was applied, and the wizard stayed on "Importing…".

const CAME_IN = {
    status: 'success', noteCount: 3, skippedCount: 0, sourceTag: 'imported-26-12', firstRootId: 'root', prefixFolder: 'Trips', isNewFolder: true,
};
const FOLDER_CHOICES = {
    source: 'obsidian', isDrop: false, folderPath: '/trips', split: 'none', content: 'rich', prefixText: 'Trips', imagesAs: 'original',
    imageLongestSide: '1920', folderName: 'trips', droppedFolderId: '', changedSince: '', earlierNotes: 'keep-both', replacesEdited: false,
};
const LONG_ENOUGH_FOR_EVERY_PAUSE_MS = 10000;

function withPage(t) {
    const stored = new Map([['metalist_tab_id', 'tab']]);
    const given = {
        sessionStorage: { getItem: (key) => (stored.has(key) ? stored.get(key) : null), setItem: (key, value) => { stored.set(key, value); }, removeItem: (key) => { stored.delete(key); } },
        window: {},
        document: { body: { classList: { add() {}, remove() {} } }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
    };
    const before = new Map(Object.keys(given).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    for (const [name, value] of Object.entries(given)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => {
        for (const [name, descriptor] of before) {
            if (descriptor === undefined) delete globalThis[name];
            else Object.defineProperty(globalThis, name, descriptor);
        }
    });
}

function wizardFor(choices, said, shown) {
    return { choices, services: { afterImport: async (tag) => { shown.push(tag); }, announceImport: (message) => { said.push(message); } } };
}

// Runs promises on, and the clock past every pause, until the import settles.
async function settled(t, imported) {
    let isSettled = false;
    const outcome = Promise.allSettled([imported]).then(([ended]) => { isSettled = true; return ended; });
    for (let waited = 0; !isSettled && waited < LONG_ENOUGH_FOR_EVERY_PAUSE_MS; waited += 100) {
        await new Promise(setImmediate);
        t.mock.timers.tick(100);
    }
    assert.ok(isSettled, 'the import settles');
    return outcome;
}

test('an import whose first answer never came says what came in', async (t) => {
    withPage(t);
    const { runImport } = await import('../../app/static/js/modules/wizard/import-wizard-steps.js');
    const { initializeSessionIdentity } = await import('../../app/static/js/modules/session-auth.js');
    initializeSessionIdentity();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const changeIds = [];
    t.mock.method(globalThis, 'fetch', async (_url, request) => {
        changeIds.push(request.headers['X-Metalist-Change-Id']);
        if (changeIds.length === 1) throw new TypeError('Failed to fetch');
        return Response.json({ ...CAME_IN, alreadyApplied: true });
    });
    const said = [];
    const shown = [];
    const wizard = wizardFor({ source: 'exported-file', fileKind: 'bookmarks', bookmarksText: '<DL></DL>', prefixText: 'Trips', isDrop: false }, said, shown);

    const outcome = await settled(t, runImport(wizard, { working() {}, counted() {} }));

    assert.equal(outcome.status, 'fulfilled', outcome.reason?.stack);
    assert.equal(changeIds.length, 2);
    assert.equal(changeIds[0], changeIds[1], 'one import, asked about twice');
    assert.deepEqual(said, ['Imported 3 notes into Trips.']);
    assert.deepEqual(shown, ['imported-26-12']);
});

// The hosted service's proxy gives up on a silent request after 15 minutes (2026-12-27).
test('an import a proxy gave up on ends as usual, with no error shown', async (t) => {
    withPage(t);
    const { runImport } = await import('../../app/static/js/modules/wizard/import-wizard-steps.js');
    const { initializeSessionIdentity } = await import('../../app/static/js/modules/session-auth.js');
    const { ErrorHandler } = await import('../../app/static/js/modules/error-handler.js');
    initializeSessionIdentity();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const errors = [];
    t.mock.method(ErrorHandler, 'handleHttpError', (message) => { errors.push(message); });
    const changeIds = [];
    t.mock.method(globalThis, 'fetch', async (_url, request) => {
        changeIds.push(request.headers['X-Metalist-Change-Id']);
        if (changeIds.length === 1) return new Response('<h1>504 Gateway Time-out</h1>', { status: 504 });
        return Response.json({ ...CAME_IN, alreadyApplied: true });
    });
    const said = [];
    const shown = [];
    const wizard = wizardFor({ source: 'exported-file', fileKind: 'bookmarks', bookmarksText: '<DL></DL>', prefixText: 'Trips', isDrop: false }, said, shown);

    const outcome = await settled(t, runImport(wizard, { working() {}, counted() {} }));

    assert.equal(outcome.status, 'fulfilled', outcome.reason?.stack);
    assert.equal(changeIds.length, 2);
    assert.equal(changeIds[0], changeIds[1], 'one import, asked about twice');
    assert.deepEqual(errors, []);
    assert.deepEqual(said, ['Imported 3 notes into Trips.']);
    assert.deepEqual(shown, ['imported-26-12']);
});

test('an import the server no longer knows the answer of is said to be finished', async (t) => {
    withPage(t);
    const { runImport } = await import('../../app/static/js/modules/wizard/import-wizard-steps.js');
    const { NotesAPI } = await import('../../app/static/js/modules/api-client.js');
    const { ChangeAlreadyApplied } = await import('../../app/static/js/modules/expected-errors.js');
    t.mock.method(NotesAPI, 'importBookmarks', async () => { throw new ChangeAlreadyApplied('/api2/import/bookmarks', null); });
    const said = [];
    const wizard = wizardFor({ source: 'exported-file', fileKind: 'bookmarks', bookmarksText: '<DL></DL>', prefixText: '', isDrop: false }, said, []);

    await runImport(wizard, { working() {}, counted() {} });

    assert.deepEqual(said, ['Your import is finished.']);
});

test('a lost answer about the progress leaves the import running', async (t) => {
    withPage(t);
    const { runImport } = await import('../../app/static/js/modules/wizard/import-wizard-steps.js');
    const { NotesAPI } = await import('../../app/static/js/modules/api-client.js');
    const { FloatingMessages } = await import('../../app/static/js/modules/floating-messages.js');
    // The import's card on the page, which the wizard's own bar replaces.
    t.mock.method(FloatingMessages, 'end', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let finish = null;
    let isFinished = false;
    const counts = [];
    let asked = 0;
    t.mock.method(NotesAPI, 'importFolder', () => new Promise((resolve) => { finish = () => resolve(CAME_IN); }));
    t.mock.method(NotesAPI, 'fetchBackgroundWork', async () => {
        asked += 1;
        if (asked === 1) throw new TypeError('Failed to fetch');
        if (isFinished) return { work: [] };
        if (asked === 3) {
            isFinished = true;
            finish();
        }
        return { work: [{ key: 'import', label: 'Importing', done: 1, total: 2, elapsedSeconds: 1 }] };
    });
    const said = [];

    const outcome = await settled(t, runImport(wizardFor(FOLDER_CHOICES, said, []), { working() {}, counted: (done, total) => { counts.push([done, total]); } }));

    assert.equal(outcome.status, 'fulfilled', outcome.reason?.stack);
    assert.deepEqual(counts[0], [1, 2]);
    assert.deepEqual(said, ['Imported 3 notes into Trips.']);
});
