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

function buildHarness(fade) {
    const events = [];
    const heldFetch = deferred();
    let fetchCount = 0;
    const shownBefore = { revision: 0 };
    // Each read of the folder tree a view asked for, by the tab shown.
    const folderReads = [];
    const snapshot = () => ({ notesRevision: 7, diffOps: [], notes: {}, rootIds: [], rootCountTotal: 1, searchRootCountTotal: 1, rootWindowStart: 0, rootBandMargin: 75, pagesClosedAtVersion: 0, editingNoteId: null, editingNoteRevision: null });
    const ModeContext = {
        activeTabId: 'A', tabOrder: ['A', 'B'], isEditing: false, isUntaggedView: false,
        activeTabSortMode: 'normal', currentNoteId: null, isInitialPageLoad: false,
        knownRootCount: 1, noteCount: 1,
        getExecutedSearchQuery: () => '', getRootAnchorId: () => null, getLastKnownRootId: () => null,
        getVisibleRootRange: () => ({ topRootId: null, bottomRootId: null }), setRootWindow() {},
        getTabNoteHashCount: () => 1, getTabOpeningRootId: () => null,
        getNoteHashPayload: () => ({}), syncNoteHashesFromSnapshot() {}, syncRootIds() {},
        getRootCountTotals: () => ({ rootCountTotal: 1, searchRootCountTotal: 1 }),
        setRootCountTotals() {}, hasNoteHash: () => false,
        beginIgnoreScrollEvents() {}, endIgnoreScrollEvents() {}, restoreScrollForActiveTab() {},
        resetTabDiffCache(tabId) { events.push(`reset:${tabId}`); },
        switchToTab(tabId) { events.push(`switch:${tabId}`); this.activeTabId = tabId; },
        restoreScrollForActiveTabNow() { events.push(`scroll-now:${this.activeTabId}`); },
    };
    // What a change of the contexts answers besides the list (fetchContextsView).
    const harness = { contexts: {} };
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
        // The changes are tab-state-service.js's own (tab_state_service.test.mjs): here, only the view.
        fetchContextsView: async (_tabId, { load, changes }) => {
            const answer = await load(null, null);
            if (changes.length === 0) return answer;
            return { ...answer, tabState: {}, ...harness.contexts };
        },
    };
    const uiFunctionNames = ['actionRefreshAndMaybeSelect', 'resolveVisibleRootRange', 'waitForViewRequestIdle', 'runBeforeListIsDrawn', 'sendChanges', 'viewAfter', 'requestChangesView'];
    const uiActions = new Function(
        ...Object.keys(uiDependencies),
        `${uiNamedConstants}\n${uiFunctionNames.map((name) => extractFunction(uiSource, name)).join('\n')}\nreturn { ${uiFunctionNames.join(', ')} };`,
    )(...Object.values(uiDependencies));

    const switchFunctionNames = ['switchToTabContext', 'showTab', 'takeClosedTabs', 'settleViewRequestsBeforeTabChange'];
    const switchSource = switchFunctionNames.map((name) => extractFunction(keyboardSource, name)).join('\n')
        .replaceAll("await import('../actions/ui-actions.js')", 'await loadUiActions()');
    const switchDependencies = {
        ModeContext, performance,
        loadUiActions: async () => uiActions,
        isViewingReferenceSource: () => false,
        async actionSaveAndExitEditingWithoutRefreshing() {},
        clearCachedNotesDomForTab() {}, clearActiveNotesDom() {},
        snapshotActiveTabScrollState() { events.push(`note-scroll:${ModeContext.activeTabId}`); },
        holdListForReplacement(tabId) { events.push(`hold:${tabId}`); },
        measureCachedResults() {},
        cacheNotesDomForTab(tabId) { events.push(`cache:${tabId}`); },
        restoreNotesDomForTab(tabId) { events.push(`restore:${tabId}`); return { restored: true, moved: 1 }; },
        syncSearchInputField() {}, showFolderOfActiveContext() {}, isReferenceViewTransitionPending: () => false, updateSearchContextsList() {}, closeOpenSearchQuote() {},
    };
    const switchToTabContext = new Function(
        ...Object.keys(switchDependencies), `${switchSource}\nreturn switchToTabContext;`,
    )(...Object.values(switchDependencies));
    return { events, harness, heldFetch, shownBefore, folderReads, snapshot, uiDependencies, uiActions: { ...uiActions, ModeContext }, switchToTabContext };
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
    const pendingSwitch = switchToTabContext('B', { closes: [] });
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
    await switchToTabContext('B', { closes: [] });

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
    const pendingSwitch = switchToTabContext('B', { closes: [] });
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

test('a search not shown yet is asked for at once and holds the old list until its answer', async () => {
    const { events, heldFetch, uiActions, switchToTabContext } = buildHarness();
    uiActions.ModeContext.getTabNoteHashCount = () => 0;
    const switching = switchToTabContext('B', { closes: [] });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, ['note-scroll:A', 'switch:B', 'hold:A', 'fetch:B']);
    heldFetch.resolve();
    await switching;
    assert.deepEqual(events.slice(-2), ['fade', 'apply:B']);
});

// A change of the contexts that shows tab B, from tab A.
function showingB(contexts) {
    const { events, harness, heldFetch, uiActions } = buildHarness();
    harness.contexts = contexts;
    heldFetch.resolve();
    const refresh = () => uiActions.actionRefreshAndMaybeSelect({
        context: 'new', startAtListTop: true,
        contextChange: {
            changes: [{ kind: 'new-context', fields: {} }], startsAfresh: true,
            receive() { events.push('receive'); uiActions.ModeContext.activeTabId = 'B'; },
        },
    });
    return { events, refresh };
}

test('the list after a change of the contexts is drawn in the tab the change shows', async () => {
    const { events, refresh } = showingB({});
    await refresh();
    assert.deepEqual(events, ['fetch:A', 'receive', 'apply:B']);
});

test('with the answer to a change of the contexts lost, the list of the tab shown now is read', async () => {
    const { events, refresh } = showingB({ snapshot: undefined, isAnswerLost: true });
    await refresh();
    assert.deepEqual(events, ['fetch:A', 'receive', 'fetch:B', 'apply:B']);
});

test('a context gone by the time it is changed draws nothing', async () => {
    const { events, refresh } = showingB({ snapshot: undefined });
    assert.equal(await refresh(), null);
    assert.deepEqual(events, ['fetch:A', 'receive']);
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
    const {events, heldFetch, uiActions} = buildHarness(fade.promise);
    heldFetch.resolve();
    const first = uiActions.actionRefreshAndMaybeSelect({searchKind: 'input', stillRequested: () => true});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, ['fetch:A', 'fade', 'apply:A']);
    await uiActions.actionRefreshAndMaybeSelect({context: 'changed-elsewhere'});
    assert.deepEqual(events, ['fetch:A', 'fade', 'apply:A', 'fetch:A', 'apply:A']);
    fade.resolve();
    await first;
});

// Changes sent with their view (docs/design/differential-view-protocol.md, "Changes and their view
// in one request"). The view requests each harness answers, in order: what changes answered, with
// a snapshot, or an error the request fails with.
function harnessAnswering(...answers) {
    const harness = buildHarness();
    const sent = [];
    harness.uiDependencies.NotesAPI.fetchView = async (noteId, _search, tabId, range, _atEnd, _timing, _input, request) => {
        // A plain view read, or the changes.
        if (request === null) {
            sent.push({ noteId, range });
            harness.events.push(`fetch:${tabId}`);
        } else {
            const kinds = request.changes.map(({ kind }) => kind);
            sent.push({ kinds, noteId, editsAnsweredNote: request.editsAnsweredNote });
            harness.events.push(`changes:${kinds.join(',')}`);
        }
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return { snapshot: harness.snapshot(), ...answer };
    };
    return { ...harness, sent };
}
const NOWHERE = Object.freeze({ topRootId: null, bottomRootId: null });
const outcome = (kind, fields) => ({ kind, ...fields });
const answered = (...outcomes) => ({ outcomes, beforeChangeRevision: 0 });
const MOVED = answered(outcome('move', { status: 'moved' }));
const MOVE = Object.freeze({ kind: 'move', noteId: 'moved', fields: Object.freeze({ sibling_id: 'above' }) });
const SAVE = Object.freeze({ kind: 'save', noteId: 'left', fields: Object.freeze({}) });
const send = (...changes) => async sendView => sendView(changes);

test('an action\'s changes travel in the one request that answers its list', async () => {
    const { events, folderReads, sent, uiActions } = harnessAnswering(
        answered(outcome('save', { revision: 2 }), outcome('move', { status: 'moved' })),
    );
    const told = [];
    const telling = change => ({ ...change, answered(got) { told.push(got.kind); } });
    let outcomes = null;
    await uiActions.actionRefreshAndMaybeSelect({
        context: 'moveNoteUp',
        async change(sendView) {
            const answer = await sendView([telling(SAVE), telling(MOVE)]);
            outcomes = answer.outcomes;
            return answer;
        },
    });
    assert.deepEqual(sent, [{ kinds: ['save', 'move'], noteId: null, editsAnsweredNote: false }]);
    assert.deepEqual(told, ['save', 'move'], 'each change hears its own answer');
    assert.deepEqual(outcomes.map(({ kind }) => kind), ['save', 'move']);
    assert.deepEqual(events, ['changes:save,move', 'apply:A']);
    assert.deepEqual(folderReads, ['A']);
});

test('an action with nothing left to change only reads the list', async () => {
    const { events, uiActions } = harnessAnswering({});
    await uiActions.actionRefreshAndMaybeSelect({ context: 'deselectNote', change: send() });
    assert.deepEqual(events, ['fetch:A', 'apply:A']);
});

test('the folder tree is read again unless the changes keep its totals and nothing else changed', async () => {
    const foldersReadAfter = async ({ keepsFolderTotals, shown, before, kind }) => {
        const { folderReads, shownBefore, uiActions } = harnessAnswering({ outcomes: [outcome(kind, {})], beforeChangeRevision: before });
        shownBefore.revision = shown;
        await uiActions.actionRefreshAndMaybeSelect({ context: 'moveNoteUp', keepsFolderTotals, change: send(MOVE) });
        return folderReads.length > 0;
    };
    assert.equal(await foldersReadAfter({ keepsFolderTotals: true, shown: 7, before: 7, kind: 'move' }), false, 'a move among siblings alone');
    assert.equal(await foldersReadAfter({ keepsFolderTotals: true, shown: 7, before: 8, kind: 'move' }), true, 'another change came first');
    assert.equal(await foldersReadAfter({ keepsFolderTotals: false, shown: 7, before: 7, kind: 'indent' }), true, 'an indent may change totals');
    assert.equal(await foldersReadAfter({ keepsFolderTotals: true, shown: 7, before: 7, kind: 'save' }), true, 'saved tags may change totals');
    // An ordinary read never skips the tree, whatever it was asked to keep.
    const { events, folderReads, uiActions } = harnessAnswering({});
    await uiActions.actionRefreshAndMaybeSelect({ context: 'poll', keepsFolderTotals: true });
    assert.deepEqual(events, ['fetch:A', 'apply:A']);
    assert.deepEqual(folderReads, ['A']);
});

test('loading more of the same list leaves the folder tree alone', async () => {
    const foldersReadAfter = async ({ shown, movesBandOnly }) => {
        const { folderReads, shownBefore, snapshot, uiActions } = harnessAnswering({});
        shownBefore.revision = shown;
        assert.equal(snapshot().notesRevision, 7);
        await uiActions.actionRefreshAndMaybeSelect({ context: 'infinite-scroll-down', animateNoteChanges: false, movesBandOnly });
        return folderReads.length > 0;
    };
    assert.equal(await foldersReadAfter({ shown: 7, movesBandOnly: true }), false, 'only more of the list');
    // Notes changed since the last view (an autosave here, or another view): the counts may have too.
    assert.equal(await foldersReadAfter({ shown: 6, movesBandOnly: true }), true, 'a change came with it');
    assert.equal(await foldersReadAfter({ shown: 7, movesBandOnly: false }), true, 'any other view');
});

test('changes confirmed without their view are never sent again: the list is read in full instead', async () => {
    for (const [remembered, expected] of [
        [null, null],
        [{ outcomes: MOVED.outcomes }, MOVED.outcomes],
    ]) {
        const { events, folderReads, uiActions } = harnessAnswering(new ChangeAlreadyApplied('/changes-view', remembered), {});
        let outcomes = 'unheard';
        await uiActions.actionRefreshAndMaybeSelect({
            context: 'moveNoteUp', keepsFolderTotals: true,
            async change(sendView) {
                const answer = await sendView([MOVE]);
                outcomes = answer.outcomes;
                return answer;
            },
        });
        assert.deepEqual(outcomes, expected, 'what the first one answered, when the server still knows');
        // The recovery read carries no revision from before the changes, so the tree is read too.
        assert.deepEqual(events, ['changes:move', 'reset:A', 'tell-other-tabs', 'fetch:A', 'apply:A']);
        assert.deepEqual(folderReads, ['A']);
    }
});

test('changes that fail reach their caller, and the next read still runs', async () => {
    const { events, uiActions } = harnessAnswering(new Error('the server refused'), {});
    await assert.rejects(
        uiActions.actionRefreshAndMaybeSelect({ context: 'indentNote', change: send(MOVE) }), /the server refused/,
    );
    assert.deepEqual(events, ['changes:move', 'reset:A']);
    await uiActions.actionRefreshAndMaybeSelect({ context: 'poll' });
    assert.deepEqual(events.slice(-2), ['fetch:A', 'apply:A']);
});

test('a change refused after others that stand is sent alone, to be refused as at its own route', async () => {
    const { events, sent, uiActions } = harnessAnswering(
        { outcomes: [outcome('save', { revision: 2 })], refusedAt: 1 }, new Error('another view edits it'),
    );
    const told = [];
    await assert.rejects(uiActions.actionRefreshAndMaybeSelect({
        context: 'moveNoteUp',
        change: send({ ...SAVE, answered: () => told.push('saved') }, MOVE),
    }), /another view edits it/);
    assert.deepEqual(told, ['saved'], 'the save stands, and its editor hears so');
    assert.deepEqual(sent.map(({ kinds }) => kinds), [['save', 'move'], ['move']]);
    assert.deepEqual(events, ['changes:save,move', 'changes:move', 'reset:A']);
});

test('nothing to undo leaves the list, its caret and the folder tree as they are', async () => {
    const { events, folderReads, uiActions } = harnessAnswering({ snapshot: undefined, outcomes: [outcome('undo', { status: 'noop' })] });
    const undo = { kind: 'undo', noteId: '', fields: {} };
    assert.equal(await uiActions.actionRefreshAndMaybeSelect({ context: 'undo', change: send(undo) }), null);
    assert.deepEqual(events, ['changes:undo']);
    assert.deepEqual(folderReads, []);
});

// An answer that opens, leaves or switches notes (change-actions.js, selection-actions.js).
const NEW_NOTE = Object.freeze({ kind: 'new-sibling', noteId: 'left', fields: Object.freeze({}) });
const MADE = answered(outcome('new-sibling', { id: 'made' }));

function harnessEditing(...answers) {
    const harness = harnessAnswering(...answers);
    const { events, uiActions: { ModeContext } } = harness;
    Object.assign(ModeContext, { isEditing: true, currentNoteId: 'left', editPassId: 'pass-of-left', savedEditorTags: null });
    const opening = opens => ({
        context: 'createNote',
        editsAnsweredNote: true,
        change: send(NEW_NOTE),
        receiveAnswer(outcomes) {
            if (outcomes === null) return true;
            events.push(`open:${outcomes[0].id}`);
            if (opens) Object.assign(ModeContext, { currentNoteId: outcomes[0].id, editPassId: 'pass-of-new' });
            return opens;
        },
    });
    return { ...harness, ModeContext, opening };
}

test('a change that starts a new editing pass before its list is drawn fails: the list would be thrown away', async () => {
    const { events, uiActions, ModeContext } = harnessEditing(answered(outcome('resize-image', {})));
    const resize = { kind: 'resize-image', noteId: 'left', fields: {}, answered() { ModeContext.editPassId = 'pass-after-resize'; } };
    await assert.rejects(
        uiActions.actionRefreshAndMaybeSelect({ context: 'resizeImage', change: send(resize) }), /start it in receiveAnswer/,
    );
    assert.deepEqual(events, ['changes:resize-image']);
});

test('a change that starts its new editing pass once its answer is received has its list drawn', async () => {
    const { events, uiActions, ModeContext } = harnessEditing(answered(outcome('resize-image', {})));
    const resize = { kind: 'resize-image', noteId: 'left', fields: {}, answered: () => events.push('shown') };
    await uiActions.actionRefreshAndMaybeSelect({
        context: 'resizeImage', change: send(resize),
        receiveAnswer() { ModeContext.editPassId = 'pass-after-resize'; return true; },
    });
    assert.deepEqual(events, ['changes:resize-image', 'shown', 'apply:A']);
});

test('the answer that made a note opens it, then its list is drawn', async () => {
    const { events, sent, uiActions, ModeContext, opening } = harnessEditing(MADE);
    await uiActions.actionRefreshAndMaybeSelect(opening(true));
    assert.deepEqual(events, ['changes:new-sibling', 'open:made', 'apply:A']);
    assert.deepEqual(sent, [{ kinds: ['new-sibling'], noteId: 'left', editsAnsweredNote: true }]);
    assert.equal(ModeContext.currentNoteId, 'made');
});

test('the list asked for is the one shown afterwards: with the note left closed, or the next one open', async () => {
    for (const next of [null, 'next']) {
        const { sent, uiActions } = harnessEditing(answered(outcome('save', { revision: 2 })));
        await uiActions.actionRefreshAndMaybeSelect({
            context: 'leave', change: send(SAVE), viewEditingNoteId: next, receiveAnswer: () => true,
        });
        assert.equal(sent[0].noteId, next);
    }
});

test('a list built without text the left note still holds is not drawn, and the next is read in full', async () => {
    const { events, uiActions, ModeContext, opening } = harnessEditing(MADE, {});
    assert.equal(await uiActions.actionRefreshAndMaybeSelect(opening(false)), null);
    assert.deepEqual(events, ['changes:new-sibling', 'open:made', 'reset:A']);
    assert.equal(ModeContext.currentNoteId, 'left');
    await uiActions.actionRefreshAndMaybeSelect({ context: 'actionSwitchNotes' });
    assert.deepEqual(events.slice(3), ['fetch:A', 'apply:A']);
});

test('a new note is not opened over an editing pass that began while its request was out', async () => {
    const { events, uiActions, ModeContext, opening } = harnessEditing(MADE);
    const options = opening(true);
    options.change = async sendView => {
        const answer = await sendView([NEW_NOTE]);
        // The same note, left and opened again meanwhile.
        ModeContext.editPassId = 'pass-of-left-reopened';
        return answer;
    };
    assert.equal(await uiActions.actionRefreshAndMaybeSelect(options), null);
    assert.deepEqual(events, ['changes:new-sibling', 'reset:A']);
    assert.equal(ModeContext.editPassId, 'pass-of-left-reopened');
});

test('a new note whose answer was lost opens when the server still knows which it is', async () => {
    const known = harnessEditing(new ChangeAlreadyApplied('/changes-view', { outcomes: MADE.outcomes }), {});
    await known.uiActions.actionRefreshAndMaybeSelect(known.opening(true));
    assert.deepEqual(known.sent[1], { noteId: 'made', range: NOWHERE }, 'the list is read with it open');
    assert.deepEqual(known.events, ['changes:new-sibling', 'reset:A', 'tell-other-tabs', 'fetch:A', 'open:made', 'apply:A']);
    assert.equal(known.ModeContext.currentNoteId, 'made');

    const unknown = harnessEditing(new ChangeAlreadyApplied('/changes-view', null), {});
    await unknown.uiActions.actionRefreshAndMaybeSelect(unknown.opening(true));
    assert.deepEqual(unknown.events, ['changes:new-sibling', 'reset:A', 'tell-other-tabs', 'fetch:A', 'apply:A']);
    assert.equal(unknown.ModeContext.currentNoteId, 'left', 'it shows in the list, and nothing opens');
});

test('an undo whose view was lost is shown by the list read after it, where it changed something', async () => {
    const { sent, uiActions } = harnessEditing(new ChangeAlreadyApplied('/changes-view', {
        outcomes: [outcome('undo', { status: 'success', endsEditing: true, shownRootId: 'far-down' })],
    }), {});
    await uiActions.actionRefreshAndMaybeSelect({
        context: 'undo', change: send({ kind: 'undo', noteId: '', fields: {} }), receiveAnswer: () => true,
    });
    assert.deepEqual(sent[1], { noteId: null, range: { topRootId: 'far-down', bottomRootId: 'far-down' } });
});
