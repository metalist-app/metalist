import { ApplicationState } from '../../application-state.js';
import { NotesAPI } from '../../api-client.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import { getLimitNoteCreditsPerSearchContext } from './search-suggestion-windows-service.js';


const moduleState = ApplicationState.createFields('search-interaction-service', {
    stateByTabId: Object.create(null),

    activeContext: null,
});


// Whether the rendered tab/query differs from the context credited last.
function isNewContext(previous, tabId, query) {
    if (previous === null) return true;
    if (previous.tabId !== tabId) return true;
    return previous.query !== query;
}

function getActiveTabId() {
    const tabId = ModeContext.activeTabId;
    if (typeof tabId !== 'string' || tabId.length === 0) {
        throw new Error('ModeContext.activeTabId must be a non-empty string');
    }
    return tabId;
}

function getExecutedQuery() {
    const query = ModeContext.getExecutedSearchQuery();
    if (typeof query !== 'string') {
        throw new Error('ModeContext.getExecutedSearchQuery() must return a string');
    }
    return query;
}

export function primeActiveSearchInteractionState() {
    const tabId = getActiveTabId();
    const query = getExecutedQuery();
    // A rendered context is observed before each interaction; only entering a
    // different tab/query starts a new crediting episode.
    const previous = moduleState.activeContext;
    const enteredContext = isNewContext(previous, tabId, query);
    if (enteredContext) {
        moduleState.activeContext = { tabId, query };
    }
    if (!Object.prototype.hasOwnProperty.call(moduleState.stateByTabId, tabId)) {
        moduleState.stateByTabId[tabId] = {
            query,
            creditedNoteIds: new Set(),
            pendingNoteIds: new Set(),
        };
        return;
    }
    const state = moduleState.stateByTabId[tabId];
    // Returning to an untouched tab already has the empty record needed for
    // the new episode. Only a changed query or existing credits need a reset.
    const hasInteractions = state.creditedNoteIds.size + state.pendingNoteIds.size > 0;
    if (state.query !== query || (enteredContext && hasInteractions)) {
        moduleState.stateByTabId[tabId] = {
            query,
            creditedNoteIds: new Set(),
            pendingNoteIds: new Set(),
        };
    }
}

export async function recordNoteInteractionIfNew(noteId, interactionType) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('recordNoteInteractionIfNew requires noteId');
    }
    if (typeof interactionType !== 'string' || interactionType.length === 0) {
        throw new Error('recordNoteInteractionIfNew requires interactionType');
    }
    const result = await withNoteInteractionCredit(noteId, async eligible => {
        if (!eligible) return { credited: false };
        return NotesAPI.recordNoteInteraction(noteId, interactionType);
    });
    return result.credited;
}

// The view still needs its answer when the note was already counted. Hold the
// original search episode across the wait, even if another tab is now active.
export async function withNoteInteractionCredit(noteId, send) {
    primeActiveSearchInteractionState();
    const state = moduleState.stateByTabId[getActiveTabId()];
    if (getLimitNoteCreditsPerSearchContext()
        && (state.creditedNoteIds.has(noteId) || state.pendingNoteIds.has(noteId))) {
        return send(false);
    }
    state.pendingNoteIds.add(noteId);
    return (async () => {
        const response = await send(true);
        if (!response || typeof response !== 'object') {
            throw new Error('Note interaction response missing');
        }
        // A retry can confirm commit without returning the original credit
        // decision. Reserve the attempt only in the originating episode.
        if (response.alreadyApplied === true) {
            state.creditedNoteIds.add(noteId);
            return response;
        }
        if (typeof response.credited !== 'boolean') {
            throw new Error('Note interaction response requires credited boolean');
        }
        if (response.credited && !state.creditedNoteIds.has(noteId)) state.creditedNoteIds.add(noteId);
        return response;
    })().finally(() => state.pendingNoteIds.delete(noteId));
}

// A new note sent with the view that opens it. Opening it is its edit credit in this search, and
// its id comes only with the answer, so it is counted as credited then.
export async function withNewNoteCredit(send) {
    primeActiveSearchInteractionState();
    const state = moduleState.stateByTabId[getActiveTabId()];
    const answer = await send(true);
    // Confirmed without its original reply: no id came back.
    if (answer.alreadyApplied === true) return answer;
    if (typeof answer.id !== 'string' || answer.id === '' || typeof answer.credited !== 'boolean') {
        throw new Error('A new note\'s answer requires its id and whether it was credited');
    }
    if (answer.credited && !state.creditedNoteIds.has(answer.id)) state.creditedNoteIds.add(answer.id);
    return answer;
}

const STRUCTURAL_CHANGE_STATUSES = Object.freeze(['moved', 'noop']);

// A move, indent or outdent sent with its view (docs/design/differential-view-protocol.md, "A
// change and its view in one request"). `send(recordInteraction)` answers the server's reply. The
// server credits only a note that moved, so one that stayed where it was can still earn its credit.
export async function withStructuralChangeCredit(noteId, send) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('withStructuralChangeCredit requires noteId');
    }
    const answer = await withNoteInteractionCredit(noteId, send);
    // Confirmed without its original reply: no status came back.
    if (answer.alreadyApplied === true) return answer;
    if (!STRUCTURAL_CHANGE_STATUSES.includes(answer.status)) {
        throw new Error(`Unknown structural change status: ${answer.status}`);
    }
    if (answer.status === 'noop' && answer.credited) {
        throw new Error('A note that did not move was credited');
    }
    return answer;
}

export function resetNoteInteractionStateForTests() {
    for (const tabId of Object.keys(moduleState.stateByTabId)) {
        delete moduleState.stateByTabId[tabId];
    }
    // Test fixture teardown is explicitly safe before the first interaction.
    if (moduleState.activeContext !== null) moduleState.activeContext = null;
}
