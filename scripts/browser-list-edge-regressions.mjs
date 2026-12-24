import assert from 'node:assert/strict';

import {runThenCleanUp} from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';
import { holdFor, pollUntil } from './browser-waits.mjs';
import {installSaveRequestCheck} from './browser-note-requests.mjs';


// The up and down arrows (docs/ui/interaction-principles.md, docs/ui/controls.md):
// each goes to its end of the list, the last note's bottom at the bottom of the
// window for the down arrow; with notes unloaded beyond the loaded band the view
// is rebuilt at that end; an arrow is dimmed at its end; a click while editing
// first leaves edit mode, saving the note. Go to Bottom in the background menu
// does what the down arrow does.

// Positions are compared to the pixel; 1px covers sub-pixel rounding only.
// Longer than the few milliseconds between a click's press and its release.
const SLOW_SAVE_MS = 300;
const EXACT_PX = 1;
const TALL_TAG = 'edgetallfixture';
const SHORT_TAG = 'edgeshortfixture';


async function idle(page) {
  await waitForAppFinished(page);
}

async function reload(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
}

// Roots top to bottom: "Edge 1" … "Edge 160" (one line), "Tall 1" … "Tall 20"
// (three lines, tagged), "Short 1" … "Short 3" (tagged). More roots than the
// loaded band, so the end of the full list starts unloaded.
async function createFixture(page) {
  const specs = [
    ...Array.from({length: 160}, (_, index) => ({html: `<p>Edge ${index + 1}: one line.</p>`, tags: ''})),
    ...Array.from({length: 20}, (_, index) => ({
      html: [1, 2, 3].map(line => `<p>Tall ${index + 1} line ${line}: ordinary sentence text giving the line a realistic width.</p>`).join(''),
      tags: TALL_TAG,
    })),
    ...Array.from({length: 3}, (_, index) => ({html: `<p>Short ${index + 1}: a short note.</p>`, tags: SHORT_TAG})),
  ];
  return page.evaluate(async specs => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const ids = [];
    // createNote(null, '') inserts at the top, so create bottom-up.
    for (const spec of specs.reverse()) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, spec.html, spec.tags);
      ids.push(note.id);
    }
    return ids;
  }, specs);
}

async function deleteFixture(page, ids) {
  await page.evaluate(async ids => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    for (const id of ids) await NotesAPI.deleteNote(id);
  }, ids);
}

async function search(page, query) {
  await page.click('#search-input');
  await page.evaluate(() => document.getElementById('search-input').select());
  await page.keyboard.press('Backspace');
  // The search runs as you type (Enter would add a note at the top).
  if (query.length > 0) await page.keyboard.type(query);
  await waitForAppFinished(page);
  await idle(page);
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
}

function pageState(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const roots = [...document.querySelectorAll('#notes-container > .note')];
    const label = note => note.querySelector(':scope > .note-content').textContent.trim().split(/:| line /)[0];
    return {
      scrollY: window.scrollY,
      maxScrollY: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
      firstRoot: roots.length > 0 ? label(roots[0]) : null,
      lastRoot: roots.length > 0 ? label(roots[roots.length - 1]) : null,
      upDisabled: document.getElementById('scroll-to-top-button').disabled,
      downDisabled: document.getElementById('scroll-to-bottom-button').disabled,
      isEditing: mode.isEditing,
    };
  });
}

function startScrollSampling(page) {
  return page.evaluate(() => {
    window.__edgeScrolls = [];
    const sample = () => {
      window.__edgeScrolls.push(window.scrollY);
      if (window.__edgeScrolls.length < 120) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

async function clickArrow(page, which) {
  await page.click(which === 'down' ? '#scroll-to-bottom-button' : '#scroll-to-top-button');
  await idle(page);
}

function assertAtBottom(label, state, lastRoot) {
  assert.ok(Math.abs(state.scrollY - state.maxScrollY) <= EXACT_PX,
    `${label}: the page should be at its bottom (y=${Math.round(state.maxScrollY)}), got y=${Math.round(state.scrollY)}`);
  assert.equal(state.lastRoot, lastRoot, `${label}: the last loaded root should be "${lastRoot}"`);
  assert.equal(state.downDisabled, true, `${label}: the down arrow should be dimmed at the bottom`);
  assert.equal(state.upDisabled, false, `${label}: the up arrow should be available`);
}

function assertAtTop(label, state, firstRoot) {
  assert.equal(state.scrollY, 0, `${label}: the page should be at the top`);
  assert.equal(state.firstRoot, firstRoot, `${label}: the first loaded root should be "${firstRoot}"`);
  assert.equal(state.upDisabled, true, `${label}: the up arrow should be dimmed at the top`);
}

// The end of the full list is not loaded: the view is rebuilt at the end, the
// last note's bottom at the bottom of the window; then the up arrow rebuilds
// it from the first note.
async function unloadedEndsCase(page) {
  await reload(page);
  // A reload keeps the tab's place (multi-view editing step 2), which may be near the end: the
  // up arrow starts this case at the top of the list.
  if (!(await pageState(page)).upDisabled) await clickArrow(page, 'up');
  const start = await pageState(page);
  assert.equal(start.downDisabled, false, 'unloaded end: the down arrow should be available at the top');
  assert.notEqual(start.lastRoot, 'Short 3', 'unloaded end: the end of the list should start unloaded');
  await clickArrow(page, 'down');
  assertAtBottom('down arrow, end unloaded', await pageState(page), 'Short 3');
  await clickArrow(page, 'up');
  assertAtTop('up arrow, start unloaded', await pageState(page), 'Edge 1');
}

// A list started at the top opens with a first window of notes, and the rest comes as the user
// scrolls, before the last one loaded is reached (docs/design/differential-view-protocol.md, "The
// first window"; 2026-12-24). A list left scrolled down opens around where it was.
const FIRST_WINDOW = 32;
const FULL_WINDOW = 76;
const NEAR_THE_EDGE = 12;

function loadedRoots(page) {
  return page.evaluate(() => {
    const roots = [...document.querySelectorAll('#notes-container > .note')];
    return {
      count: roots.length,
      first: roots[0].querySelector(':scope > .note-content').textContent.trim().split(':')[0],
      scrollY: window.scrollY,
    };
  });
}

function runAsCommand(page, module, name, args) {
  return page.evaluate(async (module, name, args) => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const loaded = await import(`/static/js/modules/${module}`);
    await CommandGate.runWhenFree('test.command', () => loaded[name](...args));
  }, module, name, args);
}

const KEYBOARD_EVENTS = 'mode-manager/events/keyboard-events.js';

async function choose(page, command, value) {
  await page.evaluate(async (command, value) => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette[command](value);
  }, command, value);
  await idle(page);
}

function activeTab(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.activeTabId;
  });
}

async function goToContext(page, tabId) {
  await runAsCommand(page, KEYBOARD_EVENTS, 'switchToTabContext', [tabId, {closes: []}]);
  await idle(page);
}

function assertFirstWindow(label, loaded) {
  assert.deepEqual(loaded, {count: FIRST_WINDOW, first: 'Edge 1', scrollY: 0}, `${label}: opens with the first notes`);
}

// Scrolls to where the last root loaded is a few roots under the window, and says what stays put.
async function scrollNearTheEdge(page) {
  return page.evaluate(rootsLeft => {
    const roots = [...document.querySelectorAll('#notes-container > .note')];
    const lastShown = roots[roots.length - 1 - rootsLeft];
    window.scrollTo({top: window.scrollY + lastShown.getBoundingClientRect().bottom - window.innerHeight, behavior: 'instant'});
    return {lastLoaded: roots[roots.length - 1].dataset.noteId, watched: lastShown.dataset.noteId, bottom: lastShown.getBoundingClientRect().bottom};
  }, NEAR_THE_EDGE);
}

async function firstWindowCase(page) {
  await search(page, '');
  await choose(page, 'setSortMode', 'alphabetical');
  await choose(page, 'setSortMode', 'normal');
  assertFirstWindow('sort order', await loadedRoots(page));
  await reload(page);
  assertFirstWindow('page load', await loadedRoots(page));

  // More comes on its own, with the note at the window's bottom where it was.
  const near = await scrollNearTheEdge(page);
  await page.waitForFunction(last => {
    const roots = document.querySelectorAll('#notes-container > .note');
    return roots[roots.length - 1].dataset.noteId !== last;
  }, {timeout: BAND_MOVES_WITHIN_MS}, near.lastLoaded);
  await idle(page);
  const after = await page.evaluate(id => document.querySelector(`#notes-container > .note[data-note-id="${id}"]`).getBoundingClientRect().bottom, near.watched);
  assert.ok(Math.abs(after - near.bottom) <= EXACT_PX, `scrolling: the note at the window's bottom stays (${near.bottom} to ${after})`);
  assert.ok((await loadedRoots(page)).count < FULL_WINDOW, 'scrolling: the notes below come in pieces');

  // Left scrolled down, then shown again with nothing kept of it: where it was, notes on both sides.
  const topNote = () => page.evaluate(() => {
    const root = [...document.querySelectorAll('#notes-container > .note')].find(note => note.getBoundingClientRect().bottom > 0);
    return {name: root.querySelector(':scope > .note-content').textContent.trim().split(':')[0], top: root.getBoundingClientRect().top};
  });
  const first = await activeTab(page);
  const left = await topNote();
  await runAsCommand(page, KEYBOARD_EVENTS, 'createBlankSearchContextFromHover', []);
  await idle(page);
  assertFirstWindow('new context', await loadedRoots(page));
  const second = await activeTab(page);
  await reload(page);
  assertFirstWindow('page load in the new context', await loadedRoots(page));
  await goToContext(page, first);
  const back = await topNote();
  assert.equal(back.name, left.name, 'a context left scrolled down opens where it was');
  assert.ok(Math.abs(back.top - left.top) <= EXACT_PX, `a context left scrolled down opens where it was (${left.top} to ${back.top})`);
  assert.ok((await loadedRoots(page)).count > FIRST_WINDOW, 'with the notes around it');

  // The other way: a context left at its top, not shown since the page loaded.
  await reload(page);
  await goToContext(page, second);
  assertFirstWindow('a context left at its top', await loadedRoots(page));
  await runAsCommand(page, KEYBOARD_EVENTS, 'chooseFolder', ['', false]);
  await idle(page);
  assertFirstWindow('folder', await loadedRoots(page));
  await runAsCommand(page, KEYBOARD_EVENTS, 'switchToTabContext', [first, {closes: [second]}]);
  await idle(page);
}

// A request for more notes that meets a dropped connection (scrolling on a phone) does not stop
// the list loading more: the request waits and is sent again once requests work (checked
// 2026-12-11, after an audit asked whether the "request under way" mark could stay set; it can
// only after a rejected request: whileMarkedPending, infinite-scroll-band-check.js).
const BAND_MOVES_WITHIN_MS = 15000;

async function failedBandRequestCase(page) {
  await search(page, '');
  await reload(page);
  if (!(await pageState(page)).upDisabled) await clickArrow(page, 'up');
  const start = await pageState(page);
  assert.notEqual(start.lastRoot, 'Short 3', 'failed band request: the end of the list should start unloaded');
  // The next requests for the list fail as a dropped connection does.
  await page.evaluate(() => {
    const pageFetch = window.fetch;
    window.__failedBandRequests = 0;
    window.__restoreBandFetch = () => { window.fetch = pageFetch; };
    window.fetch = (resource, options) => {
      const address = String(resource instanceof Request ? resource.url : resource);
      if (!address.includes('/notes/view')) return pageFetch(resource, options);
      window.__failedBandRequests += 1;
      return Promise.reject(new TypeError('Failed to fetch'));
    };
  });
  // To the bottom of the loaded notes: the list asks for the notes below, and is failed.
  await page.evaluate(() => window.scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'}));
  await page.waitForFunction(() => window.__failedBandRequests > 0, {timeout: BAND_MOVES_WITHIN_MS});
  await page.evaluate(() => window.__restoreBandFetch());
  // Requests work again: scrolled to the bottom of what is loaded, the notes below come.
  const loaded = await pollUntil(async () => {
    await page.evaluate(() => window.scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'}));
    return (await pageState(page)).lastRoot;
  }, lastRoot => lastRoot !== start.lastRoot, BAND_MOVES_WITHIN_MS);
  assert.notEqual(loaded, start.lastRoot, 'failed band request: once requests work again, scrolling down loads the notes below');
  await idle(page);
}

// The end is loaded (a search for the twenty tall notes): the page scrolls
// smoothly down to it, never backwards, in about a quarter of a second.
async function loadedEndCase(page) {
  await search(page, TALL_TAG);
  const start = await pageState(page);
  assert.equal(start.lastRoot, 'Tall 20', 'loaded end: the search should load all twenty tall notes');
  assert.ok(start.maxScrollY > 0, 'loaded end: the search should be taller than the window');
  await startScrollSampling(page);
  await clickArrow(page, 'down');
  assertAtBottom('down arrow, end loaded', await pageState(page), 'Tall 20');
  const scrolls = await page.evaluate(() => window.__edgeScrolls);
  const moving = scrolls.filter((y, index) => index === 0 || y !== scrolls[index - 1]);
  assert.ok(moving.length > 2, `down arrow, end loaded: the page should scroll smoothly, got ${moving.length} positions`);
  assert.ok(moving.every((y, index) => index === 0 || y > moving[index - 1]), 'down arrow, end loaded: the scroll should only move down');
}

// A list shorter than the window: both arrows dimmed.
async function shortListCase(page) {
  await search(page, SHORT_TAG);
  const state = await pageState(page);
  assert.equal(state.maxScrollY, 0, 'short list: the three notes should fit in the window');
  assert.equal(state.upDisabled, true, 'short list: the up arrow should be dimmed');
  assert.equal(state.downDisabled, true, 'short list: the down arrow should be dimmed');
}

async function editAtEndOfLine(page, prefix) {
  const point = await page.evaluate(prefix => {
    const paragraph = [...document.querySelectorAll('#notes-container p')].find(p => p.textContent.trim().startsWith(prefix));
    const rect = paragraph.getBoundingClientRect();
    return {x: rect.right - 4, y: rect.top + rect.height / 2};
  }, prefix);
  await page.mouse.click(point.x, point.y);
  await page.waitForFunction(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.isEditing && !mode.isLoading;
  });
  await waitForAppFinished(page);
  // The click put the caret at the end of the line.
  await page.keyboard.type(' edited');
  await waitForAppFinished(page);
}

async function assertSavedAfterReload(page, label, prefix) {
  await reload(page);
  await search(page, TALL_TAG);
  const saved = await page.evaluate(prefix => [...document.querySelectorAll('#notes-container p')]
    .some(p => p.textContent.trim().startsWith(prefix) && p.textContent.includes(' edited')), prefix);
  assert.equal(saved, true, `${label}: the edit should be saved`);
}

// While editing, either arrow first leaves edit mode (saved), then goes to its end.
// A save that takes longer than a click: the arrow's click then arrives while the press's own
// leaving of edit mode is still saving. The arrow once gave up there and did not scroll (GitHub,
// Firefox, 2026-11-26, where a save took 220 ms).
// The page asks the suite to hold a save (holdFor runs here, not in the page). While held, the
// save counts as MetaList's own work put off, as the request it stands for, so a wait for
// MetaList to have finished waits for it.
const HOLD_SAVE_BINDING = '__listEdgeHoldSave';
const pagesHoldingSaves = new WeakSet();

async function slowSaves(page, isSlow) {
  await installSaveRequestCheck(page);
  if (isSlow && !pagesHoldingSaves.has(page)) {
    pagesHoldingSaves.add(page);
    await page.exposeFunction(HOLD_SAVE_BINDING, () => holdFor(SLOW_SAVE_MS, 'a slow server: the save is sent after the click arrives'));
  }
  await page.evaluate(({isSlow, binding}) => {
    if (!isSlow) {
      window.fetch = window.__fetchBeforeSlowSaves;
      return;
    }
    const pageFetch = window.fetch;
    window.__fetchBeforeSlowSaves = pageFetch;
    let held = 0;
    window.fetch = async (resource, options) => {
      const url = String(resource instanceof Request ? resource.url : resource);
      if (window.__storesTypedText(url, options)) {
        const requests = window.__metalistRequests;
        held += 1;
        const key = `slow save ${held}`;
        requests.waiting.set(key, 'a save held as by a slow server');
        try {
          await window[binding]();
        } finally {
          requests.waiting.delete(key);
          requests.lastActivityAt = Date.now();
        }
      }
      return pageFetch(resource, options);
    };
  }, {isSlow, binding: HOLD_SAVE_BINDING});
}

async function editingCases(page) {
  await search(page, TALL_TAG);
  await editAtEndOfLine(page, 'Tall 1 line 1:');
  await slowSaves(page, true);
  await clickArrow(page, 'down');
  await slowSaves(page, false);
  const afterDown = await pageState(page);
  assert.equal(afterDown.isEditing, false, 'editing, down arrow: edit mode should end');
  assertAtBottom('editing, down arrow', afterDown, 'Tall 20');

  await editAtEndOfLine(page, 'Tall 20 line 3:');
  await clickArrow(page, 'up');
  const afterUp = await pageState(page);
  assert.equal(afterUp.isEditing, false, 'editing, up arrow: edit mode should end');
  assertAtTop('editing, up arrow', afterUp, 'Tall 1');

  await assertSavedAfterReload(page, 'editing, down arrow', 'Tall 1 line 1:');
  await assertSavedAfterReload(page, 'editing, up arrow', 'Tall 20 line 3:');
}

// Go to › Bottom in the background menu does what the down arrow does. From the middle of
// the list, so Go to holds both Top and Bottom.
async function menuGoToBottomCase(page) {
  await search(page, '');
  await reload(page);
  await page.evaluate(() => window.scrollTo(0, (document.documentElement.scrollHeight - window.innerHeight) / 2));
  await idle(page);
  // The empty lane right of the notes column.
  const point = await page.evaluate(() => {
    const column = document.getElementById('notes-container').getBoundingClientRect();
    return {x: Math.round((column.right + window.innerWidth) / 2), y: Math.round(window.innerHeight / 2)};
  });
  await page.mouse.click(point.x, point.y, {button: 'right'});
  await page.waitForSelector('#context-menu.is-visible');
  for (const [menu, label] of [['#context-menu', 'Go to'], ['#context-submenu', 'Bottom']]) {
    const labels = await page.$$eval(`${menu} .context-menu-item-label`, nodes => nodes.map(node => node.textContent.trim()));
    assert.ok(labels.includes(label), `menu: the background menu should offer ${label}, got ${labels.join(' | ')}`);
    const item = await page.evaluateHandle(({menu, label}) => [...document.querySelectorAll(`${menu} .context-menu-item`)]
      .find(node => node.querySelector('.context-menu-item-label').textContent.trim() === label), {menu, label});
    await item.asElement().click();
    await waitForAppFinished(page);
  }
  await idle(page);
  assertAtBottom('menu Go to Bottom', await pageState(page), 'Short 3');
}

export async function checkListEdges(page) {
  const ids = await createFixture(page);
  const failures = [];
  const check = async (name, body) => {
    try {
      await body();
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push(`${name}: ${error.message}`);
      await page.keyboard.press('Escape');
      await waitForAppFinished(page);
    }
  };
  await runThenCleanUp('list edge', async () => {
    await check('unloaded ends', () => unloadedEndsCase(page));
    await check('first window', () => firstWindowCase(page));
    await check('failed band request', () => failedBandRequestCase(page));
    await check('loaded end', () => loadedEndCase(page));
    await check('short list', () => shortListCase(page));
    await check('editing', () => editingCases(page));
    await check('menu Go to Bottom', () => menuGoToBottomCase(page));
    assert.deepEqual(failures, [], `list edge failures:\n${failures.join('\n')}`);
  }, async () => {
    await search(page, '');
    await deleteFixture(page, ids);
    await reload(page);
  });
}
