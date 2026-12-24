// Which suites a change touches (scripts/changed-browser-suites.mjs): the branch check runs those
// five times in each browser before a merge (AGENTS.md, decided 2026-12-08).
import assert from 'node:assert/strict';
import test from 'node:test';

import { blankNonCode, branchSuitesFor, suiteDependencies, suitesTouchedBy } from '../../scripts/changed-browser-suites.mjs';
import { FOCUSED_SUITES } from '../../scripts/browser-suite-names.mjs';

const EVERY_SUITE = ['core', ...FOCUSED_SUITES];

test('every suite, core included, is found in browser-smoke.mjs', () => {
  assert.deepEqual([...suiteDependencies().keys()].sort(), [...EVERY_SUITE].sort());
});

test("a suite's own file touches that suite alone", () => {
  assert.deepEqual(suitesTouchedBy(['scripts/browser-skin-regressions.mjs']), ['skin']);
  assert.deepEqual(suitesTouchedBy(['scripts/browser-shared-ai-chat-regressions.mjs']), ['shared-ai-chat']);
});

test('a helper touches the suites that import it, directly or not', () => {
  const touched = suitesTouchedBy(['scripts/browser-select-field.mjs']);
  assert.ok(touched.includes('live-changes') && touched.includes('find-in-list'), touched.join(','));
  assert.ok(!touched.includes('skin'), 'skin does not use it');
});

test('what every run goes through touches every suite', () => {
  for (const shared of ['scripts/browser-smoke.mjs', 'scripts/browser-server-readiness.mjs', 'scripts/browser-app-idle.mjs', 'scripts/browser-waits.mjs', 'scripts/run-browser-suites.mjs']) {
    assert.deepEqual(suitesTouchedBy([shared]).sort(), [...EVERY_SUITE].sort(), shared);
  }
});

test('generic app entrypoints do not fan out to all suites, while branchSuitesFor falls back to core', () => {
  assert.deepEqual(suitesTouchedBy(['app/static/js/main.js', 'app/main.py']), []);
  assert.deepEqual(branchSuitesFor(['app/static/js/main.js', 'app/main.py']), ['core']);
});

test('feature app JS modules map to their covering browser suites', () => {
  assert.ok(suitesTouchedBy(['app/static/js/modules/mode-manager/services/polling-service.js']).includes('connection-drop'));
  // The moves (2026-12-23): too many suites import this module to select them all, and a branch
  // that changed it ran neither of the suites that move a note.
  const moveSuites = suitesTouchedBy(['app/static/js/modules/mode-manager/actions/note-actions.js']);
  assert.ok(moveSuites.includes('typing-after-move'));
  assert.ok(moveSuites.includes('move-to-bottom'));
  assert.ok(moveSuites.includes('delete-warning'));
  assert.ok(moveSuites.includes('new-note'));
  const switchSuites = suitesTouchedBy(['app/static/js/modules/mode-manager/actions/selection-actions.js']);
  assert.ok(switchSuites.includes('new-note'));
  assert.ok(switchSuites.includes('click-while-editing'));
  // One request for each action (2026-12-23): the counts, and an undo over unsaved text.
  assert.ok(suitesTouchedBy(['app/static/js/modules/mode-manager/actions/change-actions.js']).includes('action-requests'));
  assert.ok(suitesTouchedBy(['app/static/js/modules/mode-manager/actions/history-actions.js']).includes('action-requests'));
  for (const module of ['mode-manager/services/tab-state-service.js', 'mode-manager/events/keyboard-events.js', 'command-palette/command-palette-controller.js']) {
    assert.ok(suitesTouchedBy([`app/static/js/modules/${module}`]).includes('context-requests'), module);
  }
  // The page's start hands its answers to the saved look, the reminders and the chat.
  for (const module of ['app-start.js', 'client-state-api.js']) {
    const startSuites = suitesTouchedBy([`app/static/js/modules/${module}`]);
    for (const suite of ['theme-fade', 'reminder-surface', 'backup-reminder']) assert.ok(startSuites.includes(suite), `${module}: ${suite}`);
  }
  assert.deepEqual(suitesTouchedBy(['app/static/js/modules/backup-reminder-service.js']), ['backup-reminder']);
});

test('blankNonCode hides braces in comments, strings, templates, and regexes without shifting offsets', () => {
  const sample = "if (a) { /* } */ const s = '}'; const t = `x ${b} y {`; const r = /[{}]/; return 1; }";
  const masked = blankNonCode(sample);
  assert.equal(masked.length, sample.length);
  assert.equal([...masked].filter(ch => ch === '{').length, 1);
  assert.equal([...masked].filter(ch => ch === '}').length, 1);
});
