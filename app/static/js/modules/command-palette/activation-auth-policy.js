import { rethrowUnexpectedError } from '../expected-errors.js';
import { AuthenticationRequiredError } from '../client-state-api.js';

const EXPIRED_SESSION_MESSAGE = 'Your session has expired. Please log in again.';


/**
 * Saves a command's use while the command runs: the count orders the menu the next time it opens,
 * so nothing the user sees waits for it. Any failure but a lost sign-in rejects, and is shown as
 * every failed request is.
 */
export async function saveUsageBesideActivation({
    saveUsage,
    handleAuthenticationRequired,
}) {
    if (typeof saveUsage !== 'function') {
        throw new Error('saveUsageBesideActivation requires saveUsage function');
    }
    if (typeof handleAuthenticationRequired !== 'function') {
        throw new Error('saveUsageBesideActivation requires handleAuthenticationRequired function');
    }

    await saveUsage().then(
        () => {},
        (error) => {
            rethrowUnexpectedError(error);
            if (!(error instanceof AuthenticationRequiredError)) {
                throw error;
            }
            handleAuthenticationRequired(EXPIRED_SESSION_MESSAGE);
        },
    );
}
