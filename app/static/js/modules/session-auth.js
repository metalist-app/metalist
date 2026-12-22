import { ApplicationState } from './application-state.js';
import { createUuid } from './uuid.js';
import { personActivity } from './person-activity.js';

// isPhone: this page shows the phone layout (phone-mode.js says so as it lays the page out).
const sessionIdentity = ApplicationState.createFields('session-auth', {tabId: null, isPhone: false});
// A reload keeps the tab ID but gets a new document identity for its editing lease.
export const EDITOR_PAGE_HEADERS = Object.freeze({ 'X-Metalist-Page': createUuid() });

// The phone layout on or off (phone-mode.js): its requests then say they come from a phone.
export function declarePhoneLayout(isPhone) {
    if (typeof isPhone !== 'boolean') {
        throw new Error('declarePhoneLayout requires a boolean');
    }
    if (sessionIdentity.isPhone !== isPhone) sessionIdentity.isPhone = isPhone;
}

// A browser tab keeps its view (its id names it to the server: its place, its undo) in
// sessionStorage, as closing a tab is deliberate; the installed phone app (added to the home
// screen, one window) keeps it in localStorage, so the phone ending the app in the background does
// not lose its place (multi-view editing §9). Each vault has its own address, so its own storage:
// one view per vault.
export function initializeSessionIdentity() {
    initializeIdentityIn(sessionStorage);
}

export function initializeInstalledAppIdentity() {
    initializeIdentityIn(localStorage);
}

function initializeIdentityIn(storage) {
    if (sessionIdentity.tabId !== null) {
        return;
    }
    let tabId = storage.getItem('metalist_tab_id');
    if (tabId === null || tabId === '') {
        tabId = createUuid();
        storage.setItem('metalist_tab_id', tabId);
    }
    if (typeof tabId !== 'string' || tabId.length === 0) {
        throw new Error('Invalid browser tab identity');
    }
    // Storage preserves identity across reloads; the initialized page owns it
    // for all requests. Losing/changing storage cannot rotate a logged-in ID.
    sessionIdentity.tabId = tabId;
}

// Whether this page has its tab identity yet: the login page's own errors come before it.
export function hasSessionIdentity() {
    return sessionIdentity.tabId !== null;
}

export function getRequiredTabId() {
    if (sessionIdentity.tabId === null) {
        throw new Error('Browser session identity has not been initialized');
    }
    return sessionIdentity.tabId;
}


export function buildSessionHeaders(includeContentType) {
    if (typeof includeContentType !== 'boolean') {
        throw new Error('buildSessionHeaders requires boolean includeContentType');
    }

    const headers = {
        'X-Metalist-Tab-Id': getRequiredTabId(),
    };
    if (includeContentType) {
        headers['Content-Type'] = 'application/json';
    }
    // Dates this person sees follow their time zone, not the server's (viewer_time.py).
    headers['X-Metalist-Time-Zone'] = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // The phone says it is one: the server refuses it what it is not offered (phone_client.py).
    if (sessionIdentity.isPhone) {
        headers['X-Metalist-Phone'] = '1';
    }
    // The person was at this page just now (person-activity.js; last_interaction.py).
    if (personActivity.wasJustActive()) {
        headers['X-Metalist-Person-Active'] = '1';
    }
    return headers;
}
