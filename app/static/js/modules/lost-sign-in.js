// Whether a status check that found this page signed out means the server restarted since the
// page signed in: its sign-in ended with the server's old run (an update, a crash), and the page
// signs back in, keeping its unsent text. The same run means the sign-in itself was ended, by a
// Lock, a timeout or a restore: the page goes to Session locked (auth.js), except one that timed
// out holding unsaved text (hasSignInTimedOut). No run known yet (the page never signed in) is no
// restart.
export const NO_RUN_KNOWN = null;

export function hasLostSignInToRestart({ signedInRunId, status }) {
    if (signedInRunId !== NO_RUN_KNOWN && (typeof signedInRunId !== 'string' || signedInRunId.length === 0)) {
        throw new Error('hasLostSignInToRestart requires the run signed in under, or none');
    }
    if (!status || typeof status !== 'object' || typeof status.server_run_id !== 'string' || status.server_run_id.length === 0) {
        throw new Error('hasLostSignInToRestart requires a status with server_run_id');
    }
    if (typeof status.authenticated !== 'boolean') {
        throw new Error('hasLostSignInToRestart requires whether the status found the page signed in');
    }
    return !status.authenticated && signedInRunId !== NO_RUN_KNOWN && signedInRunId !== status.server_run_id;
}

// Whether the idle timeout ended this page's sign-in, rather than a Lock, a Sign Out or a restore.
// A server not restarted since the update that says so sends nothing: the page then locks.
export function hasSignInTimedOut(status) {
    if (!status || typeof status !== 'object') {
        throw new Error('hasSignInTimedOut requires a status');
    }
    if (!Object.hasOwn(status, 'sign_in_timed_out')) return false;
    if (typeof status.sign_in_timed_out !== 'boolean') {
        throw new Error('A status says whether the sign-in timed out with true or false');
    }
    return status.sign_in_timed_out;
}
