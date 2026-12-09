// Persistent browser worker process used by run-browser-suites.mjs: reuses one warm Chrome/Firefox
// process across non-isolated suites, isolating each suite in a fresh BrowserContext + server + temp folder.
import {createWriteStream} from 'node:fs';
import {constants} from 'node:os';
import {createInterface} from 'node:readline';

import {assertInstalledDriverIsPinned} from './browser-driver-pin.mjs';
import {launchSmokeBrowser, runSingleSuiteWithBrowser} from './browser-smoke.mjs';
import {closeBrowser} from './installed-browser.mjs';
import {stopAndWait, sweepStaleRunFolders} from './run-folders.mjs';

const RUN_FOLDER_PREFIX = 'metalist-browser-';
const MS_PER_SECOND = 1000;
const SECONDS_COLUMN_WIDTH = 6;
const FAILURE_TAIL_LINES = 25;
const SERVER_STOP_GRACE_MS = 5000;
const EXIT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const SIGNAL_EXIT_BASE = 128;

function stopWorkerChildrenOnExit(activeServers) {
  for (const signal of EXIT_SIGNALS) {
    process.once(signal, () => {
      for (const child of activeServers) {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
      process.exit(SIGNAL_EXIT_BASE + constants.signals[signal]);
    });
  }
}

function formatElapsed(fromMs) {
  return ((performance.now() - fromMs) / MS_PER_SECOND).toFixed(1).padStart(SECONDS_COLUMN_WIDTH);
}

function makeSuiteLogger(logStream, startedAt) {
  const tail = [];
  const append = text => {
    for (const rawLine of String(text).split('\n')) {
      if (rawLine === '') continue;
      const stamped = `[${formatElapsed(startedAt)}s] ${rawLine}`;
      logStream.write(`${stamped}\n`);
      tail.push(stamped);
      if (tail.length > FAILURE_TAIL_LINES) tail.shift();
    }
  };
  return {append, tail};
}

async function runAssignedSuite(job, browserName, browser, activeServers) {
  const logStream = createWriteStream(job.logPath);
  const startedAt = performance.now();
  const logger = makeSuiteLogger(logStream, startedAt);
  const previousLog = console.log;
  const previousError = console.error;
  console.log = (...args) => logger.append(args.map(String).join(' '));
  console.error = (...args) => logger.append(args.map(String).join(' '));
  let result;
  try {
    result = await runSingleSuiteWithBrowser({
      suite: job.suite,
      browserName,
      browser,
      ports: {http: job.http, https: job.https},
      useBrowserContext: true,
      processEnv: process.env,
      activeServers,
      throwOnFailure: false,
    });
  } finally {
    console.log = previousLog;
    console.error = previousError;
  }
  await new Promise(resolve => {
    logStream.once('close', resolve);
    logStream.end();
  });
  return {
    id: job.id,
    suite: job.suite,
    passed: result.passed,
    seconds: ((performance.now() - startedAt) / MS_PER_SECOND).toFixed(1),
    logPath: job.logPath,
    tail: logger.tail,
    browserConnected: browser.connected,
  };
}

async function main() {
  assertInstalledDriverIsPinned();
  const browserName = process.env.BROWSER_TEST_BROWSER;
  await sweepStaleRunFolders(RUN_FOLDER_PREFIX, Date.now());
  const activeServers = new Set();
  stopWorkerChildrenOnExit(activeServers);
  let browser = await launchSmokeBrowser(browserName, process.env);
  const input = createInterface({input: process.stdin, crlfDelay: Infinity});
  try {
    for await (const line of input) {
      if (line.trim() === '') continue;
      const job = JSON.parse(line);
      if (!browser.connected) browser = await launchSmokeBrowser(browserName, process.env);
      let outcome = await runAssignedSuite(job, browserName, browser, activeServers);
      // A warm browser process can crash on startup before a suite runs; relaunch once.
      if (!outcome.passed && !browser.connected) {
        browser = await launchSmokeBrowser(browserName, process.env);
        outcome = await runAssignedSuite(job, browserName, browser, activeServers);
      }
      process.stdout.write(`${JSON.stringify(outcome)}\n`);
    }
  } finally {
    await Promise.all([...activeServers].map(child => stopAndWait(child, SERVER_STOP_GRACE_MS)));
    if (browser !== null && browser.connected) await closeBrowser(browser);
  }
}

await main();
