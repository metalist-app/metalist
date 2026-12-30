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

// The note a change makes: its id comes only with the answer, so nothing is reserved for it.
export const NOTE_MADE_BEFORE = '';

function requireInteraction(noteId, interactionType) {
    if (typeof noteId !== 'string') {
        throw new Error('Search credit requires noteId');
    }
    if (typeof interactionType !== 'string' || interactionType.length === 0) {
        throw new Error('Search credit requires interactionType');
    }
}

function isCountedAlready(state, noteId) {
    return getLimitNoteCreditsPerSearchContext()
        && (state.creditedNoteIds.has(noteId) || state.pendingNoteIds.has(noteId));
}

function receiveCredit(state, noteId, credited) {
    if (typeof credited !== 'boolean') {
        throw new Error('Note interaction response requires credited boolean');
    }
    if (credited && !state.creditedNoteIds.has(noteId)) state.creditedNoteIds.add(noteId);
}

export async function recordNoteInteractionIfNew(noteId, interactionType) {
    requireInteraction(noteId, interactionType);
    if (noteId === NOTE_MADE_BEFORE) throw new Error('recordNoteInteractionIfNew requires noteId');
    primeActiveSearchInteractionState();
    // The search credited is the one shown now, even if another tab is active when the answer comes.
    const state = moduleState.stateByTabId[getActiveTabId()];
    if (isCountedAlready(state, noteId)) return false;
    state.pendingNoteIds.add(noteId);
    return (async () => {
        const response = await NotesAPI.recordNoteInteraction(noteId, interactionType);
        if (!response || typeof response !== 'object') {
            throw new Error('Note interaction response missing');
        }
        receiveCredit(state, noteId, response.credited);
        return response.credited;
    })().finally(() => state.pendingNoteIds.delete(noteId));
}

// Search credit sent with the change that earns it (docs/design/differential-view-protocol.md,
// "Changes and their view in one request"): `sendWith(changes)` gets the credit in a list, empty
// when the note was counted already in this search, puts it after its own change and sends them.
// The server credits a move, indent or outdent only when the note moved, so one that stayed can
// still earn it. noteId NOTE_MADE_BEFORE: the note the change before it makes. Answers its answer.
export async function withCredit(noteId, interactionType, sendWith) {
    requireInteraction(noteId, interactionType);
    primeActiveSearchInteractionState();
    const state = moduleState.stateByTabId[getActiveTabId()];
    const isKnown = noteId !== NOTE_MADE_BEFORE;
    if (isKnown && isCountedAlready(state, noteId)) return sendWith([]);
    if (isKnown) state.pendingNoteIds.add(noteId);
    const credit = {
        ...NotesAPI.creditChange(noteId, interactionType),
        answered(outcome) {
            // A move that moved nothing answers without the note.
            if (outcome.credited === false) return;
            receiveCredit(state, outcome.noteId, outcome.credited);
        },
    };
    return (async () => {
        const answer = await sendWith([credit]);
        // Applied, but what it answered is lost: count the note, so it is not credited twice.
        if (answer.outcomes === null && isKnown && !state.creditedNoteIds.has(noteId)) state.creditedNoteIds.add(noteId);
        return answer;
    })().finally(() => {
        if (isKnown) state.pendingNoteIds.delete(noteId);
    });
}

export function resetNoteInteractionStateForTests() {
    for (const tabId of Object.keys(moduleState.stateByTabId)) {
        delete moduleState.stateByTabId[tabId];
    }
    // Test fixture teardown is explicitly safe before the first interaction.
    if (moduleState.activeContext !== null) moduleState.activeContext = null;
}
