import { gateWithTheTurn } from './gate_stand_ins.mjs';
import { ApplicationState } from '../../app/static/js/modules/application-state.js';
import { MS_PER_SECOND } from '../../app/static/js/modules/time-units.js';
import { ChangeAlreadyApplied } from '../../app/static/js/modules/expected-errors.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// The server records every notes.view response as the tab's warm view. A tab
// switch must therefore never let an in-flight response go unapplied.
function extractFunction(source, name) {
    const start = source.search(new RegExp(`(export )?(async )?function ${name}\\(`));
    assert.ok(start >= 0, `missing function ${name}`);
    const rest = source.slice(start + 1);
    const next = rest.search(/\n(export )?(async )?function /);
    return source.slice(start, next < 0 ? undefined : start + 1 + next).replace(/^export /, '');
}

// The module's named numbers (const NAME = ...;), so extracted functions see them.
const namedConstants = (source) => source.match(/^const [A-Z][A-Z0-9_]* = [^;\n]+;$/gm).join('\n');
const uiSource = readFileSync(new URL(
    '../../app/static/js/modules/mode-manager/actions/ui-actions.js', import.meta.url,
), 'utf8');
const uiNamedConstants = namedConstants(uiSource);
const keyboardSource = readFileSync(new URL(
    '../../app/static/js/modules/mode-manager/events/keyboard-events.js', import.meta.url,
), 'utf8');

function deferred() {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
}

function buildHarness(persist, fade) {
    const events = [];
    const heldFetch = deferred();
    let fetchCount = 0;
    const shownBefore = { revision: 0 };
    // Each read of the folder tree a view asked for, by the tab shown.
    const folderReads = [];
    const snapshot = () => ({ diffOps: [], notes: {}, rootIds: [], rootCountTotal: 1, searchRootCountTotal: 1, rootWindowStart: 0, rootBandMargin: 75, pagesClosedAtVersion: 0, editingNoteId: null, editingNoteRevision: null });
    const ModeContext = {
        activeTabId: 'A', tabOrder: ['A', 'B'], isEditing: false, isUntaggedView: false,
        activeTabSortMode: 'normal', currentNoteId: null, isInitialPageLoad: false,
        knownRootCount: 1, noteCount: 1,
        getExecutedSearchQuery: () => '', getRootAnchorId: () => null, getLastKnownRootId: () => null,
        getVisibleRootRange: () => ({ topRootId: null, bottomRootId: null }), setRootWindow() {},
        getTabNoteHashCount: () => 1, tabs: { A: { anchorRootId: null }, B: { anchorRootId: null } },
        getNoteHashPayload: () => ({}), syncNoteHashesFromSnapshot() {}, syncRootIds() {},
        getRootCountTotals: () => ({ rootCountTotal: 1, searchRootCountTotal: 1 }),
        setRootCountTotals() {}, hasNoteHash: () => false,
        beginIgnoreScrollEvents() {}, endIgnoreScrollEvents() {}, restoreScrollForActiveTab() {},
        resetTabDiffCache(tabId) { events.push(`reset:${tabId}`); },
        switchToTab(tabId) { events.push(`switch:${tabId}`); this.activeTabId = tabId; },
        restoreScrollForActiveTabNow() { events.push(`scroll-now:${this.activeTabId}`); },
    };
    const uiDependencies = {
        MS_PER_SECOND,
        // These tests set a refresh against a tab switch themselves, as before every refresh took a turn.
        CommandGate: gateWithTheTurn(),
        measureSearchPaint() {}, replaceHeldList(fadeToEmpty) {
            if (fadeToEmpty) events.push('fade');
            return fade;
        }, setSearchHighlightPhrases() {},
        // No reference pages closed with their notes in these views.
        noticeClosedReferencePages() {},
        // The notes revision shown before this view (live-changes-service.js).
        recordNotesShown: () => shownBefore.revision,
        ChangeAlreadyApplied,
        askOtherTabsToCheckNow() { events.push('tell-other-tabs'); },
        recordEditedRootMovedElsewhere() {},
        recordLockedRoots() {},
        // No note is edited in a floating window here (editing-surface.js).
        isEditingInWindow: () => false, markNoteEditedInWindow() {},
        noticeRefusedEdit() {},
        editedNoteTextBeforeRefresh: () => null,
        recordTextEditorKeptThroughRefresh() {},
        tellOtherTabsWhatIsEdited() {},
        ModeContext,
        moduleState: ApplicationState.createFields(`test.tab-switch.${Math.random()}`, { viewRequestInFlight: false }),
        Logger: { logAction() {}, logDebug() {}, logNoop() {} },
        NotesAPI: {
            async fetchView(_noteId, _search, tabId) {
                fetchCount += 1;
                events.push(`fetch:${tabId}`);
                if (fetchCount === 1) await heldFetch.promise;
                return { snapshot: snapshot() };
            },
        },
        CONFIG: { DEBUG: { LOG_API_CALLS: false }, EDITOR: { DEFAULT_CURSOR_POSITION: 'START' } },
        document: { querySelector: () => null },
        window: { setTimeout },
        performance,
        console: { log() {} },
        applyDifferentialView() {
            events.push(`apply:${ModeContext.activeTabId}`);
            return { notesContainer: {}, editingNoteElement: null };
        },
        resetInfiniteScrollState() {}, syncTagBar() {}, clearTagBar() {}, detachEditorSurface() {},
        attachEditorSurface() {}, clearEditingStateForHiddenFilteredNote() {},
        initializeEditSessionCollapseStateFromNoteElement() {},
        DOMUtils: { getNoteContentHTML: () => '', getNoteContent: () => ({}), setNoteEditable() {}, revealCaret() {}, focusNoteEdge() {} },
        updateSearchResultsCount() {}, updateRootSortIndicator() {}, updateDateRangeIndicator() {}, updateFileFilterIndicator() {}, async updateVirtualFolders() { folderReads.push(ModeContext.activeTabId); }, updateUntaggedViewIndicator() {}, updateReferenceSourceIndicator() {},
        rebuildRootDateSeparators() {}, rebuildFileSizePills() {}, async refreshBacklinksPanel() {},
        captureViewportRoot: () => null, holdViewportRoot() {},
        measureVisibleRootRange: () => null,
    };
    const uiFunctionNames = ['actionRefreshAndMaybeSelect', 'resolveVisibleRootRange', 'waitForViewRequestIdle', 'requestChangeView'];
    const uiActions = new Function(
        ...Object.keys(uiDependencies),
        `${uiNamedConstants}\n${uiFunctionNames.map((name) => extractFunction(uiSource, name)).join('\n')}\nreturn { ${uiFunctionNames.join(', ')} };`,
    )(...Object.values(uiDependencies));

    const switchFunctionNames = ['switchToTabContext', 'settleViewRequestsBeforeTabChange'];
    const switchSource = switchFunctionNames.map((name) => extractFunction(keyboardSource, name)).join('\n')
        .replaceAll("await import('../actions/ui-actions.js')", 'await loadUiActions()');
    const switchDependencies = {
        ModeContext, performance,
        loadUiActions: async () => uiActions,
        isViewingReferenceSource: () => false,
        async actionSaveAndExitEditingWithoutRefreshing() {},
        clearCachedNotesDomForTab() {}, clearActiveNotesDom() {},
        async persistCurrentTabState() {}, async persistTabStateSnapshot() { if (persist) await persist.promise; },
        holdListForReplacement(tabId) { events.push(`hold:${tabId}`); },
        measureCachedResults() {},
        cacheNotesDomForTab(tabId) { events.push(`cache:${tabId}`); },
        restoreNotesDomForTab(tabId) { events.push(`restore:${tabId}`); return { restored: true, moved: 1 }; },
        syncSearchInputField() {}, showFolderOfActiveContext() {}, isReferenceViewTransitionPending: () => false, updateSearchContextsList() {}, closeOpenSearchQuote() {},
    };
    const switchToTabContext = new Function(
        ...Object.keys(switchDependencies), `${switchSource}\nreturn switchToTabContext;`,
    )(...Object.values(switchDependencies));
    return { events, heldFetch, shownBefore, folderReads, snapshot, uiDependencies, uiActions: { ...uiActions, ModeContext }, switchToTabContext };
}

test('folds keep the loaded roots, while scrolling and a cold view still use the viewport', () => {
    const {uiActions} = buildHarness();
    const visible = {topRootId: 'edge', bottomRootId: 'next'};
    uiActions.ModeContext.getVisibleRootRange = () => visible;
    const fold = {keepRootWindow: true};
    assert.deepEqual(uiActions.resolveVisibleRootRange({}, 'A'), visible);
    assert.deepEqual(uiActions.resolveVisibleRootRange(fold, 'A'), {topRootId: null, bottomRootId: null});
    uiActions.ModeContext.getTabNoteHashCount = () => 0;
    assert.deepEqual(uiActions.resolveVisibleRootRange(fold, 'A'), visible);
});

test('tab switch applies an in-flight view response to its own tab before caching that tab', async () => {
    const { events, heldFetch, uiActions, switchToTabContext } = buildHarness();

    const pendingRefresh = uiActions.actionRefreshAndMaybeSelect({ context: 'infinite-scroll' });
    const pendingSwitch = switchToTabContext('B', {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    heldFetch.resolve();
    await Promise.all([pendingRefresh, pendingSwitch]);

    assert.ok(events.includes('apply:A'), `tab A response was not applied: ${events.join(' ')}`);
    assert.ok(events.indexOf('apply:A') < events.indexOf('cache:A'), `tab A cached before its response applied: ${events.join(' ')}`);
    assert.ok(events.indexOf('apply:A') < events.indexOf('switch:B'));
});

test('tab switch positions the restored DOM before waiting on any refresh', async () => {
    const { events, heldFetch, switchToTabContext } = buildHarness();
    heldFetch.resolve();
    await switchToTabContext('B', {});

    const restoreIndex = events.indexOf('restore:B');
    assert.ok(restoreIndex >= 0, events.join(' '));
    assert.equal(events[restoreIndex + 1], 'scroll-now:B', events.join(' '));
    assert.ok(events.indexOf('scroll-now:B') < events.indexOf('fetch:B'), events.join(' '));
});

// A refresh that waits its turn behind a tab change is for the tab shown once its turn comes. It
// read its tab when asked, so it went out for the old one and came back to another: "notes.view
// response for tab A arrived after the active tab changed to B" (GitHub, Firefox, 2026-11-22).
test('a refresh that waited behind a tab switch asks for the tab shown now', async () => {
    const { events, heldFetch, uiActions, switchToTabContext } = buildHarness();

    const first = uiActions.actionRefreshAndMaybeSelect({ context: 'infinite-scroll' });
    const pendingSwitch = switchToTabContext('B', {});
    // The switch is waiting first, so it goes first.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const waiting = uiActions.actionRefreshAndMaybeSelect({ context: 'poll' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    heldFetch.resolve();
    await Promise.all([first, pendingSwitch, waiting]);

    // Whichever of the two waiting went first (their timers decide), every view asked for was
    // shown in the tab it was asked for: none came back to another tab.
    const tabsAsked = events.filter(event => event.startsWith('fetch:')).map(event => event.slice('fetch:'.length));
    const tabsShownIn = events.filter(event => event.startsWith('apply:')).map(event => event.slice('apply:'.length));
    assert.equal(tabsAsked.length, 3);
    assert.deepEqual(tabsShownIn, tabsAsked);
    assert.equal(tabsAsked[tabsAsked.length - 1], 'B', 'the last view is of the tab shown');
});

test('a cold search fetches while selection persists and holds the old tab until its answer', async () => {
    const persist = deferred();
    const { events, heldFetch, uiActions, switchToTabContext } = buildHarness(persist);
    uiActions.ModeContext.getTabNoteHashCount = () => 0;
    const switching = switchToTabContext('B', {});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, ['switch:B', 'hold:A', 'fetch:B']);
    heldFetch.resolve();
    persist.resolve();
    await switching;
    assert.deepEqual(events.slice(-2), ['fade', 'apply:B']);
});

test('a superseded empty answer cannot fade or replace a list and invalidates the server diff base', async () => {
    const { events, heldFetch, uiActions } = buildHarness();
    let requested = true;
    const searching = uiActions.actionRefreshAndMaybeSelect({searchKind: 'input', stillRequested: () => requested});
    requested = false;
    heldFetch.resolve();
    await searching;
    assert.deepEqual(events, ['fetch:A', 'reset:A']);
});

test('an empty background answer never starts a search fade', async () => {
    const { events, heldFetch, uiActions } = buildHarness();
    heldFetch.resolve();
    await uiActions.actionRefreshAndMaybeSelect({context: 'poll'});
    assert.deepEqual(events, ['fetch:A', 'apply:A']);
});

test('a new view can arrive while the old empty-result fade is still playing', async () => {
    const fade = deferred();
    const {events, heldFetch, uiActions} = buildHarness(null, fade.promise);
    heldFetch.resolve();
    const first = uiActions.actionRefreshAndMaybeSelect({searchKind: 'input', stillRequested: () => true});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, ['fetch:A', 'fade', 'apply:A']);
    await uiActions.actionRefreshAndMaybeSelect({context: 'changed-elsewhere'});
    assert.deepEqual(events, ['fetch:A', 'fade', 'apply:A', 'fetch:A', 'apply:A']);
    fade.resolve();
    await first;
});

// A change sent with its view (docs/design/differential-view-protocol.md, "A change and its view in
// one request"). The view requests each harness answers, in order: a snapshot's extra fields, or an
// error the request fails with.
function harnessAnswering(...answers) {
    const harness = buildHarness();
    const sent = [];
    harness.uiDependencies.NotesAPI.fetchView = async (_noteId, _search, tabId, _range, _atEnd, _timing, _input, change) => {
        sent.push(change);
        // A plain view read, or the change's route.
        if (change === null) harness.events.push(`fetch:${tabId}`);
        else harness.events.push(`change:${change.url}`);
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return { snapshot: harness.snapshot(), ...answer };
    };
    return { ...harness, sent };
}
const MOVE = Object.freeze({ url: '/move-view', fields: Object.freeze({ sibling_id: 'above' }) });

test('a change travels in the one request that answers its list', async () => {
    const { events, folderReads, sent, uiActions } = harnessAnswering({ status: 'moved', credited: true, beforeChangeRevision: 0 });
    const answers = [];
    await uiActions.actionRefreshAndMaybeSelect({
        context: 'moveNoteUp',
        async change(sendView) {
            const answer = await sendView(MOVE);
            answers.push(answer.status);
            return answer;
        },
    });
    assert.deepEqual(sent, [MOVE]);
    assert.deepEqual(answers, ['moved']);
    assert.deepEqual(events, ['change:/move-view', 'apply:A']);
    assert.deepEqual(folderReads, ['A']);
});

test('the folder tree is read again unless the change keeps its totals and nothing else changed', async () => {
    const sendMove = async sendView => sendView(MOVE);
    const foldersReadAfter = async ({ keepsFolderTotals, shown, before }) => {
        const { folderReads, shownBefore, uiActions } = harnessAnswering({ status: 'moved', credited: false, beforeChangeRevision: before });
        shownBefore.revision = shown;
        await uiActions.actionRefreshAndMaybeSelect({ context: 'moveNoteUp', keepsFolderTotals, change: sendMove });
        return folderReads.length > 0;
    };
    assert.equal(await foldersReadAfter({ keepsFolderTotals: true, shown: 7, before: 7 }), false, 'a move among siblings alone');
    assert.equal(await foldersReadAfter({ keepsFolderTotals: true, shown: 7, before: 8 }), true, 'another change came first');
    assert.equal(await foldersReadAfter({ keepsFolderTotals: false, shown: 7, before: 7 }), true, 'an indent may change totals');
    // An ordinary read never skips the tree, whatever it was asked to keep.
    const { events, folderReads, uiActions } = harnessAnswering({});
    await uiActions.actionRefreshAndMaybeSelect({ context: 'poll', keepsFolderTotals: true });
    assert.deepEqual(events, ['fetch:A', 'apply:A']);
    assert.deepEqual(folderReads, ['A']);
});

test('a change confirmed without its reply is never sent again: the list is read in full instead', async () => {
    const { events, folderReads, sent, uiActions } = harnessAnswering(new ChangeAlreadyApplied('/move-view'), {});
    const answers = [];
    await uiActions.actionRefreshAndMaybeSelect({
        context: 'moveNoteUp', keepsFolderTotals: true,
        async change(sendView) {
            const answer = await sendView(MOVE);
            answers.push(answer);
            return answer;
        },
    });
    assert.deepEqual(answers, [{ alreadyApplied: true }]);
    assert.deepEqual(sent, [MOVE, null]);
    // The recovery read carries no revision from before the change, so the tree is read too.
    assert.deepEqual(events, ['change:/move-view', 'reset:A', 'tell-other-tabs', 'fetch:A', 'apply:A']);
    assert.deepEqual(folderReads, ['A']);
});

test('a change that fails reaches its caller, and the next read still runs', async () => {
    const { events, uiActions } = harnessAnswering(new Error('the server refused'), {});
    await assert.rejects(
        uiActions.actionRefreshAndMaybeSelect({ context: 'indentNote', change: async sendView => sendView(MOVE) }),
        /the server refused/,
    );
    assert.deepEqual(events, ['change:/move-view', 'reset:A']);
    await uiActions.actionRefreshAndMaybeSelect({ context: 'poll' });
    assert.deepEqual(events.slice(-2), ['fetch:A', 'apply:A']);
});

// A new note's answer opens it (selection-actions.js, actionCreateAndEditNote).
const NEW_NOTE = Object.freeze({ url: '/new-sibling-view', fields: Object.freeze({}) });

function harnessEditing(...answers) {
    const harness = harnessAnswering(...answers);
    const { events, uiActions: { ModeContext } } = harness;
    Object.assign(ModeContext, { isEditing: true, currentNoteId: 'left', editPassId: 'pass-of-left', savedEditorTags: null });
    const opening = opens => ({
        context: 'createNote',
        change: async sendView => sendView(NEW_NOTE),
        openAnsweredNote(noteId) {
            events.push(`open:${noteId}`);
            if (opens) Object.assign(ModeContext, { currentNoteId: noteId, editPassId: 'pass-of-new' });
            return opens;
        },
    });
    return { ...harness, ModeContext, opening };
}

test('the answer that made a note opens it, then its list is drawn', async () => {
    const { events, uiActions, ModeContext, opening } = harnessEditing({ id: 'made', credited: true, beforeChangeRevision: 0 });
    await uiActions.actionRefreshAndMaybeSelect(opening(true));
    assert.deepEqual(events, ['change:/new-sibling-view', 'open:made', 'apply:A']);
    assert.equal(ModeContext.currentNoteId, 'made');
});

test('a list built without text the left note still holds is not drawn, and the next is read in full', async () => {
    const { events, uiActions, ModeContext, opening } = harnessEditing({ id: 'made', credited: true, beforeChangeRevision: 0 }, {});
    assert.equal(await uiActions.actionRefreshAndMaybeSelect(opening(false)), null);
    assert.deepEqual(events, ['change:/new-sibling-view', 'open:made', 'reset:A']);
    assert.equal(ModeContext.currentNoteId, 'left');
    await uiActions.actionRefreshAndMaybeSelect({ context: 'actionSwitchNotes' });
    assert.deepEqual(events.slice(3), ['fetch:A', 'apply:A']);
});

test('a new note is not opened over an editing pass that began while its request was out', async () => {
    const { events, uiActions, ModeContext, opening } = harnessEditing({ id: 'made', credited: true, beforeChangeRevision: 0 });
    const options = opening(true);
    options.change = async sendView => {
        const answer = await sendView(NEW_NOTE);
        // The same note, left and opened again meanwhile.
        ModeContext.editPassId = 'pass-of-left-reopened';
        return answer;
    };
    assert.equal(await uiActions.actionRefreshAndMaybeSelect(options), null);
    assert.deepEqual(events, ['change:/new-sibling-view', 'reset:A']);
    assert.equal(ModeContext.editPassId, 'pass-of-left-reopened');
});

test('a new note whose answer was lost shows in the list and opens nothing', async () => {
    const { events, sent, uiActions, ModeContext, opening } = harnessEditing(new ChangeAlreadyApplied('/new-sibling-view'), {});
    await uiActions.actionRefreshAndMaybeSelect(opening(true));
    assert.deepEqual(sent, [NEW_NOTE, null]);
    assert.deepEqual(events, ['change:/new-sibling-view', 'reset:A', 'tell-other-tabs', 'fetch:A', 'apply:A']);
    assert.equal(ModeContext.currentNoteId, 'left');
});
