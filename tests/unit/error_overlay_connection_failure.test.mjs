import assert from 'node:assert/strict';
import test from 'node:test';

import {
    isBrowserResizeObserverNote,
    isMutedForeignScriptError,
    rejectedInputWarning,
    shouldSuppressFatalOverlay,
} from '../../app/static/js/modules/error-overlay.js';
import { HttpRequestError, ServerInputRejectedError } from '../../app/static/js/modules/expected-errors.js';
import { setRestoringOpenVault } from '../../app/static/js/modules/restore-session-end.js';


test('expected connection failures do not become fatal error dumps', () => {
    assert.equal(shouldSuppressFatalOverlay(new TypeError('Failed to fetch')), true);
    assert.equal(
        shouldSuppressFatalOverlay(new DOMException('Timed out', 'AbortError')),
        true,
    );
});


// Firefox, for an answer cut off after its first part had come (measured 2026-12-26, with and
// without a Content-Length header; Chrome says "Failed to fetch").
test('an answer cut off halfway is a lost connection in Firefox too', () => {
    assert.equal(
        shouldSuppressFatalOverlay(new TypeError('Content-Length header of network response exceeds response Body.')),
        true,
    );
});


// The AI chat words a lost request for its own messages. Opened with no connection, or left by a
// reload as it opened, it showed the red error (the nightly run, Firefox, 2026-12-26).
test('an AI request that lost its connection is no fatal error, one the server failed is', async (t) => {
    const { AiApiError, AiUnreachableError } = await import('../../app/static/js/modules/ai-chat/ai-chat-api.js');
    const lost = new AiUnreachableError('Could not reach the MetaList AI service', new TypeError('Failed to fetch'));
    assert.equal(lost instanceof AiApiError, true, 'the chat shows it as any other AI failure');
    assert.equal(shouldSuppressFatalOverlay(lost), true);
    assert.equal(shouldSuppressFatalOverlay(new AiApiError('Failed to load AI chat session (500)')), false);
    assert.throws(() => new AiUnreachableError('Could not reach', new Error('Malformed response payload')), /lost connection/);
});


test('unexpected client failures still reach the fatal error overlay', () => {
    assert.equal(
        shouldSuppressFatalOverlay(new Error('Malformed response payload')),
        false,
    );
});


// Restoring the open vault ends the session; until its dialog is closed every request is refused
// (the maintainer's dad, 2026-11-18: the checks a tab runs when shown again each showed a red error).
test('a request refused while the page waits to reload after a restore is no fatal error', (t) => {
    const refused = new HttpRequestError('Request failed (401): Not authenticated');
    assert.equal(shouldSuppressFatalOverlay(refused), false, 'refused at any other time: fatal');

    setRestoringOpenVault(true);
    t.after(() => setRestoringOpenVault(false));

    assert.equal(shouldSuppressFatalOverlay(refused), true);
    assert.equal(shouldSuppressFatalOverlay(new Error('Malformed response payload')), false, 'another error still shows');
});


// After a server restart the login screen comes over the page, which stays as it is underneath
// and is signed out until the password is typed. Typing it is a key press, on which the trim,
// backup and password-audit notices ask the server (2026-12-03, a restarted hosted vault: "Reading
// unused files failed: 401" over the login screen).
test('a request refused while the login screen is over the page after a restart is no fatal error', async (t) => {
    const { setLoginOverPage } = await import('../../app/static/js/modules/excalidraw/excalidraw-editor-state.js');
    const refused = new HttpRequestError('Reading unused files failed: 401 Unauthorized');
    assert.equal(shouldSuppressFatalOverlay(refused), false, 'refused at any other time: fatal');

    setLoginOverPage(true);
    t.after(() => setLoginOverPage(false));

    assert.equal(shouldSuppressFatalOverlay(refused), true);
    assert.equal(shouldSuppressFatalOverlay(new Error('Malformed response payload')), false, 'another error still shows');
});


test('a request refused once a request found the page signed out, before the login shows, is no fatal error', async (t) => {
    const { setPageFoundSignedOut } = await import('../../app/static/js/modules/excalidraw/excalidraw-editor-state.js');
    const refused = new HttpRequestError('Reminder request failed: 401 Unauthorized');
    assert.equal(shouldSuppressFatalOverlay(refused), false, 'refused at any other time: fatal');

    setPageFoundSignedOut(true);
    t.after(() => setPageFoundSignedOut(false));

    assert.equal(shouldSuppressFatalOverlay(refused), true);
    assert.equal(shouldSuppressFatalOverlay(new Error('Malformed response payload')), false, 'another error still shows');
});

test('input the server rejected becomes a polite warning, other failures do not', () => {
    assert.equal(
        rejectedInputWarning(new ServerInputRejectedError("Unclosed quote '\"' in search query")),
        "That could not be used: Unclosed quote '\"' in search query.",
    );
    // A refusal that is whole sentences keeps its own full stop, and gets no second one.
    assert.equal(
        rejectedInputWarning(new ServerInputRejectedError('This vault has room for 0 more. Delete notes to make room.')),
        'That could not be used: This vault has room for 0 more. Delete notes to make room.',
    );
    // Unexpected failures stay fatal and loud.
    assert.equal(rejectedInputWarning(new HttpRequestError('API call failed: 500 Internal Server Error')), null);
    assert.equal(rejectedInputWarning(new Error('Malformed response payload')), null);
});


// The browser's note that a ResizeObserver's callback changed the layout again, so it holds the
// rest of its notifications for the next frame: not a failure in MetaList, and no error object
// comes with it. 0.28.1 listened from the login page on, caught it as the page laid itself out,
// and showed it as a fatal error on every load (the maintainer's dad, Windows, 2026-11-12).
test('the browser\'s ResizeObserver loop note is not a fatal error', () => {
    for (const message of [
        'ResizeObserver loop completed with undelivered notifications.',
        'ResizeObserver loop limit exceeded',
    ]) {
        assert.equal(isBrowserResizeObserverNote({ message, error: null }), true, message);
        assert.equal(isBrowserResizeObserverNote({ message, error: undefined }), true, message);
    }
});


test('a real error that mentions ResizeObserver still reaches the fatal error overlay', () => {
    const thrown = new Error('ResizeObserver loop completed with undelivered notifications.');
    assert.equal(isBrowserResizeObserverNote({ message: thrown.message, error: thrown }), false);
    assert.equal(isBrowserResizeObserverNote({ message: 'Script error.', error: null }), false);
});


// Safari's Share button runs Safari's own script in the page (the share sheet's title and icon),
// and an error there reaches the page muted: "Script error.", no error, no file, no line. It showed
// as a fatal error on an iPhone (2026-12-04). MetaList's own scripts are all from its origin (the
// script policy allows nothing else), and a browser never mutes those.
test('a muted error from a script not the page\'s own is not a fatal error', () => {
    assert.equal(isMutedForeignScriptError({ message: 'Script error.', error: null, filename: '', lineno: 0, colno: 0 }), true);
    assert.equal(isMutedForeignScriptError({ message: 'Script error.', error: undefined, filename: '', lineno: 0, colno: 0 }), true);
});


test('an error MetaList can see still reaches the fatal error overlay', () => {
    const thrown = new Error('Script error.');
    assert.equal(isMutedForeignScriptError({ message: thrown.message, error: thrown, filename: '', lineno: 0, colno: 0 }), false);
    assert.equal(isMutedForeignScriptError({ message: 'Script error.', error: null, filename: 'https://example.local/static/js/main.js', lineno: 3, colno: 7 }), false);
    assert.equal(isMutedForeignScriptError({ message: 'Uncaught TypeError: x is undefined', error: null, filename: '', lineno: 0, colno: 0 }), false);
});
