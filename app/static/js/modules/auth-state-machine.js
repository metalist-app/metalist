import { ApplicationState } from './application-state.js';
import { NO_RUN_KNOWN, hasLostSignInToRestart } from './lost-sign-in.js';
import {
    advanceSignInGeneration,
    isLoginOverPage,
    isPageFoundSignedOut,
    setLoginOverPage,
    setPageFoundSignedOut,
    signInGeneration,
} from './excalidraw/excalidraw-editor-state.js';

export const AUTH_PHASE = Object.freeze({
    UNINITIALIZED: 'uninitialized',
    SIGNED_OUT: 'signed_out',
    SIGNED_IN: 'signed_in',
    RECLAIMING_PASSWORDLESS: 'reclaiming_passwordless',
    RE_SIGN_IN_PASSWORD: 're_sign_in_password',
    LOCKED: 'locked',
});

const INITIAL_STATE = AUTH_PHASE.UNINITIALIZED;

const fsmState = ApplicationState.createFields('auth-state-machine', {
    phase: INITIAL_STATE,
    serverRunId: NO_RUN_KNOWN,
    isPasswordChanging: false,
});

function syncOverlaySignedOutFlags(phase) {
    const signedOut = [
        AUTH_PHASE.SIGNED_OUT,
        AUTH_PHASE.RECLAIMING_PASSWORDLESS,
        AUTH_PHASE.RE_SIGN_IN_PASSWORD,
        AUTH_PHASE.LOCKED,
    ].includes(phase);
    setPageFoundSignedOut(signedOut);
    const shouldShowLoginOverPage = phase === AUTH_PHASE.RE_SIGN_IN_PASSWORD;
    if (isLoginOverPage() !== shouldShowLoginOverPage) {
        setLoginOverPage(shouldShowLoginOverPage);
    }
}

function transitionTo(nextPhase) {
    if (fsmState.phase !== nextPhase) fsmState.phase = nextPhase;
    syncOverlaySignedOutFlags(nextPhase);
}

/**
 * Single authoritative authentication lifecycle state machine shared by auth.js, transport,
 * and error handling so concurrent restarts, reclaims, and late 401s cannot disagree.
 */
export const AuthStateMachine = Object.freeze({
    snapshot() {
        return Object.freeze({
            phase: fsmState.phase,
            serverRunId: fsmState.serverRunId,
            generation: signInGeneration(),
            isPasswordChanging: fsmState.isPasswordChanging,
            isSignedOut: isPageFoundSignedOut(),
            isLoginOverPage: isLoginOverPage(),
        });
    },

    get phase() {
        return fsmState.phase;
    },

    get generation() {
        return signInGeneration();
    },

    get serverRunId() {
        return fsmState.serverRunId;
    },

    get isPasswordChanging() {
        return fsmState.isPasswordChanging;
    },

    get isSigningBackIn() {
        return [
            AUTH_PHASE.RECLAIMING_PASSWORDLESS,
            AUTH_PHASE.RE_SIGN_IN_PASSWORD,
        ].includes(fsmState.phase);
    },

    hasLostSignInToRestart(status) {
        return hasLostSignInToRestart({ signedInRunId: fsmState.serverRunId, status });
    },

    isSupersededGeneration(startedGeneration) {
        return Number.isInteger(startedGeneration) && startedGeneration !== signInGeneration();
    },

    noteInitialSignedOut() {
        transitionTo(AUTH_PHASE.SIGNED_OUT);
    },

    noteSignedIn(runId) {
        if (typeof runId !== 'string' || runId.length === 0) {
            throw new Error('AuthStateMachine.noteSignedIn requires a non-empty server run id');
        }
        const wasSigningIn = [
            fsmState.phase !== AUTH_PHASE.SIGNED_IN,
            fsmState.serverRunId !== runId,
        ].includes(true);
        if (fsmState.serverRunId !== runId) {
            fsmState.serverRunId = runId;
        }
        if (wasSigningIn) {
            advanceSignInGeneration();
        }
        transitionTo(AUTH_PHASE.SIGNED_IN);
    },

    advanceGenerationAfterSessionEstablished() {
        advanceSignInGeneration();
    },

    completeLoginOverPage() {
        advanceSignInGeneration();
        transitionTo(AUTH_PHASE.SIGNED_IN);
    },

    beginRestartRecovery(status) {
        if (!hasLostSignInToRestart({ signedInRunId: fsmState.serverRunId, status })) {
            throw new Error('AuthStateMachine.beginRestartRecovery requires a restart status');
        }
        if (this.isSigningBackIn) {
            throw new Error('AuthStateMachine is already signing back in');
        }
        const nextPhase = status.has_password === true
            ? AUTH_PHASE.RE_SIGN_IN_PASSWORD
            : AUTH_PHASE.RECLAIMING_PASSWORDLESS;
        transitionTo(nextPhase);
        return nextPhase;
    },

    markSignedOutPendingCheck() {
        if (!this.isSigningBackIn) {
            transitionTo(AUTH_PHASE.SIGNED_OUT);
        }
    },

    markLocked() {
        transitionTo(AUTH_PHASE.LOCKED);
    },

    setPasswordChanging(active) {
        if (typeof active !== 'boolean') {
            throw new Error('AuthStateMachine.setPasswordChanging requires boolean');
        }
        if (fsmState.isPasswordChanging !== active) {
            fsmState.isPasswordChanging = active;
        }
    },

    resetForTest() {
        if (fsmState.phase !== INITIAL_STATE) fsmState.phase = INITIAL_STATE;
        if (fsmState.serverRunId !== NO_RUN_KNOWN) fsmState.serverRunId = NO_RUN_KNOWN;
        if (fsmState.isPasswordChanging !== false) fsmState.isPasswordChanging = false;
        setPageFoundSignedOut(false);
        if (isLoginOverPage()) setLoginOverPage(false);
    },
});
