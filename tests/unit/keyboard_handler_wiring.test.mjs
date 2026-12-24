import assert from 'node:assert/strict';
import test from 'node:test';

import { readAppSource, runSlice, sliceOf } from './source_slices.mjs';
import { ENTER, decideEnter } from '../../app/static/js/modules/mode-manager/services/key-shortcut-policy-service.js';

// Functions of keyboard-events.js run with stand-ins for what they use: what each starts,
// with what, and in what order.
const keyboardEvents = readAppSource('static/js/modules/mode-manager/events/keyboard-events.js');
const AI_REFERENCE_VIEW_KINDS = new Set(['reference', 'references']);

function recorder() {
    const calls = [];
    return { calls, note: (what) => async (...details) => { calls.push([what, ...details].join(' ')); } };
}

// ---- Enter with the pointer on the open list of tabs

test('Enter that makes a blank tab from the open list leaves the list open', () => {
    const calls = [];
    const searchInput = {};
    const { handleEnterKey } = runSlice(
        sliceOf(keyboardEvents, 'function handleEnterKey(event) {', 'function handleCreateNoteShortcut(event)'),
        {
            ModeContext: { isEditing: false, isSearching: false, currentNoteId: null },
            Logger: { logDebug() {} },
            ENTER, decideEnter,
            // The caret is not in the search box.
            document: { activeElement: {}, getElementById: () => searchInput },
            isSearchContextsKeyboardCreateActive: () => true,
            hideSearchContextsOverlay: () => { calls.push('hideSearchContextsOverlay'); },
            actionExitSearchMode: () => { calls.push('actionExitSearchMode'); },
            CommandGate: { run: (name) => { calls.push(`command ${name}`); } },
        },
        ['handleEnterKey'],
        {},
    );
    const done = [];
    handleEnterKey({ preventDefault() { done.push('preventDefault'); }, stopPropagation() { done.push('stopPropagation'); } });
    assert.deepEqual(calls, ['command keyboard.enter.blank_search_context']);
    assert.deepEqual(done, ['preventDefault', 'stopPropagation']);
});

// ---- Choosing a search context, and switching to one

function chooseWith({ runsCommand }) {
    const { calls, note } = recorder();
    const { chooseSearchContext } = runSlice(
        sliceOf(keyboardEvents, 'async function chooseSearchContext(tabId) {', 'function handleSearchContextDigit('),
        {
            ModeContext: { activeTabId: 'shown', getExecutedSearchQuery: (tabId) => `search of ${tabId}` },
            NotesAPI: { recordTabSearchSelection: note('recordTabSearchSelection') },
            hideSearchContextsOverlay: () => { calls.push('hideSearchContextsOverlay'); },
            getReferencePageTabForContext: () => '',
            CommandGate: {
                run: async (name, command) => {
                    calls.push(`command ${name}`);
                    if (!runsCommand) {
                        return null;
                    }
                    return command();
                },
            },
            switchToTabContext: async (tabId, options) => { calls.push(`switch ${tabId} ${JSON.stringify(options)}`); },
        },
        ['chooseSearchContext'],
        {},
    );
    return { calls, chooseSearchContext };
}

test('a chosen search context is credited in the request that shows it', async () => {
    const h = chooseWith({ runsCommand: true });
    await h.chooseSearchContext('other');
    assert.deepEqual(h.calls, [
        'hideSearchContextsOverlay', 'command tab.select', 'switch other {"closes":[],"creditsSearch":"search of other"}',
    ]);
});

test('the search context shown, chosen again, is credited by itself', async () => {
    const h = chooseWith({ runsCommand: true });
    await h.chooseSearchContext('shown');
    assert.deepEqual(h.calls, [
        'hideSearchContextsOverlay', 'command tab.select', 'recordTabSearchSelection search of shown',
    ]);
});

test('a chosen search context is credited even when its command is dropped', async () => {
    const h = chooseWith({ runsCommand: false });
    await h.chooseSearchContext('other');
    assert.deepEqual(h.calls, [
        'hideSearchContextsOverlay', 'command tab.select', 'recordTabSearchSelection search of other',
    ]);
});

// The changes a switch sends with the view of the tab it shows.
async function changesSentSwitching(options, { cold }) {
    const calls = [];
    const sent = [];
    const sync = (what) => () => { calls.push(what); };
    const naming = (what) => (tabId) => { calls.push(`${what} ${tabId}`); };
    const ModeContext = {
        isUntaggedView: false, activeTabSortMode: 'normal', isEditing: false, searchQuery: '',
        activeTabId: 'first', tabOrder: ['first', 'second'], tabs: { second: { anchorRootId: null } },
        getTabNoteHashCount: () => (cold ? 0 : 1),
        beginIgnoreScrollEvents: sync('beginIgnoreScrollEvents'),
        endIgnoreScrollEvents: sync('endIgnoreScrollEvents'),
        switchToTab(tabId) { calls.push(`switchToTab ${tabId}`); this.activeTabId = tabId; },
        restoreScrollForActiveTabNow: sync('restoreScrollForActiveTabNow'),
        restoreScrollForActiveTab: sync('restoreScrollForActiveTab'),
        hydrateTabState(state, hydrateOptions) { calls.push(`tabs ${state.tabOrder} ${JSON.stringify(hydrateOptions)}`); },
    };
    const { switchToTabContext } = runSlice(
        sliceOf(keyboardEvents, 'export async function switchToTabContext(', 'function snapshotActiveTabScrollState('),
        {
            ModeContext,
            closeOpenSearchQuote: sync('closeOpenSearchQuote'),
            settleViewRequestsBeforeTabChange: async () => {},
            isViewingReferenceSource: () => false,
            snapshotActiveTabScrollState: sync('scroll noted'),
            cacheNotesDomForTab: naming('keep rows of'),
            holdListForReplacement: naming('hold list for'),
            restoreNotesDomForTab: () => ({ restored: false }),
            clearCachedNotesDomForTab: naming('drop rows of'),
            clearActiveNotesDom: sync('clear list'),
            measureCachedResults: () => {},
            syncSearchInputField: () => {},
            isReferenceViewTransitionPending: () => false,
            showFolderOfActiveContext: () => {},
            updateSearchContextsList: () => {},
            performance: { now: () => 0 },
        },
        ['switchToTabContext'],
        { '../actions/ui-actions.js': { actionRefreshAndMaybeSelect: async (refresh) => {
            sent.push(...refresh.contextChange.changes);
            calls.push('request');
            refresh.contextChange.receive({ activeTabId: 'second', tabOrder: ['second'] });
        } } },
    );
    await switchToTabContext('second', options);
    return { calls, sent };
}

test('a switch shows the other tab before its one request, and credits no search by itself', async () => {
    const { calls, sent } = await changesSentSwitching({ closes: [] }, { cold: false });
    assert.deepEqual(sent, []);
    assert.deepEqual(calls.slice(2, 6), ['scroll noted', 'switchToTab second', 'keep rows of first', 'request']);
    assert.ok(!calls.some(call => call.startsWith('tabs')), 'the tabs stay as the page has them');
});

test('a search context chosen by hand credits its search with the switch', async () => {
    const { sent } = await changesSentSwitching({ closes: [], creditsSearch: 'work' }, { cold: false });
    assert.deepEqual(sent, [{ kind: 'credit-search', fields: { searchQuery: 'work' } }]);
});

test('the tab gone back from closes with the switch, and keeps no rows', async () => {
    const warm = await changesSentSwitching({ closes: ['first'] }, { cold: false });
    assert.deepEqual(warm.sent, [{ kind: 'delete-tab', fields: { tabId: 'first' } }]);
    assert.ok(!warm.calls.includes('keep rows of first'));
    assert.deepEqual(warm.calls.slice(4), [
        'clear list', 'drop rows of first', 'request', 'tabs second {"preserveActiveRootTracking":true}',
        'restoreScrollForActiveTab', 'endIgnoreScrollEvents',
    ]);
    // With nothing of the other tab to show yet, the list on screen stays until its answer.
    const cold = await changesSentSwitching({ closes: ['first'] }, { cold: true });
    assert.deepEqual(cold.calls.slice(4, 8), ['drop rows of second', 'hold list for null', 'drop rows of first', 'request']);
});

test('a tab cannot be both shown and closed by a switch', async () => {
    await assert.rejects(changesSentSwitching({ closes: ['second'] }, { cold: false }), /never the one to show/);
});

// ---- Opening references

function referenceOpeners() {
    const { calls, note } = recorder();
    const code = [
        sliceOf(keyboardEvents, 'export async function openReferenceInNewTab(', '/** An AI answer\'s references'),
        sliceOf(keyboardEvents, 'export async function openReferenceQueryInNewTab(', 'export async function openBacklinksInNewTab('),
    ].join('\n');
    const opened = runSlice(code, {
        AI_REFERENCE_VIEW_KINDS,
        openReferenceQueryInNewTabWithContext: note('open'),
    }, ['openReferenceInNewTab', 'openReferenceQueryInNewTab'], {});
    return { ...opened, calls };
}

test('an ordinary note reference opens a new level, never replacing the one shown', async () => {
    const h = referenceOpeners();
    await h.openReferenceInNewTab('note-7');
    assert.deepEqual(h.calls, ['open note-7 reference.link_open_tab false source']);
});

test('AI references replace the AI references being viewed, under their own kind', async () => {
    const h = referenceOpeners();
    await h.openReferenceQueryInNewTab('id:a or id:b', 'references');
    await h.openReferenceQueryInNewTab('id:a', 'reference');
    assert.deepEqual(h.calls, [
        'open id:a or id:b reference.collection_open_tab true references',
        'open id:a reference.collection_open_tab true reference',
    ]);
    await assert.rejects(h.openReferenceQueryInNewTab('id:a', 'source'), /requires an AI reference viewKind/);
});

function behindTransitionWith({ isViewingReference, viewKindShown }) {
    const { calls, note } = recorder();
    const { openReferenceQueryBehindTransition } = runSlice(
        sliceOf(keyboardEvents, 'async function openReferenceQueryBehindTransition(', 'async function runReferenceSearchInActiveTab('),
        {
            AI_REFERENCE_VIEW_KINDS,
            ModeContext: { activeTabId: 'shown', isEditing: false },
            isViewingReferenceSource: () => isViewingReference,
            getActiveReferenceViewKind: () => viewKindShown,
            replaceActiveReferenceNavigationQuery: (query, kind) => { calls.push(`replace ${query} ${kind}`); },
            runReferenceSearchInActiveTab: note('runReferenceSearchInActiveTab'),
            captureReferenceOriginScopeForActiveTab: () => 'scope',
            closeOpenSearchQuote: () => {},
            isAtTabLimit: () => false,
            // The server's answer names the tab; the page registers it before it is shown.
            openTab: async ({ change, context, beforeShown }) => {
                calls.push(`open ${change.kind} ${JSON.stringify(change.fields)} ${context}`);
                beforeShown('new-tab');
                return 'new-tab';
            },
            pushReferenceNavigationEntry: (...details) => { calls.push(['push', ...details].join(' ')); },
            actionEnterSearchMode: note('actionEnterSearchMode'),
        },
        ['openReferenceQueryBehindTransition'],
        {},
    );
    return { calls, openReferenceQueryBehindTransition };
}

test('a later AI reference replaces the AI references shown: the same tab, no new level', async () => {
    const h = behindTransitionWith({ isViewingReference: true, viewKindShown: 'references' });
    const tabId = await h.openReferenceQueryBehindTransition('id:c', 'reference.collection_open_tab', true, 'reference');
    assert.equal(tabId, 'shown');
    assert.deepEqual(h.calls, ['replace id:c reference', 'runReferenceSearchInActiveTab id:c reference.collection_open_tab']);
});

test('an AI reference opened from a note\'s own reference page makes a new level', async () => {
    const h = behindTransitionWith({ isViewingReference: true, viewKindShown: 'source' });
    const tabId = await h.openReferenceQueryBehindTransition('id:c', 'reference.collection_open_tab', true, 'reference');
    assert.equal(tabId, 'new-tab');
    assert.deepEqual(h.calls, [
        'open open-reference {"fromTabId":"shown","referenceQuery":"id:c","viewKind":"reference","originScope":"scope"} reference.collection_open_tab',
        'push shown new-tab id:c scope reference',
        'actionEnterSearchMode',
    ]);
});

test('an ordinary reference stacks a new level over AI references', async () => {
    const h = behindTransitionWith({ isViewingReference: true, viewKindShown: 'references' });
    const tabId = await h.openReferenceQueryBehindTransition('note-7', 'reference.link_open_tab', false, 'source');
    assert.equal(tabId, 'new-tab');
    assert.equal(h.calls[1], 'push shown new-tab note-7 scope source');
});

// ---- The list of search contexts

test('a reference page\'s hidden tab is not listed among the search contexts', () => {
    const labels = { search: '', page: 'Groceries', other: '' };
    const { listedSearchContextTabIds } = runSlice(
        sliceOf(keyboardEvents, 'function listedSearchContextTabIds() {', '// The search context in use'),
        {
            ModeContext: { tabOrder: ['search', 'page', 'other'] },
            getReferenceNavigationLabelForTab: (tabId) => labels[tabId],
        },
        ['listedSearchContextTabIds'],
        {},
    );
    assert.deepEqual(listedSearchContextTabIds(), ['search', 'other']);
});

// ---- Closing tabs

async function closing(closed, { shown, order }) {
    const calls = [];
    const { closeTabs } = runSlice(
        sliceOf(keyboardEvents, 'async function closeTabs(tabIds) {', '/** ▶ on a reference page'),
        {
            ModeContext: {
                isEditing: false, activeTabId: shown, tabOrder: order,
                tabs: Object.fromEntries(order.map(tabId => [tabId, {}])),
                // The server's answer leaves the tab shown as it was: nothing is redrawn here.
                hydrateTabState: (_response, options) => { calls.push(`tabs ${JSON.stringify(options)}`); },
            },
            settleViewRequestsBeforeTabChange: async () => {},
            clearCachedNotesDomForTab: () => {},
            snapshotActiveTabScrollState: () => {},
            persistTabStateSnapshot: async () => {},
            deleteTabOnServer: async (tabId) => { calls.push(`delete ${tabId}`); return {}; },
            switchToTabContext: async (tabId, options) => { calls.push(`switch ${tabId} ${JSON.stringify(options)}`); },
            syncSearchInputField: () => {},
            updateSearchContextsList: () => {},
        },
        ['closeTabs'],
        {},
    );
    await closeTabs(closed);
    return calls;
}

test('closing a tab that is not shown keeps the shown tab\'s place in its list', async () => {
    assert.deepEqual(await closing(['second'], { shown: 'first', order: ['first', 'second'] }), [
        'delete second', 'tabs {"preserveActiveRootTracking":true}',
    ]);
});

test('closing the tab shown is the switch to its neighbour, as the server picks it', async () => {
    const order = ['first', 'second', 'third'];
    assert.deepEqual(await closing(['second'], { shown: 'second', order }), ['switch third {"closes":["second"]}']);
    assert.deepEqual(await closing(['third'], { shown: 'third', order }), ['switch second {"closes":["third"]}']);
});

test('a context closed with the page shown over it closes both in one switch', async () => {
    const order = ['first', 'second', 'page', 'third'];
    assert.deepEqual(await closing(['page', 'second'], { shown: 'page', order }), ['switch third {"closes":["page","second"]}']);
});

test('the last context stays', async () => {
    assert.deepEqual(await closing(['page', 'first'], { shown: 'page', order: ['first', 'page'] }), []);
});
