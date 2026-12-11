import { AppTransport } from './app-transport.js';
// An open page runs the code it loaded. Brought back into view (another app or tab before, a phone
// unlocked), it asks which code MetaList hands out now and loads it when that changed since: an
// update, or a change to the files (2026-12-04, the maintainer, after an iPhone kept running code
// loaded an hour before: "I need it to always load up new code"). The version is the one in the
// page's own module addresses (/static/v/<version>/js/, the import map in base.html), compared
// with the one in the page the server makes now. Not while the workspace is busy (a note holding
// unsaved typing, a dialog, a command: app-start.js tells it how to see that): then the next time
// the page is shown. Started on the login page already (main.js), so this stays a leaf module.
import { ApplicationState } from './application-state.js';
import { HttpRequestError } from './expected-errors.js';
import { settleResult } from './async-result.js';

const freshnessState = ApplicationState.createFields('code-freshness', {
    // How the workspace says it is busy; before it has started, the page never is.
    isWorkspaceBusy: null,
});

const VERSION_IN_ADDRESS = /\/static\/v\/([0-9a-f]+)\//;
const PAGE_ADDRESS = '/';

export function codeVersionIn(text) {
    if (typeof text !== 'string') {
        throw new Error('codeVersionIn requires text');
    }
    const found = VERSION_IN_ADDRESS.exec(text);
    if (found === null) {
        throw new Error('No MetaList code version in the text');
    }
    return found[1];
}

const OWN_VERSION = codeVersionIn(import.meta.url);

async function servedVersion() {
    const response = await AppTransport.fetch(PAGE_ADDRESS, { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) {
        throw new HttpRequestError(`Reading which code MetaList hands out failed: ${response.status}`);
    }
    return codeVersionIn(await response.text());
}

export function seeWorkspaceBusyWith(isWorkspaceBusy) {
    if (typeof isWorkspaceBusy !== 'function') {
        throw new Error('seeWorkspaceBusyWith requires a function');
    }
    if (freshnessState.isWorkspaceBusy !== isWorkspaceBusy) freshnessState.isWorkspaceBusy = isWorkspaceBusy;
}

function isPageBusy() {
    return freshnessState.isWorkspaceBusy !== null && freshnessState.isWorkspaceBusy();
}

// Shown again, the page does its own work at once (it refreshes the notes): new code waits for it,
// this often and this long, then for the next time the page is shown.
const BUSY_LOOK_MS = 250;
const BUSY_LOOKS = 40;

async function waitWhileBusy() {
    for (let look = 0; look < BUSY_LOOKS && isPageBusy() && document.visibilityState === 'visible'; look++) {
        await new Promise((resolve) => { window.setTimeout(resolve, BUSY_LOOK_MS); });
    }
}

export async function loadNewCodeIfChanged() {
    if (document.visibilityState !== 'visible') return;
    // A page that can't ask (no connection) asks the next time it is shown.
    const asked = await settleResult(servedVersion);
    if (!asked.ok || asked.value === OWN_VERSION) return;
    await waitWhileBusy();
    if (isPageBusy() || document.visibilityState !== 'visible') return;
    console.info('[CodeFreshness] MetaList\'s code changed since this page loaded it; loading it again');
    window.location.reload();
}

export function watchCodeFreshness() {
    document.addEventListener('visibilitychange', () => { void loadNewCodeIfChanged(); });
    // Safari's back-forward cache brings a page back without a visibility change.
    window.addEventListener('pageshow', (event) => {
        if (event.persisted) void loadNewCodeIfChanged();
    });
}
