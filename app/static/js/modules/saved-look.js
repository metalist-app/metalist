import { savedAiChatWidth } from './ai-chat/ai-chat-size-limits.js';
import { resolveStoredSkin, resolveStoredThemePreference } from './client-state-migration.js';
import { applyNoteLayoutSettings, noteLayoutSettingsFromPreferences } from './command-palette/note-layout-preferences.js';

// The saved look, from the preferences the sign-in status carries, put on the page before the
// first notes are drawn: the theme with its own font if it has one, the note layout, and the
// AI chat's place beside the notes. A page reloaded while signed in shows its notes before the
// command palette has loaded the preferences; over the network each of these then changed the
// size, font or place of every note about half a second later (2026-12-23). The palette applies
// the same preferences again when it starts, with what goes with them (a skin's painted
// letters, the chat's own code), and every change made after that.
//
// A locked vault sends no preferences here; its notes appear only after the palette has started.

const SHOW_AI_CHAT_PREFERENCE = 'pref.show_ai_chat';
const AI_CHAT_WIDTH_PREFERENCE = 'pref.ai.chat_width';

function savedValue(clientPreferences, key) {
    if (!Object.hasOwn(clientPreferences, key)) return null;
    return clientPreferences[key];
}

function isAiChatShownIn(clientPreferences) {
    const raw = savedValue(clientPreferences, SHOW_AI_CHAT_PREFERENCE);
    if (raw === null || raw === 'false') return false;
    if (raw === 'true') return true;
    throw new Error(`Invalid stored boolean for ${SHOW_AI_CHAT_PREFERENCE}`);
}

function setOrRemoveAttribute(element, name, value) {
    if (value === null) {
        element.removeAttribute(name);
    } else {
        element.setAttribute(name, value);
    }
}

export function applySavedLook({ root, body, clientPreferences }) {
    applyNoteLayoutSettings(body, noteLayoutSettingsFromPreferences(clientPreferences));
    setOrRemoveAttribute(root, 'data-theme', resolveStoredThemePreference(clientPreferences));
    setOrRemoveAttribute(root, 'data-skin', resolveStoredSkin(clientPreferences));
    body.classList.toggle('pref-show-ai-chat', isAiChatShownIn(clientPreferences));
    const chatWidth = savedAiChatWidth(savedValue(clientPreferences, AI_CHAT_WIDTH_PREFERENCE));
    // Never saved: the stylesheet's own, a third of the window.
    if (chatWidth !== null) root.style.setProperty('--ai-chat-width', `${chatWidth}px`);
}
