import assert from 'node:assert/strict';
import test from 'node:test';

import { AppClock } from '../../app/static/js/modules/clock.js';
import { AUTH_PHASE, AuthStateMachine } from '../../app/static/js/modules/auth-state-machine.js';
import { AppTransport } from '../../app/static/js/modules/app-transport.js';
import { HttpRequestError, SupersededAuthError } from '../../app/static/js/modules/expected-errors.js';

test('AppClock advances timeouts, intervals, and sleep deterministically in virtual mode', async (t) => {
    t.after(() => AppClock.restoreSystem());
    AppClock.installVirtual({ startEpochMs: 1000, startMonotonicMs: 0 });
    const events = [];

    const intervalId = AppClock.setInterval(() => events.push(`tick:${AppClock.now()}:${AppClock.monotonicNow()}`), 250);
    AppClock.setTimeout(() => events.push(`one:${AppClock.monotonicNow()}`), 300);
    const cancelId = AppClock.setTimeout(() => events.push('cancelled'), 100);
    AppClock.clearTimeout(cancelId);

    let wokeAt = null;
    const sleepPromise = AppClock.sleep(500).then(() => { wokeAt = AppClock.monotonicNow(); });

    await AppClock.advanceAsync(600);
    await sleepPromise;
    AppClock.clearInterval(intervalId);
    await AppClock.advanceAsync(500);

    assert.deepEqual(events, [
        'tick:1250:250',
        'one:300',
        'tick:1500:500',
    ]);
    assert.equal(wokeAt, 500);
    assert.equal(AppClock.pendingTimerCount(), 0);
});

test('AuthStateMachine tracks restart recovery and generation transitions atomically', (t) => {
    t.after(() => AuthStateMachine.resetForTest());
    AuthStateMachine.resetForTest();

    assert.equal(AuthStateMachine.phase, AUTH_PHASE.UNINITIALIZED);
    const g0 = AuthStateMachine.generation;
    AuthStateMachine.noteSignedIn('run-1');
    const g1 = AuthStateMachine.generation;
    assert.ok(g1 > g0);
    assert.equal(AuthStateMachine.phase, AUTH_PHASE.SIGNED_IN);
    assert.equal(AuthStateMachine.snapshot().isSignedOut, false);

    AuthStateMachine.beginRestartRecovery({ authenticated: false, has_password: false, server_run_id: 'run-2' });
    assert.equal(AuthStateMachine.phase, AUTH_PHASE.RECLAIMING_PASSWORDLESS);
    assert.equal(AuthStateMachine.isSigningBackIn, true);
    assert.equal(AuthStateMachine.snapshot().isSignedOut, true);
    assert.equal(AuthStateMachine.snapshot().isLoginOverPage, false);

    AuthStateMachine.noteSignedIn('run-2');
    const g2 = AuthStateMachine.generation;
    assert.ok(g2 > g1);
    assert.equal(AuthStateMachine.phase, AUTH_PHASE.SIGNED_IN);
    assert.equal(AuthStateMachine.snapshot().isSignedOut, false);
    assert.equal(AuthStateMachine.isSupersededGeneration(g1), true);
    assert.equal(AuthStateMachine.isSupersededGeneration(g2), false);

    AuthStateMachine.beginRestartRecovery({ authenticated: false, has_password: true, server_run_id: 'run-3' });
    assert.equal(AuthStateMachine.phase, AUTH_PHASE.RE_SIGN_IN_PASSWORD);
    assert.equal(AuthStateMachine.snapshot().isLoginOverPage, true);
    assert.equal(AuthStateMachine.snapshot().isSignedOut, true);

    AuthStateMachine.completeLoginOverPage();
    assert.equal(AuthStateMachine.phase, AUTH_PHASE.SIGNED_IN);
    assert.equal(AuthStateMachine.snapshot().isLoginOverPage, false);
    assert.equal(AuthStateMachine.snapshot().isSignedOut, false);
});

test('AppTransport classifies superseded 401s across concurrent sign-in as SupersededAuthError', async (t) => {
    t.after(() => {
        AppTransport.restoreSender();
        AuthStateMachine.resetForTest();
    });
    AuthStateMachine.resetForTest();
    AuthStateMachine.noteSignedIn('run-1');

    let releaseInFlightResponse;
    const responseGate = new Promise((resolve) => { releaseInFlightResponse = resolve; });
    AppTransport.setSenderForTest(async () => {
        await responseGate;
        return new Response('{"detail":"Authentication required"}', { status: 401 });
    });

    const inFlight = AppTransport.fetch('/api2/ai/chat/live', {});
    AuthStateMachine.beginRestartRecovery({ authenticated: false, has_password: false, server_run_id: 'run-2' });
    AuthStateMachine.noteSignedIn('run-2');

    releaseInFlightResponse();
    const stale401 = await inFlight;
    const classified = AppTransport.buildHttpError({
        response: stale401,
        createError: () => new HttpRequestError('Authentication required'),
    });
    assert.equal(classified instanceof SupersededAuthError, true);
});
