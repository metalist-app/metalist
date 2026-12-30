import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished, waitForPageSettled } from './browser-app-idle.mjs';

// The list's pictures load as they come near (docs/design/hosted-search-stall.md, "Pictures load
// as they come near"). A reload fetches only those within two windows of what shows; the rest keep
// exactly the space their picture will take, so nothing moves when it comes: not in the list, not
// after a jump, not for any shape, size tag or window width. A picture whose size its file does
// not say loads at once. Every download is held back until the test lets it through, as a slow
// connection does.

const DOWNLOAD_PATH = /\/files\/([0-9a-f-]{36})\/download$/;
const WINDOWS = [{width: 1100, height: 700}, {width: 520, height: 700}];
// Windows above and below what shows in which a picture is near (file-image-preview-service.js).
const NEAR_WINDOWS = 2;
const SAME_SIZE_NOTES = 14;
const PLACE_DECIMALS = 2;
const EXIF_TURNED_RIGHT = 6;
const TAG = 'picturesnear';

// Each picture's shape, how its note shows it, and whether its file says its size.
const SHAPES = [
  {name: 'small', width: 64, height: 48, tags: '', isFolded: false, type: 'image/png'},
  {name: 'tall', width: 300, height: 900, tags: '', isFolded: false, type: 'image/jpeg'},
  {name: 'wide', width: 1600, height: 1000, tags: '', isFolded: false, type: 'image/jpeg'},
  {name: 'odd', width: 517, height: 311, tags: '', isFolded: false, type: 'image/webp'},
  {name: 'turned', width: 400, height: 300, tags: '', isFolded: false, type: 'image/jpeg', turned: true},
  {name: 'half', width: 700, height: 333, tags: '@size=0.5', isFolded: false, type: 'image/png'},
  {name: 'double', width: 101, height: 77, tags: '@size=2.0', isFolded: false, type: 'image/png'},
  {name: 'folded', width: 700, height: 333, tags: '', isFolded: true, type: 'image/png'},
];

async function makeNotes(page) {
  return page.evaluate(async ({shapes, count, turnedRight, tag}) => {
    const {NotesAPI, FilesAPI} = await import('/static/js/modules/api-client.js');
    // Each picture's contents differ, as the same contents are stored once.
    let shade = 0;
    const drawn = async ({width, height, type}) => {
      const canvas = Object.assign(document.createElement('canvas'), {width, height});
      const context = canvas.getContext('2d');
      shade += 1;
      context.fillStyle = `rgb(${shade * 7}, 120, 200)`;
      context.fillRect(0, 0, width, height);
      return new Promise(resolve => canvas.toBlob(resolve, type));
    };
    // A camera's note that the photo is shown a quarter turn to the right, put after the JPEG's start.
    const asTurned = async blob => {
      const orientation = [0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turnedRight, 0, 0];
      const exif = [...'Exif\0\0MM'].map(character => character.charCodeAt(0)).concat([0, 42, 0, 0, 0, 8, 0, 1], orientation, [0, 0, 0, 0]);
      const segment = new Uint8Array([0xFF, 0xE1, 0, exif.length + 2, ...exif]);
      return new Blob([blob.slice(0, 2), segment, blob.slice(2)], {type: blob.type});
    };
    const uploaded = async (blob, name) => (await FilesAPI.uploadFile(new File([blob], name, {type: blob.type}))).file_id;
    const noteWith = async (html, tags) => {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, html, `${tag} ${tags}`.trim());
      return note.id;
    };
    const made = [];
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="60"><rect width="90" height="60"/></svg>';
    const drawing = await uploaded(new Blob([svg], {type: 'image/svg+xml'}), 'drawing.svg');
    // A new note goes to the top: the last made is the first shown.
    const unsaid = {name: 'unsaid', fileId: drawing, noteId: await noteWith(`<p>Last</p><p>![[${drawing}]]</p>`, '')};
    for (const shape of shapes) {
      let blob = await drawn(shape);
      if (shape.turned === true) blob = await asTurned(blob);
      const fileId = await uploaded(blob, `${shape.name}`);
      const noteId = await noteWith(`<p>${shape.name}</p><p>![[${fileId}]]</p><p>under it</p>`, shape.tags);
      if (shape.isFolded) await NotesAPI.setCollapsedBulk([noteId], true);
      made.push({name: shape.name, fileId, noteId});
    }
    // A note shown inside another shows its picture there.
    const wide = made.find(({name}) => name === 'wide');
    made.push({name: 'embedded', fileId: wide.fileId, noteId: await noteWith(`<p>A trip</p><p>![[${wide.noteId}]]</p>`, '')});
    for (let index = 0; index < count; index += 1) {
      const fileId = await uploaded(await drawn({width: 500, height: 400, type: 'image/png'}), `photo-${index}.png`);
      made.push({name: `photo-${index}`, fileId, noteId: await noteWith(`<p>Photo ${index}</p><p>![[${fileId}]]</p>`, '')});
    }
    return [unsaid, ...made];
  }, {shapes: SHAPES, count: SAME_SIZE_NOTES, turnedRight: EXIF_TURNED_RIGHT, tag: TAG});
}

// From the next load on, each picture's download is counted and waits for letDownloadsThrough.
function holdDownloads(page) {
  return page.evaluateOnNewDocument(pathSource => {
    const realFetch = window.fetch;
    const path = new RegExp(pathSource);
    const downloads = {asked: [], letThrough: null};
    const opened = new Promise(resolve => { downloads.letThrough = resolve; });
    window.__downloads = downloads;
    window.fetch = async (input, init) => {
      const {pathname} = new URL(typeof input === 'string' ? input : input.url, location.href);
      const found = path.exec(pathname);
      if (found === null) return realFetch(input, init);
      downloads.asked.push(found[1]);
      await opened;
      return realFetch(input, init);
    };
  }, DOWNLOAD_PATH.source);
}

const letDownloadsThrough = page => page.evaluate(() => window.__downloads.letThrough());
const downloadsAsked = page => page.evaluate(() => window.__downloads.asked);

// Every picture of the list: where its frame is on the page, and where its note ends. A place on
// the page is a place in the window plus the scroll: added up again after a scroll, the same place
// differs in its fourth decimal (Firefox), so places are read to a hundredth of a pixel.
function pictures(page) {
  return page.evaluate(decimals => [...document.querySelectorAll('#notes-container .note-file-image-embed')].map(embed => {
    const box = embed.querySelector('.note-file-image-preview-frame').getBoundingClientRect();
    const note = embed.closest('.note').getBoundingClientRect();
    const read = length => Number(length.toFixed(decimals));
    return {
      noteId: embed.closest('.note').dataset.noteId, fileId: embed.dataset.fileRefId, state: embed.dataset.previewState,
      place: {
        left: read(box.left), top: read(box.top + window.scrollY), width: read(box.width), height: read(box.height),
        noteBottom: read(note.bottom + window.scrollY),
      },
    };
  }), PLACE_DECIMALS);
}

const placesOf = (shown, names) => Object.fromEntries(shown.map(({noteId, place}) => [names.get(noteId), place]));

// The test makes its notes past the page, as another view does: the page shows them with its next
// status check, and keeps the note at the window's top where it is (docs/ui/interaction-principles.md).
// Gone to the top before the last of them came, the page was moved down again by those above, and
// its place was never saved as the top (GitHub, Firefox, 2026-12-28). A new note goes to the top of
// the list, so once the newest shows with its picture, every earlier change does.
async function waitUntilNotesShow(page, made) {
  const newest = made.at(-1).noteId;
  await page.waitForSelector(`#notes-container .note[data-note-id="${newest}"] .note-file-image-embed`);
  await waitForAppFinished(page);
}

// The page saves its place about once a second, and a reload returns to the saved one.
async function goToTopAndSaveIt(page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForFunction(async () => {
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const answer = await fetch('/api2/notes/tab-state', {headers: buildSessionHeaders(false), cache: 'no-store'});
    const {tabs} = await answer.json();
    // A tab never scrolled is not saved, and opens at its top.
    return !(mode.activeTabId in tabs) || tabs[mode.activeTabId].scrollY === 0;
  });
  await waitForAppFinished(page);
  assert.equal(await page.evaluate(() => window.scrollY), 0, 'the page is still at its top');
}

async function reloadAndHoldDownloads(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
}

async function reloadHoldingDownloads(page) {
  await reloadAndHoldDownloads(page);
  // The pictures on screen are asked for, and wait.
  await page.waitForFunction(() => window.__downloads.asked.length > 0);
}

// Case 1: a reload at the top fetches the near pictures and the one whose size is unsaid.
async function onlyNearPicturesAreFetched(page, made) {
  const near = await page.evaluate(windows => [...document.querySelectorAll('#notes-container .note-file-image-embed')]
    .filter(embed => {
      const box = embed.getBoundingClientRect();
      const reach = windows * window.innerHeight;
      return box.bottom >= -reach && box.top <= window.innerHeight + reach;
    }).map(embed => embed.dataset.fileRefId), NEAR_WINDOWS);
  const unsaid = made.find(({name}) => name === 'unsaid').fileId;
  await letDownloadsThrough(page);
  await waitForAppFinished(page);
  const asked = await downloadsAsked(page);
  assert.deepEqual([...asked].sort(), [...new Set([...near, unsaid])].sort(), 'the near pictures, each once, and the one of unsaid size');
  assert.ok(asked.length < made.length, `not every picture: ${asked.length} of ${made.length}`);
  const shown = await pictures(page);
  for (const {fileId, state} of shown) {
    assert.equal(state, asked.includes(fileId) ? 'loaded' : 'waiting');
  }
}

// Case 2: whatever its shape, a picture takes exactly the space kept for it.
async function spaceKeptIsThePicturesOwn(page, names) {
  const before = placesOf(await pictures(page), names);
  await letDownloadsThrough(page);
  await waitForAppFinished(page);
  // A person scrolls to the end: every picture comes near on the way.
  const step = await page.evaluate(() => window.innerHeight);
  for (let y = 0; y < await page.evaluate(() => document.documentElement.scrollHeight); y += step) {
    await page.evaluate(top => window.scrollTo(0, top), y);
    await waitForAppFinished(page);
  }
  const shown = await pictures(page);
  assert.deepEqual([...new Set(shown.map(({state}) => state))], ['loaded'], 'every picture passed has come');
  const after = placesOf(shown, names);
  // The unsaid one is the last: its own frame changes, and nothing is under it.
  delete before.unsaid;
  delete after.unsaid;
  assert.deepEqual(after, before, 'each picture is where its space was, to the pixel');
}

// Case 3: a jump to a far note shows it where it stays, its pictures and those passed coming after.
async function aJumpStaysWhereItLanded(page, noteId) {
  await page.evaluate(id => {
    const note = document.querySelector(`#notes-container .note[data-note-id="${id}"]`);
    window.scrollBy(0, note.getBoundingClientRect().top - window.innerHeight / 2);
  }, noteId);
  await page.waitForFunction(id => document.querySelector(`.note[data-note-id="${id}"] .note-file-image-embed`).dataset.previewState === 'loading', {}, noteId);
  const place = () => page.evaluate(id => ({
    top: document.querySelector(`#notes-container .note[data-note-id="${id}"]`).getBoundingClientRect().top, scrollY: window.scrollY,
  }), noteId);
  const landed = await place();
  await letDownloadsThrough(page);
  await waitForAppFinished(page);
  assert.deepEqual(await place(), landed, 'the note jumped to has not moved');
  const state = await page.$eval(`.note[data-note-id="${noteId}"] .note-file-image-embed`, embed => embed.dataset.previewState);
  assert.equal(state, 'loaded');
}

const tabRow = tabId => `#search-contexts-list .tab-context-item[data-tab-id="${tabId}"]`;

async function pressInTabList(page, tabId, part) {
  const zone = await (await page.$('#tab-hover-zone')).boundingBox();
  await page.mouse.move(zone.x + zone.width / 2, zone.y + zone.height / 2);
  await page.waitForSelector(`${tabRow(tabId)} ${part}`, {visible: true});
  await waitForAppFinished(page);
  await page.click(`${tabRow(tabId)} ${part}`);
  await waitForAppFinished(page);
}

const activeTabId = page => page.evaluate(async () => {
  const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
  return mode.activeTabId;
});

// Case 4: a duplicated tab's pictures come when they are near, as the first one's do.
async function aDuplicatedTabLoadsItsOwn(page, noteId) {
  await letDownloadsThrough(page);
  await waitForAppFinished(page);
  const first = await activeTabId(page);
  await pressInTabList(page, first, '.duplicate-context');
  const second = await activeTabId(page);
  assert.notEqual(second, first, 'the duplicate shows');
  const picture = `#notes-container .note[data-note-id="${noteId}"] .note-file-image-embed`;
  assert.equal(await page.$eval(picture, embed => embed.dataset.previewState), 'waiting', 'far down, it waits');
  await page.$eval(picture, embed => embed.scrollIntoView({block: 'center'}));
  await page.waitForFunction(selector => document.querySelector(selector).dataset.previewState === 'loaded', {}, picture);
  await waitForAppFinished(page);
  await pressInTabList(page, first, '.tab-context-query');
  await page.evaluate(async tabId => {
    const {deleteTabOnServer} = await import('/static/js/modules/mode-manager/services/tab-state-service.js');
    await deleteTabOnServer(tabId);
  }, second);
}

// Case 5: folded notes with pictures not fetched yet all open at once, each at its final height.
async function unfoldedNotesKeepTheirPicturesSpace(page, names) {
  const runCommand = name => page.evaluate(async name => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette[name]();
  }, name);
  await letDownloadsThrough(page);
  await runCommand('collapseAll');
  await waitForAppFinished(page);
  await reloadAndHoldDownloads(page);
  await waitForAppFinished(page);
  assert.deepEqual(await downloadsAsked(page), [], 'a folded note that shows only its text fetches no picture');
  await runCommand('expandAll');
  await waitForPageSettled(page);
  await spaceKeptIsThePicturesOwn(page, names);
}

export async function checkPictureLoading(page) {
  const viewport = page.viewport();
  await page.setViewport(WINDOWS[0]);
  const made = await makeNotes(page);
  const names = new Map(made.map(({name, noteId}) => [noteId, name]));
  const held = await holdDownloads(page);
  await runThenCleanUp('picture loading', async () => {
    await waitUntilNotesShow(page, made);
    await goToTopAndSaveIt(page);
    await reloadHoldingDownloads(page);
    await onlyNearPicturesAreFetched(page, made);
    for (const size of WINDOWS) {
      await goToTopAndSaveIt(page);
      await page.setViewport(size);
      await waitForAppFinished(page);
      await reloadHoldingDownloads(page);
      await spaceKeptIsThePicturesOwn(page, names);
    }
    await goToTopAndSaveIt(page);
    await reloadHoldingDownloads(page);
    await aJumpStaysWhereItLanded(page, made.find(({name}) => name === 'tall').noteId);
    await goToTopAndSaveIt(page);
    await reloadHoldingDownloads(page);
    await aDuplicatedTabLoadsItsOwn(page, made.find(({name}) => name === 'wide').noteId);
    await goToTopAndSaveIt(page);
    await reloadHoldingDownloads(page);
    await unfoldedNotesKeepTheirPicturesSpace(page, names);
  }, async () => {
    await page.removeScriptToEvaluateOnNewDocument(held.identifier);
    await page.setViewport(viewport);
    await page.reload();
    await page.waitForSelector('[data-app-ready="true"]');
    await page.evaluate(async ids => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of ids) await NotesAPI.deleteNote(id);
    }, made.map(({noteId}) => noteId));
  });
}
