import { freeGate } from './gate_stand_ins.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ApplicationState, stateValuesEqual } from '../../app/static/js/modules/application-state.js';
import { ScopeAbortedError, rethrowUnexpectedError } from '../../app/static/js/modules/expected-errors.js';
import { UiScope } from '../../app/static/js/modules/ui-scope.js';
import { settleResult } from '../../app/static/js/modules/async-result.js';
import { AppClock } from '../../app/static/js/modules/clock.js';
import { MS_PER_SECOND } from '../../app/static/js/modules/time-units.js';
import * as AI_CHAT_SIZE_LIMITS from '../../app/static/js/modules/ai-chat/ai-chat-size-limits.js';
import * as AI_CHAT_REFUSED_TURNS from '../../app/static/js/modules/ai-chat/ai-chat-refused-turns.js';
import * as AI_CHAT_SUMMARIES from '../../app/static/js/modules/ai-chat/ai-chat-summaries.js';

function moduleSource(path) {
    return readFileSync(new URL(`../../app/static/js/modules/${path}`, import.meta.url), 'utf8')
        .replace(/^import[\s\S]*?from '[^']+';\s*/gm, '').replace(/^export /gm, '');
}

function bulkHarness() {
    let refreshes = 0;
    let epochs = 0;
    const source = moduleSource('ai-chat/bulk-proposal-ui.js');
    const dependencies = {
        ApplicationState, CONFIG: { API: { AI: { CHAT: '/chat' } } },
        ModeContext: { bumpUndoContextEpoch: () => { epochs += 1; } },
        actionRefreshAndMaybeSelect: async () => { refreshes += 1; },
    };
    return {
        ...new Function(...Object.keys(dependencies), `${source}\nreturn {event: handleBulkEvent, close: closeBulkProgress};`)(...Object.values(dependencies)),
        counts: () => ({ refreshes, epochs }),
    };
}

test('ordinary chat cleanup and unchanged bulk completion have no pending refresh to clear', async () => {
    const h = bulkHarness();
    await h.close();
    await h.close();
    for (let count = 0; count < 2; count += 1) {
        h.event({ type: 'bulk_complete', changed: false });
        await h.close();
    }
    assert.deepEqual(h.counts(), { refreshes: 0, epochs: 0 });
});

test('changed bulk completion refreshes exactly once when consumed', async () => {
    const h = bulkHarness();
    h.event({ type: 'bulk_complete', changed: true });
    await h.close();
    await h.close();
    assert.deepEqual(h.counts(), { refreshes: 1, epochs: 1 });
});

function chatHarness(events) {
    let nextTimer = 0;
    const timers = new Set();
    class Input { value = 'Test request'; focus() {} }
    const bulk = bulkHarness();
    const dependencies = {
        ApplicationState, stateValuesEqual,
        AppClock,
        CommandGate: freeGate(),
        ModeContext: {isEditing: false},
        window: {
            setInterval: () => { const id = ++nextTimer; timers.add(id); return id; },
            clearInterval: id => timers.delete(id),
        },
        AgentDebugView: { refreshIfOpen: async () => {} },
        rethrowUnexpectedError: error => { throw error; },
        streamAiChat: async ({ onEvent }) => { for (const event of events) onEvent(event); },
        clearAiChatSession: async () => {},
        // Clear Chat stops the answer any view's Send is writing first (multi-view step 5).
        stopAiChatAnswer: async () => ({ stopped: true }),
        loadAiChatLive: async () => ({ isAnswering: false }),
        releaseAiQuestionBox: async () => ({ released: true }),
        closeBulkProgress: bulk.close, handleBulkEvent: bulk.event,
        MS_PER_SECOND,
        ...AI_CHAT_REFUSED_TURNS,
        ...AI_CHAT_SUMMARIES,
    };
    const panel = new Function(...Object.keys(dependencies), `${moduleSource('ai-chat/ai-chat-panel-controller.js')}
        captureActiveAgentScope = () => ({}); return AiChatPanel;`)(...Object.values(dependencies));
    panel._getSettings = () => ({ provider: 'openai', model: 'test-model' });
    panel._modelGroups = [{ provider: 'openai', label: 'OpenAI', models: ['test-model'] }];
    panel._elements = { input: new Input() };
    panel._render = () => {};
    panel._loadSession = async () => {};
    panel._refreshOpenAiCostSnapshot = async () => {};
    panel._refreshHistoryMeter = async () => {};
    panel._syncComposerControlsDisabled = () => {};
    return { panel, timers };
}

function composerPointerHarness() {
    const window = new EventTarget();
    const panel = new Function('ApplicationState', 'window', ...Object.keys(AI_CHAT_SIZE_LIMITS),
        `${moduleSource('ai-chat/ai-chat-panel-controller.js')}\nreturn AiChatPanel;`)(ApplicationState, window, ...Object.values(AI_CHAT_SIZE_LIMITS));
    let height = 100;
    const saved = [];
    class Input { getBoundingClientRect() { return {height}; } }
    panel._elements = {input: new Input()};
    panel._saveComposerHeight = async value => { saved.push(value); };
    return {panel, saved, setHeight: value => { height = value; },
        down: () => panel._handleComposerPointerDown({button: 0}),
        end: type => window.dispatchEvent(new Event(type))};
}

test('repeated composer clicks release the height snapshot without saving a resize', () => {
    const h = composerPointerHarness();
    h.down();
    h.end('pointerup');
    h.down();
    h.end('pointerup');
    assert.equal(h.panel._composerHeightBeforePointerInteraction, 0);
    assert.deepEqual(h.saved, []);
});

for (const ending of ['pointercancel', 'blur']) {
    test(`composer ${ending} clears the snapshot before the next click`, () => {
        const h = composerPointerHarness();
        h.down();
        h.end(ending);
        h.down();
        h.end('pointerup');
        assert.deepEqual(h.saved, []);
        assert.equal(h.panel._composerHeightBeforePointerInteraction, 0);
    });
}

test('composer resize saves once and overlapping pointer events retain the original height', () => {
    const h = composerPointerHarness();
    h.down();
    h.down();
    h.setHeight(150);
    h.end('pointerup');
    h.end('pointercancel');
    h.end('blur');
    h.down();
    h.end('pointerup');
    assert.deepEqual(h.saved, [150]);
    assert.equal(h.panel._composerHeightBeforePointerInteraction, 0);
});

test('streamed chat deltas and matching final snapshot complete and clean up exactly once', async () => {
    const h = chatHarness([
        { type: 'content_delta', text: 'Hello', rendered_text: '<p>Hello</p>' },
        { type: 'content_delta', text: ' world', rendered_text: '<p>Hello world</p>' },
        { type: 'done', content: 'Hello world', rendered_content: '<p>Hello world</p>' },
    ]);
    await h.panel._submitMessage();
    const answer = h.panel._messages.at(-1);
    assert.equal(answer.content, 'Hello world');
    assert.equal(answer.status, 'complete');
    assert.equal(h.panel._isBusy, false);
    assert.equal(h.panel._activeChatCompletion, null);
    assert.equal(h.timers.size, 0);
});

test('two Sends in the same millisecond keep apart', async (t) => {
    t.mock.method(Date, 'now', () => 1792817359233);
    const h = chatHarness([{ type: 'done', content: 'Answer', rendered_content: '<p>Answer</p>' }]);
    await h.panel._submitMessage();
    h.panel._elements.input.value = 'Test request';
    await h.panel._submitMessage();
    const ids = h.panel._messages.map((message) => message.id);
    assert.equal(ids.length, 4);
    assert.equal(new Set(ids).size, ids.length);
});

test('a final-only chat answer and repeated empty session clearing preserve strict state', async () => {
    const h = chatHarness([{ type: 'done', content: 'Answer', rendered_content: '<p>Answer</p>' }]);
    await h.panel._submitMessage();
    await h.panel._clearSession();
    await h.panel._clearSession();
    assert.equal(h.panel._messages.length, 0);
    assert.equal(h.timers.size, 0);
    assert.throws(() => { h.panel._isBusy = false; }, /Redundant/);
});

test('streamed whitespace can leave rendered HTML unchanged while accumulating text', async () => {
    const h = chatHarness([
        { type: 'thinking_delta', text: ' ', rendered_text: '' },
        { type: 'thinking_delta', text: ' ', rendered_text: '' },
        { type: 'content_delta', text: 'Hello', rendered_text: '<p>Hello</p>' },
        { type: 'content_delta', text: ' ', rendered_text: '<p>Hello</p>' },
        { type: 'done', content: 'Hello ', rendered_content: '<p>Hello</p>' },
    ]);
    await h.panel._submitMessage();
    assert.equal(h.panel._messages.at(-1).content, 'Hello ');
    assert.equal(h.panel._messages.at(-1).thinking, '  ');
});

test('repeated unauthenticated polling cancels only a pending revision refresh', () => {
    const source = moduleSource('mode-manager/services/polling-service.js');
    const timers = new Set();
    let nextTimer = 0;
    const window = {
        setTimeout: () => { const id = ++nextTimer; timers.add(id); return id; },
        clearTimeout: id => timers.delete(id),
    };
    const receive = new Function('ApplicationState', 'window', `${source}\nreturn handleLinkTitleRevision;`)(ApplicationState, window);
    receive({ authenticated: false });
    receive({ authenticated: false });
    receive({ authenticated: true, link_title_revision: 3 });
    receive({ authenticated: true, link_title_revision: 3 });
    assert.equal(timers.size, 1);
    receive({ authenticated: false });
    receive({ authenticated: false });
    assert.equal(timers.size, 0);
});

test('overlapping connectivity checks clear user activity once', async () => {
    const source = moduleSource('mode-manager/services/polling-service.js');
    // Mirrors ModeContext.setUserActivity: a redundant change is fatal.
    const ModeContext = {
        userActivity: true,
        setUserActivity(active) {
            if (this.userActivity === active) throw new Error(`Redundant state change: userActivity is already ${active}`);
            this.userActivity = active;
        },
    };
    const responses = [];
    const fetch = () => new Promise(resolve => { responses.push(resolve); });
    const dependencies = {
        ApplicationState, ModeContext, AppTransport: { fetch },
        CONFIG: { API: { AUTH: { SESSIONS: '/sessions', STATUS: '/status' } } },
        CommandGate: freeGate(),
        Logger: { logDebug() {}, logError() {} },
        ErrorHandler: { handleConnectionRestored() {}, handleApiError() {} },
        Auth: { isSigningBackIn: false, hasLostSignInToRestart: () => false, noteSignedInServerRun() {} },
        buildSessionHeaders: () => ({}),
        noticeStatusRevisions() {},
        noteVaultAccess() {},
        ReadOnlyVault: { async followVaultAccess() {} },
        sessionStorage: { getItem: () => null },
        window: { setTimeout: () => 1, clearTimeout() {} },
    };
    const check = new Function(...Object.keys(dependencies), `${source}\nreturn checkConnectivityAndUpdates;`)(...Object.values(dependencies));
    // A tab returning to view checks at once while an interval tick is in flight.
    const first = check();
    const second = check();
    const status = { ok: true, json: async () => ({ authenticated: false }) };
    while (responses.length > 0) {
        responses.shift()(status);
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    await Promise.all([first, second]);
    assert.equal(ModeContext.userActivity, false);
});

test('connectivity check skips sign-back-in if another path started it mid-ping', async () => {
    const source = moduleSource('mode-manager/services/polling-service.js');
    let resolveFetch;
    const fetch = () => new Promise(resolve => { resolveFetch = resolve; });
    const Auth = {
        isSigningBackIn: false,
        hasLostSignInToRestart: status => status.authenticated === false,
        noteSignedInServerRun() {},
        async signBackInAfterRestart() {
            if (this.isSigningBackIn) throw new Error('The page is already signing back in');
            this.isSigningBackIn = true;
        },
    };
    const dependencies = {
        ApplicationState,
        ModeContext: { userActivity: false, setUserActivity() {} },
        AppTransport: { fetch },
        CONFIG: { API: { AUTH: { SESSIONS: '/sessions', STATUS: '/status' } } },
        CommandGate: freeGate(),
        Logger: { logDebug() {}, logError() {} },
        ErrorHandler: { handleConnectionRestored() {}, handleApiError() {} },
        Auth,
        buildSessionHeaders: () => ({}),
        noticeStatusRevisions() {},
        noteVaultAccess() {},
        ReadOnlyVault: { async followVaultAccess() {} },
        sessionStorage: { getItem: () => null },
        window: { setTimeout: () => 1, clearTimeout() {} },
    };
    const check = new Function(...Object.keys(dependencies), `${source}\nreturn checkConnectivityAndUpdates;`)(...Object.values(dependencies));
    const pending = check();
    // While the connectivity ping awaits fetch/json, a 401 handler starts signing back in.
    Auth.isSigningBackIn = true;
    resolveFetch({
        ok: true,
        json: async () => ({ authenticated: false, server_run_id: 'run-2', has_password: true }),
    });
    await pending;
    assert.equal(Auth.isSigningBackIn, true);
});

test('tab-state persistence accepts a server echo of the state it already has', async () => {
    const source = moduleSource('mode-manager/services/tab-state-service.js');
    const serverState = {
        activeTabId: 'tab-1', tabOrder: ['tab-1'], version: 7, referenceViews: {},
        tabs: { 'tab-1': { searchQuery: '', scrollY: 120, anchorRootId: null, scrollAnchor: null, sortMode: 'normal' } },
    };
    // The browser's copy differs only in a detail the server normalises away
    // (a fractional scroll position under display scaling), so the server
    // reports no change and echoes the state and version it already had.
    const browserState = structuredClone(serverState);
    browserState.tabs['tab-1'].scrollY = 120.4;
    const dependencies = {
        ApplicationState,
        CONFIG: { API: { NOTES: { TAB_STATE: '/tab-state', TAB_STATE_NEW_TAB: '/new', TAB_STATE_DELETE_TAB: '/delete', TAB_STATE_SORT_MODE: '/sort', TAB_STATE_SCROLL: '/scroll' }, VIRTUAL_FOLDERS: { FOLDER_CONTEXT: '/folder-context', TREE_SHOWN: '/tree-shown' } } },
        ModeContext: {
            activeTabId: 'tab-1', tabStateVersion: 7, setTabStateVersion(version) { this.tabStateVersion = version; }, getTabStatePayload: () => browserState,
            recordUntaggedViewsFromServer() {},
        },
        ErrorHandler: { handleApiError() {} },
        HttpRequestError: Error,
        buildSessionHeaders: () => ({}),
        getReferenceViewsPayload: () => ({}),
        recordPageTabsFromServer: () => {},
        recordDateFiltersFromServer: () => {},
        recordFileFiltersFromServer: () => {},
        recordTreeShownFromServer: () => {},
        noticeOwnContextsChange: () => {},
        recordSearchLocks: () => {},
        AppTransport: { fetch: async () => ({ ok: true, json: async () => structuredClone(serverState) }) },
    };
    const { takeServerAnswer, persistTabStateSnapshot } = new Function(
        ...Object.keys(dependencies),
        `${source}\nreturn { takeServerAnswer, persistTabStateSnapshot };`,
    )(...Object.values(dependencies));
    takeServerAnswer(structuredClone(serverState));
    await persistTabStateSnapshot();
    await persistTabStateSnapshot();
    // A later re-read of the same server state is not a change either.
    takeServerAnswer(structuredClone(serverState));
});

for (const kind of ['file', 'remote']) {
    test(`${kind} preview completion after page cleanup cannot repopulate caches`, async () => {
        let complete;
        let cleanup;
        let createdUrls = 0;
        const response = new Promise(resolve => { complete = resolve; });
        const dependencies = {
            ApplicationState,
            window: { addEventListener: (name, callback) => { cleanup = callback; } },
            URL: { createObjectURL: () => { createdUrls += 1; return 'blob:test'; }, revokeObjectURL() {} },
            FilesAPI: { downloadFile: () => response },
            AppTransport: { fetch: () => response }, buildSessionHeaders: () => ({}),
        };
        const path = kind === 'file' ? 'file-image-preview-service.js' : 'remote-image-proxy-service.js';
        const fetchName = kind === 'file' ? 'fetchPreviewObjectUrl' : 'fetchObjectUrl';
        const start = new Function(...Object.keys(dependencies), `${moduleSource(`mode-manager/services/${path}`)}\nreturn ${fetchName};`)(...Object.values(dependencies));
        const pending = start(kind === 'file' ? 'file-id' : '/api2/remote-images/test-id');
        cleanup();
        cleanup();
        const blob = new Blob(['image'], {type:'image/png'});
        complete(kind === 'file' ? {blob} : {ok:true, blob:async () => blob});
        await assert.rejects(pending, {name:'AbortError'});
        assert.equal(createdUrls, 0);
    });
}

test('palette opens and closes repeatedly when focus belongs to a non-HTML element', async () => {
    const source = moduleSource('command-palette/command-palette-controller.js');
    const methods = source.slice(source.indexOf('    async open() {'), source.indexOf('    _handleClick(event) {'));
    class Element {
        style = {};
        value = '';
        focus() {}
        addEventListener() {}
        removeEventListener() {}
    }
    const dependencies = {
        HTMLElement: Element,
        document: {activeElement:{}, addEventListener() {}, removeEventListener() {}},
        window: {scrollY:0, scrollTo() {}},
        ModeContext: {isLoading:false, modalStack:[], pushModal() {}, removeModal() {}},
        cancelDebouncedSearchExecution() {},
    };
    const controller = new Function(...Object.keys(dependencies), `return new (class {${methods}})();`)(...Object.values(dependencies));
    const receiver = {
        _initialized:true, _isOpen:false,
        _previousSelection:null, _previousFocus:null, _openingUsage:null,
        _usage:{getUsageSnapshot: () => ({})},
        _elements:{modal:new Element(), input:new Element()},
        _render() {},
    };
    ApplicationState.own(receiver, 'palette-test', false);
    for (let count = 0; count < 2; count += 1) {
        await controller.open.call(receiver);
        controller.close.call(receiver);
    }
    assert.equal(receiver._isOpen, false);
});

test('find showCurrent stops calmly when find is closed while refreshing view', async () => {
    const raw = moduleSource('mode-manager/services/find-in-list-service.js')
        .replace(/const \{ actionDeselectNote \} = await import\([^)]+\);/g, '')
        .replace(/const \{ actionRefreshAndMaybeSelect \} = await import\([^)]+\);/g, '')
        .replace(/^import \{[^}]+\} from '[^']+';\s*/gm, '');
    let resolveRefresh;
    const refreshStarted = new Promise(resolve => { resolveRefresh = resolve; });
    let finishRefresh;
    const refreshDone = new Promise(resolve => { finishRefresh = resolve; });
    class InputEl { value = 'harbor'; focus() {} select() {} }
    const bar = { hidden: true, style: {}, contains: () => false, querySelectorAll: () => [] };
    const input = new InputEl();
    const countEl = { textContent: '', hidden: true };
    const controls = { getBoundingClientRect: () => ({ top: 0, bottom: 40, left: 0, right: 800 }) };
    const probe = { style: {}, getBoundingClientRect: () => ({ right: 800 }), remove() {} };
    const notesContainer = { children: [], querySelectorAll: () => [] };
    const dependencies = {
        ApplicationState,
        stateValuesEqual,
        HTMLInputElement: InputEl,
        HTMLElement: InputEl,
        CONFIG: { CLASSES: { NOTE: 'note', NOTE_CONTENT: 'note-content' }, API: { FILES: { VIEW: '/view' } } },
        NotesAPI: {
            async findInList() {
                return {
                    rootCount: 1,
                    firstRootIndex: 0,
                    endRootIndex: 1,
                    matches: [{ noteId: 'n1', rootId: 'n1', rootIndex: 0, contentCount: 1, previewCount: 0, isUnderFoldedNote: true, fileIds: [] }],
                };
            },
        },
        ModeContext: {
            isEditing: false,
            activeTabId: 'tab-1',
            isUntaggedView: false,
            findRevealNoteId: null,
            setFindRevealNoteId(id) { this.findRevealNoteId = id; },
            getExecutedSearchQuery: () => '',
            getVisibleRootRange: () => ({ topRootId: 'n1' }),
            getLoadedRootIndex: () => 0,
            getRootWindowStart: () => 0,
            addListener() {},
            removeListener() {},
        },
        CommandGate: { ...freeGate(), runWhenFree: (_name, fn) => fn() },
        DIAGRAM_SELECTOR: '.mermaid',
        phraseRangesIn: () => [],
        phraseRangesInNoteText: () => [],
        findPhraseMatches: () => [],
        DELIBERATE_SCROLL_EVENT: 'scroll',
        scrollWindowToYFastAnimated() {},
        clampNumber: v => v,
        getScrollMaxY: () => 0,
        getViewportTopInset: () => 0,
        VIEWPORT_TOP_BUFFER_PX: 10,
        actionDeselectNote: async () => {},
        actionRefreshAndMaybeSelect: async () => {
            resolveRefresh();
            await refreshDone;
        },
        CSS: { escape: s => s, highlights: new Map() },
        document: {
            activeElement: null,
            body: { appendChild() {} },
            createElement: () => probe,
            querySelector: selector => {
                if (selector === '.controls') return controls;
                return null;
            },
            querySelectorAll: () => [],
            getElementById: id => {
                if (id === 'find-in-list-bar') return bar;
                if (id === 'find-in-list-input') return input;
                if (id === 'find-in-list-count') return countEl;
                if (id === 'notes-container') return notesContainer;
                return null;
            },
        },
        window: { scrollY: 0, innerHeight: 800, scrollTo() {}, addEventListener() {}, removeEventListener() {}, cancelAnimationFrame() {}, requestAnimationFrame() { return 1; } },
        requestAnimationFrame: () => 1,
        cancelAnimationFrame() {},
        setTimeout,
        clearTimeout,
        UiScope,
        ScopeAbortedError,
        rethrowUnexpectedError,
        MutationObserver: class { observe() {} disconnect() {} },
        Highlight: class {},
        Range: { START_TO_START: 0 },
    };
    const { openFindBar, moveToMatch, closeFindBar } = new Function(
        ...Object.keys(dependencies),
        `${raw}\nreturn { openFindBar, moveToMatch, closeFindBar };`,
    )(...Object.values(dependencies));

    await openFindBar();
    const pendingMove = moveToMatch('next');
    await refreshStarted;
    // User closes find while showView is refreshing; finishRefresh then resolves showCurrent's await.
    const closing = closeFindBar();
    finishRefresh();
    await Promise.all([pendingMove, closing]);
});

test('wizard chooseMany ignores identical array values and loadVaultCatalog drops answers from an earlier open', async () => {
    const rawWizard = moduleSource('wizard/wizard-modal.js');
    const rawSteps = moduleSource('wizard/new-vault-steps.js');
    let scopeValue = null;
    const ModeContext = {
        pushModal() {},
        removeModal() {},
        initializeModalState(_name, initial) { scopeValue = initial; },
        getModalState() { return scopeValue; },
        updateModalState(_name, updates) {
            const next = { ...scopeValue, ...updates };
            if (stateValuesEqual(scopeValue, next)) {
                throw new Error('Redundant state change: modal.newVaultWizard');
            }
            scopeValue = next;
        },
        removeModalState() { scopeValue = null; },
        modalStack: [],
        topModal: null,
        currentNoteId: null,
        isSearching: false,
        isLoading: false,
    };
    const { BaseModal } = new Function(
        'ApplicationState', 'ModeContext', 'escapeHtml', 'ScopeAbortedError', 'UiScope',
        `${moduleSource('modals/base-modal.js')}\nreturn { BaseModal };`,
    )(ApplicationState, ModeContext, value => String(value), ScopeAbortedError, UiScope);
    const { WizardModal } = new Function(
        'ApplicationState', 'BaseModal', 'escapeHtml', 'showErrorDialog', 'stateValuesEqual',
        `${rawWizard}\nreturn { WizardModal };`,
    )(ApplicationState, BaseModal, value => String(value), async () => {}, stateValuesEqual);

    const noop = async () => {};
    const services = {
        getAiSettings: () => ({ provider: 'openai', thinkingLevel: 'low' }),
        saveAiSettings: noop,
        afterImport: noop,
        announceImport() {},
        showDroppedImport: noop,
        setPassword: noop,
        openPasswordGenerator: noop,
        backUpFirst: noop,
    };
    const modal = new WizardModal('newVaultWizard', 'new-vault-wizard', {
        title: 'Create Vault',
        steps: [{
            key: 'vault', label: 'Vault', title: 'Vault', intro: '', nextLabel: 'Next', isAction: false,
            applies: () => true, render: () => '', wire() {}, onChoice: null, onNext: null,
            missing: () => '', problems: null,
        }],
        commitLabel: 'Create',
        services,
    });
    modal.initialChoices = () => ({ catalogLoaded: false, vaultNames: [] });
    // Bypass DOM manipulation by driving open/close lifecycle + chooseMany directly.
    modal.initializeModalState();
    modal.isOpen = true;
    modal._openGeneration = 1;
    modal.chooseMany({ catalogLoaded: true, vaultNames: ['default'], httpPort: '8000' });
    modal.chooseMany({ catalogLoaded: true, vaultNames: ['default'], httpPort: '8000' });
    modal.isOpen = false;
    modal.removeModalState();

    // Reopen scenario: first catalog fetch resolves after close + second open.
    const responses = [];
    let redraws = 0;
    let showOpenFailureCalls = 0;
    const deps = {
        ApplicationState,
        escapeHtml: v => String(v),
        CONFIG: { API: { AUTH: { NAMESPACES: { LIST: '/list', OPEN: '/open' } } } },
        settleResult,
        AI_KEY_WARNINGS: {},
        AI_PROVIDERS: [{ provider: 'openai', defaultModel: 'gpt-4o' }],
        aiProvider: () => ({}),
        checkAiCredential: noop,
        saveAiCredential: noop,
        PASSWORD_MAX_LENGTH: 128,
        PASSWORD_MIN_LENGTH: 8,
        calculatePasswordLengthProgress: () => ({ meetsMinimumLength: true, remainingCharacterCount: 0 }),
        evaluatePasswordStrength: () => ({ score: 4, label: 'Strong', meetsScoreThreshold: true }),
        loadPasswordStrengthEstimator: noop,
        assertCatalogShape() {},
        assertProfileShape() {},
        parsePort: v => Number(v),
        portOverlapProblems: () => [],
        portProblem: () => '',
        requestVaultApi: () => new Promise((resolve, reject) => responses.push({ resolve, reject })),
        stringifyPort: v => String(v),
        vaultNameProblem: () => '',
        renderNamespaceLoadingTab() {},
        rewriteNamespaceUrlPreservingCurrentHost: u => u,
        showErrorDialogFor: noop,
        showOpenFailure: () => { showOpenFailureCalls += 1; },
        VAULT_WIZARD_STEP: 'wizard',
        withSetupSteps: u => u,
        LOWEST_PORT: 1,
        HIGHEST_PORT: 65535,
        NOTHING_MISSING: '',
        choiceCardsHtml: () => '',
        fillImportPreview: noop,
        importSteps: () => [],
        makeStep: spec => spec,
        runImport: noop,
        runStep: noop,
        toggledSectionHtml: () => '',
        wireToggles() {},
    };
    const { loadVaultCatalog } = new Function(
        ...Object.keys(deps),
        `${rawSteps}\nreturn { loadVaultCatalog };`,
    )(...Object.values(deps));

    modal.initializeModalState();
    modal.isOpen = true;
    modal._openGeneration = 2;
    modal.redrawScreen = () => { redraws += 1; };
    const firstLoad = loadVaultCatalog(modal);
    // Close first opening and immediately reopen before first request completes.
    modal.isOpen = false;
    modal.removeModalState();
    modal.initializeModalState();
    modal.isOpen = true;
    modal._openGeneration = 3;
    const secondLoad = loadVaultCatalog(modal);
    await Promise.resolve();

    responses[1].resolve({ namespaces: [{ namespace: 'default' }], supports_https: false, new_namespace_profile: { port: 8000, https_port: 8443 } });
    await secondLoad;
    responses[0].resolve({ namespaces: [{ namespace: 'default' }], supports_https: false, new_namespace_profile: { port: 8000, https_port: 8443 } });
    await firstLoad;

    assert.equal(redraws, 1, 'stale catalog load from previous opening must not redraw current opening');
    assert.equal(showOpenFailureCalls, 0);
});
