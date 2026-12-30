import assert from 'node:assert/strict';
import { waitForAppFinished } from './browser-app-idle.mjs';
import { holdFor } from './browser-waits.mjs';

// Sorted tabs: which new root notes may be added, the order staying frozen
// while a note is edited, and the surrounding notes staying on screen when the
// edited note moves to its sorted place on leaving edit mode.
//
// The fixture has more roots than the band of loaded roots (75 each side of
// the viewport), so a note that sorts to the far end is outside the band.

const ROOT_COUNT = 200;
const TOLERANCE_PX = 2;
// Long enough for a change that does not wait to have asked the server.
const WOULD_HAVE_ASKED_MS = 400;
// Longer than the infinite scroll's look (800 ms) and the scroll saver's: each has come round.
const LOOKS_COME_ROUND_MS = 1500;
// Long enough for a sort order that did not wait for the view request in flight to be saved.
const WOULD_HAVE_SAVED_MS = 200;
// The infinite scroll's look (POLL_INTERVAL_MS, infinite-scroll-service.js): a refresh it starts
// would reorder the list.
const SCROLL_LOOK_MS = 800;
const BLOCKED_MESSAGE = 'sort order';

async function createFixture(page) {
  return page.evaluate(async count => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const ids = [];
    // Distinct sizes (content volume), names (alphabetical) and creation times.
    for (let index = 0; index < count; index += 1) {
      const note = await NotesAPI.createNote(null, '');
      const label = String(index).padStart(3, '0');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>Sorted root ${label}: ${'x'.repeat(600 - index)}</p>`, '');
      ids.push(note.id);
    }
    return ids;
  }, ROOT_COUNT);
}

async function deleteNotes(page, ids) {
  await page.evaluate(async ids => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    for (const id of ids) await NotesAPI.deleteNote(id);
  }, ids);
}

async function reload(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitForAppFinished(page);
}

async function goToTop(page) {
  const isAtTop = await page.$eval('#scroll-to-top-button', button => button.disabled);
  if (isAtTop) return;
  await page.click('#scroll-to-top-button');
  await page.waitForFunction(() => document.getElementById('scroll-to-top-button').disabled);
  await waitForAppFinished(page);
}

async function runPaletteCommand(page, query) {
  await page.keyboard.down('Meta');
  await page.keyboard.press('/');
  await page.keyboard.up('Meta');
  await waitForAppFinished(page);
  await page.keyboard.type(query);
  await waitForAppFinished(page);
  await page.keyboard.press('Enter');
  await waitForAppFinished(page);
}

function modeState(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return {isEditing: mode.isEditing, currentNoteId: mode.currentNoteId, isLoading: mode.isLoading,
      rootCountTotal: mode.rootCountTotal};
  });
}

async function waitIdle(page) {
  await waitForAppFinished(page);
}

async function waitForEditing(page, noteId) {
  await page.waitForFunction(async noteId => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.isEditing && mode.currentNoteId === noteId && !mode.isLoading;
  }, {}, noteId);
  await waitForAppFinished(page);
}

function rootOrder(page) {
  return page.evaluate(() => [...document.querySelectorAll('#notes-container > .note')].map(note => note.dataset.noteId));
}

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

function noteTop(page, noteId) {
  return page.evaluate(noteId => document.querySelector(`[data-note-id="${noteId}"]`).getBoundingClientRect().top, noteId);
}

// After a scroll: the infinite scroll has looked at the new position (the first root on screen is
// the one it last saw at the top), and the band move it started, if any, has finished.
async function waitForScrollLook(page) {
  await page.waitForFunction(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const first = [...document.querySelectorAll('#notes-container > .note')].find(note => {
      const rect = note.getBoundingClientRect();
      return rect.bottom >= 0 && rect.top <= window.innerHeight;
    });
    return first !== undefined && mode.getVisibleRootRange().topRootId === first.dataset.noteId;
  });
  await waitForAppFinished(page);
}

// Hover the root at about a third down the screen (Enter outside edit mode acts there).
async function hoverRoot(page, noteId) {
  await page.evaluate(noteId => document.querySelector(`[data-note-id="${noteId}"]`).scrollIntoView({block: 'center'}), noteId);
  await waitForScrollLook(page);
  const point = await page.evaluate(noteId => {
    const rect = document.querySelector(`[data-note-id="${noteId}"] .note-content`).getBoundingClientRect();
    return {x: rect.left + 30, y: rect.top + Math.min(10, rect.height / 2)};
  }, noteId);
  await page.mouse.move(point.x, point.y);
  return point;
}

async function editRoot(page, noteId) {
  const point = await hoverRoot(page, noteId);
  await page.mouse.click(point.x, point.y);
  await waitForEditing(page, noteId);
}

// After a blocked action: nothing was created, a banner explains why, and
// scrolling afterwards still loads more roots without a fatal error.
async function assertBlocked(page, label, rootCountBefore) {
  await waitIdle(page);
  const banner = await bannerText(page);
  assert.ok(banner.toLowerCase().includes(BLOCKED_MESSAGE), `${label}: a banner should explain the block, got "${banner}"`);
  const {rootCountTotal} = await modeState(page);
  assert.equal(rootCountTotal, rootCountBefore, `${label}: no root note should be created`);
}

async function scrollThroughBand(page) {
  for (let step = 0; step < 6; step += 1) {
    await page.evaluate(() => window.scrollBy(0, window.innerHeight));
    await waitForScrollLook(page);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await waitForScrollLook(page);
  await waitIdle(page);
  assert.equal(await fatalText(page), '', 'scrolling the sorted tab must not hit a fatal error');
}

async function newNoteAtTopBlockedCase(page, ids, sortCommand, label) {
  await runPaletteCommand(page, sortCommand);
  const {rootCountTotal} = await modeState(page);
  await hoverRoot(page, (await rootOrder(page))[2]);
  await page.keyboard.press('Enter');
  await waitIdle(page);
  const banner = await bannerText(page);
  const state = await modeState(page);
  if (state.isEditing) {
    // Not blocked: scroll while editing the new note (how the crash was hit).
    await page.evaluate(() => window.scrollTo(0, 0));
    await waitForScrollLook(page);
    assert.equal(await fatalText(page), '', `${label}: a new note sorted outside the loaded band must not hit a fatal error`);
  }
  await scrollThroughBand(page);
  assert.ok(banner.toLowerCase().includes(BLOCKED_MESSAGE), `${label}: a banner should explain the block, got "${banner}"`);
  assert.equal(state.rootCountTotal, rootCountTotal, `${label}: no root note should be created`);
}

async function newNoteBelowBlockedCase(page, ids, sortCommand, label) {
  await runPaletteCommand(page, sortCommand);
  const {rootCountTotal} = await modeState(page);
  const target = (await rootOrder(page))[2];
  await editRoot(page, target);
  await page.keyboard.down('Meta');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Meta');
  await assertBlocked(page, `${label}, new note below a root`, rootCountTotal);
  const state = await modeState(page);
  assert.ok(state.isEditing && state.currentNoteId === target, `${label}: still editing the same note after the block`);
  await page.keyboard.press('Escape');
  await waitIdle(page);
}

async function newNoteAtTopAllowedCase(page, sortCommand, label, created) {
  await runPaletteCommand(page, sortCommand);
  const {rootCountTotal} = await modeState(page);
  await hoverRoot(page, (await rootOrder(page))[2]);
  await page.keyboard.press('Enter');
  await waitIdle(page);
  const state = await modeState(page);
  assert.equal(state.rootCountTotal, rootCountTotal + 1, `${label}: Enter adds a note`);
  assert.ok(state.isEditing, `${label}: the new note is being edited`);
  assert.equal((await rootOrder(page))[0], state.currentNoteId, `${label}: the new note is at the top`);
  created.push(state.currentNoteId);
  await page.keyboard.press('Escape');
  await waitIdle(page);
  assert.equal(await fatalText(page), '', `${label}: no fatal error`);
}

// Gives the page `window.__asksForSort(url, options)`: whether a request sets a sort order. It goes
// with the list in the new order (docs/design/differential-view-protocol.md, "Search contexts and
// their view in one request").
async function installSortRequestCheck(page) {
  await page.evaluate(() => {
    window.__asksForSort = (url, options) => url.endsWith('/notes/contexts-view')
      && JSON.parse(options.body).contextChanges.some(change => change.kind === 'sort-mode');
  });
}

// A view request already on its way when the user picks a sort order (the
// infinite-scroll poll moving the band, a link-title refresh) is answered in the
// old order. The new order's own refresh must still run after it: dropping it
// left the list and the sort chip in the old order although the tab was sorted.
// The page holds the request for the order before it is sent and the stray view's
// answer after the server sent it, so the requests land in that order every time.
async function sortWhileViewInFlightCase(page, ids) {
  await installSortRequestCheck(page);
  await waitIdle(page);
  assert.equal((await rootOrder(page))[0], ids[ids.length - 1], 'normal order: the newest root is first');
  // Since 2026-11-22 a sort order is a command and background work takes turns (turns.js): while
  // the order is being saved, the infinite scroll and a link-title refresh skip their round, so
  // no view can be asked for in the old order any more. The page holds the request for the order and
  // the case checks exactly that, then that the list opens in the new order.
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    const pageFetch = window.fetch;
    let releaseSort = null;
    const sortHeld = new Promise(resolve => { releaseSort = resolve; });
    let markSortAsked = null;
    const sortAsked = new Promise(resolve => { markSortAsked = resolve; });
    let isSortAsked = false;
    let isSortSaved = false;
    const held = {viewsAsked: 0, releaseSort, sorting: null, restore: () => { window.fetch = pageFetch; }};
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (window.__asksForSort(url, init) && !isSortAsked) {
        isSortAsked = true;
        markSortAsked();
        await sortHeld;
        const answer = await pageFetch(input, init);
        isSortSaved = true;
        return answer;
      }
      if (url.endsWith('/notes/view') && isSortAsked && !isSortSaved) held.viewsAsked += 1;
      return pageFetch(input, init);
    };
    held.sorting = CommandPalette.setSortMode('alphabetical');
    window.__sortWhileSaving = held;
    await sortAsked;
  });
  await holdFor(LOOKS_COME_ROUND_MS, "a time in which no view may be asked for: the infinite scroll's look and the scroll saver's each come round");
  const whileSaving = await page.evaluate(async () => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const held = window.__sortWhileSaving;
    delete window.__sortWhileSaving;
    const seen = {isTurnTaken: CommandGate.isTurnTaken(), viewsAsked: held.viewsAsked};
    held.releaseSort();
    await held.sorting.finally(held.restore);
    return seen;
  });
  assert.deepEqual(whileSaving, {isTurnTaken: true, viewsAsked: 0}, 'no view is asked for while the order is being saved');
  await waitIdle(page);
  const chip = await page.evaluate(() => ({
    shown: document.getElementById('root-sort-indicator').classList.contains('is-shown'),
    label: document.getElementById('root-sort-indicator-label').textContent,
  }));
  assert.deepEqual(chip, {shown: true, label: 'A–Z'}, 'the sort chip shows the new order');
  assert.equal((await rootOrder(page))[0], ids[0], 'the list is in the new order: Sorted root 000 first');
}

// The other order a slow network gives (2026-10-27): the view request already in flight
// reaches the server after the sort is saved. It is answered in the new order but around
// the old order's roots on screen, and the page caches that view; the sort's refresh,
// waiting its turn, then asked from that cache and the sorted list opened partway down.
async function sortWhileViewReachesServerLateCase(page, ids) {
  await installSortRequestCheck(page);
  await setSortModeAndWait(page, 'normal');
  assert.equal((await rootOrder(page))[0], ids[ids.length - 1], 'normal order: the newest root is first');
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    const {actionRefreshAndMaybeSelect} = await import('/static/js/modules/mode-manager/actions/ui-actions.js');
    const pageFetch = window.fetch;
    let releaseStray = null;
    const strayHeld = new Promise(resolve => { releaseStray = resolve; });
    let markStraySeen = null;
    const strayArrived = new Promise(resolve => { markStraySeen = resolve; });
    let straySeen = false;
    const held = {isSortSaved: false, releaseStray, sorting: null, strayView: null, restore: () => { window.fetch = pageFetch; }};
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (window.__asksForSort(url, init)) {
        const answer = await pageFetch(input, init);
        held.isSortSaved = true;
        return answer;
      }
      if (url.endsWith('/notes/view') && !straySeen) {
        straySeen = true;
        markStraySeen();
        await strayHeld;
      }
      return pageFetch(input, init);
    };
    // The page's fetch comes back here if setting up fails; otherwise in the second half.
    let isSetUp = false;
    try {
      held.strayView = actionRefreshAndMaybeSelect({context: 'stray view request', animateNoteChanges: false});
      await strayArrived;
      held.sorting = CommandPalette.setSortMode('alphabetical');
      window.__sortBesideStray = held;
      isSetUp = true;
    } finally {
      if (!isSetUp) held.restore();
    }
  });
  // The sort order waits for the view request in flight (turns.js, since 2026-11-22): it
  // is not saved beside it, so that request is never answered in the new order.
  await holdFor(WOULD_HAVE_SAVED_MS, 'a time in which the sort order must not be saved beside the view request in flight');
  await page.evaluate(async () => {
    const held = window.__sortBesideStray;
    delete window.__sortBesideStray;
    try {
      if (held.isSortSaved) throw new Error('the sort order was saved beside a view request in flight');
      held.releaseStray();
      await Promise.all([held.sorting, held.strayView]);
    } finally {
      held.restore();
    }
  });
  await waitIdle(page);
  assert.equal((await rootOrder(page))[0], ids[0], 'the sorted list opens at its top: Sorted root 000 first');
}

// A scroll save (the scroll poll's, the save after a search) is measured before the user
// picks a sort order and reaches the server after it. It belongs to the old order, which it
// must not put back: the tab reverted, also after a reload, while the menu still ticked the
// new order (then the save was a copy of the tabs carrying the old order; the scroll goes by
// name since 2026-11-17). Since 2026-11-23 the page's changes to the tabs go one at a time
// (tab-state-service.js, callTabStateApiAt): the page holds the save, and the sort order is not
// asked for until that save is answered, so it can no longer reach the server after it.
async function staleSnapshotAfterSortCase(page, ids) {
  await installSortRequestCheck(page);
  await setSortModeAndWait(page, 'normal');
  assert.equal((await rootOrder(page))[0], ids[ids.length - 1], 'normal order: the newest root is first');
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {persistTabStateSnapshot} = await import('/static/js/modules/mode-manager/services/tab-state-service.js');
    const pageFetch = window.fetch;
    let releaseSnapshot = null;
    const snapshotHeld = new Promise(resolve => { releaseSnapshot = resolve; });
    let markSnapshotSeen = null;
    const snapshotArrived = new Promise(resolve => { markSnapshotSeen = resolve; });
    let snapshotSeen = false;
    const held = {isSortAsked: false, releaseSnapshot, staleSave: null, sorting: null, restore: () => { window.fetch = pageFetch; }};
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.endsWith('/notes/tab-state/scroll') && init.method === 'POST' && !snapshotSeen) {
        snapshotSeen = true;
        markSnapshotSeen();
        await snapshotHeld;
      }
      if (window.__asksForSort(url, init)) held.isSortAsked = true;
      return pageFetch(input, init);
    };
    // The page's fetch comes back here if setting up fails; otherwise in the second half.
    let isSetUp = false;
    try {
      // A scroll the poll saves: it differs from the one sent last, so it is sent.
      mode.updateActiveTabScroll(1);
      held.staleSave = persistTabStateSnapshot();
      await snapshotArrived;
      held.sorting = CommandPalette.setSortMode('alphabetical');
      window.__sortBesideSnapshot = held;
      isSetUp = true;
    } finally {
      if (!isSetUp) held.restore();
    }
  });
  await holdFor(WOULD_HAVE_ASKED_MS, 'a time in which the sort order must not be asked for beside the scroll save not yet answered');
  await page.evaluate(async () => {
    const held = window.__sortBesideSnapshot;
    delete window.__sortBesideSnapshot;
    try {
      if (held.isSortAsked) throw new Error('the sort order was asked for beside a scroll save not yet answered');
      held.releaseSnapshot();
      await Promise.all([held.staleSave, held.sorting]);
    } finally {
      held.restore();
    }
  });
  await reload(page);
  const state = await page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return {sortMode: mode.activeTabSortMode, chip: document.getElementById('root-sort-indicator-label').textContent};
  });
  assert.deepEqual(state, {sortMode: 'alphabetical', chip: 'A–Z'}, 'after a reload the tab keeps the new order');
  assert.equal((await rootOrder(page))[0], ids[0], 'the list is in the new order: Sorted root 000 first');
}

async function setSortModeAndWait(page, sortMode) {
  await page.evaluate(async sortMode => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.setSortMode(sortMode);
  }, sortMode);
  await waitIdle(page);
}

// Among the roots a list just sorted opens with, and far enough down to stand mid-screen.
const FROZEN_ROOT = 10;

// Grow (content volume) or touch (updated) a root in the middle of the screen:
// while editing it keeps its neighbours; after Escape it moves to the top and
// the note that was below it stays where it was on screen.
async function frozenWhileEditingCase(page, sortCommand, label) {
  await runPaletteCommand(page, sortCommand);
  const order = await rootOrder(page);
  const target = order[FROZEN_ROOT];
  const before = order[FROZEN_ROOT - 1];
  const after = order[FROZEN_ROOT + 1];
  await editRoot(page, target);
  await page.evaluate(noteId => {
    const content = document.querySelector(`[data-note-id="${noteId}"] .note-content`);
    const range = document.createRange();
    range.selectNodeContents(content);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand('insertText', false, ` ${'y'.repeat(2000)}`);
  }, target);
  // Save, then refresh the view while still editing, as a poll or band move
  // would: the server now sorts the grown/touched note elsewhere.
  await page.evaluate(async noteId => {
    const {actionSaveNote} = await import('/static/js/modules/mode-manager/actions/content-actions.js');
    const {actionRefreshAndMaybeSelect} = await import('/static/js/modules/mode-manager/actions/ui-actions.js');
    await actionSaveNote(noteId);
    await actionRefreshAndMaybeSelect({startedAt: performance.now(), context: 'sorted-tab-test'});
  }, target);
  await waitIdle(page);
  await holdFor(SCROLL_LOOK_MS, "an infinite scroll look, in which the order frozen while editing must not change");
  await waitIdle(page);
  const editingOrder = await rootOrder(page);
  const index = editingOrder.indexOf(target);
  assert.ok(index > 0, `${label}: the edited note is still loaded`);
  assert.equal(editingOrder[index - 1], before, `${label}: while editing, the note keeps the note above it`);
  assert.equal(editingOrder[index + 1], after, `${label}: while editing, the note keeps the note below it`);

  const afterTop = await noteTop(page, after);
  await page.keyboard.press('Escape');
  await waitIdle(page);
  const exitedOrder = await rootOrder(page);
  assert.equal(exitedOrder[0], target, `${label}: after leaving edit mode the note moves to its sorted place (the top)`);
  const afterTopNow = await noteTop(page, after);
  assert.ok(Math.abs(afterTopNow - afterTop) <= TOLERANCE_PX,
    `${label}: the surrounding notes stay on screen: y=${Math.round(afterTop)} -> ${Math.round(afterTopNow)}`);
  assert.equal(await fatalText(page), '', `${label}: no fatal error`);
}

export async function checkSortedTabs(page) {
  const ids = await createFixture(page);
  const created = [];
  const failures = [];
  const check = async (name, body) => {
    try {
      await body();
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push(`${name}: ${error.message}`);
      if ((await modeState(page)).isEditing) {
        await page.keyboard.press('Escape');
        await waitForAppFinished(page);
      }
    }
  };
  try {
    await reload(page);
    // A reload keeps the tab's place (multi-view editing step 2): making the fixture can leave it
    // down the list, where the loaded band does not start with the newest root (Linux, whose
    // fonts wrap the notes taller, 2026-11-15). The cases start from the top.
    await goToTop(page);
    await check('sort while a view request is in flight', () => sortWhileViewInFlightCase(page, ids));
    await check('sort while a view request reaches the server late', () => sortWhileViewReachesServerLateCase(page, ids));
    await check('stale tab-state snapshot after a sort', () => staleSnapshotAfterSortCase(page, ids));
    // The reported crash: Enter in a content-volume tab added an empty note
    // that sorted to the far end, outside the band on screen.
    await check('content volume, Enter', () => newNoteAtTopBlockedCase(page, ids, 'Sort order: Content volume', 'content volume'));
    await check('alphabetical, Enter', () => newNoteAtTopBlockedCase(page, ids, 'Sort order: Alphabetical', 'alphabetical'));
    await check('content volume, new below', () => newNoteBelowBlockedCase(page, ids, 'Sort order: Content volume', 'content volume'));
    await check('created, new below', () => newNoteBelowBlockedCase(page, ids, 'Sort order: Datetime created', 'created'));
    await check('created, Enter', () => newNoteAtTopAllowedCase(page, 'Sort order: Datetime created', 'created', created));
    await check('updated, Enter', () => newNoteAtTopAllowedCase(page, 'Sort order: Datetime last updated', 'updated', created));
    await check('content volume, frozen', () => frozenWhileEditingCase(page, 'Sort order: Content volume', 'content volume'));
    await check('updated, frozen', () => frozenWhileEditingCase(page, 'Sort order: Datetime last updated', 'updated'));
    assert.deepEqual(failures, [], `sorted tab failures:\n${failures.join('\n')}`);
  } finally {
    await runPaletteCommand(page, 'Sort order: Normal');
    await deleteNotes(page, [...ids, ...created]);
    await reload(page);
  }
}
