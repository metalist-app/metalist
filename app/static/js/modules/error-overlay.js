import { ApplicationState } from './application-state.js';
import { isNetworkTransportError } from './api-failure-classification-service.js';
import { ChangeAlreadyApplied, HttpRequestError, KeptWhileDisconnected, NoteChangedElsewhereError, NoteLockedElsewhereError, ServerInputRejectedError } from './expected-errors.js';
import { isRestoringOpenVault } from './restore-session-end.js';
import { isLoginOverPage, isPageFoundSignedOut } from './excalidraw/excalidraw-editor-state.js';
import { CONFIG } from './config.js';
import { HTTP_STATUS } from './http-status.js';
import { settleResult } from './async-result.js';
import { getRequiredTabId, hasSessionIdentity } from './session-auth.js';

// The red overlay is drawn above every dialog (.modal, 15000), floating card (20000) and the
// login cover (21000): under a dialog, an error there looked like a click doing nothing
// (2026-11-12). Tests: tests/unit/fatal_overlay_layering.test.mjs.
const FATAL_OVERLAY_Z_INDEX = 22000;

const moduleState = ApplicationState.createFields('error-overlay', {
    installed: false,
    // Whether the server runs older code than this page, asked once: a promise of a boolean.
    serverCodeCheck: null,
    // The first fatal error waits for that answer; later ones show at once.
    hasExplainedFatal: false,
    // The error the overlay shows, for Export Report… (docs/ready-to-build/error-reports.md §4).
    shownError: null,
    // Shows a calm message (installGlobalErrorOverlay): what the overlay's own buttons could not do.
    showWarning: null,
});

const OVERLAY_TEXT_ID = 'fatal-error-text';
const EXPORT_REPORT_ID = 'fatal-error-export-report';
const COPY_ERROR_ID = 'fatal-error-copy';
const CLOSE_ERROR_ID = 'fatal-error-close';
// Messages float at the top again once the red error is closed.
const NO_OVERLAY_HEIGHT = '0px';
// How tall the red error is, for what floats below it (main.css, .floating-messages).
const OVERLAY_HEIGHT_PROPERTY = '--fatal-overlay-height';
const COPY_LABEL = 'Copy';
const COPIED_LABEL = 'Copied';
const COPIED_SHOWN_MS = 2000;

// A page newer than its server (the server's Python is read when it starts, the page's
// files on every load: app/services/server_code.py) fails on answers in the old shape.
// Errors then say so first (asked for 2026-10-30).
export const STALE_SERVER_MESSAGE = "MetaList's server is running older code than its files: restart MetaList. "
  + 'Errors until then may come from that.';
// A server from before this check has no such route: it refuses it as not public (401) or
// does not know it (404). Either way it is older than this page; on a current server the
// route is public, so neither can come from it.
const OLDER_SERVER_STATUSES = Object.freeze([HTTP_STATUS.UNAUTHORIZED, HTTP_STATUS.NOT_FOUND]);

export function checkServerCodeIsStale() {
  if (moduleState.serverCodeCheck === null) {
    moduleState.serverCodeCheck = fetch(CONFIG.API.AUTH.SERVER_CODE).then(async (response) => {
      if (OLDER_SERVER_STATUSES.includes(response.status)) {
        return true;
      }
      if (!response.ok) {
        throw new Error(`Server code check failed (${response.status})`);
      }
      const body = await response.json();
      if (typeof body.stale !== 'boolean') {
        throw new Error('Server code check answered without stale');
      }
      return body.stale;
    });
  }
  return moduleState.serverCodeCheck;
}


const SENTENCE_END = /[.!?]$/;

// Input the server rejected (e.g. a search that does not parse) is an expected
// failure: a polite warning, not the fatal overlay. Null for anything else,
// which still fails fast and loud.
export function rejectedInputWarning(reason) {
  // Refused for a root edited in another view: the server's message says where, and when to retry.
  if (reason instanceof NoteLockedElsewhereError) {
    return reason.message;
  }
  if (reason instanceof ServerInputRejectedError) {
    // A message that is whole sentences ends itself (2026-12-01: it read "… to make room..").
    if (SENTENCE_END.test(reason.message)) {
      return `That could not be used: ${reason.message}`;
    }
    return `That could not be used: ${reason.message}.`;
  }
  return null;
}

// The browser's note that a ResizeObserver's callback changed the layout again, so it holds the
// rest of its notifications for the next frame (the spec's wording in Chrome and Firefox, and
// Safari's older one). It is not a failure in MetaList, and no error object comes with it: an
// Error MetaList throws with the same words still shows (the maintainer's dad, 2026-11-12:
// 0.28.1 listened from the login page on and showed it on every load).
const RESIZE_OBSERVER_LOOP_NOTES = new Set([
  'ResizeObserver loop completed with undelivered notifications.',
  'ResizeObserver loop limit exceeded',
]);

export function isBrowserResizeObserverNote(event) {
  return (event.error === null || event.error === undefined) && RESIZE_OBSERVER_LOOP_NOTES.has(event.message);
}

// An error in a script that is not the page's own reaches the page muted: the words "Script
// error." and nothing else (no error, file or line; the HTML standard's muted errors). Safari's
// Share button runs Safari's script in the page for the share sheet's title and icon, and an error
// there showed as fatal on an iPhone (2026-12-04). MetaList's scripts all come from its own origin
// (the script policy allows nothing else, app/security/http_headers.py), and a browser never mutes
// those, so a muted error is never MetaList's.
const MUTED_ERROR_MESSAGE = 'Script error.';
const NO_POSITION = 0;

export function isMutedForeignScriptError(event) {
  return (event.error === null || event.error === undefined) && event.message === MUTED_ERROR_MESSAGE
    && event.filename === '' && event.lineno === NO_POSITION && event.colno === NO_POSITION;
}

// A request the server refused while the page waits to reload after restoring the open vault:
// the restore ended the session, so every request is refused until the dialog is closed, and
// the checks a tab runs when shown again (backup, trim, password audit, reminders) each showed
// a red error (the maintainer's dad, 2026-11-18). Any other error then still shows.
function isRefusedAfterRestore(reason) {
  return isRestoringOpenVault() && reason instanceof HttpRequestError;
}

// A request the server refused while the login screen is over the page after a server restart
// (auth.js, signBackInAfterRestart): the page underneath is signed out until the password is
// typed, and typing it is a key press, on which the trim, backup and password-audit notices ask
// the server (2026-12-03: a red "Reading unused files failed: 401" over the login screen). The
// login screen already says the page is signed out. Any other error then still shows.
// The same from the moment a request finds the page signed out, before the login screen or the
// passwordless sign-in has answered (2026-12-04, an iPhone after a restart: "Reminder request
// failed: 401" shown as fatal, the page then stopped and Log In did nothing).
function isRefusedWhileLoginIsOverPage(reason) {
  return (isLoginOverPage() || isPageFoundSignedOut()) && reason instanceof HttpRequestError;
}

export function shouldSuppressFatalOverlay(reason) {
  return [isNetworkTransportError(reason), isRefusedAfterRestore(reason), isRefusedWhileLoginIsOverPage(reason),
    reason instanceof KeptWhileDisconnected, reason instanceof ChangeAlreadyApplied,
    reason instanceof NoteChangedElsewhereError].includes(true);
}

function overlayButton(id, label) {
  const button = document.createElement('button');
  button.id = id;
  button.type = 'button';
  button.textContent = label;
  Object.assign(button.style, {
    marginTop: '8px',
    font: 'inherit',
    color: '#fff',
    background: 'transparent',
    border: '1px solid rgba(255, 255, 255, 0.7)',
    borderRadius: '4px',
    padding: '3px 10px',
    cursor: 'pointer',
  });
  return button;
}

function warn(message) {
  if (moduleState.showWarning === null) throw new Error('The fatal overlay has no way to show a message yet');
  moduleState.showWarning(message);
}

// The report maker is loaded when pressed: the overlay stands alone, before the app it reports on
// has loaded. A report that cannot be made is said calmly, and the error stays as it is shown:
// thrown, the failure took the error's place on the overlay and in the next report (the
// maintainer's dad, 2026-11-18, after a restore ended his session).
async function exportShownError(shownError) {
  const made = await settleResult(async () => {
    const { exportOverlayReport } = await import('./problem-reports/report-maker.js');
    await exportOverlayReport(shownError);
  });
  if (!made.ok) warn(`No report was made: ${made.error.message}`);
}

async function copyShownError(copyButton) {
  const copied = await settleResult(() => navigator.clipboard.writeText(overlayText().textContent));
  if (!copied.ok) {
    // The browser refused the clipboard: the text is selected, for the keyboard's own copy.
    window.getSelection().selectAllChildren(overlayText());
    warn('Not copied. The text is selected: press Ctrl+C (⌘C on a Mac).');
    return;
  }
  copyButton.textContent = COPIED_LABEL;
  window.setTimeout(() => { copyButton.textContent = COPY_LABEL; }, COPIED_SHOWN_MS);
}

function ensureOverlay() {
  let overlay = document.getElementById('fatal-error-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'fatal-error-overlay';
    Object.assign(overlay.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      right: '0',
      background: '#8b0000',
      color: '#fff',
      padding: '10px 14px',
      fontFamily: 'monospace',
      fontSize: '13px',
      zIndex: String(FATAL_OVERLAY_Z_INDEX),
      whiteSpace: 'pre-wrap',
      borderBottom: '2px solid #550000',
      maxHeight: '40vh',
      overflowY: 'auto',
    });
    const text = document.createElement('div');
    text.id = OVERLAY_TEXT_ID;
    // A report of what led up to the error, redacted, saved as a file to send.
    const exportButton = overlayButton(EXPORT_REPORT_ID, 'Export Report…');
    exportButton.addEventListener('click', () => {
      if (moduleState.shownError === null) throw new Error('Export Report… pressed with no error shown');
      void exportShownError(moduleState.shownError);
    });
    // MetaList shows no browser menu on a right-click, so the text has its own Copy.
    const copyButton = overlayButton(COPY_ERROR_ID, COPY_LABEL);
    copyButton.style.marginLeft = '8px';
    copyButton.addEventListener('click', () => { void copyShownError(copyButton); });
    // Read, it can go (2026-12-04); the next error shows it again. The report stays saved.
    const closeButton = overlayButton(CLOSE_ERROR_ID, 'Close');
    closeButton.style.marginLeft = '8px';
    closeButton.addEventListener('click', closeFatalError);
    overlay.append(text, exportButton, copyButton, closeButton);
    document.body.appendChild(overlay);
    // Messages float below the red error, never under it: one shown under it could not be read
    // (the maintainer's dad, 2026-11-18: "MetaList can't reach its server" was half covered).
    new ResizeObserver(() => {
      document.documentElement.style.setProperty(OVERLAY_HEIGHT_PROPERTY, `${overlay.offsetHeight}px`);
    }).observe(overlay);
  }
  return overlay;
}

function closeFatalError() {
  const overlay = document.getElementById('fatal-error-overlay');
  if (overlay === null) throw new Error('Close pressed with no red error shown');
  overlay.remove();
  document.documentElement.style.setProperty(OVERLAY_HEIGHT_PROPERTY, NO_OVERLAY_HEIGHT);
  if (moduleState.shownError !== null) moduleState.shownError = null;
}

function overlayText() {
  const text = ensureOverlay().querySelector(`#${OVERLAY_TEXT_ID}`);
  if (!(text instanceof HTMLElement)) throw new Error('The fatal overlay has no text');
  return text;
}

function isShownError(error) {
  const shown = moduleState.shownError;
  return shown !== null && shown.className === error.className && shown.message === error.message && shown.stack === error.stack;
}

export function showFatalError(message, details, className) {
  if (typeof className !== 'string') throw new Error('showFatalError requires the error class name');
  const shownError = { className, message: String(message), stack: details ? String(details) : '' };
  // The same error again (a repeating check that fails each time) is shown again with its new
  // time; set as state a second time it would be refused, a fatal error of its own in its place.
  if (!isShownError(shownError)) moduleState.shownError = Object.freeze(shownError);
  const time = new Date().toISOString();
  const lines = [
    `[${time}] FATAL: ${String(message)}`,
    details ? String(details) : '',
  ].filter(Boolean);
  overlayText().textContent = lines.join('\n');
  // Only the first error waits for the answer: a check that fails itself reaches this
  // overlay once, not again.
  if (!moduleState.hasExplainedFatal) {
    moduleState.hasExplainedFatal = true;
    void checkServerCodeIsStale().then((isStale) => {
      if (isStale) {
        const shown = overlayText();
        shown.textContent = `${STALE_SERVER_MESSAGE}\n${shown.textContent}`;
      }
    });
  }
}

// Whether the server still counts this page signed in. Asked before a refused request is shown as
// fatal: a page signed out (the server restarted, the session ended) has every request refused,
// whatever code made it (the AI chat's own requests do not tell the sign-in code), and the status
// check brings the login screen. Only a refusal while signed in is shown (2026-12-04, an iPhone:
// "Authentication required" and "Reminder request failed: 401" over the login screen).
async function isPageSignedIn() {
  const response = await fetch(CONFIG.API.AUTH.STATUS, {
    headers: { 'X-Metalist-Tab-Id': getRequiredTabId() },
    cache: 'no-store',
  });
  if (!response.ok) throw new HttpRequestError(`Sign-in check failed: ${response.status}`);
  const status = await response.json();
  if (typeof status.authenticated !== 'boolean') throw new Error('The sign-in check answered without authenticated');
  return status.authenticated;
}

// Signed in (or the check failed), the refusal is thrown again as an uncaught error: shown red by
// the error listener, and reported as any page error is.
async function throwRefusalUnlessSignedOut(refusal) {
  const asked = await settleResult(isPageSignedIn);
  if (asked.ok && !asked.value) {
    console.info('[ErrorOverlay] A request refused because this page is signed out; the login screen follows', refusal);
    return;
  }
  window.setTimeout(() => { throw refusal; });
}

// The error's class for a report: its name if it is an Error, else nothing.
function errorClassName(error) {
  return error instanceof Error ? error.name : '';
}

// `showWarning(message)` shows a polite, non-fatal banner (ErrorHandler.showInfoBanner).
export function installGlobalErrorOverlay(showWarning) {
  if (typeof showWarning !== 'function') {
    throw new Error('installGlobalErrorOverlay requires a showWarning function');
  }
  if (moduleState.installed) return;
  moduleState.installed = true;
  moduleState.showWarning = showWarning;
  // Say it before anything fails, too.
  void checkServerCodeIsStale().then((isStale) => {
    if (isStale) {
      showWarning(STALE_SERVER_MESSAGE);
    }
  });

  window.addEventListener('error', (event) => {
    if (isBrowserResizeObserverNote(event)) return;
    if (isMutedForeignScriptError(event)) {
      console.info('[ErrorOverlay] An error in a script not the page\'s own (the browser\'s, or an extension\'s)');
      return;
    }
    let msg = null;
    if (event && event.error && typeof event.error.message === 'string') {
      msg = event.error.message;
    } else if (event && typeof event.message === 'string') {
      msg = event.message;
    } else {
      msg = 'Uncaught error';
    }

    let stack = '';
    if (event && event.error && typeof event.error.stack === 'string') {
      stack = event.error.stack;
    }
    showFatalError(msg, stack, errorClassName(event ? event.error : null));
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason;
    const warning = rejectedInputWarning(reason);
    if (warning === '') {
      event.preventDefault();
      return;
    }
    if (warning !== null) {
      event.preventDefault();
      showWarning(warning);
      return;
    }
    if (shouldSuppressFatalOverlay(reason)) {
      event.preventDefault();
      console.info('[ErrorOverlay] An expected request failure (no connection, or a session a restore or a restart ended)', reason);
      return;
    }
    let msg = null;
    if (reason && typeof reason.message === 'string') {
      msg = reason.message;
    } else if (reason) {
      msg = String(reason);
    } else {
      msg = 'Unhandled promise rejection';
    }
    const stack = reason && reason.stack ? reason.stack : '';
    if (reason instanceof HttpRequestError && hasSessionIdentity()) {
      event.preventDefault();
      void throwRefusalUnlessSignedOut(reason);
      return;
    }
    showFatalError(msg, stack, errorClassName(reason));
  });
}
