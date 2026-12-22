// The other tabs of this browser on the same vault (a BroadcastChannel is per origin, and each vault
// has its own port). A tab that needs the others to hear something now, rather than at their next
// status check, asks them to check at once: taking a note over waits for the tab it takes it from to
// save and leave (multi-view editing step 4, edit-lock-service.js).
import { ApplicationState } from './application-state.js';

const CHANNEL_NAME = 'metalist-views';
const CHECK_NOW = 'check-now';

const channelState = ApplicationState.createFields('views-in-this-browser', {
    // Opened on first use: an open channel keeps a page's (or a test's) event loop alive.
    channel: null,
});

function openChannel() {
    if (channelState.channel === null) {
        channelState.channel = new BroadcastChannel(CHANNEL_NAME);
    }
    return channelState.channel;
}

export function askOtherTabsToCheckNow() {
    openChannel().postMessage({ type: CHECK_NOW });
}

export function whenAskedToCheckNow(check) {
    if (typeof check !== 'function') {
        throw new Error('whenAskedToCheckNow requires what to do');
    }
    openChannel().addEventListener('message', (event) => {
        if (event.data !== null && typeof event.data === 'object' && event.data.type === CHECK_NOW) {
            check();
        }
    });
}

// A browser can drop the closing page's last fetch. Another page of this
// vault can deliver the same idempotent release. Only identities travel.
const EDITOR_CLOSED = 'editor-closed';

export function announceEditorClosed(tabId, pageId, saveId) {
    openChannel().postMessage({ type: EDITOR_CLOSED, tabId, pageId, saveId });
}

export function whenEditorClosed(relay) {
    openChannel().addEventListener('message', event => {
        const message = event.data;
        if (message === null || typeof message !== 'object' || message.type !== EDITOR_CLOSED) return;
        if (typeof message.tabId !== 'string' || typeof message.pageId !== 'string'
            || (message.saveId !== null && typeof message.saveId !== 'string')) {
            throw new Error('Invalid editor departure');
        }
        return relay(message.tabId, message.pageId, message.saveId);
    });
}
