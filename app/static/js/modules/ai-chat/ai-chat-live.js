// The vault's one AI conversation, live in every view (multi-view editing step 5;
// docs/design/multi-view-editing.md, "Step 5's cases"). How it stands comes with the app's status
// check, about every second (ai-chat-heard.js). While an answer is being written, a question waits,
// the AI asks one or another view types one, the chat asks for itself every half second as well
// (`GET /ai/chat/live`), and at once when another tab of this browser changed the chat; not while the
// tab is hidden. The panel takes each state (AiChatPanel._applyLiveState): it loads the chat again when
// its mark changed, shows the questions waiting, the AI's question, Stop, and another view's typing.
import { ApplicationState } from '../application-state.js';
import { rethrowUnexpectedError } from '../expected-errors.js';
import { AiApiError, loadAiChatLive } from './ai-chat-api.js';
import { whenAiChatHeard } from './ai-chat-heard.js';
import { whenAskedToCheckNow } from '../views-in-this-browser.js';
import { statusCheckIntervalMs } from '../status-check-interval.js';
import { proposalRequest } from './bulk-proposal-ui.js';
import { TAG_FOCUS_CHOICES, describeScopeQuestion, scopeAnswerValue } from './bulk-scope-question.js';

const LIVELY_POLL_MS = 500;
// Checks can leave the chat out: none is made while a command runs, a vault being unlocked has no
// chat to tell of, and a server not restarted since an update sends none. After this many without a
// word the chat asks for itself.
const CHECKS_WITHOUT_THE_CHAT = 3;

const liveState = ApplicationState.createFields('ai-chat-live', {
    isFollowing: false,
});

function requireLiveState(state) {
    if (state === null || typeof state !== 'object') {
        throw new Error('AI chat live state must be an object');
    }
    if (typeof state.mark !== 'string' || typeof state.isAnswering !== 'boolean' || !Array.isArray(state.waiting)) {
        throw new Error('AI chat live state must carry its mark, whether it answers and the questions waiting');
    }
    if (state.question !== null && (typeof state.question !== 'object' || typeof state.question.question_id !== 'string')) {
        throw new Error('AI chat live state question must be a question event or null');
    }
    if (state.composer === null || typeof state.composer !== 'object') {
        throw new Error('AI chat live state composer must be an object');
    }
}

export function isLively(state) {
    return [
        state.isAnswering, state.waiting.length > 0, state.question !== null, Object.keys(state.composer).length > 0,
    ].includes(true);
}

function quietDelayMs() {
    return statusCheckIntervalMs() * CHECKS_WITHOUT_THE_CHAT;
}

// Follow the conversation: applyLiveState(state, askedAtMs) gets each state with when it was asked
// for, so what was shown since (a card the stream opened) is not undone by an older answer.
export function followAiChatLive(applyLiveState) {
    if (typeof applyLiveState !== 'function') {
        throw new Error('followAiChatLive requires what to do with each state');
    }
    if (liveState.isFollowing) {
        throw new Error('The AI chat is followed already');
    }
    liveState.isFollowing = true;
    let delayMs = quietDelayMs();
    let nextTimer = 0;
    let isTaking = false;
    let isAskedAgain = false;
    let shownAskedAtMs = Number.NEGATIVE_INFINITY;
    const show = async (state, askedAtMs) => {
        // The status check and the chat's own request can be on their way at once: the one asked
        // first says nothing the other did not, and may be out of date.
        if (askedAtMs < shownAskedAtMs) return;
        shownAskedAtMs = askedAtMs;
        requireLiveState(state);
        delayMs = isLively(state) ? LIVELY_POLL_MS : quietDelayMs();
        await applyLiveState(state, askedAtMs);
    };
    const ask = async () => {
        if (document.hidden) {
            delayMs = quietDelayMs();
            return;
        }
        const askedAtMs = performance.now();
        await show(await loadAiChatLive(), askedAtMs);
    };
    // One state at a time, then a wait: the status check's next answer usually ends it first.
    const take = (step) => {
        window.clearTimeout(nextTimer);
        isTaking = true;
        step()
            .catch((error) => {
                // The server out of reach (a restart): ask again later; anything else is a bug.
                rethrowUnexpectedError(error);
                if (!(error instanceof AiApiError)) throw error;
                delayMs = quietDelayMs();
            })
            .finally(() => {
                isTaking = false;
                if (isAskedAgain) {
                    isAskedAgain = false;
                    take(ask);
                    return;
                }
                nextTimer = window.setTimeout(() => take(ask), delayMs);
            });
    };
    // Another tab of this browser changed the chat (a Send, Stop, Clear, typing): ask now.
    whenAskedToCheckNow(() => {
        if (isTaking) {
            isAskedAgain = true;
            return;
        }
        take(ask);
    });
    // The status check's answer. While one is being taken it is left: the next check says it again.
    whenAiChatHeard((state, askedAtMs) => {
        if (isTaking || document.hidden) return;
        take(() => show(state, askedAtMs));
    });
    take(ask);
}

/**
 * The AI's question about which notes to tag, in a view other than the one whose answer asked it
 * (case 9): its choices as buttons, the focus as a select when it is to be chosen. Resolves once
 * the server took an answer, or with 'cancelled' when the question went (answered elsewhere, the
 * answer stopped); the card is removed either way.
 */
export function showScopeQuestionCard({ event, host, signal }) {
    const question = describeScopeQuestion(event);
    if (!(host instanceof HTMLElement)) throw new TypeError('Scope question card requires a host element');
    const card = document.createElement('section');
    card.className = 'ai-chat-confirmation';
    card.setAttribute('aria-label', 'Choose the notes');
    const label = document.createElement('p');
    label.className = 'ai-chat-confirmation-label';
    label.textContent = event.label;
    const focusSelect = document.createElement('select');
    for (const [value, text] of TAG_FOCUS_CHOICES) {
        const option = focusSelect.appendChild(document.createElement('option'));
        option.value = value;
        option.textContent = text;
    }
    focusSelect.value = question.focusDefault;
    const selectedFocus = () => focusSelect.value;
    const error = document.createElement('p');
    error.setAttribute('role', 'alert');
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'secondary-btn';
    cancel.textContent = 'Cancel';
    const choices = [];
    const all = document.createElement('button');
    all.type = 'button';
    all.textContent = question.allLabel;
    choices.push([all, 'all']);
    const actions = document.createElement('div');
    actions.className = 'form-actions';
    actions.append(cancel, ...choices.map(([button]) => button));
    card.append(label);
    card.append(focusSelect);
    card.append(actions, error);
    host.append(card);
    const controls = [cancel, ...choices.map(([button]) => button)];
    return new Promise((resolve) => {
        const abandon = () => {
            card.remove();
            resolve('cancelled');
        };
        if (signal.aborted) {
            abandon();
            return;
        }
        signal.addEventListener('abort', abandon, { once: true });
        const answer = async (value) => {
            for (const control of controls) control.disabled = true;
            error.textContent = '';
            // lint: allow-JS001 rationale="submit an external HTTP answer; rethrow internal failures"
            try {
                await proposalRequest('answer', { question_id: event.question_id, value }, signal);
            // lint: allow-JS001 rationale="cancellation and HTTP rejection (answered elsewhere first) are expected; internal errors propagate"
            } catch (caught) {
                rethrowUnexpectedError(caught);
                if (signal.aborted) return;
                if (!(caught instanceof AiApiError)) throw caught;
                error.textContent = caught.message;
                for (const control of controls) control.disabled = false;
                return;
            }
            signal.removeEventListener('abort', abandon);
            card.remove();
            resolve(value);
        };
        cancel.addEventListener('click', () => answer('cancel'));
        for (const [button, choice] of choices) {
            button.addEventListener('click', () => answer(scopeAnswerValue(event, choice, selectedFocus())));
        }
    });
}
