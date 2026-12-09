import {checkAgentHelpMenus} from './browser-agent-help-regressions.mjs';
import {checkAiPrivacyPreview, checkPrivacyRuleEntry} from './browser-ai-privacy-regressions.mjs';
import {checkAiSelectedNote} from './browser-ai-selected-note-regressions.mjs';
import {checkAiResponseMenu} from './browser-ai-response-menu-regressions.mjs';
/** A small real-browser smoke test. Every server run owns a fresh temporary namespace. */
import {setFirstPasswordAndOpenLogin} from './browser-set-password.mjs';
import {cpuSlowdownFor, slowEveryPage} from './browser-cpu-slowdown.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {writeFile, readFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import puppeteer from 'puppeteer';
import {assertInstalledDriverIsPinned} from './browser-driver-pin.mjs';
import {closeBrowser, installedBrowserExecutable} from './installed-browser.mjs';
import {assertNoLoopStalls} from './browser-loop-stalls.mjs';
import {stopChildrenOnExitSignals} from './stop-children-on-exit.mjs';
import {portsForRun} from './free-ports.mjs';
import {makeRunFolder, removeRunFolder, stopAndWait, sweepStaleRunFolders} from './run-folders.mjs';
import {checkPastedHeadingFormatting} from './browser-formatting-regressions.mjs';
import {checkAdditionalStateTransitions, checkEditingShortcutSequences} from './browser-state-regressions.mjs';
import {checkTagDoubleClickSelection} from './browser-tag-selection-regressions.mjs';
import {checkBackgroundSortMenu} from './browser-sort-menu-regressions.mjs';
import {prepareUpdateFixture, checkAppUpdates} from './browser-update-regressions.mjs';
import {checkFloatingNotes} from './browser-floating-note-regressions.mjs';
import {checkAiHistoryExport} from './browser-ai-history-regressions.mjs';
import {checkOpenAiSettings} from './browser-ai-settings-regressions.mjs';
import {checkUnchangedSettingsSaves} from './browser-unchanged-save-regressions.mjs';
import {checkWritingAssistantCorrections} from './browser-writing-assistant-regressions.mjs';
import {checkExitEditScroll} from './browser-scroll-regressions.mjs';
import {checkMoveToBottom} from './browser-move-to-bottom-regressions.mjs';
import {checkLiveChanges} from './browser-live-changes-regressions.mjs';
import {checkEditLocks} from './browser-edit-locks-regressions.mjs';
import {SHARED_AI_CHAT_SCRIPT, SHARED_AI_CHAT_SUITE, checkSharedAiChat} from './browser-shared-ai-chat-regressions.mjs';
import {checkListEdges} from './browser-list-edge-regressions.mjs';
import {checkClickWhileEditing} from './browser-click-while-editing-regressions.mjs';
import {checkLeaving} from './browser-leaving-regressions.mjs';
import {checkConnectionDrop} from './browser-connection-drop-regressions.mjs';
import {checkLinkDrop} from './browser-link-drop-regressions.mjs';
import {checkMarkdownExport} from './browser-markdown-export-regressions.mjs';
import {checkSortedTabs} from './browser-sorted-tab-regressions.mjs';
import {checkDateRange, checkFileFilter, checkOpenQuoteSearch, checkSearchBarMenu, checkSearchInputRejected} from './browser-search-input-regressions.mjs';
import {checkDictationPaste} from './browser-dictation-paste-regressions.mjs';
import {checkFileDropPreviews} from './browser-file-drop-preview-regressions.mjs';
import {checkFileTextSnippets} from './browser-file-text-snippet-regressions.mjs';
import {checkFoldedFiles} from './browser-folded-file-regressions.mjs';
import {checkFindInFiles} from './browser-find-in-file-regressions.mjs';
import {checkFindInDiagrams} from './browser-find-in-diagram-regressions.mjs';
import {checkEdgeTabs} from './browser-edge-tab-regressions.mjs';
import {checkImageMenu} from './browser-image-menu-regressions.mjs';
import {checkBusyPointer} from './browser-busy-pointer-regressions.mjs';
import {checkAiSetup} from './browser-ai-setup-regressions.mjs';
import {checkErrorCard} from './browser-error-card-regressions.mjs';
import {checkTagSuggestionMenu} from './browser-tag-suggestion-menu-regressions.mjs';
import {checkPasteFormats} from './browser-paste-format-regressions.mjs';
import {checkAiNoteTagSuggestions} from './browser-ai-note-tag-regressions.mjs';
import {checkRobotProposals} from './browser-robot-proposal-regressions.mjs';
import {checkExportAndPrint} from './browser-export-print-regressions.mjs';
import {checkUrlCleaning} from './browser-url-cleaning-regressions.mjs';
import {checkNotePaste} from './browser-note-paste-regressions.mjs';
import {checkFoldArrows} from './browser-fold-arrow-regressions.mjs';
import {checkClickCaret} from './browser-click-caret-regressions.mjs';
import {checkEditableEmbeds} from './browser-editable-embed-regressions.mjs';
import {checkCollapseOutlines} from './browser-collapse-outline-regressions.mjs';
import {checkTabSwitching} from './browser-tab-switch-regressions.mjs';
import {checkFolderNoteDrag} from './browser-folder-note-drag-regressions.mjs';
import {checkFolderContext} from './browser-folder-context-regressions.mjs';
import {checkDeleteTrim} from './browser-delete-trim-regressions.mjs';
import {checkProblemReports} from './browser-problem-report-regressions.mjs';
import {checkPasswordAudit} from './browser-password-audit-regressions.mjs';
import {checkFolderDrops} from './browser-folder-drop-regressions.mjs';
import {checkFileSizeSort} from './browser-file-size-sort-regressions.mjs';
import {checkViewChangeTop} from './browser-view-change-top-regressions.mjs';
import {checkFileDropNotes} from './browser-file-drop-note-regressions.mjs';
import {checkBackgroundWork} from './browser-background-work-regressions.mjs';
import {checkImageSizes} from './browser-image-size-regressions.mjs';
import {checkAiChatRefusal} from './browser-ai-chat-refusal-regressions.mjs';
import {checkAiChatSummary} from './browser-ai-chat-summary-regressions.mjs';
import {checkRestoreSession} from './browser-restore-session-regressions.mjs';
import {checkSearchSuggestions} from './browser-search-suggestion-regressions.mjs';
import {checkTagBarSuggestions} from './browser-tag-bar-suggestion-regressions.mjs';
import {checkInputTarget} from './browser-input-target-regressions.mjs';
import {checkTypingAfterMove} from './browser-typing-after-move-regressions.mjs';
import {checkOntologySearch} from './browser-ontology-search-regressions.mjs';
import {checkSuperTags} from './browser-super-tag-regressions.mjs';
import {checkDiagramClicks} from './browser-diagram-click-regressions.mjs';
import {checkFileLinkClicks} from './browser-file-link-click-regressions.mjs';
import {checkSearchLinks} from './browser-search-link-regressions.mjs';
import {checkTaskBoxes} from './browser-task-box-regressions.mjs';
import {checkImageResizeCaret} from './browser-image-resize-caret-regressions.mjs';
import {checkTagRelationships} from './browser-tag-relationship-regressions.mjs';
import {checkFindInList} from './browser-find-in-list-regressions.mjs';
import {checkPictureDrag} from './browser-picture-drag-regressions.mjs';
import {checkBackupReminder} from './browser-backup-reminder-regressions.mjs';
import {checkReminderCardsBehindDialogs, checkReminderSurfaceWhileEditing} from './browser-reminder-surface-regressions.mjs';
import {checkFloatingControlsWhileEditing} from './browser-floating-control-regressions.mjs';
import {checkDeleteWarning} from './browser-delete-warning-regressions.mjs';
import {FOCUSED_SUITES, SCALE_SUITE} from './browser-suite-names.mjs';
import {SCALE_IMPORT_FILE_COUNT, SCALE_NOTE_COUNT, checkScale, prepareScaleVault} from './browser-scale-regressions.mjs';
import {checkPaletteActivation} from './browser-palette-activation-regressions.mjs';
import {checkSearchHighlight} from './browser-search-highlight-regressions.mjs';
import {checkReferenceViews} from './browser-reference-view-regressions.mjs';
import { installRequestMonitor, waitForAppFinished } from './browser-app-idle.mjs';
import {holdFor, pollUntil} from './browser-waits.mjs';
import {checkLoginLogo} from './browser-login-logo-regressions.mjs';
import {checkLoginLoadingLine} from './browser-login-loading-line-regressions.mjs';
import {checkLoginFade} from './browser-login-fade-regressions.mjs';
import {checkThemeFade} from './browser-theme-fade-regressions.mjs';
import {checkSkin} from './browser-skin-regressions.mjs';
import {checkMermaidFold} from './browser-mermaid-fold-regressions.mjs';
import {checkPaletteOrder} from './browser-palette-order-regressions.mjs';
import {checkMenuLook} from './browser-menu-look-regressions.mjs';
import {checkStatsTags} from './browser-stats-tag-regressions.mjs';
import {checkDialogKeys} from './browser-dialog-key-regressions.mjs';
import {checkDialogButtons} from './browser-dialog-button-regressions.mjs';
import {checkTagDialogLists} from './browser-tag-dialog-list-regressions.mjs';
import {checkPhone} from './browser-phone-regressions.mjs';
import {checkFloatingMessages} from './browser-floating-message-regressions.mjs';
import {checkViewMenu} from './browser-view-menu-regressions.mjs';
import {checkLinkIcons} from './browser-link-icon-regressions.mjs';
import {checkReferencedByBadge} from './browser-referenced-by-badge-regressions.mjs';
import {checkGallery} from './browser-gallery-regressions.mjs';
import {checkFloatingEdit} from './browser-floating-edit-regressions.mjs';
import {checkFloatingDrag} from './browser-floating-drag-regressions.mjs';
import {checkViewCommands} from './browser-view-command-regressions.mjs';
import {checkDiagramCopies} from './browser-diagram-copy-regressions.mjs';
import {checkSectionLinks} from './browser-section-link-regressions.mjs';
import {checkEditPreviews} from './browser-edit-preview-regressions.mjs';
import {checkEmailFiles} from './browser-email-file-regressions.mjs';
import {checkMarkdownTables} from './browser-markdown-table-regressions.mjs';
import {checkRightEdge} from './browser-right-edge-regressions.mjs';
import {checkRobotCorner} from './browser-robot-corner-regressions.mjs';
import {checkRefreshInFlight} from './browser-refresh-in-flight-regressions.mjs';
import {checkCredentialLinks} from './browser-credential-link-regressions.mjs';
import {checkReferenceSuggestions} from './browser-reference-suggestion-regressions.mjs';
import {checkErrorDialogs} from './browser-error-dialog-regressions.mjs';
import {checkFieldMessages} from './browser-field-message-regressions.mjs';
import {checkProgressCards} from './browser-progress-card-regressions.mjs';
import {checkAiTaggingDialogs} from './browser-ai-tagging-dialog-regressions.mjs';
import {assertLoginLogoGeometry} from './browser-validation/login-logo-geometry.mjs';

assertInstalledDriverIsPinned();

// How long the browser may take to start. Puppeteer's 30 s default ran out for Firefox on
// GitHub's 4-core machines starting two browsers at once (CI, 2026-10-28); a slow start
// is the machine, not MetaList.
const BROWSER_LAUNCH_TIMEOUT_MS = 120_000;
// How long the server may take to answer its first request: 30 s, and 2 minutes for the
// scale suite's server, which loads a vault of 100,000 notes as it starts.
const READINESS_WITHIN_MS = 30_000;
const SCALE_READINESS_WITHIN_MS = 120_000;
// How long a restore's server may take to start again.
const RESTORE_RESTART_WITHIN_MS = 30_000;
// The rapid clicks' spacing and the held press's length: the time is the gesture.
const RAPID_CLICK_GAP_MS = 25;
const PRESS_HELD_MS = 600;
// How long the server may take to stop after SIGTERM before it is killed.
const SERVER_STOP_GRACE_MS = 5000;

// The run's vault, certificates, backups and logs (run-folders.mjs): removed after a
// passing run, kept and named after a failed one. Earlier runs' folders a day old go first.
const RUN_FOLDER_PREFIX = 'metalist-browser-';
await sweepStaleRunFolders(RUN_FOLDER_PREFIX, Date.now());
const directory = await makeRunFolder(RUN_FOLDER_PREFIX);
// Free ports for HTTP and HTTPS (free-ports.mjs): the user's own MetaList keeps its usual
// ports (HTTPS 8443). Under run-browser-suites.mjs the runner picks them, so runs side by
// side never share one.
const {http: port, https: httpsPort} = await portsForRun(process.env);
const origin = `http://127.0.0.1:${port}`;
const env = {...process.env};
for (const key of Object.keys(env)) {
  if (key.startsWith('METALIST_') || key === 'TEST_MODE') delete env[key];
}
env.METALIST_DATA_DIRECTORY = directory;
env.METALIST_ENVIRONMENT = 'production';
env.METALIST_PORT = String(port);
env.METALIST_HTTPS_PORT = String(httpsPort);
env.API_PREFIX = '/api2';
env.V1_API_PREFIX = '/api';
// Every stall of the server's event loop (a second or longer) fails the run at its end.
const loopStallLog = join(directory, 'loop-stalls.jsonl');
env.METALIST_LOOP_STALL_LOG = loopStallLog;
const python = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';
const isScaleSuite = process.env.BROWSER_TEST_SUITE === SCALE_SUITE;
// The scale suite's server starts on a generated vault, with the scripted AI and the folder
// dialog answered (browser-scale-regressions.mjs); every other suite's on an empty one.
let scaleRootCount = 0;
if (isScaleSuite) {
  scaleRootCount = prepareScaleVault({python: resolve(python), directory, env, noteCount: SCALE_NOTE_COUNT, fileCount: SCALE_IMPORT_FILE_COUNT});
}
// The shared AI chat suite's server answers from a slow scripted AI: each answer takes about five
// seconds, so the other tab sees it written, a second question waits and Stop can end it.
if (process.env.BROWSER_TEST_SUITE === SHARED_AI_CHAT_SUITE) {
  env.METALIST_SCRIPTED_AI = resolve(SHARED_AI_CHAT_SCRIPT);
}
let logs = '';  // shockharness: ignore[STATE001] reason="single-threaded Node: the server output callbacks and the run share one event loop"
function startServer() {
  const child = spawn(resolve(python), ['serve_namespace.py','--namespace','default','--port',String(port)], {env, stdio:['ignore','pipe','pipe']});
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  return child;
}
// The one server, replaced only when a suite restarts it (restartServer).
const servers = [startServer()];
// The tab changes the page sent outside any turn (browser-app-idle.mjs says each in the
// console), each once, without the time it was said at.
const OUTSIDE_TURN_MARK = 'TAB-CHANGE-OUTSIDE-TURN ';
function tabChangesOutsideTurns(diagnostics) {
  const said = diagnostics.filter(line => line.includes(OUTSIDE_TURN_MARK))
    .map(line => line.slice(line.indexOf(OUTSIDE_TURN_MARK) + OUTSIDE_TURN_MARK.length));
  return [...new Set(said)];
}

// Ctrl-C or a kill skips the `finally` below: the server still stops.
stopChildrenOnExitSignals(servers);

async function waitUntilServerReady() {
  const isReady = async () => {
    if (servers[0].exitCode !== null) throw new Error(`Server exited: ${logs}`);
    let response = null;
    try { response = await fetch(`${origin}/api2/auth/status`, {headers:{"X-Metalist-Tab-Id":"smoke-readiness"}}); }
    catch (error) { if (!(error instanceof TypeError)) throw error; if (error.cause?.code !== 'ECONNREFUSED') throw error; }
    if (response === null) return false;
    if (response.ok) return true;
    throw new Error(`Readiness failed: ${response.status} ${await response.text()}`);
  };
  return pollUntil(isReady, ready => ready, isScaleSuite ? SCALE_READINESS_WITHIN_MS : READINESS_WITHIN_MS);
}

// A restart, as an update's: the server stops, and a new one starts on the same vault and port.
async function restartServer() {
  await stopAndWait(servers[0], SERVER_STOP_GRACE_MS);
  servers[0] = startServer();
  assert(await waitUntilServerReady(), 'Server did not become ready after its restart');
}
let browser;
const browserDiagnostics = [];  // shockharness: ignore[STATE001] reason="single-threaded Node: the page event callbacks and the run share one event loop"
// Classic scrollbars in Firefox: 0 is Firefox's own value for them (ui.useOverlayScrollbars).
const FIREFOX_CLASSIC_SCROLLBARS = Object.freeze({'ui.useOverlayScrollbars': 0, 'widget.gtk.overlay-scrollbars.enabled': false});

try {
  assert(await waitUntilServerReady(), 'Server did not become ready');
  const browserName = process.env.BROWSER_TEST_BROWSER;
  assert(['chrome', 'firefox'].includes(browserName), 'BROWSER_TEST_BROWSER must be chrome or firefox');
  const browserDriver = process.env.BROWSER_TEST_DRIVER_MODULE
    ? (await import(process.env.BROWSER_TEST_DRIVER_MODULE)).default : puppeteer;
  // Firefox draws classic scrollbars, a strip of their own, on every machine. On Linux it follows
  // the desktop's GTK setting, and GitHub's runner moved to overlay scrollbars with Firefox 161
  // (2026-12-05): right-edge found no strip, and file-size-sort's right-click at the window's edge
  // met the scrollbar. The suites that need overlay scrollbars make them (right-edge's own style).
  browser = await browserDriver.launch({headless:true, browser:browserName,
    executablePath:installedBrowserExecutable(browserName, process.env), timeout:BROWSER_LAUNCH_TIMEOUT_MS,
    extraPrefsFirefox:FIREFOX_CLASSIC_SCROLLBARS});
  const page = await browser.newPage();
  await slowEveryPage(browser, page, cpuSlowdownFor(process.env, browserName, process.env.BROWSER_TEST_SUITE));
  await installRequestMonitor(page);
  // Firefox hands a logged error over as a handle ("JSHandle@error"): the page writes errors it
  // logs as text instead, name, message and stack, so a failure's log says what failed
  // (2026-12-08: a red error after a restart, in connection-drop, showed only the handle).
  await page.evaluateOnNewDocument(() => {
    const pageConsoleError = console.error.bind(console);
    const asText = value => (value instanceof Error ? `${value.name}: ${value.message}\n${value.stack}` : value);
    console.error = (...values) => pageConsoleError(...values.map(asText));
  });
  page.on('console', message => browserDiagnostics.push(`${new Date().toISOString()} ${message.type()} ${message.text()}`));
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) browserDiagnostics.push(`${new Date().toISOString()} navigate ${frame.url()}`);
  });
  page.on('requestfailed', request => browserDiagnostics.push(`${new Date().toISOString()} failed ${request.url()} ${request.failure()?.errorText}`));
  // Why a page or frame goes away mid-check (renderer crash, close, disconnect).
  // Kept in browser.log, written when a check fails.
  const lifecycle = message => browserDiagnostics.push(`${new Date().toISOString()} LIFECYCLE ${message}`);
  page.on('error', error => lifecycle(`page crashed: ${error.message}`));
  page.on('close', () => lifecycle('page closed'));
  page.on('framedetached', frame => lifecycle(`frame detached ${frame.url()} main=${frame === page.mainFrame()}`));
  browser.on('disconnected', () => lifecycle('browser disconnected'));
  browser.on('targetdestroyed', target => lifecycle(`target destroyed ${target.type()} ${target.url()}`));
  browser.on('targetcreated', target => lifecycle(`target created ${target.type()} ${target.url()}`));
  const updateFixture = await prepareUpdateFixture(page);
  if (FOCUSED_SUITES.includes(process.env.BROWSER_TEST_SUITE) || isScaleSuite) {
    // The focused suite does not run checkAppUpdates, which normally releases
    // this intentionally held request. Avoid an unrelated update notice too.
    updateFixture.outage = true;
    updateFixture.releaseInitial();
  }
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.error('BROWSER ERROR', error.stack); });
  const pageFailure = new Promise((resolve, reject) => page.on('pageerror', reject));
  await page.goto(origin);
  await Promise.race([page.waitForSelector('[data-app-ready="true"]', {timeout:30000}), pageFailure]);
  // The backup reminder is on by default and a fresh test namespace has no backup, so its
  // card would float over whatever a check clicks near the bottom right, as the update
  // notice would. Only its own suite (backup-reminder) wants it, and turns it on itself. So
  // with the password audit reminder, once a check makes a password (password-audit has it).
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.applyPreference('pref.backup_reminder', 'off');
    await CommandPalette.applyPreference('pref.password_audit_reminder', 'off');
  });
  if (process.env.BROWSER_TEST_SUITE === 'ai-selected-note') {
    await checkAiSelectedNote(page);
    assert.deepEqual(errors, []);
    console.log(`PASS selected-note chat regressions in ${await browser.version()}`);
  } else if (isScaleSuite) {
    await checkScale(page, {rootCount: scaleRootCount});
    assert.deepEqual(errors, []);
    console.log(`PASS scale regressions (${SCALE_NOTE_COUNT.toLocaleString('en-US')} notes) in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'ai-response-menu') {
    await checkAiResponseMenu(page);
    assert.deepEqual(errors, []);
    console.log(`PASS AI response menu regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'ai-privacy') {
    await checkAiPrivacyPreview(page);
    await checkPrivacyRuleEntry(page);
    assert.deepEqual(errors, []);
    console.log(`PASS AI privacy preview regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'agent-help') {
    await checkAgentHelpMenus(page);
    assert.deepEqual(errors, []);
    console.log(`PASS agent-help regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'ai-history') {
    await checkAiHistoryExport(page);
    assert.deepEqual(errors, []);
    console.log(`PASS AI history regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'writing-assistant') {
    await checkWritingAssistantCorrections(page);
    assert.deepEqual(errors, []);
    console.log(`PASS writing-assistant regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'exit-edit-scroll') {
    await checkExitEditScroll(page);
    assert.deepEqual(errors, []);
    console.log(`PASS exit-edit scroll regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === SHARED_AI_CHAT_SUITE) {
    await checkSharedAiChat(page, browser);
    assert.deepEqual(errors, []);
    console.log(`PASS one AI conversation across views regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'edit-locks') {
    await checkEditLocks(page, browser);
    assert.deepEqual(errors, []);
    console.log(`PASS edit locks across views regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'live-changes') {
    await checkLiveChanges(page, browser);
    assert.deepEqual(errors, []);
    console.log(`PASS live changes from other views regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'move-to-bottom') {
    await checkMoveToBottom(page);
    assert.deepEqual(errors, []);
    console.log(`PASS move to bottom regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'click-while-editing') {
    await checkClickWhileEditing(page);
    assert.deepEqual(errors, []);
    console.log(`PASS click while editing regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'markdown-export') {
    await checkMarkdownExport(page);
    assert.deepEqual(errors, []);
    console.log(`PASS markdown export regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'link-drop') {
    await checkLinkDrop(page);
    assert.deepEqual(errors, []);
    console.log(`PASS link drop regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'leaving') {
    await checkLeaving(page);
    assert.deepEqual(errors, []);
    console.log(`PASS leaving the page regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'connection-drop') {
    await checkConnectionDrop(page, restartServer);
    assert.deepEqual(errors, []);
    console.log(`PASS connection drop regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'list-edges') {
    await checkListEdges(page);
    assert.deepEqual(errors, []);
    console.log(`PASS list edge regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'sorted-tabs') {
    await checkSortedTabs(page);
    assert.deepEqual(errors, []);
    console.log(`PASS sorted tab regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'search-input') {
    await checkSearchInputRejected(page);
    await checkSearchBarMenu(page);
    await checkDateRange(page);
    await checkFileFilter(page);
    await checkOpenQuoteSearch(page);
    assert.deepEqual(errors, []);
    console.log(`PASS search input regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'dictation-paste') {
    await checkDictationPaste(page);
    assert.deepEqual(errors, []);
    console.log(`PASS dictation paste regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'file-drop-previews') {
    await checkFileDropPreviews(page);
    assert.deepEqual(errors, []);
    console.log(`PASS file drop preview regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'error-card') {
    await checkErrorCard(page);
    console.log(`PASS error card regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'ai-setup') {
    await checkAiSetup(page);
    assert.deepEqual(errors, []);
    console.log(`PASS AI setup regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'busy-pointer') {
    await checkBusyPointer(page);
    assert.deepEqual(errors, []);
    console.log(`PASS busy pointer regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'image-menu') {
    await checkImageMenu(page);
    assert.deepEqual(errors, []);
    console.log(`PASS image menu regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'image-resize-caret') {
    await checkImageResizeCaret(page);
    assert.deepEqual(errors, []);
    console.log(`PASS image resize caret regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'tag-relationships') {
    await checkTagRelationships(page);
    assert.deepEqual(errors, []);
    console.log(`PASS tag relationship regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'find-in-list') {
    await checkFindInList(page);
    assert.deepEqual(errors, []);
    console.log(`PASS find in list regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'tag-suggestion-menu') {
    await checkTagSuggestionMenu(page);
    assert.deepEqual(errors, []);
    console.log(`PASS tag suggestion menu regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'paste-formats') {
    await checkPasteFormats(page);
    assert.deepEqual(errors, []);
    console.log(`PASS paste format regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'export-print') {
    await checkExportAndPrint(browser, page);
    assert.deepEqual(errors, []);
    console.log(`PASS export and print regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'delete-warning') {
    await checkDeleteWarning(page);
    assert.deepEqual(errors, []);
    console.log(`PASS delete warning regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'palette-activation') {
    await checkPaletteActivation(page);
    assert.deepEqual(errors, []);
    console.log(`PASS palette activation regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'reference-views') {
    await checkReferenceViews(page);
    assert.deepEqual(errors, []);
    console.log(`PASS reference view regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'search-highlight') {
    await checkSearchHighlight(page);
    assert.deepEqual(errors, []);
    console.log(`PASS search highlight regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'picture-drag') {
    await checkPictureDrag(page);
    assert.deepEqual(errors, []);
    console.log(`PASS picture drag regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'diagram-clicks') {
    await checkDiagramClicks(page);
    assert.deepEqual(errors, []);
    console.log(`PASS diagram click regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'file-link-clicks') {
    await checkFileLinkClicks(page);
  } else if (process.env.BROWSER_TEST_SUITE === 'search-links') {
    await checkSearchLinks(page);
  } else if (process.env.BROWSER_TEST_SUITE === 'task-boxes') {
    await checkTaskBoxes(page);
    assert.deepEqual(errors, []);
    console.log(`PASS file link click regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'super-tags') {
    await checkSuperTags(page);
    assert.deepEqual(errors, []);
    console.log(`PASS super tag regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'ontology-search') {
    await checkOntologySearch(page);
    assert.deepEqual(errors, []);
    console.log(`PASS ontology search regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'typing-after-move') {
    await checkTypingAfterMove(page);
    assert.deepEqual(errors, []);
    console.log(`PASS typing after move regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'input-target') {
    await checkInputTarget(page);
    assert.deepEqual(errors, []);
    console.log(`PASS input target regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'tag-bar-suggestions') {
    await checkTagBarSuggestions(page);
    assert.deepEqual(errors, []);
    console.log(`PASS tag bar suggestion regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'search-suggestions') {
    await checkSearchSuggestions(page);
    assert.deepEqual(errors, []);
    console.log(`PASS search suggestion regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'ai-chat-refusal') {
    await checkAiChatRefusal(page);
    assert.deepEqual(errors, []);
    console.log(`PASS AI chat refusal regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'ai-chat-summary') {
    await checkAiChatSummary(page);
    assert.deepEqual(errors, []);
    console.log(`PASS AI chat summary regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'restore-session') {
    await checkRestoreSession(page);
    assert.deepEqual(errors, []);
    console.log(`PASS restore session regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'tab-switching') {
    await checkTabSwitching(page);
    assert.deepEqual(errors, []);
    console.log(`PASS tab switching regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'floating-controls') {
    await checkFloatingControlsWhileEditing(page);
    assert.deepEqual(errors, []);
    console.log(`PASS floating control regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'reminder-surface') {
    await checkReminderSurfaceWhileEditing(page);
    await checkReminderCardsBehindDialogs(page);
    assert.deepEqual(errors, []);
    console.log(`PASS reminder surface regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'backup-reminder') {
    await checkBackupReminder(page);
    assert.deepEqual(errors, []);
    console.log(`PASS backup reminder regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'dialog-buttons') {
    await checkDialogButtons(page);
    assert.deepEqual(errors, []);
    console.log(`PASS dialog button regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'tag-dialog-lists') {
    await checkTagDialogLists(page);
    assert.deepEqual(errors, []);
    console.log(`PASS tag dialog list regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'dialog-keys') {
    await checkDialogKeys(page);
    assert.deepEqual(errors, []);
    console.log(`PASS dialog key regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'ai-tagging-dialogs') {
    await checkAiTaggingDialogs(page);
    assert.deepEqual(errors, []);
    console.log(`PASS AI tagging dialog regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'progress-cards') {
    await checkProgressCards(page);
    assert.deepEqual(errors, []);
    console.log(`PASS progress card regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'field-messages') {
    await checkFieldMessages(page);
    assert.deepEqual(errors, []);
    console.log(`PASS field message regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'error-dialogs') {
    await checkErrorDialogs(page);
    assert.deepEqual(errors, []);
    console.log(`PASS error dialog regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'credential-links') {
    await checkCredentialLinks(page);
    assert.deepEqual(errors, []);
    console.log(`PASS credential link regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'reference-suggestions') {
    await checkReferenceSuggestions(page);
    assert.deepEqual(errors, []);
    console.log(`PASS reference suggestion regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'refresh-in-flight') {
    await checkRefreshInFlight(page);
    assert.deepEqual(errors, []);
    console.log(`PASS refresh in flight regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'robot-corner') {
    await checkRobotCorner(page);
    assert.deepEqual(errors, []);
    console.log(`PASS robot corner regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'right-edge') {
    await checkRightEdge(page);
    assert.deepEqual(errors, []);
    console.log(`PASS right edge regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'link-icons') {
    await checkLinkIcons(page);
    assert.deepEqual(errors, []);
    console.log(`PASS link icon regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'diagram-copies') {
    await checkDiagramCopies(page);
    assert.deepEqual(errors, []);
    console.log(`PASS diagram copy regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'view-commands') {
    await checkViewCommands(page);
    assert.deepEqual(errors, []);
    console.log(`PASS view command regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'floating-drag') {
    await checkFloatingDrag(page);
    assert.deepEqual(errors, []);
    console.log(`PASS floating drag regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'floating-edit') {
    await checkFloatingEdit(page);
    assert.deepEqual(errors, []);
    console.log(`PASS floating edit regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'section-links') {
    await checkSectionLinks(page);
    assert.deepEqual(errors, []);
    console.log(`PASS section link regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'gallery') {
    await checkGallery(page);
    assert.deepEqual(errors, []);
    console.log(`PASS gallery regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'referenced-by-badge') {
    await checkReferencedByBadge(page);
    assert.deepEqual(errors, []);
    console.log(`PASS referenced by badge regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'edit-previews') {
    await checkEditPreviews(page);
    assert.deepEqual(errors, []);
    console.log(`PASS edit preview regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'find-in-files') {
    await checkFindInFiles(page);
    assert.deepEqual(errors, []);
    console.log(`PASS find in file regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'find-in-diagrams') {
    await checkFindInDiagrams(page);
    assert.deepEqual(errors, []);
    console.log(`PASS find in diagram regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'image-sizes') {
    await checkImageSizes(page);
    assert.deepEqual(errors, []);
    console.log(`PASS image size regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'background-work') {
    await checkBackgroundWork(page);
    assert.deepEqual(errors, []);
    console.log(`PASS background work regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'view-change-top') {
    await checkViewChangeTop(page);
    assert.deepEqual(errors, []);
    console.log(`PASS view change top regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'file-size-sort') {
    await checkFileSizeSort(page);
    assert.deepEqual(errors, []);
    console.log(`PASS file size sort regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'folder-drops') {
    await checkFolderDrops(page);
    assert.deepEqual(errors, []);
    console.log(`PASS folder drop regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'file-drop-notes') {
    await checkFileDropNotes(page);
    assert.deepEqual(errors, []);
    console.log(`PASS file drop note regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'folder-note-drag') {
    await checkFolderNoteDrag(page);
    assert.deepEqual(errors, []);
    console.log(`PASS folder note drag regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'folder-context') {
    await checkFolderContext(page);
    assert.deepEqual(errors, []);
    console.log(`PASS folder context regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'delete-trim') {
    await checkDeleteTrim(page);
    assert.deepEqual(errors, []);
    console.log(`PASS delete trim regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'problem-reports') {
    await checkProblemReports(page);
    assert.deepEqual(errors, []);
    console.log(`PASS problem report regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'password-audit') {
    await checkPasswordAudit(page);
    assert.deepEqual(errors, []);
    console.log(`PASS password audit regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'edge-tabs') {
    await checkEdgeTabs(page);
    assert.deepEqual(errors, []);
    console.log(`PASS edge tab regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'folded-files') {
    await checkFoldedFiles(page);
    assert.deepEqual(errors, []);
    console.log(`PASS folded file regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'file-text-snippets') {
    await checkFileTextSnippets(page);
    assert.deepEqual(errors, []);
    console.log(`PASS file text snippet regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'email-files') {
    await checkEmailFiles(page);
    assert.deepEqual(errors, []);
    console.log(`PASS email file regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'markdown-tables') {
    await checkMarkdownTables(page);
    assert.deepEqual(errors, []);
    console.log(`PASS markdown table regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'view-menu') {
    await checkViewMenu(page);
    assert.deepEqual(errors, []);
    console.log(`PASS view menu regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'floating-messages') {
    await checkFloatingMessages(page);
    assert.deepEqual(errors, []);
    console.log(`PASS floating message regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'phone' && browserName === 'firefox') {
    // Firefox cannot be made a phone: Puppeteer cannot send it touch input (on macOS every tap
    // fails; on Linux it answers NS_ERROR_ILLEGAL_VALUE), and on Linux it keeps desktop
    // scrollbars that take 15 px from the phone-width layout. The phone suite is taps on a
    // phone layout, so it runs in Chrome only (agreed 2026-10-28; docs/testing/harness.md).
    // Said out loud, never passed quietly.
    console.log(`SKIPPED phone regressions in ${await browser.version()}: Firefox cannot emulate a phone (no touch input)`);
  } else if (process.env.BROWSER_TEST_SUITE === 'phone') {
    await checkPhone(browser, page, origin);
    assert.deepEqual(errors, []);
    console.log(`PASS phone regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'login-logo') {
    await checkLoginLogo(browser, page, origin);
    await checkLoginLoadingLine(browser, origin);
    assert.deepEqual(errors, []);
    console.log(`PASS login logo regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'stats-tags') {
    await checkStatsTags(page);
    assert.deepEqual(errors, []);
    console.log(`PASS stats tag regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'palette-order') {
    await checkPaletteOrder(page);
    await checkMenuLook(page);
    assert.deepEqual(errors, []);
    console.log(`PASS palette order regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'theme-fade') {
    await checkThemeFade(page);
    assert.deepEqual(errors, []);
    console.log(`PASS theme fade regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'skin') {
    await checkSkin(page);
    assert.deepEqual(errors, []);
    console.log(`PASS skin regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'mermaid-fold') {
    await checkMermaidFold(page);
    assert.deepEqual(errors, []);
    console.log(`PASS mermaid fold regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'login-fade') {
    await checkLoginFade(page);
    assert.deepEqual(errors, []);
    console.log(`PASS login fade regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'collapse-outlines') {
    await checkCollapseOutlines(page);
    assert.deepEqual(errors, []);
    console.log(`PASS collapse outline regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'editable-embeds') {
    await checkEditableEmbeds(page);
    assert.deepEqual(errors, []);
    console.log(`PASS editable embed regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'click-caret') {
    await checkClickCaret(page);
    assert.deepEqual(errors, []);
    console.log(`PASS click caret regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'fold-arrows') {
    await checkFoldArrows(browser, page);
    assert.deepEqual(errors, []);
    console.log(`PASS fold arrow regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'note-paste') {
    await checkNotePaste(page);
    assert.deepEqual(errors, []);
    console.log(`PASS note paste regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'url-cleaning') {
    await checkUrlCleaning(page);
    assert.deepEqual(errors, []);
    console.log(`PASS URL cleaning regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'robot-proposals') {
    await checkRobotProposals(page);
    assert.deepEqual(errors, []);
    console.log(`PASS robot proposal count regressions in ${await browser.version()}`);
  } else if (process.env.BROWSER_TEST_SUITE === 'ai-note-tags') {
    await checkAiNoteTagSuggestions(page);
    assert.deepEqual(errors, []);
    console.log(`PASS Suggest Tags with AI regressions in ${await browser.version()}`);
  } else {
  assert(process.env.BROWSER_TEST_SUITE === undefined || process.env.BROWSER_TEST_SUITE === 'core',
    'Unknown BROWSER_TEST_SUITE');
  // `core` leaves out the focused suites the full smoke runs inline; the parallel
  // runner runs each of them on its own.
  const runsSuitesInline = process.env.BROWSER_TEST_SUITE === undefined;
  await checkAppUpdates(page, updateFixture);
  await checkOpenAiSettings(page);
  await checkUnchangedSettingsSaves(page);
  if (runsSuitesInline) {
    await checkAiHistoryExport(page);
    await checkWritingAssistantCorrections(page);
    await checkExitEditScroll(page);
    await checkMoveToBottom(page);
    await checkListEdges(page);
    await checkTagSuggestionMenu(page);
    await checkPasteFormats(page);
    await checkAiNoteTagSuggestions(page);
    await checkRobotProposals(page);
    await checkExportAndPrint(browser, page);
    await checkUrlCleaning(page);
    await checkNotePaste(page);
    await checkFoldArrows(browser, page);
    await checkClickCaret(page);
    await checkEditableEmbeds(page);
    await checkCollapseOutlines(page);
    await checkDeleteWarning(page);
    await checkSortedTabs(page);
  }
  await waitForAppFinished(page);
  // Exercise initial document mouse movement, including stationary axes and
  // duplicate browser observations that must not become duplicate state writes.
  await page.mouse.move(30, 300);
  await page.mouse.move(30, 320);
  await page.mouse.move(50, 320);
  await page.mouse.move(50, 320);
  assert.deepEqual(errors, []);
  console.log('PASS initial pointer movement with unchanged coordinates');
  const noteId = await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const created = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(created.id, '<p>Browser smoke original</p><p>Collapse smoke second line</p>', '');
    await NotesAPI.saveNoteAtCurrentRevision(created.id, '<p>Browser smoke changed</p>', '');
    const undone = await NotesAPI.undo();
    if (undone.status !== 'success') throw new Error('Undo failed');
    return created.id;
  });
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await page.waitForFunction(() => document.body.textContent.includes('Browser smoke original'));
  assert(!await page.evaluate(() => document.body.textContent.includes('Browser smoke changed')));
  console.log('PASS browser initialization, create/edit/undo, and reload');

  const initiallyCollapsed = await page.$eval(`[data-note-id="${noteId}"]`, note => note.classList.contains('collapsed'));
  for (const isCollapsed of [!initiallyCollapsed, initiallyCollapsed, !initiallyCollapsed, initiallyCollapsed]) {
    await page.click(`[data-note-id="${noteId}"] > .note-collapse-toggle`);
    await page.waitForFunction(async (noteId, isCollapsed) => {
      const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
      const note = document.querySelector(`[data-note-id="${noteId}"]`);
      return !ModeContextInstance.isLoading
        && !note.classList.contains('is-collapse-transitioning')
        && note.classList.contains('collapsed') === isCollapsed;
    }, {}, noteId, isCollapsed);
    assert.deepEqual(errors, []);
  }
  console.log('PASS repeated collapse/expand button clicks without an active drag');

  const rapidButton = await page.$(`[data-note-id="${noteId}"] > .note-collapse-toggle`);
  const rapidBounds = await rapidButton.boundingBox();
  assert(rapidBounds, 'Collapse button must be visible');
  for (let count = 0; count < 8; count += 1) {
    await page.mouse.click(rapidBounds.x + rapidBounds.width / 2, rapidBounds.y + rapidBounds.height / 2);
    await holdFor(RAPID_CLICK_GAP_MS, 'rapid clicks a set time apart, landing while the collapse animates');
  }
  await page.waitForFunction(async noteId => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return !ModeContextInstance.isLoading
      && !document.querySelector(`[data-note-id="${noteId}"]`).classList.contains('is-collapse-transitioning');
  }, {}, noteId);
  assert.deepEqual(errors, []);
  console.log('PASS rapid collapse clicks during animation');

  for (const release of ['outside', 'held', 'blur', 'outside', 'held', 'blur']) {
    const before = await page.$eval(`[data-note-id="${noteId}"]`, note => note.classList.contains('collapsed'));
    const button = await page.$(`[data-note-id="${noteId}"] > .note-collapse-toggle`);
    const bounds = await button.boundingBox();
    assert(bounds, 'Collapse button must be visible');
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.waitForFunction(async (noteId, before) => {
      const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
      const note = document.querySelector(`[data-note-id="${noteId}"]`);
      return !ModeContextInstance.isLoading && !note.classList.contains('is-collapse-transitioning')
        && note.classList.contains('collapsed') !== before;
    }, {}, noteId, before);
    if (release === 'held') await holdFor(PRESS_HELD_MS, 'the press held down before its release');
    if (release !== 'held') await page.mouse.move(5, 500);
    if (release === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.mouse.up();
    await waitForAppFinished(page);
    assert.equal(await page.$eval(`[data-note-id="${noteId}"]`, note => note.classList.contains('collapsed')), !before);
    assert.deepEqual(errors, []);
  }
  console.log('PASS interrupted, held, and blurred collapse gestures without double activation');

  await page.click(`[data-note-id="${noteId}"] .note-content`);
  await page.waitForFunction(async () => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return ModeContextInstance.isEditing && !ModeContextInstance.isLoading;
  });
  await page.keyboard.type(' editor-transition-check');
  await page.waitForFunction(() => document.querySelector('.note.editing .note-content').textContent.includes('editor-transition-check'));
  const collapsedEditSession = await page.evaluate(async noteId => {
    const {collapseNote} = await import('/static/js/modules/mode-manager/actions/note-actions.js');
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    await collapseNote(noteId);
    return {
      isEditing: ModeContextInstance.isEditing,
      currentNoteId: ModeContextInstance.currentNoteId,
      isCollapsed: document.querySelector(`[data-note-id="${noteId}"]`).classList.contains('collapsed'),
    };
  }, noteId);
  assert.deepEqual(collapsedEditSession, {
    isEditing: false,
    currentNoteId: null,
    isCollapsed: true,
  });
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  assert.equal(await page.$eval(`[data-note-id="${noteId}"]`, note => note.classList.contains('collapsed')), true);
  await page.click(`[data-note-id="${noteId}"] > .note-collapse-toggle`);
  await page.waitForFunction(noteId => {
    const note = document.querySelector(`[data-note-id="${noteId}"]`);
    return !note.classList.contains('collapsed')
      && note.querySelector('.note-content').textContent.includes('editor-transition-check');
  }, {}, noteId);
  console.log('PASS collapsing an edited note saves, exits editing, and persists the draft');
  await page.evaluate(async noteId => {
    const {actionSelectNote} = await import('/static/js/modules/mode-manager/actions/selection-actions.js');
    await actionSelectNote(noteId, {
      initialCaretVisibility: 'visible',
      recordEditInteraction: false,
    });
  }, noteId);
  await page.waitForFunction(async noteId => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return ModeContextInstance.isEditing
      && ModeContextInstance.currentNoteId === noteId
      && !ModeContextInstance.isLoading;
  }, {}, noteId);
  await page.keyboard.type(' post-collapse-undo-check');
  await page.waitForFunction(() => document.querySelector('.note.editing .note-content').textContent.includes('post-collapse-undo-check'));
  assert.deepEqual(errors, []);
  for (const endOffset of [4, 1]) {
    const expectedSelection = await page.evaluate(endOffset => {
      const content = document.querySelector('.note.editing .note-content');
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
      const text = walker.nextNode();
      if (!text || text.length < 4) throw new Error('Expected editor text for Tab selection regression');
      const range = document.createRange();
      range.setStart(text, 1);
      range.setEnd(text, endOffset);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    }, endOffset);
    for (let count = 0; count < 3; count += 1) {
      await page.keyboard.press('Tab');
      await page.waitForFunction(() => document.activeElement.classList.contains('note-tag-bar-input'));
      await page.keyboard.down('Shift');
      await page.keyboard.press('Tab');
      await page.keyboard.up('Shift');
      await page.waitForFunction(() => document.activeElement.classList.contains('note-content'));
      assert.deepEqual(await page.evaluate(() => {
        const selection = window.getSelection();
        return [selection.toString(), selection.getRangeAt(0).startOffset, selection.getRangeAt(0).endOffset];
      }), [expectedSelection, 1, endOffset]);
      assert.deepEqual(errors, []);
    }
  }
  console.log('PASS repeated Tab/Shift+Tab preserves editor selections and caret positions');
  await page.keyboard.press('Escape');
  await page.waitForFunction(async () => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return !ModeContextInstance.isEditing && !ModeContextInstance.isLoading;
  });
  await page.evaluate(async () => {
    const {actionUndo} = await import('/static/js/modules/mode-manager/actions/history-actions.js');
    await actionUndo();
  });
  await page.waitForFunction(() => {
    return document.body.textContent.includes('editor-transition-check')
      && !document.body.textContent.includes('post-collapse-undo-check');
  });
  assert.deepEqual(errors, []);
  console.log('PASS real editor input, save, deselection, and undo');

  await checkPastedHeadingFormatting(page);
  assert.deepEqual(errors, []);


  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.open();
  });
  await page.keyboard.type('help');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  for (const [method, args] of [['openKeyboardShortcutsHelp', []], ['openVersionInfo', []], ['openVersionInfo', []], ['openOntologyEditor', []], ['openReminders', [{search: ''}]], ['openCreateNamespace', []], ['openOpenNamespace', []], ['openManageNamespacePorts', []], ['openBackupRestore', []], ['openNoteLayoutAppearance', []], ['openSearchSuggestionStatistics', []], ['openMemoryUsage', []], ['openReminders', [{search: ''}]], ['openOntologyEditor', []]]) {
    console.log(`Checking modal ${method}`);
    await page.evaluate(async ({method, args}) => {
      const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
      await CommandPalette[method](...args);
    }, {method, args});
    await waitForAppFinished(page);
    if (method === 'openVersionInfo') {
      await page.waitForSelector('#version-info-modal .version-info-table');
      const version = await page.evaluate(async () => {
        const {CONFIG} = await import('/static/js/modules/config.js');
        const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
        const response = await fetch(CONFIG.API.AUTH.STATUS, {headers:buildSessionHeaders(false)});
        if (!response.ok) throw new Error('Version smoke status request failed');
        return (await response.json()).version;
      });
      assert.equal(await page.$eval('#version-info-modal .version-info-table td', cell => cell.textContent.trim()), version);
    }
    if (method === 'openMemoryUsage') {
      // The server process's numbers, in MB, and the notes it holds; Refresh reads them again.
      await page.waitForSelector('#memory-usage-modal .memory-usage-table');
      const memoryRows = await page.$$eval('#memory-usage-modal .memory-usage-table:not(.memory-usage-breakdown):not(.memory-usage-unlock) tr',
        rows => rows.map(row => [row.querySelector('th').textContent.trim(), row.querySelector('td').textContent.trim()]));
      assert.deepEqual(memoryRows.map(([label]) => label), ['Server process memory now',
        'Server process memory at its peak', 'Measured as', 'Notes held decrypted in memory', 'Server running for']);
      assert.match(memoryRows[0][1], /^[0-9.,]+ MB$/, `memory now: ${memoryRows[0][1]}`);
      assert.match(memoryRows[2][1], /^(footprint|resident memory), as /, `measured as: ${memoryRows[2][1]}`);
      assert.match(memoryRows[3][1], /^[0-9,]+ notes, [0-9.,]+ MB of text$/, `notes held: ${memoryRows[3][1]}`);
      // Measure: each part of the server by size, then everything else.
      await page.click('#memory-usage-measure-btn');
      await page.waitForSelector('#memory-usage-modal .memory-usage-breakdown');
      const partRows = await page.$$eval('#memory-usage-modal .memory-usage-breakdown tr:not(.memory-usage-field)',
        rows => rows.map(row => [row.querySelector('th').textContent.trim(), row.querySelector('td').textContent.trim()]));
      assert.deepEqual(partRows.map(([label]) => label), ['Note text cache', 'Note store (tree, tags, references)',
        'Search index', 'Reference suggestions', 'Rendered note views', 'Open views per tab', 'Link titles', 'Attachments index', 'Undo history',
        'Everything else (Python, libraries, free space)']);
      for (const [label, value] of partRows.slice(0, -1)) {
        assert.match(value, /^[0-9.,]+ MB$/, `${label}: ${value}`);
      }
      // The note store and search index list their fields under them, as the code names them.
      const fieldLabels = await page.$$eval('#memory-usage-modal .memory-usage-field th', cells => cells.map(cell => cell.textContent.trim()));
      assert(fieldLabels.includes('note_map') && fieldLabels.includes('tag_notes_casefold'), `fields: ${fieldLabels}`);
      // Copy puts what the dialog shows on the clipboard as plain lines, fields indented.
      // The page's own clipboard write is recorded: reading the real clipboard needs a
      // permission Firefox does not grant here.
      await page.evaluate(() => {
        window.memoryUsageCopies = [];
        navigator.clipboard.writeText = async text => { window.memoryUsageCopies.push(text); };
      });
      await page.click('#memory-usage-copy-btn');
      await page.waitForFunction(() => window.memoryUsageCopies.length === 1);
      const copied = (await page.evaluate(() => window.memoryUsageCopies[0])).split('\n');
      assert.equal(copied[0], 'MetaList memory usage');
      assert.match(copied[1], /^Server process memory now: [0-9.,]+ MB$/, `copied: ${copied[1]}`);
      assert(copied.some(line => /^What holds it \(measured in [0-9.,]+ s\)$/.test(line)), `copied: ${copied}`);
      assert(copied.some(line => /^Search index: [0-9.,]+ MB$/.test(line)), `copied: ${copied}`);
      assert(copied.some(line => /^    tag_notes_casefold: [0-9.,]+ MB$/.test(line)), `copied: ${copied}`);
      // Refresh reads the numbers again; the breakdown, measured against the old total, goes.
      await page.click('#memory-usage-refresh-btn');
      await page.waitForSelector('#memory-usage-modal .memory-usage-table');
      await page.waitForFunction(() => !document.querySelector('#memory-usage-refresh-btn').disabled);
      assert.equal(await page.$('#memory-usage-modal .memory-usage-breakdown'), null, 'Refresh clears the breakdown');
      assert.notEqual(await page.$('#memory-usage-measure-btn'), null, 'Measure is offered again');
    }
    assert.deepEqual(errors, []);
    await page.keyboard.press('Escape');
    await page.waitForFunction(async () => {
      const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
      return ModeContextInstance.modalStack.length === 0;
    });
  }
  console.log('PASS palette navigation and modal open/close lifecycles');
  await checkAdditionalStateTransitions(page);
  await checkEditingShortcutSequences(page);
  await checkTagDoubleClickSelection(page);
  await checkBackgroundSortMenu(page);
  if (runsSuitesInline) {
    // After the sort menu check: its searches persist in search history.
    await checkSearchInputRejected(page);
    await checkDictationPaste(page);
    await checkFileDropPreviews(page);
  }
  await checkFloatingNotes(page);
  if (runsSuitesInline) await checkAiSelectedNote(page);
  assert.deepEqual(errors, []);

  await page.evaluate(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {createTabOnServer, persistTabStateSnapshot} = await import('/static/js/modules/mode-manager/services/tab-state-service.js');
    const {switchToTabContext} = await import('/static/js/modules/mode-manager/events/keyboard-events.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const originalTabId = state.activeTabId;
    await CommandGate.run('smoke.tabs', async () => {
      await persistTabStateSnapshot();
      const response = await createTabOnServer(originalTabId, false, false);
      state.hydrateTabState(response);
      await switchToTabContext(response.newTabId, {animateNoteChanges: false});
      if (state.activeTabId !== response.newTabId) throw new Error('New tab was not selected');
      await switchToTabContext(originalTabId, {animateNoteChanges: false});
      if (state.activeTabId !== originalTabId) throw new Error('Original tab was not restored');
    });
  });
  await waitForAppFinished(page);
  assert.deepEqual(errors, []);
  console.log('PASS tab creation and switching with shared query and scroll values');


  const secondNoteId = await page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const second = await NotesAPI.createNote(noteId, '');
    await NotesAPI.saveNoteAtCurrentRevision(second.id, '<p>Ordering smoke sibling</p>', '');
    await NotesAPI.moveNote(noteId, second.id, 'BEFORE', null);
    await NotesAPI.deleteNote(second.id);
    const restored = await NotesAPI.undo();
    if (restored.status !== 'success') throw new Error('Delete undo failed');
    return second.id;
  }, noteId);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await page.waitForFunction(() => document.body.textContent.includes('Ordering smoke sibling'));
  const orderedIds = await page.$$eval('.note[data-note-id]', notes => notes.map(note => note.dataset.noteId));
  assert(orderedIds.includes(noteId) && orderedIds.includes(secondNoteId), 'Expected both reordered notes');
  assert(orderedIds.indexOf(noteId) < orderedIds.indexOf(secondNoteId), 'Reload changed sibling ordering');
  console.log('PASS sibling move, delete/undo, and ordering after reload');

  const vendorChecks = await page.evaluate(async () => {
    const dirty = '<img src="invalid" onerror="window.__auditXss=1"><script>window.__auditXss=1</script><p>safe</p>';
    const clean = window.DOMPurify.sanitize(dirty);
    const fragment = new DOMParser().parseFromString(clean, 'text/html').body;
    const {loadMermaidApi, buildMermaidConfig} = await import('/static/js/modules/mode-manager/services/mermaid-render-service.js');
    const mermaid = await loadMermaidApi(document);
    mermaid.initialize(buildMermaidConfig('default'));
    const rendered = await mermaid.render('audit-mermaid', 'flowchart LR\nA[Start] --> B[Finish]');
    return {
      purifier: window.DOMPurify.version,
      clean: !fragment.querySelector('script,[onerror]') && clean.includes('safe'),
      mermaid: rendered.svg.includes('<svg') && rendered.svg.includes('Finish'),
      executed: window.__auditXss === 1,
    };
  });
  assert.equal(vendorChecks.purifier, '3.5.0');
  assert(vendorChecks.clean && vendorChecks.mermaid && !vendorChecks.executed);
  console.log('PASS actual vendored sanitization and Mermaid rendering');

  // Sanitizing a note for storage parses it inertly: the page loads none of the images
  // it names on the way to the sanitizer (a live element would start fetching them).
  const probeImage = `${origin}/static/img/sanitizer-probe.png`;
  const remoteImage = 'https://example.com/sanitizer-probe-remote.png';
  const probeRequests = [];
  const recordProbe = request => {
    if ([probeImage, remoteImage].includes(request.url())) probeRequests.push(request.url());
  };
  page.on('request', recordProbe);
  const storedProbe = await page.evaluate(async ({probeImage, remoteImage}) => {
    const {sanitizeNoteHtmlForStorage} = await import('/static/js/modules/note-html-sanitizer.js');
    // The remote-marked image takes the path that parses before sanitizing; the plain
    // one is what a live parse would fetch (the restore leaves its source alone).
    return sanitizeNoteHtmlForStorage(`<p>Probe</p><img src="/static/img/favicon.ico" `
      + `data-remote-image-source-url="${remoteImage}"><img src="${probeImage}">`);
  }, {probeImage, remoteImage});
  // A live image made after the sanitizer returned: once the page has asked for it, an
  // image the sanitizer had made live would have been asked for already, so an empty
  // probeRequests then means none was.
  const controlImage = `${origin}/static/img/favicon.ico?sanitizer-probe-control`;
  const controlRequested = page.waitForRequest(controlImage);
  await page.evaluate(controlImage => { new Image().src = controlImage; }, controlImage);
  await controlRequested;
  page.off('request', recordProbe);
  assert.deepEqual(probeRequests, [], 'sanitizing a note for storage made the page load its images');
  assert(storedProbe.includes(remoteImage), `the remote image keeps its original source: ${storedProbe}`);
  console.log('PASS sanitizing a note for storage loads none of its images');

  await page.evaluate(async () => {
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    const form = new FormData();
    form.append('file', new File(['browser fixture'], 'fixture.txt', {type:'text/plain'}));
    const uploaded = await fetch('/api2/files/upload', {method:'POST',headers:buildSessionHeaders(false),body:form});
    if (!uploaded.ok) throw new Error(`Upload failed: ${uploaded.status}`);
    const record = await uploaded.json();
    const downloaded = await fetch(`/api2/files/${record.file_id}/download`, {headers:buildSessionHeaders(false)});
    if (await downloaded.text() !== 'browser fixture') throw new Error('Attachment content mismatch');
  });
  console.log('PASS browser attachment round-trip');

  const password = 'Smoke-only-password!2026';
  await setFirstPasswordAndOpenLogin(page, password);
  await page.type('#login-password', password);
  await page.click('#login-form button[type="submit"]');
  await Promise.race([page.waitForSelector('[data-app-ready="true"]', {timeout:30000}), pageFailure]);
  await page.waitForFunction(() => document.body.textContent.includes('Browser smoke original'));
  const backupFilename = await page.evaluate(async () => {
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    const response = await fetch('/api2/auth/backup/create', {method:'POST',headers:buildSessionHeaders(true)});
    if (!response.ok) throw new Error(`Backup failed: ${response.status}`);
    return (await response.json()).backup.filename;
  });
  const backupPath = join(directory,'namespaces','default','backups',backupFilename);
  const backupHash = createHash('sha256').update(await readFile(backupPath)).digest('hex');
  const restoreHeaders = await page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    await NotesAPI.saveNoteAtCurrentRevision(noteId, '<p>Changed after backup</p>', '');
    return buildSessionHeaders(true);
  }, noteId);
  // The restore is sent from a same-origin page without the app. An app page still open
  // when the restarted server answers gets a 401 for its old session and goes to /locked,
  // which can cancel a reload already under way and leave the login screen unopened.
  await page.goto(`${origin}/static/css/main.css?restore-host`);
  await page.evaluate(async ({restoreHeaders, backupFilename}) => {
    const response = await fetch('/api2/auth/backup/restore', {method:'POST',headers:restoreHeaders,body:JSON.stringify({filename:backupFilename})});
    if (!response.ok) throw new Error(`Restore failed: ${response.status}`);
  }, {restoreHeaders, backupFilename});
  // Restore re-execs the same owned server process; observe its second startup.
  await pollUntil(() => logs.split('server stage=startup_complete').length, starts => starts >= 3, RESTORE_RESTART_WITHIN_MS);
  assert(logs.split('server stage=startup_complete').length>=3, 'Restored server did not restart');
  await page.goto(origin);
  await page.waitForSelector('#login-panel[data-revealed="true"] #login-password', {visible:true});
  await page.type('#login-password', password);
  await page.click('#login-form button[type="submit"]');
  await Promise.race([page.waitForSelector('[data-app-ready="true"]', {timeout:30000}), pageFailure]);
  await page.waitForFunction(() => document.body.textContent.includes('Browser smoke original'));
  assert(!await page.evaluate(() => document.body.textContent.includes('Changed after backup')));
  assert.equal(createHash('sha256').update(await readFile(backupPath)).digest('hex'), backupHash);
  console.log('PASS encrypted backup restore, actual restart, reauthentication, and archive immutability');
  await page.evaluate(async () => { const {actionUndo} = await import('/static/js/modules/mode-manager/actions/history-actions.js'); await actionUndo(); });
  await page.waitForFunction(() => document.body.textContent.includes('No actions to undo'));
  console.log('PASS empty undo history shows an explanatory banner');
  // Sign Out for this device, without its dialog (Auth.logout went with multi-view editing).
  await page.evaluate(async () => { const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js'); await CommandPalette.logOutNow({everyDevice: false}); });
  await page.waitForSelector('#login-panel[data-revealed="true"] #login-password', {visible:true});
  await assertLoginLogoGeometry(page, 'login screen after logout');
  console.log('PASS password setup, login, hydration, and logout');
  assert.deepEqual(errors, []);
  console.log('Browser smoke passed');
  }
  await assertNoLoopStalls(loopStallLog);
  // Chrome only: its stack says through what a request was asked for, so a suite that calls one
  // of MetaList's functions itself is told from a control of the page's. Firefox's stack stops at
  // the first await, and would name the suites' own calls. The page's code is the same in both.
  if (process.env.BROWSER_TEST_BROWSER === 'chrome') {
    assert.deepEqual(tabChangesOutsideTurns(browserDiagnostics), [], 'the page changed its tabs only in a command or a background turn (docs/ui/command-gate.md)');
  }
} catch (error) { // shockharness: ignore[EXC001] reason="the server and browser logs of the failed run are written, then the error is rethrown unchanged"
  await writeFile(join(directory,'server.log'), logs);
  await writeFile(join(directory,'browser.log'), browserDiagnostics.join('\n'));
  console.error(`Browser smoke failed; its folder is kept: ${directory}`);
  throw error;
} finally {
  if (browser) await closeBrowser(browser);
  // Fully exited before its folder goes: a server still stopping could write there again.
  await stopAndWait(servers[0], SERVER_STOP_GRACE_MS);
}
// Only a passing run gets here: a failure was rethrown above.
await removeRunFolder(directory, RUN_FOLDER_PREFIX);
