import { ApplicationState } from '../application-state.js';
import { rethrowUnexpectedError, HttpRequestError, withAuthRefusalContext } from '../expected-errors.js';
import { isNetworkTransportError } from '../api-failure-classification-service.js';
import { signInGeneration } from '../excalidraw/excalidraw-editor-state.js';
import { CONFIG } from '../config.js';
import { buildSessionHeaders } from '../session-auth.js';
import { parseAiChatNdjsonBuffer } from './ai-chat-panel-service.js';
import { validateAiThinkingLevel } from './ai-thinking-level-service.js';
import { isAiProvider } from './ai-providers.js';
import { askOtherTabsToCheckNow } from '../views-in-this-browser.js';

// Each LLM history entry is an [input, output] pair.
const HISTORY_PAIR_LENGTH = 2;

export class AiApiError extends HttpRequestError {
    constructor(message) {
        super(message);
        this.name = 'AiApiError';
    }
}

// A request that lost its connection, in words the chat shows. `cause` is the browser's own failure:
// where no message of the chat's says it, the page treats it as any lost connection, not as a
// defect (error-overlay.js, isLostRequest).
export class AiUnreachableError extends AiApiError {
    constructor(message, cause) {
        super(message);
        this.name = 'AiUnreachableError';
        if (!isNetworkTransportError(cause)) throw new Error('AiUnreachableError requires the lost connection that caused it');
        this.cause = cause;
    }
}

// MetaList refused a chat Send before the AI started (the AI is not set up, the
// active tab changed, a message it rejects): the server keeps no record of it.
export class AiChatRefusedError extends AiApiError {
    constructor(message) {
        super(message);
        this.name = 'AiChatRefusedError';
    }
}


// Sign-in generation active when each Response's request started, so late 401s can tell.
const responseSignInGenerations = ApplicationState.createWeakCollection('ai-chat-api.responseSignInGenerations', 'map');

async function fetchAi(url, options) {
    const startedGeneration = signInGeneration();
    try {
        const response = await fetch(url, options);
        responseSignInGenerations.set(response, startedGeneration);
        return response;
    } catch (error) {
            rethrowUnexpectedError(error);
        if (options.signal instanceof AbortSignal && options.signal.aborted) {
            throw error;
        }
        if (error instanceof TypeError) {
            throw new AiUnreachableError('Could not reach the MetaList AI service', error);
        }
        throw error;
    }
}


// The reason a failed response gives: the server's detail, or the fallback and its status.
function failedResponseMessage(response, responseText, isJson, fallbackMessage) {
    if (isJson && responseText !== '') {
        const payload = JSON.parse(responseText);
        if (payload && typeof payload.detail === 'string') {
            return payload.detail;
        }
    }
    return `${fallbackMessage} (${response.status})`;
}


function isJsonResponse(response) {
    const contentType = response.headers.get('content-type');
    return typeof contentType === 'string' && contentType.toLowerCase().includes('json');
}


async function readJsonResponse(response, fallbackMessage) {
    if (!(response instanceof Response)) {
        throw new Error('readJsonResponse requires Response');
    }
    if (typeof fallbackMessage !== 'string' || fallbackMessage === '') {
        throw new Error('readJsonResponse requires fallbackMessage');
    }
    const responseText = await response.text();
    const isJson = isJsonResponse(response);
    if (!response.ok) {
        const error = new AiApiError(failedResponseMessage(response, responseText, isJson, fallbackMessage));
        if (responseSignInGenerations.has(response)) {
            throw withAuthRefusalContext(error, response.status, responseSignInGenerations.get(response));
        }
        throw error;
    }
    if (!isJson || responseText === '') {
        throw new Error(`${fallbackMessage}: response must be JSON`);
    }
    const payload = JSON.parse(responseText);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error(`${fallbackMessage}: response payload missing`);
    }
    return payload;
}


export async function loadAiChatSession() {
    const response = await fetchAi(CONFIG.API.AI.SESSION, {
        headers: buildSessionHeaders(false),
        cache: 'no-store',
    });
    return await readJsonResponse(response, 'Failed to load AI chat session');
}


export async function clearAiChatSession() {
    const response = await fetchAi(CONFIG.API.AI.SESSION, {
        method: 'DELETE',
        headers: buildSessionHeaders(false),
    });
    const answer = await readJsonResponse(response, 'Failed to clear AI chat session');
    askOtherTabsToCheckNow();
    return answer;
}


// The conversation as every view follows it (multi-view editing step 5): the chat's mark, the
// questions waiting, whether an answer is being written, the AI's question, another view's typing.
export async function loadAiChatLive() {
    const response = await fetchAi(CONFIG.API.AI.CHAT_LIVE, {
        headers: buildSessionHeaders(false),
        cache: 'no-store',
    });
    return await readJsonResponse(response, 'Failed to follow the AI chat');
}

// Stop, from any view: the answer being written ends; with dropsWaiting (Clear Chat) the waiting
// questions go too.
export async function stopAiChatAnswer({ dropsWaiting }) {
    if (typeof dropsWaiting !== 'boolean') {
        throw new Error('stopAiChatAnswer requires dropsWaiting');
    }
    const response = await fetchAi(CONFIG.API.AI.CHAT_STOP, {
        method: 'POST',
        headers: buildSessionHeaders(true),
        body: JSON.stringify({ drops_waiting: dropsWaiting }),
    });
    const answer = await readJsonResponse(response, 'Failed to stop the answer');
    askOtherTabsToCheckNow();
    return answer;
}

// A question being typed here: the box is this view's, its text shown in the others.
export async function sendAiQuestionTyped(text) {
    if (typeof text !== 'string') {
        throw new Error('sendAiQuestionTyped requires the text');
    }
    const response = await fetchAi(CONFIG.API.AI.CHAT_COMPOSER, {
        method: 'PUT',
        headers: buildSessionHeaders(true),
        body: JSON.stringify({ text }),
    });
    const answer = await readJsonResponse(response, 'Failed to share the question being typed');
    askOtherTabsToCheckNow();
    return answer;
}

export async function releaseAiQuestionBox() {
    const response = await fetchAi(CONFIG.API.AI.CHAT_COMPOSER_RELEASE, {
        method: 'POST',
        headers: buildSessionHeaders(false),
    });
    const answer = await readJsonResponse(response, 'Failed to release the question box');
    askOtherTabsToCheckNow();
    return answer;
}

export async function loadAiDebugSnapshot() {
    const response = await fetchAi(CONFIG.API.AI.DEBUG, {
        headers: buildSessionHeaders(false),
        cache: 'no-store',
    });
    return await readJsonResponse(response, 'Failed to load agent debug trace');
}


export async function setAiDebugExactDetails(enabled) {
    if (typeof enabled !== 'boolean') {
        throw new Error('setAiDebugExactDetails requires boolean enabled');
    }
    const response = await fetchAi(CONFIG.API.AI.DEBUG, {
        method: 'PUT',
        headers: buildSessionHeaders(true),
        body: JSON.stringify({ enabled }),
    });
    return await readJsonResponse(response, 'Failed to update agent debug detail visibility');
}


// Suggest Tags with AI (docs/ui/tag-bar.md): whether it applies to the note as
// it is being edited, unsaved tags and text included: an AI is set up and the
// privacy settings let it see the note.
export async function loadNoteTagSuggestionAvailability({ noteId, provider, tags, contentHtml }) {
    if (typeof noteId !== 'string' || noteId === '') {
        throw new Error('loadNoteTagSuggestionAvailability requires noteId');
    }
    if (typeof provider !== 'string' || typeof tags !== 'string' || typeof contentHtml !== 'string') {
        throw new Error('loadNoteTagSuggestionAvailability requires provider, tags and contentHtml strings');
    }
    const response = await fetchAi(CONFIG.API.AI.NOTE_TAG_SUGGESTION_AVAILABILITY(noteId), {
        method: 'POST',
        headers: buildSessionHeaders(true),
        body: JSON.stringify({ provider, tags, content_html: contentHtml }),
    });
    const payload = await readJsonResponse(response, 'Failed to check Suggest Tags with AI');
    if (typeof payload.is_available !== 'boolean') {
        throw new Error('Suggest Tags with AI availability must be a boolean');
    }
    return payload.is_available;
}


function validateProposalMap(proposals) {
    if (!proposals || typeof proposals !== 'object' || Array.isArray(proposals)) {
        throw new Error('Suggest Tags with AI proposals must be an object of note ids');
    }
    for (const tags of Object.values(proposals)) {
        if (!Array.isArray(tags) || tags.length === 0 || tags.some((tag) => typeof tag !== 'string' || tag === '')) {
            throw new Error('Suggest Tags with AI proposals must be non-empty tag lists');
        }
    }
    return proposals;
}

// Ask the AI for the saved note's tags, alone or with the notes below it the
// view shows (scope: { search, tabId, isUntaggedView }); focus is which tags, as chosen in the
// menu: 'existing', 'new' or 'both'. onProgress(completed,
// total) follows its batches. Resolves to { noteId: [tags] } (possibly empty);
// rejects with an AiApiError saying why the AI could not answer.
export async function requestNoteTagSuggestions({ noteId, includeChildren, focus, scope, provider, model, thinkingLevel, onProgress }) {
    if (typeof noteId !== 'string' || noteId === '' || typeof includeChildren !== 'boolean') {
        throw new Error('requestNoteTagSuggestions requires noteId and includeChildren');
    }
    if (focus !== 'existing' && focus !== 'new' && focus !== 'both') {
        throw new Error(`requestNoteTagSuggestions requires which tags, got ${focus}`);
    }
    validateTagSuggestionRequest({ scope, provider, model, thinkingLevel, onProgress });
    const response = await fetchAi(CONFIG.API.AI.NOTE_TAG_SUGGESTIONS(noteId), {
        method: 'POST',
        headers: buildSessionHeaders(true),
        body: JSON.stringify({
            provider, model, thinking_level: thinkingLevel, include_children: includeChildren, focus,
            search: scope.search, tab_id: scope.tabId, is_untagged_view: scope.isUntaggedView,
        }),
    });
    return readTagSuggestions(response, onProgress);
}

function validateTagSuggestionRequest({ scope, provider, model, thinkingLevel, onProgress }) {
    if (!scope || typeof scope.search !== 'string' || typeof scope.tabId !== 'string' || typeof scope.isUntaggedView !== 'boolean') {
        throw new Error('Tag suggestions require the view scope');
    }
    if (typeof provider !== 'string' || typeof model !== 'string' || model === '' || typeof onProgress !== 'function') {
        throw new Error('Tag suggestions require provider, model and onProgress');
    }
    validateAiThinkingLevel(thinkingLevel);
}

// The streamed answer: progress lines, then the proposals or why the AI failed.
async function readTagSuggestions(response, onProgress) {
    if (!response.ok) {
        await readJsonResponse(response, 'Failed to ask the AI for tags');
        throw new Error('readJsonResponse returns only for a successful response');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let proposals = null;
    while (proposals === null) {
        const { value, done } = await reader.read();
        if (done) {
            throw new Error('Suggest Tags with AI ended without an answer');
        }
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf('\n');
        while (newline >= 0 && proposals === null) {
            const event = JSON.parse(buffer.slice(0, newline));
            buffer = buffer.slice(newline + 1);
            newline = buffer.indexOf('\n');
            if (event.type === 'progress' && Number.isInteger(event.completed) && Number.isInteger(event.total)) {
                onProgress(event.completed, event.total);
            } else if (event.type === 'proposals') {
                proposals = validateProposalMap(event.proposals);
            } else if (event.type === 'failed' && typeof event.message === 'string') {
                throw new AiApiError(event.message);
            } else {
                throw new Error(`Suggest Tags with AI answered an unknown line: ${event.type}`);
            }
        }
    }
    return proposals;
}


// Suggest with AI in the Export and Print dialog (docs/ui/controls.md): a title
// for a note with its children (noteId), or for the view as it is shown (noteId
// null), in scope: { search, tabId, isUntaggedView }.
function exportTitleScope({ provider, scope, noteId }) {
    if (typeof provider !== 'string' || provider === '') {
        throw new Error('The export title requires the AI provider');
    }
    if (!scope || typeof scope.search !== 'string' || typeof scope.tabId !== 'string' || typeof scope.isUntaggedView !== 'boolean') {
        throw new Error('The export title requires the view scope');
    }
    if (noteId !== null && (typeof noteId !== 'string' || noteId === '')) {
        throw new Error('The export title requires a note id or null for the view');
    }
    const scopeFields = { provider, search: scope.search, tab_id: scope.tabId, is_untagged_view: scope.isUntaggedView };
    if (noteId === null) {
        return { ...scopeFields, exported: 'view', note_id: '' };
    }
    return { ...scopeFields, exported: 'note', note_id: noteId };
}

// 'unavailable' (no AI set up), 'nothing' (no text to title), 'private' (all of
// it hidden from the AI), 'partial' (some of it), or 'ready'.
export async function loadExportTitleAvailability({ provider, scope, noteId }) {
    const response = await fetchAi(CONFIG.API.AI.EXPORT_TITLE_AVAILABILITY, {
        method: 'POST',
        headers: buildSessionHeaders(true),
        body: JSON.stringify(exportTitleScope({ provider, scope, noteId })),
    });
    const payload = await readJsonResponse(response, 'Failed to check Suggest with AI');
    if (!['unavailable', 'nothing', 'private', 'partial', 'ready'].includes(payload.availability)) {
        throw new Error('Export title availability is unknown');
    }
    return payload.availability;
}

// The AI's title, unlike previousTitles, and what it was made from ({ title, madeFrom }: send
// madeFrom back with the titles; the server drops them once anything has changed since). Rejects
// with an AiApiError saying why it could not answer. Aborting signal stops it.
export async function requestExportTitle({
    provider, model, thinkingLevel, scope, noteId, previousTitles, previousTitlesFrom, signal,
}) {
    if (typeof model !== 'string' || model === '' || !Array.isArray(previousTitles) || !(signal instanceof AbortSignal)) {
        throw new Error('requestExportTitle requires model, previousTitles and signal');
    }
    if (typeof previousTitlesFrom !== 'string') {
        throw new Error('requestExportTitle requires what the previous titles were made from');
    }
    validateAiThinkingLevel(thinkingLevel);
    const response = await fetchAi(CONFIG.API.AI.EXPORT_TITLE, {
        method: 'POST',
        headers: buildSessionHeaders(true),
        body: JSON.stringify({
            ...exportTitleScope({ provider, scope, noteId }),
            model, thinking_level: thinkingLevel, previous_titles: previousTitles,
            previous_titles_from: previousTitlesFrom,
        }),
        signal,
    });
    if (!response.ok) {
        await readJsonResponse(response, 'Failed to ask the AI for a title');
        throw new Error('readJsonResponse returns only for a successful response');
    }
    const event = JSON.parse((await response.text()).trim());
    if (event.type === 'title' && typeof event.title === 'string' && event.title !== ''
        && typeof event.from === 'string' && event.from !== '') {
        return { title: event.title, madeFrom: event.from };
    }
    if (event.type === 'failed' && typeof event.message === 'string') {
        throw new AiApiError(event.message);
    }
    throw new Error(`Suggest with AI answered an unknown line: ${event.type}`);
}

// How full the chat's history is for the chosen AI (GET /ai/history-meter).
export async function loadAiHistoryMeter({ provider }) {
    if (typeof provider !== 'string' || provider === '') {
        throw new Error('loadAiHistoryMeter requires a provider');
    }
    const url = `${CONFIG.API.AI.HISTORY_METER}?provider=${encodeURIComponent(provider)}`;
    const response = await fetchAi(url, { headers: buildSessionHeaders(false), cache: 'no-store' });
    return await readJsonResponse(response, 'Failed to load the AI chat history meter');
}


// How much text the chat has sent and received (GET /ai/chat/text-counts).
export async function loadAiTextCounts() {
    const response = await fetchAi(CONFIG.API.AI.TEXT_COUNTS, { headers: buildSessionHeaders(false), cache: 'no-store' });
    return await readJsonResponse(response, 'Failed to load how much text the AI chat has sent');
}


export async function previewCloudPrivacy({ provider, noteIds, signal }) {
    if (!isAiProvider(provider)) {
        throw new Error('previewCloudPrivacy requires supported provider');
    }
    if (!Array.isArray(noteIds)) {
        throw new Error('previewCloudPrivacy requires note ids array');
    }
    if (noteIds.some((noteId) => typeof noteId !== 'string' || noteId === '')) {
        throw new Error('previewCloudPrivacy note ids must be non-empty strings');
    }
    if (!(signal instanceof AbortSignal)) {
        throw new Error('previewCloudPrivacy requires abort signal');
    }
    const response = await fetchAi(CONFIG.API.AI.CLOUD_PRIVACY_PREVIEW, {
        method: 'POST',
        headers: buildSessionHeaders(true),
        body: JSON.stringify({
            provider,
            note_ids: noteIds,
        }),
        signal,
    });
    const payload = await readJsonResponse(
        response,
        'Failed to preview cloud AI privacy',
    );
    if (!Array.isArray(payload.hidden_note_ids)) {
        throw new Error('Cloud AI privacy preview response is invalid');
    }
    return payload;
}


export async function copyAiChatResponse({ messageId, clientId }) {
    if (typeof messageId !== 'string' || messageId === '') {
        throw new Error('copyAiChatResponse requires messageId');
    }
    if (typeof clientId !== 'string' || clientId === '') {
        throw new Error('copyAiChatResponse requires clientId');
    }
    const response = await fetchAi(CONFIG.API.AI.COPY_MESSAGE(messageId), {
        method: 'POST',
        headers: buildSessionHeaders(true),
        body: JSON.stringify({ client_id: clientId }),
    });
    return await readJsonResponse(response, 'Failed to copy AI response');
}


// The chat's model picker: the models of every provider with a key, and of the
// provider picked last (app/api/routes/ai.py, list_ai_model_choices).
export async function listAiModelChoices(currentProvider) {
    if (typeof currentProvider !== 'string' || currentProvider === '') {
        throw new Error('listAiModelChoices requires the current provider');
    }
    const query = new URLSearchParams({ current_provider: currentProvider });
    const response = await fetchAi(`${CONFIG.API.AI.MODEL_CHOICES}?${query}`, {
        headers: buildSessionHeaders(false),
        cache: 'no-store',
    });
    return await readJsonResponse(response, 'Failed to list AI models');
}


function aiCredentialUrl(provider) {
    if (typeof provider !== 'string' || !/^[a-z]+$/.test(provider)) {
        throw new Error(`aiCredentialUrl requires a provider, not ${provider}`);
    }
    return `${CONFIG.API.AI.CREDENTIAL_BASE}/${provider}/credential`;
}


// Whether the provider has an API key in this vault (never the key itself).
export async function loadAiCredentialStatus(provider) {
    const response = await fetchAi(aiCredentialUrl(provider), {
        headers: buildSessionHeaders(false),
        cache: 'no-store',
    });
    return await readJsonResponse(response, 'Failed to load the API key status');
}


export async function saveAiCredential(provider, apiKey) {
    if (typeof apiKey !== 'string' || apiKey.trim() === '') {
        throw new Error('saveAiCredential requires API key');
    }
    const response = await fetchAi(aiCredentialUrl(provider), {
        method: 'PUT',
        headers: buildSessionHeaders(true),
        body: JSON.stringify({ api_key: apiKey }),
    });
    return await readJsonResponse(response, 'Failed to save the API key');
}


/** Whether a typed key can be one (its start, its length), saving nothing; refused, why. */
export async function checkAiCredential(provider, apiKey) {
    if (typeof apiKey !== 'string' || apiKey.trim() === '') {
        throw new Error('checkAiCredential requires API key');
    }
    const response = await fetchAi(`${aiCredentialUrl(provider)}/check`, {
        method: 'POST',
        headers: buildSessionHeaders(true),
        body: JSON.stringify({ api_key: apiKey }),
    });
    return await readJsonResponse(response, 'The API key was refused');
}


export async function clearAiCredential(provider) {
    const response = await fetchAi(aiCredentialUrl(provider), {
        method: 'DELETE',
        headers: buildSessionHeaders(false),
    });
    return await readJsonResponse(response, 'Failed to remove the API key');
}


export async function loadOpenAiCostSnapshot() {
    const response = await fetchAi(CONFIG.API.AI.OPENAI_COST, {
        headers: buildSessionHeaders(false),
        cache: 'no-store',
    });
    return await readJsonResponse(response, 'Failed to load OpenAI cost estimate');
}


export async function resetOpenAiCostSnapshot() {
    const response = await fetchAi(CONFIG.API.AI.OPENAI_COST_RESET, {
        method: 'POST',
        headers: buildSessionHeaders(false),
    });
    return await readJsonResponse(response, 'Failed to reset OpenAI cost estimate');
}


export async function streamAiChat({
    settings,
    message,
    scope,
    selectedNoteId,
    showDiagnostics,
    onEvent,
    signal,
}) {
    if (!settings || typeof settings !== 'object') {
        throw new Error('streamAiChat requires settings object');
    }
    if (typeof message !== 'string' || message.trim() === '') {
        throw new Error('streamAiChat requires non-empty message');
    }
    if (!scope || typeof scope !== 'object' || Array.isArray(scope)) {
        throw new Error('streamAiChat requires scope object');
    }
    if (typeof showDiagnostics !== 'boolean') {
        throw new Error('streamAiChat requires boolean showDiagnostics');
    }
    if (typeof selectedNoteId !== 'string') {
        throw new Error('streamAiChat requires selectedNoteId string (empty when no note is selected)');
    }
    if (typeof onEvent !== 'function') {
        throw new Error('streamAiChat requires onEvent');
    }
    if (!(signal instanceof AbortSignal)) {
        throw new Error('streamAiChat requires AbortSignal');
    }
    const thinkingLevel = validateAiThinkingLevel(settings.thinkingLevel);
    const response = await fetchAi(CONFIG.API.AI.CHAT, {
        method: 'POST',
        headers: buildSessionHeaders(true),
        body: JSON.stringify({
            provider: settings.provider,
            model: settings.model,
            thinking_level: thinkingLevel,
            show_diagnostics: showDiagnostics,
            message,
            scope,
            selected_note_id: selectedNoteId,
        }),
        signal,
    });
    if (!response.ok) {
        const responseText = await response.text();
        throw new AiChatRefusedError(failedResponseMessage(response, responseText, isJsonResponse(response), 'Failed to start AI chat'));
    }
    if (!(response.body instanceof ReadableStream)) {
        throw new Error('AI chat response is missing readable stream');
    }
    // The question shows in this browser's other tabs now (multi-view step 5), and so does the end.
    askOtherTabsToCheckNow();

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let didFinish = false;
    while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const parsed = parseAiChatNdjsonBuffer(buffer);
        buffer = parsed.remainder;
        for (const event of parsed.events) {
            await onEvent(event);
            if (event.type === 'done' || event.type === 'error') {
                didFinish = true;
            }
        }
        if (done) {
            break;
        }
    }
    askOtherTabsToCheckNow();
    if (buffer !== '') {
        throw new Error('AI chat stream ended with incomplete JSON');
    }
    if (!didFinish) {
        throw new AiApiError('AI chat stream ended before completion');
    }
}


export async function loadAiHistory() {
    const response = await fetchAi(CONFIG.API.AI.HISTORY, {
        headers: buildSessionHeaders(false), cache: 'no-store',
    });
    if (!response.ok) {
        await readJsonResponse(response, 'Failed to export LLM history');
    }
    const pairs = await response.json();
    if (!Array.isArray(pairs) || pairs.some((pair) => !Array.isArray(pair) || pair.length !== HISTORY_PAIR_LENGTH)) {
        throw new Error('LLM history must contain input/output pairs');
    }
    return pairs;
}


export async function acknowledgeAgentMenu(result) {
    const response = await fetchAi(CONFIG.API.AI.MENU_RESULT, {
        method: 'POST', headers: buildSessionHeaders(true), body: JSON.stringify(result),
    });
    return await readJsonResponse(response, 'Failed to acknowledge menu opening');
}
