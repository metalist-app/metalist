import assert from 'node:assert/strict';
import { waitForAppFinished } from './browser-app-idle.mjs';


// A search that does not parse (here "- tag": a space after the minus) is an
// expected failure: MetaList explains it in a polite banner and carries on.
// It never shows the fatal error overlay, also not when Enter then adds a
// note while that search is active (notes take their tags from the search).

function bannerText(page) {
  return page.evaluate(() => {
    const message = document.querySelector('#floating-messages .floating-message:last-child .floating-message-text');
    return message ? message.textContent : '';
  });
}

function fatalText(page) {
  return page.evaluate(() => {
    const overlay = document.getElementById('fatal-error-overlay');
    return overlay ? overlay.textContent : '';
  });
}

function typingWarning(page) {
  return page.evaluate(() => {
    const message = document.getElementById('search-validation-message');
    return message && !message.hidden ? message.textContent : '';
  });
}

function executedSearch(page) {
  return page.evaluate(async () => (await import('/static/js/modules/mode-manager/mode-context.js')).ModeContextInstance.getExecutedSearchQuery());
}

function rootCount(page) {
  return page.evaluate(async () => (await import('/static/js/modules/mode-manager/mode-context.js')).ModeContextInstance.rootCountTotal);
}

async function idle(page) {
  await waitForAppFinished(page);
}

async function clearSearch(page) {
  await page.focus('#search-input');
  await page.evaluate(() => document.getElementById('search-input').select());
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Enter');
  await idle(page);
  const left = await page.evaluate(() => document.getElementById('search-input').value);
  assert.equal(left, '', 'the search field is cleared after the test');
}

export async function checkSearchInputRejected(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  const before = await rootCount(page);

  // Typing: the explanation shows under the search field, and nothing new
  // runs (above all not "tag", the opposite of what was meant).
  await page.click('#search-input');
  await page.keyboard.type('- tag');
  // Finished: the typed search's delay has passed, and whatever it would start has run.
  await idle(page);
  assert.match(await typingWarning(page), /no space \(for example -tag\)/, 'typing "- tag" explains the fix under the search field');
  assert.equal(await executedSearch(page), '', 'typing "- tag" runs no search');

  // Searching: a polite explanation instead of an error.
  await page.keyboard.press('Enter');
  await idle(page);
  const searchBanner = await bannerText(page);
  assert.match(searchBanner, /no space \(for example -tag\)/, `searching "- tag" explains the fix politely, got "${searchBanner}"`);
  assert.equal(await fatalText(page), '', 'searching "- tag" must not show the fatal error overlay');

  // Enter outside the search field adds a note with the search's tags: the
  // same polite explanation, no note, no fatal error.
  await page.mouse.click(5, 400);
  await waitForAppFinished(page);
  await page.keyboard.press('Enter');
  await idle(page);
  const createBanner = await bannerText(page);
  assert.match(createBanner, /no space \(for example -tag\)/, `adding a note under "- tag" explains the fix politely, got "${createBanner}"`);
  assert.equal(await fatalText(page), '', 'adding a note under "- tag" must not show the fatal error overlay');
  assert.equal(await rootCount(page), before, 'no note is added while the search does not parse');

  // After a reload with "- tag" still in the field, it is not run as "tag".
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  assert.notEqual(await executedSearch(page), 'tag', 'a restored "- tag" never runs as "tag"');
  assert.equal(await fatalText(page), '', 'restoring "- tag" must not show the fatal error overlay');

  await clearSearch(page);
}

// Right-clicking the search box past what is typed (or an empty box) offers View,
// Sort by, Date range and Notes with files, as the background menu does; on a typed tag it still
// offers the tag's own menu.
async function rightClickSearch(page, where) {
  const point = await page.evaluate(where => {
    const input = document.getElementById('search-input');
    const box = input.getBoundingClientRect();
    const y = box.top + box.height / 2;
    if (where === 'past-text') return {x: box.right - 40, y};
    // On the first character of the typed text.
    const style = getComputedStyle(input);
    return {x: box.left + parseFloat(style.paddingLeft) + 3, y};
  }, where);
  await page.mouse.click(point.x, point.y, {button: 'right'});
  await page.waitForSelector('#context-menu.is-visible');
  const labels = await page.evaluate(() => [...document.querySelectorAll('#context-menu.is-visible .context-menu-item-label')]
    .map(node => node.textContent.trim()));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#context-menu.is-visible') === null);
  return labels;
}

const SEARCH_BOX_MENU = ['View', 'Sort by', 'Date Range', 'Notes with Files', 'Notes with Links'];

export async function checkSearchBarMenu(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  assert.deepEqual(await rightClickSearch(page, 'past-text'), SEARCH_BOX_MENU, 'an empty search box offers the view menus');
  await page.click('#search-input');
  await page.keyboard.type('menucheck');
  await idle(page);
  await page.keyboard.press('Escape');
  assert.deepEqual(await rightClickSearch(page, 'past-text'), SEARCH_BOX_MENU, 'past the typed tag: the view menus');
  assert.deepEqual(await rightClickSearch(page, 'on-text'), ['Edit Tag Relationships…'], 'on the typed tag: its own menu');
  await clearSearch(page);
}

function dateRangeChip(page) {
  return page.evaluate(() => {
    const chip = document.getElementById('date-range-indicator');
    return chip.classList.contains('is-shown') ? document.getElementById('date-range-indicator-label').textContent : '';
  });
}

// Picks Date range → <range> from the search box's menu past the typed text.
async function pickDateRange(page, label) {
  await pickFromSearchBoxMenu(page, 'Date Range', label);
}

// Picks <menu> → <label> from the search box's menu.
async function pickFromSearchBoxMenu(page, menu, label) {
  const box = await page.evaluate(() => {
    const rect = document.getElementById('search-input').getBoundingClientRect();
    return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
  });
  await page.mouse.click(box.x, box.y, {button: 'right'});
  await page.waitForSelector('#context-menu.is-visible');
  const item = await page.evaluate(menu => {
    const node = [...document.querySelectorAll('#context-menu.is-visible .context-menu-item-label')]
      .find(label => label.textContent.trim() === menu);
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
  }, menu);
  assert.ok(item, `the search box menu offers ${menu}`);
  // Pointing at it opens its submenu.
  await page.mouse.move(item.x, item.y);
  const point = await page.waitForFunction(label => {
    const node = [...document.querySelectorAll('#context-submenu .context-menu-item-label')].find(item => item.textContent.trim() === label);
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    if (rect.width === 0) return null;
    return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
  }, {}, label);
  const {x, y} = await point.jsonValue();
  await page.mouse.click(x, y);
  await idle(page);
}

// Date range filters the root notes by date and shows a chip; its × and a new
// search end it, as they end a sort order (docs/ui/controls.md).
export async function checkDateRange(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  const all = await rootCount(page);
  assert.ok(all > 0, 'the vault has notes to filter');
  assert.equal(await dateRangeChip(page), '', 'no date range at first');

  await pickDateRange(page, 'Today');
  assert.equal(await dateRangeChip(page), 'Updated · today', 'the chip names the date and the range');
  const today = await rootCount(page);
  assert.ok(today <= all, 'Today shows no more notes than every date');

  // A range that ends before any note was written shows none.
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    await CommandGate.run('test.dateRange.custom', async () => {
      await CommandPalette.setDateFilter({field: 'created', rangeKind: 'custom', fromDate: '', toDate: '2000-01-01'});
    });
  });
  await idle(page);
  assert.equal(await rootCount(page), 0, 'nothing was created before 2000');
  assert.match(await dateRangeChip(page), /^Created · until /, 'a custom range names its end');

  // The chip's × shows every date again.
  await page.click('#date-range-indicator-clear');
  await idle(page);
  assert.equal(await dateRangeChip(page), '', 'the × ends the date range');
  assert.equal(await rootCount(page), all, 'every note is back');

  // Typing a new search keeps it: it stays until its × ends it (the maintainer, 2026-11-02,
  // docs/ui/state-handling.md; a new search had ended it).
  await pickDateRange(page, 'Today');
  assert.equal(await dateRangeChip(page), 'Updated · today');
  await page.click('#search-input');
  await page.keyboard.type('datecheck');
  await idle(page);
  assert.equal(await dateRangeChip(page), 'Updated · today', 'a new search keeps the date range');
  const kept = await page.evaluate(async () => (await import('/static/js/modules/mode-manager/services/date-range-filter-service.js')).getActiveDateFilter());
  assert.notEqual(kept, null, 'the tab still has its date range');
  await page.keyboard.press('Escape');
  await page.click('#date-range-indicator-clear');
  await idle(page);
  await clearSearch(page);
}

function fileFilterChip(page) {
  return page.evaluate(() => {
    const chip = document.getElementById('file-filter-indicator');
    return chip.classList.contains('is-shown') ? document.getElementById('file-filter-indicator-label').textContent : '';
  });
}

function shownRootTexts(page) {
  return page.evaluate(() => [...document.querySelectorAll('#notes-container > [data-note-id] > .note-content')]
    .map(content => content.textContent.trim()));
}

// Notes with files keeps the notes with a file of a kind (Images: also a picture
// pasted inline), shows a chip, stays through a new search, and its × ends it
// (docs/ui/command-palette.md, Notes With Files).
export async function checkFileFilter(page) {
  const noteId = await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const note = await NotesAPI.createNote(null, '');
    const dot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
    await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>filecheck picture</p><p><img src="${dot}" alt="dot"></p>`, '');
    return note.id;
  });
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  const all = await rootCount(page);
  assert.equal(await fileFilterChip(page), '', 'no Files filter at first');

  await pickFromSearchBoxMenu(page, 'Notes with Files', 'Images');
  assert.equal(await fileFilterChip(page), 'With images', 'the chip names the kind');
  assert.ok((await shownRootTexts(page)).includes('filecheck picture'), 'a picture pasted inline is an image');
  assert.ok(await rootCount(page) < all, 'notes without a picture leave the view');

  // A new search keeps it: only the matches with a picture.
  await page.click('#search-input');
  await page.keyboard.type('"filecheck"');
  await idle(page);
  assert.equal(await fileFilterChip(page), 'With images', 'a new search keeps the Files filter');
  assert.deepEqual(await shownRootTexts(page), ['filecheck picture']);
  // Emptied without Enter, which would add a note.
  await page.evaluate(() => document.getElementById('search-input').select());
  await page.keyboard.press('Backspace');
  await idle(page);
  await page.keyboard.press('Escape');

  await page.click('#file-filter-indicator-clear');
  await idle(page);
  assert.equal(await fileFilterChip(page), '', 'the × ends the Files filter');
  assert.equal(await rootCount(page), all, 'every note is back');

  await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(id);
  }, noteId);
}

// Quoted text searches as it is typed: an open last quote runs closed, and the
// closing quote is added once the user moves on (docs/ui/search-syntax.md).
const SEARCH_HIGHLIGHT_NAME = 'metalist-search';
const OPEN_QUOTE_NOTES = ['lqneural network', 'lqneurons fire', 'lqfat cat', 'lqfather tree', 'lqdraft essay'];

function searchField(page) {
  return page.evaluate(() => document.getElementById('search-input').value);
}

function savedTabSearch(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return ModeContextInstance.tabs[ModeContextInstance.activeTabId].searchQuery;
  });
}

function highlightedTexts(page) {
  return page.evaluate(name => (CSS.highlights.has(name) ? [...CSS.highlights.get(name)].map(range => range.toString()).sort() : []), SEARCH_HIGHLIGHT_NAME);
}

async function typeIntoEmptySearch(page, text) {
  await page.focus('#search-input');
  await page.evaluate(() => document.getElementById('search-input').select());
  await page.keyboard.press('Backspace');
  await page.keyboard.type(text);
  await idle(page);
}

export async function checkOpenQuoteSearch(page) {
  const noteIds = await page.evaluate(async texts => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const ids = [];
    for (const text of texts) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>${text}</p>`, '');
      ids.push(note.id);
    }
    return ids;
  }, OPEN_QUOTE_NOTES);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);

  // 1. Each letter narrows the notes, with no closing quote typed; the marks follow.
  await typeIntoEmptySearch(page, '"lqneur');
  assert.equal(await executedSearch(page), '"lqneur"', 'an open quote runs closed');
  assert.deepEqual((await shownRootTexts(page)).sort(), ['lqneural network', 'lqneurons fire']);
  assert.deepEqual(await highlightedTexts(page), ['lqneur', 'lqneur']);
  assert.equal(await typingWarning(page), '', 'an open last quote is not warned about');
  await page.keyboard.type('al');
  await idle(page);
  assert.deepEqual(await shownRootTexts(page), ['lqneural network'], 'a further letter narrows the notes');
  assert.equal(await searchField(page), '"lqneural', 'the field keeps the quote open while typing');

  const views = [];
  const recordView = request => {
    if (request.url().endsWith('/notes/view')) views.push(JSON.parse(request.postData()).search);
  };
  page.on('request', recordView);
  await page.keyboard.type('"');
  await idle(page);
  page.off('request', recordView);
  assert.deepEqual(views, [], 'typing the implicit closing quote keeps the rendered result');
  assert.equal(await searchField(page), '"lqneural"');
  assert.deepEqual(await shownRootTexts(page), ['lqneural network']);

  // 2. Excluded text hides notes as it is typed.
  await typeIntoEmptySearch(page, '-"lqdra');
  assert.equal(await executedSearch(page), '-"lqdra"');
  const shownWithoutDraft = (await shownRootTexts(page)).filter(text => text.startsWith('lq')).sort();
  assert.deepEqual(shownWithoutDraft, ['lqfat cat', 'lqfather tree', 'lqneural network', 'lqneurons fire'], 'only the draft leaves the list');

  // 3. One letter is enough.
  await typeIntoEmptySearch(page, '"a');
  assert.equal(await executedSearch(page), '"a"', 'one letter in an open quote searches');

  // 5. A trailing space marks a word edge.
  await typeIntoEmptySearch(page, '"lqfat ');
  assert.equal(await executedSearch(page), '"lqfat "', 'the trailing space is kept');
  assert.deepEqual(await shownRootTexts(page), ['lqfat cat'], 'a word edge: not lqfather');

  // 4. Moving on closes the quote, in the field and the tab's saved search.
  // Clicking a note: the list is not searched again, the note opens.
  await typeIntoEmptySearch(page, '"lqneural net');
  await page.click(`.note[data-note-id="${noteIds[0]}"] > .note-content`);
  await idle(page);
  assert.equal(await searchField(page), '"lqneural net"', 'a click on a note closes the quote');
  assert.equal(await savedTabSearch(page), '"lqneural net"', 'the tab saves the closed search');
  assert.equal(await executedSearch(page), '"lqneural net"');
  assert.equal(await page.evaluate(async () => (await import('/static/js/modules/mode-manager/mode-context.js')).ModeContextInstance.currentNoteId), noteIds[0], 'the clicked note opens');
  await page.keyboard.press('Escape');
  await idle(page);
  // Enter, with the other quote mark.
  await typeIntoEmptySearch(page, "'lqneural");
  await page.keyboard.press('Enter');
  await idle(page);
  assert.equal(await searchField(page), "'lqneural'", 'Enter closes the quote with its own mark');
  assert.equal(await savedTabSearch(page), "'lqneural'");
  await page.keyboard.press('Escape');
  await idle(page);
  // A quote with nothing in it is removed, and the search it leaves runs.
  await typeIntoEmptySearch(page, '"');
  await page.evaluate(() => document.getElementById('search-input').blur());
  await idle(page);
  assert.equal(await searchField(page), '', 'a lone quote is removed');
  assert.equal(await savedTabSearch(page), '');
  assert.equal(await executedSearch(page), '', 'the emptied search runs');

  await page.evaluate(async ids => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    for (const id of ids) await NotesAPI.deleteNote(id);
  }, noteIds);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
}
