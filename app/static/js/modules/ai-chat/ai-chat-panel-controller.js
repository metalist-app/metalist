import { AI_CHAT_COMPOSER_MAXIMUM_HEIGHT, AI_CHAT_COMPOSER_MINIMUM_HEIGHT, AI_CHAT_MAXIMUM_WIDTH, AI_CHAT_MINIMUM_WIDTH } from './ai-chat-size-limits.js';
import { twoDigits } from '../local-date-text.js';
import { MS_PER_MINUTE, MS_PER_SECOND, SECONDS_PER_MINUTE } from '../time-units.js';
import { executeAgentMenuRequest } from './agent-menu-actions.js';
import { ApplicationState, stateValuesEqual } from '../application-state.js';
import { HttpRequestError, rethrowUnexpectedError } from '../expected-errors.js';
import { isNetworkTransportError } from '../api-failure-classification-service.js';
import { showConfirmationCard } from './confirmation-card.js';
import { CONFIRMATION_QUESTION_KIND } from './confirmation-question.js';
import {
    bulkProgressEndsAtCompletion,
    closeBulkProgress,
    releaseChangeQuestionHold,
    handleBulkEvent,
} from './bulk-proposal-ui.js';
import { placeChatMessageElements } from './ai-chat-message-placement.js';
import {
    LOCAL_MESSAGE_ID_PREFIX, MESSAGES_PER_TURN, lastServerMessageId, placeRefusedTurns,
} from './ai-chat-refused-turns.js';
import {
    AiApiError,
    AiChatRefusedError,
    acknowledgeAgentMenu,
    clearAiChatSession,
    copyAiChatResponse,
    listAiModelChoices,
    summarizeAiChat,
    loadAiHistoryMeter,
    loadAiTextCounts,
    loadAiChatLive,
    loadAiChatSession,
    loadOpenAiCostSnapshot,
    previewCloudPrivacy,
    releaseAiQuestionBox,
    resetOpenAiCostSnapshot,
    sendAiQuestionTyped,
    stopAiChatAnswer,
    streamAiChat,
} from './ai-chat-api.js';
import { followAiChatLive, showScopeQuestionCard } from './ai-chat-live.js';
import { modelChoiceValue, parseModelChoiceValue, validateModelGroups } from './ai-model-names.js';
import { AgentDebugView } from './ai-agent-debug-view.js';
import {
    calculateAiChatMaximumWidth,
    calculateAiChatPanelWidth,
    collapseCompletedActivityPairs,
    formatOpenAiCostUsd,
    selectPersistentNonDiagnosticActivities,
    synchronizeExpandedReferenceMessage,
    validateOpenAiCostSnapshot,
} from './ai-chat-panel-service.js';
import {
    queueMermaidDiagramRendering,
} from '../mode-manager/services/mermaid-render-service.js';
import { ModeContextInstance as ModeContext } from '../mode-manager/mode-context.js';
import { actionSaveNote } from '../mode-manager/actions/content-actions.js';
import { CommandGate } from '../mode-manager/services/command-gate-service.js';
import {
    getActiveReferenceOriginScope,
    isViewingReferenceSource,
} from '../mode-manager/services/reference-source-navigation-service.js';
import * as Logger from '../mode-manager/mode-logger.js';
import { showContextMenu } from '../context-menu/context-menu-service.js';
import {
    writeRenderedNoteToSystemClipboard,
} from '../mode-manager/services/note-clipboard-write-service.js';
import {
    AI_THINKING_LEVEL_OPTIONS,
    isThinkingLevelAvailableForModel,
    normalizeThinkingLevelForModel,
} from './ai-thinking-level-service.js';
import { serverRenderedHtml } from '../server-rendered-html.js';
import { FloatingMessages } from '../floating-messages.js';
import { renderHistoryMeter, validateHistoryMeter } from './ai-chat-history-meter.js';
import { renderTextSent, validateTextCounts } from './ai-chat-text-sent.js';
import {
    SUMMARY_VISIBILITY_SENT, conversationItems, hasTurnsToSummarize, validateSummary, validateVisibility,
} from './ai-chat-summaries.js';

// The panel's default width is a third of the window (--ai-chat-width in main.css).
const DEFAULT_PANEL_WIDTH_DIVISOR = 3;
const THINKING_DOT_COUNT = 3;
// The persisted panel-width and composer-height ranges (checked again by the server).
const RESIZER_KEYBOARD_STEP_PX = 24;
const REFERENCES_PREVIEW_MAXIMUM_HEIGHT_PX = 48;
// The working line Summarize Now shows where its entry will land.
const SUMMARY_PENDING_ID = 'ai-chat-summary-pending';
// The middle of the chat is half its height down.
const HALVES = 2;
// Scrolled to the end, give or take the rounding of a fractional scroll position.
const SCROLLED_TO_END_SLACK_PX = 1;
const SUMMARY_HEADING = 'Earlier conversation summarized';
const SUMMARY_TOOLTIP_BY_VISIBILITY = {
    sent: 'What the AI kept of the turns above: it no longer sees them',
    summarized: 'Folded into a later summary below',
    held_back: 'No longer sent to the AI: privacy settings changed',
};
const HELD_BACK_DIVIDER_TEXT = 'Earlier messages are not sent to the AI (privacy settings changed)';


function requireElement(id, constructor) {
    const element = document.getElementById(id);
    if (!(element instanceof constructor)) {
        throw new Error(`AI chat element missing: ${id}`);
    }
    return element;
}


// A passing floating card about the chat (docs/ui/floating-messages.md).
function showChatNotice(text, type) {
    FloatingMessages.show({ text, type, detail: '', isClosable: true, isLasting: false, key: null, action: null });
}

// The id a rendered chat item carries: a message's, a summary's or the divider's.
function chatItemId(element) {
    for (const key of ['messageId', 'summaryId', 'dividerId']) {
        if (typeof element.dataset[key] === 'string' && element.dataset[key] !== '') {
            return element.dataset[key];
        }
    }
    return '';
}

// Multi-view editing step 5: a question another view sent shows, waiting its turn, under this id.
const WAITING_MESSAGE_ID_PREFIX = 'waiting-';
// A question being typed is shared with the other views this long after the last keystroke.
const QUESTION_TYPED_SHARE_MS = 300;
// Clear Chat waits this long, asking this often, for a stopped answer to end.
const ANSWER_END_WAIT_MS = 10000;
const ANSWER_END_ASK_MS = 200;
// A pointer event from a finger (PointerEvent.pointerType).
const TOUCH_POINTER = 'touch';

function renderWaitingQuestion(waiting) {
    const article = document.createElement('article');
    article.className = 'ai-chat-message ai-chat-message-user is-waiting';
    article.dataset.messageId = `${WAITING_MESSAGE_ID_PREFIX}${waiting.id}`;
    const content = article.appendChild(document.createElement('div'));
    content.className = 'ai-chat-message-content';
    content.textContent = waiting.content;
    const label = article.appendChild(document.createElement('div'));
    label.className = 'ai-chat-waiting-label';
    label.textContent = 'Waiting';
    return article;
}

async function waitUntilNoAnswerIsWritten() {
    const giveUpAtMs = performance.now() + ANSWER_END_WAIT_MS;
    while (performance.now() < giveUpAtMs) {
        const state = await loadAiChatLive();
        if (!state.isAnswering) return;
        await new Promise((resolve) => window.setTimeout(resolve, ANSWER_END_ASK_MS));
    }
}

function validateMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
        throw new Error('AI chat message must be an object');
    }
    for (const key of [
        'id',
        'role',
        'content',
        'rendered_content',
        'thinking',
        'rendered_thinking',
        'status',
        'error',
        'provider',
        'model',
    ]) {
        if (typeof message[key] !== 'string') {
            throw new Error(`AI chat message ${key} must be a string`);
        }
    }
    if (!['user', 'assistant'].includes(message.role)) {
        throw new Error('AI chat message role is invalid');
    }
    if (!['complete', 'streaming', 'error'].includes(message.status)) {
        throw new Error('AI chat message status is invalid');
    }
    validateVisibility(message.visibility);
    if (!Array.isArray(message.activities)) {
        throw new Error('AI chat message activities must be an array');
    }
    for (const activity of message.activities) {
        validateActivity(activity);
    }
    return message;
}


export function captureActiveAgentScope() {
    const activeTabId = ModeContext.activeTabId;
    if (typeof activeTabId !== 'string' || activeTabId.length === 0) {
        throw new Error('Active agent scope requires active tab id');
    }
    let scopeTabId = activeTabId;
    let searchQuery = ModeContext.getExecutedSearchQuery(activeTabId);
    if (typeof searchQuery !== 'string') {
        throw new Error('Active agent scope requires executed search query');
    }
    let sortMode = ModeContext.activeTabSortMode;
    let isUntaggedView = ModeContext.isUntaggedView;
    if (isViewingReferenceSource()) {
        const originScope = getActiveReferenceOriginScope();
        scopeTabId = originScope.scopeTabId;
        searchQuery = originScope.searchQuery;
        sortMode = originScope.sortMode;
        isUntaggedView = originScope.isUntaggedView;
    }
    let scopeKind = 'all_notes';
    let label = 'All notes';
    if (isUntaggedView) {
        if (searchQuery !== '') {
            throw new Error('Untagged scope requires empty executed search');
        }
        scopeKind = 'untagged';
        label = 'Untagged notes';
    } else if (searchQuery.trim() !== '') {
        scopeKind = 'search';
        label = searchQuery;
    }
    return {
        scope_kind: scopeKind,
        active_tab_id: activeTabId,
        scope_tab_id: scopeTabId,
        search_query: searchQuery,
        sort_mode: sortMode,
        reference_root_ids: [],
        label,
    };
}


// A section drawn open fires its toggle too (the browser queues one when open is set), with
// the id already kept: kept state changes only when it changes, or ApplicationState refuses it
// (found 2026-11-15: a live redraw of an opened summary was a fatal error).
function rememberOpenState(openIds, id, isOpen) {
    if (isOpen && !openIds.has(id)) {
        openIds.add(id);
    } else if (!isOpen && openIds.has(id)) {
        openIds.delete(id);
    }
}

const AI_ACTIVITY_ACTIONS = new Set([
    'model_request',
    'validation',
    'retry',
    'skill',
    'respond',
    'cancel',
    'provider_runtime',
    'model_context',
    'scope',
    'investigation_evidence',
    'investigation_sources',
    'evidence_root_prefix',
    'open_web_pages',
    // Tool-using agent (agent_loop.py).
    'agent_turn',
    // Sent, no signal from the provider yet (shown as "Waiting for OpenAI").
    'provider_wait',
    // Earlier turns summarized before the answer (chat_compaction.py).
    'conversation_summary',
    'lookup_metalist_help',
    'view_overview',
    'search_view_notes',
    'read_view_notes',
    'open_menu',
    'confirmation',
    'tool_call_rejected',
]);


// The activity Stop adds while the request is cancelled; like every activity it
// carries token counts and a duration (none yet for a cancellation).
// Whether the answer is waiting for the provider's first signal: a provider
// wait has started and not yet completed.
function isWaitingForProvider(activities) {
    if (!Array.isArray(activities)) {
        throw new Error('isWaitingForProvider requires activities');
    }
    let openWaitLabel = '';
    for (const activity of activities) {
        if (activity.action !== 'provider_wait') {
            continue;
        }
        openWaitLabel = activity.status === 'started' ? activity.label : '';
    }
    return openWaitLabel;
}

function cancellingActivity(sequence) {
    return {
        sequence,
        action: 'cancel',
        status: 'started',
        label: 'Cancelling request',
        approx_input_tokens: 0,
        output_tokens_received: 0,
        duration_ms: 0,
    };
}

function validateActivity(activity) {
    if (!activity || typeof activity !== 'object' || Array.isArray(activity)) {
        throw new Error('AI chat activity must be an object');
    }
    if (!Number.isInteger(activity.sequence) || activity.sequence < 1) {
        throw new Error('AI chat activity sequence must be a positive integer');
    }
    if (typeof activity.action !== 'string' || !AI_ACTIVITY_ACTIONS.has(activity.action)) {
        throw new Error(`Unknown AI chat activity action: ${activity.action}`);
    }
    if (!['started', 'completed'].includes(activity.status)) {
        throw new Error('AI chat activity status is invalid');
    }
    if (typeof activity.label !== 'string' || activity.label === '') {
        throw new Error('AI chat activity label must be non-empty');
    }
    const minimumInputTokens = activity.action === 'cancel' ? 0 : 1;
    if (
        !Number.isInteger(activity.approx_input_tokens)
        || activity.approx_input_tokens < minimumInputTokens
    ) {
        throw new Error('AI chat activity approximate input tokens are invalid');
    }
    if (
        !Number.isInteger(activity.output_tokens_received)
        || activity.output_tokens_received < 0
    ) {
        throw new Error('AI chat activity output tokens must be non-negative');
    }
    if (!Number.isFinite(activity.duration_ms) || activity.duration_ms < 0) {
        throw new Error('AI chat activity duration must be non-negative and finite');
    }
    return activity;
}


class AiChatPanelController {
    constructor() {
        this._initialized = false;
        this._messages = [];
        // Summaries of earlier turns, each shown after the last turn it replaced (ai-chat-summaries.js).
        this._summaries = [];
        this._expandedSummaryIds = new Set();
        // Counts history-meter loads, so an older answer never replaces a newer one.
        this._historyMeterRequest = 0;
        this._textSentRequest = 0;
        // "Summarize now" is running: Send waits for it, and Clear waits for _activeSummary.
        this._isSummarizing = false;
        this._activeSummary = null;
        // Sends MetaList refused, which only this page knows (ai-chat-refused-turns.js).
        this._refusedTurns = [];
        this._bulkPanel = null;
        this._bulkPanelAnchorMessageId = '';
        this._expandedThinkingMessageIds = new Set();
        this._expandedReferenceMessageIds = new Set();
        this._showDiagnosticActivities = false;
        this._isBusy = false;
        this._thinkingStartedAtMs = 0;
        this._thinkingTimerId = 0;
        // One group per provider with a key: { provider, label, models } (GET /ai/model-choices).
        this._modelGroups = [];
        this._localTurnCount = 0;
        this._isLoadingModels = false;
        this._activeChatAbortController = null;
        this._activeChatCompletion = null;
        this._privacyPreviewAbortController = null;
        this._isPrivacyPreviewHovered = false;
        this._privacyPreviewMutationObserver = null;
        this._isClearingSession = false;
        this._isResettingOpenAiCost = false;
        this._activeOpenAiCostRefresh = null;
        this._localMessageSequence = 0;
        this._getSettings = null;
        this._saveSettings = null;
        this._getPanelWidth = null;
        this._savePanelWidth = null;
        this._getDiagnosticsVisible = null;
        this._saveDiagnosticsVisible = null;
        this._getSpendVisible = null;
        this._saveSpendVisible = null;
        this._showSpend = false;
        this._getComposerHeight = null;
        this._saveComposerHeight = null;
        this._composerHeightBeforePointerInteraction = 0;
        this._setVisible = null;
        this._openSettings = null;
        this._openMenu = null;
        this._elements = null;
        // One conversation live in every view (multi-view editing step 5, ai-chat-live.js): the
        // chat's mark as last loaded, the questions other views sent that wait their turn, an
        // answer another view's Send is writing, this view's own question waiting its turn.
        this._liveMark = '';
        this._liveWaiting = [];
        this._isAnsweringElsewhere = false;
        this._waitingAssistantId = '';
        // A question another view is typing: where, and this view's own draft until it ends.
        this._composerLockWhere = '';
        this._draftBeforeLock = '';
        this._hasTypedQuestion = false;
        this._questionTypedTimer = 0;
        // The AI's question shown here though another view's answer asked it, and the card this
        // view's own stream opened: each goes when the question is answered anywhere.
        this._remoteQuestion = null;
        this._streamQuestionCard = null;

        this._handleVisibilityChanged = this._handleVisibilityChanged.bind(this);
        this._handleDeveloperToolsChanged = this._handleDeveloperToolsChanged.bind(this);
        this._handleSettingsChanged = this._handleSettingsChanged.bind(this);
        this._handlePrivacyPointerEnter = this._handlePrivacyPointerEnter.bind(this);
        this._handlePrivacyPointerLeave = this._handlePrivacyPointerLeave.bind(this);
        this._handlePrivacyNotesMutation = this._handlePrivacyNotesMutation.bind(this);
        this._handleMessageContextMenu = this._handleMessageContextMenu.bind(this);
        this._handlePointerMove = this._handlePointerMove.bind(this);
        this._handlePointerUp = this._handlePointerUp.bind(this);
        this._handleResizerKeydown = this._handleResizerKeydown.bind(this);
        this._handleComposerPointerDown = this._handleComposerPointerDown.bind(this);
        this._handleComposerPointerUp = this._handleComposerPointerUp.bind(this);
        this._handleWindowResize = this._handleWindowResize.bind(this);
        this._handleSummarizeRequested = this._handleSummarizeRequested.bind(this);
        this._handleQuestionTyped = this._handleQuestionTyped.bind(this);
        this._handleQuestionBoxLeft = this._handleQuestionBoxLeft.bind(this);

        ApplicationState.own(this, 'AiChatPanelController', new.target === AiChatPanelController);
    }

    async init({
        getSettings,
        saveSettings,
        getPanelWidth,
        savePanelWidth,
        getDiagnosticsVisible,
        saveDiagnosticsVisible,
        getSpendVisible,
        saveSpendVisible,
        getComposerHeight,
        saveComposerHeight,
        setVisible,
        openSettings,
        openMenu,
    }) {
        if (this._initialized) {
            return;
        }
        if (typeof getSettings !== 'function') {
            throw new Error('AiChatPanel.init requires getSettings');
        }
        if (typeof saveSettings !== 'function') {
            throw new Error('AiChatPanel.init requires saveSettings');
        }
        if (typeof getPanelWidth !== 'function') {
            throw new Error('AiChatPanel.init requires getPanelWidth');
        }
        if (typeof savePanelWidth !== 'function') {
            throw new Error('AiChatPanel.init requires savePanelWidth');
        }
        if (typeof getDiagnosticsVisible !== 'function') {
            throw new Error('AiChatPanel.init requires getDiagnosticsVisible');
        }
        if (typeof saveDiagnosticsVisible !== 'function') {
            throw new Error('AiChatPanel.init requires saveDiagnosticsVisible');
        }
        if (typeof getSpendVisible !== 'function') {
            throw new Error('AiChatPanel.init requires getSpendVisible');
        }
        if (typeof saveSpendVisible !== 'function') {
            throw new Error('AiChatPanel.init requires saveSpendVisible');
        }
        if (typeof getComposerHeight !== 'function') {
            throw new Error('AiChatPanel.init requires getComposerHeight');
        }
        if (typeof saveComposerHeight !== 'function') {
            throw new Error('AiChatPanel.init requires saveComposerHeight');
        }
        if (typeof setVisible !== 'function') {
            throw new Error('AiChatPanel.init requires setVisible');
        }
        if (typeof openSettings !== 'function') {
            throw new Error('AiChatPanel.init requires openSettings');
        }
        this._getSettings = getSettings;
        this._saveSettings = saveSettings;
        this._getPanelWidth = getPanelWidth;
        this._savePanelWidth = savePanelWidth;
        this._getDiagnosticsVisible = getDiagnosticsVisible;
        this._saveDiagnosticsVisible = saveDiagnosticsVisible;
        this._getSpendVisible = getSpendVisible;
        this._saveSpendVisible = saveSpendVisible;
        this._getComposerHeight = getComposerHeight;
        this._saveComposerHeight = saveComposerHeight;
        this._setVisible = setVisible;
        this._openSettings = openSettings;
        if (typeof openMenu !== 'function') throw new Error('AiChatPanel.init requires openMenu');
        this._openMenu = openMenu;
        this._elements = {
            panel: requireElement('ai-chat-panel', HTMLElement),
            resizer: requireElement('ai-chat-resizer', HTMLElement),
            messages: requireElement('ai-chat-messages', HTMLElement),
            openAiCost: requireElement('ai-chat-openai-cost', HTMLElement),
            openAiCostAmount: requireElement(
                'ai-chat-openai-cost-amount',
                HTMLElement,
            ),
            openAiCostReset: requireElement(
                'ai-chat-openai-cost-reset',
                HTMLButtonElement,
            ),
            openAiUncachedInputTokens: requireElement(
                'ai-chat-openai-uncached-input-tokens',
                HTMLElement,
            ),
            openAiCachedInputTokens: requireElement(
                'ai-chat-openai-cached-input-tokens',
                HTMLElement,
            ),
            openAiCacheWriteTokens: requireElement(
                'ai-chat-openai-cache-write-tokens',
                HTMLElement,
            ),
            openAiOutputTokens: requireElement(
                'ai-chat-openai-output-tokens',
                HTMLElement,
            ),
            form: requireElement('ai-chat-form', HTMLFormElement),
            input: requireElement('ai-chat-input', HTMLTextAreaElement),
            historyMeter: requireElement('ai-chat-history-meter', HTMLDivElement),
            textSent: requireElement('ai-chat-text-sent', HTMLDivElement),
            send: requireElement('ai-chat-send', HTMLButtonElement),
            model: requireElement('ai-chat-model', HTMLSelectElement),
            thinkingLevel: requireElement('ai-chat-thinking-level', HTMLSelectElement),
            diagnosticsToggle: requireElement(
                'ai-chat-diagnostics-toggle',
                HTMLButtonElement,
            ),
            spendToggle: requireElement('ai-chat-spend-toggle', HTMLButtonElement),
            clear: requireElement('ai-chat-clear', HTMLButtonElement),
            settings: requireElement('ai-chat-settings', HTMLButtonElement),
            close: requireElement('ai-chat-close', HTMLButtonElement),
            toggle: requireElement('chat-toggle-button', HTMLButtonElement),
        };
        const savedComposerHeight = this._getComposerHeight();
        if (savedComposerHeight !== null) {
            this._elements.input.style.height = `${savedComposerHeight}px`;
        }
        const diagnosticVisibility = this._getDiagnosticsVisible();
        if (this._showDiagnosticActivities !== diagnosticVisibility) this._showDiagnosticActivities = diagnosticVisibility;
        if (typeof this._showDiagnosticActivities !== 'boolean') {
            throw new Error('Stored AI chat diagnostic visibility must be boolean');
        }
        const spendVisibility = this._getSpendVisible();
        if (this._showSpend !== spendVisibility) this._showSpend = spendVisibility;
        if (typeof this._showSpend !== 'boolean') {
            throw new Error('Stored AI chat spend visibility must be boolean');
        }
        this._bindEvents();
        const notesContainer = requireElement('notes-container', HTMLElement);
        this._privacyPreviewMutationObserver = new MutationObserver(
            this._handlePrivacyNotesMutation,
        );
        this._privacyPreviewMutationObserver.observe(notesContainer, {
            attributes: true,
            attributeFilter: ['data-note-id', 'data-note-tags'],
            childList: true,
            characterData: true,
            subtree: true,
        });
        await AgentDebugView.init();
        this._initialized = true;
        this._syncDiagnosticActivityToggle();
        this._syncSpendToggle();
        this._syncSettingsControls();
        const savedWidth = this._getPanelWidth();
        if (savedWidth !== null) {
            this._applyPanelWidth(savedWidth);
        }
        this._syncResizerAria();
        this._syncToggleButton(document.body.classList.contains('pref-show-ai-chat'));
        if (document.body.classList.contains('pref-show-ai-chat')) {
            await this._loadModels();
        }
        await this._loadSession({ shouldScrollToBottom: true, isForChangeElsewhere: false });
        await this._refreshOpenAiCostSnapshot();
        followAiChatLive((state, askedAtMs) => this._applyLiveState(state, askedAtMs));
    }

    _bindEvents() {
        const elements = this._elements;
        elements.form.addEventListener('submit', (event) => {
            event.preventDefault();
            void this._submitMessage();
        });
        elements.send.addEventListener('click', () => {
            if (this._isBusy) {
                this._cancelActiveRequest();
                return;
            }
            if (this._isStopForAnswerElsewhere()) {
                void stopAiChatAnswer({ dropsWaiting: false });
                return;
            }
            elements.form.requestSubmit();
        });
        elements.input.addEventListener('input', this._handleQuestionTyped);
        elements.input.addEventListener('blur', this._handleQuestionBoxLeft);
        elements.input.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.isComposing) {
                return;
            }
            event.preventDefault();
            elements.form.requestSubmit();
        });
        elements.input.addEventListener('pointerdown', this._handleComposerPointerDown);
        elements.messages.addEventListener('contextmenu', this._handleMessageContextMenu);
        elements.model.addEventListener('change', () => void this._selectModel());
        elements.thinkingLevel.addEventListener(
            'change',
            () => void this._selectThinkingLevel(),
        );
        elements.close.addEventListener('click', () => void this._setVisible(false));
        elements.toggle.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const isVisible = document.body.classList.contains('pref-show-ai-chat');
            void this._setVisible(!isVisible);
        });
        elements.settings.addEventListener('click', () => void this._openSettings());
        elements.diagnosticsToggle.addEventListener(
            'click',
            () => void this._toggleDiagnosticActivities(),
        );
        elements.spendToggle.addEventListener('click', () => void this._toggleSpend());
        elements.clear.addEventListener('click', () => void this._clearSession());
        elements.openAiCostReset.addEventListener(
            'click',
            () => void this._resetOpenAiCostSnapshot(),
        );
        elements.resizer.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) {
                return;
            }
            event.preventDefault();
            document.body.classList.add('ai-chat-resizing');
            window.addEventListener('pointermove', this._handlePointerMove);
            window.addEventListener('pointerup', this._handlePointerUp, { once: true });
            window.addEventListener('pointercancel', this._handlePointerUp, { once: true });
        });
        elements.resizer.addEventListener('keydown', this._handleResizerKeydown);
        elements.panel.addEventListener('pointerenter', this._handlePrivacyPointerEnter);
        elements.panel.addEventListener('pointerleave', this._handlePrivacyPointerLeave);
        window.addEventListener('resize', this._handleWindowResize);
        document.addEventListener('metalist:ai-chat-visibility-changed', this._handleVisibilityChanged);
        document.addEventListener('metalist:ai-developer-tools-changed', this._handleDeveloperToolsChanged);
        document.addEventListener('metalist:ai-settings-changed', this._handleSettingsChanged);
        document.addEventListener('metalist:ai-chat-summarize-requested', this._handleSummarizeRequested);
    }

    _handleSummarizeRequested() {
        void this._summarizeNow();
    }

    // "Summarize now" (docs/ui/ai-chat.md, Long chats): every turn the AI still sees
    // becomes a summary, whose entry lands at the end of the chat, where it was chosen.
    // While it is made, a working line stands there; then the chat scrolls the minimum
    // distance to show the entry.
    async _summarizeNow() {
        if (this._isBusy || this._isSummarizing || this._isClearingSession) {
            showChatNotice('Wait for the AI chat to finish', 'info');
            return;
        }
        if (!hasTurnsToSummarize(this._messages)) {
            showChatNotice('Nothing to summarize yet', 'info');
            return;
        }
        const settings = this._getSettings();
        if (!this._isModelAvailable(settings)) {
            showChatNotice('Select an available AI model first', 'error');
            return;
        }
        let finishSummary;
        this._activeSummary = new Promise((resolve) => { finishSummary = resolve; });
        this._isSummarizing = true;
        this._syncComposerControlsDisabled();
        this._render({ shouldScrollToBottom: false });
        this._revealChatItem(SUMMARY_PENDING_ID);
        // The summary is done once the chat is read again with it: Clear and Send wait for
        // that, or the read, answered after Clear, puts the cleared chat back (2026-11-04).
        await this._summarizeAndReload(settings).finally(() => {
            this._activeSummary = null;
            finishSummary();
        });
    }

    async _summarizeAndReload(settings) {
        let outcome = '';
        try {
            outcome = await summarizeAiChat({ settings });
        } catch (error) {
            rethrowUnexpectedError(error);
            if (!(error instanceof AiApiError) && !(error instanceof HttpRequestError)) {
                throw error;
            }
            showChatNotice(error.message, 'error');
        } finally {
            this._isSummarizing = false;
            this._syncComposerControlsDisabled();
        }
        if (outcome === 'nothing') {
            showChatNotice('Nothing to summarize yet', 'info');
        }
        await this._loadSession({ shouldScrollToBottom: false, isForChangeElsewhere: false });
        if (outcome === 'summarized' && this._summaries.length > 0) {
            this._revealChatItem(this._summaries.at(-1).id);
        }
    }

    // Scroll the chat the minimum distance that shows the item whole, up to where the
    // chat's last item sits when scrolled to its end. Nothing else moves.
    _revealChatItem(itemId) {
        const container = this._elements.messages;
        const element = Array.from(container.children).find(
            (child) => child instanceof HTMLElement && chatItemId(child) === itemId,
        );
        if (element === undefined) {
            throw new Error(`Chat item to reveal is not shown: ${itemId}`);
        }
        const box = container.getBoundingClientRect();
        const visibleBottom = box.bottom - parseFloat(getComputedStyle(container).paddingBottom);
        const visibleTop = box.top + parseFloat(getComputedStyle(container).paddingTop);
        const bounds = element.getBoundingClientRect();
        if (bounds.bottom > visibleBottom) {
            container.scrollTop += bounds.bottom - visibleBottom;
        } else if (bounds.top < visibleTop) {
            container.scrollTop -= visibleTop - bounds.top;
        }
    }

    _handleVisibilityChanged(event) {
        if (!event || !event.detail || typeof event.detail.isVisible !== 'boolean') {
            throw new Error('AI chat visibility event is malformed');
        }
        this._syncToggleButton(event.detail.isVisible);
        if (event.detail.isVisible) {
            this._syncResizerAria();
            this._elements.input.focus();
            void this._loadModels();
            void this._refreshOpenAiCostSnapshot();
        } else {
            this._clearPrivacyPreview();
        }
    }

    // Show AI Developer Tools turned on or off: the diagnostics show or go, what is being read
    // stays where it is (_render).
    _handleDeveloperToolsChanged() {
        this._render({ shouldScrollToBottom: false });
    }

    _handleSettingsChanged(event) {
        if (!event || !event.detail || typeof event.detail.reloadModels !== 'boolean') {
            throw new Error('AI settings event is malformed');
        }
        this._syncSettingsControls();
        void this._refreshOpenAiCostSnapshot();
        if (this._isPrivacyPreviewHovered) {
            void this._refreshPrivacyPreview();
        }
        if (
            event.detail.reloadModels
            && document.body.classList.contains('pref-show-ai-chat')
        ) {
            void this._loadModels();
        }
    }

    // The preview follows a hovering pointer. A finger has no hover: on a phone the notes are off
    // screen behind the chat anyway, and Safari sends a touch's enter again with no leave between
    // (2026-12-04). A browser may also repeat an enter or a leave for a mouse; the second changes nothing.
    _handlePrivacyPointerEnter(event) {
        if (event.pointerType === TOUCH_POINTER || this._isPrivacyPreviewHovered) {
            return;
        }
        this._isPrivacyPreviewHovered = true;
        void this._refreshPrivacyPreview();
    }

    _handlePrivacyPointerLeave(event) {
        if (event.pointerType === TOUCH_POINTER || !this._isPrivacyPreviewHovered) {
            return;
        }
        this._isPrivacyPreviewHovered = false;
        this._clearPrivacyPreview();
    }

    _handlePrivacyNotesMutation() {
        if (this._isPrivacyPreviewHovered) {
            void this._refreshPrivacyPreview();
        }
    }

    _clearPrivacyPreview() {
        if (this._privacyPreviewAbortController !== null) {
            this._privacyPreviewAbortController.abort();
            this._privacyPreviewAbortController = null;
        }
        const highlightedNotes = document.querySelectorAll(
            '.note.cloud-ai-private-preview',
        );
        for (const noteElement of highlightedNotes) {
            noteElement.classList.remove('cloud-ai-private-preview');
        }
    }

    async _refreshPrivacyPreview() {
        this._clearPrivacyPreview();
        if (!this._isPrivacyPreviewHovered) {
            return;
        }
        const notesContainer = requireElement('notes-container', HTMLElement);
        const noteElements = Array.from(
            notesContainer.querySelectorAll('.note[data-note-id]'),
        );
        if (noteElements.length === 0) {
            return;
        }
        const noteIds = noteElements.map((noteElement) => {
            const noteId = noteElement.dataset.noteId;
            if (typeof noteId !== 'string' || noteId === '') {
                throw new Error('Privacy preview note is missing data-note-id');
            }
            return noteId;
        });
        if (new Set(noteIds).size !== noteIds.length) {
            throw new Error('Privacy preview visible note ids must be unique');
        }
        const settings = this._getSettings();
        const abortController = new AbortController();
        this._privacyPreviewAbortController = abortController;
        try {
            const payload = await previewCloudPrivacy({
                provider: settings.provider,
                noteIds,
                signal: abortController.signal,
            });
            if (
                abortController.signal.aborted
                || !this._isPrivacyPreviewHovered
                || this._privacyPreviewAbortController !== abortController
            ) {
                return;
            }
            const hiddenNoteIds = new Set(payload.hidden_note_ids);
            for (const noteElement of noteElements) {
                if (hiddenNoteIds.has(noteElement.dataset.noteId)) {
                    noteElement.classList.add('cloud-ai-private-preview');
                }
            }
        } catch (error) {
            rethrowUnexpectedError(error);
            if (!abortController.signal.aborted) {
                if (!(error instanceof AiApiError)) {
                    throw error;
                }
                Logger.logError('Cloud AI privacy preview failed', error);
            }
        } finally {
            if (this._privacyPreviewAbortController === abortController) {
                this._privacyPreviewAbortController = null;
            }
        }
    }

    _syncToggleButton(isVisible) {
        if (typeof isVisible !== 'boolean') {
            throw new Error('_syncToggleButton requires boolean visibility');
        }
        const actionLabel = isVisible ? 'Hide chat' : 'Show chat';
        this._elements.toggle.setAttribute('aria-pressed', String(isVisible));
        this._elements.toggle.setAttribute('aria-label', actionLabel);
        this._elements.toggle.title = actionLabel;
    }

    _syncDiagnosticActivityToggle() {
        const actionLabel = this._showDiagnosticActivities
            ? 'Hide diagnostic activity'
            : 'Show diagnostic activity';
        this._elements.diagnosticsToggle.setAttribute(
            'aria-pressed',
            String(this._showDiagnosticActivities),
        );
        this._elements.diagnosticsToggle.setAttribute('aria-label', actionLabel);
        this._elements.diagnosticsToggle.title = actionLabel;
    }

    _syncSpendToggle() {
        const actionLabel = this._showSpend ? 'Hide estimated spend' : 'Show estimated spend';
        this._elements.spendToggle.setAttribute('aria-pressed', String(this._showSpend));
        this._elements.spendToggle.setAttribute('aria-label', actionLabel);
        this._elements.spendToggle.title = actionLabel;
    }

    async _toggleSpend() {
        // Flip at once: a second click before the save lands toggles back.
        const nextVisibility = !this._showSpend;
        this._showSpend = nextVisibility;
        this._syncSpendToggle();
        this._syncOpenAiCostVisibility();
        await this._saveSpendVisible(nextVisibility);
    }

    async _toggleDiagnosticActivities() {
        // Flip at once: a second click before the save lands toggles back.
        const nextVisibility = !this._showDiagnosticActivities;
        this._showDiagnosticActivities = nextVisibility;
        this._syncDiagnosticActivityToggle();
        this._render({ shouldScrollToBottom: true });
        await this._saveDiagnosticsVisible(nextVisibility);
    }

    _handlePointerMove(event) {
        const width = calculateAiChatPanelWidth({
            pointerClientX: event.clientX,
            viewportWidth: window.innerWidth,
        });
        this._applyPanelWidth(width);
    }

    _handleMessageContextMenu(event) {
        const target = event.target;
        if (!(target instanceof Element)) {
            return;
        }
        if (!this._elements.messages.contains(target)) {
            return;
        }
        const items = [];
        const copyableId = this._copyableResponseId(target);
        if (copyableId !== '') {
            items.push({
                id: 'copy-ai-response',
                label: 'Copy Response',
                icon: 'copy',
                enabled: true,
                onSelect: () => void this._copyAssistantMessage(copyableId),
            });
        }
        if (!this._isBusy && !this._isSummarizing && hasTurnsToSummarize(this._messages)) {
            items.push({
                id: 'summarize-ai-chat',
                label: 'Summarize Now',
                icon: 'collapse_all',
                enabled: true,
                onSelect: () => void this._summarizeNow(),
            });
        }
        if (items.length === 0) {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        showContextMenu({
            items,
            position: { x: event.clientX, y: event.clientY },
            onClose: null,
        });
    }

    // The phone shows the chat whatever the desktop's Show Chat says, so it asks for the models when
    // it slides the chat in, as showing the chat does on the desktop (phone-mode.js, showScreen).
    async loadModelsForPhone() {
        await this._loadModels();
    }

    // The phone's menu for a tapped answer (phone-mode.js; phone-same-app.md §5): Copy Response, as
    // the right-click menu has it, and Save as Note, which onSaveAsNote(messageId) carries out.
    // None for anything but a completed answer or summary.
    phoneAnswerMenuItems(target, onSaveAsNote) {
        if (!(target instanceof Element) || typeof onSaveAsNote !== 'function') {
            throw new Error('phoneAnswerMenuItems requires the tapped element and what Save as Note does');
        }
        if (!this._elements.messages.contains(target)) {
            return [];
        }
        const copyableId = this._copyableResponseId(target);
        if (copyableId === '') {
            return [];
        }
        return [
            { id: 'copy-ai-response', label: 'Copy Response', icon: 'copy', enabled: true, onSelect: () => void this._copyAssistantMessage(copyableId) },
            { id: 'save-ai-response', label: 'Save as Note', icon: 'add_top', enabled: true, onSelect: () => onSaveAsNote(copyableId) },
        ];
    }

    // An answer as a note, as Copy Response gets it: its HTML and its tags.
    async responseAsNote(messageId) {
        const clientId = ModeContext.clientId;
        if (typeof clientId !== 'string' || clientId === '') {
            throw new Error('An AI response as a note requires a client id');
        }
        const payload = await copyAiChatResponse({ messageId, clientId });
        if (!payload || typeof payload.html !== 'string' || typeof payload.tags !== 'string') {
            throw new Error('Copied AI response payload is malformed');
        }
        return { html: payload.html, tags: payload.tags };
    }

    // The completed answer or summary under the pointer, which Copy Response copies;
    // '' for anything else.
    _copyableResponseId(target) {
        const summary = target.closest('.ai-chat-summary[data-summary-id]');
        if (summary instanceof HTMLElement) {
            return summary.dataset.summaryId;
        }
        const article = target.closest('.ai-chat-message-assistant');
        if (!(article instanceof HTMLElement)) {
            return '';
        }
        const messageId = article.dataset.messageId;
        if (typeof messageId !== 'string' || messageId === '') {
            throw new Error('Assistant chat message is missing its message id');
        }
        const message = this._messages.find((candidate) => candidate.id === messageId);
        if (!message) {
            throw new Error(`Assistant chat message missing from controller state: ${messageId}`);
        }
        if (
            message.status !== 'complete'
            || message.content === ''
            || message.id.startsWith('local-')
        ) {
            return '';
        }
        return message.id;
    }

    async _copyAssistantMessage(messageId) {
        const clientId = ModeContext.clientId;
        if (typeof clientId !== 'string' || clientId === '') {
            throw new Error('Copying an AI response requires a client id');
        }
        try {
            const payload = await copyAiChatResponse({ messageId, clientId });
            if (
                !payload
                || typeof payload.html !== 'string'
                || typeof payload.plain_text !== 'string'
                || payload.tags !== '@ai'
            ) {
                throw new Error('Copied AI response payload is malformed');
            }
            await writeRenderedNoteToSystemClipboard({
                renderedHtml: payload.html,
                renderedPlainText: payload.plain_text,
                logger: Logger,
            });
            // A response is not a note: the note copied last stays first in the `[[` list.
            if (ModeContext.clipboardMode !== 'note') {
                ModeContext.setClipboardMode('note');
            }
        } catch (error) {
            rethrowUnexpectedError(error);
            if (!(error instanceof AiApiError)) {
                throw error;
            }
            this._appendLocalErrorPanel(error.message);
            throw error;
        }
    }

    _handleComposerPointerDown(event) {
        if (event.button !== 0 || this._composerHeightBeforePointerInteraction !== 0) {
            return;
        }
        this._composerHeightBeforePointerInteraction = Math.round(
            this._elements.input.getBoundingClientRect().height,
        );
        window.addEventListener('pointerup', this._handleComposerPointerUp, { once: true });
        window.addEventListener('pointercancel', this._handleComposerPointerUp, { once: true });
        window.addEventListener('blur', this._handleComposerPointerUp, { once: true });
    }

    _handleComposerPointerUp(event) {
        window.removeEventListener('pointerup', this._handleComposerPointerUp);
        window.removeEventListener('pointercancel', this._handleComposerPointerUp);
        window.removeEventListener('blur', this._handleComposerPointerUp);
        const heightBeforeInteraction = this._composerHeightBeforePointerInteraction;
        if (heightBeforeInteraction === 0) return;
        this._composerHeightBeforePointerInteraction = 0;
        if (event.type === 'pointercancel' || event.type === 'blur') {
            return;
        }
        const height = Math.round(this._elements.input.getBoundingClientRect().height);
        if (height === heightBeforeInteraction) {
            return;
        }
        if (
            !Number.isInteger(height)
            || height < AI_CHAT_COMPOSER_MINIMUM_HEIGHT
            || height > AI_CHAT_COMPOSER_MAXIMUM_HEIGHT
        ) {
            throw new Error('Rendered AI chat composer height is outside the persisted range');
        }
        void this._saveComposerHeight(height);
    }

    _handleResizerKeydown(event) {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
            return;
        }
        event.preventDefault();
        const currentWidth = this._elements.panel.getBoundingClientRect().width;
        let requestedWidth = currentWidth;
        if (event.key === 'ArrowLeft') {
            requestedWidth += RESIZER_KEYBOARD_STEP_PX;
        } else if (event.key === 'ArrowRight') {
            requestedWidth -= RESIZER_KEYBOARD_STEP_PX;
        } else if (event.key === 'Home') {
            requestedWidth = AI_CHAT_MINIMUM_WIDTH;
        } else {
            requestedWidth = calculateAiChatMaximumWidth(window.innerWidth);
        }
        const width = calculateAiChatPanelWidth({
            pointerClientX: window.innerWidth - requestedWidth,
            viewportWidth: window.innerWidth,
        });
        this._applyPanelWidth(width);
        void this._persistPanelWidth();
    }

    _handleWindowResize() {
        this._syncResizerAria();
    }

    _applyPanelWidth(width) {
        if (!Number.isFinite(width) || width <= 0) {
            throw new Error('_applyPanelWidth requires positive finite width');
        }
        document.documentElement.style.setProperty('--ai-chat-width', `${width}px`);
        this._setResizerAria(width);
    }

    _setResizerAria(width) {
        if (!Number.isFinite(width) || width <= 0) {
            throw new Error('_setResizerAria requires positive finite width');
        }
        this._elements.resizer.setAttribute('aria-valuenow', String(width));
        this._elements.resizer.setAttribute('aria-valuemin', String(AI_CHAT_MINIMUM_WIDTH));
        this._elements.resizer.setAttribute(
            'aria-valuemax',
            String(calculateAiChatMaximumWidth(window.innerWidth)),
        );
    }

    _syncResizerAria() {
        // A tab loaded in the background has no width yet: the resize that gives it one syncs it
        // (_handleWindowResize). It failed the start (2026-11-14, a tab reloaded behind another).
        if (window.innerWidth <= 0) {
            return;
        }
        let requestedWidth = this._elements.panel.getBoundingClientRect().width;
        if (requestedWidth <= 0) {
            requestedWidth = window.innerWidth / DEFAULT_PANEL_WIDTH_DIVISOR;
        }
        const width = calculateAiChatPanelWidth({
            pointerClientX: window.innerWidth - requestedWidth,
            viewportWidth: window.innerWidth,
        });
        this._setResizerAria(width);
    }

    _handlePointerUp() {
        document.body.classList.remove('ai-chat-resizing');
        window.removeEventListener('pointermove', this._handlePointerMove);
        window.removeEventListener('pointerup', this._handlePointerUp);
        window.removeEventListener('pointercancel', this._handlePointerUp);
        void this._persistPanelWidth();
    }

    async _persistPanelWidth() {
        const width = Math.round(this._elements.panel.getBoundingClientRect().width);
        if (!Number.isInteger(width) || width < AI_CHAT_MINIMUM_WIDTH || width > AI_CHAT_MAXIMUM_WIDTH) {
            throw new Error('Rendered AI chat width is outside the persisted range');
        }
        // Released where it was pressed (or a width that rounds to the saved one): nothing to
        // save, and the preferences refuse a value they already hold.
        if (width === this._getPanelWidth()) {
            return;
        }
        await this._savePanelWidth(width);
    }

    _hasModels() {
        return this._modelGroups.some((group) => group.models.length > 0);
    }

    _isModelAvailable(settings) {
        return this._modelGroups.some((group) => (
            group.provider === settings.provider && group.models.includes(settings.model)
        ));
    }

    _syncSettingsControls() {
        const settings = this._getSettings();
        if (!settings || typeof settings !== 'object') {
            throw new Error('AI settings snapshot missing');
        }
        this._elements.model.replaceChildren();
        const hasSelectedModel = this._isModelAvailable(settings);
        if (!this._hasModels()) {
            const option = document.createElement('option');
            option.value = '';
            option.textContent = 'No models';
            this._elements.model.appendChild(option);
        } else {
            // Each provider's models sit under its name, even when it is the only one.
            for (const group of this._modelGroups) {
                const parent = document.createElement('optgroup');
                parent.label = group.label;
                this._elements.model.appendChild(parent);
                for (const model of group.models) {
                    const option = document.createElement('option');
                    option.value = modelChoiceValue(group.provider, model);
                    option.textContent = model;
                    parent.appendChild(option);
                }
            }
            // A saved model that is no longer offered leaves the picker blank (no option has '').
            this._elements.model.value = hasSelectedModel ? modelChoiceValue(settings.provider, settings.model) : '';
        }

        const selectedModel = hasSelectedModel ? settings.model : '';
        const thinkingLevel = normalizeThinkingLevelForModel({
            model: selectedModel,
            thinkingLevel: settings.thinkingLevel,
        });
        this._elements.thinkingLevel.replaceChildren();
        for (const thinkingOption of AI_THINKING_LEVEL_OPTIONS) {
            const option = document.createElement('option');
            option.value = thinkingOption.value;
            option.textContent = thinkingOption.label;
            option.disabled = !isThinkingLevelAvailableForModel({
                model: selectedModel,
                thinkingLevel: thinkingOption.value,
            });
            this._elements.thinkingLevel.appendChild(option);
        }
        this._elements.thinkingLevel.value = thinkingLevel;
        this._elements.input.placeholder = hasSelectedModel
            ? `Message ${settings.model}…`
            : 'Select a model to start chatting…';
        this._syncComposerControlsDisabled();
        this._syncOpenAiCostVisibility();
    }

    // The estimated spend is a developer tool: the server offers it in development only
    // (data-shows-cost-estimate on the panel); elsewhere the $ never shows.
    _syncOpenAiCostVisibility() {
        const settings = this._getSettings();
        const isOpenAi = settings.provider === 'openai' && this._showsCostEstimate();
        // Spend keeps updating while hidden; the $ button only shows or hides it.
        let isSpendShown = false;
        if (isOpenAi) isSpendShown = this._showSpend;
        this._elements.openAiCost.hidden = !isSpendShown;
        this._elements.spendToggle.hidden = !isOpenAi;
        return isOpenAi;
    }

    // Show AI Developer Tools (the menu, off by default; command-palette-controller.js sets the
    // body's class). While it is off the eye is hidden, so diagnostics show nothing whatever the
    // eye was left at.
    _showsDeveloperTools() {
        return document.body.classList.contains('pref-show-ai-developer-tools');
    }

    _diagnosticsShown() {
        return this._showDiagnosticActivities && this._showsDeveloperTools();
    }

    _showsCostEstimate() {
        const offered = this._elements.panel.dataset.showsCostEstimate;
        if (offered !== 'true' && offered !== 'false') {
            throw new Error('AI chat panel missing data-shows-cost-estimate');
        }
        return offered === 'true';
    }

    _renderOpenAiCostSnapshot(snapshot) {
        validateOpenAiCostSnapshot(snapshot);
        this._elements.openAiCostAmount.textContent = formatOpenAiCostUsd(snapshot.estimated_cost_usd);
        this._elements.openAiUncachedInputTokens.textContent = (
            snapshot.uncached_input_tokens.toLocaleString()
        );
        this._elements.openAiCachedInputTokens.textContent = (
            snapshot.cached_input_tokens.toLocaleString()
        );
        this._elements.openAiCacheWriteTokens.textContent = (
            snapshot.cache_write_tokens.toLocaleString()
        );
        this._elements.openAiOutputTokens.textContent = (
            snapshot.output_tokens.toLocaleString()
        );
        this._elements.openAiCostReset.disabled = this._isResettingOpenAiCost;
    }

    async _refreshOpenAiCostSnapshot() {
        if (!this._syncOpenAiCostVisibility()) {
            return;
        }
        if (this._activeOpenAiCostRefresh !== null) {
            await this._activeOpenAiCostRefresh;
            return;
        }
        const refreshRequest = (async () => {
            try {
                const snapshot = await loadOpenAiCostSnapshot();
                this._renderOpenAiCostSnapshot(snapshot);
            } catch (error) {
            rethrowUnexpectedError(error);
                if (!(error instanceof AiApiError)) {
                    throw error;
                }
                Logger.logError('OpenAI cost estimate refresh failed', error);
            }
        })();
        const refresh = refreshRequest.finally(() => {
            if (this._activeOpenAiCostRefresh !== refresh) {
                throw new Error('OpenAI cost refresh promise changed during request');
            }
            this._activeOpenAiCostRefresh = null;
        });
        this._activeOpenAiCostRefresh = refresh;
        await refresh;
    }

    async _resetOpenAiCostSnapshot() {
        if (this._isResettingOpenAiCost) {
            return;
        }
        if (!this._syncOpenAiCostVisibility()) {
            throw new Error('OpenAI cost can only be reset for the OpenAI provider');
        }
        if (this._activeOpenAiCostRefresh !== null) {
            await this._activeOpenAiCostRefresh;
        }
        this._isResettingOpenAiCost = true;
        this._elements.openAiCostReset.disabled = true;
        try {
            const snapshot = await resetOpenAiCostSnapshot();
            this._renderOpenAiCostSnapshot(snapshot);
        } catch (error) {
            rethrowUnexpectedError(error);
            if (!(error instanceof AiApiError)) {
                throw error;
            }
            this._appendLocalErrorPanel(error.message);
            throw error;
        } finally {
            this._isResettingOpenAiCost = false;
            this._elements.openAiCostReset.disabled = false;
        }
    }

    _syncComposerControlsDisabled() {
        const settings = this._getSettings();
        const hasModel = this._isModelAvailable(settings);
        let isModelDisabled = this._isBusy;
        if (this._isLoadingModels) {
            isModelDisabled = true;
        }
        if (!this._hasModels()) {
            isModelDisabled = true;
        }
        this._elements.model.disabled = isModelDisabled;

        let isThinkingLevelDisabled = this._isBusy;
        if (this._isLoadingModels) {
            isThinkingLevelDisabled = true;
        }
        if (!hasModel) {
            isThinkingLevelDisabled = true;
        }
        this._elements.thinkingLevel.disabled = isThinkingLevelDisabled;

        // Stop for this view's answer, or for one another view's Send is writing while nothing is
        // typed here (with a question typed, Send queues it: multi-view step 5, cases 6 and 7).
        const isStop = [this._isBusy, this._isStopForAnswerElsewhere()].includes(true);
        this._elements.send.textContent = isStop ? 'Stop' : 'Send';
        this._elements.send.classList.toggle('is-stop', isStop);
        let isSendDisabled = false;
        if (this._isSummarizing) {
            isSendDisabled = true;
        }
        if (!this._isBusy) {
            if (this._isLoadingModels) {
                isSendDisabled = true;
            }
            if (!this._hasModels()) {
                isSendDisabled = true;
            }
            if (!hasModel) {
                isSendDisabled = true;
            }
        }
        this._elements.send.disabled = isSendDisabled;
    }

    async _loadModels() {
        if (this._isLoadingModels || this._isBusy) {
            return;
        }
        this._isLoadingModels = true;
        this._syncComposerControlsDisabled();
        const settings = this._getSettings();
        try {
            const groups = validateModelGroups(await listAiModelChoices(settings.provider));
            if (!stateValuesEqual(this._modelGroups, groups)) this._modelGroups = groups;
            if (this._isModelAvailable(settings)) {
                const thinkingLevel = normalizeThinkingLevelForModel({
                    model: settings.model,
                    thinkingLevel: settings.thinkingLevel,
                });
                if (thinkingLevel !== settings.thinkingLevel) {
                    await this._saveSettings({
                        provider: settings.provider,
                        model: settings.model,
                        thinkingLevel,
                    });
                }
            }
        } catch (error) {
            rethrowUnexpectedError(error);
            if (!(error instanceof AiApiError)) {
                throw error;
            }
            if (this._modelGroups.length > 0) this._modelGroups = [];
            this._appendLocalErrorPanel(error.message);
        } finally {
            this._isLoadingModels = false;
            this._syncSettingsControls();
        }
        // The meter needs the chosen AI, known only now.
        await this._refreshHistoryMeter();
    }

    async _selectModel() {
        const settings = this._getSettings();
        // Picking a model picks its provider too.
        const { provider, model } = parseModelChoiceValue(this._elements.model.value);
        const thinkingLevel = normalizeThinkingLevelForModel({
            model,
            thinkingLevel: settings.thinkingLevel,
        });
        await this._saveSettings({
            provider,
            model,
            thinkingLevel,
        });
        // Another AI may have another context, so another budget.
        await this._refreshHistoryMeter();
        this._elements.input.focus();
    }

    async _selectThinkingLevel() {
        const settings = this._getSettings();
        const thinkingLevel = normalizeThinkingLevelForModel({
            model: settings.model,
            thinkingLevel: this._elements.thinkingLevel.value,
        });
        await this._saveSettings({
            provider: settings.provider,
            model: settings.model,
            thinkingLevel,
        });
        this._elements.input.focus();
    }

    // isForChangeElsewhere: a load for another view's change (multi-view step 5). It keeps the
    // Thinking and References the user opened here (principle 4), and is dropped when this view
    // started a Send or a Clear while it loaded: that turn shown here is newer than the load.
    async _loadSession({ shouldScrollToBottom, isForChangeElsewhere }) {
        if (typeof shouldScrollToBottom !== 'boolean' || typeof isForChangeElsewhere !== 'boolean') {
            throw new Error('_loadSession requires boolean scroll and change behavior');
        }
        try {
            const payload = await loadAiChatSession();
            // This view's own question waiting its turn stays at the end, the stream writing into it.
            const isOwnTurnWaiting = this._isBusy && this._waitingAssistantId !== '';
            if (isForChangeElsewhere && ((this._isBusy && !isOwnTurnWaiting) || this._isClearingSession)) {
                return;
            }
            const keepsOwnWaitingTurn = isForChangeElsewhere && isOwnTurnWaiting;
            if (!payload || !Array.isArray(payload.messages) || !Array.isArray(payload.summaries)) {
                throw new Error('AI chat session response missing messages or summaries');
            }
            const summaries = payload.summaries.map(validateSummary);
            // A load for a change elsewhere that brings nothing new draws nothing: a redraw would
            // close a menu open on an answer (found 2026-11-15: this view's own summary changed the
            // chat's mark, and the next live check reloaded the chat under the user's right-click).
            let isChanged = false;
            if (!stateValuesEqual(this._summaries, summaries)) {
                this._summaries = summaries;
                isChanged = true;
            }
            if (!isForChangeElsewhere && this._expandedThinkingMessageIds.size > 0) this._expandedThinkingMessageIds.clear();
            if (!isForChangeElsewhere && this._expandedReferenceMessageIds.size > 0) this._expandedReferenceMessageIds.clear();
            const placed = placeRefusedTurns(payload.messages.map(validateMessage), this._refusedTurns);
            // Turns whose earlier message the server trimmed go with it.
            if (placed.keptTurns.length !== this._refusedTurns.length) {
                this._refusedTurns = placed.keptTurns;
                isChanged = true;
            }
            if (keepsOwnWaitingTurn) {
                // Only the messages before it change: the stream writes into the turn's own objects,
                // which a new list would replace with copies.
                const earlierCount = this._messages.length - MESSAGES_PER_TURN;
                if (!stateValuesEqual(this._messages.slice(0, earlierCount), placed.messages)) {
                    this._messages.splice(0, earlierCount, ...placed.messages);
                    isChanged = true;
                }
            } else if (!stateValuesEqual(this._messages, placed.messages)) {
                this._messages = placed.messages;
                isChanged = true;
            }
            if (isForChangeElsewhere && !isChanged) return;
            this._render({ shouldScrollToBottom });
            await queueMermaidDiagramRendering(this._elements.messages);
            await this._refreshHistoryMeter();
        } catch (error) {
            rethrowUnexpectedError(error);
            if (!(error instanceof AiApiError)) {
                throw error;
            }
            this._appendLocalErrorPanel(error.message);
            throw error;
        }
    }

    // --- One conversation live in every view (multi-view editing step 5) -----------------------

    _isStopForAnswerElsewhere() {
        return !this._isBusy && this._isAnsweringElsewhere && this._elements.input.value.trim() === '';
    }

    async _applyLiveState(state, askedAtMs) {
        if (!Number.isFinite(askedAtMs)) {
            throw new Error('A live state says when it was asked');
        }
        const waiting = state.waiting.filter((each) => !each.isOwn);
        const isWaitingChanged = !stateValuesEqual(this._liveWaiting, waiting);
        if (isWaitingChanged) this._liveWaiting = waiting;
        const isAnsweringElsewhere = state.isAnswering && !this._isBusy;
        if (this._isAnsweringElsewhere !== isAnsweringElsewhere) this._isAnsweringElsewhere = isAnsweringElsewhere;
        this._syncQuestionBoxLock(state.composer);
        this._syncAiQuestion(state.question, askedAtMs);
        this._syncComposerControlsDisabled();
        const isMarkChanged = state.mark !== this._liveMark;
        if (isMarkChanged) this._liveMark = state.mark;
        // This view's own answer shows as it streams; a summary or a clear here loads it when done.
        const isOwnTurnWaiting = this._isBusy && this._waitingAssistantId !== '';
        const isFreeToShow = [!this._isBusy, isOwnTurnWaiting].includes(true);
        const canLoad = isFreeToShow && !this._isClearingSession && this._activeSummary === null;
        if (isMarkChanged && canLoad) {
            await this._loadSession({ shouldScrollToBottom: false, isForChangeElsewhere: true });
            return;
        }
        if (isWaitingChanged) this._render({ shouldScrollToBottom: false });
    }

    // Another view types a question (case 11): this box shows its text and cannot be typed in,
    // its tooltip says where; when it ends, this view's own draft comes back.
    _syncQuestionBoxLock(composer) {
        const input = this._elements.input;
        if (!Object.hasOwn(composer, 'where')) {
            if (this._composerLockWhere === '') return;
            this._composerLockWhere = '';
            input.readOnly = false;
            input.classList.remove('is-question-locked');
            input.removeAttribute('title');
            input.value = this._draftBeforeLock;
            if (this._draftBeforeLock !== '') this._draftBeforeLock = '';
            return;
        }
        if (typeof composer.where !== 'string' || typeof composer.text !== 'string') {
            throw new Error('A question typed elsewhere says where and its text');
        }
        if (this._composerLockWhere === '' && this._draftBeforeLock !== input.value) {
            this._draftBeforeLock = input.value;
        }
        if (this._composerLockWhere !== composer.where) this._composerLockWhere = composer.where;
        input.readOnly = true;
        input.classList.add('is-question-locked');
        input.title = `Being typed ${composer.where}`;
        if (input.value !== composer.text) input.value = composer.text;
    }

    _handleQuestionTyped() {
        this._syncComposerControlsDisabled();
        if (this._composerLockWhere !== '') return;
        if (!this._hasTypedQuestion) this._hasTypedQuestion = true;
        window.clearTimeout(this._questionTypedTimer);
        this._questionTypedTimer = window.setTimeout(() => {
            this._questionTypedTimer = 0;
            // Refused: another view types a question (the box locks here at the next state).
            void sendAiQuestionTyped(this._elements.input.value).catch((error) => {
                rethrowUnexpectedError(error);
                if (!(error instanceof AiApiError)) throw error;
            });
        }, QUESTION_TYPED_SHARE_MS);
    }

    _handleQuestionBoxLeft() {
        void this._releaseQuestionBox();
    }

    async _releaseQuestionBox() {
        if (this._questionTypedTimer !== 0) {
            window.clearTimeout(this._questionTypedTimer);
            this._questionTypedTimer = 0;
        }
        if (!this._hasTypedQuestion) return;
        this._hasTypedQuestion = false;
        await releaseAiQuestionBox().catch((error) => {
            rethrowUnexpectedError(error);
            if (!(error instanceof AiApiError)) throw error;
        });
    }

    // The AI's question (case 9). A view whose Send is not the one answering shows it on its own
    // card; any view's card goes once a state asked after it opened shows it answered.
    _syncAiQuestion(question, askedAtMs) {
        const streamCard = this._streamQuestionCard;
        if (streamCard !== null && askedAtMs > streamCard.openedAtMs
            && (question === null || question.question_id !== streamCard.questionId)) {
            streamCard.controller.abort();
        }
        const shown = this._remoteQuestion;
        if (shown !== null && askedAtMs > shown.openedAtMs
            && (question === null || question.question_id !== shown.questionId)) {
            shown.controller.abort();
        }
        if (this._isBusy || question === null) return;
        if (this._remoteQuestion !== null && this._remoteQuestion.questionId === question.question_id) return;
        const anchor = this._messages.findLast((message) => message.role === 'assistant');
        if (anchor === undefined) return;
        this._ensureOperationPanel(anchor.id);
        const controller = new AbortController();
        this._remoteQuestion = { questionId: question.question_id, controller, openedAtMs: performance.now() };
        const card = question.kind === CONFIRMATION_QUESTION_KIND
            ? showConfirmationCard({ event: question, host: this._bulkPanel, signal: controller.signal })
            : showScopeQuestionCard({ event: question, host: this._bulkPanel, signal: controller.signal });
        void card.then(async () => {
            if (this._remoteQuestion !== null && this._remoteQuestion.controller === controller) this._remoteQuestion = null;
            this._removeOperationPanelIfEmpty();
            // Asked in another view and answered: this view's app, held while its card showed, is free.
            await releaseChangeQuestionHold();
        });
    }

    async _clearSession() {
        if (this._isClearingSession) {
            return;
        }
        this._isClearingSession = true;
        this._render({ shouldScrollToBottom: true });
        try {
            // A summary being made lands first, then goes with the rest of the chat.
            if (this._activeSummary !== null) {
                await this._activeSummary;
            }
            if (this._isBusy) {
                const activeRequestCompletion = this._activeChatCompletion;
                if (!(activeRequestCompletion instanceof Promise)) {
                    throw new Error('Busy AI chat is missing its completion promise');
                }
                this._cancelActiveRequest();
                await activeRequestCompletion;
            }
            // Any view clears it for all (multi-view step 5, case 8): the answer another view's
            // Send is writing stops and the waiting questions go first.
            await stopAiChatAnswer({ dropsWaiting: true });
            await waitUntilNoAnswerIsWritten();
            await clearAiChatSession();
        } catch (error) {
            rethrowUnexpectedError(error);
            if (!(error instanceof AiApiError)) {
                throw error;
            }
            this._appendLocalErrorPanel(error.message);
            throw error;
        } finally {
            this._isClearingSession = false;
        }
        if (this._expandedThinkingMessageIds.size > 0) this._expandedThinkingMessageIds.clear();
        if (this._expandedReferenceMessageIds.size > 0) this._expandedReferenceMessageIds.clear();
        if (this._messages.length > 0) this._messages = [];
        if (this._summaries.length > 0) this._summaries = [];
        if (this._expandedSummaryIds.size > 0) this._expandedSummaryIds.clear();
        if (this._refusedTurns.length > 0) this._refusedTurns = [];
        this._render({ shouldScrollToBottom: true });
        await this._refreshHistoryMeter();
        await AgentDebugView.refreshIfOpen();
        this._elements.input.focus();
    }

    // The line under the header (ai-chat-text-sent.js): how much text this chat has sent and
    // received, with the chosen provider's usage page. Refreshed whenever the meter is: on
    // opening, after each answer, after Clear Chat and when the AI is changed.
    async _refreshTextSent() {
        this._textSentRequest += 1;
        const request = this._textSentRequest;
        const counts = validateTextCounts(await loadAiTextCounts());
        if (request !== this._textSentRequest) return;
        renderTextSent(this._elements.textSent, counts, this._getSettings().provider);
    }

    // The history meter above the message box (ai-chat-history-meter.js), for the chosen
    // AI: its context sets the budget. Hidden while no AI model is available.
    async _refreshHistoryMeter() {
        await this._refreshTextSent();
        this._historyMeterRequest += 1;
        const request = this._historyMeterRequest;
        const settings = this._getSettings();
        if (!this._isModelAvailable(settings)) {
            this._elements.historyMeter.hidden = true;
            return;
        }
        const meter = validateHistoryMeter(await loadAiHistoryMeter({ provider: settings.provider }));
        if (request !== this._historyMeterRequest) return;
        renderHistoryMeter(this._elements.historyMeter, meter);
    }

    async _submitMessage() {
        if (CommandGate.isBusy()) return;
        if (this._isSummarizing) {
            showChatNotice('Wait for the summary to finish', 'info');
            return;
        }
        if (this._isBusy) {
            return;
        }
        if (this._isLoadingModels) {
            return;
        }
        if (!this._hasModels()) {
            this._appendLocalErrorPanel('No AI models are available.');
            return;
        }
        const message = this._elements.input.value;
        if (message.trim() === '') {
            return;
        }
        const settings = this._getSettings();
        const scope = captureActiveAgentScope();
        const selectedNoteId = ModeContext.isEditing ? ModeContext.currentNoteId : '';
        const showDiagnostics = this._diagnosticsShown();
        if (!this._isModelAvailable(settings)) {
            this._appendLocalErrorPanel('Select an available AI model first.');
            return;
        }

        // Where this turn goes back if MetaList refuses it.
        const afterMessageId = lastServerMessageId(this._messages);
        // The count keeps two Sends in one millisecond apart.
        this._localTurnCount += 1;
        const localTurnId = `${LOCAL_MESSAGE_ID_PREFIX}${Date.now()}-${this._localTurnCount}`;
        this._messages.push(
            {
                id: `${localTurnId}-user`,
                role: 'user',
                content: message,
                rendered_content: '',
                thinking: '',
                rendered_thinking: '',
                status: 'complete',
                error: '',
                provider: settings.provider,
                model: settings.model,
                visibility: SUMMARY_VISIBILITY_SENT,
                activities: [],
            },
            {
                id: `${localTurnId}-assistant`,
                role: 'assistant',
                content: '',
                rendered_content: '',
                thinking: '',
                rendered_thinking: '',
                status: 'streaming',
                error: '',
                provider: settings.provider,
                model: settings.model,
                visibility: SUMMARY_VISIBILITY_SENT,
                activities: [],
            },
        );
        // The list keeps its own copies: stream into those, not into the literals above.
        const [userMessage, assistantMessage] = this._messages.slice(-MESSAGES_PER_TURN);
        if (this._activeChatAbortController !== null) {
            throw new Error('AI chat abort controller already exists');
        }
        if (this._activeChatCompletion !== null) {
            throw new Error('AI chat completion promise already exists');
        }
        const abortController = new AbortController();
        this._activeChatAbortController = abortController;
        let resolveActiveChatCompletion;
        const activeChatCompletion = new Promise((resolve) => {
            resolveActiveChatCompletion = resolve;
        });
        if (typeof resolveActiveChatCompletion !== 'function') {
            throw new Error('AI chat completion resolver was not initialized');
        }
        this._activeChatCompletion = activeChatCompletion;
        this._elements.input.value = '';
        // Sent: the other views may type a question again (multi-view step 5, case 11).
        void this._releaseQuestionBox();
        this._setBusy(true);
        this._startThinkingFeedback();
        this._render({ shouldScrollToBottom: true });

        let wasCancelled = false;
        // Stop from another view ended this answer (multi-view step 5, case 7): the stream may then
        // end abruptly, which is no failure; the saved turn is loaded as for any answer.
        let wasStoppedElsewhere = false;
        let didStartChat = false;
        // The request failed (the server refused it, or could not be reached): the
        // server has no record of this turn, so the turn shown here, with its
        // error, is the only one, and reloading the session would erase it.
        let didRequestFail = false;
        try {
            if (selectedNoteId !== '') {
                await CommandGate.run('ai.save_selected_note', () => actionSaveNote(selectedNoteId));
            }
            abortController.signal.throwIfAborted();
            didStartChat = true;
            await streamAiChat({
                settings,
                message,
                scope,
                selectedNoteId,
                showDiagnostics,
                signal: abortController.signal,
                onEvent: async (event) => {
                    // Waiting behind another view's answer (multi-view step 5, case 6): the
                    // working indicator says so until the turn comes.
                    if (event.type === 'waiting') {
                        if (this._waitingAssistantId !== assistantMessage.id) this._waitingAssistantId = assistantMessage.id;
                        this._render({ shouldScrollToBottom: true });
                        return;
                    }
                    if (this._waitingAssistantId !== '') this._waitingAssistantId = '';
                    if (event.type === 'stopped') {
                        wasStoppedElsewhere = true;
                        return;
                    }
                    if (event.type === 'menu_open') {
                        await executeAgentMenuRequest({ event, signal: abortController.signal,
                            openMenu: this._openMenu, acknowledge: acknowledgeAgentMenu });
                        return;
                    }
                    if (event.type === 'bulk_question' && event.kind === CONFIRMATION_QUESTION_KIND) {
                        this._ensureOperationPanel(assistantMessage.id);
                        // Its own signal: the card also goes when another view answers it (case 9).
                        const cardController = new AbortController();
                        abortController.signal.addEventListener('abort', () => cardController.abort(), { once: true });
                        this._streamQuestionCard = {
                            questionId: event.question_id, controller: cardController, openedAtMs: performance.now(),
                        };
                        // Not awaited: the server waits for the answer, and Stop must still end the stream.
                        void showConfirmationCard({ event, host: this._bulkPanel, signal: cardController.signal })
                            .then(() => {
                                if (this._streamQuestionCard !== null) this._streamQuestionCard = null;
                                this._removeOperationPanelIfEmpty();
                            });
                    } else if (event.type.startsWith('bulk_')) {
                        const needsBulkPanel = ['bulk_question', 'bulk_progress'].includes(event.type);
                        if (needsBulkPanel) this._ensureOperationPanel(assistantMessage.id);
                        handleBulkEvent(event, abortController, this._bulkPanel);
                        if (event.type === 'bulk_complete' && bulkProgressEndsAtCompletion()) {
                            await closeBulkProgress();
                            this._removeBulkPanel();
                        }
                    } else if (event.type === 'action_status') {
                        assistantMessage.activities.push({
                            sequence: assistantMessage.activities.length + 1,
                            action: event.action,
                            status: event.status,
                            label: event.label,
                            approx_input_tokens: event.approx_input_tokens,
                            output_tokens_received: event.output_tokens_received,
                            duration_ms: event.duration_ms,
                            received_at_ms: Date.now(),
                        });
                        void AgentDebugView.refreshIfOpen();
                    } else if (event.type === 'thinking_delta') {
                        assistantMessage.thinking += event.text;
                        if (assistantMessage.rendered_thinking !== event.rendered_text) assistantMessage.rendered_thinking = event.rendered_text;
                    } else if (event.type === 'content_delta') {
                        this._stopThinkingFeedback();
                        if (assistantMessage.content === '' && this._expandedThinkingMessageIds.has(assistantMessage.id)) {
                            this._expandedThinkingMessageIds.delete(assistantMessage.id);
                        }
                        assistantMessage.content += event.text;
                        if (assistantMessage.rendered_content !== event.rendered_text) assistantMessage.rendered_content = event.rendered_text;
                    } else if (event.type === 'done') {
                        // The authoritative final snapshot can match the last streamed delta.
                        if (assistantMessage.content !== event.content) assistantMessage.content = event.content;
                        if (assistantMessage.rendered_content !== event.rendered_content) assistantMessage.rendered_content = event.rendered_content;
                        assistantMessage.status = 'complete';
                        void AgentDebugView.refreshIfOpen();
                    } else if (event.type === 'error') {
                        assistantMessage.status = 'error';
                        assistantMessage.error = event.message;
                        void AgentDebugView.refreshIfOpen();
                    } else {
                        throw new Error(`Unknown AI chat event: ${event.type}`);
                    }
                    const shouldScrollToBottom = event.type !== 'done';
                    this._render({ shouldScrollToBottom });
                    if (
                        settings.provider === 'openai'
                        && (
                            (event.type === 'action_status' && event.status === 'completed')
                            || event.type === 'bulk_progress'
                            || event.type === 'bulk_complete'
                            || event.type === 'done'
                            || event.type === 'error'
                        )
                    ) {
                        void this._refreshOpenAiCostSnapshot();
                    }
                },
            });
        } catch (error) {
            rethrowUnexpectedError(error);
            if (abortController.signal.aborted) {
                wasCancelled = true;
                assistantMessage.activities.push({
                    sequence: assistantMessage.activities.length + 1,
                    action: 'cancel',
                    status: 'completed',
                    label: 'Cancelled by user',
                    approx_input_tokens: 0,
                    output_tokens_received: 0,
                    duration_ms: 0,
                });
                assistantMessage.status = 'error';
                assistantMessage.error = 'Cancelled by user';
                this._render({ shouldScrollToBottom: true });
            } else if (wasStoppedElsewhere && (error instanceof HttpRequestError || isNetworkTransportError(error))) {
                // The answer was stopped from another view; the stream's end is part of that.
            } else if (error instanceof HttpRequestError || isNetworkTransportError(error)) {
                didRequestFail = true;
                assistantMessage.status = 'error';
                assistantMessage.error = error.message;
                if (error instanceof AiChatRefusedError) {
                    this._refusedTurns.push({ afterMessageId, messages: [userMessage, assistantMessage] });
                }
                this._render({ shouldScrollToBottom: true });
            } else {
                throw error;
            }
        } finally {
            await closeBulkProgress();
            if (this._bulkPanel !== null) this._removeBulkPanel();
            this._stopThinkingFeedback();
            if (this._activeChatAbortController !== abortController) {
                throw new Error('AI chat abort controller changed during request');
            }
            this._activeChatAbortController = null;
            if (this._activeChatCompletion !== activeChatCompletion) {
                throw new Error('AI chat completion promise changed during request');
            }
            this._activeChatCompletion = null;
            if (this._waitingAssistantId !== '') this._waitingAssistantId = '';
            this._setBusy(false);
            resolveActiveChatCompletion();
            // Refresh cost only after the chat is idle again: this network call can
            // fail (for example while the server restarts), and failing before the
            // busy reset left the composer silently ignoring every later Send.
            if (settings.provider === 'openai') {
                await this._refreshOpenAiCostSnapshot();
            }
        }
        if (!wasCancelled && didStartChat && !didRequestFail) {
            await this._loadSession({ shouldScrollToBottom: false, isForChangeElsewhere: false });
        }
        this._elements.input.focus();
    }

    _cancelActiveRequest() {
        if (!this._isBusy || this._activeChatAbortController === null) {
            throw new Error('Cannot cancel when no AI chat request is active');
        }
        if (this._activeChatAbortController.signal.aborted) {
            return;
        }
        const assistantMessage = this._messages[this._messages.length - 1];
        validateMessage(assistantMessage);
        assistantMessage.activities.push(cancellingActivity(assistantMessage.activities.length + 1));
        this._activeChatAbortController.abort();
        this._elements.send.textContent = 'Stopping…';
        this._elements.send.disabled = true;
        this._render({ shouldScrollToBottom: true });
    }

    _setBusy(isBusy) {
        if (typeof isBusy !== 'boolean') {
            throw new Error('_setBusy requires boolean');
        }
        this._isBusy = isBusy;
        this._syncComposerControlsDisabled();
    }

    _startThinkingFeedback() {
        if (this._thinkingTimerId !== 0 || this._thinkingStartedAtMs !== 0) {
            throw new Error('Thinking feedback timer is already running');
        }
        this._thinkingStartedAtMs = Date.now();
        this._thinkingTimerId = window.setInterval(() => {
            this._syncThinkingElapsed();
        }, MS_PER_SECOND);
    }

    _stopThinkingFeedback() {
        // First content ends the timer; later deltas and request cleanup find it stopped.
        if (this._thinkingTimerId === 0) return;
        window.clearInterval(this._thinkingTimerId);
        this._thinkingTimerId = 0;
        this._thinkingStartedAtMs = 0;
    }

    _formatThinkingElapsed() {
        if (this._thinkingStartedAtMs === 0) {
            return '';
        }
        const elapsedSeconds = Math.floor((Date.now() - this._thinkingStartedAtMs) / MS_PER_SECOND);
        return elapsedSeconds < 1 ? '' : `${elapsedSeconds}s`;
    }

    _syncThinkingElapsed() {
        const elapsed = this._formatThinkingElapsed();
        for (const element of this._elements.messages.querySelectorAll(
            '.ai-chat-thinking-elapsed',
        )) {
            element.textContent = elapsed;
        }
        for (const element of this._elements.messages.querySelectorAll(
            '.ai-chat-activity-elapsed.is-live',
        )) {
            const baseDurationMs = Number(element.dataset.baseDurationMs);
            const receivedAtMs = Number(element.dataset.receivedAtMs);
            if (!Number.isFinite(baseDurationMs) || !Number.isFinite(receivedAtMs)) {
                throw new Error('Live AI activity duration metadata is invalid');
            }
            element.textContent = this._formatActivityDuration(
                baseDurationMs + (Date.now() - receivedAtMs),
            );
        }
    }

    _formatActivityDuration(durationMs) {
        if (!Number.isFinite(durationMs) || durationMs < 0) {
            throw new Error('Activity duration must be non-negative and finite');
        }
        if (durationMs < MS_PER_SECOND) {
            return `${Math.round(durationMs)}ms`;
        }
        if (durationMs < MS_PER_MINUTE) {
            return `${(durationMs / MS_PER_SECOND).toFixed(1)}s`;
        }
        const totalSeconds = Math.floor(durationMs / MS_PER_SECOND);
        const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
        const seconds = totalSeconds % SECONDS_PER_MINUTE;
        return `${minutes}m ${twoDigits(seconds)}s`;
    }

    _appendLocalErrorPanel(message) {
        if (typeof message !== 'string' || message === '') {
            throw new Error('_appendLocalErrorPanel requires a non-empty message');
        }
        this._localMessageSequence += 1;
        const settings = this._getSettings();
        this._messages.push({
            id: `local-error-${Date.now()}-${this._localMessageSequence}`,
            role: 'assistant',
            content: '',
            rendered_content: '',
            thinking: '',
            rendered_thinking: '',
            status: 'error',
            error: message,
            provider: settings.provider,
            model: settings.model,
            // As every message carries one since long chats (ai-chat-summaries.js); local, as
            // the turn's own local messages are.
            visibility: SUMMARY_VISIBILITY_SENT,
            activities: [],
        });
        this._render({ shouldScrollToBottom: true });
    }

    _ensureOperationPanel(assistantMessageId) {
        if (this._bulkPanel !== null) {
            if (this._bulkPanelAnchorMessageId !== assistantMessageId) {
                throw new Error('AI chat operation panel belongs to another message');
            }
            return;
        }
        this._bulkPanel = document.createElement('div');
        this._bulkPanel.className = 'ai-chat-message ai-chat-message-assistant ai-chat-operation-card';
        this._bulkPanelAnchorMessageId = assistantMessageId;
        this._elements.messages.append(this._bulkPanel);
    }

    _removeOperationPanelIfEmpty() {
        // The request may already have ended and removed the panel.
        if (this._bulkPanel === null || this._bulkPanel.childElementCount > 0) return;
        this._removeBulkPanel();
        this._render({ shouldScrollToBottom: true });
    }

    _removeBulkPanel() {
        if (this._bulkPanel === null || this._bulkPanelAnchorMessageId === '') {
            throw new Error('AI chat operation panel is not active');
        }
        this._bulkPanel.remove();
        this._bulkPanel = null;
        this._bulkPanelAnchorMessageId = '';
    }

    _render({ shouldScrollToBottom }) {
        if (typeof shouldScrollToBottom !== 'boolean') {
            throw new Error('_render requires boolean scroll behavior');
        }
        // What the user is reading stays where it is, whatever appears above it (a summary).
        const anchor = this._readingAnchor();
        for (const child of Array.from(this._elements.messages.children)) {
            if (child !== this._bulkPanel) child.remove();
        }
        const renderedMessages = [];
        for (const item of conversationItems(this._messages, this._summaries)) {
            if (item.kind === 'summary') {
                renderedMessages.push({ messageId: item.summary.id, element: this._renderSummary(item.summary) });
                continue;
            }
            if (item.kind === 'held-back-divider') {
                renderedMessages.push({ messageId: item.id, element: this._renderHeldBackDivider(item.id) });
                continue;
            }
            const message = item.message;
            validateMessage(message);
            const article = document.createElement('article');
            article.className = `ai-chat-message ai-chat-message-${message.role}`;
            article.dataset.messageId = message.id;
            // Grey and italic once only a summary stands for it; unmarked when held back
            // (the divider below the held-back turns says so).
            article.classList.toggle('is-summarized', message.visibility === 'summarized');

            if (
                this._diagnosticsShown()
                && message.role === 'assistant'
                && message.activities.length > 0
            ) {
                article.appendChild(this._renderActivities(message, 'diagnostic'));
            }
            if (!this._diagnosticsShown() && message.role === 'assistant') {
                const persistentActivities = selectPersistentNonDiagnosticActivities(
                    message.activities,
                );
                if (persistentActivities.length > 0) {
                    article.appendChild(this._renderActivities({
                        ...message,
                        status: 'complete',
                        activities: persistentActivities,
                    }, 'persistent'));
                }
            }
            if (
                !this._diagnosticsShown()
                && message.role === 'assistant'
                && message.status === 'streaming'
                && message.content === ''
                && this._bulkPanel === null
            ) {
                article.appendChild(this._renderWorkingIndicator(message.id === this._waitingAssistantId ? 'Waiting' : 'Working'));
            }

            if (message.role === 'assistant' && message.thinking !== '') {
                const hasThinkingText = true;
                const isActivelyThinking = message.status === 'streaming' && message.content === '';
                const thinking = document.createElement(hasThinkingText ? 'details' : 'div');
                thinking.className = 'ai-chat-thinking';
                if (hasThinkingText) {
                    let shouldOpenThinking = isActivelyThinking;
                    if (this._expandedThinkingMessageIds.has(message.id)) {
                        shouldOpenThinking = true;
                    }
                    thinking.open = shouldOpenThinking;
                    thinking.addEventListener('toggle', () => {
                        if (isActivelyThinking) {
                            return;
                        }
                        rememberOpenState(this._expandedThinkingMessageIds, message.id, thinking.open);
                    });
                }
                const heading = document.createElement(hasThinkingText ? 'summary' : 'div');
                heading.className = 'ai-chat-thinking-heading';
                // Until the provider's first signal, say so: a network stall is not thinking.
                const waitingLabel = isActivelyThinking ? isWaitingForProvider(message.activities) : '';
                const headingLabel = waitingLabel === '' ? 'Thinking' : waitingLabel;
                heading.textContent = headingLabel;
                if (isActivelyThinking) {
                    thinking.classList.add('is-streaming');
                    heading.setAttribute('aria-label', `${headingLabel}…`);
                    const dots = document.createElement('span');
                    dots.className = 'ai-chat-thinking-dots';
                    dots.setAttribute('aria-hidden', 'true');
                    for (let index = 0; index < THINKING_DOT_COUNT; index += 1) {
                        const dot = document.createElement('span');
                        dot.textContent = '.';
                        dots.appendChild(dot);
                    }
                    heading.appendChild(dots);
                    const elapsed = document.createElement('span');
                    elapsed.className = 'ai-chat-thinking-elapsed';
                    elapsed.textContent = this._formatThinkingElapsed();
                    elapsed.setAttribute('aria-hidden', 'true');
                    heading.appendChild(elapsed);
                }
                thinking.appendChild(heading);
                if (hasThinkingText) {
                    const thinkingText = document.createElement('div');
                    thinkingText.className = 'ai-chat-thinking-content meta-markdown';
                    thinkingText.setAttribute('data-markdown-rendered', 'true');
                    if (message.rendered_thinking === '') {
                        thinkingText.textContent = message.thinking;
                    } else {
                        thinkingText.innerHTML = serverRenderedHtml(message.rendered_thinking);
                    }
                    thinking.appendChild(thinkingText);
                }
                article.appendChild(thinking);
            }

            if (message.content !== '') {
                const content = document.createElement('div');
                content.className = 'ai-chat-message-content';
                if (message.role === 'assistant' && message.rendered_content !== '') {
                    content.classList.add('meta-markdown');
                    content.setAttribute('data-markdown-rendered', 'true');
                    content.innerHTML = serverRenderedHtml(message.rendered_content);
                } else {
                    content.textContent = message.content;
                }
                this._replaceTagProposalReferenceDisclosure(content, message);
                const referenceDisclosure = content.querySelector(
                    'details.ai-chat-references-disclosure',
                );
                if (referenceDisclosure !== null) {
                    if (!(referenceDisclosure instanceof HTMLDetailsElement)) {
                        throw new Error('AI chat reference disclosure must be details');
                    }
                    referenceDisclosure.open = (
                        this._expandedReferenceMessageIds.has(message.id)
                    );
                    referenceDisclosure.addEventListener('toggle', () => {
                        synchronizeExpandedReferenceMessage(
                            this._expandedReferenceMessageIds,
                            message.id,
                            referenceDisclosure.open,
                        );
                    });
                }
                article.appendChild(content);
            }
            if (message.status === 'error') {
                const error = document.createElement('div');
                error.className = 'ai-chat-message-error';
                error.textContent = message.error;
                article.appendChild(error);
            }
            renderedMessages.push({
                messageId: message.id,
                element: article.childElementCount > 0 ? article : null,
            });
        }
        if (this._isSummarizing) {
            renderedMessages.push({ messageId: SUMMARY_PENDING_ID, element: this._renderSummaryPending() });
        }
        // Questions other views sent, waiting their turn (multi-view step 5, case 6).
        for (const waiting of this._liveWaiting) {
            renderedMessages.push({ messageId: `${WAITING_MESSAGE_ID_PREFIX}${waiting.id}`, element: renderWaitingQuestion(waiting) });
        }
        placeChatMessageElements({
            container: this._elements.messages,
            renderedMessages,
            operationPanel: this._bulkPanel,
            operationAnchorMessageId: this._bulkPanelAnchorMessageId,
        });
        this._elements.clear.disabled = (
            this._messages.length === 0 || this._isClearingSession
        );
        if (shouldScrollToBottom) {
            this._elements.messages.scrollTop = this._elements.messages.scrollHeight;
            return;
        }
        this._restoreReadingAnchor(anchor);
        this._revealReferencesHeaderAtViewportBottom();
    }

    // What the user is reading, and how far below the chat's top it starts: the latest
    // item when the chat is scrolled to its end, else the item at its middle (or the
    // first below it).
    _readingAnchor() {
        const container = this._elements.messages;
        const containerBounds = container.getBoundingClientRect();
        const items = Array.from(container.children).filter(
            (child) => child instanceof HTMLElement && chatItemId(child) !== '',
        );
        const isAtEnd = container.scrollHeight - container.scrollTop - container.clientHeight <= SCROLLED_TO_END_SLACK_PX;
        let anchor = items.at(-1);
        if (!isAtEnd) {
            const middle = (containerBounds.top + containerBounds.bottom) / HALVES;
            anchor = items.find((item) => item.getBoundingClientRect().bottom > middle);
        }
        if (anchor === undefined) {
            return { id: '', offset: 0, scrollTop: container.scrollTop };
        }
        return {
            id: chatItemId(anchor),
            offset: anchor.getBoundingClientRect().top - containerBounds.top,
            scrollTop: container.scrollTop,
        };
    }

    _restoreReadingAnchor(anchor) {
        const container = this._elements.messages;
        container.scrollTop = anchor.scrollTop;
        if (anchor.id === '') return;
        const element = Array.from(container.children).find(
            (child) => child instanceof HTMLElement && chatItemId(child) === anchor.id,
        );
        if (element === undefined) return;
        const offset = element.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTop += offset - anchor.offset;
    }

    _renderSummary(summary) {
        const details = document.createElement('details');
        details.className = `ai-chat-summary is-${summary.visibility.replace('_', '-')}`;
        details.dataset.summaryId = summary.id;
        details.open = this._expandedSummaryIds.has(summary.id);
        details.addEventListener('toggle', () => rememberOpenState(this._expandedSummaryIds, summary.id, details.open));
        const heading = document.createElement('summary');
        heading.className = 'ai-chat-summary-heading';
        heading.textContent = SUMMARY_HEADING;
        heading.title = SUMMARY_TOOLTIP_BY_VISIBILITY[summary.visibility];
        details.appendChild(heading);
        const content = document.createElement('div');
        content.className = 'ai-chat-summary-content meta-markdown';
        content.setAttribute('data-markdown-rendered', 'true');
        content.innerHTML = serverRenderedHtml(summary.rendered_content);
        details.appendChild(content);
        return details;
    }

    // Where the summary entry will land, while Summarize Now works: like its header line.
    _renderSummaryPending() {
        const pending = document.createElement('div');
        pending.className = 'ai-chat-summary ai-chat-summary-pending';
        pending.dataset.dividerId = SUMMARY_PENDING_ID;
        pending.setAttribute('role', 'status');
        const heading = document.createElement('div');
        heading.className = 'ai-chat-summary-heading';
        heading.textContent = 'Summarizing earlier conversation';
        const dots = document.createElement('span');
        dots.className = 'ai-chat-thinking-dots';
        dots.setAttribute('aria-hidden', 'true');
        for (let index = 0; index < THINKING_DOT_COUNT; index += 1) {
            const dot = document.createElement('span');
            dot.textContent = '.';
            dots.appendChild(dot);
        }
        heading.appendChild(dots);
        pending.appendChild(heading);
        return pending;
    }

    _renderHeldBackDivider(id) {
        const divider = document.createElement('div');
        divider.className = 'ai-chat-held-back-divider';
        divider.dataset.dividerId = id;
        divider.setAttribute('role', 'separator');
        divider.textContent = HELD_BACK_DIVIDER_TEXT;
        return divider;
    }

    _replaceTagProposalReferenceDisclosure(content, message) {
        if (!(content instanceof HTMLElement)) {
            throw new Error('Tag proposal reference replacement requires content element');
        }
        const isTagProposalResult = message.activities.some(
            (activity) => activity.action === 'tag_proposals',
        );
        if (!isTagProposalResult) {
            return;
        }
        const references = content.querySelector('.ai-chat-references');
        if (references === null) {
            return;
        }
        const existingOpenAll = references.querySelector('.ai-chat-open-all-references');
        let referenceQuery;
        if (existingOpenAll === null) {
            referenceQuery = Array.from(references.querySelectorAll('li[data-ref-query]'))
                .map((item) => item.dataset.refQuery)
                .join(' OR ');
        } else {
            referenceQuery = existingOpenAll.dataset.refQuery;
        }
        if (typeof referenceQuery !== 'string' || referenceQuery.length === 0) {
            throw new Error('Tag proposal result requires referenced note IDs');
        }
        const replacement = document.createElement('div');
        replacement.className = 'ai-chat-tag-proposal-references';
        const link = document.createElement('a');
        link.href = '#';
        link.className = 'ai-chat-open-all-references ai-chat-show-all-tag-proposals';
        link.dataset.refQuery = referenceQuery;
        link.textContent = 'Show all new tag proposals';
        replacement.appendChild(link);
        references.replaceWith(replacement);
    }

    _revealReferencesHeaderAtViewportBottom() {
        const lastMessage = this._elements.messages.lastElementChild;
        if (!(lastMessage instanceof HTMLElement)) {
            return;
        }
        const references = lastMessage.querySelector('.ai-chat-references');
        if (!(references instanceof HTMLElement)) {
            return;
        }
        const messagesBounds = this._elements.messages.getBoundingClientRect();
        const referencesBounds = references.getBoundingClientRect();
        const referenceTop = (
            referencesBounds.top
            - messagesBounds.top
            + this._elements.messages.scrollTop
        );
        const referencePreviewHeight = Math.min(
            REFERENCES_PREVIEW_MAXIMUM_HEIGHT_PX,
            Math.ceil(referencesBounds.height),
        );
        this._elements.messages.scrollTop = Math.max(
            0,
            Math.ceil(
                referenceTop
                - this._elements.messages.clientHeight
                + referencePreviewHeight
            ),
        );
    }

    _renderActivities(message, displayMode) {
        if (!['diagnostic', 'persistent'].includes(displayMode)) {
            throw new Error('Unknown AI chat activity display mode');
        }
        const isPersistentNotice = displayMode === 'persistent';
        const activities = document.createElement('div');
        activities.className = 'ai-chat-activities';
        const displayedActivities = collapseCompletedActivityPairs(message.activities);
        for (const [index, activity] of displayedActivities.entries()) {
            const panel = document.createElement('div');
            panel.className = 'ai-chat-activity-panel';
            panel.classList.toggle('is-persistent-notice', isPersistentNotice);
            panel.dataset.action = activity.action;
            const isCurrent = !isPersistentNotice
                && message.status === 'streaming'
                && message.content === ''
                && index === displayedActivities.length - 1;
            panel.classList.toggle('is-current', isCurrent);

            const marker = document.createElement('span');
            marker.className = 'ai-chat-activity-marker';
            marker.setAttribute('aria-hidden', 'true');
            marker.textContent = isPersistentNotice
                ? 'i'
                : (activity.status === 'completed' ? '✓' : '•');
            const label = document.createElement('span');
            label.className = 'ai-chat-activity-label';
            label.textContent = activity.label;
            panel.append(marker, label);
            if (!isPersistentNotice) {
                const tokenCount = document.createElement('span');
                tokenCount.className = 'ai-chat-activity-token-count';
                tokenCount.textContent = (
                    `≈ ${activity.approx_input_tokens.toLocaleString()} input tokens`
                );
                tokenCount.title = (
                    'Approximate input size, estimated from the serialized request or current '
                    + 'agent context at four characters per token.'
                );
                panel.appendChild(tokenCount);
            }
            if (!isPersistentNotice && activity.output_tokens_received > 0) {
                const outputTokenCount = document.createElement('span');
                outputTokenCount.className = 'ai-chat-activity-output-token-count';
                outputTokenCount.textContent = (
                    `≈ ${activity.output_tokens_received.toLocaleString()} output tokens`
                );
                outputTokenCount.title = (
                    'Approximate generated size received so far, estimated at four '
                    + 'characters per token.'
                );
                if (activity.status === 'started') {
                    outputTokenCount.classList.add('is-live');
                    outputTokenCount.setAttribute('aria-label', (
                        `${activity.output_tokens_received.toLocaleString()} approximate `
                        + 'output tokens received so far'
                    ));
                }
                panel.appendChild(outputTokenCount);
            }
            if (!isPersistentNotice) {
                const elapsed = document.createElement('span');
                elapsed.className = 'ai-chat-activity-elapsed';
                elapsed.textContent = this._formatActivityDuration(activity.duration_ms);
                elapsed.setAttribute('aria-label', 'Step duration');
                if (
                    isCurrent
                    && activity.status === 'started'
                    && Number.isFinite(activity.received_at_ms)
                ) {
                    elapsed.classList.add('is-live');
                    elapsed.dataset.baseDurationMs = String(activity.duration_ms);
                    elapsed.dataset.receivedAtMs = String(activity.received_at_ms);
                }
                panel.appendChild(elapsed);
            }
            activities.appendChild(panel);
        }
        return activities;
    }

    _renderWorkingIndicator(labelText) {
        if (labelText !== 'Working' && labelText !== 'Waiting') {
            throw new Error('The working indicator says Working or Waiting');
        }
        const indicator = document.createElement('div');
        indicator.className = 'ai-chat-working-indicator';
        indicator.setAttribute('role', 'status');

        const label = document.createElement('span');
        label.className = 'ai-chat-working-label';
        label.textContent = labelText;

        const dots = document.createElement('span');
        dots.className = 'ai-chat-thinking-dots';
        dots.setAttribute('aria-hidden', 'true');
        for (let index = 0; index < THINKING_DOT_COUNT; index += 1) {
            const dot = document.createElement('span');
            dot.textContent = '.';
            dots.appendChild(dot);
        }

        indicator.append(label, dots);
        return indicator;
    }
}


export const AiChatPanel = new AiChatPanelController();
