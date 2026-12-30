import assert from 'node:assert/strict';
import test from 'node:test';

// A page whose sign-in ended, as the real Auth settles it (auth.js, forceLogout): it locks at once,
// except one the idle timeout signed out while it held unsaved text. That one keeps the text behind
// the login screen (docs/ui/state-handling.md; 2026-12-27).

function createStorage() {
    const values = new Map();
    return {
        getItem: (key) => (values.has(key) ? values.get(key) : null),
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: (key) => values.delete(key),
    };
}

globalThis.sessionStorage = createStorage();
globalThis.localStorage = createStorage();
const navigations = [];
globalThis.window = {
    location: { replace: (url) => navigations.push(url) },
    getSelection: () => ({ rangeCount: 0 }),
    scrollY: 0,
};
globalThis.document = { body: { replaceChildren() {} }, activeElement: null };
const { Auth } = await import('../../app/static/js/modules/auth.js');
const { initializeSessionIdentity } = await import('../../app/static/js/modules/session-auth.js');
const { isLoginOverPage, isPageFoundSignedOut, setLoginOverPage, setPageFoundSignedOut } = await import(
    '../../app/static/js/modules/excalidraw/excalidraw-editor-state.js');
initializeSessionIdentity();

const SIGNED_OUT = { authenticated: false, server_run_id: 'run-1', has_password: true, sign_in_timed_out: false };

function signedInPage(t, { status, keepsText }) {
    navigations.length = 0;
    if (Auth._forcingLogout) Auth._forcingLogout = false;
    if (Auth._isSigningBackIn) Auth._isSigningBackIn = false;
    if (isLoginOverPage()) setLoginOverPage(false);
    setPageFoundSignedOut(false);
    Auth.noteSignedInServerRun('run-1');
    const seen = { asksForText: 0, loginScreens: 0 };
    Auth._app = {
        clearConnectionWarningForLogin() {},
        closeAllFloatingNotes() {},
        keepOnlyUnsavedText: async () => { seen.asksForText += 1; return keepsText(); },
    };
    t.mock.method(Auth, 'clearSessionState', () => {});
    t.mock.method(Auth, '_showLoginScreen', () => { seen.loginScreens += 1; });
    t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => status }));
    return seen;
}

async function settled() {
    await new Promise((resolve) => { setImmediate(resolve); });
}

test('timed out with nothing unsaved, the page locks', async (t) => {
    const seen = signedInPage(t, { status: { ...SIGNED_OUT, sign_in_timed_out: true }, keepsText: () => false });
    Auth.forceLogout('The session has ended');
    await settled();
    assert.deepEqual(navigations, ['/locked']);
    assert.equal(seen.loginScreens, 0);
});

test('timed out with unsaved text, the page stays behind the login screen', async (t) => {
    const seen = signedInPage(t, { status: { ...SIGNED_OUT, sign_in_timed_out: true }, keepsText: () => true });
    Auth.forceLogout('The session has ended');
    // The status check finds it again every second meanwhile.
    Auth.forceLogout('The session has ended');
    await settled();
    Auth.forceLogout('The session has ended');
    await settled();
    assert.deepEqual(navigations, []);
    assert.deepEqual(seen, { asksForText: 1, loginScreens: 1 });
    assert.equal(isLoginOverPage(), true);
});

test('locked, signed out or restored elsewhere, the page locks without asking for its text', async (t) => {
    const seen = signedInPage(t, { status: SIGNED_OUT, keepsText: () => true });
    Auth.forceLogout('The session has ended');
    await settled();
    assert.deepEqual(navigations, ['/locked']);
    assert.equal(seen.asksForText, 0);
});

test('a server not restarted since the update says nothing of timeouts, and the page locks', async (t) => {
    const { sign_in_timed_out: _unsaid, ...older } = SIGNED_OUT;
    signedInPage(t, { status: older, keepsText: () => true });
    Auth.forceLogout('The session has ended');
    await settled();
    assert.deepEqual(navigations, ['/locked']);
});

test('signed in again from another tab before the page asked, it goes on', async (t) => {
    const seen = signedInPage(t, { status: { ...SIGNED_OUT, authenticated: true }, keepsText: () => true });
    Auth.forceLogout('The session has ended');
    await settled();
    assert.deepEqual(navigations, []);
    assert.equal(seen.loginScreens, 0);
    assert.equal(isPageFoundSignedOut(), false, 'a later refused request counts again');
});
