import { ApplicationState, stateValuesEqual } from '../../application-state.js';
import { listChangedDuringRequest, whileMarkedPending } from './infinite-scroll-band-check.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { CommandGate } from './command-gate-service.js';
import { analyzeSearchQueryInput } from './search-syntax-service.js';

const POLL_INTERVAL_MS = 800;
// While the page scrolls the edges are looked at this often, so more notes arrive before the user
// reaches the last one loaded (2026-12-24: the poll alone asked 0.6 to 1.5 s after the edge came near).
const SCROLL_CHECK_MS = 100;

const moduleState = ApplicationState.createFields('infinite-scroll-service', {
    tabPollState: {},

    pollTimer: null,
    scrollCheckTimer: null,
});


const ROOT_PARENT_SENTINELS = new Set(['', 'null', 'undefined', 'none']);

export function selectInfiniteScrollRootTotal(viewContext) {
    if (!viewContext || typeof viewContext !== 'object') {
        throw new Error('selectInfiniteScrollRootTotal requires view context');
    }
    const {
        searchQuery,
        isUntaggedView,
        rootCountTotal,
        searchRootCountTotal,
    } = viewContext;
    if (typeof searchQuery !== 'string') {
        throw new Error('searchQuery must be a string');
    }
    if (typeof isUntaggedView !== 'boolean') {
        throw new Error('isUntaggedView must be a boolean');
    }
    if (!Number.isInteger(rootCountTotal) || rootCountTotal < 0) {
        throw new Error('rootCountTotal must be a non-negative integer');
    }
    if (!Number.isInteger(searchRootCountTotal) || searchRootCountTotal < 0) {
        throw new Error('searchRootCountTotal must be a non-negative integer');
    }
    let isFilteredView = searchQuery.trim().length > 0;
    if (isUntaggedView) {
        isFilteredView = true;
    }
    return isFilteredView ? searchRootCountTotal : rootCountTotal;
}

function getActiveTabState() {
    let tabId = ModeContext.activeTabId;
    if (!tabId) {
        tabId = '0';
    }
    const searchKey = ModeContext.searchQuery;
    const key = `${tabId}::${searchKey}`;
    if (!moduleState.tabPollState[key]) {
        moduleState.tabPollState[key] = {
            pendingFetch: false,
        };
    }
    return moduleState.tabPollState[key];
}

export function startInfiniteScrollMonitor() {
    if (moduleState.pollTimer) {
        return;
    }
    moduleState.pollTimer = setInterval(checkBandEdges, POLL_INTERVAL_MS);
    window.addEventListener('scroll', checkSoonAfterScrolling, { passive: true });
    Logger.logInit('Infinite scroll poller started');
}

function checkSoonAfterScrolling() {
    if (moduleState.scrollCheckTimer !== null) return;
    moduleState.scrollCheckTimer = setTimeout(async () => {
        moduleState.scrollCheckTimer = null;
        await checkBandEdges();
    }, SCROLL_CHECK_MS);
}

// A reset starts a fresh polling episode; unchanged cache observations are not
// setter requests. Replace only the changed per-context snapshot.
export function resetInfiniteScrollState() {
    const current = getActiveTabState();
    const next = { ...current, pendingFetch: false };
    if (!stateValuesEqual(current, next)) {
        const key = `${ModeContext.activeTabId}::${ModeContext.searchQuery}`;
        moduleState.tabPollState[key] = next;
    }
}

// The roots in the window now, for a view request: the server builds the band around them.
// The poll records them too, but skips while a command runs, and typing in find runs one
// after another: the view request after find had loaded a far match's notes told the server
// the window was where it had been, and the band went back there without the match (2026-11-03,
// "Find could not show occurrence 0 of note …: the note is not on the page"). Empty when no
// root is in the window (the page's first view): the request then uses what was recorded.
export function measureVisibleRootRange() {
    const { visible } = collectRootVisibility();
    if (visible.length === 0) {
        return null;
    }
    ModeContext.setVisibleRootRange(visible[0], visible[visible.length - 1]);
    return { topRootId: visible[0], bottomRootId: visible[visible.length - 1] };
}

function collectRootVisibility() {
    // Root notes are direct children of the container; scanning every nested
    // note each tick only to discard children made the poll scale with the
    // whole rendered tree. The parent-id check below still guards roots.
    const rootElements = document.querySelectorAll('#notes-container > .note');
    const viewportHeight = window.innerHeight;
    const visible = [];
    const past = [];

    for (const element of rootElements) {
        const noteId = element.dataset.noteId;
        if (!noteId) continue;

        const rawParent = element.getAttribute('data-parent-id');
        const normalized = (typeof rawParent === 'string' ? rawParent : '').trim().toLowerCase();
        const isRoot = ROOT_PARENT_SENTINELS.has(normalized);
        if (!isRoot) continue;

        const rect = element.getBoundingClientRect();
        if (rect.bottom < 0) {
            past.push(noteId);
        } else if (rect.top <= viewportHeight) {
            visible.push(noteId);
        }
    }

    return { visible, past };
}

async function checkBandEdges() {
    if (document.hidden) return;
    // A command or other background work has the turn: this round is skipped (turns.js).
    if (CommandGate.isTurnTaken()) return;
    if (ModeContext.isLoading) return;

    // An open last quote runs closed (search-syntax-service.js closedText).
    const typedAnalysis = analyzeSearchQueryInput(ModeContext.searchQuery);
    let searchQuery = ModeContext.searchQuery;
    if (typedAnalysis.isComplete) {
        searchQuery = typedAnalysis.closedText;
    }
    const executedSearchQuery = ModeContext.getExecutedSearchQuery();
    if (searchQuery !== executedSearchQuery) {
        // Search context has changed but hasn't been executed yet.
        return;
    }

    const state = getActiveTabState();
    const { visible, past } = collectRootVisibility();
    if (visible.length > 0) {
        ModeContext.setVisibleRootRange(visible[0], visible[visible.length - 1]);
    }
    ModeContext.markRootsAsSeen([...visible, ...past]);
    if (ModeContext.knownRootCount === 0 || visible.length === 0) return;

    // The loaded roots are a band around the viewport. Ask the server to move
    // a band edge once the viewport is within the refetch distance of it and
    // more roots exist beyond that edge.
    const totalRoots = currentTotalRoots();
    // Strictly closer than the server's keep distance, so every request moves an edge.
    const distance = ModeContext.getRootBandRefetchDistance() - 1;
    const needsRootsBelow = ModeContext.isAnchorNearEnd(visible[visible.length - 1], distance)
        && ModeContext.hasRootsBelowWindow(totalRoots);
    const needsRootsAbove = ModeContext.isAnchorNearStart(visible[0], distance)
        && ModeContext.hasRootsAboveWindow();
    if (needsRootsBelow || needsRootsAbove) {
        await CommandGate.runBackground('infiniteScroll.moveBand', () => maybeMoveBand(state, { needsRootsAbove, needsRootsBelow }));
    }
}

function currentTotalRoots() {
    return selectInfiniteScrollRootTotal({
        searchQuery: ModeContext.searchQuery,
        isUntaggedView: ModeContext.isUntaggedView,
        rootCountTotal: ModeContext.rootCountTotal,
        searchRootCountTotal: ModeContext.searchRootCountTotal,
    });
}

// Roots of this view exist after the loaded band.
export function hasRootsBelowLoadedWindow() {
    return ModeContext.hasRootsBelowWindow(currentTotalRoots());
}

async function maybeMoveBand(state, { needsRootsAbove, needsRootsBelow }) {
    if (state.pendingFetch) return;
    await whileMarkedPending(state, () => moveBandOnce({ needsRootsAbove, needsRootsBelow }));
}

// One band request, and the check that the server moved the edge asked for.
async function moveBandOnce({ needsRootsAbove, needsRootsBelow }) {
    const startedAt = performance.now();
    const tabOrder = ModeContext.tabOrder;
    if (!Array.isArray(tabOrder) || tabOrder.length === 0) {
        throw new Error('ModeContext.tabOrder must be a non-empty array');
    }
    const activeIndex = tabOrder.indexOf(ModeContext.activeTabId);
    if (activeIndex === -1) {
        throw new Error(`activeTabId not present in ModeContext.tabOrder: ${ModeContext.activeTabId}`);
    }
    const context = `infiniteScroll tab#${activeIndex + 1}`;
    const startBefore = ModeContext.getRootWindowStart();
    const endBefore = startBefore + ModeContext.knownRootCount;

    const { actionRefreshAndMaybeSelect, isViewRequestInFlight } = await import('../actions/ui-actions.js');
    // While another view request is on its way the poll skips a round: it comes again in
    // POLL_INTERVAL_MS, and its checks below assume its own request ran. Asked in the same
    // task as the call, so no request can start in between.
    if (isViewRequestInFlight()) return;
    // Band shifts add and drop roots at the edges; animating those removals
    // would shrink content above the viewport over several frames.
    const notesBefore = ModeContext.lastUpdateUUID;
    const totalBefore = currentTotalRoots();
    await actionRefreshAndMaybeSelect({ startedAt, context, animateNoteChanges: false, movesBandOnly: true });
    // Notes changed meanwhile (deleted or added here or in another view): the band edges this
    // measured belong to the list before, so the server's answer cannot be checked against them
    // (found 2026-11-15: deleting many notes while scrolled down was a fatal error in Firefox).
    // The next poll measures the new list.
    // So did a change this view never made itself (notes deleted in another tab or by a direct
    // request): the count of roots tells it (GitHub's repeated runs, Firefox, 2026-12-08).
    if (listChangedDuringRequest({ uuidBefore: notesBefore, uuidAfter: ModeContext.lastUpdateUUID, totalBefore, totalAfter: currentTotalRoots() })) return;
    const startAfter = ModeContext.getRootWindowStart();
    const endAfter = startAfter + ModeContext.knownRootCount;
    if (needsRootsAbove && !(startAfter < startBefore) && ModeContext.hasRootsAboveWindow()) {
        throw new Error('Infinite scroll blocked: near the band start but the server loaded no roots above');
    }
    if (needsRootsBelow && !(endAfter > endBefore) && ModeContext.hasRootsBelowWindow(currentTotalRoots())) {
        throw new Error('Infinite scroll blocked: near the band end but the server loaded no roots below');
    }
}
