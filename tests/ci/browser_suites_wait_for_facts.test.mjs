// AGENTS.md, "Browser Tests Wait for a Fact, Never for a Time" (2026-12-08): a browser suite
// waits for what it checks, and a timed wait goes through pollUntil or holdFor
// (scripts/browser-waits.mjs), so it is asked for by name. A fixed timer written anywhere else in
// the suites fails here, where it is written, not weeks later as a red run on GitHub.
// (ShockHarness's SLEEP001 sees the same shapes, but it cannot be made an error for the suites
// alone without switching it off for the app, which its VERIFY003 refuses.)
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { blankNonCode } from '../../scripts/changed-browser-suites.mjs';

const SCRIPTS = fileURLToPath(new URL('../../scripts/', import.meta.url));
const WAITS_MODULE = 'browser-waits.mjs';

// The shapes of a fixed wait: a promise settled by a timer, the timers module's promise timer, and
// Puppeteer's own fixed wait.
const FIXED_WAITS = Object.freeze([
  {name: 'a promise settled by setTimeout', pattern: /new Promise\(\s*\(?\s*\w*\s*\)?\s*=>\s*\{?\s*setTimeout\(/g},
  {name: "node:timers/promises' setTimeout", pattern: /from\s+['"]node:timers\/promises['"]/g},
  {name: 'waitForTimeout', pattern: /\bwaitForTimeout\(/g},
]);

function suiteFiles() {
  const top = readdirSync(SCRIPTS).filter(name => /^browser-.*\.mjs$/.test(name) && name !== WAITS_MODULE);
  const validation = readdirSync(join(SCRIPTS, 'browser-validation'))
    .filter(name => name.endsWith('.mjs')).map(name => join('browser-validation', name));
  return [...top, ...validation];
}

function fixedWaitsIn(text) {
  const found = [];
  for (const {name, pattern} of FIXED_WAITS) {
    for (const match of text.matchAll(pattern)) {
      found.push(`line ${text.slice(0, match.index).split('\n').length}: ${name}`);
    }
  }
  return found;
}

test('the shapes of a fixed wait are recognized', () => {
  assert.equal(fixedWaitsIn('await new Promise(resolve => setTimeout(resolve, 300));').length, 1);
  assert.equal(fixedWaitsIn('const pause = ms => new Promise((r) => { setTimeout(r, ms); });').length, 1);
  assert.equal(fixedWaitsIn("import {setTimeout as delay} from 'node:timers/promises';").length, 1);
  assert.equal(fixedWaitsIn('await page.waitForTimeout(100);').length, 1);
  assert.equal(fixedWaitsIn('await pollUntil(read, isDone, 5000); await holdFor(300, "a held key");').length, 0);
});

test('no browser suite waits a fixed time except through pollUntil or holdFor', () => {
  const offenders = suiteFiles().flatMap(file => fixedWaitsIn(readFileSync(join(SCRIPTS, file), 'utf8')).map(where => `${file} ${where}`));
  assert.deepEqual(offenders, [], `wait for a fact, or use pollUntil or holdFor (scripts/${WAITS_MODULE}):\n${offenders.join('\n')}`);
});

test('browser fixtures use the gated helper for direct editor exits', () => {
  const offenders = [];
  for (const name of suiteFiles()) {
    if (name === 'browser-leave-editor.mjs') continue;
    const code = blankNonCode(readFileSync(join(SCRIPTS, name), 'utf8'));
    if (/\baction(?:SaveAndExitEditingWithoutRefreshing|ExitEditingWithoutSavingOrRefreshing)\b/.test(code)
        || /\bawait\s+actionDeselectNote\s*\(/.test(code)) {
      offenders.push(name);
    }
  }
  assert.deepEqual(offenders, [], 'Use leaveEditorIfOpen(page) so a refresh finishes before an editing pass ends.');
});
