import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';
import {clickAndSelectAll} from './browser-select-field.mjs';

// Switching tabs: after each switch, the notes shown, the search box and the
// server's active tab all belong to the tab that was picked.

// Each tab is switched to and from this many times.
const ROUND_TRIPS = 4;
const TAB_QUERIES = ['scratchpad', 'todo'];
// A quoted text search that looks like markup, short enough to show in full in the tab list.
const MARKUP_QUERY = '"<b>x</b>"';
// A folder (a tag ending in /) one of the notes is filed in.
const FOLDER = 'Tabswitchfolder/';

async function idle(page) {
  await waitForAppFinished(page);
}

async function createNotes(page) {
  return page.evaluate(async (queries, folder) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const ids = [];
    for (const tag of queries) {
      for (const index of [1, 2]) {
        const note = await NotesAPI.createNote(null, '');
        await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>Tab switch ${tag} note ${index}</p>`, tag);
        ids.push(note.id);
      }
    }
    const filed = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(filed.id, '<p>Tab switch filed note</p>', folder);
    ids.push(filed.id);
    // Untagged, so the Untagged view shows a note.
    const untagged = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(untagged.id, '<p>Tab switch untagged note</p>', '');
    ids.push(untagged.id);
    return ids;
  }, TAB_QUERIES, FOLDER);
}

async function searchFor(page, query) {
  await clickAndSelectAll(page, '#search-input');
  await page.keyboard.type(query);
  await page.keyboard.press('Enter');
  await idle(page);
}

async function viewState(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    const response = await fetch('/api2/notes/tab-state', {headers: buildSessionHeaders(false), cache: 'no-store'});
    if (!response.ok) throw new Error(`tab-state read failed with status ${response.status}`);
    const server = await response.json();
    const shown = [...document.querySelectorAll('#notes-container .note > .note-content')]
      .filter(node => node.getClientRects().length > 0)
      .map(node => node.textContent.trim())
      .filter(text => text.startsWith('Tab switch ') && text !== 'Tab switch filed note');
    return {
      activeTabId: mode.activeTabId,
      serverActiveTabId: server.activeTabId,
      sortMode: mode.activeTabSortMode,
      serverSortMode: server.tabs[mode.activeTabId].sortMode,
      hasDateRange: (await import('/static/js/modules/mode-manager/services/date-range-filter-service.js')).getActiveDateFilter() !== null,
      serverHasDateRange: Object.hasOwn(server.dateFilters, mode.activeTabId),
      fileFilter: (await import('/static/js/modules/mode-manager/services/file-filter-service.js')).getActiveFileFilterKind(),
      isUntagged: mode.isUntaggedView,
      serverIsUntagged: server.untaggedViews.includes(mode.activeTabId),
      untaggedChipShown: document.getElementById('untagged-view-indicator').classList.contains('is-shown'),
      searchQuery: mode.searchQuery,
      searchInput: document.getElementById('search-input').value,
      shown,
    };
  });
}

async function showTabList(page) {
  const zone = await (await page.$('#tab-hover-zone')).boundingBox();
  await page.mouse.move(zone.x + zone.width / 2, zone.y + zone.height / 2);
}

async function setUntagged(page, isUntagged) {
  await page.evaluate(async isUntagged => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.setIsUntaggedView(isUntagged);
  }, isUntagged);
  await idle(page);
}

async function reload(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
}

// The Untagged view belongs to its search context, as its sort order and date range do
// (the maintainer, 2026-11-02, docs/ui/state-handling.md): one check per agreed case.
async function checkUntaggedViewStaysWithItsTab(page, firstTabId, secondTabId, untaggedNoteId) {
  const untagged = state => [state.isUntagged, state.serverIsUntagged, state.untaggedChipShown];
  const ON = [true, true, true];
  const OFF = [false, false, false];
  await clickTab(page, firstTabId);
  await setUntagged(page, true);
  let state = await viewState(page);
  assert.deepEqual(untagged(state), ON, 'the first tab shows its untagged notes');
  assert.deepEqual(state.shown, ['Tab switch untagged note'], 'the Untagged view shows the untagged note');

  await clickTab(page, secondTabId);
  assert.deepEqual(untagged(await viewState(page)), OFF, 'the second tab shows its own search');
  await clickTab(page, firstTabId);
  state = await viewState(page);
  assert.deepEqual(untagged(state), ON, 'case 1: back on the first tab, its Untagged view is kept');
  assert.deepEqual(state.shown, ['Tab switch untagged note'], 'case 1: and shows the untagged note');

  await clickTab(page, firstTabId);
  assert.deepEqual(untagged(await viewState(page)), ON, 'case 4: clicking the tab already shown keeps it');

  await reload(page);
  state = await viewState(page);
  assert.deepEqual([state.activeTabId, ...untagged(state)], [firstTabId, ...ON], 'case 3: a reload keeps it');
  assert.deepEqual(state.shown, ['Tab switch untagged note'], 'case 3: and shows the untagged note');

  // Case 6: following a reference opens a new view, which starts with nothing; coming back
  // finds the tab as it was.
  await page.evaluate(async noteId => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const {openReferenceInNewTab} = await import('/static/js/modules/mode-manager/events/keyboard-events.js');
    await CommandGate.run('test.reference', () => openReferenceInNewTab(noteId));
  }, untaggedNoteId);
  await idle(page);
  state = await viewState(page);
  assert.notEqual(state.activeTabId, firstTabId, 'case 6: the reference opens in its own view');
  assert.deepEqual(untagged(state), OFF, 'case 6: the reference view starts without the Untagged view');
  // From the first reference page ◀ goes back to the search (⏮ shows only deeper).
  await page.click('#reference-view-chip-back');
  await idle(page);
  state = await viewState(page);
  assert.deepEqual([state.activeTabId, ...untagged(state)], [firstTabId, ...ON], 'case 6: coming back keeps it');

  // Case 7: Reset Current View Filters ends it.
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.resetViewFilters();
  });
  await idle(page);
  assert.deepEqual(untagged(await viewState(page)), OFF, 'case 7: Reset Current View Filters ends it');
  await searchFor(page, TAB_QUERIES[0]);

  // Case 2: View → All Notes and the chip's × end it.
  await setUntagged(page, true);
  await setUntagged(page, false);
  assert.deepEqual(untagged(await viewState(page)), OFF, 'case 2: All Notes ends it');
  await setUntagged(page, true);
  await page.click('#untagged-view-indicator-clear');
  await idle(page);
  assert.deepEqual(untagged(await viewState(page)), OFF, 'case 2: its × ends it');
}

// Case 5: + duplicates everything the tab shows; a new tab starts with nothing.
async function checkDuplicateCopiesEverything(page, firstTabId) {
  await clickTab(page, firstTabId);
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.setSortMode('created');
    await CommandPalette.setDateRangePreset('last-30-days');
    await CommandPalette.setFileFilter('any');
    // A folder chosen in the tree is in the search (folder-tags-in-search.md), which the duplicate copies.
    await CommandPalette.setIsUntaggedView(true);
  });
  await idle(page);
  const everything = async () => {
    const state = await viewState(page);
    return {
      search: state.searchQuery, sort: [state.sortMode, state.serverSortMode],
      dateRange: [state.hasDateRange, state.serverHasDateRange], fileFilter: state.fileFilter,
      untagged: [state.isUntagged, state.serverIsUntagged],
    };
  };
  const narrowed = {
    search: TAB_QUERIES[0], sort: ['created', 'created'], dateRange: [true, true], fileFilter: 'any',
    untagged: [true, true],
  };
  assert.deepEqual(await everything(), narrowed, 'the first tab is narrowed every way');

  await showTabList(page);
  const plus = `#search-contexts-list .tab-context-item[data-tab-id="${firstTabId}"] .duplicate-context`;
  await page.waitForSelector(plus, {visible: true});
  await waitForAppFinished(page);
  await page.click(plus);
  await idle(page);
  const duplicateTabId = (await viewState(page)).activeTabId;
  assert.notEqual(duplicateTabId, firstTabId, 'the duplicate is shown');
  assert.deepEqual(await everything(), narrowed, 'the duplicate copies everything');

  await page.evaluate(async () => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const {createBlankSearchContextFromHover} = await import('/static/js/modules/mode-manager/events/keyboard-events.js');
    await CommandGate.run('test.new_tab', () => createBlankSearchContextFromHover());
  });
  await idle(page);
  const blankTabId = (await viewState(page)).activeTabId;
  assert.deepEqual(await everything(), {
    search: '', sort: ['normal', 'normal'], dateRange: [false, false], fileFilter: 'none', untagged: [false, false],
  }, 'a new tab starts with nothing');

  for (const tabId of [blankTabId, duplicateTabId]) {
    await page.evaluate(async tabId => {
      const {deleteTabOnServer} = await import('/static/js/modules/mode-manager/services/tab-state-service.js');
      await deleteTabOnServer(tabId);
    }, tabId);
  }
  await reload(page);
  await clickTab(page, firstTabId);
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.setIsUntaggedView(false);
    await CommandPalette.setFileFilter('none');
    await CommandPalette.setDateRangePreset('none');
    await CommandPalette.setSortMode('normal');
  });
  await idle(page);
}

// Enter with the pointer over the open list of search contexts makes a new, blank one and shows
// it (4aeb5e26; the maintainer, 2026-11-08: "that used to be the case"), the list staying open.
async function pointAtTheOpenList(page, rowSelector) {
  const zone = await (await page.$('#tab-hover-zone')).boundingBox();
  await page.mouse.move(zone.x + zone.width / 2, zone.y + zone.height / 2);
  await page.waitForSelector(rowSelector, {visible: true});
  await waitForAppFinished(page);
  const row = await (await page.$(rowSelector)).boundingBox();
  await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
  await waitForAppFinished(page);
}

function tabOrder(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return [...mode.tabOrder];
  });
}

// With the cursor in the search box, Enter does what it does anywhere else in that box,
// wherever the pointer has drifted (the maintainer, 2026-11-09).
async function checkEnterInTheSearchBoxMakesNoContext(page, rowSelector, situation) {
  await pointAtTheOpenList(page, rowSelector);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'search-input', `${situation}: the cursor is in the search box`);
  const before = await viewState(page);
  const orderBefore = await tabOrder(page);
  await page.keyboard.press('Enter');
  await idle(page);
  const after = await viewState(page);
  assert.deepEqual(await tabOrder(page), orderBefore, `${situation}: Enter must not add a search context`);
  assert.equal(after.activeTabId, before.activeTabId, `${situation}: Enter must stay in this search context`);
  await page.keyboard.press('Escape');
  await idle(page);
  await reload(page);
}

async function checkEnterOverTheListMakesANewContext(page, rowSelector) {
  await pointAtTheOpenList(page, rowSelector);
  assert.notEqual(await page.evaluate(() => document.activeElement.id), 'search-input', 'the cursor is not in the search box');
  const before = await viewState(page);
  const orderBefore = await tabOrder(page);
  await page.keyboard.press('Enter');
  await idle(page);
  const after = await viewState(page);
  const orderAfter = await tabOrder(page);
  assert.equal(orderAfter.length, orderBefore.length + 1, 'Enter over the list makes a new search context');
  assert.notEqual(after.activeTabId, before.activeTabId, 'and shows it');
  assert.equal(after.activeTabId, orderAfter.at(-1), 'the new one, at the end of the list');
  assert.deepEqual([after.searchQuery, after.searchInput], ['', ''], 'blank');
  const isListShown = await page.$eval('#search-contexts-list', list => getComputedStyle(list).display !== 'none');
  assert.equal(isListShown, true, 'the list stays open');
  await page.evaluate(async tabId => {
    const {deleteTabOnServer} = await import('/static/js/modules/mode-manager/services/tab-state-service.js');
    await deleteTabOnServer(tabId);
  }, after.activeTabId);
  await reload(page);
}

async function clickTab(page, tabId) {
  const zone = await (await page.$('#tab-hover-zone')).boundingBox();
  await page.mouse.move(zone.x + zone.width / 2, zone.y + zone.height / 2);
  await page.waitForSelector(`#search-contexts-list .tab-context-item[data-tab-id="${tabId}"]`, {visible: true});
  await waitForAppFinished(page);
  await page.click(`#search-contexts-list .tab-context-item[data-tab-id="${tabId}"] .tab-context-query`);
  await idle(page);
}

function expectTab(state, tabId, query, label) {
  assert.equal(state.activeTabId, tabId, `${label}: the picked tab is active`);
  assert.equal(state.serverActiveTabId, tabId, `${label}: the server has the picked tab active`);
  assert.equal(state.searchQuery, query, `${label}: the tab's search is active`);
  assert.equal(state.searchInput, query, `${label}: the search box shows the tab's search`);
  assert.deepEqual(state.shown.toSorted(), [`Tab switch ${query} note 1`, `Tab switch ${query} note 2`],
    `${label}: only the tab's notes are shown`);
}

// The number keys 1 to 9 switch to the search context the list numbers that way, only while
// nothing is typed (the maintainer, 2026-11-21; search-context-digit-service.js). Starts and
// ends on the second tab.
async function checkNumberKeysSwitchContexts(page, firstTabId, secondTabId) {
  const order = await tabOrder(page);
  const digitOf = tabId => String(order.indexOf(tabId) + 1);
  const press = async key => {
    await page.keyboard.press(key);
    await idle(page);
  };
  await page.$eval('#search-input', input => input.blur());
  await press(digitOf(firstTabId));
  expectTab(await viewState(page), firstTabId, TAB_QUERIES[0], 'its number pressed, the first tab');
  await press(digitOf(secondTabId));
  expectTab(await viewState(page), secondTabId, TAB_QUERIES[1], 'its number pressed, the second tab');
  // The number of the context shown, a number with no context, and a number with a key held.
  await press(digitOf(secondTabId));
  await press(String(order.length + 1));
  await page.keyboard.down('Alt');
  await press(digitOf(firstTabId));
  await page.keyboard.up('Alt');
  expectTab(await viewState(page), secondTabId, TAB_QUERIES[1], 'numbers that choose nothing');
  // In the search box a number is typed.
  await page.click('#search-input');
  await page.keyboard.press('End');
  await page.keyboard.type(digitOf(firstTabId));
  assert.equal(await page.$eval('#search-input', input => input.value), `${TAB_QUERIES[1]}${digitOf(firstTabId)}`,
    'a number typed in the search box is typed');
  await page.keyboard.press('Backspace');
  await page.$eval('#search-input', input => input.blur());
  await idle(page);
  assert.equal((await viewState(page)).activeTabId, secondTabId, 'typing a number in the search box switches nothing');
  // In a note being edited a number is typed.
  await page.click('#notes-container .note > .note-content');
  await page.waitForFunction(() => document.activeElement.classList.contains('note-content') && document.activeElement.isContentEditable);
  await page.keyboard.type(digitOf(firstTabId));
  assert.equal(await page.evaluate(() => document.activeElement.textContent.includes('Tab switch')), true, 'the note is the one edited');
  assert.match(await page.evaluate(() => document.activeElement.textContent), new RegExp(digitOf(firstTabId)),
    'a number typed in a note is typed');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await idle(page);
  expectTab(await viewState(page), secondTabId, TAB_QUERIES[1], 'typing a number in a note switches nothing');
  // With a dialog open (the cheat sheet) a number does nothing.
  await page.keyboard.press('?');
  await page.waitForSelector('.help-modal-content', {visible: true});
  await press(digitOf(firstTabId));
  assert.equal((await viewState(page)).activeTabId, secondTabId, 'a number with a dialog open switches nothing');
  await page.keyboard.press('Escape');
  await idle(page);
}

// Hold the reply through two real paint opportunities. An empty DOM even for one frame
// is a visible flash. A genuine no-match may clear the list only after the reply.
async function duringReplacement(page, action) {
  await page.evaluate(() => {
    const original = window.fetch;
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const trace = {blank: 0, views: 0, waiting: true, frames: 0};
    const observe = () => {
      if (!trace.waiting) return;
      trace.frames++;
      if (!document.querySelector('#notes-container .note')) trace.blank++;
      requestAnimationFrame(observe);
    };
    requestAnimationFrame(observe);
    window.fetch = async (resource, init) => {
      const reply = await original(resource, init);
      if (/\/notes\/(view|contexts-view)$/.test(reply.url)) {
        trace.views++;
        await frame();
        await frame();
        trace.waiting = false;
      }
      return reply;
    };
    window.finishReplacementTrace = () => {
      trace.waiting = false;
      window.fetch = original;
      return trace;
    };
  });
  await action();
  const trace = await page.evaluate(() => window.finishReplacementTrace());
  assert.ok(trace.frames > 0);
  assert.equal(trace.views, 1);
  return trace.blank;
}

async function pasteSearch(page, text) {
  await clickAndSelectAll(page, '#search-input');
  await page.evaluate(text => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    // Firefox drops clipboardData passed to the event constructor.
    const event = new ClipboardEvent('paste', {bubbles: true, cancelable: true});
    document.querySelector('#search-input').dispatchEvent(Object.defineProperty(event, 'clipboardData', {value: clipboardData}));
  }, text);
  await idle(page);
}

async function checkSearchReplacements(page, first, second) {
  await reload(page);
  await page.evaluate(() => {
    const list = document.querySelector('#notes-container');
    const originalMotion = window.matchMedia.bind(window);
    const animated = document.body.classList.contains('pref-animated-transitions');
    document.body.classList.add('pref-animated-transitions');
    window.matchMedia = query => query === '(prefers-reduced-motion: reduce)'
      ? {matches: window.reduceSearchMotion === true} : originalMotion(query);
    window.endFadeChecks = () => {
      window.matchMedia = originalMotion;
      document.body.classList.toggle('pref-animated-transitions', animated);
      Element.prototype.animate = animate;
    };
    const input = document.querySelector('#search-input');
    const animate = Element.prototype.animate;
    window.listFades = [];
    Element.prototype.animate = function(frames, options) {
      const animation = animate.call(this, frames, options);
      if (this !== list && !this.classList.contains('empty-search-fade')) return animation;
      const keys = animation.effect.getKeyframes();
      if (keys.at(-1).opacity === '0') {
        if (window.pauseForRefresh) {
          animation.pause();
          animation.currentTime = 150;
          window.pausedFade = animation;
          window.pauseForRefresh = false;
        }
        if (window.replaceDuringFade) {
          animation.pause();
          animation.currentTime = 150;
          const top = this.querySelector('.note').getBoundingClientRect().top;
          const next = window.replaceDuringFade;
          queueMicrotask(() => {
            input.value = next;
            input.dispatchEvent(new Event('input', {bubbles: true}));
          });
          window.fadeInterruptedAt = top;
          window.replaceDuringFade = null;
        }
        window.listFades.push({
          from: keys[0].opacity, duration: animation.effect.getTiming().duration,
          notes: this.querySelectorAll('.note').length > 0, controls: !this.contains(input),
        });
      }
      return animation;
    };
  });
  const cold = await duringReplacement(page, () => clickTab(page, first));
  expectTab(await viewState(page), first, TAB_QUERIES[0], 'first visit after reload');
  const cached = await duringReplacement(page, () => clickTab(page, second));
  expectTab(await viewState(page), second, TAB_QUERIES[1], 'immediate cached return');
  const match = await duringReplacement(page, () => pasteSearch(page, TAB_QUERIES[0]));
  expectTab(await viewState(page), second, TAB_QUERIES[0], 'pasted query');
  assert.deepEqual(await page.evaluate(() => window.listFades), [], 'nonempty replacements are immediate');
  const empty = await duringReplacement(page, () => pasteSearch(page, '"nomatchxyznever"'));
  assert.equal(await page.$$eval('#notes-container .note', rows => rows.length), 0);
  assert.deepEqual(await page.evaluate(() => window.listFades), [
    {from: '1', duration: 300, notes: true, controls: true},
  ], 'only confirmed no-match fades the outgoing notes');
  await pasteSearch(page, '"nomatchagainxyz"');
  assert.equal(await page.evaluate(() => window.listFades.length), 1, 'empty to empty stays instant');
  await pasteSearch(page, TAB_QUERIES[1]);
  assert.equal(await page.evaluate(() => window.listFades.length), 1, 'empty to results stays instant');
  assert.deepEqual({cold, cached, match, empty}, {cold: 0, cached: 0, match: 0, empty: 0});
  await clickAndSelectAll(page, '#search-input');
  await page.keyboard.type('"neverfoundtyped"');
  await idle(page);
  assert.equal(await page.evaluate(() => window.listFades.length), 2, 'typed no-match fades');
  await clickTab(page, first);
  await clickTab(page, second);
  assert.equal(await page.evaluate(() => window.listFades.length), 3, 'switch to confirmed empty fades once');
  for (const reduced of [true, false]) {
    await pasteSearch(page, TAB_QUERIES[1]);
    await page.evaluate(reduced => {
      window.reduceSearchMotion = reduced;
      document.body.classList.toggle('pref-animated-transitions', reduced);
    }, reduced);
    await pasteSearch(page, '"nothingherexyz"');
    assert.equal(await page.evaluate(() => window.listFades.length), 3, 'motion preference skips the fade');
  }
  await pasteSearch(page, TAB_QUERIES[1]);
  const top = await page.evaluate(next => {
    document.body.classList.add('pref-animated-transitions');
    window.replaceDuringFade = next;
    return document.querySelector('#notes-container .note').getBoundingClientRect().top;
  }, TAB_QUERIES[0]);
  await pasteSearch(page, '"interruptedxyz"');
  assert.equal(await page.evaluate(() => window.fadeInterruptedAt), top, 'the outgoing list stays still');
  expectTab(await viewState(page), second, TAB_QUERIES[0], 'typing during the fade wins');
  // Even a background result with no keystroke must displace a fade.
  // Keep it paused until real matching data arrives from the server.
  await page.evaluate(() => { window.pauseForRefresh = true; });
  await pasteSearch(page, '"arrivedwhilefading"');
  const state = await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const {actionRefreshAndMaybeSelect} = await import('/static/js/modules/mode-manager/actions/ui-actions.js');
    const fade = window.pausedFade;
    const before = fade.playState;
    const created = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(created.id, '<p>arrivedwhilefading</p>', '');
    await actionRefreshAndMaybeSelect({context: 'changed-elsewhere'});
    const live = document.querySelector('#notes-container');
    const result = {before, after: fade.playState, visible: live.textContent.includes('arrivedwhilefading'),
      opacity: getComputedStyle(live).opacity, oldList: fade.effect.target.isConnected};
    await NotesAPI.deleteNote(created.id);
    return result;
  });
  assert.deepEqual(state, {before: 'paused', after: 'idle', visible: true, opacity: '1', oldList: false});
  await page.evaluate(() => window.endFadeChecks());
  await pasteSearch(page, TAB_QUERIES[1]);
}

export async function checkTabSwitching(page) {
  const ids = await createNotes(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  await runThenCleanUp('tab switching', async () => {
    const firstTabId = (await viewState(page)).activeTabId;
    await searchFor(page, TAB_QUERIES[0]);
    expectTab(await viewState(page), firstTabId, TAB_QUERIES[0], 'first tab searched');
    await page.evaluate(async () => {
      const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
      const {createBlankSearchContextFromHover} = await import('/static/js/modules/mode-manager/events/keyboard-events.js');
      await CommandGate.run('test.new_tab', () => createBlankSearchContextFromHover());
    });
    await idle(page);
    const secondTabId = (await viewState(page)).activeTabId;
    assert.notEqual(secondTabId, firstTabId, 'a new tab is active');
    await searchFor(page, TAB_QUERIES[1]);
    expectTab(await viewState(page), secondTabId, TAB_QUERIES[1], 'second tab searched');
    await checkSearchReplacements(page, firstTabId, secondTabId);
    for (let round = 1; round <= ROUND_TRIPS; round += 1) {
      await clickTab(page, firstTabId);
      expectTab(await viewState(page), firstTabId, TAB_QUERIES[0], `round ${round}, back to the first tab`);
      await clickTab(page, secondTabId);
      expectTab(await viewState(page), secondTabId, TAB_QUERIES[1], `round ${round}, back to the second tab`);
    }
    await checkNumberKeysSwitchContexts(page, firstTabId, secondTabId);
    // What a tab shows and its order stay the tab's until each is ended with its × (the
    // maintainer, 2026-11-02, docs/ui/state-handling.md: sorted by Created, a journal tab came
    // back in its normal order after another tab was visited; a new search ended them too).
    await clickTab(page, firstTabId);
    await page.evaluate(async () => {
      const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
      await CommandPalette.setSortMode('created');
      await CommandPalette.setDateRangePreset('last-30-days');
    });
    await idle(page);
    const kept = state => [state.sortMode, state.serverSortMode, state.hasDateRange, state.serverHasDateRange];
    const KEPT = ['created', 'created', true, true];
    assert.deepEqual(kept(await viewState(page)), KEPT, 'the first tab is sorted by Created over the last 30 days');
    await clickTab(page, secondTabId);
    assert.deepEqual(kept(await viewState(page)), ['normal', 'normal', false, false], 'the second tab keeps its own');
    await clickTab(page, firstTabId);
    assert.deepEqual(kept(await viewState(page)), KEPT, 'back on the first tab, its sort and date range are kept');
    await searchFor(page, `${TAB_QUERIES[0]} note`);
    assert.deepEqual(kept(await viewState(page)), KEPT, 'a new search in the tab keeps them');
    await searchFor(page, TAB_QUERIES[0]);
    await page.evaluate(async () => {
      const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
      await CommandPalette.setSortMode('normal');
      await CommandPalette.setDateRangePreset('none');
    });
    await idle(page);
    await clickTab(page, secondTabId);
    await checkUntaggedViewStaysWithItsTab(page, firstTabId, secondTabId, ids.at(-1));
    await checkDuplicateCopiesEverything(page, firstTabId);
    await clickTab(page, secondTabId);
    // A search's text is shown in the tab list as text, never as markup.
    await searchFor(page, MARKUP_QUERY);
    const zone = await (await page.$('#tab-hover-zone')).boundingBox();
    await page.mouse.move(zone.x + zone.width / 2, zone.y + zone.height / 2);
    const label = `#search-contexts-list .tab-context-item[data-tab-id="${secondTabId}"] .tab-context-query`;
    await page.waitForSelector(label, {visible: true});
    assert.deepEqual(await page.$eval(label, node => ({text: node.textContent, elements: node.childElementCount})),
      {text: MARKUP_QUERY, elements: 0}, 'the tab list shows the search text as text');
    // With the cursor out of the search box, Enter over the list makes a new search context.
    await page.$eval('#search-input', input => input.blur());
    await checkEnterOverTheListMakesANewContext(page, label);
    // Not with the cursor in the search box,
    await page.click('#search-input');
    await waitForAppFinished(page);
    await checkEnterInTheSearchBoxMakesNoContext(page, label, 'cursor in the search box');
    // with search suggestions open under it or not,
    await clickAndSelectAll(page, '#search-input');
    await page.keyboard.type(TAB_QUERIES[0].slice(0, 3));
    await idle(page);
    assert.equal(await page.$eval('#search-suggestions', list => !list.hidden), true, 'search suggestions are open');
    await checkEnterInTheSearchBoxMakesNoContext(page, label, 'search suggestions open');
    // with the tree shown it does,
    await page.setViewport({width: 1440, height: 900});
    await page.click('#virtual-folders-button');
    await idle(page);
    await checkEnterOverTheListMakesANewContext(page, label);
    // and just after a folder was clicked in its tree.
    await page.setViewport({width: 1440, height: 900});
    if (!(await page.evaluate(() => document.body.classList.contains('virtual-folders-on')))) {
      await page.click('#virtual-folders-button');
      await idle(page);
    }
    await page.click(`#virtual-folders [data-virtual-folder="${FOLDER}"] .virtual-folder-name`);
    await idle(page);
    const folderTabRow = await page.evaluate(async () => {
      const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
      return mode.activeTabId;
    });
    await checkEnterOverTheListMakesANewContext(page, `#search-contexts-list .tab-context-item[data-tab-id="${folderTabRow}"] .tab-context-query`);
  }, async () => {
    await page.evaluate(async ids => {
      // Hides the tree again, as the suite found it.
      if (document.body.classList.contains('virtual-folders-on')) document.getElementById('virtual-folders-button').click();
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of ids) await NotesAPI.deleteNote(id);
    }, ids);
  });
}
