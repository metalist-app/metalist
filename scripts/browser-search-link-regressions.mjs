import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';

// A link that opens a search, `[[search:…]]`, and an embedded search, `![[search:…]]`
// (docs/design/search-links.md §3 and §11). What each click does is decided in
// view-link-click-policy-service.js, whose unit test has every case; here the clicks are real.
//
// 1. A search link opens a new search context with its terms.
// 2. Clicked again from the context it was in, it goes to that same context: no second one.
// 3. Clicked while another note is being edited, that note is saved and left first.
// 4. An embedded search's arrow folds it and opens it again; a note being edited stays edited.
// 5. A result in an embedded search opens its note on a page of its own.
// 6. A result clicked while another note is being edited: that note is saved and left first.

const WINDOW = {width: 1100, height: 800};
const TERMS = 'zqsearchlinkterm';
const TYPED = ' typedbeforelink';

async function idle(page) {
  await waitForAppFinished(page);
}

async function seedNotes(page) {
  return page.evaluate(async terms => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const make = async (html, tags) => {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, html, tags);
      return note.id;
    };
    // The search is for a tag, which only the target has.
    const target = await make('<div>Found by the search</div>', terms);
    const linking = await make(`<div>Linking note [[search:${terms}]]</div>`, '');
    const embedding = await make(`<div>Embedding note</div><div>![[search:${terms}]]</div>`, '');
    const other = await make('<div>Another note</div>', '');
    return {target, linking, embedding, other};
  }, TERMS);
}

async function tabs(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {isViewingReferenceSource} = await import('/static/js/modules/mode-manager/services/reference-source-navigation-service.js');
    return {active: mode.activeTabId, count: mode.tabOrder.length, search: mode.searchQuery,
      editing: mode.isEditing, isPage: isViewingReferenceSource(),
      shown: [...document.querySelectorAll('#notes-container .note')].map(note => note.dataset.noteId)};
  });
}

// Shows the search context `tabId`, when another is shown.
async function showTab(page, tabId) {
  if ((await tabs(page)).active === tabId) return;
  await page.evaluate(async tabId => {
    const {switchToTabContext} = await import('/static/js/modules/mode-manager/events/keyboard-events.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    await CommandGate.runWhenFree('test.showTab', async () => { await switchToTabContext(tabId, {closes: []}); });
  }, tabId);
  await idle(page);
}

async function editOther(page, ids) {
  await page.click(`.note[data-note-id="${ids.other}"] > .note-content`);
  await idle(page);
  await page.keyboard.type(TYPED);
  assert.equal((await tabs(page)).editing, true, 'the other note is being edited');
}

// The other note's text as the list shows it, which is what the server has once nothing is edited.
const otherText = (page, ids) => page.$eval(`.note[data-note-id="${ids.other}"] > .note-content`, content => content.innerText);

async function searchLinkCases(page, ids, home) {
  const link = `.note[data-note-id="${ids.linking}"] .note-search-link`;
  await page.click(link);
  await idle(page);
  const opened = await tabs(page);
  assert.deepEqual([opened.count, opened.search, opened.active !== home.active], [home.count + 1, TERMS, true],
    `1. a search link opens a new search context with its terms (${JSON.stringify(opened)})`);
  assert.equal(opened.shown.includes(ids.target), true, `1. the search's notes are shown (${JSON.stringify({opened, ids})})`);

  await showTab(page, home.active);
  await page.click(link);
  await idle(page);
  const again = await tabs(page);
  assert.deepEqual([again.count, again.active], [opened.count, opened.active], '2. clicked again, it goes to the same search context');

  await showTab(page, home.active);
  await editOther(page, ids);
  await page.click(link);
  await idle(page);
  const whileEditing = await tabs(page);
  assert.deepEqual([whileEditing.editing, whileEditing.active, whileEditing.count], [false, opened.active, opened.count],
    '3. clicked while another note is edited: the edit is left and the search context shown');
  await showTab(page, home.active);
  assert.equal((await otherText(page, ids)).includes(TYPED.trim()), true, '3. what was typed is saved');
}

async function embeddedSearchCases(page, ids, home) {
  const embed = `.note[data-note-id="${ids.embedding}"] .note-search-embed`;
  const expanded = () => page.$eval(`${embed} > .note-search-embed-toggle`, toggle => toggle.getAttribute('aria-expanded'));
  assert.equal(await expanded(), 'true', 'an embedded search starts open');
  await editOther(page, ids);
  await page.click(`${embed} > .note-search-embed-toggle`);
  await idle(page);
  assert.deepEqual([await expanded(), (await tabs(page)).editing], ['false', true], '4. the arrow folds the embedded search, and the edit goes on');
  await page.click(`${embed} > .note-search-embed-toggle`);
  await idle(page);
  assert.equal(await expanded(), 'true', '4. the arrow opens it again');
  await page.keyboard.press('Escape');
  await idle(page);
  assert.equal((await tabs(page)).editing, false, 'Escape leaves the edit');

  const result = `${embed} .note-search-embed-result[data-result-note-id="${ids.target}"]`;
  await page.click(result);
  await idle(page);
  const page5 = await tabs(page);
  assert.deepEqual([page5.isPage, page5.shown.includes(ids.target), page5.active !== home.active], [true, true, true],
    `5. a result opens its note on a page of its own (${JSON.stringify(page5)})`);

  await showTab(page, home.active);
  await editOther(page, ids);
  await page.click(result);
  await idle(page);
  const page6 = await tabs(page);
  assert.deepEqual([page6.editing, page6.isPage, page6.shown.includes(ids.target)], [false, true, true],
    '6. a result clicked while another note is edited: the edit is left and the note\'s page shown');
  await showTab(page, home.active);
  assert.equal((await otherText(page, ids)).includes(TYPED.trim()), true, '6. what was typed is saved');
}

export async function checkSearchLinks(page) {
  await page.setViewport(WINDOW);
  const ids = await seedNotes(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  const home = await tabs(page);
  await runThenCleanUp('search links', async () => {
    await searchLinkCases(page, ids, home);
    await embeddedSearchCases(page, ids, home);
  }, async () => {
    await page.keyboard.press('Escape');
    await idle(page);
    await showTab(page, home.active);
    await page.evaluate(async ids => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of ids) await NotesAPI.deleteNote(id);
    }, Object.values(ids));
    await page.reload();
    await page.waitForSelector('[data-app-ready="true"]');
    await idle(page);
  });
  console.log(`PASS search link regressions in ${await page.browser().version()}`);
}
