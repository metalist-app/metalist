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
            switchToTabContext: note('switchToTabContext'),
        },
        ['chooseSearchContext'],
        {},
    );
    return { calls, chooseSearchContext };
}

test('a chosen search context is credited before the command that shows it', async () => {
    const h = chooseWith({ runsCommand: true });
    await h.chooseSearchContext('other');
    assert.deepEqual(h.calls.slice(0, 3), [
        'recordTabSearchSelection search of other', 'hideSearchContextsOverlay', 'command tab.select',
    ]);
    assert.ok(h.calls.includes('switchToTabContext other [object Object]'));
});

test('a chosen search context is credited even when its command is dropped', async () => {
    const h = chooseWith({ runsCommand: false });
    await h.chooseSearchContext('other');
    assert.deepEqual(h.calls, [
        'recordTabSearchSelection search of other', 'hideSearchContextsOverlay', 'command tab.select',
    ]);
});

test('switching to a tab by program credits no search', async () => {
    const { calls, note } = recorder();
    const sync = (what) => () => { calls.push(what); };
    const { switchToTabContext } = runSlice(
        sliceOf(keyboardEvents, 'export async function switchToTabContext(', 'function snapshotActiveTabScrollState('),
        {
            ModeContext: {
                isUntaggedView: false, activeTabSortMode: 'normal', isEditing: false,
                activeTabId: 'first', tabOrder: ['first', 'second'], getTabNoteHashCount: () => 1,
                beginIgnoreScrollEvents: sync('beginIgnoreScrollEvents'),
                endIgnoreScrollEvents: sync('endIgnoreScrollEvents'),
                switchToTab: (tabId) => { calls.push(`switchToTab ${tabId}`); },
                restoreScrollForActiveTabNow: sync('restoreScrollForActiveTabNow'),
                restoreScrollForActiveTab: sync('restoreScrollForActiveTab'),
            },
            NotesAPI: { recordTabSearchSelection: note('recordTabSearchSelection') },
            closeOpenSearchQuote: sync('closeOpenSearchQuote'),
            settleViewRequestsBeforeTabChange: async () => {},
            isViewingReferenceSource: () => false,
            persistCurrentTabState: note('persistCurrentTabState'),
            cacheNotesDomForTab: () => {},
            restoreNotesDomForTab: () => ({ restored: false }),
            syncSearchInputField: () => {},
            isReferenceViewTransitionPending: () => false,
            showFolderOfActiveContext: () => {},
            updateSearchContextsList: () => {},
            persistTabStateSnapshot: note('persistTabStateSnapshot'),
            performance: { now: () => 0 },
        },
        ['switchToTabContext'],
        { '../actions/ui-actions.js': { actionRefreshAndMaybeSelect: note('actionRefreshAndMaybeSelect') } },
    );
    await switchToTabContext('second', {});
    assert.ok(calls.includes('switchToTab second'), 'the tab is switched');
    assert.equal(calls.filter((call) => call.startsWith('recordTabSearchSelection')).length, 0);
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
            ModeContext: { activeTabId: 'shown' },
            isViewingReferenceSource: () => isViewingReference,
            getActiveReferenceViewKind: () => viewKindShown,
            replaceActiveReferenceNavigationQuery: (query, kind) => { calls.push(`replace ${query} ${kind}`); },
            runReferenceSearchInActiveTab: note('runReferenceSearchInActiveTab'),
            captureReferenceOriginScopeForActiveTab: () => 'scope',
            duplicateTabContext: async () => { calls.push('duplicateTabContext'); return 'new-tab'; },
            pushReferenceNavigationEntry: (...details) => { calls.push(['push', ...details].join(' ')); },
            switchToTabContext: note('switchToTabContext'),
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
        'duplicateTabContext',
        'push shown new-tab id:c scope reference',
        'switchToTabContext new-tab [object Object]',
        'runReferenceSearchInActiveTab id:c reference.collection_open_tab',
    ]);
});

test('an ordinary reference stacks a new level over AI references', async () => {
    const h = behindTransitionWith({ isViewingReference: true, viewKindShown: 'references' });
    const tabId = await h.openReferenceQueryBehindTransition('note-7', 'reference.link_open_tab', false, 'source');
    assert.equal(tabId, 'new-tab');
    assert.equal(h.calls[0], 'duplicateTabContext');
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

// ---- Deleting a tab

async function deleteTab({ deleted, shown }) {
    const hydrated = [];
    const { deleteTabContext } = runSlice(
        sliceOf(keyboardEvents, 'async function deleteTabContext(deleteTabId) {', '/** ▶ on a reference page'),
        {
            ModeContext: {
                isEditing: false,
                activeTabId: shown,
                tabOrder: ['first', 'second'],
                getTabStatePayload: () => ({ tabOrder: ['first', 'second'], tabs: { first: {}, second: {} } }),
                // The server's answer leaves the tab shown as it was: nothing is redrawn here.
                hydrateTabState: (response, options) => { hydrated.push(options); },
            },
            settleViewRequestsBeforeTabChange: async () => {},
            clearActiveNotesDom: () => {},
            clearCachedNotesDomForTab: () => {},
            snapshotActiveTabScrollState: () => {},
            persistTabStateSnapshot: async () => {},
            deleteTabOnServer: async () => ({}),
            syncSearchInputField: () => {},
            updateSearchContextsList: () => {},
        },
        ['deleteTabContext'],
        {},
    );
    await deleteTabContext(deleted);
    return hydrated;
}

test('deleting a tab that is not shown keeps the shown tab\'s place in its list', async () => {
    assert.deepEqual(await deleteTab({ deleted: 'second', shown: 'first' }), [{ preserveActiveRootTracking: true }]);
});

test('deleting the tab shown does not keep its place', async () => {
    assert.deepEqual(await deleteTab({ deleted: 'first', shown: 'first' }), [{ preserveActiveRootTracking: false }]);
});
