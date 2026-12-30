import { parseDecimalInteger } from '../../decimal-integer.js';
import { ApplicationState } from '../../application-state.js';
import { rethrowUnexpectedError } from '../../expected-errors.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { ErrorHandler } from '../../error-handler.js';
import { Auth } from '../../auth.js';
import { CONFIG } from '../../config.js';
import { buildSessionHeaders, EDITOR_PAGE_HEADERS } from '../../session-auth.js';
import { CommandGate } from './command-gate-service.js';
import { checkBackgroundWork, hearBackgroundWork } from './background-work-cards.js';
import { hearAiChat } from '../../ai-chat/ai-chat-heard.js';
import { notesMayHaveChanged } from '../../notes-change-signal.js';
import { noticeStatusRevisions, ownAnswersSoFar } from './live-changes-service.js';
import { leaveTakenOverEditing, sendEditorDeparture } from './edit-lock-service.js';
import { askOtherTabsToCheckNow, whenAskedToCheckNow, whenEditorClosed } from '../../views-in-this-browser.js';
import { statusCheckIntervalMs } from '../../status-check-interval.js';
import { sendUnsentTextAfterReconnecting } from './reconnect-save-service.js';
import { showNotesAgain } from './timed-out-page-service.js';
import { noteVaultAccess } from '../../deployment-profile.js';
import { ReadOnlyVault } from '../../read-only-vault.js';

const moduleState = ApplicationState.createFields('polling-service', {
    pollingInterval: null,
    lastTokenRefreshAt: 0,
    lastLinkTitleRevision: 0,
    lastFirstPageRevision: 0,
    lastNotesRevision: 0,
    linkTitleRefreshTimer: null,
    visibilityListener: null,
    connectivityCheck: null,
});


const TOKEN_REFRESH_INTERVAL_MS = 60_000; // minimum time between auth refresh calls
const LINK_TITLE_REFRESH_DEBOUNCE_MS = 1_200;
const RESTORE_TRANSITION_UNTIL_KEY = 'metalist_restore_transition_until_ms';


function _isRestoreTransitionActive() {
    const rawValue = sessionStorage.getItem(RESTORE_TRANSITION_UNTIL_KEY);
    if (rawValue === null) {
        return false;
    }
    if (!/^[0-9]+$/.test(rawValue)) {
        sessionStorage.removeItem(RESTORE_TRANSITION_UNTIL_KEY);
        return false;
    }
    const untilMs = parseDecimalInteger(rawValue);
    if (!Number.isInteger(untilMs)) {
        sessionStorage.removeItem(RESTORE_TRANSITION_UNTIL_KEY);
        return false;
    }
    if (Date.now() >= untilMs) {
        sessionStorage.removeItem(RESTORE_TRANSITION_UNTIL_KEY);
        return false;
    }
    return true;
}

function runConnectivityCheck() {
    checkConnectivityAndUpdates().catch((error) => {
        rethrowUnexpectedError(error);
        ErrorHandler.handleApiError(error, null);
        Logger.logError('Sync polling error', error);
    });
}

function handleVisibilityChange() {
    // Hidden tabs skip polls; check at once on return so session and
    // connectivity changes surface as soon as the user can see them.
    if (!document.hidden) runConnectivityCheck();
}

// A root taken over for a change (api-client.js): the server hears now that this view does not
// edit in it and lets it go, rather than at the next check; this browser's other tabs then hear
// that it is free.
export function releaseRootsNotEdited() {
    checkConnectivityAndUpdates().then(askOtherTabsToCheckNow).catch((error) => {
        rethrowUnexpectedError(error);
        ErrorHandler.handleApiError(error, null);
        Logger.logError('Sync polling error', error);
    });
}

export function startPolling() {
    // Unified polling: check connectivity and updates. Status polls do not
    // extend sessions, so pausing them in hidden tabs changes no timeouts.
    moduleState.pollingInterval = setInterval(() => {
        // A hidden tab editing a note still checks in (browsers slow it to about once a minute), so
        // its lock on that root lasts (multi-view editing step 4).
        if (document.hidden && !ModeContext.isEditing) return;
        runConnectivityCheck();
    }, statusCheckIntervalMs());
    // Once at once: work the server started with the page (reading files' text after a restart)
    // shows its card while it runs, not only from the first poll on (the maintainer, 2026-11-03).
    runConnectivityCheck();
    if (moduleState.visibilityListener === null) {
        moduleState.visibilityListener = handleVisibilityChange;
        document.addEventListener('visibilitychange', handleVisibilityChange);
        // Another tab of this browser took over the note edited here: hear it now.
        whenAskedToCheckNow(runConnectivityCheck);
        whenEditorClosed((tabId, pageId, saveId) => {
            // The browser may still be choosing the next visible tab. Relay
            // the idempotent release even then. Only a visible tab polls now.
            if (!ModeContext.isConnected || Auth.isSigningBackIn) return;
            return sendEditorDeparture(tabId, pageId, saveId).then(handleVisibilityChange);
        });
    }

    Logger.logInit('Unified polling started (connectivity + updates)');
}

async function refreshTokenOnActivity() {
    const response = await fetch(CONFIG.API.AUTH.SESSIONS, {
        method: 'GET',
        headers: buildSessionHeaders(false),
    });

    if (response.ok) {
        moduleState.lastTokenRefreshAt = Date.now();
        Logger.logDebug('Token refreshed due to user activity');
        return;
    }

    Logger.logError('Token refresh request failed', response.statusText);
    ErrorHandler.handleApiError(null, response);
}

// One check at a time: a tab returning to view checks at once, and that
// check can overlap an interval tick. Overlapping checks would each clear the
// user-activity flag after the token refresh. A check arriving mid-flight is
// skipped; the one in flight already covers it.
async function checkConnectivityAndUpdates() {
    if (moduleState.connectivityCheck !== null) {
        return;
    }
    moduleState.connectivityCheck = performConnectivityCheck().finally(() => {
        moduleState.connectivityCheck = null;
    });
    await moduleState.connectivityCheck;
}

async function performConnectivityCheck() {
    if (_isRestoreTransitionActive()) {
        return;
    }
    if (CommandGate.isBusy()) {
        return;
    }
    // The login screen shows over the page after a restart: the page checks in once signed back in.
    if (Auth.isSigningBackIn) {
        return;
    }
    if (ModeContext.userActivity) {
        const now = Date.now();
        if (now - moduleState.lastTokenRefreshAt >= TOKEN_REFRESH_INTERVAL_MS) {
            await refreshTokenOnActivity().finally(() => {
                ModeContext.setUserActivity(false);
            });
        } else {
            Logger.logDebug('User activity detected but token refresh throttled', {
                timeSinceLastRefresh: now - moduleState.lastTokenRefreshAt
            });
            ModeContext.setUserActivity(false);
        }
    }

    await pingAuthStatus();
}

// The note this view edits ("" for none): the server keeps its root locked for this view.
function editingHeader() {
    if (!ModeContext.isEditing) {
        return '';
    }
    const noteId = ModeContext.currentNoteId;
    if (typeof noteId !== 'string' || noteId === '') {
        throw new Error('Invariant violation: ModeContext.isEditing is true but currentNoteId is missing');
    }
    return noteId;
}

async function pingAuthStatus() {
    const askedAtMs = performance.now();
    const answersWhenAsked = ownAnswersSoFar();
    const response = await fetch(CONFIG.API.AUTH.STATUS, {
        method: 'GET',
        cache: 'no-store',
        // This header also identifies a revision poll, even when no note is being edited.
        headers: { ...buildSessionHeaders(false), ...EDITOR_PAGE_HEADERS, 'X-Metalist-Editing': editingHeader() },
    });

    if (response.ok) {
        const status = await response.json();
        // Whether the vault takes changes, which a restart can change (deployment-profile.js):
        // heard before signing back in, so that text typed before the restart is not sent to a
        // vault that came back read-only (reconnect-save-service.js).
        noteVaultAccess(status.vault_access);
        if (Auth.isSigningBackIn) return;
        // A sign-in lost to a server restart: the page signs back in and keeps its unsent text.
        if (Auth.hasLostSignInToRestart(status)) {
            await Auth.signBackInAfterRestart(status);
            return;
        }
        if (status.authenticated === true) Auth.noteSignedInServerRun(status.server_run_id);
        handleLinkTitleRevision(status);
        handleFirstPageRevision(status);
        handleNotesRevision(status);
        // The sign-in ended (a timeout, a Lock or Sign Out elsewhere): no notes stay on screen
        // until a click finds it out (2026-12-27).
        if (status.authenticated !== true) {
            Auth.forceLogout('The session has ended');
            return;
        }
        // Give the departing editor its turn to save before this same poll's
        // changed lock revision can refresh the list as read-only.
        if (Object.hasOwn(status.edit_lock, 'takenWhere')) {
            leaveTakenOverEditing(status.edit_lock);
        }
        noticeStatusRevisions(status, answersWhenAsked);
        const hasReconnected = ErrorHandler.handleConnectionRestored();
        // The text typed while disconnected is sent (reconnect-save-service.js).
        if (hasReconnected) void sendUnsentTextAfterReconnecting();
        // Notes a timeout took off the page and the login could not bring back yet.
        void showNotesAgain();
        // The card and the reminders follow the vault's access (read-only-vault.js).
        await ReadOnlyVault.followVaultAccess();
        await hearWhatGoesOnBeside(status, askedAtMs);
        return;
    }

    // Use centralized handler for HTTP errors
    ErrorHandler.handleApiError(null, response);
}

// The server's work beside the user's, shown as it goes (background-work-cards.js), and how the AI
// conversation stands (ai-chat-live.js): in the status answer, not requests of their own every
// second (docs/design/hosted-search-stall.md, "One status check a second").
async function hearWhatGoesOnBeside(status, askedAtMs) {
    if (Object.hasOwn(status, 'ai_chat')) hearAiChat(status.ai_chat, askedAtMs);
    // A server not restarted since the update that put the work here: asked for as before.
    if (!Object.hasOwn(status, 'background_work')) {
        await checkBackgroundWork();
        return;
    }
    hearBackgroundWork(status.background_work, askedAtMs);
}

function handleLinkTitleRevision(status) {
    if (status === null || typeof status !== 'object') {
        throw new Error('auth status response must be an object');
    }
    if (status.authenticated !== true) {
        // Repeated locked-status responses have no revision to invalidate.
        if (moduleState.lastLinkTitleRevision !== 0) moduleState.lastLinkTitleRevision = 0;
        if (moduleState.linkTitleRefreshTimer !== null) {
            window.clearTimeout(moduleState.linkTitleRefreshTimer);
            moduleState.linkTitleRefreshTimer = null;
        }
        return;
    }
    const revision = status.link_title_revision;
    if (!Number.isInteger(revision) || revision < 0) {
        throw new Error('auth status link_title_revision must be a non-negative integer');
    }
    if (revision === moduleState.lastLinkTitleRevision) {
        return;
    }
    moduleState.lastLinkTitleRevision = revision;
    scheduleLinkTitleRefresh();
}

// A PDF's first page drawn in the background (pdf_first_pages.py): the notes showing it are drawn
// again, as for a link's title.
function handleFirstPageRevision(status) {
    if (status.authenticated !== true) {
        if (moduleState.lastFirstPageRevision !== 0) moduleState.lastFirstPageRevision = 0;
        return;
    }
    const revision = status.first_page_revision;
    if (!Number.isInteger(revision) || revision < 0) {
        throw new Error('auth status first_page_revision must be a non-negative integer');
    }
    if (revision === moduleState.lastFirstPageRevision) {
        return;
    }
    moduleState.lastFirstPageRevision = revision;
    scheduleLinkTitleRefresh();
}

// The notes changed, here or anywhere else (another tab, another computer): whoever listens is
// told (notes-change-signal.js).
function handleNotesRevision(status) {
    if (status.authenticated !== true) {
        if (moduleState.lastNotesRevision !== 0) moduleState.lastNotesRevision = 0;
        return;
    }
    const revision = status.notes_revision;
    if (!Number.isInteger(revision) || revision < 0) {
        throw new Error('auth status notes_revision must be a non-negative integer');
    }
    if (revision === moduleState.lastNotesRevision) {
        return;
    }
    moduleState.lastNotesRevision = revision;
    notesMayHaveChanged();
}

function scheduleLinkTitleRefresh() {
    if (moduleState.linkTitleRefreshTimer !== null) {
        window.clearTimeout(moduleState.linkTitleRefreshTimer);
    }
    moduleState.linkTitleRefreshTimer = window.setTimeout(() => {
        moduleState.linkTitleRefreshTimer = null;
        void refreshForLinkTitleChanges();
    }, LINK_TITLE_REFRESH_DEBOUNCE_MS);
}

async function refreshForLinkTitleChanges() {
    if (CommandGate.isTurnTaken() || ModeContext.isEditing) {
        scheduleLinkTitleRefresh();
        return;
    }
    await CommandGate.runBackground('linkTitles.refresh', async () => {
        const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
        await actionRefreshAndMaybeSelect({ context: 'link-title-refresh' });
    });
}
