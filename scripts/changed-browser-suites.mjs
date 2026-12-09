// Which browser suites a change touches, so the branch check runs them five times in each browser
// before the merge (AGENTS.md, "Browser Tests Wait for a Fact, Never for a Time"; decided
// 2026-12-08). A suite is touched when a changed file is its own module or anything that module
// imports, or when a changed file is shared by every suite: browser-smoke.mjs, the runner, and
// whatever browser-smoke.mjs uses outside the suites' own blocks (the request monitor, the waits).
//
//   node scripts/changed-browser-suites.mjs <base commit>    prints the suites, comma-separated
//
// Read from browser-smoke.mjs, where each suite is a block `if (BROWSER_TEST_SUITE === 'name') {
// ... }` calling its module's check, and `core` is the chain's last `else`. A suite whose block
// can't be found stops it, so a suite is never left out unnoticed.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { FOCUSED_SUITES } from './browser-suite-names.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SMOKE = 'scripts/browser-smoke.mjs';
const CORE = 'core';
// Every run goes through these, whichever suite it is.
const ALWAYS_SHARED = Object.freeze([SMOKE, 'scripts/run-browser-suites.mjs', 'scripts/browser-suite-names.mjs']);
const IMPORT_RE = /import\s*(?:\{(?<listed>[^}]*)\}|(?<only>\w+))\s*from\s*'(?<from>\.{1,2}\/[^']+)';/g;
const SUITE_TEST_RE = /BROWSER_TEST_SUITE\s*===\s*(?:'(?<named>[a-z0-9-]+)'|(?<constant>[A-Z_]+))/g;
const SUITE_CONSTANT_RE = /export const (?<constant>[A-Z_]+) = '(?<suite>[a-z0-9-]+)';/g;
// The scale suite's own setup, under `if (isScaleSuite) {`.
const SCALE_BLOCK_RE = /if \(isScaleSuite\)/g;
const SCALE = 'scale';

function read(path) {
  return readFileSync(join(ROOT, path), 'utf8');
}

// The local names a module imports from files of this repository: name -> repository path.
function importsOf(path) {
  const names = new Map();
  for (const match of read(path).matchAll(IMPORT_RE)) {
    // Repository paths with forward slashes on every system (Windows' own separator would not match).
    const target = posix.normalize(posix.join(posix.dirname(path), match.groups.from));
    let listed = [match.groups.only];
    if (match.groups.listed !== undefined) listed = match.groups.listed.split(',');
    for (const entry of listed) {
      const name = entry.trim().split(/\s+as\s+/).pop();
      if (name !== '') names.set(name, target);
    }
  }
  return names;
}

// A module and every repository file it imports, directly or not.
function closureOf(paths) {
  const seen = new Set();
  const waiting = [...paths];
  while (waiting.length > 0) {
    const path = waiting.pop();
    if (seen.has(path) || !existsSync(join(ROOT, path))) continue;
    seen.add(path);
    for (const target of importsOf(path).values()) waiting.push(target);
  }
  return seen;
}

// The text between the `{` that opens at or after `from` and the `}` that closes it.
function bracedBodyFrom(text, from) {
  const open = text.indexOf('{', from);
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === '{') depth += 1;
    if (text[at] === '}') depth -= 1;
    if (depth === 0) return {start: open, end: at + 1};
  }
  throw new Error(`${SMOKE}: a suite's block from ${from} never closes`);
}

function suiteConstants() {
  const constants = new Map();
  for (const path of closureOf([SMOKE])) {
    for (const match of read(path).matchAll(SUITE_CONSTANT_RE)) constants.set(match.groups.constant, match.groups.suite);
  }
  return constants;
}

// Each suite's blocks in browser-smoke.mjs (a suite may have a setup block and its run), and the
// rest of the file (what every suite shares).
function suiteBlocks() {
  const text = read(SMOKE);
  const constants = suiteConstants();
  const blocks = new Map();
  const add = (name, body) => blocks.set(name, [...(blocks.has(name) ? blocks.get(name) : []), body]);
  let lastEnd = 0;
  for (const match of text.matchAll(SUITE_TEST_RE)) {
    let name = match.groups.named;
    if (name === undefined) name = constants.get(match.groups.constant);
    // A test that is no block's condition (`const isScale = ... === SCALE_SUITE;`).
    const statementEnd = text.indexOf(';', match.index);
    const blockOpen = text.indexOf('{', match.index);
    if (name === undefined || statementEnd < blockOpen) continue;
    const body = bracedBodyFrom(text, match.index);
    add(name, body);
    lastEnd = Math.max(lastEnd, body.end);
  }
  for (const match of text.matchAll(SCALE_BLOCK_RE)) add(SCALE, bracedBodyFrom(text, match.index));
  // `core`: the else that ends the chain of suites.
  const elseAt = text.indexOf('else', lastEnd);
  if (elseAt === -1 || text.slice(lastEnd, elseAt).trim() !== '') throw new Error(`${SMOKE}: no else after the last suite for core`);
  add(CORE, bracedBodyFrom(text, elseAt));
  return {text, blocks};
}

function namesUsedIn(text, names) {
  return [...names.keys()].filter(name => new RegExp(`\\b${name}\\b`).test(text));
}

// What each suite depends on: its own modules' closure plus what every suite shares.
export function suiteDependencies() {
  const {text, blocks} = suiteBlocks();
  const imports = importsOf(SMOKE);
  const missing = [CORE, ...FOCUSED_SUITES].filter(suite => !blocks.has(suite));
  if (missing.length > 0) throw new Error(`${SMOKE} has no block for: ${missing.join(', ')}`);
  // Outside every suite's blocks (cut by position, so nested blocks go with the outer one), and
  // neither an import nor a suite's condition, which names its own module's constant.
  const isInABlock = new Uint8Array(text.length);
  for (const {start, end} of [...blocks.values()].flat()) isInABlock.fill(1, start, end);
  const outside = [...text].filter((_character, at) => isInABlock[at] === 0).join('')
    .replace(IMPORT_RE, '').replace(SUITE_TEST_RE, '');
  // The smoke file itself, not everything it imports: it imports every suite's module.
  const runner = ALWAYS_SHARED.filter(path => path !== SMOKE);
  const shared = new Set([SMOKE, ...closureOf([...runner, ...namesUsedIn(outside, imports).map(name => imports.get(name))])]);
  const dependencies = new Map();
  for (const suite of [CORE, ...FOCUSED_SUITES]) {
    const own = blocks.get(suite).flatMap(({start, end}) => namesUsedIn(text.slice(start, end), imports).map(name => imports.get(name)));
    dependencies.set(suite, new Set([...closureOf(own), ...shared]));
  }
  return dependencies;
}

export function suitesTouchedBy(changedPaths) {
  const changed = new Set(changedPaths.map(path => posix.normalize(path)));
  return [...suiteDependencies()]
    .filter(([, files]) => [...files].some(file => changed.has(file)))
    .map(([suite]) => suite);
}

if (process.argv[1] !== undefined && relative(process.argv[1], fileURLToPath(import.meta.url)) === '') {
  const {positionals} = parseArgs({allowPositionals: true});
  if (positionals.length !== 1 || positionals[0] === '') throw new Error('usage: node scripts/changed-browser-suites.mjs <base commit>');
  const [base] = positionals;
  const changed = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], {cwd: ROOT, encoding: 'utf8'})
    .split('\n').filter(path => path !== '');
  console.log(suitesTouchedBy(changed).join(','));
}
