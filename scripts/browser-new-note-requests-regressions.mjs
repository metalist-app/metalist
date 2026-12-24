import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';
import { clickInto, pressShortcut } from './browser-move-requests-regressions.mjs';

// Making a note sends one request: the note, its search credit and the list with it open for
// editing (docs/design/differential-view-protocol.md, "A change and its view in one request";
// 2026-12-23). Before, it sent three, one after the other. Text that reaches the note being left
// while the request is out (dictation sends it with no key press) stays in that note.

// Every request making a note could send, the ones sent before 2026-12-23 included.
const WATCHED = /\/notes\/(new|new-view|new-sibling\/[^/]+|new-child\/[^/]+|[^/]+\/(new-sibling-view|new-child-view|save|expand)|view|tag-interactions)$|\/virtual-folders$/;
const FOLDERS = '/api2/virtual-folders';

async function createNotes(page) {
  return page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const parent = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(parent.id, '<p>New note parent</p>', '');
    const child = await NotesAPI.createChild(parent.id, '');
    await NotesAPI.saveNoteAtCurrentRevision(child.id, '<p>New note child</p>', '');
    const dictation = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(dictation.id, '<p>Dictation note</p>', '');
    return {parent: parent.id, child: child.id, dictation: dictation.id};
  });
}

// The notes whose text starts with `prefix` as the page shows them, each as [text, its parent's
// text], and the text of the note being edited.
function shown(page, prefix) {
  return page.evaluate(async prefix => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    const textOf = note => note.querySelector(':scope > .note-content').innerText.trim();
    const byId = new Map([...document.querySelectorAll('#notes-container .note[data-note-id]')]
      .map(note => [note.dataset.noteId, note]));
    const notes = [...byId.values()].map(note => {
      const parent = byId.get(note.dataset.parentId);
      return [textOf(note), parent === undefined ? null : textOf(parent)];
    }).filter(([text]) => text.startsWith(prefix));
    const editedId = ModeContextInstance.isEditing ? ModeContextInstance.currentNoteId : null;
    return {notes, edited: editedId === null ? null : textOf(byId.get(editedId))};
  }, prefix);
}

// What one shortcut sent.
async function requestsOf(page, key, modifiers) {
  await waitForAppFinished(page);
  const requests = [];
  function observe(request) {
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' || path === FOLDERS) {
      if (WATCHED.test(path)) requests.push(path);
    }
  }
  page.on('request', observe);
  try {
    await pressShortcut(page, key, modifiers);
    await waitForAppFinished(page);
    return requests;
  } finally {
    page.off('request', observe);
  }
}

async function requestCases(page, ids) {
  const child = `/api2/notes/${ids.child}`;

  await clickInto(page, ids.child);
  assert.deepEqual(await requestsOf(page, 'Enter', ['Meta']), [`${child}/new-sibling-view`, FOLDERS], 'Cmd+Enter');
  await page.keyboard.type('New note sibling');
  assert.deepEqual(await shown(page, 'New note'), {
    notes: [['New note parent', null], ['New note child', 'New note parent'], ['New note sibling', 'New note parent']],
    edited: 'New note sibling',
  }, 'Cmd+Enter: the new note is below the one it was made from, and takes the typing');

  await clickInto(page, ids.child);
  assert.deepEqual(await requestsOf(page, 'Enter', ['Meta', 'Shift']), [`${child}/new-child-view`, FOLDERS], 'Cmd+Shift+Enter');
  await page.keyboard.type('New note grandchild');
  assert.deepEqual((await shown(page, 'New note')).notes[2], ['New note grandchild', 'New note child'], 'Cmd+Shift+Enter: the new note is under it');

  await clickInto(page, ids.child);
  assert.deepEqual(await requestsOf(page, 'Enter', ['Meta', 'Alt']),
    [`/api2/notes/${ids.parent}/new-sibling-view`, FOLDERS], 'Cmd+Option+Enter');
  await page.keyboard.type('New note after parent');
  assert.deepEqual((await shown(page, 'New note')).notes.at(-1), ['New note after parent', null], 'Cmd+Option+Enter: the new note is one level out');

  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  assert.deepEqual(await requestsOf(page, 'Enter', ['Meta']), ['/api2/notes/new-view', FOLDERS], 'Cmd+Enter with no note being edited');
  await page.keyboard.type('New note top');
  const top = await shown(page, 'New note');
  assert.deepEqual(top.notes[0], ['New note top', null], 'Cmd+Enter with no note being edited: the new note is at the top');
  assert.equal(top.edited, 'New note top');
}

// Typing just before the shortcut is saved first, in a request of its own.
async function typedBeforeCase(page, ids) {
  await clickInto(page, ids.parent);
  await page.keyboard.press('End');
  await page.keyboard.type(' typed');
  const parent = `/api2/notes/${ids.parent}`;
  assert.deepEqual(await requestsOf(page, 'Enter', ['Meta', 'Shift']),
    [`${parent}/save`, `${parent}/new-child-view`, FOLDERS], 'typed, then Cmd+Shift+Enter');
  await page.keyboard.type('New note second child');
  assert.ok((await shown(page, 'New note')).notes.some(([text]) => text === 'New note parent typed'), 'the typing stays in the note it was typed in');
}

// Text that arrives with no key press while the request is out belongs to the note it was put in.
async function insertedMeanwhileCase(page, ids) {
  await clickInto(page, ids.dictation);
  await page.evaluate(() => {
    const realFetch = window.fetch;
    const hold = {isWaiting: false, release: null};
    const released = new Promise(resolve => { hold.release = resolve; });
    window.newNoteHold = hold;
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (/\/new-sibling(-view$|\/)/.test(url)) {
        window.fetch = realFetch;
        hold.isWaiting = true;
        await released;
      }
      return realFetch(input, init);
    };
  });
  await page.keyboard.press('End');
  await pressShortcut(page, 'Enter', ['Meta']);
  await page.waitForFunction(() => window.newNoteHold.isWaiting);
  // One at a time: Firefox's driver sends no more at once.
  for (const character of ' dictated') await page.keyboard.sendCharacter(character);
  await page.evaluate(() => window.newNoteHold.release());
  await waitForAppFinished(page);
  await page.keyboard.type('Dictation sibling');
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  const expected = [['Dictation note dictated', null], ['Dictation sibling', null]];
  assert.deepEqual((await shown(page, 'Dictation')).notes, expected, 'dictated while the request was out');
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitForAppFinished(page);
  assert.deepEqual((await shown(page, 'Dictation')).notes, expected, 'dictated while the request was out, after a reload');
}

// The answer lost on its way back: the note is made once and shows in the list. Which one it is is
// not known, so nothing opens, and the note being edited stays open with its caret.
async function lostAnswerCase(page, ids) {
  await clickInto(page, ids.dictation);
  await page.keyboard.press('End');
  const before = await rootIds(page);
  await page.evaluate(() => {
    const realFetch = window.fetch;
    window.newNoteSends = 0;
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (!url.endsWith('/new-sibling-view')) return realFetch(input, init);
      window.newNoteSends += 1;
      const answer = await realFetch(input, init);
      if (window.newNoteSends > 1) return answer;
      throw new TypeError('Failed to fetch');
    };
  });
  await pressShortcut(page, 'Enter', ['Meta']);
  await page.waitForFunction(count => document.querySelectorAll('#notes-container > .note').length > count, {}, before.length);
  await waitForAppFinished(page);
  const made = (await rootIds(page)).filter(id => !before.includes(id));
  assert.equal(made.length, 1, 'lost answer: one note is made');
  assert.equal(await page.evaluate(() => window.newNoteSends), 2, 'lost answer: sent again once');
  await page.keyboard.type(' on');
  assert.equal((await shown(page, 'Dictation')).edited, 'Dictation note dictated on', 'lost answer: the note being edited keeps its caret');
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(id);
  }, made[0]);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitForAppFinished(page);
}

function rootIds(page) {
  return page.evaluate(() => [...document.querySelectorAll('#notes-container > .note')].map(note => note.dataset.noteId));
}

export async function checkNewNoteRequests(page) {
  const ids = await createNotes(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitForAppFinished(page);
  await runThenCleanUp('new note requests', async () => {
    await insertedMeanwhileCase(page, ids);
    await lostAnswerCase(page, ids);
    await requestCases(page, ids);
    await typedBeforeCase(page, ids);
    assert.equal(await page.evaluate(() => document.getElementById('fatal-error-overlay')), null);
  }, async () => {
    await page.keyboard.press('Escape');
    await waitForAppFinished(page);
    await page.evaluate(async () => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      const made = [...document.querySelectorAll('#notes-container > .note')]
        .filter(note => /^(New note|Dictation)/.test(note.querySelector(':scope > .note-content').innerText.trim()));
      for (const note of made) await NotesAPI.deleteNote(note.dataset.noteId);
    });
  });
}
