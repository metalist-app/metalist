import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

import {ApplicationState} from '../../app/static/js/modules/application-state.js';
import {HttpRequestError, KeptWhileDisconnected, ChangeAlreadyApplied, NoteChangedElsewhereError} from '../../app/static/js/modules/expected-errors.js';
import {NO_RUN_KNOWN, hasLostSignInToRestart} from '../../app/static/js/modules/lost-sign-in.js';
import {freeGate} from './gate_stand_ins.mjs';

function moduleSource(path) {
  return readFileSync(new URL(`../../app/static/js/modules/${path}`, import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\s*/gm, '')
    .replace(/^export /gm, '');
}

function createAuthSimulation(initialRunId, server) {
  let signedInServerRunId = initialRunId;
  let isSigningBackIn = false;
  let forcingLogout = false;
  let pageFoundSignedOut = false;
  let loginOverPage = false;
  let signBackInCalls = 0;
  let lockCalls = 0;
  let resumeCalls = 0;

  const auth = {
    get isSigningBackIn() {
      return isSigningBackIn;
    },
    get signedInServerRunId() {
      return signedInServerRunId;
    },
    noteSignedInServerRun(runId) {
      signedInServerRunId = runId;
    },
    hasLostSignInToRestart(status) {
      return hasLostSignInToRestart({signedInRunId: signedInServerRunId, status});
    },
    async signBackInAfterRestart(status) {
      if (!this.hasLostSignInToRestart(status)) {
        throw new Error('Auth.signBackInAfterRestart requires a sign-in lost to a restart');
      }
      if (isSigningBackIn) {
        throw new Error('The page is already signing back in');
      }
      signBackInCalls += 1;
      isSigningBackIn = true;
      pageFoundSignedOut = true;
      if (status.has_password !== true) {
        await server.claimPasswordless();
        isSigningBackIn = false;
        signedInServerRunId = status.server_run_id;
        pageFoundSignedOut = false;
        resumeCalls += 1;
        return;
      }
      loginOverPage = true;
    },
    forceLogout() {
      pageFoundSignedOut = true;
      if (isSigningBackIn || forcingLogout) return;
      forcingLogout = true;
      if (signedInServerRunId === NO_RUN_KNOWN) {
        lockCalls += 1;
        return;
      }
      return this._lockUnlessServerRestarted();
    },
    async _lockUnlessServerRestarted() {
      const runWhenAsked = signedInServerRunId;
      const status = await server.fetchStatus().finally(() => {
        forcingLogout = false;
      });
      if (status === null) {
        lockCalls += 1;
        return;
      }
      if (isSigningBackIn || signedInServerRunId !== runWhenAsked) return;
      if (!this.hasLostSignInToRestart(status)) {
        lockCalls += 1;
        return;
      }
      await this.signBackInAfterRestart(status);
    },
    stats: () => ({
      signBackInCalls,
      lockCalls,
      resumeCalls,
      isSigningBackIn,
      pageFoundSignedOut,
      loginOverPage,
      signedInServerRunId,
    }),
  };
  return auth;
}

function buildPollingHarness(auth, fetchImpl) {
  const source = moduleSource('mode-manager/services/polling-service.js');
  let vaultAccess = 'writable';
  let restored = 0;
  let errors = 0;
  const dependencies = {
    ApplicationState,
    ModeContext: {userActivity: false, setUserActivity() {}},
    fetch: fetchImpl,
    CONFIG: {API: {AUTH: {SESSIONS: '/sessions', STATUS: '/status'}}},
    CommandGate: freeGate(),
    Logger: {logDebug() {}, logError() {}},
    ErrorHandler: {
      handleConnectionRestored() { restored += 1; },
      handleApiError() { errors += 1; },
    },
    Auth: auth,
    buildSessionHeaders: () => ({}), EDITOR_PAGE_HEADERS: { 'X-Metalist-Page': 'test-page' },
    noticeStatusRevisions() {},
    ownAnswersSoFar: () => 0,
    noteVaultAccess(next) { if (next !== undefined) vaultAccess = next; },
    ReadOnlyVault: {async followVaultAccess() {}},
    checkBackgroundWork: async () => {},
    sendUnsentTextAfterReconnecting() {},
    showNotesAgain() {},
    leaveTakenOverEditing() {},
    sessionStorage: {getItem: () => null},
    window: {setTimeout: () => 1, clearTimeout() {}},
  };
  const check = new Function(...Object.keys(dependencies), `${source}\nreturn checkConnectivityAndUpdates;`)(...Object.values(dependencies));
  return {
    check,
    stats: () => ({vaultAccess, restored, errors}),
  };
}

test('exhaustive interleavings of polling ping and 401 handler across server restarts', async () => {
  for (const hasPassword of [false, true]) {
    for (const pingResolvesFirst of [true, false]) {
      for (const claimResolvesBeforeSecondStatus of [true, false]) {
        const pendingStatus = [];
        const pendingClaims = [];
        const serverState = {
          authenticated: false,
          server_run_id: 'run-2',
          has_password: hasPassword,
          vault_access: 'writable',
          link_title_revision: 0,
          first_page_revision: 0,
          notes_revision: 0,
          edit_lock: {},
        };
        const server = {
          fetchStatus: () => new Promise(resolve => { pendingStatus.push(() => resolve({...serverState})); }),
          claimPasswordless: () => new Promise(resolve => { pendingClaims.push(() => { serverState.authenticated = true; resolve(); }); }),
        };
        const auth = createAuthSimulation('run-1', server);
        const polling = buildPollingHarness(auth, () => new Promise(resolve => {
          pendingStatus.push(() => resolve({ok: true, json: async () => ({...serverState})}));
        }));

        const pingPromise = polling.check();
        const logoutPromise = auth.forceLogout();

        const first = pingResolvesFirst ? 0 : 1;
        const second = pingResolvesFirst ? 1 : 0;
        pendingStatus[first]();
        for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
        if (claimResolvesBeforeSecondStatus) {
          while (pendingClaims.length > 0) pendingClaims.shift()();
          for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
        }
        pendingStatus[second]();
        for (let tick = 0; tick < 10; tick += 1) {
          await Promise.resolve();
          while (pendingClaims.length > 0) pendingClaims.shift()();
        }
        await Promise.all([pingPromise, logoutPromise]);

        const st = auth.stats();
        assert.equal(st.lockCalls, 0, 'a server restart must never redirect to /locked');
        assert.equal(st.signBackInCalls, 1, 'signBackInAfterRestart runs exactly once per restart');
        assert.equal(st.loginOverPage, hasPassword);
        assert.equal(st.resumeCalls, hasPassword ? 0 : 1);
      }
    }
  }
});

test('explicit logout with matching server_run_id locks page without restart recovery', async () => {
  const server = {
    fetchStatus: async () => ({authenticated: false, server_run_id: 'run-1', has_password: true, vault_access: 'writable'}),
    claimPasswordless: async () => {},
  };
  const auth = createAuthSimulation('run-1', server);
  const polling = buildPollingHarness(auth, async () => ({
    ok: true,
    json: async () => ({authenticated: false, server_run_id: 'run-1', has_password: true}),
  }));

  // The status check alone locks it: nobody has to click first (2026-12-27).
  await polling.check();
  await new Promise(resolve => { setImmediate(resolve); });
  const st = auth.stats();
  assert.equal(st.signBackInCalls, 0);
  assert.equal(st.lockCalls, 1);
  assert.equal(polling.stats().restored, 0, 'a signed-out page is not back in service');
});

test('error-overlay suppresses 401 refusals when signed out or login is over page', async () => {
  const source = moduleSource('error-overlay.js');
  let signedOut = false;
  let loginOver = false;
  let currentSignInGen = 1;
  let authenticated = false;
  let scheduledThrows = [];
  const dependencies = {
    ApplicationState,
    isNetworkTransportError: err => err instanceof TypeError,
    ChangeAlreadyApplied,
    HttpRequestError,
    KeptWhileDisconnected,
    NoteChangedElsewhereError,
    NoteLockedElsewhereError: class NoteLockedElsewhereError extends Error {},
    ServerInputRejectedError: class ServerInputRejectedError extends Error {},
    isRestoringOpenVault: () => false,
    isLoginOverPage: () => loginOver,
    isPageFoundSignedOut: () => signedOut,
    signInGeneration: () => currentSignInGen,
    CONFIG: {API: {AUTH: {STATUS: '/status'}}},
    HTTP_STATUS: {BAD_REQUEST: 400, CONFLICT: 409, UNAUTHORIZED: 401},
    settleResult: async fn => ({ok: true, value: await fn()}),
    getRequiredTabId: () => 'tab-1',
    hasSessionIdentity: () => true,
    fetch: async () => ({ok: true, json: async () => ({authenticated})}),
    window: {setTimeout: fn => { scheduledThrows.push(fn); return 1; }},
    console,
  };
  const {shouldSuppressFatalOverlay, throwRefusalUnlessSignedOut} = new Function(
    ...Object.keys(dependencies),
    `${source}\nreturn {shouldSuppressFatalOverlay, throwRefusalUnlessSignedOut};`,
  )(...Object.values(dependencies));

  const refusal = new HttpRequestError('Authentication required');
  assert.equal(shouldSuppressFatalOverlay(refusal), false);
  signedOut = true;
  assert.equal(shouldSuppressFatalOverlay(refusal), true);
  signedOut = false;
  loginOver = true;
  assert.equal(shouldSuppressFatalOverlay(refusal), true);
  loginOver = false;

  // Even before signedOut flips locally, an async status check returning authenticated:false suppresses throwing.
  await throwRefusalUnlessSignedOut(refusal);
  assert.equal(scheduledThrows.length, 0);

  // A 401 started before a passwordless/passworded re-sign-in completed (same 19:43:37 race in connection-drop)
  // is suppressed once signInGeneration advances, even if /api/auth/status already reports authenticated:true.
  authenticated = true;
  const staleRefusal = new HttpRequestError('Authentication required');
  staleRefusal.httpStatus = 401;
  staleRefusal.startedSignInGeneration = 1;
  currentSignInGen = 2;
  assert.equal(shouldSuppressFatalOverlay(staleRefusal), true);
  await throwRefusalUnlessSignedOut(staleRefusal);
  assert.equal(scheduledThrows.length, 0);

  // A 401 from the CURRENT sign-in generation while authenticated IS still reported loudly.
  const currentRefusal = new HttpRequestError('Authentication required');
  currentRefusal.httpStatus = 401;
  currentRefusal.startedSignInGeneration = 2;
  assert.equal(shouldSuppressFatalOverlay(currentRefusal), false);
  await throwRefusalUnlessSignedOut(currentRefusal);
  assert.equal(scheduledThrows.length, 1);
});

test('reconnect-save-service saves unsent typing when writable and exits calmly when read-only', async () => {
  const source = moduleSource('mode-manager/services/reconnect-save-service.js')
    .replace(/const \{ actionExitEditingWithoutSavingOrRefreshing \} = await import\([^)]+\);/g, '')
    .replace(/const \{ actionRefreshAndMaybeSelect \} = await import\([^)]+\);/g, '');
  for (const readOnly of [false, true]) {
    let savedNoteId = null;
    let exitedWithoutSaving = 0;
    let refreshedContext = null;
    let shownCard = null;
    let dirty = true;
    const editorElement = Object.assign(Object.create(null), {innerText: 'unsent line'});
    globalThis.HTMLElement = function MockHtmlElement() {};
    Object.setPrototypeOf(editorElement, globalThis.HTMLElement.prototype);

    const dependencies = {
      isVaultReadOnly: () => readOnly,
      findNoteContentElement: () => editorElement,
      FloatingMessages: {show: card => { shownCard = card; }},
      ModeContext: {
        isEditing: true,
        currentNoteId: 'note-1',
        get isDirty() { return dirty; },
        setDirty(next) { dirty = next; },
        isConnected: true,
        isEditingNote: id => id === 'note-1',
      },
      Logger: {logDebug() {}},
      actionSaveNote: async id => { savedNoteId = id; dirty = false; },
      editedNoteHoldsUnsavedWork: () => true,
      CommandGate: {...freeGate(), runWhenFree: (_name, fn) => fn()},
      actionExitEditingWithoutSavingOrRefreshing: () => { exitedWithoutSaving += 1; },
      actionRefreshAndMaybeSelect: async ({context}) => { refreshedContext = context; },
      navigator: {clipboard: {writeText: async () => {}}},
    };
    const {sendUnsentTextAfterReconnecting, NOT_SAVED_READ_ONLY_MESSAGE} = new Function(
      ...Object.keys(dependencies),
      `${source}\nreturn {sendUnsentTextAfterReconnecting, NOT_SAVED_READ_ONLY_MESSAGE};`,
    )(...Object.values(dependencies));

    sendUnsentTextAfterReconnecting();
    await new Promise(resolve => setTimeout(resolve, 0));

    if (!readOnly) {
      assert.equal(savedNoteId, 'note-1');
      assert.equal(exitedWithoutSaving, 0);
      assert.equal(shownCard, null);
    } else {
      assert.equal(savedNoteId, null);
      assert.equal(exitedWithoutSaving, 1);
      assert.equal(refreshedContext, 'vault-became-read-only');
      assert.equal(shownCard.text, NOT_SAVED_READ_ONLY_MESSAGE);
      assert.equal(dirty, false);
    }
  }
});
