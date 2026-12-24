import { ApplicationState } from '../../app/static/js/modules/application-state.js';
import assert from 'node:assert/strict';
import test from 'node:test';

function createStorage() {
    const entries = new Map();
    return {
        getItem: (key) => entries.has(key) ? entries.get(key) : null,
        setItem: (key, value) => entries.set(key, String(value)),
        removeItem: (key) => entries.delete(key),
    };
}

globalThis.sessionStorage = createStorage();
globalThis.localStorage = createStorage();
globalThis.window = {};

const { NotesAPI } = await import('../../app/static/js/modules/api-client.js');
const { ModeContextInstance: ModeContext } = await import(
    '../../app/static/js/modules/mode-manager/mode-context.js'
);
const {
    primeActiveSearchInteractionState,
    withNoteInteractionCredit,
    recordNoteInteractionIfNew,
    withStructuralChangeCredit,
    withNewNoteCredit,
    resetNoteInteractionStateForTests,
} = await import('../../app/static/js/modules/mode-manager/services/search-interaction-service.js');
const {
    receiveSearchSuggestionPreferences,
} = await import('../../app/static/js/modules/mode-manager/services/search-suggestion-windows-service.js');


test('default limit credits each note once across the complete search context', async (t) => {
    const originalRecordNoteInteraction = NotesAPI.recordNoteInteraction;
    const originalQuery = ModeContext._tabExecutedSearchQuery['0'];
    const calls = [];
    NotesAPI.recordNoteInteraction = async (noteId, interactionType) => {
        calls.push({ noteId, interactionType });
        return { credited: true };
    };
    ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '0': 'shortcut'}});
    resetNoteInteractionStateForTests();
    receiveSearchSuggestionPreferences({windows: '[1,7,30]', showLabels: true, limitCredits: true});
    t.after(() => {
        NotesAPI.recordNoteInteraction = originalRecordNoteInteraction;
        ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '0': originalQuery}});
        resetNoteInteractionStateForTests();
        receiveSearchSuggestionPreferences({windows: '[1,7,30]', showLabels: true, limitCredits: true});
    });

    assert.equal(await recordNoteInteractionIfNew('note-1', 'edit'), true);
    assert.equal(await recordNoteInteractionIfNew('note-1', 'expand'), false);
    assert.equal(await recordNoteInteractionIfNew('note-1', 'command'), false);
    assert.equal(await recordNoteInteractionIfNew('note-1', 'fullscreen'), false);
    assert.deepEqual(calls, [{ noteId: 'note-1', interactionType: 'edit' }]);

    assert.equal(await recordNoteInteractionIfNew('note-2', 'expand'), true);
    assert.equal(await recordNoteInteractionIfNew('note-1', 'command'), false);
    assert.deepEqual(calls, [
        { noteId: 'note-1', interactionType: 'edit' },
        { noteId: 'note-2', interactionType: 'expand' },
    ]);
});


test('disabled limit credits every qualifying interaction', async (t) => {
    const originalRecordNoteInteraction = NotesAPI.recordNoteInteraction;
    const originalQuery = ModeContext._tabExecutedSearchQuery['0'];
    const calls = [];
    NotesAPI.recordNoteInteraction = async (noteId, interactionType) => {
        calls.push({ noteId, interactionType });
        return { credited: true };
    };
    ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '0': ''}});
    resetNoteInteractionStateForTests();
    receiveSearchSuggestionPreferences({windows: '[1,7,30]', showLabels: true, limitCredits: false});
    t.after(() => {
        NotesAPI.recordNoteInteraction = originalRecordNoteInteraction;
        ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '0': originalQuery}});
        resetNoteInteractionStateForTests();
        receiveSearchSuggestionPreferences({windows: '[1,7,30]', showLabels: true, limitCredits: true});
    });

    assert.equal(await recordNoteInteractionIfNew('note-1', 'edit'), true);
    assert.equal(await recordNoteInteractionIfNew('note-1', 'expand'), true);
    assert.equal(await recordNoteInteractionIfNew('note-1', 'command'), true);
    assert.deepEqual(calls, [
        { noteId: 'note-1', interactionType: 'edit' },
        { noteId: 'note-1', interactionType: 'expand' },
        { noteId: 'note-1', interactionType: 'command' },
    ]);
});


test('a move sent with its view asks for credit once per note and search, and only a note that moved earns it', async (t) => {
    const originalRecordNoteInteraction = NotesAPI.recordNoteInteraction;
    const originalQuery = ModeContext._tabExecutedSearchQuery['0'];
    NotesAPI.recordNoteInteraction = async () => ({ credited: true });
    ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '0': ''}});
    resetNoteInteractionStateForTests();
    receiveSearchSuggestionPreferences({windows: '[1,7,30]', showLabels: true, limitCredits: true});
    t.after(() => {
        NotesAPI.recordNoteInteraction = originalRecordNoteInteraction;
        ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '0': originalQuery}});
        resetNoteInteractionStateForTests();
        receiveSearchSuggestionPreferences({windows: '[1,7,30]', showLabels: true, limitCredits: true});
    });
    // The server's answer to a combined change: the note moved or not, credited only when asked and moved.
    const asked = [];
    const answering = status => async recordInteraction => {
        asked.push(recordInteraction);
        return { status, credited: recordInteraction && status === 'moved', snapshot: {} };
    };

    assert.equal(await recordNoteInteractionIfNew('brainstorm-note', 'edit'), true);
    // Credited already in this search: its move is sent without asking again.
    assert.equal((await withStructuralChangeCredit('brainstorm-note', answering('moved'))).credited, false);
    assert.equal((await withStructuralChangeCredit('other-note', answering('moved'))).credited, true);
    // Nothing moved: no credit, and the note can still earn it by a move that happens.
    assert.equal((await withStructuralChangeCredit('noop-note', answering('noop'))).credited, false);
    assert.equal((await withStructuralChangeCredit('noop-note', answering('moved'))).credited, true);
    assert.equal((await withStructuralChangeCredit('noop-note', answering('moved'))).credited, false);
    assert.deepEqual(asked, [false, true, true, true, false]);

    await assert.rejects(
        withStructuralChangeCredit('odd-note', async () => ({ status: 'shuffled', credited: false })),
        /Unknown structural change status: shuffled/,
    );
    await assert.rejects(
        withStructuralChangeCredit('odd-note', async () => ({ status: 'noop', credited: true })),
        /did not move/,
    );
    // A change confirmed without its original reply carries no status; its credit stays reserved.
    assert.deepEqual(await withStructuralChangeCredit('lost-note', async () => ({ alreadyApplied: true })), { alreadyApplied: true });
    assert.equal((await withStructuralChangeCredit('lost-note', answering('moved'))).credited, false);
});

test('a new executed search starts a new engagement flow for the same note', async (t) => {
    const originalRecordNoteInteraction = NotesAPI.recordNoteInteraction;
    const originalQuery = ModeContext._tabExecutedSearchQuery['0'];
    let callCount = 0;
    NotesAPI.recordNoteInteraction = async () => {
        callCount += 1;
        return { credited: true };
    };
    ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '0': 'shortcut'}});
    resetNoteInteractionStateForTests();
    t.after(() => {
        NotesAPI.recordNoteInteraction = originalRecordNoteInteraction;
        ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '0': originalQuery}});
        resetNoteInteractionStateForTests();
    });

    await recordNoteInteractionIfNew('note-1', 'command');
    ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '0': 'shortcut @shell'}});
    primeActiveSearchInteractionState();
    await recordNoteInteractionIfNew('note-1', 'command');

    assert.equal(callCount, 2);
});


test('returning to an untouched tab does not reset an already-empty engagement record', (t) => {
    const originalActiveTabId = ModeContext._activeTabId;
    const originalQueries = {...ModeContext._tabExecutedSearchQuery};
    resetNoteInteractionStateForTests();
    t.after(() => {
        ApplicationState.receiveOwnerSnapshot(ModeContext, {
            _activeTabId: originalActiveTabId, _tabExecutedSearchQuery: originalQueries,
        });
        resetNoteInteractionStateForTests();
    });
    ApplicationState.receiveOwnerSnapshot(ModeContext, {
        _tabExecutedSearchQuery: {...originalQueries, '0': '', '1': ''},
    });
    for (const tabId of ['0', '1', '0', '1', '0']) {
        ApplicationState.receiveOwnerSnapshot(ModeContext, {_activeTabId: tabId});
        primeActiveSearchInteractionState();
        primeActiveSearchInteractionState();
    }
});

test('returning to a prior tab context starts a new engagement flow', async (t) => {
    const originalRecordNoteInteraction = NotesAPI.recordNoteInteraction;
    const originalActiveTabId = ModeContext._activeTabId;
    const originalQuery0 = ModeContext._tabExecutedSearchQuery['0'];
    const originalQuery1 = ModeContext._tabExecutedSearchQuery['1'];
    let callCount = 0;
    NotesAPI.recordNoteInteraction = async () => {
        callCount += 1;
        return { credited: true };
    };
    ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '0': 'shortcut'}});
    ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '1': 'journal'}});
    ApplicationState.receiveOwnerSnapshot(ModeContext, {_activeTabId: '0'});
    resetNoteInteractionStateForTests();
    t.after(() => {
        NotesAPI.recordNoteInteraction = originalRecordNoteInteraction;
        ApplicationState.receiveOwnerSnapshot(ModeContext, {_activeTabId: originalActiveTabId});
        ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '0': originalQuery0}});
        if (typeof originalQuery1 === 'undefined') {
            delete ModeContext._tabExecutedSearchQuery['1'];
        } else {
            ApplicationState.receiveOwnerSnapshot(ModeContext, {_tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '1': originalQuery1}});
        }
        resetNoteInteractionStateForTests();
    });

    await recordNoteInteractionIfNew('shell-note', 'command');
    ApplicationState.receiveOwnerSnapshot(ModeContext, {_activeTabId: '1'});
    primeActiveSearchInteractionState();
    ApplicationState.receiveOwnerSnapshot(ModeContext, {_activeTabId: '0'});
    primeActiveSearchInteractionState();
    await recordNoteInteractionIfNew('shell-note', 'command');

    assert.equal(callCount, 2);
});

test('a combined view still runs while credit is pending, then stays with its search episode', async t => {
    resetNoteInteractionStateForTests();
    const originalQuery = ModeContext.getExecutedSearchQuery();
    const search = query => ApplicationState.receiveOwnerSnapshot(ModeContext, {
        _tabExecutedSearchQuery: {...ModeContext._tabExecutedSearchQuery, '0': query},
    });
    t.after(() => {
        search(originalQuery);
        resetNoteInteractionStateForTests();
    });
    search('first');
    const sent = [];
    const reply = async eligible => {
        sent.push(eligible);
        return { credited: eligible, snapshot: 'view' };
    };
    const pending = Promise.withResolvers();
    const first = withNoteInteractionCredit('fold', eligible => {
        sent.push(eligible);
        return pending.promise;
    });
    assert.equal((await withNoteInteractionCredit('fold', reply)).snapshot, 'view');
    search('second');
    primeActiveSearchInteractionState();
    pending.resolve({ credited: true });
    await first;
    await withNoteInteractionCredit('fold', reply);
    await withNoteInteractionCredit('fold', reply);
    assert.deepEqual(sent, [true, false, true, false]);
});

test('a failed toggle or an uncredited note releases its reservation', async t => {
    resetNoteInteractionStateForTests();
    t.after(resetNoteInteractionStateForTests);
    await assert.rejects(withNoteInteractionCredit('fold', async () => { throw new Error('offline'); }), /offline/);
    const attempts = [];
    for (const credited of [false, true, false]) {
        await withNoteInteractionCredit('fold', async eligible => {
            attempts.push(eligible);
            return { credited };
        });
    }
    assert.deepEqual(attempts, [true, true, false]);
});

test('confirmation without the original reply reserves credit before the recovery view', async t => {
    resetNoteInteractionStateForTests();
    t.after(resetNoteInteractionStateForTests);
    const response = await withNoteInteractionCredit('lost', async eligible => {
        assert.equal(eligible, true);
        return { alreadyApplied: true };
    });
    assert.equal(response.alreadyApplied, true);
    await withNoteInteractionCredit('lost', async eligible => {
        assert.equal(eligible, false);
        return { credited: false };
    });
});

test('opening a new note is its edit credit in this search, counted once its id is known', async (t) => {
    const originalRecordNoteInteraction = NotesAPI.recordNoteInteraction;
    NotesAPI.recordNoteInteraction = async () => ({ credited: true });
    resetNoteInteractionStateForTests();
    receiveSearchSuggestionPreferences({windows: '[1,7,30]', showLabels: true, limitCredits: true});
    t.after(() => {
        NotesAPI.recordNoteInteraction = originalRecordNoteInteraction;
        resetNoteInteractionStateForTests();
    });

    const asked = [];
    const made = await withNewNoteCredit(async recordInteraction => {
        asked.push(recordInteraction);
        return { id: 'made', credited: true };
    });
    assert.deepEqual(asked, [true]);
    assert.equal(made.id, 'made');
    assert.equal(await recordNoteInteractionIfNew('made', 'edit'), false, 'already counted');

    await withNewNoteCredit(async () => ({ id: 'uncounted', credited: false }));
    assert.equal(await recordNoteInteractionIfNew('uncounted', 'edit'), true, 'not counted before');

    assert.deepEqual(await withNewNoteCredit(async () => ({ alreadyApplied: true })), { alreadyApplied: true });
    await assert.rejects(withNewNoteCredit(async () => ({ credited: true })), /requires its id/);
    await assert.rejects(withNewNoteCredit(async () => ({ id: 'made' })), /requires its id/);
});
