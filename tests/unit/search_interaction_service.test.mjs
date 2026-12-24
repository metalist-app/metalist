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
    NOTE_MADE_BEFORE,
    recordNoteInteractionIfNew,
    withCredit,
    resetNoteInteractionStateForTests,
} = await import('../../app/static/js/modules/mode-manager/services/search-interaction-service.js');
const {
    receiveSearchSuggestionPreferences,
} = await import('../../app/static/js/modules/mode-manager/services/search-suggestion-windows-service.js');


// One request with a change and its credit: `asked` notes whether the credit went with it, and
// `credited(noteId)` is what the server answers for it.
function sendingCredit(asked, credited) {
    return async credits => {
        asked.push(credits.length > 0);
        const outcomes = credits.map(({ kind, noteId }) => ({ kind, ...credited(noteId) }));
        for (const [index, credit] of credits.entries()) credit.answered(outcomes[index]);
        return { outcomes, snapshot: 'view' };
    };
}
const counted = noteId => ({ noteId, credited: true });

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
    const asked = [];
    // A move that moved nothing answers its credit without the note.
    const stayed = () => ({ credited: false });
    const send = credited => sendingCredit(asked, credited);

    assert.equal(await recordNoteInteractionIfNew('brainstorm-note', 'edit'), true);
    // Credited already in this search: its move is sent without asking again.
    await withCredit('brainstorm-note', 'move', send(counted));
    await withCredit('other-note', 'move', send(counted));
    await withCredit('other-note', 'move', send(counted));
    // Nothing moved: no credit, and the note can still earn it by a move that happens.
    await withCredit('noop-note', 'move', send(stayed));
    await withCredit('noop-note', 'move', send(counted));
    await withCredit('noop-note', 'move', send(counted));
    assert.deepEqual(asked, [false, true, false, true, true, false]);

    await assert.rejects(withCredit('odd-note', 'move', send(noteId => ({ noteId }))), /requires credited boolean/);
    // Changes confirmed without what they answered: the credit stays reserved.
    await withCredit('lost-note', 'move', async () => ({ alreadyApplied: true, outcomes: null }));
    await withCredit('lost-note', 'move', send(counted));
    assert.equal(asked.at(-1), false);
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
    const asked = [];
    const pending = Promise.withResolvers();
    const first = withCredit('fold', 'expand', async credits => {
        await pending.promise;
        return sendingCredit(asked, counted)(credits);
    });
    // Asked for already, by the request still out.
    assert.equal((await withCredit('fold', 'expand', sendingCredit(asked, counted))).snapshot, 'view');
    search('second');
    primeActiveSearchInteractionState();
    pending.resolve();
    await first;
    await withCredit('fold', 'expand', sendingCredit(asked, counted));
    await withCredit('fold', 'expand', sendingCredit(asked, counted));
    assert.deepEqual(asked, [false, true, true, false]);
});

test('a failed toggle or an uncredited note releases its reservation', async t => {
    resetNoteInteractionStateForTests();
    t.after(resetNoteInteractionStateForTests);
    await assert.rejects(withCredit('fold', 'expand', async () => { throw new Error('offline'); }), /offline/);
    const asked = [];
    for (const credited of [false, true, false]) {
        await withCredit('fold', 'expand', sendingCredit(asked, noteId => ({ noteId, credited })));
    }
    assert.deepEqual(asked, [true, true, false]);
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
    const making = (made, credited) => sendingCredit(asked, noteId => {
        assert.equal(noteId, NOTE_MADE_BEFORE, 'the note has no id yet when it is asked for');
        return { noteId: made, credited };
    });
    await withCredit(NOTE_MADE_BEFORE, 'edit', making('made', true));
    assert.equal(await recordNoteInteractionIfNew('made', 'edit'), false, 'already counted');

    await withCredit(NOTE_MADE_BEFORE, 'edit', making('uncounted', false));
    assert.equal(await recordNoteInteractionIfNew('uncounted', 'edit'), true, 'not counted before');

    // Each new note asks: none is taken for the one before.
    await withCredit(NOTE_MADE_BEFORE, 'edit', async () => ({ alreadyApplied: true, outcomes: null }));
    await withCredit(NOTE_MADE_BEFORE, 'edit', making('another', true));
    assert.deepEqual(asked, [true, true, true]);
});
