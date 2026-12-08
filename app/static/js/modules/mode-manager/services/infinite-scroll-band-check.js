// Whether the notes changed while a band request was out: then the band edges measured before
// belong to another list, and the server's answer can't be checked against them. Seen by this
// view's own change counter, or, for a change made elsewhere (another tab, a direct request), by
// the count of roots (GitHub's repeated runs, Firefox, 2026-12-08: a fatal "blocked" error).
export function listChangedDuringRequest({ uuidBefore, uuidAfter, totalBefore, totalAfter }) {
    if (uuidAfter !== uuidBefore) return true;
    return totalAfter !== totalBefore;
}
