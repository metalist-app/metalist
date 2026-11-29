import assert from 'node:assert/strict';

import {runThenCleanUp} from './suite-outcome.mjs';
import {waitForAppFinished} from './browser-app-idle.mjs';

// A link dragged from a browser (docs/ui/paste-sanitization.md, "A link dropped from a
// browser"; agreed 2026-11-02). On the notes column it becomes a note at the top holding the
// address alone; on a folder of the tree, that note filed in the folder; while a note is being
// edited, the address goes into that note, at the drop point when let go on its text.
//
// A test browser cannot drag from another window, so each drop is played as the browser hands
// one over: a dragover and a drop carrying the link list a real drag carries.

// Wide enough for the tree beside the column (scripts/browser-edge-tab-regressions.mjs).
const WINDOW = {width: 1440, height: 900};
const FOLDER = 'Linkdrop/';
const SITE = 'https://example.com/linkdrop';
const COLUMN = '#notes-container';
const DROP_TIMEOUT_MS = 20000;

async function idle(page) {
  await waitForAppFinished(page);
}

// "Reading list", in the folder, so the tree has the folder to drop on.
async function createFixture(page) {
  return page.evaluate(async folder => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const note = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(note.id, '<p>Reading list</p>', folder);
    return note.id;
  }, FOLDER);
}

async function deleteDropped(page, fixtureId) {
  await page.evaluate(async ({site, fixtureId}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const made = [...document.querySelectorAll('#notes-container > .note')]
      .filter(note => note.textContent.includes(site)).map(note => note.dataset.noteId);
    for (const id of new Set([...made, fixtureId])) await NotesAPI.deleteNote(id);
  }, {site: SITE, fixtureId});
}

async function reload(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
}

function middleOf(page, selector) {
  return page.$eval(selector, node => {
    const box = node.getBoundingClientRect();
    return {x: box.left + box.width / 2, y: box.top + box.height / 2};
  });
}

// Plays a drag over `selector`, let go at `point`. `types`: what the drag carries. `fromThisPage`: the drag began on a link of MetaList's own.
// Says whether MetaList took the dragover and the drop, and which tree rows were marked.
function drop(page, {selector, point, types, fromThisPage}) {
  return page.evaluate(({selector, point, types, fromThisPage}) => {
    const target = document.querySelector(selector);
    const transfer = new DataTransfer();
    for (const [type, value] of Object.entries(types)) transfer.setData(type, value);
    const at = {clientX: point.x, clientY: point.y, bubbles: true, cancelable: true, dataTransfer: transfer};
    if (fromThisPage) document.querySelector('#notes-container .note-content').dispatchEvent(new DragEvent('dragstart', at));
    const over = new DragEvent('dragover', at);
    target.dispatchEvent(over);
    const marked = [...document.querySelectorAll('#virtual-folders .is-drop-target')]
      .map(row => row.dataset.virtualFolder);
    const dropped = new DragEvent('drop', at);
    target.dispatchEvent(dropped);
    if (fromThisPage) document.querySelector('#notes-container .note-content').dispatchEvent(new DragEvent('dragend', at));
    return {tookOver: over.defaultPrevented, tookDrop: dropped.defaultPrevented, marked};
  }, {selector, point, types, fromThisPage});
}

async function linkDrop(page, selector, uriList) {
  return drop(page, {selector, point: await middleOf(page, selector), types: {'text/uri-list': uriList, 'text/plain': uriList}, fromThisPage: false});
}

// The root notes from the top: their text, folders and whether they are in sight.
function roots(page) {
  return page.$$eval('#notes-container > .note', notes => notes.map(note => {
    const box = note.getBoundingClientRect();
    return {
      id: note.dataset.noteId,
      text: note.querySelector(':scope > .note-content').textContent.trim(),
      folders: note.dataset.noteTags.split(/\s+/).filter(tag => tag.endsWith('/')),
      inSight: box.top >= 0 && box.bottom <= window.innerHeight,
    };
  }));
}

function savedText(page, noteId) {
  return page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const answer = await NotesAPI.getFloatingNote(noteId, '');
    const holder = document.createElement('div');
    holder.innerHTML = answer.notes[noteId].content;
    return holder.textContent.trim();
  }, noteId);
}

function editedNoteId(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.isEditing ? mode.currentNoteId : null;
  });
}

async function untilRootCount(page, count) {
  await page.waitForFunction(expected => document.querySelectorAll('#notes-container > .note').length === expected,
    {timeout: DROP_TIMEOUT_MS}, count);
  await idle(page);
}

async function onTheColumn(page) {
  const before = await roots(page);
  const taken = await linkDrop(page, COLUMN, `${SITE}/column?id=7&utm_source=newsletter&utm_medium=email`);
  assert.deepEqual(taken, {tookOver: true, tookDrop: true, marked: []}, 'column: MetaList takes the link');
  await untilRootCount(page, before.length + 1);
  const after = await roots(page);
  // A web link shows as its page's title once fetched; the test server fetches nothing.
  assert.equal(after[0].text.includes(`${SITE}/column?id=7`), true, 'column: a new note at the top holds the link');
  assert.equal(await savedText(page, after[0].id), `${SITE}/column?id=7`, 'column: the note holds the address alone, its tracking parameters gone');
  assert.deepEqual({folders: after[0].folders, inSight: after[0].inSight, editing: await editedNoteId(page)},
    {folders: [], inSight: true, editing: null}, 'column: in no folder, in sight, not left open');
  assert.deepEqual(after.slice(1).map(note => note.id), before.map(note => note.id), 'column: the other notes stay in their order');
}

async function onAFolder(page) {
  const before = await roots(page);
  const row = `#virtual-folders [data-virtual-folder="${FOLDER}"]`;
  const taken = await linkDrop(page, row, `${SITE}/folder`);
  assert.deepEqual(taken, {tookOver: true, tookDrop: true, marked: [FOLDER]}, 'folder: MetaList takes the link and marks the folder');
  await untilRootCount(page, before.length + 1);
  const after = await roots(page);
  assert.equal(await savedText(page, after[0].id), `${SITE}/folder`, 'folder: a new note at the top holds the link');
  assert.deepEqual({folders: after[0].folders, editing: await editedNoteId(page)}, {folders: [FOLDER], editing: null},
    'folder: the note is in exactly that folder, not left open');
  const count = await page.$eval(`${row} .virtual-folder-count`, node => node.textContent.trim());
  assert.equal(count, '(2)', 'folder: its count shows the new note at once');
}

async function severalLinks(page) {
  const before = await roots(page);
  const taken = await linkDrop(page, COLUMN, `# three tabs\r\n${SITE}/first\r\n${SITE}/second\r\n${SITE}/third\r\n`);
  assert.equal(taken.tookDrop, true, 'several: MetaList takes the links');
  await untilRootCount(page, before.length + 3);
  const after = await roots(page);
  const made = [];
  for (const note of after.slice(0, 3)) made.push(await savedText(page, note.id));
  assert.deepEqual(made, [`${SITE}/first`, `${SITE}/second`, `${SITE}/third`], 'several: a note for each link, in the order given');
  assert.equal(after[0].inSight, true, 'several: the first is in sight');
  assert.equal(await editedNoteId(page), null, 'several: none is left open');
}

async function notTaken(page) {
  const before = await roots(page);
  const cases = [
    ['a javascript: link', COLUMN, {'text/uri-list': 'javascript:alert(1)', 'text/plain': 'javascript:alert(1)'}, false, true],
    ['a file: link', COLUMN, {'text/uri-list': 'file:///tmp/notes.txt'}, false, true],
    ['dragged text', COLUMN, {'text/plain': `${SITE}/as-text`}, false, false],
    ['a link dragged from MetaList itself', COLUMN, {'text/uri-list': `${SITE}/own`}, true, false],
    ['a link over the search box', '#search-input', {'text/uri-list': `${SITE}/search`}, false, false],
  ];
  for (const [name, selector, types, fromThisPage, tookOver] of cases) {
    const taken = await drop(page, {selector, point: await middleOf(page, selector), types, fromThisPage});
    // Before the drop a browser says only that a link list is dragged, not what is in it.
    assert.deepEqual({tookOver: taken.tookOver, tookDrop: taken.tookDrop}, {tookOver, tookDrop: false}, `${name}: left to the browser`);
  }
  await idle(page);
  assert.deepEqual((await roots(page)).map(note => note.id), before.map(note => note.id), 'not taken: no note is made');
}

async function editReadingList(page, fixtureId) {
  const content = `#notes-container > .note[data-note-id="${fixtureId}"] > .note-content`;
  await page.$eval(content, node => node.scrollIntoView({block: 'center'}));
  await page.click(`${content} p`);
  await page.waitForFunction(selector => document.querySelector(selector).getAttribute('contenteditable') === 'true', {}, content);
  await idle(page);
  return content;
}

async function intoAnEditedNote(page, fixtureId) {
  const content = await editReadingList(page, fixtureId);
  const before = await roots(page);
  // Let go between "Reading" and " list".
  const point = await page.$eval(`${content} p`, paragraph => {
    const text = paragraph.firstChild;
    const range = document.createRange();
    range.setStart(text, 'Reading'.length);
    range.setEnd(text, 'Reading'.length);
    const box = range.getBoundingClientRect();
    return {x: box.left, y: box.top + box.height / 2};
  });
  const taken = await drop(page, {selector: `${content} p`, point, types: {'text/uri-list': `${SITE}/inside?utm_source=x`}, fromThisPage: false});
  assert.deepEqual(taken, {tookOver: true, tookDrop: true, marked: []}, 'edited note: MetaList takes the link');
  await page.waitForFunction((selector, site) => document.querySelector(selector).textContent.includes(site),
    {timeout: DROP_TIMEOUT_MS}, content, SITE);
  await idle(page);
  assert.equal(await savedText(page, fixtureId), `Reading${SITE}/inside list`, 'edited note: the link goes in at the drop point, and is saved');
  assert.equal(await editedNoteId(page), fixtureId, 'edited note: it is still being edited');
  assert.deepEqual((await roots(page)).map(note => note.id), before.map(note => note.id), 'edited note: no note is made');

  // On a folder of the tree while the note is edited: into the note, as dropped files go.
  const onFolder = await linkDrop(page, `#virtual-folders [data-virtual-folder="${FOLDER}"]`, `${SITE}/while-editing`);
  assert.deepEqual(onFolder, {tookOver: true, tookDrop: true, marked: []}, 'edited note, on a folder: taken, no folder marked');
  await page.waitForFunction((selector, link) => document.querySelector(selector).textContent.includes(link),
    {timeout: DROP_TIMEOUT_MS}, content, `${SITE}/while-editing`);
  await idle(page);
  assert.deepEqual((await roots(page)).map(note => note.id), before.map(note => note.id), 'edited note, on a folder: no note is made');
  assert.equal((await savedText(page, fixtureId)).includes(`${SITE}/while-editing`), true, 'edited note, on a folder: the link is in the note, saved');
  await page.keyboard.press('Escape');
  await idle(page);
}

export async function checkLinkDrop(page) {
  const viewportBefore = page.viewport();
  await page.setViewport(WINDOW);
  const fixtureId = await createFixture(page);
  const failures = [];
  await runThenCleanUp('link drop', async () => {
    await reload(page);
    const row = `#virtual-folders [data-virtual-folder="${FOLDER}"]`;
    if (await page.$(row) === null || !await page.$eval(row, node => node.getClientRects().length > 0)) {
      await page.click('#virtual-folders-button');
      await idle(page);
    }
    for (const check of [onTheColumn, onAFolder, severalLinks, notTaken, intoAnEditedNote]) {
      try {
        await check(page, fixtureId);
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failures.push(error.message);
        await reload(page);
      }
    }
    assert.deepEqual(failures, [], `link drop failures:\n${failures.join('\n')}`);
  }, async () => {
    await reload(page);
    await deleteDropped(page, fixtureId);
    await page.setViewport(viewportBefore);
    await reload(page);
  });
}
