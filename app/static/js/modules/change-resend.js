import { isNetworkTransportError } from './api-failure-classification-service.js';
import { HTTP_STATUS } from './http-status.js';
import { MS_PER_DAY, MS_PER_MINUTE } from './time-units.js';

// Saves that survive a bad connection, step 3 (docs/ready-to-build/commit-and-shutdown-protocol.md
// §3.2–3.3): each change carries a random ID. One whose request fails on its way, or whose answer
// is lost, is sent again with the same ID after these pauses; the server applies it once
// (app/services/applied_changes.py). The pauses end within the command gate's watchdog (15 s).
export const CHANGE_ID_HEADER = 'X-Metalist-Change-Id';
const FIRST_CHANGE_RETRY_PAUSE_MS = 1000;
const SECOND_CHANGE_RETRY_PAUSE_MS = 2000;
const LAST_CHANGE_RETRY_PAUSE_MS = 5000;
const CHANGE_RETRY_PAUSES_MS = Object.freeze([FIRST_CHANGE_RETRY_PAUSE_MS, SECOND_CHANGE_RETRY_PAUSE_MS, LAST_CHANGE_RETRY_PAUSE_MS]);
// A suspended tab ends its pause when it wakes, which can be days later. The server remembers an
// ID for CHANGE_ID_RETENTION_DAYS (7) and would apply a change it has forgotten a second time, so
// the page stops well before that. A laptop closed overnight still sends its change.
const RESEND_WITHIN_DAYS = 1;
// What a proxy on the way answers in the server's place when it stops waiting for it: MetaList's
// own HTTPS address 502 (app/https_proxy.py), a hosting service's 504.
const PROXY_GAVE_UP_STATUSES = Object.freeze([HTTP_STATUS.BAD_GATEWAY, HTTP_STATUS.GATEWAY_TIMEOUT]);
// A request cut off after this long was held by a server at work. One that can't be reached fails sooner.
const HELD_BY_SERVER_MS = MS_PER_MINUTE;

function pause(ms) {
    return new Promise((resolve) => { setTimeout(resolve, ms); });
}

// Whether sending a request again cannot apply its change twice. One without a change ID changes
// nothing more when repeated, at any age. A clock set back since leaves the age unknown.
function isSafeToSendAgain(init, firstSentAt) {
    if (!Object.hasOwn(init.headers, CHANGE_ID_HEADER)) return true;
    const age = Date.now() - firstSentAt;
    return age >= 0 && age <= RESEND_WITHIN_DAYS * MS_PER_DAY;
}

function isLostOnTheWay(error) {
    return isNetworkTransportError(error) && error.name !== 'AbortError';
}

// A change's request, sent again with its change ID while the server can't be reached. A request
// the caller cancelled (AbortError) is not sent again. One too old to be sent again fails as an
// unreachable server's does: the page says "Not saved, reconnecting…", then reads what the server
// has, and the note being edited keeps its text.
export async function fetchChange(url, init) {
    const firstSentAt = Date.now();
    for (const pauseMs of [...CHANGE_RETRY_PAUSES_MS, null]) {
        const [outcome] = await Promise.allSettled([fetch(url, init)]);
        if (outcome.status === 'fulfilled') return outcome.value;
        if (!isLostOnTheWay(outcome.reason) || pauseMs === null) throw outcome.reason;
        await pause(pauseMs);
        if (!isSafeToSendAgain(init, firstSentAt)) throw outcome.reason;
    }
    throw new Error('fetchChange returns or throws on its last attempt');
}

// An import's request. It works for as long as its files take without a word, so a proxy or the
// connection can give up first while it goes on. Asked again with the same change ID, the server
// waits for it and answers what it did (routes/imports.py). That wait can be cut off as well: only
// requests that fail soon count toward the last try, so an import of hours is followed to its end.
export async function fetchImport(url, init) {
    const firstSentAt = Date.now();
    const pausesLeft = [...CHANGE_RETRY_PAUSES_MS];
    while (true) {
        const sentAt = Date.now();
        const [outcome] = await Promise.allSettled([fetch(url, init)]);
        const isLost = outcome.status === 'rejected';
        if (isLost && !isLostOnTheWay(outcome.reason)) throw outcome.reason;
        if (!isLost && !PROXY_GAVE_UP_STATUSES.includes(outcome.value.status)) return outcome.value;
        if (Date.now() - sentAt >= HELD_BY_SERVER_MS) pausesLeft.splice(0, pausesLeft.length, ...CHANGE_RETRY_PAUSES_MS);
        const isLastTry = pausesLeft.length === 0;
        if (!isLastTry) await pause(pausesLeft.shift());
        if (!isLastTry && isSafeToSendAgain(init, firstSentAt)) continue;
        if (isLost) throw outcome.reason;
        return outcome.value;
    }
}
