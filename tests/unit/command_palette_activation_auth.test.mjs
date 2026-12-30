import assert from 'node:assert/strict';
import test from 'node:test';

import { AuthenticationRequiredError } from '../../app/static/js/modules/client-state-api.js';
import { saveUsageBesideActivation } from '../../app/static/js/modules/command-palette/activation-auth-policy.js';

function mustNotAskToSignIn() {
    throw new Error('Authentication handler must not run');
}


test('a lost sign-in found while saving a command\'s use asks for a clean logout', async () => {
    const logoutMessages = [];

    await saveUsageBesideActivation({
        saveUsage: async () => {
            throw new AuthenticationRequiredError('Authentication required');
        },
        handleAuthenticationRequired: (message) => {
            logoutMessages.push(message);
        },
    });

    assert.deepEqual(logoutMessages, ['Your session has expired. Please log in again.']);
});


test('a command\'s use is saved once', async () => {
    let saves = 0;

    await saveUsageBesideActivation({
        saveUsage: async () => {
            saves += 1;
        },
        handleAuthenticationRequired: mustNotAskToSignIn,
    });

    assert.equal(saves, 1);
});


test('any other failure to save a command\'s use is still shown', async () => {
    const saveError = new Error('Database write failed');

    await assert.rejects(
        saveUsageBesideActivation({
            saveUsage: async () => {
                throw saveError;
            },
            handleAuthenticationRequired: mustNotAskToSignIn,
        }),
        (error) => error === saveError,
    );
});
