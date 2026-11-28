/**
 * The line under the chat header (docs/ui/ai-chat.md, "How much text a chat has sent"):
 * "This chat: 42 KB of text sent, 3 KB received · See what you've spent". Exact amounts of
 * text, each piece counted once by the server (GET /ai/chat/text-counts), and a link to the
 * provider's usage page for the money: MetaList shows no dollar figure. Hidden until
 * something has been sent.
 */

import { aiProvider } from './ai-providers.js';

// Sizes as the Finder writes them: a thousand bytes to the KB.
const UNIT_STEP = 1000;
const UNITS = ['KB', 'MB', 'GB'];
// Whole numbers up to 99 KB; one decimal from the MB on (4.2 MB).
const DECIMALS_FROM_MB = 1;

function requireCount(value, name) {
    if (!Number.isInteger(value) || value < 0) {
        throw new Error(`Text counts ${name} must be a count of bytes`);
    }
}

export function validateTextCounts(counts) {
    if (!counts || typeof counts !== 'object') {
        throw new Error('Text counts must be an object');
    }
    requireCount(counts.sent_bytes, 'sent_bytes');
    requireCount(counts.received_bytes, 'received_bytes');
    return counts;
}

/** A size the way the line writes it: 0 KB, 1 KB, 42 KB, 4.2 MB, 1.5 GB. */
export function formatTextSize(bytes) {
    requireCount(bytes, 'size');
    let amount = bytes / UNIT_STEP;
    let unit = 0;
    while (amount >= UNIT_STEP && unit < UNITS.length - 1) {
        amount /= UNIT_STEP;
        unit += 1;
    }
    if (unit === 0) {
        // Anything sent shows as at least 1 KB: "0 KB sent" would say nothing was.
        return `${Math.max(Math.round(amount), Math.min(bytes, 1))} ${UNITS[unit]}`;
    }
    return `${amount.toFixed(DECIMALS_FROM_MB).replace(/\.0$/, '')} ${UNITS[unit]}`;
}

/** What the line shows for a conversation and the chosen provider. */
export function textSentView(counts, provider) {
    validateTextCounts(counts);
    return {
        isShown: counts.sent_bytes > 0,
        amounts: `This chat: ${formatTextSize(counts.sent_bytes)} of text sent, ${formatTextSize(counts.received_bytes)} received`,
        spentUrl: aiProvider(provider).billingUrl,
    };
}

export function renderTextSent(element, counts, provider) {
    if (!(element instanceof HTMLElement)) {
        throw new Error('renderTextSent requires the line element');
    }
    const view = textSentView(counts, provider);
    element.hidden = !view.isShown;
    element.querySelector('.ai-chat-text-sent-amounts').textContent = view.amounts;
    element.querySelector('.ai-chat-text-sent-link').href = view.spentUrl;
}
