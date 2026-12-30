import { findListNoteElement, isEditingInWindow, markNoteEditedInWindow, noticeListRefreshedWhileEditingInWindow } from '../../editing-surface.js';

import { ApplicationState } from '../../application-state.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { NotesAPI } from '../../api-client.js';
import { fetchContextsView, fetchSearchView } from '../services/tab-state-service.js';
import { editedNoteTextBeforeRefresh, recordTextEditorKeptThroughRefresh } from './content-actions.js';
import { DOMUtils } from '../../dom-utils.js';
import { CONFIG } from '../../config.js';
import { replaceHeldList } from '../services/tab-dom-cache-service.js';
import { applyDifferentialView } from '../services/differential-view-service.js';
import { clearTagBar, syncTagBar } from '../services/tag-bar-service.js';
import { initializeEditSessionCollapseStateFromNoteElement } from '../services/edit-session-collapse-service.js';
import { clearEditingStateForHiddenFilteredNote } from '../services/filtered-refresh-selection-service.js';
import { attachEditorSurface, detachEditorSurface } from '../../editor-toolbar.js';
import { rebuildFileSizePills } from '../services/file-size-pill-service.js';
import { rebuildRootDateSeparators } from '../services/root-date-separator-service.js';
import { updateRootSortIndicator } from '../services/root-sort-indicator-service.js';
import { updateDateRangeIndicator } from '../services/date-range-filter-service.js';
import { updateFileFilterIndicator } from '../services/file-filter-service.js';
import { updateVirtualFolders } from '../services/virtual-folders-service.js';
import { updateUntaggedViewIndicator } from '../services/untagged-view-indicator-service.js';
import { updateReferenceSourceIndicator } from '../services/reference-source-navigation-service.js';
import { hasRootsBelowLoadedWindow, measureVisibleRootRange, resetInfiniteScrollState } from '../services/infinite-scroll-service.js';
import {
    captureEditingFocus, captureViewportRoot, holdViewportRoot, placeCaretAtClickAnchor, restoreEditingFocus,
} from '../services/viewport-hold-service.js';
import { MS_PER_SECOND } from '../../time-units.js';
import { setSearchHighlightPhrases } from '../services/search-highlight-service.js';
import { recordNotesShown } from '../services/live-changes-service.js';
import { ChangeAlreadyApplied } from '../../expected-errors.js';
import { askOtherTabsToCheckNow } from '../../views-in-this-browser.js';
import { CommandGate } from '../services/command-gate-service.js';
import { recordEditedRootMovedElsewhere, recordLockedRoots, recordRefusal, takeOverRefusedEdit } from '../services/edit-lock-service.js';

const PERF_LOG_MS_DECIMALS = 2;
// waitForViewRequestIdle fails loudly once a notes.view request has blocked this long.
const VIEW_REQUEST_IDLE_TIMEOUT_SECONDS = 5;
const VIEW_REQUEST_IDLE_TIMEOUT_MS = VIEW_REQUEST_IDLE_TIMEOUT_SECONDS * MS_PER_SECOND;
const VIEW_REQUEST_IDLE_POLL_MS = 25;

// Before the first view: nothing seen yet.
const NOT_YET_SEEN = -1;
const moduleState = ApplicationState.createFields('ui-actions', {
    viewRequestInFlight: false,
    // The note this view last told its browser's other tabs it edits ('' for none).
    editedNoteToldOthers: '',
    // The server's count of when reference pages last closed with their deleted notes, as this
    // page last took its tabs; NOT_YET_SEEN until the first view.
    pagesClosedAtVersion: NOT_YET_SEEN,
});

/**
 * Whether the server closed reference pages whose notes were all deleted since the last view
 * (tab_state.close_pages_whose_notes_are_gone): each view carries when it last did. If so the tabs
 * are taken again, so `foo > bar` reads `foo` and a closed page shown gives way to its search
 * (2026-11-14). A server that doesn't say (one older than this page's code: an upgrade under way,
 * or MetaList not restarted yet) closes nothing that this page needs to hear about.
 */
function hasNewlyClosedReferencePages(snapshot) {
    if (!('pagesClosedAtVersion' in snapshot)) {
        return false;
    }
    const closedAt = snapshot.pagesClosedAtVersion;
    if (!Number.isInteger(closedAt) || closedAt < 0) {
        throw new Error('notes.view pagesClosedAtVersion must be a non-negative integer');
    }
    const seenBefore = moduleState.pagesClosedAtVersion;
    if (seenBefore === closedAt) {
        return false;
    }
    moduleState.pagesClosedAtVersion = closedAt;
    // The first view, or a server started again: the tabs it loaded are already the server's.
    return seenBefore !== NOT_YET_SEEN && closedAt > seenBefore;
}

// Another view took the root this view was entering edit mode in, a moment before (multi-view
// step 4): the server answered it for viewing; once this refresh is done, edit mode ends here
// without saving (nothing was typed yet), and the root is taken back and edited again, as a click
// in a root edited elsewhere does.
function noticeRefusedEdit(refusal) {
    if (refusal === null || typeof refusal !== 'object') {
        throw new Error('notes.view editLockRefused must be an object');
    }
    if (!Object.hasOwn(refusal, 'lockedWhere')) {
        return;
    }
    void CommandGate.runWhenFree('editLock.refused', async () => {
        if (!ModeContext.isEditing) {
            recordRefusal(refusal.rootId, refusal.lockedWhere);
            return;
        }
        const noteId = ModeContext.currentNoteId;
        const { actionEditTakenOverNote, actionExitEditingWithoutSavingOrRefreshing } = await import('./selection-actions.js');
        await actionExitEditingWithoutSavingOrRefreshing();
        await actionRefreshAndMaybeSelect({ context: 'edit-lock-refused' });
        takeOverRefusedEdit(refusal.rootId, refusal.lockedWhere,
            () => actionEditTakenOverNote(noteId, { initialCaretVisibility: 'visible' }));
    });
}

// The note this view edits went to the server with this view request: when it changed, this
// browser's other tabs show its root's pencil now, not at their next status check.
function tellOtherTabsWhatIsEdited(noteId) {
    let editedNoteId = '';
    if (typeof noteId === 'string') editedNoteId = noteId;
    if (moduleState.editedNoteToldOthers === editedNoteId) return;
    moduleState.editedNoteToldOthers = editedNoteId;
    askOtherTabsToCheckNow();
}

function noticeClosedReferencePages(snapshot) {
    if (!hasNewlyClosedReferencePages(snapshot)) {
        return;
    }
    // After this view is applied: taking the tabs waits for view requests in flight.
    // In a turn of its own, which is never skipped: the tabs must follow the server.
    void import('../events/keyboard-events.js').then((keyboardEvents) => CommandGate.queueBackground(
        'referencePages.closedByServer', () => keyboardEvents.adoptClosedReferencePages(),
    ));
}


function updateSearchResultsCount(snapshot, tabId) {
    if (!snapshot || typeof snapshot !== 'object') {
        throw new Error('updateSearchResultsCount requires snapshot object');
    }

    const el = document.getElementById('search-results-count');
    if (!el) {
        throw new Error('search-results-count element missing from DOM');
    }

    const rootCountTotal = snapshot.rootCountTotal;
    if (!Number.isInteger(rootCountTotal) || rootCountTotal < 0) {
        throw new Error('snapshot.rootCountTotal must be a non-negative integer');
    }

    const searchRootCountTotal = snapshot.searchRootCountTotal;
    if (!Number.isInteger(searchRootCountTotal) || searchRootCountTotal < 0) {
        throw new Error('snapshot.searchRootCountTotal must be a non-negative integer');
    }

    const searchQuery = snapshot.searchQuery;
    if (searchQuery === null) {
        throw new Error('snapshot.searchQuery must be a string (empty when not searching)');
    }
    if (typeof searchQuery !== 'string') {
        throw new Error('snapshot.searchQuery must be a string');
    }

    const hasUntaggedView = snapshot.isUntaggedView === true;
    const isSearching = searchQuery.trim().length > 0;
    const total = isSearching || hasUntaggedView ? searchRootCountTotal : rootCountTotal;
    el.textContent = total.toLocaleString('en-US');
}

// Resolves once no notes.view request is in flight, i.e. its response has been
// applied. Anything that changes the active tab must await this first.
export async function waitForViewRequestIdle() {
    const waitStartedAt = performance.now();
    while (moduleState.viewRequestInFlight) {
        const waitedMs = performance.now() - waitStartedAt;
        if (waitedMs > VIEW_REQUEST_IDLE_TIMEOUT_MS) {
            throw new Error(`notes.view blocked >${VIEW_REQUEST_IDLE_TIMEOUT_SECONDS}s waiting for in-flight request`);
        }
        await new Promise((resolve) => {
            window.setTimeout(resolve, VIEW_REQUEST_IDLE_POLL_MS);
        });
    }
}

// Lets a view request in flight land (its response applied); true when there was one to wait for.
export async function letViewRequestLand() {
    if (!moduleState.viewRequestInFlight) return false;
    await waitForViewRequestIdle();
    return true;
}

// Whether a view request is on its way. Only the infinite-scroll poll asks: it repeats every
// POLL_INTERVAL_MS, so it skips a round rather than wait.
export function isViewRequestInFlight() {
    return moduleState.viewRequestInFlight;
}

// What a change does between its answer and the drawing of the list that came with it (`answered`,
// `onApplied`). It cannot start another editing pass: the list, asked for in this one, would be
// thrown away as another edit's, and the page would go on comparing with the list from before
// (Make Bigger, 2026-12-24: the ⌘Z after it changed nothing on screen). `receiveAnswer` can.
export function runBeforeListIsDrawn(step) {
    const passId = ModeContext.editPassId;
    step();
    if (ModeContext.editPassId !== passId) {
        throw new Error('A new editing pass started before the list of its change was drawn: start it in receiveAnswer');
    }
}

// Sends an action's changes in order (docs/design/differential-view-protocol.md, "Changes and their
// view in one request") and tells each what it answered (its `answered`), before the list is drawn.
// `load(changes)` sends them. Answers `outcomes` (null when what they answered is lost) with the
// view, or with alreadyApplied when the view is still to be read.
async function sendChanges(tabId, changes, load) {
    let unsent = changes;
    let outcomes = [];
    while (true) {
        const [sent] = await Promise.allSettled([load(unsent)]);
        let answer = sent.value;
        const isAnswerLost = sent.status === 'rejected';
        if (isAnswerLost) {
            // A lost answer may have advanced the server's diff base. Only the
            // requesting tab needs a bootstrap. Keep its scroll anchor.
            ModeContext.resetTabDiffCache(tabId, { preserveRootAnchor: true });
            if (!(sent.reason instanceof ChangeAlreadyApplied)) throw sent.reason;
            askOtherTabsToCheckNow();
            answer = sent.reason.answer;
            if (answer === null) return { alreadyApplied: true, outcomes: null };
        }
        for (const [index, outcome] of answer.outcomes.entries()) {
            const change = unsent[index];
            if (change.answered) runBeforeListIsDrawn(() => change.answered(outcome));
        }
        outcomes = [...outcomes, ...answer.outcomes];
        if (answer.refusedAt === undefined) return { ...answer, outcomes, alreadyApplied: isAnswerLost };
        // One was refused after others that stand. Sent first, it is refused as at its own route:
        // the user is told why, or the root another view edits is taken over (api-client.js).
        unsent = unsent.slice(answer.refusedAt);
    }
}

// The view to read after changes whose own view was lost: the same the server would have built
// with them (note_changes.py, _view_after).
function viewAfter(asked, outcomes, editsAnsweredNote) {
    const view = { ...asked };
    if (outcomes === null) return view;
    for (const outcome of outcomes) {
        if (outcome.endsEditing === true) view.noteId = null;
        if (typeof outcome.shownRootId === 'string' && outcome.shownRootId !== '') {
            view.range = { topRootId: outcome.shownRootId, bottomRootId: outcome.shownRootId };
        }
        if (editsAnsweredNote && typeof outcome.id === 'string') view.noteId = outcome.id;
    }
    return view;
}

// `send(sendView)` is the caller's: it calls sendView(changes) and answers what came back. `load(
// request, view)` asks the server; request null only reads the list.
async function requestChangesView(tabId, { send, asked, editsAnsweredNote, load }) {
    const answer = await send(async changes => {
        if (changes.length === 0) return { ...await load(null, asked), outcomes: [] };
        return sendChanges(tabId, changes, unsent => load({ changes: unsent, editsAnsweredNote }, asked));
    });
    if (answer.alreadyApplied !== true) return answer;
    // The callers have finished what the changes did before this read, which can itself fail. The
    // changes are never sent again to recover the missing view.
    const view = await load(null, viewAfter(asked, answer.outcomes, editsAnsweredNote));
    return { ...view, outcomes: answer.outcomes };
}

export async function actionRefreshAndMaybeSelect(options) {
    if (options === null || typeof options !== 'object') {
        throw new Error('actionRefreshAndMaybeSelect requires options object');
    }
    // Every list refresh runs in a turn (turns.js): asked for in none, it takes one, and so never
    // runs beside a command or other background work that started meanwhile.
    if (!CommandGate.isTurnTaken()) {
        let asker = 'refresh';
        if (typeof options.context === 'string' && options.context !== '') asker = options.context;
        CommandGate.noteRefreshOutsideTurns(asker);
        return CommandGate.queueBackground(`refresh.${asker}`, () => actionRefreshAndMaybeSelect(options));
    }
    Logger.logAction('refresh_and_maybe_select', { 
        noteId: ModeContext.currentNoteId,
        isEditing: ModeContext.isEditing
    });

    if (Object.prototype.hasOwnProperty.call(options, 'requireExecution')) {
        throw new Error('requireExecution is gone: every refresh waits for a request in flight, then runs');
    }
    const resetViewCacheBeforeFetch = options.resetViewCacheBeforeFetch === true;
    const scrollToTopAfterRender = options.scrollToTopAfterRender === true;
    const startAtListEnd = options.startAtListEnd === true;
    if (startAtListEnd && (scrollToTopAfterRender || options.startAtListTop === true)) {
        throw new Error('actionRefreshAndMaybeSelect cannot start at both ends of the list');
    }
    // A caller that knows which note the user is looking at (e.g. the note
    // just left in edit mode) holds that note instead of the top visible root.
    let viewportHold = null;
    // What stays still, decided when the answer lands rather than when it is asked for: a scroll
    // made while it was fetched is the user's and stays (live-changes-service.js; found
    // 2026-11-15, the page jumped back to where it was when the refresh asked).
    let captureHoldWhenApplied = null;
    if (Object.prototype.hasOwnProperty.call(options, 'captureViewportHold')) {
        captureHoldWhenApplied = options.captureViewportHold;
        if (typeof captureHoldWhenApplied !== 'function' || Object.prototype.hasOwnProperty.call(options, 'viewportHold')) {
            throw new Error('actionRefreshAndMaybeSelect captureViewportHold must be a function, given instead of viewportHold');
        }
        if (scrollToTopAfterRender || startAtListEnd) {
            throw new Error('actionRefreshAndMaybeSelect cannot both hold a note and jump to an end of the list');
        }
    }
    if (Object.prototype.hasOwnProperty.call(options, 'viewportHold')) {
        viewportHold = options.viewportHold;
        if (viewportHold === null || typeof viewportHold !== 'object') {
            throw new Error('actionRefreshAndMaybeSelect viewportHold must be a viewport hold reference');
        }
        if (scrollToTopAfterRender || startAtListEnd) {
            throw new Error('actionRefreshAndMaybeSelect cannot both hold a note and jump to an end of the list');
        }
    }
    // A click that entered edit mode: the caret goes where the user clicked.
    let clickAnchor = null;
    if (Object.prototype.hasOwnProperty.call(options, 'clickAnchor')) {
        clickAnchor = options.clickAnchor;
        if (clickAnchor === null || typeof clickAnchor !== 'object' || clickAnchor !== viewportHold) {
            throw new Error('actionRefreshAndMaybeSelect clickAnchor must also be the viewportHold');
        }
    }
    const animateNoteChanges = options.animateNoteChanges !== false;
    // The edited note's focus and caret (its text's or its tag bar's) stay where
    // they are, instead of the caret going to the note's start or end.
    const keepEditingFocus = options.keepEditingFocus === true;
    // A refresh no one here asked for (a change made in another view) moves no focus: when the
    // edited note does not hold it (a floating note, the search box), it stays where it is. Taking
    // it back sent the typing that followed into the edited note (2026-11-15).
    const leaveFocusElsewhere = options.leaveFocusElsewhere === true;
    if (leaveFocusElsewhere && !keepEditingFocus) {
        throw new Error('actionRefreshAndMaybeSelect leaveFocusElsewhere needs keepEditingFocus');
    }
    // What asked for this view, for logs: the caller's name for it, or a refresh.
    let requestContext = 'refresh';
    if (options.context !== undefined) {
        if (typeof options.context !== 'string' || options.context === '') {
            throw new Error('A view request context must be a non-empty string');
        }
        requestContext = options.context;
    }

    // A refresh asked for while another view request is in flight waits its turn, then runs:
    // that request was built from the state before the caller's change, and callers use what
    // this one returns (docs/ui/state-handling.md, "Refreshes in flight"). Dropping it crashed
    // switching notes and left deleted notes on screen (2026-10-26).
    while (moduleState.viewRequestInFlight) {
        await waitForViewRequestIdle();
    }

    // Read only now: what went first may have changed the tab shown or left edit mode, and a
    // request for the tab as it was came back to another ("arrived after the active tab changed").
    let noteId = null;
    if (ModeContext.isEditing) {
        noteId = ModeContext.currentNoteId;
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('Invariant violation: ModeContext.isEditing is true but currentNoteId is missing');
        }
    }
    let requestPassId = ModeContext.editPassId;
    // A change of the search contexts can name another tab, and another search in it (contextChange).
    let requestTabId = ModeContext.activeTabId;
    let requestSearchQuery = ModeContext.getExecutedSearchQuery(requestTabId);
    if (typeof requestSearchQuery !== 'string') {
        throw new Error('ModeContext.getExecutedSearchQuery() must return a string');
    }

    if (resetViewCacheBeforeFetch) {
        ModeContext.resetTabDiffCache(requestTabId, { preserveRootAnchor: false });
        resetInfiniteScrollState();
    }

    moduleState.viewRequestInFlight = true;
    return await (async () => {
        const requestStartedAt = performance.now();
        const visibleRootRange = resolveVisibleRootRange(options, requestTabId);
        const timing = Number.isFinite(options.searchStartedAt) ? { start: options.searchStartedAt } : null;
        // The note the view edits: the one edited now, or the one it opens or leaves for (null).
        const asked = { noteId, range: visibleRootRange };
        if (options.viewEditingNoteId !== undefined) asked.noteId = options.viewEditingNoteId;
        const load = (searchInput, request, view) => NotesAPI.fetchView(view.noteId, requestSearchQuery, requestTabId,
            view.range, startAtListEnd, timing, searchInput, request);
        let viewResponse;
        if (options.change) {
            viewResponse = await requestChangesView(requestTabId, {
                send: options.change, asked, editsAnsweredNote: options.editsAnsweredNote === true,
                load: (request, view) => load(null, request, view),
            });
            // Nothing to undo, paste or unformat: the list stays as it is.
            if (viewResponse.snapshot === undefined) return null;
        } else if (options.contextChange) {
            // The contexts first, as the server now has them; then their list, below.
            const { changes, startsAfresh, receive } = options.contextChange;
            viewResponse = await fetchContextsView(requestTabId, {
                changes, searchInput: options.searchKind === 'input' ? options.searchInput : null,
                load: (input, contextChanges) => load(input, contextChanges === null ? null : { contextChanges, startsAfresh }, asked),
            });
            if (viewResponse.tabState !== undefined) receive(viewResponse.tabState);
            requestTabId = ModeContext.activeTabId;
            requestSearchQuery = ModeContext.getExecutedSearchQuery(requestTabId);
            if (viewResponse.isAnswerLost === true) {
                viewResponse = await load(null, null, { ...asked, range: resolveVisibleRootRange(options, requestTabId) });
            }
            // Another view deleted the context a moment ago: this view hears of it with the contexts.
            if (viewResponse.snapshot === undefined) return null;
        } else if (options.searchKind === 'input' && ModeContext.getTabNoteHashCount(requestTabId) === 0) {
            viewResponse = await fetchSearchView(requestTabId, options.searchInput, input => load(input, null, asked));
        } else {
            viewResponse = await load(null, null, asked);
        }
        if (!viewResponse || typeof viewResponse.snapshot !== 'object') {
            throw new Error('notes.view response missing snapshot payload');
        }
        // The server has already recorded this response as the tab's warm view,
        // so it must be applied. Tab changes wait for in-flight view requests.
        if (ModeContext.activeTabId !== requestTabId) {
            throw new Error(
                `notes.view response for tab ${requestTabId} arrived after the active tab changed to ${ModeContext.activeTabId}`,
            );
        }
        const { snapshot } = viewResponse;
        // Never draw a reply over another edit, even when the same note was
        // reopened. The server has advanced its diff base, so ask in full next.
        if (requestPassId !== ModeContext.editPassId || noteId !== ModeContext.currentNoteId) {
            ModeContext.resetTabDiffCache(requestTabId, { preserveRootAnchor: true });
            return null;
        }
        // The next search must start from a full snapshot if this one is
        // superseded. The server already advanced its diff base.
        if (options.stillRequested && !options.stillRequested()) {
            ModeContext.resetTabDiffCache(requestTabId, { preserveRootAnchor: false });
            return null;
        }
        // The answer can end editing or move it to another note, in its own editing pass
        // (selection-actions.js, history-actions.js). Refused when the note being left holds text
        // the server does not have: this view was built without it.
        if (options.receiveAnswer) {
            if (!options.receiveAnswer(viewResponse.outcomes)) {
                ModeContext.resetTabDiffCache(requestTabId, { preserveRootAnchor: true });
                return null;
            }
            noteId = ModeContext.isEditing ? ModeContext.currentNoteId : null;
            requestPassId = ModeContext.editPassId;
        }
        const previouslyShown = recordNotesShown(snapshot.notesRevision);
        recordEditedRootMovedElsewhere(snapshot.editedRootMovedElsewhere);
        noticeClosedReferencePages(snapshot);
        ModeContext.setRootWindow(requestTabId, snapshot.rootWindowStart, snapshot.rootBandMargin);
        setSearchHighlightPhrases(snapshot.searchHighlightPhrases);
        const hasDiffOps = Array.isArray(snapshot.diffOps);
        const previousHashes = ModeContext.getNoteHashPayload();
        if (!hasDiffOps) {
            ModeContext.syncNoteHashesFromSnapshot(snapshot);
            if (!Array.isArray(snapshot.structure)) {
                throw new Error('notes.view snapshot missing structure array');
            }
        } else if (Array.isArray(snapshot.rootIds)) {
            ModeContext.syncRootIds(snapshot.rootIds);
        }

        updateSearchResultsCount(snapshot, requestTabId);
        updateRootSortIndicator(snapshot);
        updateDateRangeIndicator();
        updateFileFilterIndicator();
        // A fold, or a move among the same siblings, changes no folder totals
        // (keepsFolderTotals). A concurrent change, a recovery snapshot, or tags saved in the
        // same request still need the tree refreshed.
        const keepsFolderTotals = Boolean(options.change) && options.keepsFolderTotals === true
            && Array.isArray(viewResponse.outcomes) && !viewResponse.outcomes.some(({ kind }) => kind === 'save');
        // Nor does loading more of the same list (infinite-scroll-service.js).
        const showsSameNotes = options.movesBandOnly === true && snapshot.notesRevision === previouslyShown;
        if (!showsSameNotes && (!keepsFolderTotals || viewResponse.beforeChangeRevision !== previouslyShown)) {
            void updateVirtualFolders();
        }
        updateUntaggedViewIndicator(snapshot);
        const previousRootCountTotals = ModeContext.getRootCountTotals(requestTabId);
        // Incremental notes.view refreshes can return the same totals when only note content changed.
        if (
            previousRootCountTotals.rootCountTotal !== snapshot.rootCountTotal
            || previousRootCountTotals.searchRootCountTotal !== snapshot.searchRootCountTotal
        ) {
            ModeContext.setRootCountTotals(snapshot.rootCountTotal, snapshot.searchRootCountTotal, requestTabId);
        }
        const updatedNotesCount = snapshot.notes && typeof snapshot.notes === 'object'
            ? Object.keys(snapshot.notes).length
            : 0;
        const roundtripMs = performance.now() - requestStartedAt;
        if (CONFIG.DEBUG.LOG_API_CALLS) {
            console.log(' [PERF] notes.view roundtrip:', {
                ms: Number(roundtripMs.toFixed(PERF_LOG_MS_DECIMALS))
            });
        }

        if (CONFIG.DEBUG.LOG_API_CALLS) {
            console.log(' [SNAPSHOT] notes.view summary:', {
                treeHash: snapshot.treeHash,
                structureCount: Array.isArray(snapshot.structure) ? snapshot.structure.length : 0,
                notesCount: snapshot.notes && typeof snapshot.notes === 'object' ? Object.keys(snapshot.notes).length : 0,
                locksCount: snapshot.locks && typeof snapshot.locks === 'object' ? Object.keys(snapshot.locks).length : 0,
                editingNoteId: snapshot.editingNoteId
            });
        }

        const renderStartedAt = performance.now();
        // An empty diff can still describe a populated view. Only the actual
        // root list confirms that a user search has no results.
        const fadeToEmpty = (options.searchKind === 'input' || options.searchKind === 'cold')
            && Array.isArray(snapshot.rootIds) && snapshot.rootIds.length === 0;
        replaceHeldList(fadeToEmpty);
        // Roots entering or leaving the band above the viewport must not move
        // what the user is reading. A render that ends at the top needs no hold.
        let viewportRoot = null;
        if (viewportHold !== null) {
            viewportRoot = viewportHold;
        } else if (captureHoldWhenApplied !== null) {
            viewportRoot = captureHoldWhenApplied();
        } else if (!scrollToTopAfterRender && !startAtListEnd) {
            viewportRoot = captureViewportRoot();
        }
        let editingFocus = null;
        let isFocusElsewhere = false;
        // A note edited in a floating window: the list draws it as a note edited elsewhere and
        // leaves the editing to the window (floating-note-editing.js).
        const editsInWindow = noteId !== null && isEditingInWindow();
        if (keepEditingFocus && noteId !== null && ModeContext.isEditing && !editsInWindow) {
            const editedNote = findListNoteElement(noteId);
            if (editedNote instanceof HTMLElement) {
                editingFocus = captureEditingFocus(editedNote);
                isFocusElsewhere = leaveFocusElsewhere && !editedNote.contains(document.activeElement);
            }
        }
        // From here to the return nothing waits, so no text reaches the editor in between.
        const editedTextBefore = editedNoteTextBeforeRefresh(noteId);
        const diffResult = applyDifferentialView(snapshot, { previousHashes, animateNoteChanges });
        const notesContainer = diffResult.notesContainer;
        if (!notesContainer) {
            throw new Error('Notes container not found after diff application');
        }
        const previousSavedTags = ModeContext.savedEditorTags;
        if (snapshot.editingNoteRevision === undefined) {
            throw new Error('notes.view answer missing editingNoteRevision');
        }
        if (snapshot.editingNoteRevision !== null && diffResult.editingNoteElement !== null
            && ModeContext.hasNoteHash(snapshot.editingNoteId)) {
            ModeContext.receiveEditorView(snapshot.editingNoteId, requestPassId,
                snapshot.editingNoteRevision, snapshot.editingNoteTags, diffResult.renderedEditingNote);
        }
        // A source view's chip shows its note's first line, read from the render.
        updateReferenceSourceIndicator();
        rebuildRootDateSeparators(snapshot);
        rebuildFileSizePills(snapshot);
        // The roots other views edit show their markers (multi-view step 4).
        recordLockedRoots(snapshot.lockedRoots);
        noticeRefusedEdit(snapshot.editLockRefused);
        tellOtherTabsWhatIsEdited(noteId);
        holdViewportRoot(viewportRoot);

        // Removal animations retain DOM nodes after the diff removes their view membership.
        const editingNoteElement = noteId && ModeContext.hasNoteHash(noteId) && !editsInWindow
            ? findListNoteElement(noteId)
            : null;
        markNoteEditedInWindow(snapshot.windowEditingNoteId);
        if (!editsInWindow) {
            syncTagBar(editingNoteElement, ModeContext.savedEditorTags, previousSavedTags);
        }

        // If this is initial page load, fade in the entire app
        if (ModeContext.isInitialPageLoad) {
            const appContainer = document.getElementById('app');
            if (appContainer) {
                appContainer.classList.add('loaded');
            }
            ModeContext.markInitialPageLoadComplete();
        }

        let contentHtml = null;
        let result = null;

        if (editsInWindow) {
            // The window's editor holds the note; its text is what the editing caller compares.
            result = DOMUtils.getNoteContentHTML(DOMUtils.getNoteById(noteId));
            // A note added or moved there: the window draws its notes again (floating-note-editing.js).
            noticeListRefreshedWhileEditingInWindow();
        } else if (noteId) {
            const noteElement = editingNoteElement;
            if (!noteElement) {
                Logger.logAction('refresh_hidden_filtered_editing_note', {
                    noteId,
                    searchQuery: requestSearchQuery,
                    tabId: requestTabId,
                });
                clearEditingStateForHiddenFilteredNote({
                    modeContext: ModeContext,
                    detachEditorSurfaceFn: detachEditorSurface,
                    clearTagBarFn: clearTagBar,
                });
                return null;
            }
            contentHtml = DOMUtils.getNoteContentHTML(noteElement);
            const noteContentElement = DOMUtils.getNoteContent(noteElement);

            if (ModeContext.isEditing) {
                initializeEditSessionCollapseStateFromNoteElement(noteElement);
                DOMUtils.setNoteEditable(noteElement, true);
                syncTagBar(noteElement, ModeContext.savedEditorTags);

                if (ModeContext.isCaretHidden) {
                    DOMUtils.hideCaret(noteElement);
                } else {
                    DOMUtils.revealCaret(noteElement);
                }

                if (clickAnchor !== null && clickAnchor.noteId === noteId) {
                    placeCaretAtClickAnchor(noteElement, clickAnchor);
                } else if (isFocusElsewhere) {
                    // Focus stays where the user put it (see leaveFocusElsewhere).
                } else if (editingFocus !== null) {
                    restoreEditingFocus(noteElement, editingFocus);
                } else if (CONFIG.EDITOR.DEFAULT_CURSOR_POSITION === 'START') {
                    DOMUtils.focusNoteEdge(noteElement, 'start');
                } else {
                    DOMUtils.focusNoteEdge(noteElement, 'end');
                }

                attachEditorSurface(noteId, noteContentElement);
            } else {
                detachEditorSurface();
                clearTagBar();
            }

            result = contentHtml;
        } else {
            detachEditorSurface();
            clearTagBar();
            result = null;
        }

        const renderEndedAt = performance.now();
        const renderMs = renderEndedAt - renderStartedAt;
        const context = requestContext;

        const vdom_ops = Number.isInteger(diffResult.vdomOperations) ? diffResult.vdomOperations : 0;

        if (typeof options.expectedUpdatedNotesMax === 'number' && updatedNotesCount > options.expectedUpdatedNotesMax) {
            throw new Error(
                `Invariant violation: expected <=${options.expectedUpdatedNotesMax} updated notes but got ${updatedNotesCount} (context=${context})`
            );
        }
        if (typeof options.expectedVdomOpsMax === 'number' && vdom_ops > options.expectedVdomOpsMax) {
            throw new Error(
                `Invariant violation: expected <=${options.expectedVdomOpsMax} vdom ops but got ${vdom_ops} (context=${context})`
            );
        }

        if (options.startedAt) {  // otherwise called by background polling or palette actions
            console.log(' [PERF] notes.view render:', {
                ms: Number(renderMs.toFixed(PERF_LOG_MS_DECIMALS))
            });
        }

        recordTextEditorKeptThroughRefresh(editedTextBefore, result);

        if (startAtListEnd) {
            scrollWindowToListBottom();
        }
        if (scrollToTopAfterRender) {
            window.scrollTo(0, 0);
            // Callers can request top scroll while the active tab is already at top.
            if (ModeContext.getTabScrollPosition(ModeContext.activeTabId) !== 0) {
                ModeContext.updateActiveTabScroll(0);
            }
        }

        if (timing !== null) measureSearchPaint(timing, renderStartedAt, options.searchKind);
        return result;
    })().finally(() => {
        moduleState.viewRequestInFlight = false;
    });
}

// One local, content-free performance entry per path. The second frame bounds the
// first paint opportunity after the synchronous DOM update, not physical display time.
function measureSearchPaint(timing, rendering, kind) {
    if (document.hidden) return;
    const applied = performance.now();
    requestAnimationFrame(() => requestAnimationFrame(() => {
        if (document.hidden) return;
        const end = performance.now();
        const name = `metalist.search.${kind}`;
        performance.clearMeasures(name);
        performance.measure(name, { start: timing.start, end, detail: {
            beforeFetchMs: timing.fetchStart - timing.start,
            toHeadersMs: timing.headers - timing.fetchStart,
            bodyAndDecodeMs: timing.decoded - timing.headers,
            prepareMs: rendering - timing.decoded,
            applyMs: applied - rendering,
            nextPaintMs: end - applied,
        } });
    }));
}

// Roots the browser can see; the server builds the band of loaded roots
// around them. The page's first view has no live viewport yet, so it opens
// the band at the tab's saved anchor root; resets (search, sort, jump to
// top) send no roots and start at the first root.
function resolveVisibleRootRange(options, tabId) {
    // A fold updates the existing trees. Near a window edge, reporting the
    // viewport here would also animate dozens of unrelated roots leaving.
    // The scroll poll moves the edges without animations after this command.
    const keepWindow = options.keepRootWindow === true && ModeContext.getTabNoteHashCount(tabId) > 0;
    if (keepWindow || options.startAtListTop === true || options.startAtListEnd === true) {
        return { topRootId: null, bottomRootId: null };
    }
    if (typeof options.visibleRootAnchorId === 'string' && options.visibleRootAnchorId.length > 0) {
        return { topRootId: options.visibleRootAnchorId, bottomRootId: options.visibleRootAnchorId };
    }
    // Where the window is as the request is made, not where the poll last saw it.
    const measured = measureVisibleRootRange();
    if (measured !== null) {
        return measured;
    }
    const live = ModeContext.getVisibleRootRange();
    if (live.topRootId !== null || live.bottomRootId !== null) {
        return live;
    }
    if (ModeContext.isInitialPageLoad) {
        const savedAnchorRootId = ModeContext.getTabOpeningRootId(tabId);
        if (typeof savedAnchorRootId === 'string' && savedAnchorRootId.length > 0) {
            return { topRootId: savedAnchorRootId, bottomRootId: savedAnchorRootId };
        }
    }
    return { topRootId: null, bottomRootId: null };
}

// Returns to the first root. With roots unloaded above the band, scrolling to
// pixel 0 would only reach the band start, so the tab's view is rebuilt from
// the first root instead.
// The bottom of the page: the last note's bottom at the bottom of the window.
function scrollWindowToListBottom() {
    const bottomY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo(0, bottomY);
    if (ModeContext.getTabScrollPosition(ModeContext.activeTabId) !== window.scrollY) {
        ModeContext.updateActiveTabScroll(window.scrollY);
    }
}

// Goes to the last root. With roots unloaded below the band, the tab's view is
// rebuilt from the band that ends at the last root instead of scrolling
// through everything in between.
export async function actionJumpToListBottom(context) {
    if (!hasRootsBelowLoadedWindow()) {
        return false;
    }
    ModeContext.resetTabDiffCache(ModeContext.activeTabId, { preserveRootAnchor: false });
    await actionRefreshAndMaybeSelect({ context, startAtListEnd: true });
    return true;
}

export async function actionJumpToListTop(context) {
    if (!ModeContext.hasRootsAboveWindow()) {
        return false;
    }
    ModeContext.resetTabDiffCache(ModeContext.activeTabId, { preserveRootAnchor: false });
    await actionRefreshAndMaybeSelect({
        context, startAtListTop: true, scrollToTopAfterRender: true,
    });
    return true;
}
