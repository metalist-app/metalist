import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';

// Moving a note sends one request: the move, its tag credit and the list after it
// (docs/design/differential-view-protocol.md, "A change and its view in one request";
// 2026-12-23). Before, each sent two or three, one after the other: over the network each is a
// wait of its own, and a key pressed meanwhile is dropped. The folder tree is read again only
// after a move that can change a folder's totals (indent, outdent).

// Every request a move could send, the old ones included.
const WATCHED = /\/(move|move-view|move-to-top|move-to-top-view|move-to-bottom|move-to-bottom-view|indent|indent-view|outdent|outdent-view|view|tag-interactions|virtual-folders)$/;
const FOLDERS = '/api2/virtual-folders';

async function createNotes(page) {
  return page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const ids = {};
    // Created last to first: a new note goes to the top.
    for (const name of ['third', 'second', 'first']) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>Move requests ${name}</p>`, '');
      ids[name] = note.id;
    }
    return ids;
  });
}

async function clickInto(page, noteId) {
  const point = await page.evaluate(noteId => {
    const content = document.querySelector(`.note[data-note-id="${noteId}"] > .note-content`);
    content.scrollIntoView({block: 'center'});
    const range = document.createRange();
    range.selectNodeContents(content);
    const rect = range.getBoundingClientRect();
    return {x: rect.right - 1, y: rect.top + rect.height / 2};
  }, noteId);
  await page.mouse.click(point.x, point.y);
  await waitForAppFinished(page);
}

async function pressShortcut(page, key, modifiers) {
  for (const modifier of modifiers) await page.keyboard.down(modifier);
  await page.keyboard.press(key);
  for (const modifier of [...modifiers].reverse()) await page.keyboard.up(modifier);
}

// Where the three notes are: the top-level ones in the order shown, and the moved note's parent.
function placement(page, ids) {
  return page.evaluate(async ids => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    const names = Object.fromEntries(Object.entries(ids).map(([name, id]) => [id, name]));
    const roots = [...document.querySelectorAll('#notes-container > .note')]
      .map(note => names[note.dataset.noteId])
      .filter(name => name !== undefined);
    const moved = document.querySelector(`.note[data-note-id="${ids.second}"]`);
    let parent = null;
    if (moved.dataset.parentId !== '') parent = names[moved.dataset.parentId];
    return {roots, parent, isEditing: ModeContextInstance.isEditing};
  }, ids);
}

// One shortcut on the note being edited: the requests it sent, and where the notes are after.
async function move(page, ids, key, modifiers) {
  await waitForAppFinished(page);
  const requests = [];
  function observe(request) {
    const path = new URL(request.url()).pathname;
    if (WATCHED.test(path)) requests.push(path);
  }
  page.on('request', observe);
  try {
    await pressShortcut(page, key, modifiers);
    await waitForAppFinished(page);
    return {requests, ...await placement(page, ids)};
  } finally {
    page.off('request', observe);
  }
}

async function moveCases(page, ids) {
  const note = `/api2/notes/${ids.second}`;
  await clickInto(page, ids.second);
  assert.deepEqual(await placement(page, ids), {roots: ['first', 'second', 'third'], parent: null, isEditing: true});

  assert.deepEqual(await move(page, ids, 'ArrowDown', ['Meta']),
    {requests: [`${note}/move-view`], roots: ['first', 'third', 'second'], parent: null, isEditing: true}, 'Cmd+Down');
  assert.deepEqual(await move(page, ids, 'ArrowUp', ['Meta']),
    {requests: [`${note}/move-view`], roots: ['first', 'second', 'third'], parent: null, isEditing: true}, 'Cmd+Up');
  assert.deepEqual(await move(page, ids, 'ArrowRight', ['Meta']),
    {requests: [`${note}/indent-view`, FOLDERS], roots: ['first', 'third'], parent: 'first', isEditing: true}, 'Cmd+Right');
  assert.deepEqual(await move(page, ids, 'ArrowLeft', ['Meta']),
    {requests: [`${note}/outdent-view`, FOLDERS], roots: ['first', 'second', 'third'], parent: null, isEditing: true}, 'Cmd+Left');
  assert.deepEqual(await move(page, ids, 'ArrowUp', ['Meta', 'Shift']),
    {requests: [`${note}/move-to-top-view`], roots: ['second', 'first', 'third'], parent: null, isEditing: true}, 'Cmd+Shift+Up');
  // Moving to the bottom ends editing (the note may leave sight; move-to-bottom suite).
  assert.deepEqual(await move(page, ids, 'ArrowDown', ['Meta', 'Shift']),
    {requests: [`${note}/move-to-bottom-view`], roots: ['first', 'third', 'second'], parent: null, isEditing: false}, 'Cmd+Shift+Down');
  assert.equal(await page.evaluate(() => document.getElementById('fatal-error-overlay')), null);
}

export async function checkMoveRequests(page) {
  const ids = await createNotes(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitForAppFinished(page);
  await runThenCleanUp('move requests', () => moveCases(page, ids), async () => {
    await page.keyboard.press('Escape');
    await waitForAppFinished(page);
    await page.evaluate(async ids => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of Object.values(ids)) await NotesAPI.deleteNote(id);
    }, ids);
  });
}
