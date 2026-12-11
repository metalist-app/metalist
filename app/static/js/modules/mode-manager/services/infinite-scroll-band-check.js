// Whether the notes changed while a band request was out: then the band edges measured before
// belong to another list, and the server's answer can't be checked against them. Seen by this
// view's own change counter, or, for a change made elsewhere (another tab, a direct request), by
// the count of roots (GitHub's repeated runs, Firefox, 2026-12-08: a fatal "blocked" error).
export function listChangedDuringRequest({ uuidBefore, uuidAfter, totalBefore, totalAfter }) {
    if (uuidAfter !== uuidBefore) return true;
    return totalAfter !== totalBefore;
}

// Runs a band request with its context's "request under way" mark set, and takes the mark off
// however the request ends. Left on after a rejected request (a refusal once the server has
// restarted and the page is signed out), no more notes loaded in that context until a new search
// or another context (an audit, 2026-12-09). A dropped connection is no rejection: the request
// waits and is sent again (list-edges, "failed band request").
export function whileMarkedPending(state, request) {
    if (state === null || typeof state !== 'object' || typeof request !== 'function') {
        throw new Error('whileMarkedPending requires the context\'s poll state and a request function');
    }
    state.pendingFetch = true;
    return Promise.resolve().then(request).finally(() => { state.pendingFetch = false; });
}
