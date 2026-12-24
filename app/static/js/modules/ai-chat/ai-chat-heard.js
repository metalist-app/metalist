// Hands the AI chat how the conversation stands, as the app's status check hears it every second
// (polling-service.js; docs/design/hosted-search-stall.md, "One status check a second"). Apart from
// both, so the status check needs none of the chat's code.
import { ApplicationState } from '../application-state.js';

const heardState = ApplicationState.createFields('ai-chat-heard', {
    // The chat's own, once it follows the conversation (ai-chat-live.js).
    listener: null,
});

/** listener(state, askedAtMs): each state heard, with when the check that brought it was asked. */
export function whenAiChatHeard(listener) {
    if (typeof listener !== 'function') {
        throw new Error('whenAiChatHeard requires a listener');
    }
    if (heardState.listener !== null) {
        throw new Error('The AI chat hears its state already');
    }
    heardState.listener = listener;
}

/** A status check's answer about the conversation; before the chat has started, nobody follows it. */
export function hearAiChat(state, askedAtMs) {
    if (!Number.isFinite(askedAtMs)) {
        throw new Error('hearAiChat requires when the check was asked');
    }
    if (heardState.listener !== null) heardState.listener(state, askedAtMs);
}
