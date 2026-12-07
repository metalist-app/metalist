import assert from 'node:assert/strict';
import { waitForAppFinished } from './browser-app-idle.mjs';

// The busy pointer (the maintainer, 2026-12-07: "when I create a backup ... the background is
// grayed out a little bit, but the mouse cursor is still the normal cursor ... any other places
// where things are locked up ... it should always change the mouse cursor"; docs/ui/controls.md,
// Busy pointer). Wherever MetaList holds the window while it works, every place the pointer can be
// asks for the wait pointer, and nothing does once the work is done:
// - a command past the spinner delay (Back Up Now, Delete Notes, an import): the page, a note and
//   the root element, which is under the pointer below a short list or beside the page;
// - reconnecting after a restore: the same;
// - Edit Tag Relationships saving a change: its busy cover;
// - the vault opening after its password: the login screen, until an error stops it.

const WAIT = 'wait';

async function reloadApp(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitForAppFinished(page);
}

// The pointer each place asks for: the root element, the body, the first note and a point beside
// the notes column.
async function pointers(page) {
  return page.evaluate(() => {
    const note = document.querySelector('.note');
    if (note === null) throw new Error('The list shows no note');
    const besideColumn = document.elementFromPoint(2, Math.round(window.innerHeight / 2));
    if (besideColumn === null) throw new Error('Nothing under a point beside the notes');
    return {
      root: getComputedStyle(document.documentElement).cursor,
      body: getComputedStyle(document.body).cursor,
      note: getComputedStyle(note).cursor,
      besideColumn: getComputedStyle(besideColumn).cursor,
    };
  });
}

function assertAllWait(found, label) {
  for (const [place, cursor] of Object.entries(found)) {
    assert.equal(cursor, WAIT, `${label}: ${place} asks for ${cursor}`);
  }
}

function assertNoneWait(found, label) {
  for (const [place, cursor] of Object.entries(found)) {
    assert.notEqual(cursor, WAIT, `${label}: ${place} still asks for the wait pointer`);
  }
}

async function commandCase(page) {
  assertNoneWait(await pointers(page), 'before a command');
  await page.evaluate(async () => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    window.__busyPointerDone = CommandGate.run('busyPointerSuite.longCommand', () => new Promise(resolve => {
      window.__busyPointerRelease = resolve;
    }));
  });
  // The page darkens once the command outlasts the spinner delay; the pointer changes with it.
  await page.waitForFunction(() => document.body.classList.contains('loading'));
  assertAllWait(await pointers(page), 'a long command');
  await page.evaluate(async () => {
    window.__busyPointerRelease();
    await window.__busyPointerDone;
  });
  await waitForAppFinished(page);
  assertNoneWait(await pointers(page), 'after the command');
}

async function restoreReconnectCase(page) {
  await page.evaluate(() => document.body.classList.add('restore-reconnect-loading'));
  assertAllWait(await pointers(page), 'reconnecting after a restore');
  await page.evaluate(() => document.body.classList.remove('restore-reconnect-loading'));
  assertNoneWait(await pointers(page), 'reconnected');
}

async function tagRelationshipsCase(page) {
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    void CommandPalette.openOntologyEditor();
  });
  await page.waitForSelector('#ontology-busy');
  assert.equal(await page.$eval('#ontology-busy', node => getComputedStyle(node).cursor), WAIT,
    'Edit Tag Relationships: its busy cover asks for the wait pointer');
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
}

// The login screen as it shows while the vault opens: its loading view, then an error.
async function vaultOpeningCase(page) {
  const opening = await page.evaluate(() => {
    const loginPage = document.getElementById('login-page');
    const loading = document.getElementById('login-loading');
    const message = document.getElementById('login-loading-message');
    const shown = loginPage.style.display;
    const hidden = loading.hidden;
    loginPage.style.display = 'flex';
    loading.hidden = false;
    const cursors = { screen: getComputedStyle(loginPage).cursor, loading: getComputedStyle(loading).cursor, message: getComputedStyle(message).cursor };
    message.dataset.state = 'error';
    const failed = { screen: getComputedStyle(loginPage).cursor, message: getComputedStyle(message).cursor };
    delete message.dataset.state;
    loading.hidden = hidden;
    loginPage.style.display = shown;
    return { cursors, failed };
  });
  assertAllWait(opening.cursors, 'the vault opening');
  assertNoneWait(opening.failed, 'the vault failed to open');
}

// One short note, Busy pointer: a list shorter than the window, so the root element shows below it.
async function createNote(page) {
  const noteId = await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const created = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(created.id, '<div>Busy pointer</div>', '');
    return created.id;
  });
  await reloadApp(page);
  return noteId;
}

async function deleteNote(page, noteId) {
  await page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(noteId);
  }, noteId);
  await waitForAppFinished(page);
}

export async function checkBusyPointer(page) {
  await reloadApp(page);
  const noteId = await createNote(page);
  const failures = [];
  for (const busyCase of [commandCase, restoreReconnectCase, tagRelationshipsCase, vaultOpeningCase]) {
    try {
      await busyCase(page);
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push(`${busyCase.name}: ${error.message}`);
    }
  }
  await deleteNote(page, noteId);
  assert.deepEqual(failures, [], failures.join('\n'));
}
