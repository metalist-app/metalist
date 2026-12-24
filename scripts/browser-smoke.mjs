/** Real-browser smoke runner and shared single-suite executor. Every suite owns a fresh server and temp namespace. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import puppeteer from 'puppeteer';

import {installRequestMonitor} from './browser-app-idle.mjs';
import {joinedPlaces} from './browser-joined-scripts.mjs';
import {runCoreSuite} from './browser-core-suite.mjs';
import {cpuSlowdownFor, slowEveryPage} from './browser-cpu-slowdown.mjs';
import {assertInstalledDriverIsPinned} from './browser-driver-pin.mjs';
import {serverReadiness} from './browser-server-readiness.mjs';
import {assertNoLoopStalls} from './browser-loop-stalls.mjs';
import {SCALE_IMPORT_FILE_COUNT, SCALE_NOTE_COUNT, prepareScaleVault} from './browser-scale-regressions.mjs';
import {FOCUSED_SUITES, SCALE_SUITE} from './browser-suite-names.mjs';
import {SHARED_AI_CHAT_SCRIPT_PATH, SHARED_AI_CHAT_SUITE, SUITE_REGISTRY} from './browser-suite-registry.mjs';
import {prepareUpdateFixture} from './browser-update-regressions.mjs';
import {pollUntil} from './browser-waits.mjs';
import {portsForRun} from './free-ports.mjs';
import {closeBrowser, installedBrowserExecutable} from './installed-browser.mjs';
import {makeRunFolder, removeRunFolder, stopAndWait, sweepStaleRunFolders} from './run-folders.mjs';
import {stopChildrenOnExitSignals} from './stop-children-on-exit.mjs';

const BROWSER_LAUNCH_TIMEOUT_MS = 120_000;
const READINESS_WITHIN_MS = 30_000;
const SCALE_READINESS_WITHIN_MS = 120_000;
const SERVER_STOP_GRACE_MS = 5000;
const RUN_FOLDER_PREFIX = 'metalist-browser-';
const OUTSIDE_TURN_MARK = 'TAB-CHANGE-OUTSIDE-TURN ';
const FIREFOX_CLASSIC_SCROLLBARS = Object.freeze({'ui.useOverlayScrollbars': 0, 'widget.gtk.overlay-scrollbars.enabled': false});

function tabChangesOutsideTurns(diagnostics) {
  const said = diagnostics.filter(line => line.includes(OUTSIDE_TURN_MARK))
    .map(line => line.slice(line.indexOf(OUTSIDE_TURN_MARK) + OUTSIDE_TURN_MARK.length));
  return [...new Set(said)];
}

export async function launchSmokeBrowser(browserName, processEnv) {
  assert(['chrome', 'firefox'].includes(browserName), 'BROWSER_TEST_BROWSER must be chrome or firefox');
  const browserDriver = processEnv.BROWSER_TEST_DRIVER_MODULE
    ? (await import(processEnv.BROWSER_TEST_DRIVER_MODULE)).default
    : puppeteer;
  return browserDriver.launch({
    headless: true,
    browser: browserName,
    executablePath: installedBrowserExecutable(browserName, processEnv),
    timeout: BROWSER_LAUNCH_TIMEOUT_MS,
    extraPrefsFirefox: FIREFOX_CLASSIC_SCROLLBARS,
  });
}

function cleanServerEnv(directory, port, httpsPort, loopStallLog, processEnv) {
  const env = {...processEnv};
  for (const key of Object.keys(env)) {
    if (key.startsWith('METALIST_') || key === 'TEST_MODE') delete env[key];
  }
  env.METALIST_DATA_DIRECTORY = directory;
  env.METALIST_ENVIRONMENT = 'production';
  env.METALIST_PORT = String(port);
  env.METALIST_HTTPS_PORT = String(httpsPort);
  env.API_PREFIX = '/api2';
  env.V1_API_PREFIX = '/api';
  env.METALIST_LOOP_STALL_LOG = loopStallLog;
  return env;
}

async function checkHttpReadiness(origin) {
  let response = null;
  try { response = await fetch(`${origin}/api2/auth/status`, {headers: {'X-Metalist-Tab-Id': 'smoke-readiness'}}); }
  catch (error) { if (!(error instanceof TypeError)) throw error; if (error.cause?.code !== 'ECONNREFUSED') throw error; }
  if (response === null) return false;
  if (response.ok) return true;
  throw new Error(`Readiness failed: ${response.status} ${await response.text()}`);
}

export async function runSingleSuiteWithBrowser({
  suite,
  browserName,
  browser,
  ports,
  useBrowserContext,
  processEnv,
  activeServers,
  throwOnFailure,
}) {
  const directory = await makeRunFolder(RUN_FOLDER_PREFIX);
  const {http: port, https: httpsPort} = ports;
  const origin = `http://127.0.0.1:${port}`;
  const loopStallLog = join(directory, 'loop-stalls.jsonl');
  const env = cleanServerEnv(directory, port, httpsPort, loopStallLog, processEnv);
  const python = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';
  const isScaleSuite = suite === SCALE_SUITE;
  let scaleRootCount = 0;
  if (isScaleSuite) {
    scaleRootCount = prepareScaleVault({python: resolve(python), directory, env, noteCount: SCALE_NOTE_COUNT, fileCount: SCALE_IMPORT_FILE_COUNT});
  }
  if (suite === SHARED_AI_CHAT_SUITE) {
    env.METALIST_SCRIPTED_AI = resolve(SHARED_AI_CHAT_SCRIPT_PATH);
  }

  let logs = '';
  let isReady;
  function startServer() {
    const child = spawn(resolve(python), ['serve_namespace.py', '--namespace', 'default', '--port', String(port)], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', chunk => { logs += chunk; });
    child.stderr.on('data', chunk => { logs += chunk; });
    isReady = serverReadiness(child, () => logs, () => checkHttpReadiness(origin));
    if (activeServers !== null) {
      activeServers.add(child);
      child.once('exit', () => activeServers.delete(child));
    }
    return child;
  }

  const servers = [startServer()];
  if (activeServers === null) stopChildrenOnExitSignals(servers);
  const browserDiagnostics = [];

  async function waitUntilServerReady() {
    return pollUntil(isReady, ready => ready, isScaleSuite ? SCALE_READINESS_WITHIN_MS : READINESS_WITHIN_MS);
  }

  async function restartServer() {
    await stopAndWait(servers[0], SERVER_STOP_GRACE_MS);
    servers[0] = startServer();
    assert(await waitUntilServerReady(), 'Server did not become ready after its restart');
  }

  let context = null;
  let page = null;
  let succeeded = false;
  let onBrowserDisconnected = null;
  let onTargetDestroyed = null;
  let onTargetCreated = null;
  try {
    assert(await waitUntilServerReady(), 'Server did not become ready');
    const inModules = await joinedPlaces(origin);
    if (useBrowserContext) {
      context = await browser.createBrowserContext();
      page = await context.newPage();
    } else {
      page = await browser.newPage();
    }
    await slowEveryPage(browser, page, cpuSlowdownFor(processEnv, browserName, suite));
    await installRequestMonitor(page);
    await page.evaluateOnNewDocument(() => {
      const pageConsoleError = console.error.bind(console);
      const asText = value => (value instanceof Error ? `${value.name}: ${value.message}\n${value.stack}` : value);
      console.error = (...values) => pageConsoleError(...values.map(asText));
    });
    page.on('console', message => browserDiagnostics.push(`${new Date().toISOString()} ${message.type()} ${inModules(message.text())}`));
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) browserDiagnostics.push(`${new Date().toISOString()} navigate ${frame.url()}`);
    });
    page.on('requestfailed', request => browserDiagnostics.push(`${new Date().toISOString()} failed ${request.url()} ${request.failure()?.errorText}`));
    const lifecycle = message => browserDiagnostics.push(`${new Date().toISOString()} LIFECYCLE ${message}`);
    page.on('error', error => lifecycle(`page crashed: ${error.message}`));
    page.on('close', () => lifecycle('page closed'));
    page.on('framedetached', frame => lifecycle(`frame detached ${frame.url()} main=${frame === page.mainFrame()}`));
    onBrowserDisconnected = () => lifecycle('browser disconnected');
    onTargetDestroyed = target => lifecycle(`target destroyed ${target.type()} ${target.url()}`);
    onTargetCreated = target => lifecycle(`target created ${target.type()} ${target.url()}`);
    browser.on('disconnected', onBrowserDisconnected);
    browser.on('targetdestroyed', onTargetDestroyed);
    browser.on('targetcreated', onTargetCreated);

    const updateFixture = await prepareUpdateFixture(page);
    if (FOCUSED_SUITES.includes(suite) || isScaleSuite) {
      updateFixture.outage = true;
      updateFixture.releaseInitial();
    }
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.error('BROWSER ERROR', inModules(String(error.stack))); });
    const pageFailure = new Promise((_resolve, reject) => page.on('pageerror', reject));
    await page.goto(origin);
    await Promise.race([page.waitForSelector('[data-app-ready="true"]', {timeout: 30000}), pageFailure]);
    await page.evaluate(async () => {
      const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
      await CommandPalette.applyPreference('pref.backup_reminder', 'off');
      await CommandPalette.applyPreference('pref.password_audit_reminder', 'off');
    });

    const entry = suite === undefined ? undefined : SUITE_REGISTRY[suite];
    if (entry !== undefined) {
      const outcome = await entry.run({page, browser, browserName, origin, restartServer, scaleRootCount});
      const isSkipped = outcome !== undefined && typeof outcome === 'object' && outcome.skipped === true;
      if (!isSkipped && entry.expectPageErrors !== true) assert.deepEqual(errors, []);
      if (!isSkipped) {
        const label = typeof outcome === 'string' ? outcome : entry.label;
        console.log(`PASS ${label} in ${await browser.version()}`);
      }
    } else {
      assert(suite === undefined || suite === 'core', 'Unknown BROWSER_TEST_SUITE');
      const runsSuitesInline = suite === undefined;
      await runCoreSuite({
        page,
        browser,
        directory,
        origin,
        getLogs: () => logs,
        errors,
        pageFailure,
        updateFixture,
        runsSuitesInline,
      });
    }

    await assertNoLoopStalls(loopStallLog);
    if (browserName === 'chrome') {
      assert.deepEqual(tabChangesOutsideTurns(browserDiagnostics), [], 'the page changed its tabs only in a command or a background turn (docs/ui/command-gate.md)');
    }
    succeeded = true;
    return {passed: true, directory};
  } catch (error) { // shockharness: ignore[EXC001] reason="the server and browser logs of the failed run are written, then reported or rethrown unchanged"
    await writeFile(join(directory, 'server.log'), logs);
    await writeFile(join(directory, 'browser.log'), browserDiagnostics.join('\n'));
    console.error(`Browser smoke failed; its folder is kept: ${directory}`);
    if (throwOnFailure) throw error;
    console.error(error);
    return {passed: false, directory};
  } finally {
    if (onBrowserDisconnected !== null) browser.off('disconnected', onBrowserDisconnected);
    if (onTargetDestroyed !== null) browser.off('targetdestroyed', onTargetDestroyed);
    if (onTargetCreated !== null) browser.off('targetcreated', onTargetCreated);
    if (context !== null && browser.connected) await context.close();
    else if (page !== null && !page.isClosed() && browser.connected) await page.close();
    await stopAndWait(servers[0], SERVER_STOP_GRACE_MS);
    if (succeeded) await removeRunFolder(directory, RUN_FOLDER_PREFIX);
  }
}

async function runCli() {
  assertInstalledDriverIsPinned();
  await sweepStaleRunFolders(RUN_FOLDER_PREFIX, Date.now());
  const ports = await portsForRun(process.env);
  const browserName = process.env.BROWSER_TEST_BROWSER;
  const browser = await launchSmokeBrowser(browserName, process.env);
  try {
    await runSingleSuiteWithBrowser({
      suite: process.env.BROWSER_TEST_SUITE,
      browserName,
      browser,
      ports,
      useBrowserContext: false,
      processEnv: process.env,
      activeServers: null,
      throwOnFailure: true,
    });
  } finally {
    await closeBrowser(browser);
  }
}

if (process.argv[1] !== undefined && relative(process.argv[1], fileURLToPath(import.meta.url)) === '') {
  await runCli();
}
