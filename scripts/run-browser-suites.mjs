// Runs the whole browser smoke in parallel: `core` (the full smoke's own steps) and every
// focused suite once, several at a time. Each suite has its own server and temporary namespace
// on ports this runner picks for it (free-ports.mjs). Non-isolated single-page suites inside a
// worker slot share one warm browser process (browser-suite-worker.mjs) with an isolated
// BrowserContext per suite; isolated or multi-window suites spawn fresh processes.
//
//   node scripts/run-browser-suites.mjs --browser chrome --workers 6
//   node scripts/run-browser-suites.mjs --browser firefox --workers 2 --shard 3/10
//   node scripts/run-browser-suites.mjs --browser chrome --workers 2 --suites skin,phone
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {constants} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {parseArgs} from 'node:util';

import {FOCUSED_SUITES} from './browser-suite-names.mjs';
import {SUITE_REGISTRY} from './browser-suite-registry.mjs';
import {HTTP_PORT_VARIABLE, HTTPS_PORT_VARIABLE, pickPortPair} from './free-ports.mjs';
import {makeRunFolder, removeRunFolder, stopAndWait, sweepStaleRunFolders} from './run-folders.mjs';

const CORE = 'core';
const RUN_ALONE = ['input-target'];
const SLOWEST_FIRST = ['exit-edit-scroll', 'click-caret', 'ai-note-tags', CORE, 'sorted-tabs',
  'delete-warning', 'list-edges', 'editable-embeds'];
const RUN_TIMEOUT_MS = 30 * 60 * 1000;
const STOP_GRACE_MS = 10 * 1000;
const MS_PER_SECOND = 1000;
const FAILURE_TAIL_LINES = 25;
const BROWSERS = ['chrome', 'firefox'];
const SECONDS_COLUMN_WIDTH = 6;
const RUN_FOLDER_PREFIX = 'metalist-browser-suites-';
const EXIT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const SIGNAL_EXIT_BASE = 128;
const JSON_INDENT_SPACES = 2;

const {values: options} = parseArgs({
  options: {
    browser: {type: 'string'},
    workers: {type: 'string'},
    shard: {type: 'string'},
    suites: {type: 'string'},
    report: {type: 'string'},
  },
});
if (!BROWSERS.includes(options.browser)) throw new Error(`--browser must be one of ${BROWSERS.join(', ')}`);
if (options.workers === undefined || !/^[1-9][0-9]*$/.test(options.workers)) {
  throw new Error('--workers must be a positive whole number (6 suits an 8-core machine)');
}
const workerCount = Number(options.workers);
let shard = {index: 1, count: 1};
if (options.shard !== undefined) {
  const match = /^(?<index>[1-9][0-9]*)\/(?<count>[1-9][0-9]*)$/.exec(options.shard);
  if (match === null) throw new Error('--shard must be i/n, for example 3/10');
  shard = {index: Number(match.groups.index), count: Number(match.groups.count)};
  if (shard.index > shard.count) throw new Error('--shard i/n needs i no larger than n');
}

await sweepStaleRunFolders(RUN_FOLDER_PREFIX, Date.now());
const directory = await makeRunFolder(RUN_FOLDER_PREFIX);
const startedAt = performance.now();

function stopRunsOnExitSignals(running) {
  for (const signal of EXIT_SIGNALS) {
    process.once(signal, async () => {
      await Promise.all([...running].map(child => stopAndWait(child, STOP_GRACE_MS)));
      process.exit(SIGNAL_EXIT_BASE + constants.signals[signal]);
    });
  }
}

function seconds(fromMs) {
  return ((performance.now() - fromMs) / MS_PER_SECOND).toFixed(1);
}

const handedOutPorts = new Set();

function isIsolatedSuite(suite) {
  if (suite === CORE) return true;
  if (process.env.BROWSER_TEST_CPU_SLOWDOWN !== undefined && process.env.BROWSER_TEST_CPU_SLOWDOWN !== '') return true;
  const entry = SUITE_REGISTRY[suite];
  return entry === undefined || entry.isolated === true;
}

async function runIsolatedSuite(suite, running) {
  const logPath = join(directory, `${suite}.log`);
  const ports = await pickPortPair(handedOutPorts);
  const log = createWriteStream(logPath);
  const runStartedAt = performance.now();
  const env = {
    ...process.env,
    BROWSER_TEST_BROWSER: options.browser,
    BROWSER_TEST_SUITE: suite,
    [HTTP_PORT_VARIABLE]: String(ports.http),
    [HTTPS_PORT_VARIABLE]: String(ports.https),
  };
  const child = spawn(process.execPath, ['scripts/browser-smoke.mjs'], {env, stdio: ['ignore', 'pipe', 'pipe']});
  running.add(child);
  child.once('exit', () => running.delete(child));
  const tail = [];
  let pending = '';
  const write = chunk => {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      const stamped = `[${seconds(runStartedAt).padStart(SECONDS_COLUMN_WIDTH)}s] ${line}`;
      log.write(`${stamped}\n`);
      tail.push(stamped);
      if (tail.length > FAILURE_TAIL_LINES) tail.shift();
    }
  };
  child.stdout.on('data', write);
  child.stderr.on('data', write);
  const timer = setTimeout(() => {
    child.kill('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, STOP_GRACE_MS).unref();
  }, RUN_TIMEOUT_MS);
  return new Promise(resolve => child.on('close', (code, signal) => {
    clearTimeout(timer);
    if (pending !== '') write('\n');
    const outcome = {
      suite,
      browser: options.browser,
      isolated: true,
      passed: code === 0,
      code,
      signal,
      seconds: seconds(runStartedAt),
      logPath,
      tail,
    };
    log.once('close', () => resolve(outcome));
    log.end();
  }));
}

function startWarmWorker(running) {
  const env = {...process.env, BROWSER_TEST_BROWSER: options.browser};
  const child = spawn(process.execPath, ['scripts/browser-suite-worker.mjs'], {env, stdio: ['pipe', 'pipe', 'pipe']});
  running.add(child);
  child.once('exit', () => running.delete(child));
  const pending = new Map();
  const stderrLines = [];
  child.stderr.on('data', chunk => {
    for (const line of String(chunk).split('\n')) {
      if (line === '') continue;
      stderrLines.push(line);
      if (stderrLines.length > FAILURE_TAIL_LINES) stderrLines.shift();
    }
  });
  const reader = createInterface({input: child.stdout, crlfDelay: Infinity});
  reader.on('line', line => {
    if (line.trim() === '') return;
    const message = JSON.parse(line);
    const entry = pending.get(message.id);
    if (entry !== undefined) {
      pending.delete(message.id);
      entry.settle(message);
    }
  });
  child.on('close', (code, signal) => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      entry.settle({
        id,
        passed: false,
        code,
        signal,
        seconds: seconds(entry.started),
        browserConnected: false,
        tail: [...stderrLines],
      });
    }
  });
  return {
    child,
    isAlive: () => child.exitCode === null && child.signalCode === null && !child.stdin.destroyed,
    runJob(job) {
      return new Promise(resolve => {
        const started = performance.now();
        const timer = setTimeout(() => {
          pending.delete(job.id);
          child.kill('SIGTERM');
          setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          }, STOP_GRACE_MS).unref();
          resolve({
            id: job.id,
            suite: job.suite,
            browser: options.browser,
            isolated: false,
            passed: false,
            code: null,
            signal: 'SIGTERM',
            seconds: seconds(started),
            logPath: job.logPath,
            tail: [...stderrLines, 'Timed out waiting for warm worker'],
            browserConnected: false,
          });
        }, RUN_TIMEOUT_MS);
        pending.set(job.id, {
          started,
          settle: outcome => {
            clearTimeout(timer);
            resolve({
              suite: job.suite,
              browser: options.browser,
              isolated: false,
              passed: outcome.passed,
              code: outcome.passed ? 0 : 1,
              signal: outcome.signal === undefined ? null : outcome.signal,
              seconds: outcome.seconds,
              logPath: job.logPath,
              tail: outcome.tail,
              browserConnected: outcome.browserConnected,
            });
          },
        });
        child.stdin.write(`${JSON.stringify(job)}\n`);
      });
    },
    async close() {
      if (!child.stdin.destroyed) child.stdin.end();
      await stopAndWait(child, STOP_GRACE_MS);
    },
  };
}

// Runs the suites `workers` at a time, reusing one warm browser per worker slot across non-isolated suites.
async function runAll(suites, workers, running) {
  const waiting = [...suites];
  const finished = [];
  let nextJobId = 1;
  const worker = async () => {
    let warmWorker = null;
    try {
      while (waiting.length > 0) {
        const suite = waiting.shift();
        let result;
        if (isIsolatedSuite(suite)) {
          result = await runIsolatedSuite(suite, running);
        } else {
          if (warmWorker === null || !warmWorker.isAlive()) {
            if (warmWorker !== null) await warmWorker.close();
            warmWorker = startWarmWorker(running);
          }
          const ports = await pickPortPair(handedOutPorts);
          const logPath = join(directory, `${suite}.log`);
          const id = nextJobId;
          nextJobId += 1;
          result = await warmWorker.runJob({id, suite, http: ports.http, https: ports.https, logPath});
          if (result.browserConnected === false) {
            await warmWorker.close();
            warmWorker = null;
          }
        }
        finished.push(result);
        console.log(`${result.passed ? 'PASS' : 'FAIL'} ${result.suite} in ${result.seconds}s (${finished.length}/${suites.length})`);
      }
    } finally {
      if (warmWorker !== null) await warmWorker.close();
    }
  };
  await Promise.all(Array.from({length: workers}, worker));
  return finished;
}

const knownSuites = [CORE, ...FOCUSED_SUITES];
let allSuites = knownSuites;
if (options.suites !== undefined) {
  allSuites = options.suites.split(',').filter(suite => suite !== '');
  const unknown = allSuites.filter(suite => !knownSuites.includes(suite));
  if (allSuites.length === 0 || unknown.length > 0) throw new Error(`--suites names no suite or an unknown one: ${options.suites}`);
}
for (const suite of [...SLOWEST_FIRST, ...RUN_ALONE]) {
  if (!knownSuites.includes(suite)) throw new Error(`SLOWEST_FIRST or RUN_ALONE names an unknown suite: ${suite}`);
}
const inShard = (_suite, position) => position % shard.count === shard.index - 1;
const ordered = [...SLOWEST_FIRST.filter(suite => allSuites.includes(suite)), ...allSuites.filter(suite => !SLOWEST_FIRST.includes(suite))];
const shardSuites = ordered.filter(inShard);
const parallelSuites = shardSuites.filter(suite => !RUN_ALONE.includes(suite));
const aloneSuites = shardSuites.filter(suite => RUN_ALONE.includes(suite));
let aloneNote = '';
if (aloneSuites.length > 0) aloneNote = ` and then ${aloneSuites.join(', ')} alone`;
console.log(`Running ${shardSuites.length} of ${allSuites.length} browser runs (slice ${shard.index}/${shard.count}) `
  + `in ${options.browser}, ${workerCount} at a time${aloneNote}; logs in ${directory}`);
const runningSuites = new Set();
stopRunsOnExitSignals(runningSuites);
const results = [...await runAll(parallelSuites, workerCount, runningSuites), ...await runAll(aloneSuites, 1, runningSuites)];

const failed = results.filter(result => !result.passed);
const summary = results
  .sort((first, second) => Number(second.seconds) - Number(first.seconds))
  .map(result => `${result.passed ? 'PASS' : 'FAIL'} ${result.suite} ${result.seconds}s`)
  .join('\n');
await writeFile(join(directory, 'summary.txt'), `${summary}\n`);

async function writeSuiteReport(reportPath, report) {
  await writeFile(reportPath, `${JSON.stringify(report, null, JSON_INDENT_SPACES)}\n`);
}

const report = {
  platform: process.platform,
  browser: options.browser,
  shard: `${shard.index}/${shard.count}`,
  durationSeconds: Number(seconds(startedAt)),
  total: results.length,
  passed: results.length - failed.length,
  failed: failed.length,
  results: results.map(({suite, browser, isolated, passed, seconds: elapsed, logPath}) => ({
    suite,
    browser,
    isolated,
    passed,
    seconds: Number(elapsed),
    logPath: passed ? null : logPath,
  })),
};
if (options.report !== undefined && options.report !== '') {
  await writeSuiteReport(options.report, report);
} else if (process.env.BROWSER_SUITE_REPORT_PATH !== undefined && process.env.BROWSER_SUITE_REPORT_PATH !== '') {
  await writeSuiteReport(process.env.BROWSER_SUITE_REPORT_PATH, report);
}

console.log(`\nAll runs finished in ${seconds(startedAt)}s; slowest first:\n${summary}`);
for (const result of failed) {
  console.log(`\nFAILED ${result.suite} (exit code ${result.code}, signal ${result.signal}), log: ${result.logPath}\n${result.tail.join('\n')}`);
}
if (failed.length > 0) {
  console.log(`\n${failed.length} of ${results.length} runs failed; logs kept in ${directory}`);
  process.exitCode = 1;
} else {
  await removeRunFolder(directory, RUN_FOLDER_PREFIX);
}
