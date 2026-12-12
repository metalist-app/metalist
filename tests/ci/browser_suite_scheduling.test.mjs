import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {FOCUSED_SUITES} from '../../scripts/browser-suite-names.mjs';
import {runPlan, slicePlan} from '../../scripts/browser-suite-scheduling.mjs';

const known = ['core', ...FOCUSED_SUITES];
const one = {index: 1, count: 1};

test('advisory scores only reorder selected parallel suites, with stable ties and a cold start', () => {
  const selected = ['skin', 'phone', 'core', 'input-target', 'leaving', 'connection-drop'];
  const scores = new Map([['input-target', 100], ['unknown', 200], ['sorted-tabs', 99],
    ['leaving', 5], ['phone', 5], ['connection-drop', 10]]);
  assert.deepEqual(slicePlan(known, selected, one, new Map()), {
    parallel: ['core', 'skin', 'phone', 'leaving', 'connection-drop'], alone: ['input-target'],
  });
  assert.deepEqual(slicePlan(known, selected, one, scores), {
    parallel: ['connection-drop', 'phone', 'leaving', 'core', 'skin'], alone: ['input-target'],
  });
});

test('even different history on every machine leaves all ten slice memberships intact', () => {
  const executed = [];
  for (let index = 1; index <= 10; index++) {
    const shard = {index, count: 10};
    const scores = new Map(known.map((suite, position) => [suite, (position * index) % 17]));
    const baseline = slicePlan(known, known, shard, new Map());
    const next = slicePlan(known, known, shard, scores);
    assert.deepEqual(next.alone, baseline.alone);
    assert.deepEqual([...next.parallel].sort(), baseline.parallel.sort());
    executed.push(...next.parallel, ...next.alone);
  }
  assert.deepEqual(executed.sort(), [...known].sort());
});

test('branch failure drains the other worker, closes both and never starts queued or solo suites', async () => {
  const started = [];
  const closed = [];
  const held = Promise.withResolvers();
  const createSlot = () => {
    const slot = {
      async run(suite) {
        started.push(suite);
        if (suite === 'phone') await held.promise;
        return {suite, passed: suite !== 'skin'};
      },
      async close() { closed.push(slot); },
    };
    return slot;
  };
  const plan = {parallel: ['skin', 'phone', 'leaving'], alone: ['input-target']};
  const outcome = await runPlan(plan, 2, true, createSlot, result => {
    if (!result.passed) held.resolve();
  });
  assert.deepEqual(started, ['skin', 'phone']);
  assert.equal(new Set(closed).size, 2);
  assert.deepEqual(outcome.results, [{suite: 'skin', passed: false}, {suite: 'phone', passed: true}]);
  assert.deepEqual(outcome.notRun, ['leaving', 'input-target']);
});

test('full diagnostics continue after failure and leave the measured suite until the warm worker closes', async () => {
  const events = [];
  const createSlot = () => ({
    async run(suite) { events.push(suite); return {suite, passed: suite !== 'skin'}; },
    async close() { events.push('closed'); },
  });
  const plan = {parallel: ['skin', 'leaving'], alone: ['input-target']};
  const outcome = await runPlan(plan, 1, false, createSlot, (_result, count) => events.push(count));
  assert.deepEqual(events, ['skin', 1, 'leaving', 2, 'closed', 'input-target', 3, 'closed']);
  assert.deepEqual(outcome.notRun, []);
  assert.equal(outcome.results.filter(result => !result.passed).length, 1);
});

test('the real CLI keeps a failing exit code and reports only actual executions in both modes', t => {
  const folder = mkdtempSync(join(tmpdir(), 'metalist-schedule-test-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  mkdirSync(join(folder, 'scripts'));
  // Let the runner launch its normal isolated children against a deterministic suite fixture.
  writeFileSync(join(folder, 'scripts', 'browser-smoke.mjs'),
    "if (process.env.BROWSER_TEST_SUITE === 'connection-drop') process.exitCode = 1;\n");
  const runner = fileURLToPath(new URL('../../scripts/run-browser-suites.mjs', import.meta.url));
  for (const fast of [true, false]) {
    const path = join(folder, `report-${fast}.json`);
    const args = [runner, '--browser', 'firefox', '--workers', '1', '--suites',
      'core,connection-drop,input-target', '--report', path];
    if (fast) args.push('--fail-fast');
    const child = spawnSync(process.execPath, args, {
      cwd: folder, encoding: 'utf8',
      env: {...process.env, TMPDIR: folder, TMP: folder, TEMP: folder,
        BROWSER_TEST_PRIORITIES: '{"connection-drop":1}', BROWSER_TEST_CPU_SLOWDOWN: '1'},
    });
    assert.equal(child.status, 1, child.stderr);
    assert.match(child.stdout, /FAIL connection-drop .*\(1\/3\)/);
    const report = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(report.scheduled, 3);
    assert.equal(report.failed, 1);
    assert.equal(report.total, fast ? 1 : 3);
    assert.equal(report.passed, fast ? 0 : 2);
    assert.deepEqual(report.notRun, fast ? ['core', 'input-target'] : []);
    assert.deepEqual(report.results.filter(row => !row.passed).map(row => row.suite), ['connection-drop']);
  }
});
