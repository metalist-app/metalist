import { ApplicationState } from './application-state.js';
import { isNetworkTransportError } from './api-failure-classification-service.js';
import { HTTP_STATUS } from './http-status.js';

export class UserInputRejected extends Error {}

// Input refused because of one field, which the error dialog then names (modals/error-dialog.js).
export class FieldInputRejected extends UserInputRejected {
    constructor(message, fieldId) {
        super(message);
        if (typeof fieldId !== 'string' || fieldId.length === 0) {
            throw new Error('FieldInputRejected requires the field id');
        }
        this.name = 'FieldInputRejected';
        this.fieldId = fieldId;
        ApplicationState.own(this, 'FieldInputRejected', new.target === FieldInputRejected);
    }
}

export class HttpRequestError extends Error {
    constructor(message) {
        super(message);
        this.name = 'HttpRequestError';
    }
}

// Marks an HTTP 401 error from a session generation superseded by a concurrent re-sign-in
// so callers and error-overlay.js never treat stale refusals as fatal.
export class SupersededAuthError extends HttpRequestError {
    constructor(message) {
        super(message);
        this.name = 'SupersededAuthError';
    }
}

// Marks an HTTP 401 error with the sign-in generation active when the request started, so
// a refusal that settles after a concurrent re-sign-in finishes is not shown as fatal.
export function withAuthRefusalContext(error, status, startedSignInGeneration) {
    if (!(error instanceof HttpRequestError)) {
        throw new Error('withAuthRefusalContext requires an HttpRequestError');
    }
    if (status === HTTP_STATUS.UNAUTHORIZED && Number.isInteger(startedSignInGeneration)) {
        error.httpStatus = status;
        error.startedSignInGeneration = startedSignInGeneration;
    }
    return error;
}

// The server rejected what the user entered (e.g. a search that does not
// parse). Shown as a polite warning, never as a fatal error.
export class ServerInputRejectedError extends HttpRequestError {
    constructor(message) {
        super(message);
        this.name = 'ServerInputRejectedError';
    }
}

// A change to a root note another view is editing, not taken over (multi-view editing step 4): a
// change to the whole view, or one refused again after taking the root over.
export class NoteLockedElsewhereError extends ServerInputRejectedError {
    constructor(message) {
        super(message);
        this.name = 'NoteLockedElsewhereError';
    }
}

// A file edited in MetaList (an Excalidraw diagram) was saved elsewhere since this window loaded it.
export class FileRevisionConflictError extends HttpRequestError {
    constructor(message, currentRevision) {
        super(message);
        this.name = 'FileRevisionConflictError';
        if (!Number.isInteger(currentRevision) || currentRevision < 1) {
            throw new Error('FileRevisionConflictError requires a positive integer currentRevision');
        }
        this.currentRevision = currentRevision;
    }
}

// The server no longer holds the diagram editing session (it expired, or the app was locked).
export class FileEditSessionExpiredError extends HttpRequestError {
    constructor(message) {
        super(message);
        this.name = 'FileEditSessionExpiredError';
    }
}

// Leaving the note being edited while MetaList cannot reach its server: the note stays open with
// its text, which is sent once the server answers again (docs/ui/state-handling.md).
export class KeptWhileDisconnected extends Error {
    constructor(noteId) {
        super(`Note ${noteId} stays open until MetaList reaches its server`);
        this.name = 'KeptWhileDisconnected';
        ApplicationState.own(this, 'KeptWhileDisconnected', new.target === KeptWhileDisconnected);
    }
}

// A save refused because another view changed the note since this one opened it (§3.4 of
// commit-and-shutdown-protocol.md): the typing waits on a card for copying (edit-lock-service.js).
export class NoteChangedElsewhereError extends HttpRequestError {
    constructor(message) {
        super(message);
        this.name = 'NoteChangedElsewhereError';
    }
}

// A change sent again after its answer was lost, which the server had applied already
// (api-client.js; app/services/applied_changes.py). The command that sent it ends here; the view
// shows the change as it shows one made elsewhere (live-changes-service.js).
export class ChangeAlreadyApplied extends Error {
    constructor(url) {
        super(`The change sent to ${url} was applied already; its answer was lost`);
        this.name = 'ChangeAlreadyApplied';
        ApplicationState.own(this, 'ChangeAlreadyApplied', new.target === ChangeAlreadyApplied);
    }
}

// Aborting a scoped UI task (closing a modal, cancelling a stale search or panel reload)
// is expected lifecycle control flow rather than an unexpected defect.
export class ScopeAbortedError extends Error {
    constructor(scopeName) {
        super(`UI scope aborted: ${scopeName}`);
        this.name = 'ScopeAbortedError';
    }
}

// This whitelist covers expected platform failures, not arbitrary Error,
// TypeError, or errors whose message merely happens to mention fetch.
export function rethrowUnexpectedError(error) {
    if (error instanceof ScopeAbortedError) return;
    if (error instanceof UserInputRejected || error instanceof HttpRequestError || isNetworkTransportError(error)) return;
    if (error instanceof KeptWhileDisconnected || error instanceof ChangeAlreadyApplied) return;
    if (error instanceof DOMException && ['NotAllowedError', 'AbortError', 'NotSupportedError'].includes(error.name)) return;
    throw error;
}
