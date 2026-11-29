import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_RUN_KNOWN, hasLostSignInToRestart } from '../../app/static/js/modules/lost-sign-in.js';

// A page signed out by a server restart signs back in and keeps its unsent text; one signed out
// by a Lock or a timeout goes to Session locked (saves that survive a bad connection, case 4).

test('signed out under a new server run is a restart', () => {
    assert.equal(hasLostSignInToRestart({ signedInRunId: 'run-a', status: { authenticated: false, server_run_id: 'run-b' } }), true);
});

test('signed out under the same run is a Lock or a timeout, not a restart', () => {
    assert.equal(hasLostSignInToRestart({ signedInRunId: 'run-a', status: { authenticated: false, server_run_id: 'run-a' } }), false);
});

test('signed in is no lost sign-in, whatever the run', () => {
    assert.equal(hasLostSignInToRestart({ signedInRunId: 'run-a', status: { authenticated: true, server_run_id: 'run-b' } }), false);
});

test('a page that never signed in has lost nothing to a restart', () => {
    assert.equal(hasLostSignInToRestart({ signedInRunId: NO_RUN_KNOWN, status: { authenticated: false, server_run_id: 'run-b' } }), false);
});

test('a status without the server run fails loudly', () => {
    assert.throws(() => hasLostSignInToRestart({ signedInRunId: 'run-a', status: { authenticated: false } }));
    assert.throws(() => hasLostSignInToRestart({ signedInRunId: '', status: { authenticated: false, server_run_id: 'run-b' } }));
});
