// The AI chat panel's size limits, in CSS pixels, for every module that sizes or
// saves it. The server checks saved sizes against the same limits
// (app/services/client_state_service.py; tests/unit/test_ai_chat_size_limits.py
// keeps the two, and main.css's 280px and 480px, equal).

export const AI_CHAT_MINIMUM_WIDTH = 280;
export const AI_CHAT_MAXIMUM_WIDTH = 5000;
// The notes column keeps at least this much room beside the panel.
export const AI_CHAT_MINIMUM_NOTES_WIDTH = 480;
export const AI_CHAT_COMPOSER_MINIMUM_HEIGHT = 74;
export const AI_CHAT_COMPOSER_MAXIMUM_HEIGHT = 220;

// The panel's saved width (pref.ai.chat_width, whole pixels as text), or null when none was ever
// saved. One reading for the page's start (saved-look.js) and for the command palette.
export function savedAiChatWidth(rawWidth) {
    if (rawWidth === null) return null;
    const width = Number(rawWidth);
    if (
        !Number.isInteger(width)
        || width < AI_CHAT_MINIMUM_WIDTH
        || width > AI_CHAT_MAXIMUM_WIDTH
        || String(width) !== rawWidth
    ) {
        throw new Error('Stored AI chat width is invalid');
    }
    return width;
}
