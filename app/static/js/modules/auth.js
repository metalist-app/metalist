import { pagePasswordRequests } from './password-requests.js';
import { isServerErrorStatus } from './http-status.js';
import { ApplicationState } from './application-state.js';
import { HttpRequestError, UserInputRejected, rethrowUnexpectedError } from './expected-errors.js';
import { settleResult } from './async-result.js';
import { pageDeployment, setsFirstPasswordAtSignIn } from './deployment-profile.js';
import { SETUP_CODE_FIELD_ID, SETUP_CODE_HEADER, setupCodeAsSent } from './setup-code.js';
import { FloatingMessages } from './floating-messages.js';
/**
 * Authentication module for handling login/logout and password management
 */
import { CONFIG } from './config.js';
import { buildSessionHeaders, initializeInstalledAppIdentity, initializeSessionIdentity, getRequiredTabId } from './session-auth.js';
import { readPasswordOperationResponse } from './password-operation-response.js';
import { clearLegacyAuthStorage, resolveStoredThemePreference } from './client-state-migration.js';
import { applyNoteLayoutSettings, noteLayoutSettingsFromPreferences } from './command-palette/note-layout-preferences.js';
import { consumeBooleanQueryFlag } from './location-flags.js';
import { isRestoringOpenVault } from './restore-session-end.js';
import {
    buildLoginNamespaceStartingNote,
    buildNamespaceLoginUrl,
    buildLoginTitle,
    parseLoginNamespaceCatalog,
} from './login-namespace-picker.js';
import { formatElapsedDuration } from './elapsed-time.js';
import { MS_PER_SECOND } from './time-units.js';
import { personActivity } from './person-activity.js';
import { escapeHtml } from './html-escape.js';
import { beginStartupTiming, enterStartupStage, finishStartupTiming } from './startup-timing.js';
import { advanceSignInGeneration, setLoginOverPage, setPageFoundSignedOut } from './excalidraw/excalidraw-editor-state.js';
import { NO_RUN_KNOWN, hasLostSignInToRestart } from './lost-sign-in.js';

// Matches the 350 ms slide in main.css (.login-view-leaving).
const LOGIN_SLIDE_MS = 350;
// How long past the slide to wait for its animationend before swapping anyway.
const LOGIN_SLIDE_GRACE_MS = 100;
// Matches the 300 ms fade in main.css (.login-page-leaving).
const LOGIN_FADE_MS = 300;
// Matches the progress bar's 0.2 s width transition in main.css (.login-progress-bar).
const LOGIN_PROGRESS_FILL_MS = 200;
// Only for a tab whose animations don't run. A busy page starts the fade late, and a timer as
// long as the fade then took the screen away part of the way through (2026-11-08).
const LOGIN_FADE_FALLBACK_MS = 3000;
const LOGIN_PAGE_LEAVING_CLASS = 'login-page-leaving';
const LOGIN_PAGE_COVERING_CLASS = 'login-page-covering';
const HYDRATION_POLL_INTERVAL_MS = 200;
const FULL_PROGRESS_PERCENT = 100;
// With a single namespace there is nothing to switch to.
const MIN_NAMESPACES_FOR_SWITCHER = 2;

export const Auth = {
    hasPassword: null,
    // The workspace's code (app-start.js), loaded once by loadApp; the module once it has.
    _appLoading: null,
    _app: null,
    _forcingLogout: false,
    // A password change is running: it ends every session itself (see runPasswordChange).
    _isPasswordChanging: false,
    _currentNamespace: null,
    _loginNamespaceRequestId: 0,
    // Hydration progress shown so far: the bar never moves backwards.
    _shownProgressPercent: 0,
    // Seconds shown beside the loading step, counted from when the loading view appears.
    _loadingStartedAt: null,
    _loadingTimerId: null,
    // The next login backs up and upgrades the database (from /auth/status).
    _isUpgradePending: false,
    // Counts login-screen fades, so a fade's late finish never hides a login screen shown since.
    _loginFadeCount: 0,
    // The server's run this page signed in under (GET /auth/status, server_run_id); null before.
    _signedInServerRunId: NO_RUN_KNOWN,
    // The login screen shows over the page after a server restart (signBackInAfterRestart).
    _isSigningBackIn: false,
    // Where the page stood when the login screen came over it: the scroll position and the caret.
    _pageBeforeSigningBackIn: null,
    
    // The workspace's code: app-start.js and the ~290 modules under it, loaded once. The login
    // page asks for it only after showing its vaults, so the vault list waits for none of it
    // (the maintainer, 2026-11-12); with no login needed, main.js asks at once.
    loadApp() {
        if (this._appLoading === null) {
            this._appLoading = import('./app-start.js').then((app) => {
                this._app = app;
                return app;
            });
        }
        return this._appLoading;
    },

    // Floating notes exist only once the workspace's code has loaded and opened one.
    _closeFloatingNotes() {
        if (this._app !== null) {
            this._app.closeAllFloatingNotes();
        }
    },

    /**
     * Initialize authentication on page load
     * Returns true if OK to proceed with app initialization
     */
    async init() {
        // The installed phone app runs standalone (display-mode standalone; iOS: navigator.standalone).
        const isStandaloneDisplay = window.matchMedia('(display-mode: standalone)').matches;
        const isIosHomeScreenApp = window.navigator.standalone === true;
        if (isStandaloneDisplay || isIosHomeScreenApp) {
            initializeInstalledAppIdentity();
        } else {
            initializeSessionIdentity();
        }
        clearLegacyAuthStorage();
        personActivity.watch(window);
        this.setupEventListeners();
        return await this.checkAuthStatus();
    },
    
    /**
     * Check authentication status and show login if needed
     * Returns true if authenticated/no password, false if login required
     */
    async checkAuthStatus() {
        const forceReauth = consumeBooleanQueryFlag({
            location: window.location,
            history: window.history,
            flagName: 'force_reauth',
        });
        if (forceReauth) {
            console.log('[Auth] force_reauth requested, clearing session state');
            this.clearSessionState();
        }

        const headers = {};
        headers['X-Metalist-Tab-Id'] = getRequiredTabId();

        const response = await fetch(CONFIG.API.AUTH.STATUS, { headers });
        if (!response.ok) {
            throw new HttpRequestError(`Status request failed with ${response.status}`);
        }

        const status = await response.json();
        if (this.hasPassword !== Boolean(status.has_password)) this.hasPassword = Boolean(status.has_password);
        if (typeof status.database_upgrade_pending !== 'boolean') {
            throw new Error('Auth status requires database_upgrade_pending');
        }
        if (this._isUpgradePending !== status.database_upgrade_pending) this._isUpgradePending = status.database_upgrade_pending;
        if (this._currentNamespace !== status.namespace) this._setCurrentNamespace(status.namespace);
        this._applySavedLook(status.client_preferences);
        console.log('[Auth] Status response received');

        if (this.hasPassword) {
            // Given its password meanwhile (another window): this page signs in like any other.
            if (this._createsFirstPassword()) this._becomeSignInForm();
            if (!status.authenticated) {
                this.showLoginModal();
                return false;
            }
            this.noteSignedInServerRun(status.server_run_id);
            return true;
        }

        // On a server a vault has a password before anything of it is shown.
        if (setsFirstPasswordAtSignIn(pageDeployment())) {
            if (!this._createsFirstPassword()) {
                throw new Error('On a server a vault without a password must be served the form that creates one');
            }
            this.showLoginModal();
            return false;
        }

        if (!status.authenticated) {
            await this.claimPasswordlessSession();
        }
        this.noteSignedInServerRun(status.server_run_id);

        return true;
    },

    // Whether the sign-in form is the one that creates the vault's password, on a server: the
    // server renders it so (index.html, data-first-password), and it becomes the sign-in form after.
    _createsFirstPassword() {
        return this._requireElement('login-form').dataset.firstPassword === 'true';
    },

    _becomeSignInForm() {
        const password = this._requireElement('login-password');
        this._requireElement('login-form').dataset.firstPassword = 'false';
        this._requireElement('login-first-password-note').remove();
        this._requireElement('login-password-confirm').remove();
        // Only a person's own server asks for one (index.html).
        const setupCode = document.getElementById(SETUP_CODE_FIELD_ID);
        if (setupCode !== null) setupCode.remove();
        password.value = '';
        password.placeholder = 'Password';
        password.setAttribute('aria-label', 'Password');
        password.autocomplete = 'current-password';
        this._setLoginSubmitBusy(false);
    },

    // The server's run this page is signed in under, from a status check that found it signed in.
    noteSignedInServerRun(runId) {
        if (typeof runId !== 'string' || runId.length === 0) {
            throw new Error('Auth.noteSignedInServerRun requires the server run id');
        }
        if (this._signedInServerRunId !== runId) this._signedInServerRunId = runId;
    },

    get isSigningBackIn() {
        return this._isSigningBackIn;
    },

    // A status check found this page signed out because the server restarted (lost-sign-in.js).
    hasLostSignInToRestart(status) {
        return hasLostSignInToRestart({ signedInRunId: this._signedInServerRunId, status });
    },

    /**
     * A sign-in lost to a server restart (an update, a crash): the page signs back in where it
     * stands, and the note being edited keeps its text, sent once signed in (saves that survive a
     * bad connection, case 4; docs/ui/state-handling.md). Without a password at once; with one,
     * the login screen shows over the page, which stays as it is underneath. A Lock or a timeout
     * still sends the page to Session locked (forceLogout).
     */
    async signBackInAfterRestart(status) {
        if (!this.hasLostSignInToRestart(status)) {
            throw new Error('Auth.signBackInAfterRestart requires a sign-in lost to a restart');
        }
        if (this._isSigningBackIn) {
            throw new Error('The page is already signing back in');
        }
        if (this._app === null) {
            throw new Error('Signing back in requires the running workspace');
        }
        console.log('[Auth] The server restarted; signing back in');
        this._isSigningBackIn = true;
        setPageFoundSignedOut(true);
        if (status.has_password !== true) {
            await this.claimPasswordlessSession().finally(() => {
                this._isSigningBackIn = false;
            });
            this.noteSignedInServerRun(status.server_run_id);
            setPageFoundSignedOut(false);
            this._app.resumeAfterSigningBackIn();
            return;
        }
        // Close any connection dialog before capturing focus for the return to the draft.
        this._app.clearConnectionWarningForLogin();
        const selection = window.getSelection();
        const ranges = [];
        for (let index = 0; index < selection.rangeCount; index++) ranges.push(selection.getRangeAt(index));
        this._pageBeforeSigningBackIn = { scrollY: window.scrollY, focused: document.activeElement, ranges };
        setLoginOverPage(true);
        this._showLoginScreen();
    },

    // Signed back in after a restart: the page shows again as it was, and the text is sent.
    _returnToThePage() {
        const before = this._pageBeforeSigningBackIn;
        if (before === null) {
            throw new Error('Returning to the page requires where it stood');
        }
        this.revealMainApp();
        advanceSignInGeneration();
        setLoginOverPage(false);
        setPageFoundSignedOut(false);
        window.scrollTo(window.scrollX, before.scrollY);
        if (before.focused instanceof HTMLElement && before.focused.isConnected) {
            before.focused.focus({ preventScroll: true });
        }
        const selection = window.getSelection();
        selection.removeAllRanges();
        for (const range of before.ranges) selection.addRange(range);
        this._pageBeforeSigningBackIn = null;
        this._isSigningBackIn = false;
        this._app.resumeAfterSigningBackIn();
    },

    async claimPasswordlessSession() {
        console.log('[Auth] Claiming passwordless session');
        const response = await fetch(CONFIG.API.AUTH.SESSION, {
            method: 'POST',
            headers: {
                'X-Metalist-Tab-Id': getRequiredTabId()
            }
        });

        if (!response.ok) {
            const detail = await response.text();
            throw new HttpRequestError(`Failed to claim session: ${response.status} ${detail}`);
        }

        const data = await response.json();
        advanceSignInGeneration();
        console.log('[Auth] Passwordless session established');
        return data;
    },

    _requireElement(id) {
        const element = document.getElementById(id);
        if (element === null) {
            throw new Error(`Missing required auth element: ${id}`);
        }
        return element;
    },

    _setCurrentNamespace(namespace) {
        if (typeof namespace !== 'string') {
            throw new Error('Auth._setCurrentNamespace requires namespace string');
        }
        this._currentNamespace = namespace;
        const title = this._requireElement('login-title');
        title.textContent = buildLoginTitle(namespace);
    },

    // The saved theme and note layout, taken from the status answer so they are on the page
    // before the first notes are drawn: a page reloaded while signed in shows its notes before
    // the command palette has loaded the preferences, and over the network they showed in the
    // default layout for a moment and then changed size (2026-12-23). A locked vault sends no
    // preferences here; its notes appear only after the palette has applied them.
    _applySavedLook(clientPreferences) {
        this._applyThemePreference(clientPreferences);
        applyNoteLayoutSettings(document.body, noteLayoutSettingsFromPreferences(clientPreferences));
    },

    _applyThemePreference(clientPreferences) {
        const resolvedTheme = resolveStoredThemePreference(clientPreferences);
        if (resolvedTheme !== null) {
            document.documentElement.setAttribute('data-theme', resolvedTheme);
            return;
        }
        document.documentElement.removeAttribute('data-theme');
    },

    _setLoginNamespaceStatus(text, state) {
        if (typeof text !== 'string') {
            throw new Error('Auth._setLoginNamespaceStatus requires text string');
        }
        if (typeof state !== 'string' || state.length === 0) {
            throw new Error('Auth._setLoginNamespaceStatus requires state string');
        }
        const status = this._requireElement('login-namespace-status');
        if (text.length === 0) {
            status.hidden = true;
            status.textContent = '';
            status.dataset.state = 'info';
            this._syncLoginNamespaceVisibility();
            return;
        }
        status.hidden = false;
        status.textContent = text;
        status.dataset.state = state;
        this._syncLoginNamespaceVisibility();
    },

    _syncLoginNamespaceVisibility() {
        const switcher = this._requireElement('login-namespace-switcher');
        const loginPage = this._requireElement('login-page');
        const status = this._requireElement('login-namespace-status');
        const hasChoices = switcher.dataset.hasChoices === 'true';
        const namesOnlyVault = !this._requireElement('login-namespace-name').hidden;
        const shouldShow = (hasChoices || namesOnlyVault || status.hidden === false)
            && loginPage.style.display !== 'none'
            && !this._requireElement('login-form-view').hidden;
        switcher.hidden = !shouldShow;
    },

    _renderLoginNamespacePicker(catalog, disabled) {
        const select = this._requireElement('login-namespace-select');
        const switcher = this._requireElement('login-namespace-switcher');
        if (!catalog || typeof catalog !== 'object') {
            throw new Error('Auth._renderLoginNamespacePicker requires catalog object');
        }
        if (!Array.isArray(catalog.namespaces)) {
            throw new Error('Auth._renderLoginNamespacePicker requires namespaces array');
        }
        if (typeof catalog.currentNamespace !== 'string' || catalog.currentNamespace.length === 0) {
            throw new Error('Auth._renderLoginNamespacePicker requires currentNamespace');
        }

        const optionsHtml = catalog.namespaces.map((namespace) => {
            if (typeof namespace !== 'string' || namespace.length === 0) {
                throw new Error('Auth._renderLoginNamespacePicker requires non-empty namespace strings');
            }
            return `<option value="${escapeHtml(namespace)}">${escapeHtml(namespace)}</option>`;
        }).join('');

        if (!catalog.namespaces.includes(catalog.currentNamespace)) {
            throw new Error(`Current namespace ${catalog.currentNamespace} missing from catalog`);
        }

        select.innerHTML = optionsHtml;
        select.value = catalog.currentNamespace;
        select.disabled = disabled;
        const hasChoices = catalog.namespaces.length >= MIN_NAMESPACES_FOR_SWITCHER;
        switcher.dataset.hasChoices = hasChoices ? 'true' : 'false';
        // With nothing to choose, the vault is still named, as the list named it (the
        // maintainer, 2026-11-13); the default vault goes unnamed, as in the page title.
        const name = this._requireElement('login-namespace-name');
        name.textContent = catalog.currentNamespace;
        if (hasChoices) {
            name.hidden = true;
        } else {
            name.hidden = buildLoginTitle(catalog.currentNamespace) === buildLoginTitle('');
        }
        this._requireElement('login-namespace-select-wrap').hidden = !hasChoices;
        this._syncLoginNamespaceVisibility();
    },

    async _readResponseDetail(response, fallbackPrefix) {
        if (!(response instanceof Response)) {
            throw new Error('Auth._readResponseDetail requires Response');
        }
        if (typeof fallbackPrefix !== 'string' || fallbackPrefix.length === 0) {
            throw new Error('Auth._readResponseDetail requires fallbackPrefix string');
        }

        const responseText = await response.text();
        if (responseText.length > 0) {
            const contentType = response.headers.get('content-type');
            if (typeof contentType === 'string' && contentType.toLowerCase().includes('application/json')) {
                const payload = JSON.parse(responseText);
                if (payload && typeof payload === 'object' && typeof payload.detail === 'string' && payload.detail.length > 0) {
                    return `${fallbackPrefix}: ${payload.detail}`;
                }
                if (payload && typeof payload === 'object' && typeof payload.message === 'string' && payload.message.length > 0) {
                    return `${fallbackPrefix}: ${payload.message}`;
                }
            }
            return `${fallbackPrefix} (${response.status})`;
        }
        return `${fallbackPrefix} (${response.status})`;
    },

    async _loadLoginNamespaceCatalog() {
        const requestId = this._loginNamespaceRequestId + 1;
        this._loginNamespaceRequestId = requestId;

        const select = this._requireElement('login-namespace-select');
        select.disabled = true;
        this._setLoginNamespaceStatus('Loading vaults...', 'info');

        const response = await fetch(CONFIG.API.AUTH.LOGIN_NAMESPACES.LIST);
        if (!response.ok) {
            throw new HttpRequestError(await this._readResponseDetail(response, 'Failed to load vaults'));
        }

        const payload = parseLoginNamespaceCatalog(await response.json());
        if (requestId !== this._loginNamespaceRequestId) {
            return;
        }
        if (this._currentNamespace !== payload.currentNamespace) {
            this._setCurrentNamespace(payload.currentNamespace);
        }
        this._renderLoginNamespacePicker(payload, false);
        this._setLoginNamespaceStatus('', 'info');
    },

    _clearLoginError() {
        const errorDiv = this._requireElement('login-error');
        errorDiv.style.display = 'none';
        errorDiv.textContent = '';
    },

    _resetHydrationUI() {
        const message = this._requireElement('login-loading-message');
        const bar = this._requireElement('login-progress-bar');
        message.textContent = '';
        message.dataset.state = 'info';
        bar.style.width = '0%';
        if (this._shownProgressPercent !== 0) this._shownProgressPercent = 0;
    },

    _setLoginProgress(percent) {
        if (!Number.isInteger(percent) || percent < 0 || percent > FULL_PROGRESS_PERCENT) {
            throw new Error('Auth._setLoginProgress requires an integer percent 0-100');
        }
        // A later phase can report less than an earlier one; the bar holds its place.
        const shown = Math.max(this._shownProgressPercent, percent);
        if (shown !== this._shownProgressPercent) this._shownProgressPercent = shown;
        this._requireElement('login-progress-bar').style.width = `${shown}%`;
    },

    _showLoadingElapsed() {
        if (this._loadingStartedAt === null) {
            throw new Error('The loading time has not started');
        }
        const elapsed = window.performance.now() - this._loadingStartedAt;
        this._requireElement('login-loading-elapsed').textContent = formatElapsedDuration(elapsed);
    },

    _startLoadingElapsed() {
        this._stopLoadingElapsed();
        this._loadingStartedAt = window.performance.now();
        this._showLoadingElapsed();
        this._loadingTimerId = window.setInterval(() => this._showLoadingElapsed(), MS_PER_SECOND);
    },

    // Stops counting; the last time stays shown (it stays visible after a failure).
    _stopLoadingElapsed() {
        if (this._loadingTimerId === null) {
            return;
        }
        window.clearInterval(this._loadingTimerId);
        this._loadingTimerId = null;
    },

    // The panel under the logo shows the form or the loading progress.
    _showLoginLoadingPanel(message, progressPercent) {
        if (typeof message !== 'string') {
            throw new Error('Auth._showLoginLoadingPanel requires message string');
        }
        this._resetHydrationUI();
        this._slideToLoadingView();
        this._requireElement('login-loading-message').textContent = message;
        this._setLoginProgress(progressPercent);
        this._startLoadingElapsed();
        this._clearLoginError();
        this._syncLoginNamespaceVisibility();
    },

    _showLoginForm() {
        this._stopLoadingElapsed();
        this._requireElement('login-loading-elapsed').textContent = '';
        const formView = this._requireElement('login-form-view');
        const loadingView = this._requireElement('login-loading');
        formView.classList.remove('login-view-leaving');
        loadingView.classList.remove('login-view-entering');
        formView.hidden = false;
        loadingView.hidden = true;
        this._setLoginSubmitBusy(false);
    },

    // The form slides out to the left while the loading view slides in from the
    // right (PLAN.md case 5); with reduced motion, or no form showing, it swaps.
    _slideToLoadingView() {
        const formView = this._requireElement('login-form-view');
        const loadingView = this._requireElement('login-loading');
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        loadingView.hidden = false;
        if (formView.hidden || reducedMotion) {
            formView.hidden = true;
            return;
        }
        formView.classList.add('login-view-leaving');
        loadingView.classList.add('login-view-entering');
        let isFinished = false;
        const finish = () => {
            if (isFinished) {
                return;
            }
            isFinished = true;
            formView.hidden = true;
            formView.classList.remove('login-view-leaving');
            loadingView.classList.remove('login-view-entering');
            this._syncLoginNamespaceVisibility();
        };
        formView.addEventListener('animationend', finish, { once: true });
        // Background tabs may not run the animation; the swap still completes.
        window.setTimeout(finish, LOGIN_SLIDE_MS + LOGIN_SLIDE_GRACE_MS);
    },

    _setLoginSubmitBusy(isBusy) {
        const button = this._requireElement('login-submit');
        button.disabled = isBusy;
        // A login that upgrades the database takes longer; say why (PLAN.md case 7).
        this._requireElement('login-note').hidden = !(isBusy && this._isUpgradePending);
        if (isBusy) {
            button.textContent = this._createsFirstPassword() ? 'Creating…' : 'Checking…';
            return;
        }
        button.textContent = this._createsFirstPassword() ? 'Create Password' : 'Log In';
    },

    /**
     * Show the login page and hide main app
     */
    showLoginModal() {
        this._closeFloatingNotes();
        this._showLoginScreen();
    },

    // The login screen, over the page or alone.
    _showLoginScreen() {
        const loginPage = this._requireElement('login-page');
        const mainApp = this._requireElement('main-app');
        const passwordInput = this._requireElement('login-password');

        mainApp.style.display = 'none';
        this._loginFadeCount += 1;
        loginPage.classList.remove(LOGIN_PAGE_LEAVING_CLASS, LOGIN_PAGE_COVERING_CLASS);
        loginPage.style.display = 'flex';
        this._showLoginForm();
        this._resetHydrationUI();
        this._clearLoginError();
        this._syncLoginNamespaceVisibility();
        void this._loadLoginNamespaceCatalog().then(
            () => this._revealLoginPanel(passwordInput),
            (error) => {
                rethrowUnexpectedError(error);
                const message = error instanceof Error ? error.message : 'Failed to load vaults';
                this._setLoginNamespaceStatus(message, 'error');
                // Shown anyway, with the error, so the login is never stuck hidden.
                this._revealLoginPanel(passwordInput);
            },
        // The vaults are shown: the workspace's code downloads while the password is typed.
        ).then(() => this.loadApp());
    },

    // Everything under the logo appears together, fading in, once the namespace
    // list is known; later login screens on this page keep it shown.
    _revealLoginPanel(passwordInput) {
        const panel = this._requireElement('login-panel');
        if (panel.dataset.revealed !== 'true') {
            panel.dataset.revealed = 'true';
        }
        passwordInput.focus();
    },

    /**
     * Hide the login page and show main app
     */
    revealMainApp() {
        const loginPage = this._requireElement('login-page');
        const mainApp = this._requireElement('main-app');
        const passwordInput = this._requireElement('login-password');

        this._stopLoadingElapsed();
        mainApp.style.display = 'block';
        passwordInput.value = '';
        this._fadeOutLoginPage(loginPage);
    },

    // The notes show underneath at once; once the progress bar has visibly filled, the
    // login screen fades out over them. With reduced motion or Animated transitions off it
    // goes at once.
    _fadeOutLoginPage(loginPage) {
        const isAnimated = document.body.classList.contains('pref-animated-transitions')
            && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!isAnimated || loginPage.style.display === 'none') {
            this._hideLoginPage(loginPage);
            return;
        }
        this._loginFadeCount += 1;
        const fadeCount = this._loginFadeCount;
        // From now until it has gone, the screen covers the floating buttons and cards too.
        loginPage.classList.add(LOGIN_PAGE_COVERING_CLASS);
        const barFill = this._requireElement('login-progress-bar').getAnimations();
        let hasStarted = false;
        const start = () => {
            if (hasStarted || fadeCount !== this._loginFadeCount) {
                return;
            }
            hasStarted = true;
            this._startLoginPageFade(loginPage, fadeCount);
        };
        // The notes are painted under the screen before it starts to go.
        requestAnimationFrame(() => requestAnimationFrame(() => {
            if (barFill.length === 0) start();
        }));
        for (const animation of barFill) {
            animation.addEventListener('finish', start, { once: true });
            animation.addEventListener('cancel', start, { once: true });
        }
        // Background tabs run neither the frames nor the transition; the fade still starts.
        window.setTimeout(start, LOGIN_PROGRESS_FILL_MS + LOGIN_SLIDE_GRACE_MS);
    },

    _startLoginPageFade(loginPage, fadeCount) {
        // A very quick login can still be sliding the form away; it goes now.
        this._requireElement('login-form-view').hidden = true;
        const finish = () => {
            loginPage.removeEventListener('animationend', onAnimationEnd);
            // A login screen shown again since (a lock, a vault switch) stays.
            if (fadeCount !== this._loginFadeCount || !loginPage.classList.contains(LOGIN_PAGE_LEAVING_CLASS)) {
                return;
            }
            this._hideLoginPage(loginPage);
        };
        // The logo's own animations end inside it too; only the screen's fade counts.
        const onAnimationEnd = (event) => {
            if (event.target === loginPage) {
                finish();
            }
        };
        loginPage.addEventListener('animationend', onAnimationEnd);
        // On a frame, so the browser starts the fade there and then. Added between frames, a busy
        // page used up the fade's 300 ms before showing any of it, and the screen went at once
        // in Firefox (2026-11-08).
        let hasBegun = false;
        const begin = () => {
            if (hasBegun || fadeCount !== this._loginFadeCount) return;
            hasBegun = true;
            loginPage.classList.add(LOGIN_PAGE_LEAVING_CLASS);
        };
        requestAnimationFrame(begin);
        // Background tabs run neither frames nor animations; the screen still goes.
        window.setTimeout(() => {
            begin();
            finish();
        }, LOGIN_FADE_FALLBACK_MS);
    },

    /** The server's caches built ahead of use wait for this, so they don't slow the page's start. */
    async announceWorkspaceReady() {
        const response = await fetch(CONFIG.API.AUTH.WORKSPACE_READY, { headers: { 'X-Metalist-Tab-Id': getRequiredTabId() } });
        // Read to the end: a browser counts a request as open until its reply is read.
        await response.text();
        if (!response.ok) {
            throw new Error(`Workspace ready failed (${response.status})`);
        }
    },

    _hideLoginPage(loginPage) {
        loginPage.classList.remove(LOGIN_PAGE_LEAVING_CLASS, LOGIN_PAGE_COVERING_CLASS);
        loginPage.style.display = 'none';
        this._resetHydrationUI();
        this._clearLoginError();
        this._syncLoginNamespaceVisibility();
    },

    _showHydrationUI() {
        this._showLoginLoadingPanel('', 0);
    },

    _updateHydrationUI(status) {
        const message = this._requireElement('login-loading-message');
        if (typeof status.message !== 'string') {
            throw new Error('Hydration status requires a message string');
        }
        const trimmed = status.message.trim();
        const needsEllipsis = trimmed.length > 0 && !(trimmed.endsWith('...') || trimmed.endsWith('…'));
        message.textContent = needsEllipsis ? `${trimmed}…` : trimmed;
        if (typeof status.overall_percent !== 'number') {
            throw new Error('Hydration status requires overall_percent');
        }
        this._setLoginProgress(Math.min(FULL_PROGRESS_PERCENT, Math.max(0, Math.floor(status.overall_percent))));
    },

    async _runHydrationFlow() {
        this._showHydrationUI();
        await this._hydrate((status) => this._updateHydrationUI(status));
    },

    // Load the notes after a login (POST /hydrate), reporting each status until ready.
    async _hydrate(onStatus) {
        const headers = {
            'X-Metalist-Tab-Id': getRequiredTabId(),
        };

        const startResponse = await fetch(CONFIG.API.AUTH.HYDRATE, {
            method: 'POST',
            headers,
        });

        if (!startResponse.ok) {
            const detail = await startResponse.text();
            throw new HttpRequestError(`Failed to start hydration: ${startResponse.status} ${detail}`);
        }

        let status = await startResponse.json();
        onStatus(status);

        while (status.status !== 'ready') {
            if (status.status === 'error') {
                if (typeof status.error === 'string' && status.error.length > 0) {
                    throw new Error(status.error);
                }
                const failedPhase = typeof status.phase === 'string' && status.phase.length > 0
                    ? status.phase
                    : 'unknown phase';
                const failedMessage = typeof status.message === 'string' && status.message.length > 0
                    ? status.message
                    : 'server returned no error detail';
                throw new Error(`Hydration failed during ${failedPhase}: ${failedMessage}`);
            }
            await new Promise((resolve) => setTimeout(resolve, HYDRATION_POLL_INTERVAL_MS));
            const pollResponse = await fetch(CONFIG.API.AUTH.HYDRATION_STATUS, { headers });
            if (!pollResponse.ok) {
                const detail = await pollResponse.text();
                throw new HttpRequestError(`Hydration status failed: ${pollResponse.status} ${detail}`);
            }
            status = await pollResponse.json();
            onStatus(status);
        }
    },

    /**
     * Give a vault without one its password and stay logged in, in this window (the new
     * vault wizard, PLAN.md phase 2): the server logs this window in with it, every other
     * session ends, and the notes load again behind the page, onProgress(percent) as they
     * do. No reload, no login screen.
     */
    async setPasswordKeepingThisWindow(password, onProgress) {
        if (typeof password !== 'string' || password === '' || typeof onProgress !== 'function') {
            throw new Error('Auth.setPasswordKeepingThisWindow requires the password and onProgress');
        }
        if (this.hasPassword) {
            throw new Error('This vault has a password already');
        }
        await this.runPasswordChange(async () => {
            // The password itself, or what this page derived from it (password-requests.js).
            const request = await pagePasswordRequests().create(password, true);
            const response = await fetch(request.url, {
                method: request.method,
                headers: buildSessionHeaders(true),
                body: JSON.stringify(request.body),
            });
            const answer = await readPasswordOperationResponse(response);
            if (answer.hydrationRequired !== true) {
                throw new Error('Setting the password did not keep this window logged in');
            }
            await this._hydrate((status) => onProgress(status.overall_percent));
        });
        this.hasPassword = true;
        // Done: a lost session locks the page again, as it always does.
        this._isPasswordChanging = false;
    },

    async handleLoginNamespaceChange(event) {
        if (!(event && event.target instanceof HTMLSelectElement)) {
            throw new Error('Auth.handleLoginNamespaceChange requires select event');
        }

        const select = event.target;
        const namespace = select.value;
        if (typeof namespace !== 'string' || namespace.length === 0) {
            throw new Error('Namespace picker selection is required');
        }
        if (this._currentNamespace === null) {
            throw new Error('Current namespace is unavailable');
        }
        if (namespace === this._currentNamespace) {
            return;
        }

        // Opened in this tab: the login screen has nothing to keep, and switching back
        // and forth must not pile up tabs (docs/ui/login-screen.md, Switching
        // namespace). Everything under the logo goes at once, so the old name is
        // never seen coming back before that namespace's panel fades in; a line
        // under the logo fades in after a second if it is starting (main.css).
        select.disabled = true;
        this._hideLoginPanelForSwitch(buildLoginNamespaceStartingNote(namespace));

        try {
            const response = await fetch(CONFIG.API.AUTH.LOGIN_NAMESPACES.OPEN, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ namespace }),
            });

            if (!response.ok) {
                throw new HttpRequestError(await this._readResponseDetail(response, 'Failed to open vault'));
            }

            const payload = await response.json();
            if (!payload || typeof payload !== 'object') {
                throw new Error('Namespace open response missing body');
            }
            if (typeof payload.url !== 'string' || payload.url.length === 0) {
                throw new Error('Namespace open response missing url');
            }

            // A normal history entry: Back returns to this namespace's login screen.
            window.location.assign(buildNamespaceLoginUrl(payload.url, window.location));
        } catch (error) {
            rethrowUnexpectedError(error);
            select.value = this._currentNamespace;
            select.disabled = false;
            this._showLoginPanelAfterSwitch();
            if (error instanceof Error) {
                this._setLoginNamespaceStatus(error.message, 'error');
                throw error;
            }
            this._setLoginNamespaceStatus('Failed to open vault', 'error');
            throw new Error('Failed to open namespace');
        }
    },
    
    _hideLoginPanelForSwitch(startingNote) {
        if (typeof startingNote !== 'string' || startingNote.length === 0) {
            throw new Error('Auth._hideLoginPanelForSwitch requires the starting note');
        }
        const panel = this._requireElement('login-panel');
        // Not revealed is fully transparent with no transition: gone in this frame.
        if (panel.dataset.revealed !== 'false') panel.dataset.revealed = 'false';
        const note = this._requireElement('login-opening-note');
        note.textContent = startingNote;
        note.hidden = false;
    },

    // The panel fades back in (a refused switch, or Back to this page).
    _showLoginPanelAfterSwitch() {
        const note = this._requireElement('login-opening-note');
        note.hidden = true;
        note.textContent = '';
        const panel = this._requireElement('login-panel');
        if (panel.dataset.revealed !== 'true') panel.dataset.revealed = 'true';
    },

    /**
     * Show error message in login modal
     */
    showLoginError(message) {
        const errorDiv = document.getElementById('login-error');
        errorDiv.textContent = message;
        errorDiv.style.display = 'block';
    },
    
    /**
     * Handle login form submission
     */
    async handleLogin(event) {
        event.preventDefault();
        if (this._createsFirstPassword()) {
            await this._createFirstPassword();
            return;
        }

        const passwordInput = this._requireElement('login-password');
        const password = passwordInput.value;

        if (!password) {
            this.showLoginError('Please enter a password');
            return;
        }

        // Nothing moves until the password is accepted (PLAN.md, cases 2-4).
        this._clearLoginError();
        this._setLoginSubmitBusy(true);
        beginStartupTiming('checking the password');

        // The password itself, or the vault's key this page derives from it, where the password
        // must not leave the device (password-requests.js).
        const request = await pagePasswordRequests().login(password);
        let response;
        try {
            response = await fetch(request.url, {
                method: request.method,
                headers: {
                    'Content-Type': 'application/json',
                    'X-Metalist-Tab-Id': getRequiredTabId(),
                },
                body: JSON.stringify(request.body)
            });
        } catch (error) {
            rethrowUnexpectedError(error);
            this._rejectLoginAttempt(error instanceof Error ? `Login request failed: ${error.message}` : 'Login request failed');
            if (error instanceof Error) {
                throw error;
            }
            throw new Error('Login request failed');
        }

        if (!response.ok) {
            const fallbackPrefix = isServerErrorStatus(response.status)
                ? 'Database check or login failed on the server'
                : 'Login failed';
            this._rejectLoginAttempt(await this._readResponseDetail(response, fallbackPrefix));
            return;
        }

        await this._openWorkspaceSignedIn(await response.text(), (data) => {
            console.log('[Auth] Login successful');
            if (data.hydration_required !== true) {
                throw new Error('Login response must require the progress flow');
            }
        });
    },

    // A vault's first password on a server (hosted: the maintainer, 2026-11-29; a person's own
    // server: 2026-12-02): typed twice and set through the route this server takes (the key
    // derived here on the hosted service, the password itself on a person's own server, with
    // the setup code that server printed). It signs this window in; then the vault opens as
    // after any sign-in.
    async _createFirstPassword() {
        const passwordInput = this._requireElement('login-password');
        const confirmInput = this._requireElement('login-password-confirm');
        const password = passwordInput.value;
        if (!password) {
            this.showLoginError('Please enter a password');
            return;
        }
        if (confirmInput.value !== password) {
            this.showLoginError('The two passwords don\'t match.');
            return;
        }
        const headers = { 'Content-Type': 'application/json', 'X-Metalist-Tab-Id': getRequiredTabId() };
        const setupCodeInput = document.getElementById(SETUP_CODE_FIELD_ID);
        if (setupCodeInput !== null) {
            const setupCode = setupCodeAsSent(setupCodeInput.value);
            if (setupCode === '') {
                this.showLoginError('Enter the setup code');
                setupCodeInput.focus();
                return;
            }
            headers[SETUP_CODE_HEADER] = setupCode;
        }
        this._clearLoginError();
        this._setLoginSubmitBusy(true);
        beginStartupTiming('creating the password');
        // The page itself refuses a weak password: the server never sees it (password-requests.js).
        const built = await settleResult(() => pagePasswordRequests().create(password, true));
        if (!built.ok) {
            if (!(built.error instanceof UserInputRejected)) throw built.error;
            this._rejectFirstPassword(built.error.message);
            return;
        }
        const response = await fetch(built.value.url, {
            method: built.value.method,
            headers,
            body: JSON.stringify(built.value.body),
        });
        if (!response.ok) {
            this._rejectFirstPassword(await this._readResponseDetail(response, 'The password could not be created'));
            return;
        }
        this.hasPassword = true;
        await this._openWorkspaceSignedIn(await response.text(), (data) => {
            if (data.hydrationRequired !== true) {
                throw new Error('Creating the password did not sign this window in');
            }
        });
        // The form is the sign-in form from here on (a later lock shows it).
        this._becomeSignInForm();
    },

    _rejectFirstPassword(message) {
        this._setLoginSubmitBusy(false);
        this.showLoginError(message);
        this._requireElement('login-password').focus();
    },

    // After the server accepted a sign-in: its answer is read and checked by `checkAnswer`, then
    // the notes load and the workspace starts, each stage named if it fails.
    async _openWorkspaceSignedIn(responseText, checkAnswer) {
        let startupPhase = enterStartupStage('reading the login response');
        try {
            const data = JSON.parse(responseText);
            if (!data || typeof data !== 'object') {
                throw new Error('Login response missing body');
            }
            checkAnswer(data);
            startupPhase = enterStartupStage('hydrating the workspace');
            await this._runHydrationFlow();
            if (this._isSigningBackIn) {
                finishStartupTiming();
                this._returnToThePage();
                return;
            }

            console.log('[Auth] Login successful, starting the workspace');
            startupPhase = enterStartupStage('loading the workspace code');
            const app = await this.loadApp();
            await app.startWorkspace({
                auth: this,
                onStage: (stage) => {
                    startupPhase = enterStartupStage(stage);
                },
            });
            finishStartupTiming();
            await app.afterWorkspaceReady({ auth: this });
        } catch (error) {
            rethrowUnexpectedError(error);
            this._stopLoadingElapsed();
            const loadingMessage = this._requireElement('login-loading-message');
            const errorMessage = error instanceof Error
                ? `${error.name}: ${error.message}`
                : `Non-Error thrown: ${String(error)}`;
            loadingMessage.dataset.state = 'error';
            loadingMessage.textContent =
                `Your password was accepted, but the workspace could not finish opening. ${startupPhase}: ${errorMessage}`;
            if (error instanceof Error) {
                throw error;
            }
            throw new Error(errorMessage);
        }
    },

    // A refused or failed login: the form stays where it is, with the reason.
    _rejectLoginAttempt(message) {
        const passwordInput = this._requireElement('login-password');
        this._setLoginSubmitBusy(false);
        this.showLoginError(message);
        passwordInput.value = '';
        passwordInput.focus();
    },
    

    clearSessionState() {
        this._closeFloatingNotes();
        FloatingMessages.forgetRecent();
        clearLegacyAuthStorage();
        sessionStorage.removeItem('metalist_client_id');
    },

    /**
     * Run a password change (add, change, remove). It ends every session on the
     * server, so background requests answered "not logged in" meanwhile are
     * expected: they do not send the page to Session locked, and the dialog then
     * reloads the page into the new state. After a failed change, a lost session
     * locks the page as usual.
     */
    async runPasswordChange(operation) {
        if (typeof operation !== 'function') {
            throw new Error('Auth.runPasswordChange requires an operation');
        }
        if (this._isPasswordChanging) {
            throw new Error('A password change is already running');
        }
        this._isPasswordChanging = true;
        return operation().catch((error) => { // shockharness: ignore[EXC001] reason="the handler only resets state, then rethrows the error unchanged"
            this._isPasswordChanging = false;
            throw error;
        });
    },

    forceLogout(message) {
        if (typeof message !== 'string' || message.length === 0) {
            throw new Error('Auth.forceLogout requires message string');
        }
        if (this._isPasswordChanging) {
            console.log('[Auth] Session ended by the password change; the page reloads into the new state');
            return;
        }
        if (isRestoringOpenVault()) {
            console.log('[Auth] Session ended by the restore; closing its dialog reloads the page');
            return;
        }
        setPageFoundSignedOut(true);
        if (this._isSigningBackIn) {
            console.log('[Auth] Not signed in while signing back in after a restart');
            return;
        }
        if (this._forcingLogout) {
            return;
        }
        this._forcingLogout = true;
        if (this._signedInServerRunId === NO_RUN_KNOWN) {
            this._lockPage(message);
            return;
        }
        void this._lockUnlessServerRestarted(message);
    },

    // A request found this page signed out. Lost to a server restart, the page signs back in
    // instead of locking. A server that can't be reached fails this check as a lost connection,
    // which the status check shows, and handles once the server answers.
    async _lockUnlessServerRestarted(message) {
        const runWhenAsked = this._signedInServerRunId;
        const response = await fetch(CONFIG.API.AUTH.STATUS, { headers: { 'X-Metalist-Tab-Id': getRequiredTabId() } })
            .finally(() => {
                this._forcingLogout = false;
            });
        if (!response.ok) {
            this._lockPage(message);
            return;
        }
        const status = await response.json();
        // The status check found the restart first and signed or is signing the page back in.
        if (this._isSigningBackIn || this._signedInServerRunId !== runWhenAsked) return;
        if (!this.hasLostSignInToRestart(status)) {
            this._lockPage(message);
            return;
        }
        await this.signBackInAfterRestart(status);
    },

    _lockPage(message) {
        // Later answers that the page is signed out find it locking already.
        if (!this._forcingLogout) this._forcingLogout = true;
        console.warn('[Auth] Forcing logout:', message);
        this.clearSessionState();

        if (document.body) {
            document.body.replaceChildren();
        }

        window.location.replace('/locked');
    },

    /**
     * Setup event listeners
     */
    setupEventListeners() {
        // Login form submission
        const loginForm = document.getElementById('login-form');
        if (loginForm) {
            loginForm.addEventListener('submit', (e) => this.handleLogin(e));
        }

        const namespaceSelect = document.getElementById('login-namespace-select');
        if (namespaceSelect) {
            namespaceSelect.addEventListener('change', (event) => {
                void this.handleLoginNamespaceChange(event);
            });
            // Back after switching namespace may restore this page as it was left
            // (the dropdown waiting on the switch); it returns ready to use.
            window.addEventListener('pageshow', (event) => {
                if (!event.persisted || this._currentNamespace === null) return;
                namespaceSelect.value = this._currentNamespace;
                namespaceSelect.disabled = false;
                this._setLoginNamespaceStatus('', 'info');
                this._showLoginPanelAfterSwitch();
            });
        }
        
        // Close modal when clicking outside
        window.addEventListener('click', (event) => {
            const loginModal = document.getElementById('login-modal');
            if (event.target === loginModal) {
                // Don't allow closing login modal by clicking outside if auth is required
                // this.hideLoginModal();
            }
        });
        
        // ESC key to close modal (but only if auth is not required)
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                // Don't close login modal with ESC if auth is required
                // this.hideLoginModal();
            }
        });

    },
};

// Make showLoginModal available globally for API client
window.showLoginModal = () => Auth.showLoginModal();
ApplicationState.own(Auth, 'Auth', true);
window.Auth = Auth;
