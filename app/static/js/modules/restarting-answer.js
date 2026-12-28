// While a hosted vault's container is stopped or starting (an update, a move to another
// host), the service's proxy answers in its place: 503 with the JSON body
// {"restarting": true}. The page takes that answer as no answer at all, so everything that
// handles a lost connection handles a restart the same way: the note stays open, "Not saved,
// reconnecting…" shows, a change is sent again with its change ID, and the text typed
// meanwhile is sent once the vault answers (docs/ready-to-build/commit-and-shutdown-protocol.md
// §2.3; the maintainer, 2026-12-02; docs/ui/state-handling.md, "A lost connection or a server
// restart"). MetaList's own server gives it for one thing, on the hosted service only: a request its
// storage failed (app/main.py, handle_storage_error). Any other 502 or 503 stays the error it is.
import { HTTP_STATUS } from './http-status.js';

const JSON_TYPE = 'application/json';
// What a browser's fetch says when the server can't be reached
// (api-failure-classification-service.js, isNetworkTransportError).
const UNREACHABLE_MESSAGE = 'Failed to fetch';

/** The failure of a request the proxy answered for a restarting vault: an unreachable server's. */
export class ServerRestarting extends TypeError {
    constructor() {
        super(UNREACHABLE_MESSAGE);
    }
}

// A body the proxy marked as JSON and that is none fails the request loudly: the proxy is
// set up wrong.
async function saysRestarting(response) {
    if (response.status !== HTTP_STATUS.SERVICE_UNAVAILABLE) return false;
    const type = response.headers.get('Content-Type');
    if (type === null || !type.toLowerCase().startsWith(JSON_TYPE)) return false;
    // A copy is read: an answer that is not this one reaches its caller unread.
    const body = await response.clone().json();
    return body !== null && typeof body === 'object' && body.restarting === true;
}

/**
 * `send` (a fetch) with the restarting answer from the page's own server turned into the
 * failure of an unreachable one. `pageUrl` is the page's address: another site's answers are
 * its own.
 */
export function takingRestartAsLostConnection(send, pageUrl) {
    const pageOrigin = new URL(pageUrl).origin;
    // Named for the browser suites, which skip it in a stack (browser-app-idle.mjs).
    return async function fetchUnlessRestarting(resource, init) {
        const response = await send(resource, init);
        const url = new URL(resource instanceof Request ? resource.url : String(resource), pageUrl);
        if (url.origin === pageOrigin && await saysRestarting(response)) throw new ServerRestarting();
        return response;
    };
}

/** Every request the page makes from here on (main.js, before anything fetches). */
export function takeRestartingAnswerAsLostConnection() {
    window.fetch = takingRestartAsLostConnection(window.fetch.bind(window), window.location.href);
}
