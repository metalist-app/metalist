/** Validate the actual installed application in a release browser. */
import assert from 'node:assert/strict';
import {assertLoginLogoGeometry} from './login-logo-geometry.mjs';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import puppeteer from 'puppeteer-core';
import {JOINED_FILES} from '../browser-joined-scripts.mjs';
import {holdFor, pollUntil} from '../browser-waits.mjs';

const [
  browserName, executablePath, outputDirectory,
  coldRunsText, reloadsText, validateLoginText, ...origins
] = process.argv.slice(2);
assert(['chrome', 'firefox', 'edge'].includes(browserName), `Unsupported release browser: ${browserName}`);
assert(executablePath && outputDirectory && origins.length === 2, 'Expected browser, executable path, output directory, and two namespace URLs');
assert(/^\d+$/.test(coldRunsText) && Number(coldRunsText) >= 1, 'Cold runs must be a positive integer');
assert(/^\d+$/.test(reloadsText) && Number(reloadsText) >= 1, 'Reloads must be a positive integer');
assert(['0', '1'].includes(validateLoginText), 'Encrypted-login validation must be 0 or 1');
const coldRuns = Number(coldRunsText);
const reloads = Number(reloadsText);
const validateEncryptedLogin = validateLoginText === '1';
const protocols = new Set(origins.map(origin => new URL(origin).protocol));
assert.equal(protocols.size, 1, 'Both browser namespaces must use the same transport');
const [protocol] = protocols;
assert(['http:', 'https:'].includes(protocol), `Unsupported browser transport: ${protocol}`);
for (const origin of origins) {
  const url = new URL(origin);
  const isLoopback = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if (protocol === 'http:') assert(isLoopback, 'Plain HTTP browser validation must stay on loopback');
  else assert(!isLoopback, 'HTTPS browser validation must exercise a non-loopback address');
}
await mkdir(outputDirectory, {recursive: true});
const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  browser: browserName === 'firefox' ? 'firefox' : 'chrome',
  // The hosted Windows runner can take longer than Puppeteer's 30-second
  // default to expose the DevTools endpoint while the release matrix is busy.
  // Keep the bound finite and surface browser stderr if it is exceeded.
  timeout: 60000,
  dumpio: true,
  // Hosted Windows images may configure a system proxy that intermittently
  // intercepts private-LAN URLs. These origins are the local test server and
  // must be exercised directly; Firefox already bypasses local addresses.
  // On Windows, Chrome and Edge ask for a random local port for each connection, and Windows now
  // and then answers "no buffer space" with nearly every port free: 29 of 372,378 connections to
  // a server that was not MetaList, none of 371,060 with this off (GitHub, 2026-12-30). A
  // stylesheet lost that way failed a release run. Chromium tries again from version 161
  // (crbug.com/572515601): remove this once both release browsers are there.
  args: browserName === 'firefox' ? [] : ['--no-proxy-server', '--disable-features=TcpPortRandomizationWin'],
});
const version = await browser.version();
console.log(`Release browser: ${browserName}; executable: ${executablePath}; version: ${version}`);
const diagnostics = [];  // shockharness: ignore[STATE001] reason="single-threaded Node: the page event callbacks and the run share one event loop"

// Startup assets (scripts, styles, fonts, images): every request that is not one of MetaList's
// API calls. Their own count, not the network's: MetaList asks for its status, the AI chat's
// live state and the background work every second, so the network is rarely quiet for long
// (macOS, GitHub, 2026-11-15: waiting for 500 ms of silence timed out with the app up).
const ASSETS_SETTLED_MS = 500;
// How long the password removal's answer is held back while the page runs its background requests.
const REMOVAL_ANSWER_HELD_MS = 1500;

function trackStartupAssets(page) {
  const pending = new Set();
  let changedAt = Date.now();
  const isAsset = request => !new URL(request.url()).pathname.startsWith('/api2/');
  const settle = request => {
    if (pending.delete(request)) changedAt = Date.now();
  };
  page.on('request', request => {
    if (!isAsset(request)) return;
    pending.add(request);
    changedAt = Date.now();
  });
  page.on('requestfinished', settle);
  page.on('requestfailed', settle);
  return async function waitForAssetsSettled(timeoutMs) {
    const isSettled = () => pending.size === 0 && Date.now() - changedAt >= ASSETS_SETTLED_MS;
    if (!await pollUntil(isSettled, settled => settled, timeoutMs)) {
      throw new Error(`Startup assets still loading after ${timeoutMs} ms: ${[...pending].map(request => request.url()).join(', ')}`);
    }
  };
}

// What the page looks like after a failure, beside the report. A picture that cannot be taken is
// noted there and never replaces the failure it was for (GitHub, 2026-12-24: five of six logs
// named only the picture).
async function keepFailurePicture(page, name) {
  const [picture] = await Promise.allSettled([page.screenshot({path: join(outputDirectory, name)})]);
  if (picture.status === 'rejected') diagnostics.push({pictureNotTaken: name, reason: picture.reason.message});
}

async function checkPage(context, origin, coldRun) {
  const page = await context.newPage();
  const errors = [];
  const scripts = new Set();
  let navigationInProgress = false;
  const waitForAssetsSettled = trackStartupAssets(page);
  page.on('pageerror', error => errors.push(`JavaScript: ${error.message}`));
  page.on('requestfailed', request => {
    const errorText = request.failure()?.errorText;
    const isCanceledByNavigation = navigationInProgress
      && ['NS_BINDING_ABORTED', 'net::ERR_ABORTED'].includes(errorText);
    if (isCanceledByNavigation) {
      diagnostics.push({origin, coldRun, ignoredNavigationCancellation: request.url(), errorText});
      return;
    }
    errors.push(`${request.url()}: ${errorText}`);
  });
  page.on('response', response => {
    const responseUrl = new URL(response.url());
    // A delivered 503 from this optional check is the documented PyPI-outage result.
    // Transport failures, missing routes, and every startup asset failure still fail the gate.
    const releaseUnavailable = responseUrl.pathname === '/api2/auth/app-update/check' && response.status() === 503;
    if (releaseUnavailable) diagnostics.push({origin, coldRun, releaseCheck: 'PyPI unavailable'});
    if (responseUrl.origin === new URL(origin).origin && response.status() >= 400 && !releaseUnavailable) {
      errors.push(`${response.url()}: HTTP ${response.status()}`);
    }
    if (responseUrl.origin === new URL(origin).origin && responseUrl.pathname.endsWith('.js')) scripts.add(response.url());
  });
  await page.setCacheEnabled(false);
  try {
    for (let reload = 0; reload < reloads; reload += 1) {
      // A line per step, so a run that hangs where no timeout applies says where (macOS Chrome,
      // GitHub, 2026-12-08: four minutes with no request and no output).
      console.log(`${browserName} cold run ${coldRun + 1}, ${origin}: load ${reload + 1} of ${reloads}`);
      scripts.clear();
      errors.length = 0;
      navigationInProgress = true;
      try {
        if (reload === 0) await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 30000});
        else await page.reload({waitUntil: 'domcontentloaded', timeout: 30000});
        await page.waitForSelector('[data-app-ready="true"]', {timeout: 30000});
      } finally {
        navigationInProgress = false;
      }
      // Every startup asset (scripts, styles, fonts, images, not only fetches) has loaded, so
      // the checks below see all of them (trackStartupAssets).
      await waitForAssetsSettled(30000);
      // The installed package serves the page's modules joined in two files, the second once the
      // workspace opens (app/services/combined_scripts.py).
      const missingScripts = JOINED_FILES.filter(file => ![...scripts].some(url => url.endsWith(`/js/${file}`)));
      assert.deepEqual(missingScripts, [], `The page must load its joined scripts; it loaded ${[...scripts].join(', ')}`);
      assert.deepEqual(errors, [], `Startup failed for ${origin}`);
      assert(await page.$eval('#main-app', element => element.getBoundingClientRect().height > 0), 'Application is blank or hidden');
      diagnostics.push({origin, coldRun, reload, scripts: scripts.size, passed: true});
    }
  } catch (error) { // shockharness: ignore[EXC001] reason="the failure and a screenshot are recorded for the report, then the error is rethrown unchanged"
    diagnostics.push({origin, coldRun, errors, failure: error.message});
    await keepFailurePicture(page, `failure-${new URL(origin).port}-${coldRun}.png`);
    throw error;
  } finally {
    console.log(`${browserName} cold run ${coldRun + 1}, ${origin}: closing the page`);
    await page.close();
  }
}

// A login-style screen reserves no scrollbar strip: nothing there scrolls, and
// with always-visible scrollbars the strip showed white at the right edge and
// shifted the logo 7.5px until the next layout (main.css, html:has(.login-page)).
// The app keeps its strip so the notes do not shift when the list starts to scroll.
async function assertLoginScreenUsesFullWidth(target, label) {
  const layout = await target.evaluate(() => {
    const logo = document.querySelector('.login-logo').getBoundingClientRect();
    return {
      gutter: getComputedStyle(document.documentElement).scrollbarGutter,
      screenWidth: document.querySelector('.login-page').getBoundingClientRect().width,
      windowWidth: window.innerWidth,
      logoCenter: logo.x + logo.width / 2,
    };
  });
  assert.equal(layout.gutter, 'auto', `${label}: the login screen must not reserve a scrollbar strip`);
  assert.equal(layout.screenWidth, layout.windowWidth, `${label}: the login screen must fill the window`);
  assert.equal(layout.logoCenter, layout.windowWidth / 2, `${label}: the logo must be centered in the window`);
  await assertLoginLogoGeometry(target, label);
}

async function assertAppKeepsScrollbarStrip(target, label) {
  const gutter = await target.evaluate(() => getComputedStyle(document.documentElement).scrollbarGutter);
  assert.equal(gutter, 'stable', `${label}: the app must keep its scrollbar strip`);
}

// Picking another namespace on the login screen loads it in this tab (no new
// tab): everything under the logo goes in the same frame and the logo stays
// still; a failure brings the panel back as it was; Back returns to the previous
// namespace (docs/ui/login-screen.md, Switching namespace). The open request is answered in the page, so no namespace server
// is started or restarted: slowly with this namespace's own address (its login
// screen stands in for the other one), or with a refusal.
async function checkNamespaceSwitchStaysInTab(context, page) {
  const loginState = () => page.evaluate(() => {
    const logo = document.getElementById('login-logo').getBoundingClientRect();
    const select = document.getElementById('login-namespace-select');
    const status = document.getElementById('login-namespace-status');
    const panel = document.getElementById('login-panel');
    const note = document.getElementById('login-opening-note');
    return {
      panelRevealed: panel.dataset.revealed,
      panelOpacity: getComputedStyle(panel).opacity,
      note: note.hidden ? '' : note.textContent,
      logo: [logo.x, logo.y, logo.width, logo.height],
      selected: select.value,
      disabled: select.disabled,
      status: status.hidden ? '' : status.textContent,
      statusState: status.dataset.state,
      formShown: !document.getElementById('login-form-view').hidden,
      loadingShown: !document.getElementById('login-loading').hidden,
      historyLength: history.length,
      path: location.pathname + location.search,
    };
  });
  const answerOpenRequests = mode => page.evaluate(answer => {
    const switchOption = document.createElement('option');
    switchOption.value = 'switch-check';
    switchOption.textContent = 'switch-check';
    document.getElementById('login-namespace-select').append(switchOption);
    const originalFetch = window.fetch;
    // The slow answer comes once the suite has seen the Starting line (releaseOpenAnswer).
    window.openAnswerReleased = new Promise(resolve => { window.releaseOpenAnswer = resolve; });
    window.fetch = async (...args) => {
      const url = new URL(args[0] instanceof Request ? args[0].url : String(args[0]), location.href);
      if (url.pathname !== '/api2/auth/login-namespaces/open') return originalFetch(...args);
      if (answer === 'refuse') {
        return new Response(JSON.stringify({detail: 'Vault switch-check is not available'}),
          {status: 400, headers: {'Content-Type': 'application/json'}});
      }
      await window.openAnswerReleased;
      return new Response(JSON.stringify({namespace: 'switch-check', action: 'opened-running', url: location.origin + '/', message: 'Opened'}),
        {status: 200, headers: {'Content-Type': 'application/json'}});
    };
  }, mode);
  const openedTargets = [];
  const recordTarget = target => openedTargets.push(target.url());
  context.on('targetcreated', recordTarget);
  try {
    const before = await loginState();

    await answerOpenRequests('refuse');
    await page.select('#login-namespace-select', 'switch-check');
    await page.waitForFunction(() => document.getElementById('login-namespace-status').dataset.state === 'error', {timeout: 10000});
    const refused = await loginState();
    assert.deepEqual(openedTargets, [], 'Switching namespace must not open a tab');
    assert.equal(refused.status, 'Failed to open vault: Vault switch-check is not available');
    assert.equal(refused.selected, before.selected, 'A refused switch must put the dropdown back');
    assert.equal(refused.disabled, false);
    assert.deepEqual([refused.formShown, refused.loadingShown], [true, false], 'A refused switch must leave the form in place');
    assert.equal(refused.panelRevealed, 'true', 'A refused switch brings the panel back');
    assert.equal(refused.note, '', 'A refused switch removes the Starting line');
    assert.deepEqual(refused.logo, before.logo, 'A refused switch must not move the logo');
    assert.equal(refused.path, before.path);

    await page.reload({waitUntil: 'domcontentloaded', timeout: 30000});
    await page.waitForSelector('#login-panel[data-revealed="true"] #login-password', {visible: true, timeout: 30000});
    const reloaded = await loginState();
    await answerOpenRequests('slow');
    const pickedAt = Date.now();
    const switched = page.waitForNavigation({waitUntil: 'domcontentloaded', timeout: 30000});
    await page.select('#login-namespace-select', 'switch-check');
    const waiting = await loginState();
    assert.equal(waiting.panelRevealed, 'false', 'Everything under the logo goes when a namespace is picked');
    assert.equal(waiting.panelOpacity, '0', 'The panel is gone in the same frame, with no fade-out');
    assert.equal(waiting.disabled, true, 'The dropdown waits while the namespace answers');
    assert.equal(waiting.note, 'Starting switch-check…');
    assert.deepEqual(waiting.logo, reloaded.logo, 'The logo stays in place when the panel goes');
    const earlyNote = await page.evaluate(() => {
      const note = document.getElementById('login-opening-note');
      const [fade] = note.getAnimations();
      return {early: fade.currentTime < 1000, opacity: getComputedStyle(note).opacity};
    });
    if (earlyNote.early) assert.equal(earlyNote.opacity, '0', 'The Starting line waits a second');
    await page.waitForFunction(() => getComputedStyle(document.getElementById('login-opening-note')).opacity === '1', {timeout: 10000});
    assert(Date.now() - pickedAt >= 900, 'The Starting line waits a second');
    // The namespace answers now: it took the Starting line's whole time.
    await page.evaluate(() => window.releaseOpenAnswer());
    await switched;
    await page.waitForSelector('#login-panel[data-revealed="true"] #login-password', {visible: true, timeout: 30000});
    const arrived = await loginState();
    assert.deepEqual(openedTargets, [], 'Switching namespace must not open a tab');
    assert.deepEqual(arrived.logo, reloaded.logo, 'The logo stays in place across the switch');
    assert.equal(arrived.historyLength, reloaded.historyLength + 1, 'The switch is one Back step');
    assert.equal(arrived.path, '/', 'The switch arrives on the namespace login screen');
    await assertLoginScreenUsesFullWidth(page, 'login screen after switching namespace');

    // Back, as the Back button does it. Firefox gives its own remote Back step one second to show
    // in its history and fails it after that ("History was not updated", GitHub, macOS,
    // 2026-11-25), so the check goes Back in the page and waits for the page it came from, told
    // apart by a mark left on the one it leaves.
    await page.evaluate(() => {
      window.leftByBack = true;
      history.back();
    });
    await page.waitForFunction(() => window.leftByBack !== true
      && document.querySelector('#login-panel[data-revealed="true"] #login-password') !== null, {timeout: 30000});
    await page.waitForSelector('#login-panel[data-revealed="true"] #login-password', {visible: true, timeout: 30000});
    const back = await loginState();
    assert.equal(back.selected, reloaded.selected, 'Back returns to the previous namespace');
    assert.equal(back.disabled, false, 'Back returns to a usable dropdown');
    assert.equal(back.status, '');
    assert.equal(back.panelRevealed, 'true', 'Back returns to a shown panel');
    assert.equal(back.note, '');
    assert.deepEqual(back.logo, reloaded.logo);
  } finally {
    context.off('targetcreated', recordTarget);
  }
}

async function checkEncryptedLogin(context, origin) {
  const page = await context.newPage();
  const errors = [];
  let stage = 'opening encrypted workspace';
  let removeStoredIdentity = null;
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
  const password = 'Disposable-browser-login!2026';
  try {
    await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 30000});
    stage = 'waiting for initial workspace readiness';
    await page.waitForSelector('[data-app-ready="true"]', {timeout: 30000});
    await assertAppKeepsScrollbarStrip(page, 'passwordless app');
    stage = 'adding a reminder';
    // Typing in the form and pressing Add reminder creates it: the form's input
    // and change events, and the save, must not set a value it already has (the
    // client state rejects redundant changes; Add reminder silently did nothing).
    const reminderErrors = [];
    const recordReminderError = error => reminderErrors.push(error.message);
    page.on('pageerror', recordReminderError);
    await page.evaluate(async () => {
      const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
      await CommandPalette.openReminders({ search: '' });
    });
    await page.waitForSelector('#reminder-title', {visible: true, timeout: 10000});
    // The dialog draws itself again once its reminders have loaded, replacing its buttons: wait
    // for that (Firefox, Windows, 2026-11-15: the Add button clicked was already replaced).
    await page.waitForFunction(() => [...document.querySelectorAll('.reminder-empty')]
      .every(line => line.textContent !== 'Loading...'), {timeout: 10000});
    // Without a title nothing is sent; the dialog says what is missing.
    const remindersBefore = await page.$$eval('[data-reminder-id]', rows => rows.length);
    await page.click('[data-reminder-save]');
    await page.waitForFunction(() => {
      const text = document.querySelector('#error-dialog .error-dialog-text');
      return text !== null && text.textContent === 'Add a title for the reminder.';
    }, {timeout: 10000});
    await page.keyboard.press('Escape');
    await page.waitForSelector('#error-dialog', {hidden: true});
    assert.equal(await page.evaluate(() => document.activeElement.id), 'reminder-title', 'The title field takes the focus');
    assert.equal(await page.$$eval('[data-reminder-id]', rows => rows.length), remindersBefore, 'Nothing is added without a title');
    await page.type('#reminder-title', 'Call Henry');
    await page.type('#reminder-details', 'About the trip');
    await page.click('[data-reminder-save]');
    // The new row appears (from the store) and then the form clears.
    await page.waitForFunction(() => [...document.querySelectorAll('[data-reminder-id]')].some(row => row.textContent.includes('Call Henry'))
      && document.getElementById('reminder-title').value === '', {timeout: 10000});
    await page.click('[data-reminder-new]');
    page.off('pageerror', recordReminderError);
    assert.deepEqual(reminderErrors, [], 'Adding a reminder must not raise page errors');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('reminder-modal').style.display === 'none', {timeout: 10000});
    stage = 'opening a namespace when there is only this one';
    // With no other namespace, Open/Switch namespace means creating one: it opens the new
    // vault wizard (Create Vault), not a picker with nothing to pick. The list is trimmed in
    // the page to this namespace alone.
    await page.evaluate(async () => {
      const originalFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        if (new URL(response.url).pathname !== '/api2/auth/namespaces') return response;
        window.fetch = originalFetch;
        const catalog = await response.json();
        catalog.namespaces = catalog.namespaces.filter(entry => entry.is_current === true);
        return new Response(JSON.stringify(catalog), {status: 200, headers: {'Content-Type': 'application/json'}});
      };
      const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
      await CommandPalette.openOpenNamespace();
    });
    await page.waitForSelector('#new-vault-wizard .wizard-next', {visible: true, timeout: 10000});
    assert.equal(await page.$('#open-namespace-modal[style*="display: block"]'), null, 'Open/Switch namespace with only this namespace must not open the picker');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('new-vault-wizard').style.display !== 'block', {timeout: 10000});
    stage = 'changing the password when none is set';
    // With no password, Change password means adding one: it opens Add password,
    // never the Change dialog with a "use Add Password first" error.
    await page.evaluate(async () => {
      const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
      await CommandPalette.openChangePassword();
    });
    await page.waitForSelector('#add-password-modal #new-password', {visible: true, timeout: 10000});
    assert.equal(await page.$('#change-password-modal[style*="display: block"]'), null, 'Change password with no password set must not open the Change dialog');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('add-password-modal').style.display !== 'block', {timeout: 10000});
    stage = 'creating encrypted workspace password';
    // Setting a password ends the passwordless session, and the app's session check then
    // takes its page to the lock screen at a moment no step can predict: once, it did so
    // while this request was still answering and cut it off (Firefox, Windows CI, 0.24.2).
    // So the tab leaves the app for one of the workspace's static files (same address,
    // cookies and tab identity, no app code), sets the password there, and comes back.
    await page.goto(new URL('/static/css/main.css', origin).href, {waitUntil: 'domcontentloaded', timeout: 30000});
    await page.evaluate(async value => {
      const tabId = sessionStorage.getItem('metalist_tab_id');
      if (!tabId) throw new Error('The app did not leave its tab identity behind');
      const response = await fetch('/api2/auth/settings/password/create', {
        method: 'POST', headers: {'X-Metalist-Tab-Id': tabId, 'Content-Type': 'application/json'},
        body: JSON.stringify({password: value, keeps_window_logged_in: false}),
      });
      if (!response.ok) throw new Error(`Password setup failed: ${response.status}`);
    }, password);
    await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 30000});
    for (removeStoredIdentity of [false, true]) {
      stage = `reloading encrypted login (removeStoredIdentity=${removeStoredIdentity})`;
      await page.reload({waitUntil: 'domcontentloaded', timeout: 30000});
      await assertLoginScreenUsesFullWidth(page, 'login screen as it opens');
      stage = `waiting for login form (removeStoredIdentity=${removeStoredIdentity})`;
      await page.waitForSelector('#login-panel[data-revealed="true"] #login-password', {visible: true, timeout: 30000});
      await assertLoginScreenUsesFullWidth(page, 'login screen with its panel shown');
      if (!removeStoredIdentity) {
        // The tab that opens another namespace shows the login screen's logo exactly
        // where that namespace's login screen puts it, so its arrival only fades the
        // panel in (namespace-loading-page.js); the "Starting" line waits a second.
        stage = 'opening the namespace-opening tab';
        const popupOpened = new Promise(resolve => page.once('popup', resolve));
        await page.evaluate(async () => {
          const {renderNamespaceLoadingTab} = await import('/static/js/modules/modals/namespace-loading-page.js');
          renderNamespaceLoadingTab(window.open('about:blank', '_blank'), 'other');
        });
        const openingTab = await popupOpened;
        try {
          await openingTab.setViewport(page.viewport());
          const logoBox = selector => {
            const box = document.querySelector(selector).getBoundingClientRect();
            return [box.x, box.y, box.width, box.height];
          };
          const loginLogo = await page.evaluate(logoBox, '#login-logo');
          const openingLogo = await openingTab.evaluate(logoBox, '.login-logo');
          assert.deepEqual(openingLogo, loginLogo, 'The namespace-opening tab must show the logo where the login screen does');
          await assertLoginScreenUsesFullWidth(openingTab, 'namespace-opening tab');
          const note = await openingTab.evaluate(() => {
            const element = document.querySelector('.login-opening-note');
            const [fade] = element.getAnimations();
            return {text: element.textContent, delay: getComputedStyle(element).animationDelay,
              early: fade.currentTime < 1000, opacity: getComputedStyle(element).opacity};
          });
          assert.equal(note.text, 'Starting other…');
          assert.equal(note.delay, '1s');
          if (note.early) assert.equal(note.opacity, '0', 'The Starting line must wait before fading in');
          await openingTab.waitForFunction(
            () => getComputedStyle(document.querySelector('.login-opening-note')).opacity === '1', {timeout: 5000});
        } finally {
          await openingTab.close();
        }
        stage = 'opening the Session locked page';
        const lockedPage = await context.newPage();
        try {
          await lockedPage.goto(new URL('/locked', origin).href, {waitUntil: 'domcontentloaded', timeout: 30000});
          await assertLoginScreenUsesFullWidth(lockedPage, 'Session locked page');
        } finally {
          await lockedPage.close();
        }
        await checkNamespaceSwitchStaysInTab(context, page);
      }
      stage = `preparing login identity (removeStoredIdentity=${removeStoredIdentity})`;
      const identity = await page.evaluate(shouldRemove => {
        const tabId = sessionStorage.getItem('metalist_tab_id');
        if (!tabId) throw new Error('Login page did not initialize its tab identity');
        if (shouldRemove) {
          const originalFetch = globalThis.fetch;
          globalThis.fetch = async (...args) => {
            const response = await originalFetch(...args);
            if (new URL(response.url).pathname === '/api2/auth/login' && response.ok) {
              sessionStorage.removeItem('metalist_tab_id');
              globalThis.fetch = originalFetch;
            }
            return response;
          };
        }
        return tabId;
      }, removeStoredIdentity);
      errors.length = 0;
      stage = `submitting login (removeStoredIdentity=${removeStoredIdentity})`;
      await page.type('#login-password', password);
      await page.click('#login-form button[type="submit"]');
      stage = `waiting for workspace readiness (removeStoredIdentity=${removeStoredIdentity})`;
      await page.waitForSelector('[data-app-ready="true"]', {timeout: 30000});
      // The login screen stays over the notes until its progress bar has filled, then
      // fades (docs/ui/login-screen.md, After login), and while opaque it takes the clicks:
      // a person sees nothing to click until it has gone, so neither does this check. The
      // 0.25.0 Linux run clicked the remove-password checkbox through it (2026-10-28).
      stage = `waiting for the login screen to go (removeStoredIdentity=${removeStoredIdentity})`;
      await page.waitForFunction(() => getComputedStyle(document.getElementById('login-page')).display === 'none', {timeout: 30000});
      stage = `checking authenticated identity (removeStoredIdentity=${removeStoredIdentity})`;
      const state = await page.evaluate(async () => {
        const {getRequiredTabId} = await import('/static/js/modules/session-auth.js');
        return {active: getRequiredTabId(), stored: sessionStorage.getItem('metalist_tab_id')};
      });
      assert.equal(state.active, identity, 'Login must preserve the authenticated tab identity');
      assert.equal(state.stored, removeStoredIdentity ? null : identity);
      assert.deepEqual(errors, [], 'Encrypted login must finish without JavaScript or transport failures');
      assert(await page.$eval('#main-app', element => element.getBoundingClientRect().height > 0));
      await assertAppKeepsScrollbarStrip(page, 'app after login');
      diagnostics.push({origin, encryptedLogin: true, removeStoredIdentity, passed: true});
      if (removeStoredIdentity) {
        // Remove the password through the real dialog, with the race forced: the
        // removal reaches the server (which ends every session), then its answer
        // is held back while the page runs its background requests, which are
        // answered "not logged in". The page must still reload into the app, not
        // Session locked (Auth.runPasswordChange; seen on the 0.14.0 release run).
        stage = 'removing the password through the dialog during background requests';
        await page.evaluate(() => {
          const originalFetch = window.fetch;
          // Held back until the suite lets it go (releaseRemovalAnswer); removalAnswerHeld says it is.
          const released = new Promise(resolve => { window.releaseRemovalAnswer = resolve; });
          window.fetch = async (...args) => {
            const response = await originalFetch(...args);
            const url = typeof args[0] === 'string' ? args[0] : args[0].url;
            if (!url.includes('/settings/password/remove')) return response;
            window.fetch = originalFetch;
            const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
            if (!mode.userActivity) mode.setUserActivity(true);
            document.dispatchEvent(new Event('visibilitychange'));
            window.removalAnswerHeld = true;
            await released;
            return response;
          };
        });
        await page.evaluate(async () => {
          const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
          await CommandPalette.openRemovePassword();
        });
        await page.waitForSelector('#remove-password-modal #current-password', {visible: true, timeout: 30000});
        await page.type('#remove-password-modal #current-password', password);
        await page.click('#remove-password-modal #confirm-remove');
        await page.waitForSelector('#remove-password-modal [data-password-submit]:not([disabled])', {timeout: 30000});
        const reload = page.waitForNavigation({waitUntil: 'domcontentloaded', timeout: 60000});
        await page.click('#remove-password-modal [data-password-submit]');
        await page.waitForFunction(() => window.removalAnswerHeld === true, {timeout: 30000});
        await holdFor(REMOVAL_ANSWER_HELD_MS, 'a slow server answer: the removal\'s answer held back while the page runs its background requests');
        await page.evaluate(() => window.releaseRemovalAnswer());
        await reload;
        stage = 'confirming the page reloaded into the passwordless app';
        assert.equal(new URL(page.url()).pathname, '/', 'A password change must not end on Session locked');
        await page.waitForSelector('[data-app-ready="true"]', {timeout: 30000});
      } else {
        stage = `logging out (removeStoredIdentity=${removeStoredIdentity})`;
        // Sign Out for this device, without its dialog (Auth.logout went with multi-view editing).
        await page.evaluate(async () => {
          const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
          await CommandPalette.logOutNow({everyDevice: false});
        });
        stage = `waiting for logout form (removeStoredIdentity=${removeStoredIdentity})`;
        await page.waitForSelector('#login-panel[data-revealed="true"] #login-password', {visible: true, timeout: 30000});
        await assertLoginScreenUsesFullWidth(page, 'login screen after logging out');
      }
    }
  } catch (error) { // shockharness: ignore[EXC001] reason="the page's state and a screenshot are recorded for the report, then the error is rethrown unchanged"
    const [pageStateOutcome] = await Promise.allSettled([page.evaluate(() => ({
      // The page may have failed before it had a body, or before it was ready.
      appReady: (() => {
        if (document.body === null || !('appReady' in document.body.dataset)) return null;
        return document.body.dataset.appReady;
      })(),
      bodyLoading: (() => {
        if (document.body === null) return null;
        return document.body.classList.contains('loading');
      })(),
      loginVisible: document.querySelector('#login-password')?.getBoundingClientRect().height > 0,
      mainVisible: document.querySelector('#main-app')?.getBoundingClientRect().height > 0,
      storedIdentity: sessionStorage.getItem('metalist_tab_id'),
    }))]);
    const pageState = pageStateOutcome.status === 'fulfilled'
      ? pageStateOutcome.value
      : {diagnosticError: pageStateOutcome.reason.message};
    diagnostics.push({
      origin,
      encryptedLogin: true,
      removeStoredIdentity,
      stage,
      pageState,
      errors,
      failure: error.message,
    });
    await keepFailurePicture(page, 'failure-encrypted-login.png');
    throw error;
  } finally {
    await page.close();
  }
}

try {
  for (let coldRun = 0; coldRun < coldRuns; coldRun += 1) {
    const context = await browser.createBrowserContext();
    try {
      const outcomes = await Promise.allSettled(origins.map(origin => checkPage(context, origin, coldRun)));
      for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
    } finally {
      console.log(`${browserName} cold run ${coldRun + 1}: closing its browser context`);
      await context.close();
    }
  }
  if (validateEncryptedLogin) {
    const loginContext = await browser.createBrowserContext();
    try {
      await checkEncryptedLogin(loginContext, origins[0]);
    } finally {
      await loginContext.close();
    }
  }
  console.log(`PASS ${browserName}: two installed namespaces, ${coldRuns} cold sessions, and ${reloads} uncached loads each`);
  if (validateEncryptedLogin) {
    console.log(`PASS ${browserName}: encrypted login, hydration, logout, and storage loss during login`);
  }
} finally {
  await writeFile(join(outputDirectory, 'startup-results.json'), JSON.stringify({browserName, version, diagnostics}, null, 2));
  await browser.close();
}
