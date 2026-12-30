import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';
import { clickAndSelectAll } from './browser-select-field.mjs';
import { clickInto, requestsOf, storedTextOf } from './browser-note-requests.mjs';

// One request for each change of the search contexts (docs/design/differential-view-protocol.md,
// "Search contexts and their view in one request"; 2026-12-23): what changes, where the context
// before was left, and the list after it. Before, going to another context sent three requests, a
// new one four, following a reference six, each waiting for the one before.

const SEARCH = 'contextrequests';
const FOLDER = 'Contextrequests/Inner/';

async function createNotes(page) {
  return page.evaluate(async ({search, folder}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const make = async (html, tags) => {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, html, tags);
      return note.id;
    };
    const target = await make('<p>Context requests target</p>', search);
    const filed = await make('<p>Context requests filed</p>', folder);
    const untagged = await make('<p>Context requests untagged</p>', '');
    const holder = await make(`<p>See [[${target}]] here</p>`, search);
    return {target, filed, untagged, holder};
  }, {search: SEARCH, folder: FOLDER});
}

// Runs one of the app's own commands, as its control does.
function runCommand(page, name, argument) {
  return page.evaluate(async (name, argument) => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette[name](argument);
  }, name, argument);
}

function view(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    const response = await fetch('/api2/notes/tab-state', {headers: buildSessionHeaders(false), cache: 'no-store'});
    if (!response.ok) throw new Error(`tab-state read failed with status ${response.status}`);
    const server = await response.json();
    return {
      tab: mode.activeTabId,
      tabs: [...mode.tabOrder],
      serverTab: server.activeTabId,
      serverTabs: server.tabOrder,
      search: document.getElementById('search-input').value,
      serverSearch: server.tabs[mode.activeTabId].searchQuery,
      notes: [...document.querySelectorAll('#notes-container > .note')].map(note => note.dataset.noteId),
    };
  });
}

// The page and the server hold the same contexts, and show the same one.
async function agreedView(page, label) {
  const shown = await view(page);
  assert.equal(shown.serverTab, shown.tab, `${label}: the server has the tab shown`);
  assert.deepEqual(shown.serverTabs, shown.tabs, `${label}: the server has the same tabs`);
  return shown;
}

async function openList(page) {
  const zone = await (await page.$('#tab-hover-zone')).boundingBox();
  await page.mouse.move(zone.x + zone.width / 2, zone.y + zone.height / 2);
}

async function clickInList(page, selector) {
  await openList(page);
  await page.waitForSelector(selector, {visible: true});
  await waitForAppFinished(page);
  return requestsOf(page, () => page.click(selector));
}

const nameOf = tabId => `#search-contexts-list .tab-context-item[data-tab-id="${tabId}"] .tab-context-query`;
const closeOf = tabId => `#search-contexts-list .delete-context[data-delete-tab-id="${tabId}"]`;

function newContext(page) {
  return page.evaluate(async () => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const {createBlankSearchContextFromHover} = await import('/static/js/modules/mode-manager/events/keyboard-events.js');
    await CommandGate.runWhenFree('test.new_context', () => createBlankSearchContextFromHover());
  });
}

async function searchFor(page, text) {
  await clickAndSelectAll(page, '#search-input');
  await page.keyboard.type(text);
  await waitForAppFinished(page);
}

async function contextCases(page, ids) {
  const first = await agreedView(page, 'at the start');
  assert.deepEqual(await requestsOf(page, () => newContext(page)), ['contexts: new-context'], 'a new context');
  const made = await agreedView(page, 'a new context');
  assert.deepEqual(made.tabs, [...first.tabs, made.tab], 'the new one is last');
  assert.equal(made.search, '');
  assert.ok(made.notes.includes(ids.untagged), 'it lists every note');

  await searchFor(page, SEARCH);
  assert.deepEqual((await agreedView(page, 'searched')).notes, [ids.holder, ids.target]);
  await page.evaluate(() => document.activeElement.blur());
  assert.deepEqual(await clickInList(page, nameOf(first.tab)), ['contexts: shown, credit-search'], 'another context');
  assert.equal((await agreedView(page, 'the first context')).tab, first.tab);
  assert.deepEqual(await clickInList(page, nameOf(made.tab)), ['contexts: shown, credit-search'], 'and back');
  const back = await agreedView(page, 'and back');
  assert.deepEqual([back.tab, back.search, back.serverSearch], [made.tab, SEARCH, SEARCH]);
  assert.deepEqual(back.notes, [ids.holder, ids.target]);
  return {first: first.tab, made: made.tab};
}

async function viewCases(page, ids) {
  assert.deepEqual(await requestsOf(page, () => runCommand(page, 'setSortMode', 'alphabetical')), ['contexts: sort-mode'], 'a sort order');
  assert.deepEqual((await agreedView(page, 'sorted')).notes, [ids.target, ids.holder]);
  assert.deepEqual(await requestsOf(page, () => runCommand(page, 'setSortMode', 'normal')), ['contexts: sort-mode']);
  assert.deepEqual(await requestsOf(page, () => runCommand(page, 'setDateRangePreset', 'today')), ['contexts: date-filter'], 'a date range');
  assert.deepEqual((await agreedView(page, 'today')).notes, [ids.holder, ids.target]);
  assert.deepEqual(await requestsOf(page, () => runCommand(page, 'setDateRangePreset', 'none')), ['contexts: date-filter']);
  assert.deepEqual(await requestsOf(page, () => runCommand(page, 'setFileFilter', 'any')), ['contexts: file-filter'], 'a Files filter');
  assert.deepEqual((await agreedView(page, 'with files')).notes, []);
  assert.deepEqual(await requestsOf(page, () => runCommand(page, 'setFileFilter', 'none')), ['contexts: file-filter']);

  // Untagged on; typing a search turns it off again with the search it runs.
  assert.deepEqual(await requestsOf(page, () => runCommand(page, 'setIsUntaggedView', true)), ['contexts: untagged-view'], 'Untagged');
  const untagged = await agreedView(page, 'Untagged');
  assert.ok(untagged.notes.includes(ids.untagged) && !untagged.notes.includes(ids.target));
  assert.equal(untagged.search, '');
  const typed = await requestsOf(page, () => searchFor(page, SEARCH));
  assert.equal(typed.filter(request => request === 'contexts: untagged-view').length, 1, `typing over Untagged: ${typed}`);
  assert.ok(!typed.some(request => request.includes('/tab-state')), `typing over Untagged saves nothing apart: ${typed}`);
  const searched = await agreedView(page, 'typed over Untagged');
  assert.deepEqual([searched.notes, searched.serverSearch], [[ids.holder, ids.target], SEARCH]);
  await page.evaluate(() => document.activeElement.blur());
}

async function folderCases(page, ids) {
  const choose = (folder, adds) => page.evaluate(async (folder, adds) => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const {chooseFolder} = await import('/static/js/modules/mode-manager/events/keyboard-events.js');
    await CommandGate.runWhenFree('test.folder', () => chooseFolder(folder, adds));
  }, folder, adds);
  assert.deepEqual(await requestsOf(page, () => choose(FOLDER, false)), ['contexts: folder'], 'a folder');
  const chosen = await agreedView(page, 'a folder');
  assert.deepEqual([chosen.notes, chosen.search, chosen.serverSearch], [[ids.filed], FOLDER, FOLDER]);
  assert.deepEqual(await requestsOf(page, () => runCommand(page, 'resetViewFilters')), ['contexts: search'], 'the filters cleared');
  const cleared = await agreedView(page, 'the filters cleared');
  assert.deepEqual([cleared.search, cleared.serverSearch], ['', '']);
  assert.ok(cleared.notes.includes(ids.untagged));
}

async function referenceCases(page, ids) {
  const before = await agreedView(page, 'before the reference');
  // Text typed in another note is saved by a request of its own before the page changes.
  await clickInto(page, ids.untagged);
  await page.keyboard.press('End');
  await page.keyboard.type(' typed');
  const link = `.note[data-note-id="${ids.holder}"] .note-reference-link[data-ref-note-id="${ids.target}"] .note-reference-link-title`;
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  assert.equal(await storedTextOf(page, ids.untagged), 'Context requests untagged typed');
  // The folder tree is not read on a reference page.
  assert.deepEqual(await requestsOf(page, () => page.click(link)), ['contexts: open-reference'], 'a reference');
  const opened = await agreedView(page, 'a reference');
  assert.deepEqual(opened.notes, [ids.target]);
  assert.equal(opened.tabs.length, before.tabs.length + 1);
  assert.deepEqual(await requestsOf(page, () => page.click('#reference-view-chip-back')), ['contexts: shown, delete-tab'], 'going back');
  const back = await agreedView(page, 'going back');
  assert.deepEqual([back.tab, back.tabs], [before.tab, before.tabs]);
  assert.deepEqual(back.notes, before.notes);
}

async function closingCase(page, tabs) {
  const order = (await agreedView(page, 'before closing')).tabs;
  assert.deepEqual(await clickInList(page, closeOf(tabs.made)), ['contexts: shown, delete-tab'], 'closing the context shown');
  const left = await agreedView(page, 'closed');
  assert.deepEqual(left.tabs, order.filter(tabId => tabId !== tabs.made));
  assert.equal(left.tab, tabs.first);
}

// Puts the next status check's answer before or after the answer to what `act` changes. The page asks
// for the status every second, also just before a command starts, so either can come first. Named
// first, the change looked like another view's; worked out before the change and answered after it,
// the status named an older state. Both read everything again (GitHub, Firefox, 2026-12-26).
async function withStatus(page, comes, act) {
  await page.evaluate(async comes => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const send = window.fetch;
    const signal = () => {
      const made = {};
      made.given = new Promise(resolve => { made.give = resolve; });
      return made;
    };
    const [changed, statusTaken] = [signal(), signal()];
    const test = {isAsked: false, isStatusTaken: false};
    test.stop = () => { window.fetch = send; };
    window.statusOrderTest = test;
    // Given once the page has gone through the status it reads with json().
    const tellWhenTaken = answer => {
      const read = answer.json.bind(answer);
      answer.json = async () => {
        const status = await read();
        setTimeout(() => { test.isStatusTaken = true; statusTaken.give(); });
        return status;
      };
      return answer;
    };
    const commandFinished = async () => {
      await changed.given;
      while (CommandGate.isBusy()) await new Promise(resolve => requestAnimationFrame(resolve));
    };
    window.fetch = async (input, init) => {
      const {pathname} = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (pathname.endsWith('/auth/status') && !test.isAsked) {
        test.isAsked = true;
        if (comes === 'before') {
          await changed.given;
          return tellWhenTaken(await send(input, init));
        }
        const answer = await send(input, init);
        test.isWorkedOut = true;
        await commandFinished();
        return tellWhenTaken(answer);
      }
      if (!pathname.endsWith('/notes/changes-view') && !pathname.endsWith('/notes/contexts-view')) return send(input, init);
      const answer = await send(input, init);
      changed.give();
      if (comes === 'before') await statusTaken.given;
      return answer;
    };
  }, comes);
  await page.waitForFunction(comes => {
    const test = window.statusOrderTest;
    return comes === 'before' ? test.isAsked : test.isWorkedOut === true;
  }, {}, comes);
  await act();
  await page.waitForFunction(() => window.statusOrderTest.isStatusTaken);
  await page.evaluate(() => window.statusOrderTest.stop());
}

async function statusOrderCases(page, ids) {
  for (const [comes, sort] of [['before', 'alphabetical'], ['after', 'normal']]) {
    const sent = await requestsOf(page, () => withStatus(page, comes, () => runCommand(page, 'setSortMode', sort)));
    assert.deepEqual(sent, ['contexts: sort-mode'], `a sort order, the status answered ${comes} it`);
    await agreedView(page, `sorted, the status answered ${comes} it`);
  }
  for (const comes of ['before', 'after']) {
    await clickInto(page, ids.untagged);
    await page.keyboard.press('End');
    await page.keyboard.type(` ${comes}`);
    const sent = await requestsOf(page, () => withStatus(page, comes, () => page.keyboard.press('Escape')));
    assert.deepEqual(sent, ['changes: save'], `a note saved and left, the status answered ${comes} it`);
    assert.ok((await storedTextOf(page, ids.untagged)).endsWith(` ${comes}`));
  }
}

export async function checkContextRequests(page) {
  const ids = await createNotes(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitForAppFinished(page);
  await runThenCleanUp('context requests', async () => {
    const tabs = await contextCases(page, ids);
    await viewCases(page, ids);
    await folderCases(page, ids);
    await referenceCases(page, ids);
    await statusOrderCases(page, ids);
    await closingCase(page, tabs);
    assert.equal(await page.evaluate(() => document.getElementById('fatal-error-overlay')), null);
  }, async () => {
    await waitForAppFinished(page);
    await page.evaluate(async noteIds => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
      for (const id of noteIds) await CommandGate.runWhenFree('test.delete', () => NotesAPI.deleteNote(id));
    }, Object.values(ids));
  });
}
