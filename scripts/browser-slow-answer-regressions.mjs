import assert from 'node:assert/strict';
import { waitForAppFinished } from './browser-app-idle.mjs';

// What a click shows never waits for the server (docs/design/hosted-search-stall.md, "Network audit",
// row 7; 2026-12-24): a menu opens with what the page knows, and the server's answer fills in the
// rest without moving a row that already showed. A command runs, and a setting shows, while its save
// is still on its way. Each case holds the server's answer back until the test lets it through, as a
// slow connection does.

const KINDS = '/notes/file-filter-kinds';
const TAG_DETAILS = '/notes/tag-details';
const SEARCH_TAG_DETAILS = '/notes/search-tag-details';
const MAY_SUGGEST = '/tag-suggestions/availability';
const USAGE = '/client-state/command-palette-usage';
const PREFERENCES = '/client-state/preferences';
const AI_ROW = 'Suggest Tags with AI';
const TAG = 'slowanswers';
const ROOMY_WINDOW_PX = 900;

// Holds every answer from an address ending in `ending`: the server's own, or `answer` in its place.
const SERVERS_OWN = 'the server\'s own';
async function holdAnswers(page, ending, answer) {
  await page.evaluate((ending, answer, serversOwn) => {
    const realFetch = window.fetch;
    const held = {asked: 0, letThrough: null};
    const opened = new Promise(resolve => { held.letThrough = resolve; });
    window.__held = {held, restore: () => { window.fetch = realFetch; }};
    window.fetch = async (input, init) => {
      const {pathname} = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (!pathname.endsWith(ending)) return realFetch(input, init);
      held.asked += 1;
      const real = answer === serversOwn
        ? realFetch(input, init)
        : Promise.resolve(new Response(JSON.stringify(answer), {status: 200, headers: {'content-type': 'application/json'}}));
      await opened;
      return real;
    };
  }, ending, answer, SERVERS_OWN);
}

const asked = (page, times) => page.waitForFunction(count => window.__held.held.asked === count, {}, times);

async function letAnswersThrough(page) {
  await page.evaluate(() => {
    window.__held.held.letThrough();
    window.__held.restore();
  });
}

// The open menu: each row's text and where it is, and the open submenu's rows.
function menu(page) {
  return page.evaluate(() => {
    const labelsOf = element => [...element.querySelectorAll('.context-menu-item-label')].map(label => label.textContent);
    const root = document.querySelector('.context-menu.is-visible:not(.context-menu-submenu)');
    if (root === null) return null;
    const submenu = document.querySelector('.context-menu-submenu.is-visible');
    return {
      // A row of text only (a tag's facts, the note's dates) has no label.
      rows: [...root.children].map(row => ({
        label: labelsOf(row).join(''), text: row.textContent, isOff: row.disabled === true,
        top: row.getBoundingClientRect().top,
      })),
      top: root.getBoundingClientRect().top,
      bottom: root.getBoundingClientRect().bottom,
      submenu: submenu === null ? null : labelsOf(submenu),
      windowHeight: window.innerHeight,
    };
  });
}

const labels = shown => shown.rows.map(row => row.label);
const rowNamed = (shown, label) => shown.rows.find(row => row.label === label);

async function openMenuAt(page, point) {
  await page.mouse.click(point.x, point.y, {button: 'right'});
  await page.waitForSelector('.context-menu.is-visible');
  return menu(page);
}

async function closeMenu(page) {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.context-menu.is-visible') === null);
}

async function rowPoint(page, label) {
  return page.evaluate(label => {
    const row = [...document.querySelectorAll('.context-menu.is-visible:not(.context-menu-submenu) .context-menu-item')]
      .find(button => button.querySelector('.context-menu-item-label').textContent === label);
    const box = row.getBoundingClientRect();
    return {x: box.left + box.width / 2, y: box.top + box.height / 2};
  }, label);
}

const FILE_ROWS = ['All Notes', 'Any File', 'Images', 'PDFs', 'Markdown Files'];

async function fileKindsCase(page, point) {
  await holdAnswers(page, KINDS, SERVERS_OWN);
  const opened = await openMenuAt(page, point);
  await asked(page, 1);
  assert.equal(labels(opened).includes('Notes with Files'), true, `the whole menu shows at once: ${labels(opened)}`);
  const files = await rowPoint(page, 'Notes with Files');
  await page.mouse.move(files.x, files.y);
  await page.waitForFunction(() => document.querySelector('.context-menu-item.is-submenu-open') !== null);
  assert.equal((await menu(page)).submenu, null, 'its submenu waits for the kinds rather than showing a wrong list');
  await letAnswersThrough(page);
  await page.waitForSelector('.context-menu-submenu.is-visible');
  const filled = await menu(page);
  assert.deepEqual(filled.submenu, FILE_ROWS, 'the submenu opens under the pointer once they are here');
  assert.deepEqual(filled.rows, opened.rows, 'no row of the menu moved');
  await closeMenu(page);
}

// A point beside the notes, over the page itself.
function besideNotes(page) {
  return page.evaluate(() => {
    const box = document.getElementById('notes-container').getBoundingClientRect();
    return {x: box.left - 20, y: Math.min(box.top + 120, window.innerHeight / 3)};
  });
}

function searchBoxEnd(page) {
  return page.$eval('#search-input', input => {
    const box = input.getBoundingClientRect();
    return {x: box.right - 60, y: box.top + box.height / 2};
  });
}

function tagTextIn(page, selector) {
  return page.$eval(selector, input => {
    const box = input.getBoundingClientRect();
    return {x: box.left + Number.parseFloat(getComputedStyle(input).paddingLeft) + 12, y: box.top + box.height / 2};
  });
}

async function enteredTagCase(page, selector, address, firstLine) {
  await holdAnswers(page, address, SERVERS_OWN);
  const opened = await openMenuAt(page, await tagTextIn(page, selector));
  await asked(page, 1);
  assert.deepEqual(labels(opened), ['Edit Tag Relationships…'], 'the action shows at once');
  await letAnswersThrough(page);
  await page.waitForSelector('.context-menu.is-visible .context-menu-explanation');
  const filled = await menu(page);
  assert.equal(filled.rows[0].top, opened.rows[0].top, 'the action stays under the pointer');
  assert.equal(filled.rows[1].text.startsWith(`About this tag${firstLine}`), true, filled.rows[1].text);
  await closeMenu(page);
}

async function startEditing(page, noteId) {
  await page.click(`[data-note-id="${noteId}"] > .note-content`);
  await page.waitForSelector(`.note.editing[data-note-id="${noteId}"] .note-tag-bar-input`);
  await waitForAppFinished(page);
}

async function leaveEditing(page) {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.note.editing') === null);
  await waitForAppFinished(page);
}

function noteTextPoint(page, noteId) {
  return page.$eval(`[data-note-id="${noteId}"] > .note-content`, content => {
    const box = content.getBoundingClientRect();
    return {x: box.right - 40, y: box.top + 12};
  });
}

function assertNoRowMoved(before, after, except) {
  for (const row of before.rows) {
    if (except.includes(row.label) || row.label === '') continue;
    assert.equal(rowNamed(after, row.label).top, row.top, `${row.label} stays where it was`);
  }
}

// The AI's row: missing until the server first allows it, there from the start afterwards, off where
// it is when the server refuses a note it was expected for, and left out of the next menu.
async function editedNoteCase(page, noteId) {
  await startEditing(page, noteId);
  const point = await noteTextPoint(page, noteId);

  await holdAnswers(page, MAY_SUGGEST, {is_available: true});
  const opened = await openMenuAt(page, point);
  await asked(page, 1);
  assert.equal(labels(opened).includes(AI_ROW), false);
  assert.equal(labels(opened).includes('Delete Note'), true, 'the whole menu shows at once');
  await letAnswersThrough(page);
  await page.waitForFunction(label => document.querySelector('.context-menu.is-visible').textContent.includes(label), {}, AI_ROW);
  const allowed = await menu(page);
  assert.equal(labels(allowed).indexOf(AI_ROW), labels(allowed).indexOf('Add Excalidraw Diagram') + 1);
  assertNoRowMoved(opened, allowed, ['Delete Note']);
  await closeMenu(page);

  await holdAnswers(page, MAY_SUGGEST, {is_available: false});
  const expected = await openMenuAt(page, point);
  assert.deepEqual(labels(expected), labels(allowed), 'the next menu has the row from the start');
  await asked(page, 1);
  await letAnswersThrough(page);
  await page.waitForFunction(() => document.querySelector('.context-menu.is-visible .context-menu-item:disabled') !== null);
  const refused = await menu(page);
  assert.equal(rowNamed(refused, AI_ROW).isOff, true, 'refused, the row cannot be chosen');
  assertNoRowMoved(expected, refused, []);
  await closeMenu(page);

  await holdAnswers(page, MAY_SUGGEST, {is_available: false});
  assert.equal(labels(await openMenuAt(page, point)).includes(AI_ROW), false, 'and the next menu leaves it out');
  await asked(page, 1);
  await letAnswersThrough(page);
  await closeMenu(page);
}

// A press that starts before the answer and ends after it still chooses its row.
async function pressAcrossAnswerCase(page, noteId) {
  const point = await noteTextPoint(page, noteId);
  await holdAnswers(page, MAY_SUGGEST, {is_available: true});
  await openMenuAt(page, point);
  await asked(page, 1);
  const copy = await rowPoint(page, 'Copy Note');
  await page.mouse.move(copy.x, copy.y);
  await page.mouse.down();
  await letAnswersThrough(page);
  await page.waitForFunction(label => document.querySelector('.context-menu.is-visible').textContent.includes(label), {}, AI_ROW);
  await page.mouse.up();
  await page.waitForFunction(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.clipboardMode === 'note' && document.querySelector('.context-menu.is-visible') === null;
  });
  await waitForAppFinished(page);
}

// At the window's bottom the menu opens where the row still fits, so nothing moves up for it.
async function windowBottomCase(page, noteId) {
  // The server's last word is that the AI may not be used, so the row is not expected.
  await holdAnswers(page, MAY_SUGGEST, {is_available: false});
  await openMenuAt(page, await noteTextPoint(page, noteId));
  await asked(page, 1);
  await letAnswersThrough(page);
  await page.waitForFunction(() => document.querySelector('.context-menu.is-visible .context-menu-item:disabled') !== null);
  await closeMenu(page);

  await page.evaluate(noteId => {
    const box = document.querySelector(`[data-note-id="${noteId}"] > .note-content`).getBoundingClientRect();
    window.scrollBy(0, box.top - (window.innerHeight - 90));
  }, noteId);
  await waitForAppFinished(page);
  await holdAnswers(page, MAY_SUGGEST, {is_available: true});
  const opened = await openMenuAt(page, await noteTextPoint(page, noteId));
  assert.equal(labels(opened).includes(AI_ROW), false);
  await asked(page, 1);
  await letAnswersThrough(page);
  await page.waitForFunction(label => document.querySelector('.context-menu.is-visible').textContent.includes(label), {}, AI_ROW);
  const grown = await menu(page);
  assert.equal(grown.top, opened.top, 'the menu does not move up');
  assert.equal(grown.bottom <= grown.windowHeight, true, `and all of it shows (${grown.top} to ${grown.bottom} in ${grown.windowHeight})`);
  await closeMenu(page);
}

async function chooseInPalette(page, query, endpointId) {
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.open();
  });
  await page.waitForSelector('#command-palette-input', {visible: true});
  await page.type('#command-palette-input', query);
  await page.waitForFunction(id => {
    const row = document.querySelector('#command-palette-results .command-palette-row.selected');
    return row !== null && row.dataset.endpointId === id;
  }, {}, endpointId);
  await page.keyboard.press('Enter');
}

const COUNT_SETTING = 'pref.show_search_results_count';

async function settingCase(page) {
  const isCountShown = () => page.evaluate(() => document.body.classList.contains('pref-show-search-results-count'));
  const before = await isCountShown();
  await holdAnswers(page, PREFERENCES, SERVERS_OWN);
  await page.evaluate(async (key, value) => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    window.__settingSaved = CommandPalette.applyPreference(key, value);
  }, COUNT_SETTING, !before);
  assert.equal(await isCountShown(), !before, 'the setting shows before the server has it');
  await asked(page, 1);
  await letAnswersThrough(page);
  await page.evaluate(() => window.__settingSaved);
  assert.equal(await isCountShown(), !before);
}

async function commandCase(page) {
  await holdAnswers(page, USAGE, SERVERS_OWN);
  await chooseInPalette(page, 'reminders', 'form.reminders');
  await page.waitForFunction(() => document.getElementById('command-palette-modal').style.display === 'none');
  await asked(page, 1);
  await page.waitForFunction(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.modalStack.length === 1;
  });
  await letAnswersThrough(page);
  await waitForAppFinished(page);
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
}

// The page's 400 modules come in two files (app/services/combined_scripts.py): over a network each
// file more is a wait of its own.
async function scriptFilesCase(page) {
  const scripts = await page.evaluate(() => performance.getEntriesByType('resource')
    .map(entry => new URL(entry.name).pathname).filter(path => path.endsWith('.js'))
    .map(path => path.replace(/^\/static\/v\/[0-9a-f]+\/js\//, ''))
    // Asked for by the suites' own look at whether the page is idle (browser-app-idle.mjs).
    .filter(path => path !== 'modules/mode-manager/services/command-gate-service.js'));
  assert.deepEqual([...new Set(scripts)].sort(), [
    'combined/sign-in.js', 'combined/workspace.js', 'main.js', 'modules/combined-modules.js', 'vendor/dompurify-3.5.0.min.js',
  ], 'the page starts with these scripts and no others');
}

export async function checkSlowAnswers(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await scriptFilesCase(page);
  console.log('PASS the page asks for its scripts in two files');
  await waitForAppFinished(page);
  const noteId = await page.evaluate(async tag => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const ids = [];
    for (let index = 0; index < 14; index += 1) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>Slow answers ${index}</p>`, tag);
      ids.push(note.id);
    }
    return ids.at(-3);
  }, TAG);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitForAppFinished(page);

  await fileKindsCase(page, await besideNotes(page));
  console.log('PASS the menu beside the notes opens before the server names the kinds of file');
  await fileKindsCase(page, await searchBoxEnd(page));
  console.log('PASS so does the search box\'s');
  await page.click('#search-input');
  await page.keyboard.type(TAG);
  await waitForAppFinished(page);
  await enteredTagCase(page, '#search-input', SEARCH_TAG_DETAILS, 'Searching for it finds');
  await page.evaluate(() => document.getElementById('search-input').select());
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  await editedNoteCase(page, noteId);
  await enteredTagCase(page, '.note.editing .note-tag-bar-input', TAG_DETAILS, "You've tagged 14 notes with it");
  console.log('PASS a tag\'s menu and an edited note\'s open at once, and what comes later moves no row');
  await pressAcrossAnswerCase(page, noteId);
  // An edited note's menu is about as tall as the suites' window: here there is room around it.
  const usual = page.viewport();
  await page.setViewport({...usual, height: ROOMY_WINDOW_PX});
  await waitForAppFinished(page);
  await windowBottomCase(page, noteId);
  await page.setViewport(usual);
  await waitForAppFinished(page);
  console.log('PASS a press across the answer counts, and at the window\'s bottom the row has its place');
  await leaveEditing(page);
  await settingCase(page);
  await commandCase(page);
  console.log('PASS a setting shows and a command runs while their saves are on their way');
}
