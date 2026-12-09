// Whether the full-screen Excalidraw editor is open. While it is, MetaList's document-level
// keyboard, mouse, clipboard and drag handlers stand aside so Excalidraw receives every event.
// They stand aside the same way while the login screen covers the page after a server restart
// (auth.js, signBackInAfterRestart), so a press on the login form leaves the edited note alone.
// This module is a leaf: global event modules import it without creating import cycles.
import { ApplicationState } from '../application-state.js';

const INITIAL_SIGN_IN_GENERATION = 0;

const editorState = ApplicationState.createFields('excalidraw-editor-state', {
    isOpen: false,
    isLoginOverPage: false,
    isPageFoundSignedOut: false,
    signInGeneration: INITIAL_SIGN_IN_GENERATION,
});

// Incremented each time a sign-in or re-sign-in finishes, so an in-flight 401 from an
// earlier session that rejects right after signBackInAfterRestart can still be recognized
// as stale (error-overlay.js).
export function signInGeneration() {
    return editorState.signInGeneration;
}

export function advanceSignInGeneration() {
    editorState.signInGeneration += 1;
}

// A request found this page signed out (a 401), and the page is locking or signing back in
// (auth.js, forceLogout and signBackInAfterRestart). Set at once, before that work's own
// requests answer, so other requests refused meanwhile are expected (error-overlay.js); cleared
// once the page is signed in again.
export function setPageFoundSignedOut(isFound) {
    if (typeof isFound !== 'boolean') {
        throw new Error('setPageFoundSignedOut requires a boolean');
    }
    if (editorState.isPageFoundSignedOut !== isFound) editorState.isPageFoundSignedOut = isFound;
}

export function isPageFoundSignedOut() {
    return editorState.isPageFoundSignedOut;
}

export function setLoginOverPage(isShown) {
    if (typeof isShown !== 'boolean') {
        throw new Error('setLoginOverPage requires a boolean');
    }
    if (editorState.isLoginOverPage === isShown) {
        throw new Error(`The login screen is already ${isShown ? 'over' : 'off'} the page`);
    }
    editorState.isLoginOverPage = isShown;
}

export function isLoginOverPage() {
    return editorState.isLoginOverPage;
}

export function isExcalidrawEditorOpen() {
    return editorState.isOpen;
}

export function setExcalidrawEditorOpen(isOpen) {
    if (typeof isOpen !== 'boolean') {
        throw new Error('setExcalidrawEditorOpen requires a boolean');
    }
    if (editorState.isOpen === isOpen) {
        throw new Error(`Excalidraw editor is already ${isOpen ? 'open' : 'closed'}`);
    }
    editorState.isOpen = isOpen;
}

// Wrap a document-level MetaList handler so it ignores events while the diagram editor is open.
export function unlessDiagramEditorOpen(handler) {
    if (typeof handler !== 'function') {
        throw new Error('unlessDiagramEditorOpen requires a handler function');
    }
    return function handleUnlessDiagramEditorOpen(event) {
        if (editorState.isOpen || editorState.isLoginOverPage) {
            return undefined;
        }
        return handler.call(this, event);
    };
}
