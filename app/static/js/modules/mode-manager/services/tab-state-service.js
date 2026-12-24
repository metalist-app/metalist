import { ApplicationState } from '../../application-state.js';
import { HttpRequestError } from '../../expected-errors.js';
import { isDebouncedSearchPending } from './search-debounce-service.js';
import { CONFIG } from '../../config.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import { ErrorHandler } from '../../error-handler.js';
import { areScrollAnchorsEqual, computeScrollAnchor } from './scroll-anchor-service.js';
import { CommandGate } from './command-gate-service.js';
import { buildSessionHeaders } from '../../session-auth.js';
import { AuthenticationRequiredError } from '../../client-state-api.js';
import { getReferenceViewsPayload, recordPageTabsFromServer, restoreReferenceNavigation } from './reference-source-navigation-service.js';
import { recordDateFiltersFromServer } from './date-range-filter-service.js';
import { recordFileFiltersFromServer } from './file-filter-service.js';
import { recordTreeShownFromServer } from './virtual-folders-state.js';
import { noticeOwnContextsChange } from './live-changes-service.js';
import { recordSearchLocks } from './edit-lock-service.js';

const HTTP_UNAUTHORIZED = 401;
// The server starts the tab's scroll again with these (tab_state.py, _restart_tab_scroll_locked).
const STARTS_AT_THE_TOP = new Set(['folder', 'sort-mode', 'date-filter', 'file-filter', 'untagged-view']);
// The server makes these a tab of their own, and shows it (context_changes.py).
const MAKES_ITS_TAB = new Set(['new-context', 'open-reference']);
const TAB_STATE_ENDPOINT = CONFIG.API.NOTES.TAB_STATE;
const TAB_STATE_NEW_TAB_ENDPOINT = CONFIG.API.NOTES.TAB_STATE_NEW_TAB;
const TAB_STATE_DELETE_TAB_ENDPOINT = CONFIG.API.NOTES.TAB_STATE_DELETE_TAB;
const TAB_STATE_SEARCH_ENDPOINT = CONFIG.API.NOTES.TAB_STATE_SEARCH;
const TAB_STATE_SHOWN_ENDPOINT = CONFIG.API.NOTES.TAB_STATE_SHOWN;
const TAB_STATE_MOVE_ENDPOINT = CONFIG.API.NOTES.TAB_STATE_MOVE;
const TAB_STATE_SCROLL_ENDPOINT = CONFIG.API.NOTES.TAB_STATE_SCROLL;
const TAB_STATE_REFERENCE_PAGE_ENDPOINT = CONFIG.API.NOTES.TAB_STATE_REFERENCE_PAGE;
const TREE_SHOWN_ENDPOINT = CONFIG.API.VIRTUAL_FOLDERS.TREE_SHOWN;
const SCROLL_POLL_INTERVAL_MS = 1000;
const TAB_STATE_PERSIST_DEBOUNCE_MS = 300;

const moduleState = ApplicationState.createFields('tab-state-service', {
    lastPersistedScrollByTab: Object.create(null),

    scrollListenerAttached: false,
    pendingScrollFrame: null,
    lastScrollY: null,
    pendingTabId: null,
    scrollPollId: null,
    pendingPersistTimeout: null,
    pendingPersistRequest: null,
    // The search typed in each tab and not yet sent, newest only (sendPendingSearches).
    pendingSearchByTab: Object.create(null),
    pendingSearchRequest: null,
    // The tab the server holds as the one this view shows, from its last answer (sendShownTab).
    tabShownOnServer: null,
    // This view's scroll in each tab as the server last took or gave it (sendChangedScrolls).
    scrollSentByTab: Object.create(null),
    // What each reference page of this view shows, as the server last took or gave it
    // (sendChangedReferencePages).
    referencePageSentByTab: Object.create(null),
    // The page's own changes to the tabs (every request but a reading): how many were sent, how
    // many are unanswered, and, while any is, a promise for the moment none is (changeSent).
    changesSent: 0,
    changesUnanswered: 0,
    whenChangesAnswered: null,
    announceChangesAnswered: null,
    // The page's last change to the tabs, answered or on its way (callTabStateApiAt).
    lastChange: Promise.resolve(),
    isScrollPersisting: false,
});


function setTabStateVersionFromServer(version) {
    const normalizedVersion = typeof version === 'number' ? version : 0;
    // The server can echo an unchanged tab-state version for no-op persistence responses.
    if (ModeContext.tabStateVersion !== normalizedVersion) {
        ModeContext.setTabStateVersion(normalizedVersion);
    }
}

export async function initializeTabStateService() {
    const serverState = await fetchTabState();
    ModeContext.hydrateTabState(serverState, { emitUpdate: false });
    restoreReferenceNavigation(serverState);
    setTabStateVersionFromServer(serverState.version);
    recordServerAnswer(serverState);
    // The scroll just loaded is the server's: nothing to send until the page scrolls.
    const loadedTabs = ModeContext.getTabStatePayload().tabs;
    for (const tabId of Object.keys(loadedTabs)) {
        moduleState.scrollSentByTab[tabId] = serializeScroll(loadedTabs[tabId]);
    }
    // So are its reference pages; one the page claims as it loads (a tab of note IDs no view's
    // record names) is not among them, and is sent with the first save.
    for (const tabId of Object.keys(serverState.referenceViews)) {
        moduleState.referencePageSentByTab[tabId] = serializeReferencePage(serverState.referenceViews[tabId]);
    }
    ModeContext.setTabStateUpdateHook(handleTabStateMutation);
    startScrollWatcher();
    startScrollPolling();
    return serverState;
}

// The server owns each tab's search (docs/future-plans/one-writer-refactoring.md, idea 1): the
// page asks for a search by name, one request at a time, and sends no copy of its tabs. Text typed while a request is
// on its way replaces what waits, so the newest is what is sent last.
async function sendPendingSearches() {
    while (moduleState.pendingSearchRequest !== null) {
        await moduleState.pendingSearchRequest;
    }
    const waitingTabIds = Object.keys(moduleState.pendingSearchByTab);
    if (waitingTabIds.length === 0) {
        return;
    }
    const tabId = waitingTabIds[0];
    const searchQuery = moduleState.pendingSearchByTab[tabId];
    delete moduleState.pendingSearchByTab[tabId];
    moduleState.pendingSearchRequest = callTabStateApiAt(TAB_STATE_SEARCH_ENDPOINT, 'POST', { tabId, searchQuery })
        .then(takeServerAnswer)
        .finally(() => {
            moduleState.pendingSearchRequest = null;
        });
    await moduleState.pendingSearchRequest;
    await sendPendingSearches();
}

// The server owns the tab each view shows (docs/future-plans/one-writer-refactoring.md, idea 1):
// the page asks for it by name, and sends no copy of its tabs. It goes as the snapshot writer's own request, so nothing else is sent meanwhile.
// A tab deleted elsewhere a moment ago is answered with the tab the server picked; the page
// hears of it with the contexts (adoptSharedSearchContexts) and asks no more.
async function sendShownTab() {
    moduleState.pendingPersistRequest = callTabStateApiAt(TAB_STATE_SHOWN_ENDPOINT, 'POST', { tabId: ModeContext.activeTabId })
        .then(takeServerAnswer)
        .finally(() => {
            moduleState.pendingPersistRequest = null;
        });
    await moduleState.pendingPersistRequest;
    while (moduleState.pendingPersistRequest !== null) {
        await moduleState.pendingPersistRequest;
    }
}

// The server owns the order of the tabs (docs/future-plans/one-writer-refactoring.md, idea 1): the
// page, having moved a tab in its own list, asks for that move by name, and sends no copy of its tabs, so
// nothing saved before this view heard of another view's move can undo it. It goes as the snapshot writer's own request, like the tab shown. Where the
// server's order then differs from this view's (another view moved or made a tab meanwhile), the
// view hears of it with the contexts (adoptSharedSearchContexts).
export async function moveTabOnServer(tabId, toTabId) {
    while (moduleState.pendingPersistRequest !== null) {
        await moduleState.pendingPersistRequest;
    }
    moduleState.pendingPersistRequest = callTabStateApiAt(TAB_STATE_MOVE_ENDPOINT, 'POST', { tabId, toTabId })
        .then(takeServerAnswer)
        .finally(() => {
            moduleState.pendingPersistRequest = null;
        });
    await moduleState.pendingPersistRequest;
}

function serializeScroll(tab) {
    return JSON.stringify([tab.scrollY, tab.anchorRootId, tab.scrollAnchor]);
}

// This view's scroll in a tab the server does not have yet: what to send, and what to note once it
// is taken. Null when there is none, the tab gone included.
function unsentScroll(tabId) {
    const tabs = ModeContext.getTabStatePayload().tabs;
    if (!Object.hasOwn(tabs, tabId)) return null;
    const scroll = serializeScroll(tabs[tabId]);
    if (moduleState.scrollSentByTab[tabId] === scroll) return null;
    const { scrollY, anchorRootId, scrollAnchor } = tabs[tabId];
    return {
        kind: 'scroll',
        fields: { tabId, scrollY, anchorRootId, scrollAnchor, version: ModeContext.tabStateVersion },
        taken: () => {
            moduleState.scrollSentByTab[tabId] = scroll;
        },
    };
}

// The same for a reference page of this view.
function unsentReferencePage(tabId) {
    const pages = getReferenceViewsPayload();
    if (!Object.hasOwn(pages, tabId)) return null;
    const page = serializeReferencePage(pages[tabId]);
    if (moduleState.referencePageSentByTab[tabId] === page) return null;
    return {
        kind: 'reference-page',
        fields: { tabId, ...pages[tabId] },
        taken: () => {
            moduleState.referencePageSentByTab[tabId] = page;
        },
    };
}

// The server takes this view's scroll in a tab by name (docs/future-plans/one-writer-refactoring.md,
// idea 1): one request for each tab whose scroll changed since the last one sent, and the page's
// copy of the tabs carries no scroll the server takes. Each goes as the snapshot writer's own
// request, so never two at once, and names the version the page holds: a scroll measured before
// the tab's notes changed is not taken. A tab deleted elsewhere a moment ago is answered with
// nothing changed, and not asked again.
async function sendChangedScrolls() {
    for (const tabId of Object.keys(ModeContext.getTabStatePayload().tabs)) {
        while (moduleState.pendingPersistRequest !== null) {
            await moduleState.pendingPersistRequest;
        }
        // Read once nothing is on its way: the tab can be gone, or scrolled further, by now.
        const unsent = unsentScroll(tabId);
        if (unsent === null) {
            continue;
        }
        moduleState.pendingPersistRequest = callTabStateApiAt(TAB_STATE_SCROLL_ENDPOINT, 'POST', unsent.fields)
            .then((state) => {
                takeServerAnswer(state);
                unsent.taken();
            })
            .finally(() => {
                moduleState.pendingPersistRequest = null;
            });
        await moduleState.pendingPersistRequest;
    }
    while (moduleState.pendingPersistRequest !== null) {
        await moduleState.pendingPersistRequest;
    }
}

function forgetClosedReferencePages() {
    const pagesNow = getReferenceViewsPayload();
    for (const tabId of Object.keys(moduleState.referencePageSentByTab)) {
        if (!Object.hasOwn(pagesNow, tabId)) {
            delete moduleState.referencePageSentByTab[tabId];
        }
    }
}

function serializeReferencePage(page) {
    const scope = page.originScope;
    return JSON.stringify([
        page.fromTabId, page.referenceQuery, page.viewKind,
        scope.scopeTabId, scope.searchQuery, scope.sortMode, scope.isUntaggedView,
    ]);
}

// The server takes this view's reference pages by name (docs/future-plans/one-writer-refactoring.md,
// idea 1): one request for each page opened, each page showing something else, and each tab of
// note IDs the page took as one (adoptOrphanReferenceTabs), in the order they were opened, so a
// page is known before one opened from it. A page closed needs none: its tab is deleted by name,
// and another search in it ends it on the server too. Each goes as the snapshot writer's own
// request.
async function sendChangedReferencePages() {
    forgetClosedReferencePages();
    for (const tabId of Object.keys(getReferenceViewsPayload())) {
        while (moduleState.pendingPersistRequest !== null) {
            await moduleState.pendingPersistRequest;
        }
        // Read once nothing is on its way: the page can be closed, or show something else, by now.
        const unsent = unsentReferencePage(tabId);
        if (unsent === null) {
            continue;
        }
        moduleState.pendingPersistRequest = callTabStateApiAt(TAB_STATE_REFERENCE_PAGE_ENDPOINT, 'POST', unsent.fields)
            .then((state) => {
                takeServerAnswer(state);
                unsent.taken();
            })
            .finally(() => {
                moduleState.pendingPersistRequest = null;
            });
        await moduleState.pendingPersistRequest;
    }
    while (moduleState.pendingPersistRequest !== null) {
        await moduleState.pendingPersistRequest;
    }
}

// Everything the page keeps of its place in the tabs, sent to the server by name: the searches
// typed, the tab shown, the scroll in each tab and the reference pages. No copy of the tabs is
// sent: nothing is left for one to carry (docs/future-plans/one-writer-refactoring.md, idea 1).
export async function persistTabStateSnapshot() {
    // Searches go first, by name: every caller that saves before it reads the tabs again or
    // changes them finds the server holding what was typed. With none waiting, the copy is
    // sent without a pause, as before.
    if (moduleState.pendingSearchRequest !== null || Object.keys(moduleState.pendingSearchByTab).length > 0) {
        await sendPendingSearches();
    }
    // Tab actions and scroll polling share one snapshot writer. Read the
    // current payload only after the preceding response has updated its version.
    while (moduleState.pendingPersistRequest !== null) {
        await moduleState.pendingPersistRequest;
    }
    if (ModeContext.activeTabId !== moduleState.tabShownOnServer) {
        await sendShownTab();
    }
    await sendChangedScrolls();
    await sendChangedReferencePages();
}

function handleTabStateMutation(event) {
    if (!event || typeof event !== 'object') {
        throw new Error('tab-state mutation hook requires event object');
    }
    const reason = event.reason;
    if (reason !== 'searchQuery') {
        return;
    }
    const tabId = event.payload.activeTabId;
    const searchQuery = event.payload.tabs[tabId].searchQuery;
    // The same text can wait already: typed, replaced by the server's, and typed again.
    if (moduleState.pendingSearchByTab[tabId] !== searchQuery) {
        moduleState.pendingSearchByTab[tabId] = searchQuery;
    }
    scheduleTabStatePersist();
}

function scheduleTabStatePersist() {
    if (moduleState.pendingPersistTimeout !== null) {
        window.clearTimeout(moduleState.pendingPersistTimeout);
    }
    moduleState.pendingPersistTimeout = window.setTimeout(() => {
        moduleState.pendingPersistTimeout = null;
        // The two timers can expire in the same turn. Give a complete input its
        // view request first. Incomplete input still gets its own durable save.
        if (isDebouncedSearchPending()) {
            scheduleTabStatePersist();
            return;
        }
        // In a turn of its own, after a command still running: its answer is taken between
        // commands, never in the middle of one that is applying its own.
        void CommandGate.queueBackground('tabs.save', persistTabStateSnapshot);
    }, TAB_STATE_PERSIST_DEBOUNCE_MS);
}

function takeServerAnswer(state) {
    if (!state || typeof state !== 'object') {
        throw new Error('tab-state response missing payload');
    }
    setTabStateVersionFromServer(state.version);
    recordServerAnswer(state);
}

// Every answer carries the tabs' date range and Files filters, Untagged views and whether the
// folder tree shows, which only the server changes, and the tab it holds as shown here.
function recordServerAnswer(state) {
    recordDateFiltersFromServer(state);
    recordFileFiltersFromServer(state);
    recordTreeShownFromServer(state);
    ModeContext.recordUntaggedViewsFromServer(state);
    recordPageTabsFromServer(state);
    // Searches other views are typing (multi-view step 4).
    recordSearchLocks(state.searchLocks);
    if (moduleState.tabShownOnServer !== state.activeTabId) {
        moduleState.tabShownOnServer = state.activeTabId;
    }
}

// The server changed searches itself (Rename tag renamed a tag in them, rename_tag.py): the tabs take
// its state, and later snapshots are read at its version.
export async function reloadTabStateFromServer() {
    return takeTabState(await fetchTabStateNotOvertaken());
}

/**
 * As reloadTabStateFromServer, for a reading that may change the tab shown: it is taken only with
 * no notes.view request in flight. The server records each view response as its tab's warm view,
 * so one must land in the tab it was asked for; a request started while the tabs were read (the
 * infinite scroll, a poll) came back after the tab changed and had nowhere to go (GitHub's
 * reference-views run in Firefox, 2026-11-22). The request lands first, then the tabs are read
 * again, since that reading may be old by then. Nothing waits on the reading meanwhile: holding
 * view requests back instead made a refresh wait on the server past its limit.
 */
export async function reloadTabStateOnceViewRequestsLand(letViewRequestLand) {
    if (typeof letViewRequestLand !== 'function') {
        throw new Error('reloadTabStateOnceViewRequestsLand requires how to let a view request land');
    }
    let serverState = await fetchTabStateNotOvertaken();
    // letViewRequestLand() answers true when it had one to wait for (ui-actions.js).
    while (await letViewRequestLand()) {
        serverState = await fetchTabStateNotOvertaken();
    }
    return takeTabState(serverState);
}

function takeTabState(serverState) {
    // The view keeps its place when the tab shown stays; a page the server closed (its notes
    // deleted) gives way to its search, which brings its own.
    const keepsActiveTab = serverState.activeTabId === ModeContext.activeTabId;
    ModeContext.hydrateTabState(serverState, { preserveActiveRootTracking: keepsActiveTab });
    setTabStateVersionFromServer(serverState.version);
    recordServerAnswer(serverState);
    return serverState;
}

async function fetchTabState() {
    return await callTabStateApi('GET', null);
}

// The page takes the server's answers in order (docs/future-plans/one-writer-refactoring.md, idea
// 1; interaction principle 2: only the user's action changes the screen). A reading of the tabs is
// overtaken when a change of the page's own was sent while it was fetched, or when the page took a
// newer answer meanwhile: it may hold the tabs as they were before, and taking it would put the
// screen back (found 2026-11-15, the tab-switching suite: Untagged turned on while the tabs were
// read went off again). It is not taken; the tabs are read again once the page's changes are
// answered, so what another view changed still arrives. An older version alone is no sign: a
// restored backup's is, and nothing here is newer than it.
async function fetchTabStateNotOvertaken() {
    while (moduleState.whenChangesAnswered !== null) {
        await moduleState.whenChangesAnswered;
    }
    const changesSentBefore = moduleState.changesSent;
    const versionBefore = ModeContext.tabStateVersion;
    const serverState = await fetchTabState();
    const sentAChange = moduleState.changesSent !== changesSentBefore;
    const tookANewerAnswer = ModeContext.tabStateVersion > versionBefore
        && serverState.version < ModeContext.tabStateVersion;
    if (sentAChange || tookANewerAnswer) {
        return await fetchTabStateNotOvertaken();
    }
    return serverState;
}

function changeSent() {
    moduleState.changesSent += 1;
    moduleState.changesUnanswered += 1;
    if (moduleState.whenChangesAnswered === null) {
        moduleState.whenChangesAnswered = new Promise(resolve => {
            moduleState.announceChangesAnswered = resolve;
        });
    }
}

function changeAnswered() {
    moduleState.changesUnanswered -= 1;
    if (moduleState.changesUnanswered > 0) {
        return;
    }
    const announce = moduleState.announceChangesAnswered;
    // A settled combined request contains the rendered notes. The queue only
    // needs its tail until the last writer finishes.
    moduleState.lastChange = Promise.resolve();
    moduleState.whenChangesAnswered = null;
    moduleState.announceChangesAnswered = null;
    announce();
}

async function callTabStateApi(method, body) {
    if (typeof body === 'undefined') {
        throw new Error('callTabStateApi requires body (use null)');
    }
    return await callTabStateApiAt(TAB_STATE_ENDPOINT, method, body);
}

async function callTabStateApiAt(endpoint, method, body) {
    if (typeof body === 'undefined') {
        throw new Error('callTabStateApiAt requires body (use null)');
    }
    if (typeof endpoint !== 'string' || endpoint.length === 0) {
        throw new Error('tab-state endpoint must be a non-empty string');
    }
    if (method === 'GET') {
        return await requestTabState(endpoint, method, body);
    }
    return await queueTabChange(() => requestTabState(endpoint, method, body));
}

// The same ordered writer owns the tab change even when notes.view carries it.
// Consume only this exact input. Typing while it loads leaves a newer entry pending.
export async function fetchSearchView(tabId, searchInput, load) {
    while (moduleState.pendingSearchRequest !== null) {
        await moduleState.pendingSearchRequest;
    }
    if (typeof searchInput !== 'string' || moduleState.pendingSearchByTab[tabId] !== searchInput) {
        return await load(null);
    }
    delete moduleState.pendingSearchByTab[tabId];
    if (moduleState.pendingPersistTimeout !== null && Object.keys(moduleState.pendingSearchByTab).length === 0) {
        window.clearTimeout(moduleState.pendingPersistTimeout);
        moduleState.pendingPersistTimeout = null;
    }
    const request = queueTabChange(async () => {
        const response = await loadSearchOnce(searchInput, load);
        const state = response.tabState;
        takeServerAnswer(state);
        noteScrollSaved(state, tabId);
        return response;
    });
    moduleState.pendingSearchRequest = request.finally(() => {
        moduleState.pendingSearchRequest = null;
    });
    return await moduleState.pendingSearchRequest;
}

// The scroll in a tab as an answer just gave it: nothing to send until the page scrolls there.
function noteScrollSaved(state, tabId) {
    if (!Object.hasOwn(state.tabs, tabId)) return;
    const saved = serializeScroll(state.tabs[tabId]);
    if (moduleState.scrollSentByTab[tabId] !== saved) moduleState.scrollSentByTab[tabId] = saved;
    // The first viewport measurement sets a bottom root even at Y=0.
    // Only an actual scroll since the acknowledged jump needs a poll write.
    const y = state.tabs[tabId].scrollY;
    if (moduleState.lastPersistedScrollByTab[tabId] !== y) moduleState.lastPersistedScrollByTab[tabId] = y;
}

/**
 * The list after `changes` to the search contexts, in one request (context_changes.py;
 * docs/design/differential-view-protocol.md, "Search contexts and their view in one request").
 * Each change is { kind, fields }. What persistTabStateSnapshot would send first goes first in
 * the same request: each search typed, the tab shown, the scroll in each tab and each reference
 * page the server does not have yet.
 *
 * load(searchInput, contextChanges) asks for the view; contextChanges null only reads it.
 * searchInput: a search typed in tabId that this view runs from the top, or null.
 * Answers the view with `tabState`, already taken here except for the tabs themselves, which the
 * caller takes (ModeContext.hydrateTabState). With no `snapshot`, the context is gone, or
 * (`isAnswerLost`) all was applied and the view is still to be read.
 */
export async function fetchContextsView(tabId, { changes, searchInput, load }) {
    if (!Array.isArray(changes) || typeof load !== 'function' || (searchInput !== null && typeof searchInput !== 'string')) {
        throw new Error('fetchContextsView requires its changes, the search typed or null, and how to load the view');
    }
    while (moduleState.pendingSearchRequest !== null || moduleState.pendingPersistRequest !== null) {
        await Promise.allSettled([moduleState.pendingSearchRequest, moduleState.pendingPersistRequest]);
    }
    const request = queueTabChange(async () => {
        const typed = searchInput !== null && moduleState.pendingSearchByTab[tabId] === searchInput ? searchInput : null;
        if (typed !== null) delete moduleState.pendingSearchByTab[tabId];
        const unsent = takeUnsentChanges();
        const sent = [...unsent, ...changes].map(({ kind, fields }) => ({ kind, fields }));
        let isAnswered = false;
        const response = await load(typed, sent.length > 0 ? sent : null).then((answer) => {
            isAnswered = true;
            return answer;
        }).finally(() => {
            if (!isAnswered) keepSearchesUnsent([...unsent, { kind: 'search', fields: { tabId, searchQuery: typed } }]);
        });
        // Nothing was left to tell the server: only the view was read.
        if (sent.length === 0) return response;
        if (response.alreadyApplied === true) {
            const tabState = await fetchTabState();
            takeServerAnswer(tabState);
            return { tabState, isAnswerLost: true };
        }
        noticeOwnContextsChange(response.tabState.searchContextsRevision);
        takeServerAnswer(response.tabState);
        for (const { taken } of unsent) taken();
        if (typed !== null) noteScrollSaved(response.tabState, tabId);
        for (const { kind, fields } of changes) {
            if (STARTS_AT_THE_TOP.has(kind)) noteScrollSaved(response.tabState, fields.tabId);
            if (MAKES_ITS_TAB.has(kind)) noteTabMade(response.tabState);
        }
        return { ...response, tabState: withSearchesTypedMeanwhile(response.tabState) };
    });
    // The writer of the tabs' place waits for this one, as for its own (persistTabStateSnapshot).
    moduleState.pendingPersistRequest = request.finally(() => {
        moduleState.pendingPersistRequest = null;
    });
    return await moduleState.pendingPersistRequest;
}

// Typed in a tab and refused, or never answered: they go with the next request, unless newer text
// waits by now.
function keepSearchesUnsent(changes) {
    for (const { kind, fields } of changes) {
        if (kind !== 'search' || fields.searchQuery === null) continue;
        if (Object.hasOwn(moduleState.pendingSearchByTab, fields.tabId)) continue;
        moduleState.pendingSearchByTab[fields.tabId] = fields.searchQuery;
    }
}

// The tab the server just made and shows: its scroll and, on a reference page, what it shows are
// the server's own.
function noteTabMade(state) {
    const tabId = state.activeTabId;
    noteScrollSaved(state, tabId);
    if (Object.hasOwn(state.referenceViews, tabId)) {
        moduleState.referencePageSentByTab[tabId] = serializeReferencePage(state.referenceViews[tabId]);
    }
}

// The answer's tabs, with the search typed in one since the request left: every earlier one went
// with it. Taken as they are, they would put the search back under what was typed.
function withSearchesTypedMeanwhile(state) {
    const tabs = { ...state.tabs };
    for (const [tabId, searchQuery] of Object.entries(moduleState.pendingSearchByTab)) {
        if (Object.hasOwn(tabs, tabId)) tabs[tabId] = { ...tabs[tabId], searchQuery };
    }
    return { ...state, tabs };
}

// What the server was not told of yet, in the order persistTabStateSnapshot sends it: nothing is
// left for that to send.
function takeUnsentChanges() {
    if (moduleState.pendingPersistTimeout !== null) {
        window.clearTimeout(moduleState.pendingPersistTimeout);
        moduleState.pendingPersistTimeout = null;
    }
    const unsent = [];
    for (const tabId of Object.keys(moduleState.pendingSearchByTab)) {
        const searchQuery = moduleState.pendingSearchByTab[tabId];
        delete moduleState.pendingSearchByTab[tabId];
        unsent.push({ kind: 'search', fields: { tabId, searchQuery }, taken: () => {} });
    }
    if (ModeContext.activeTabId !== moduleState.tabShownOnServer) {
        // The answer names the tab shown (recordServerAnswer).
        unsent.push({ kind: 'shown', fields: { tabId: ModeContext.activeTabId }, taken: () => {} });
    }
    forgetClosedReferencePages();
    const places = [
        ...Object.keys(ModeContext.getTabStatePayload().tabs).map(unsentScroll),
        ...Object.keys(getReferenceViewsPayload()).map(unsentReferencePage),
    ].filter(change => change !== null);
    return [...unsent, ...places];
}

async function loadSearchOnce(searchInput, load) {
    const response = await load(searchInput);
    if (response.alreadyApplied === true) {
        // The write succeeded but its answer was lost. Read both again without
        // replaying the search over a newer change from another view.
        const tabState = await fetchTabState();
        const view = await load(null);
        return { ...view, tabState };
    }
    noticeOwnContextsChange(response.tabState.searchContextsRevision);
    return response;
}

function queueTabChange(send) {
    // Answered or failed, the change is no longer on its way (fetchTabStateNotOvertaken).
    // The page's own changes go one at a time: each is sent once the one before is answered,
    // failed or not, so the server's answers come back in the order it made them and none is
    // taken after a newer one (docs/future-plans/one-writer-refactoring.md, idea 4: a typed
    // search answered late turned off the Untagged view chosen meanwhile). With none on its
    // way it is sent at once.
    const isOnlyChange = moduleState.changesUnanswered === 0;
    changeSent();
    let sent = null;
    if (isOnlyChange) {
        sent = send();
    } else {
        sent = Promise.allSettled([moduleState.lastChange]).then(send);
    }
    const answer = sent.finally(changeAnswered);
    moduleState.lastChange = answer;
    return answer;
}

async function requestTabState(endpoint, method, body) {
    const response = await fetch(endpoint, {
        method,
        headers: buildSessionHeaders(true),
        body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
        ErrorHandler.handleApiError(null, response);
        // The session ended: handleApiError has shown the login screen.
        if (response.status === HTTP_UNAUTHORIZED) {
            throw new AuthenticationRequiredError(`tab-state ${method}: the session has ended`);
        }
        throw new HttpRequestError(`tab-state ${method} failed with status ${response.status}`);
    }
    const state = await response.json();
    // A change of this view's own to the shared contexts is not taken again (multi-view step 3),
    // and this browser's other tabs take it now.
    noticeOwnContextsChange(state.searchContextsRevision);
    return state;
}

/**
 * A new tab after copyFromTabId: with copiesView a duplicate of everything it shows (search,
 * sort, date range, Files filter, folder, Untagged view), without it a blank one.
 */
// isPage: a reference page, this view's own (multi-view editing step 2): no other view lists it.
export async function createTabOnServer(copyFromTabId, copiesView, isPage) {
    if (typeof copyFromTabId !== 'string' || copyFromTabId.length === 0) {
        throw new Error('copyFromTabId must be a non-empty string');
    }
    if (typeof copiesView !== 'boolean' || typeof isPage !== 'boolean') {
        throw new Error('createTabOnServer requires copiesView and isPage booleans');
    }
    const response = await callTabStateApiAt(TAB_STATE_NEW_TAB_ENDPOINT, 'POST', {
        copyFromTabId,
        copiesView,
        isPage,
        clientId: ModeContext.clientId,
    });
    takeServerAnswer(response);
    return response;
}

export async function deleteTabOnServer(tabId) {
    if (typeof tabId !== 'string' || tabId.length === 0) {
        throw new Error('tabId must be a non-empty string');
    }
    const response = await callTabStateApiAt(TAB_STATE_DELETE_TAB_ENDPOINT, 'POST', { tabId });
    takeServerAnswer(response);
    return response;
}

/** The folders tab: the tree shown or hidden, no search context changed. The tab state answered. */
export async function setTreeShownOnServer(isShown) {
    if (typeof isShown !== 'boolean') {
        throw new Error('setTreeShownOnServer requires whether the tree shows');
    }
    const response = await callTabStateApiAt(TREE_SHOWN_ENDPOINT, 'POST', { isShown });
    takeServerAnswer(response);
    return response;
}

function startScrollWatcher() {
    if (moduleState.scrollListenerAttached) {
        return;
    }
    moduleState.lastScrollY = getCurrentScrollY();
    window.addEventListener('scroll', handleScrollEvent, { passive: true });
    moduleState.scrollListenerAttached = true;
}

function handleScrollEvent() {
    if (ModeContext.shouldIgnoreScrollEvents()) {
        return;
    }
    if (ModeContext.isLoading) {
        return;
    }
    if (moduleState.pendingScrollFrame !== null) {
        return;
    }
    const sourceTabId = ModeContext.activeTabId;
    moduleState.pendingTabId = sourceTabId;
    moduleState.pendingScrollFrame = window.requestAnimationFrame(() => {
        moduleState.pendingScrollFrame = null;
        const current = getCurrentScrollY();
        if (current !== moduleState.lastScrollY) {
            moduleState.lastScrollY = current;
            const effectiveTabId = moduleState.pendingTabId === null ? ModeContext.activeTabId : moduleState.pendingTabId;  // shockharness: ignore[DEF002] reason="null means no tab switch is pending"
            // A programmatic restore can update ModeContext before the browser scroll event lands.
            if (ModeContext.getTabScrollPosition(effectiveTabId) !== current) {
                ModeContext.updateTabScroll(effectiveTabId, current, { emit: true });
            }
        }
        moduleState.pendingTabId = null;
    });
}

function startScrollPolling() {
    if (moduleState.scrollPollId !== null) {
        return;
    }
    moduleState.scrollPollId = window.setInterval(pollPersistScroll, SCROLL_POLL_INTERVAL_MS);
}

async function pollPersistScroll() {
    if (moduleState.isScrollPersisting || isDebouncedSearchPending()) {
        return;
    }
    if (document.hidden) {
        return;
    }
    if (CommandGate.isTurnTaken()) {
        return;
    }
    if (ModeContext.shouldIgnoreScrollEvents()) {
        return;
    }
    if (ModeContext.isLoading) {
        return;
    }
    moduleState.isScrollPersisting = true;
    // The session can end while a save is in flight (it expired, a backup
    // restore or a password change ended it): the login screen already shows,
    // and the last moment's scroll is not saved. Every other failure surfaces.
    await CommandGate.runBackground('scroll.save', persistCurrentScroll).catch((error) => { // shockharness: ignore[EXC002] reason="a session that ended is shown as the login screen; the last moment's scroll is dropped on purpose"
        if (!(error instanceof AuthenticationRequiredError)) {
            throw error;
        }
    }).finally(() => {
        moduleState.isScrollPersisting = false;
    });
}

async function persistCurrentScroll() {
    const tabId = ModeContext.activeTabId;
    const current = getCurrentScrollY();
    const previous = moduleState.lastPersistedScrollByTab[tabId];
    if (typeof previous === 'number' && previous === current) {
        return;
    }
    // Scroll polling can hit the same Y after another scroll listener already stored it.
    if (ModeContext.getTabScrollPosition(tabId) !== current) {
        ModeContext.updateActiveTabScroll(current);
    }
    const nextScrollAnchor = computeScrollAnchor({ anchorBias: 'auto' });
    // Polling can run when the view has no root notes, so computed and stored anchors are both null.
    if (!areScrollAnchorsEqual(ModeContext.getTabScrollAnchor(tabId), nextScrollAnchor)) {
        ModeContext.updateActiveTabScrollAnchor(nextScrollAnchor);
    }
    await persistTabStateSnapshot();
    moduleState.lastPersistedScrollByTab[tabId] = current;
}

function getCurrentScrollY() {
    return Math.max(0, Math.round(window.scrollY));
}

