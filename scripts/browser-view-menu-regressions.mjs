import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';

// The menu past the notes (right-click beside the list, not on a note) fits a window 800 px
// tall without scrolling (agreed 2026-10-25): related actions sit in submenus, as Move does in
// the note menu. Checked in its longest form: a note copied and the list scrolled to the
// middle, so Add and Go to each hold all their actions.

const WINDOW = {width: 1280, height: 800};
const NOTE_COUNT = 40;
// Past the notes: right of the list, left of the floating buttons.
const BESIDE_LIST_X = 1150;
const BESIDE_LIST_Y = 400;
// One note's words, so the list is short; the click is well below it, under the list's column.
const SHORT_LIST_QUERY = '"note 7"';
const SHORT_LIST_MOST_NOTES = 5;
const BELOW_LIST_X = 640;
const BELOW_LIST_Y = 700;
const FRAMES_TO_SETTLE = 3;
// Add or Remove Tag… since 2026-11-11 (docs/ui/command-palette.md).
const EXPECTED_ROWS = [
  'Add', 'Undo', 'Redo', 'Go to', 'Outline', 'Add or Remove Tag…', 'Replace Text Everywhere…', 'View', 'Sort by', 'Date Range', 'Notes with Files', 'Notes with Links', 'Themes',
  'Open', 'Export & Print', 'Log Out…',
];

async function settle(page) {
  await page.evaluate(frames => new Promise(resolve => {
    const step = left => (left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
    step(frames);
  }), FRAMES_TO_SETTLE);
}

async function idle(page) {
  await waitForAppFinished(page);
  await settle(page);
}

async function seedNotes(page) {
  return page.evaluate(async count => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const ids = [];
    for (let index = 0; index < count; index += 1) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>View menu note ${index}</p>`, '');
      ids.push(note.id);
    }
    return ids;
  }, NOTE_COUNT);
}

async function clickMenuItem(page, label) {
  const item = await page.evaluateHandle(text => [...document.querySelectorAll('#context-menu.is-visible .context-menu-item')]
    .find(node => node.querySelector('.context-menu-item-label').textContent.trim() === text), label);
  if (item.asElement() === null) {
    const offered = await page.evaluate(() => [...document.querySelectorAll('#context-menu.is-visible .context-menu-item-label')]
      .map(node => node.textContent.trim()));
    assert.fail(`the menu offers ${label} (it offers ${JSON.stringify(offered)})`);
  }
  await item.asElement().click();
  await idle(page);
}

async function copyANote(page) {
  const box = await page.evaluate(() => {
    // Below the search controls, which float over the notes at the top.
    const controlsBottom = document.querySelector('.controls').getBoundingClientRect().bottom;
    const inView = [...document.querySelectorAll('.note > .note-content')]
      .find(node => node.getBoundingClientRect().top > controlsBottom && node.getBoundingClientRect().bottom < window.innerHeight);
    const rect = inView.getBoundingClientRect();
    const point = {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
    const hit = document.elementFromPoint(point.x, point.y);
    return {...point, onNote: inView.contains(hit), hit: hit === null ? null : `${hit.tagName}.${hit.className}`,
      rect: [rect.left, rect.top, rect.width, rect.height], scrollY: window.scrollY};
  });
  assert.equal(box.onNote, true, `the point to right-click is on the note (${JSON.stringify(box)})`);
  await page.mouse.click(box.x, box.y, {button: 'right'});
  await page.waitForSelector('#context-menu.is-visible');
  await clickMenuItem(page, 'Copy Note');
}

async function fitCase(page) {
  await page.evaluate(() => window.scrollTo(0, (document.documentElement.scrollHeight - window.innerHeight) / 2));
  await idle(page);
  await copyANote(page);
  await page.mouse.click(BESIDE_LIST_X, BESIDE_LIST_Y, {button: 'right'});
  await page.waitForSelector('#context-menu.is-visible');
  await settle(page);
  const menu = await page.$eval('#context-menu', node => {
    const rect = node.getBoundingClientRect();
    return {
      rows: [...node.querySelectorAll(':scope .context-menu-item-label')].map(label => label.textContent.trim()),
      top: rect.top, bottom: rect.bottom,
      scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
    };
  });
  assert.deepEqual(menu.rows, EXPECTED_ROWS, 'the menu past the notes shows its groups');
  assert.equal(menu.scrollHeight, menu.clientHeight, 'the menu past the notes does not scroll');
  assert.equal(menu.top >= 0 && menu.bottom <= WINDOW.height, true, 'the menu past the notes fits the window');
  await page.keyboard.press('Escape');
  await idle(page);
}

// The empty page below a short list is past the notes too (the maintainer, 2026-11-09).
async function belowTheListCase(page) {
  await page.click('#search-input');
  await page.keyboard.type(SHORT_LIST_QUERY);
  await page.waitForFunction(limit => {
    const shown = document.querySelectorAll('#notes-container .note').length;
    return shown > 0 && shown <= limit;
  }, {}, SHORT_LIST_MOST_NOTES);
  await idle(page);
  const below = await page.evaluate(({x, y}) => {
    const lastNote = [...document.querySelectorAll('#notes-container .note')].at(-1).getBoundingClientRect();
    const element = document.elementFromPoint(x, y);
    return {lastNoteBottom: lastNote.bottom, isOnNotesContainer: element.closest('#notes-container') !== null};
  }, {x: BELOW_LIST_X, y: BELOW_LIST_Y});
  assert.ok(below.lastNoteBottom < BELOW_LIST_Y, `the list ends above the click (at ${below.lastNoteBottom})`);
  assert.equal(below.isOnNotesContainer, false, 'the click lands on the empty page, not the list');
  await page.mouse.click(BELOW_LIST_X, BELOW_LIST_Y, {button: 'right'});
  await page.waitForSelector('#context-menu.is-visible');
  const offered = await page.$$eval('#context-menu.is-visible .context-menu-item-label', labels => labels.map(label => label.textContent.trim()));
  assert.ok(offered.includes('Notes with Files'), `the view menu opens below the list (it offers ${JSON.stringify(offered)})`);
  await page.keyboard.press('Escape');
  await idle(page);
}

export async function checkViewMenu(page) {
  await page.setViewport(WINDOW);
  const noteIds = await seedNotes(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  await runThenCleanUp('view menu', async () => {
    await fitCase(page);
    await belowTheListCase(page);
  }, async () => {
    await page.evaluate(async ids => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of ids) await NotesAPI.deleteNote(id);
    }, noteIds);
  });
}
