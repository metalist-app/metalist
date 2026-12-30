// Which browser suites a change touches (for fast branch checks and targeted repeats).
// Reads suite declarations from browser-suite-registry.mjs + core suite module
// (scripts/browser-core-suite.mjs), traces local JS imports transitively, and maps feature-specific
// app JS modules via direct dynamic imports and curated feature paths.
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {join, posix, relative} from 'node:path';
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';

import {FOCUSED_SUITES} from './browser-suite-names.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SMOKE = 'scripts/browser-smoke.mjs';
const REGISTRY = 'scripts/browser-suite-registry.mjs';
const CORE_MODULE = 'scripts/browser-core-suite.mjs';
const CORE = 'core';
// Every run goes through these, whichever suite it is.
const ALWAYS_SHARED = Object.freeze([
  SMOKE,
  'scripts/browser-suite-worker.mjs',
  'scripts/run-browser-suites.mjs',
  'scripts/browser-suite-names.mjs',
]);
// Shared infra imported dynamically inside > 6 suites as test utilities is excluded from automatic
// app-module-to-suite fan-out so editing api-client/mode-context does not trigger dozens of repeats.
const MAX_DIRECT_APP_MODULE_SUITES = 6;
const REGEX_PREDECESSORS = new Set(['(', '[', '{', ',', ';', ':', '=', '!', '&', '|', '?', '~', '+', '-', '*', '%', '^', '<', '>']);
const REGEX_KEYWORD_PREDECESSORS = new Set(['return', 'throw', 'case', 'in', 'of', 'typeof', 'void', 'delete', 'await', 'yield', 'else', 'do']);

const STATIC_IMPORT_RE = /(?:import|export)\s*(?:[\w*\s{},]+?\s+from\s*)?(['"])(?<from>\.{1,2}\/[^'"]+)\1/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*(['"])(?<from>\.{1,2}\/[^'"]+)\1\s*\)/g;
const RELATIVE_SPECIFIER_RE = /(['"])(?<from>\.{1,2}\/[^'"]+)\1/g;
const APP_IMPORT_RE = /(['"])\/static\/(?<path>js\/[^'"]+)\1/g;
const SUITE_CONSTANT_RE = /export const (?<constant>[A-Z_]+) = '(?<suite>[a-z0-9-]+)';/g;

// Feature-specific app JS modules exercised primarily through UI events rather than direct page.evaluate imports.
const CURATED_APP_MODULE_SUITES = Object.freeze({
  'app/static/js/modules/mode-manager/actions/note-actions.js': ['typing-after-move', 'move-to-bottom', 'delete-warning', 'new-note', 'action-requests'],
  'app/static/js/modules/mode-manager/actions/selection-actions.js': ['new-note', 'click-while-editing', 'exit-edit-scroll', 'action-requests'],
  'app/static/js/modules/mode-manager/actions/change-actions.js': ['action-requests', 'new-note', 'typing-after-move', 'leaving', 'floating-edit'],
  'app/static/js/modules/mode-manager/actions/history-actions.js': ['action-requests', 'note-paste'],
  'app/static/js/modules/mode-manager/services/infinite-scroll-service.js': ['list-edges', 'sorted-tabs', 'find-in-list', 'scale'],
  'app/static/js/modules/mode-manager/services/insert-format-service.js': ['edit-previews', 'password-entry'],
  'app/static/js/modules/mode-manager/services/paste-policy-service.js': ['password-entry', 'paste-formats', 'note-paste', 'dictation-paste', 'url-cleaning'],
  'app/static/js/modules/mode-manager/services/animated-scroll-service.js': ['find-in-list', 'list-edges', 'live-changes'],
  'app/static/js/modules/mode-manager/services/file-image-preview-service.js': ['image-sizes', 'edit-previews', 'gallery', 'folded-files', 'picture-drag', 'image-menu', 'floating-edit'],
  'app/static/js/modules/mode-manager/services/live-changes-service.js': ['live-changes', 'action-requests', 'context-requests', 'floating-edit'],
  'app/static/js/modules/mode-manager/services/tab-state-service.js': ['context-requests', 'tab-switching', 'sorted-tabs', 'reference-views', 'folder-context'],
  'app/static/js/modules/mode-manager/events/keyboard-events.js': ['context-requests', 'tab-switching', 'reference-views', 'folder-context', 'action-requests'],
  'app/static/js/modules/command-palette/command-palette-controller.js': ['context-requests', 'sorted-tabs', 'view-commands', 'slow-answers', 'theme-fade'],
  'app/static/js/modules/command-palette/usage-store.js': ['slow-answers', 'palette-order'],
  'app/static/js/modules/context-menu/': ['slow-answers', 'view-menu', 'tag-suggestion-menu', 'ai-note-tags', 'image-menu'],
  'app/static/js/modules/mode-manager/events/context-menu-events.js': ['slow-answers', 'view-menu', 'tag-suggestion-menu', 'ai-note-tags', 'image-menu'],
  // What the page reads as it starts, and who takes it up.
  'app/static/js/modules/app-start.js': ['theme-fade', 'reminder-surface', 'backup-reminder', 'password-audit', 'vault-time-zone', 'restore-session'],
  'app/static/js/modules/client-state-api.js': ['theme-fade', 'reminder-surface', 'backup-reminder', 'password-audit', 'vault-time-zone', 'restore-session'],
  'app/static/js/modules/reminder-surface-service.js': ['reminder-surface', 'backup-reminder'],
  'app/static/js/modules/static-file-address.js': ['palette-order', 'agent-help', 'problem-reports'],
  'app/static/js/modules/mode-manager/services/polling-service.js': ['connection-drop', 'session-timeout', 'context-requests', 'live-changes'],
  'app/static/js/modules/mode-manager/services/reconnect-save-service.js': ['connection-drop', 'session-timeout'],
  'app/static/js/modules/mode-manager/services/timed-out-page-service.js': ['session-timeout'],
  'app/static/js/modules/restarting-answer.js': ['connection-drop'],
  'app/static/js/modules/change-resend.js': ['connection-drop'],
  'app/static/js/modules/mode-manager/services/type-ahead-service.js': ['connection-drop', 'input-target', 'leaving'],
  'app/static/js/modules/slow-save-notice.js': ['connection-drop'],
  'app/static/js/modules/status-check-interval.js': ['connection-drop'],
  'app/static/js/modules/lost-sign-in.js': ['connection-drop', 'session-timeout'],
  'app/static/js/modules/server-restart.js': ['connection-drop'],
  'app/static/js/modules/code-freshness.js': ['connection-drop'],
  'app/static/js/modules/login-namespace-picker.js': ['login-logo', 'login-fade'],
  'app/static/js/modules/excalidraw/': ['diagram-clicks', 'diagram-copies', 'editable-embeds', 'find-in-diagrams'],
  'app/static/js/modules/password-audit/': ['password-audit'],
  'app/static/js/modules/mode-manager/services/password-insert-service.js': ['password-entry'],
  'app/static/js/modules/mode-manager/services/password-insert-plan.js': ['password-entry'],
  'app/static/js/modules/mode-manager/services/editor-text-service.js': ['password-entry'],
  'app/static/js/modules/modals/random-password-modal.js': ['password-entry'],
  'app/static/js/modules/password-generator.js': ['password-entry', 'password-audit'],
  'app/static/js/modules/password-site-rules.js': ['password-entry', 'password-audit'],
  'app/static/js/modules/phone/': ['phone'],
  'app/static/js/modules/problem-reports/': ['problem-reports'],
});

function read(path) {
  return readFileSync(join(ROOT, path), 'utf8');
}

function isIdentifierChar(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '_' || ch === '$';
}

// Masks comments, string literals, template text, and regex literals with spaces of identical length
// so character offsets in masked text match source offsets while hiding non-syntax `{` and `}`.
export function blankNonCode(text) {
  const out = new Array(text.length);
  const templateDepths = [];
  let braceDepth = 0;
  let state = 'code';
  let lastWord = '';
  let lastPunct = '';
  let inRegexClass = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (state === 'line_comment') {
      out[i] = ch === '\n' ? '\n' : ' ';
      if (ch === '\n') state = 'code';
      continue;
    }
    if (state === 'block_comment') {
      out[i] = ch === '\n' ? '\n' : ' ';
      if (ch === '*' && next === '/') {
        out[i + 1] = ' ';
        i += 1;
        state = 'code';
      }
      continue;
    }
    if (state === 'single' || state === 'double') {
      out[i] = ch === '\n' ? '\n' : ' ';
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"')) {
        state = 'code';
        lastWord = '';
        lastPunct = ')';
      }
      continue;
    }
    if (state === 'regex') {
      out[i] = ch === '\n' ? '\n' : ' ';
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '[' && !inRegexClass) {
        inRegexClass = true;
      } else if (ch === ']' && inRegexClass) {
        inRegexClass = false;
      } else if (ch === '/' && !inRegexClass) {
        state = 'code';
        lastWord = '';
        lastPunct = ')';
      }
      continue;
    }
    if (state === 'template') {
      out[i] = ch === '\n' ? '\n' : ' ';
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '$' && next === '{') {
        braceDepth += 1;
        templateDepths.push(braceDepth);
        out[i + 1] = ' ';
        i += 1;
        state = 'code';
        lastWord = '';
        lastPunct = '{';
      } else if (ch === '`') {
        state = 'code';
        lastWord = '';
        lastPunct = ')';
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 1;
      state = 'line_comment';
      continue;
    }
    if (ch === '/' && next === '*') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 1;
      state = 'block_comment';
      continue;
    }
    if (ch === "'") {
      out[i] = ' ';
      state = 'single';
      continue;
    }
    if (ch === '"') {
      out[i] = ' ';
      state = 'double';
      continue;
    }
    if (ch === '`') {
      out[i] = ' ';
      state = 'template';
      continue;
    }
    if (ch === '/' && (lastWord === '' ? (lastPunct === '' || REGEX_PREDECESSORS.has(lastPunct)) : REGEX_KEYWORD_PREDECESSORS.has(lastWord))) {
      out[i] = ' ';
      state = 'regex';
      inRegexClass = false;
      continue;
    }

    out[i] = ch;
    if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      if (templateDepths.length > 0 && templateDepths[templateDepths.length - 1] === braceDepth) {
        templateDepths.pop();
        braceDepth -= 1;
        out[i] = ' ';
        state = 'template';
        continue;
      }
      braceDepth -= 1;
    }

    if (isIdentifierChar(ch)) {
      lastWord += ch;
      lastPunct = '';
    } else if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') {
      lastWord = '';
      lastPunct = ch;
    }
  }
  return out.join('');
}

function resolveRelative(fromPath, specifier) {
  return posix.normalize(posix.join(posix.dirname(fromPath), specifier));
}

function allRelativeTargetsOf(path) {
  const targets = new Set();
  const text = read(path);
  for (const re of [STATIC_IMPORT_RE, DYNAMIC_IMPORT_RE]) {
    for (const match of text.matchAll(re)) targets.add(resolveRelative(path, match.groups.from));
  }
  return [...targets];
}

function closureOf(paths, stopAt) {
  const seen = new Set();
  const waiting = [...paths];
  while (waiting.length > 0) {
    const path = waiting.pop();
    if (seen.has(path) || stopAt.has(path) || !existsSync(join(ROOT, path))) continue;
    seen.add(path);
    for (const target of allRelativeTargetsOf(path)) waiting.push(target);
  }
  return seen;
}

function suiteConstants() {
  const constants = new Map();
  for (const path of closureOf([SMOKE, REGISTRY], new Set())) {
    for (const match of read(path).matchAll(SUITE_CONSTANT_RE)) constants.set(match.groups.constant, match.groups.suite);
  }
  return constants;
}

function registryEntries() {
  const text = read(REGISTRY);
  const masked = blankNonCode(text);
  const registryStart = masked.indexOf('export const SUITE_REGISTRY');
  if (registryStart === -1) throw new Error(`${REGISTRY}: missing SUITE_REGISTRY`);
  const openBrace = masked.indexOf('{', registryStart);
  const body = text.slice(openBrace);
  const maskedBody = masked.slice(openBrace);
  const constants = suiteConstants();
  const entries = new Map();

  // Compute brace depth across maskedBody so only depth-1 keys in SUITE_REGISTRY are matched.
  let depth = 0;
  const keyPositions = [];
  for (let i = 0; i < maskedBody.length; i += 1) {
    const ch = maskedBody[i];
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) break;
    } else if (ch === '\n' && depth === 1) {
      const lineMatch = body.slice(i + 1).match(/^\s*(?:'(?<named>[a-z0-9-]+)'|\[(?<constant>[A-Z_]+)\])\s*:/);
      if (lineMatch !== null) {
        let suite = lineMatch.groups.named;
        if (suite === undefined) suite = constants.get(lineMatch.groups.constant);
        if (suite !== undefined) keyPositions.push({suite, start: i + 1});
      }
    }
  }

  for (let i = 0; i < keyPositions.length; i += 1) {
    const {suite, start} = keyPositions[i];
    const end = i + 1 < keyPositions.length ? keyPositions[i + 1].start : body.length;
    const entrySlice = body.slice(start, end);
    const modules = [...entrySlice.matchAll(RELATIVE_SPECIFIER_RE)].map(match => resolveRelative(REGISTRY, match.groups.from));
    entries.set(suite, modules);
  }
  return entries;
}

function appModulesUsedIn(files) {
  const modules = new Set();
  for (const path of files) {
    if (!path.startsWith('scripts/') || !existsSync(join(ROOT, path))) continue;
    for (const match of read(path).matchAll(APP_IMPORT_RE)) modules.add(`app/static/${match.groups.path}`);
  }
  return modules;
}

export function suiteDependencies() {
  const entries = registryEntries();
  const missing = FOCUSED_SUITES.filter(suite => !entries.has(suite));
  if (missing.length > 0) throw new Error(`${REGISTRY} has no entry for: ${missing.join(', ')}`);
  const runner = ALWAYS_SHARED.filter(path => path !== SMOKE);
  const suiteEntryFiles = new Set([CORE_MODULE, REGISTRY]);
  const smokeShared = closureOf([SMOKE], suiteEntryFiles);
  const shared = new Set([SMOKE, ...smokeShared, ...closureOf(runner, suiteEntryFiles)]);
  const dependencies = new Map();
  dependencies.set(CORE, new Set([...closureOf([CORE_MODULE], new Set()), ...shared]));
  for (const suite of FOCUSED_SUITES) {
    dependencies.set(suite, new Set([...closureOf(entries.get(suite), new Set()), ...shared]));
  }
  return dependencies;
}

function featureAppModuleToSuites(deps) {
  const appModuleSuites = new Map();
  for (const [suite, files] of deps) {
    if (suite === CORE) continue;
    const ownFiles = [...files].filter(file => !ALWAYS_SHARED.includes(file));
    for (const appFile of appModulesUsedIn(ownFiles)) {
      const existing = appModuleSuites.get(appFile);
      if (existing === undefined) appModuleSuites.set(appFile, new Set([suite]));
      else existing.add(suite);
    }
  }
  const narrow = new Map();
  for (const [appFile, suites] of appModuleSuites) {
    if (suites.size <= MAX_DIRECT_APP_MODULE_SUITES) narrow.set(appFile, [...suites]);
  }
  return narrow;
}

export function suitesTouchedBy(changedPaths) {
  const changed = new Set(changedPaths.map(path => posix.normalize(path.replaceAll('\\', '/'))));
  const deps = suiteDependencies();
  const directSuites = new Set(
    [...deps]
      .filter(([, files]) => [...files].some(file => changed.has(file)))
      .map(([suite]) => suite),
  );
  const narrowApp = featureAppModuleToSuites(deps);
  for (const changedPath of changed) {
    const fromImport = narrowApp.get(changedPath);
    if (fromImport !== undefined) {
      for (const suite of fromImport) directSuites.add(suite);
    }
    for (const [prefix, suites] of Object.entries(CURATED_APP_MODULE_SUITES)) {
      const matches = prefix.endsWith('/') ? changedPath.startsWith(prefix) : changedPath === prefix;
      if (matches) {
        for (const suite of suites) directSuites.add(suite);
      }
    }
  }
  return [...deps.keys()].filter(suite => directSuites.has(suite));
}

export function branchSuitesFor(changedPaths) {
  const touched = suitesTouchedBy(changedPaths);
  if (touched.length > 0) return touched;
  const normalized = changedPaths.map(path => posix.normalize(path.replaceAll('\\', '/')));
  const touchesApp = normalized.some(path => path.startsWith('app/') || path === 'main.py');
  if (touchesApp) return [CORE];
  return [];
}

function runCli() {
  const {positionals, values} = parseArgs({
    allowPositionals: true,
    options: {mode: {type: 'string'}},
  });
  if (positionals.length !== 1 || positionals[0] === '') throw new Error('usage: node scripts/changed-browser-suites.mjs [--mode touched|branch] <base commit>');
  const [base] = positionals;
  const changed = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], {cwd: ROOT, encoding: 'utf8'})
    .split('\n').filter(path => path !== '');
  let selected;
  if (values.mode === 'branch') {
    selected = branchSuitesFor(changed);
  } else if (values.mode === undefined || values.mode === 'touched') {
    selected = suitesTouchedBy(changed);
  } else {
    throw new Error(`unknown --mode: ${values.mode}`);
  }
  console.log(selected.join(','));
}

if (process.argv[1] !== undefined && relative(process.argv[1], fileURLToPath(import.meta.url)) === '') {
  runCli();
}
