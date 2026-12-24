import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { joinedPlaces } from './browser-joined-scripts.mjs';
import { waitForAppFinished, whileBusy } from './browser-app-idle.mjs';
import { holdFor, pollUntil } from './browser-waits.mjs';

// A change of what the view shows is a command, whatever asks for it (agreed with the maintainer
// 2026-11-22, cases 1 to 5; docs/ui/command-gate.md, "Turns"). The list is sorted by Created.
// 1. The × of the sort chip (and of the Untagged chip) while background work has the turn: the
//    change waits for it, then is made. It started at once, beside it.
// 2. A view entry chosen in the command palette while background work has the turn: the same.
// 3. A palette entry chosen while another command runs: it waits for that command, then runs.
// 4. The × clicked twice quickly: the server is asked once.
// 5. (Everything else is as before: a click during a command is ignored.)

const WINDOW = {width: 1200, height: 800};
// Long enough for a change that does not wait to have asked the server.
const WOULD_HAVE_ASKED_MS = 400;
const NOTHING_ASKED = 'a window in which a change that does not wait would have asked the server';
// How long the record may take to say a tab change sent with no turn taken.
const SAID_WITHIN_MS = 5000;
const ROWS_TO_LOOK_THROUGH = 12;
const LATE_SEARCH = 'zqlateanswer';

async function idle(page) {
  await waitForAppFinished(page);
}

// What this view shows now.
function view(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return {sort: mode.activeTabSortMode, untagged: mode.isUntaggedView};
  });
}

function setView(page, name, value) {
  return page.evaluate(async ({name, value}) => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette[name](value);
  }, {name, value});
}

// Takes the turn and keeps it until letGo: background work, or a command.
async function hold(page, kind) {
  await idle(page);
  await page.evaluate(async (kind) => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const held = new Promise((resolve) => { window.__letTurnGo = resolve; });
    if (kind === 'command') {
      void CommandGate.run('test.heldCommand', () => held);
    } else {
      void CommandGate.runBackground('test.heldBackgroundWork', () => held);
    }
  }, kind);
}

async function letGo(page) {
  await page.evaluate(() => window.__letTurnGo());
  await idle(page);
}

// Opens the palette on `query` with the entry `endpointId` highlighted.
async function paletteOn(page, query, endpointId) {
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.open();
  });
  await page.waitForSelector('#command-palette-input', {visible: true});
  await page.type('#command-palette-input', query);
  await page.waitForSelector(`#command-palette-results [data-endpoint-id="${endpointId}"]`);
  const selected = () => page.$eval('#command-palette-results .command-palette-row.selected', row => row.dataset.endpointId);
  for (let row = 0; row < ROWS_TO_LOOK_THROUGH && (await selected()) !== endpointId; row += 1) {
    await page.keyboard.press('ArrowDown');
  }
  assert.equal(await selected(), endpointId, `the palette highlights ${endpointId}`);
}

async function closePalette(page) {
  const isOpen = await page.evaluate(() => {
    const modal = document.getElementById('command-palette-modal');
    return modal !== null && modal.style.display !== 'none' && document.querySelector('#command-palette-input') !== null;
  });
  if (isOpen) await page.keyboard.press('Escape');
  await idle(page);
}

async function theChipsWaitForBackgroundWork(page, asked) {
  await setView(page, 'setSortMode', 'created');
  await idle(page);
  let before = asked.length;
  await hold(page, 'background');
  // The click this case is about: sent while background work has the turn.
  await whileBusy(page, () => page.click('#root-sort-indicator-clear'));
  await holdFor(WOULD_HAVE_ASKED_MS, NOTHING_ASKED);
  assert.deepEqual({asked: asked.length - before, ...await view(page)}, {asked: 0, sort: 'created', untagged: false},
    'the sort chip\'s ×: nothing is asked while background work has the turn');
  await letGo(page);
  assert.deepEqual({asked: asked.length - before, sort: (await view(page)).sort}, {asked: 1, sort: 'normal'},
    'then the order is changed, once');

  await setView(page, 'setIsUntaggedView', true);
  await idle(page);
  before = asked.length;
  await hold(page, 'background');
  await whileBusy(page, () => page.click('#untagged-view-indicator-clear'));
  await holdFor(WOULD_HAVE_ASKED_MS, NOTHING_ASKED);
  assert.deepEqual({asked: asked.length - before, untagged: (await view(page)).untagged}, {asked: 0, untagged: true},
    'the Untagged chip\'s ×: nothing is asked while background work has the turn');
  await letGo(page);
  assert.deepEqual({asked: asked.length - before, untagged: (await view(page)).untagged}, {asked: 1, untagged: false},
    'then the view is changed, once');
}

async function aPaletteEntryWaitsForBackgroundWork(page, asked) {
  await paletteOn(page, 'created', 'view.sort_mode.created');
  const before = asked.length;
  await hold(page, 'background');
  await page.keyboard.press('Enter');
  await holdFor(WOULD_HAVE_ASKED_MS, NOTHING_ASKED);
  assert.deepEqual({asked: asked.length - before, sort: (await view(page)).sort}, {asked: 0, sort: 'normal'},
    'a palette entry: nothing is asked while background work has the turn');
  await letGo(page);
  assert.deepEqual({asked: asked.length - before, sort: (await view(page)).sort}, {asked: 1, sort: 'created'},
    'then the order is changed, once');
  await closePalette(page);
}

async function aPaletteEntryWaitsForACommand(page, asked) {
  await paletteOn(page, 'normal', 'view.sort_mode.normal');
  const before = asked.length;
  await hold(page, 'command');
  await page.keyboard.press('Enter');
  await holdFor(WOULD_HAVE_ASKED_MS, NOTHING_ASKED);
  assert.deepEqual({asked: asked.length - before, sort: (await view(page)).sort}, {asked: 0, sort: 'created'},
    'a palette entry: nothing is asked while another command runs');
  await letGo(page);
  await page.waitForFunction(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.activeTabSortMode === 'normal';
  });
  await idle(page);
  assert.equal(asked.length - before, 1, 'then the order is changed, once');
  await closePalette(page);
}

async function twoQuickClicksAskOnce(page, asked) {
  await setView(page, 'setSortMode', 'created');
  await idle(page);
  const before = asked.length;
  await page.evaluate(() => {
    const clear = document.getElementById('root-sort-indicator-clear');
    clear.click();
    clear.click();
  });
  await idle(page);
  assert.deepEqual({asked: asked.length - before, sort: (await view(page)).sort}, {asked: 1, sort: 'normal'},
    'the × clicked twice: the server is asked once');
}

// 6. The page's own changes to the tabs go one at a time, so no answer arrives after a newer
//    one: while the save of a typed search is not answered, the Untagged view chosen meanwhile
//    is not asked for. Asked beside it, the search's answer, coming last, turned Untagged off
//    again (docs/future-plans/one-writer-refactoring.md, idea 4).
// The suites' runner fails a run in which the page changed its tabs with no turn taken
// (browser-app-idle.mjs says each, browser-smoke.mjs reads them). Here that record is checked
// itself: the tree's setting is sent to the server as it is, with no turn, by this script itself
// and in a command, and only the first is said.
async function aChangeOutsideATurnIsSaid(page) {
  await idle(page);
  await page.evaluate(async () => {
    const {setTreeShownOnServer} = await import('/static/js/modules/mode-manager/services/tab-state-service.js');
    const {isVirtualFoldersShown} = await import('/static/js/modules/mode-manager/services/virtual-folders-state.js');
    window.__metalistRequests.outsideTurnsAskedFor = [];
    // From a timer, as a control of the page's would send it: a change this script sent itself
    // would be told by its own frame, and left out.
    // The timer calls MetaList's function itself, so no frame of this script is on the way.
    setTimeout(setTreeShownOnServer, 0, isVirtualFoldersShown());
  });
  // Asked until the record says it, up to SAID_WITHIN_MS; the assertions below say what was there.
  await pollUntil(() => page.evaluate(() => window.__metalistRequests.outsideTurnsAskedFor.length), count => count > 0, SAID_WITHIN_MS);
  const said = await page.evaluate(async () => {
    const {setTreeShownOnServer} = await import('/static/js/modules/mode-manager/services/tab-state-service.js');
    const {isVirtualFoldersShown} = await import('/static/js/modules/mode-manager/services/virtual-folders-state.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const requests = window.__metalistRequests;
    const outside = [...requests.outsideTurnsAskedFor];
    await setTreeShownOnServer(isVirtualFoldersShown());
    const afterOwnCall = [...requests.outsideTurnsAskedFor];
    await CommandGate.run('test.treeShown', () => setTreeShownOnServer(isVirtualFoldersShown()));
    const afterCommand = [...requests.outsideTurnsAskedFor];
    requests.outsideTurnsAskedFor = null;
    return {outside, afterOwnCall, afterCommand};
  });
  assert.equal(said.outside.length, 1, `a tab change sent with no turn taken is said once (${JSON.stringify(said)})`);
  const inModules = await joinedPlaces(new URL(page.url()).origin);
  assert.match(inModules(said.outside[0]), /tree-shown.*no turn.*tab-state-service/, 'it names the request and where it came from');
  assert.deepEqual(said.afterOwnCall, said.outside, 'a change the suite sends itself is not the page\'s, and is not said');
  assert.deepEqual(said.afterCommand, said.outside, 'the same change sent in a command is not said');
}

async function aLateAnswerChangesNothing(page, asked) {
  await idle(page);
  await page.evaluate(() => {
    const send = window.fetch;
    const held = {asked: false, release: null, restore: () => { window.fetch = send; }};
    const released = new Promise((resolve) => { held.release = resolve; });
    window.__heldSearchAnswer = held;
    window.fetch = async (resource, options) => {
      const answer = await send(resource, options);
      if (String(resource).endsWith('/tab-state/search') && !held.asked) {
        held.asked = true;
        await released;
      }
      return answer;
    };
  });
  const version = () => page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.tabStateVersion;
  });
  await page.evaluate(async (text) => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    mode.setSearchQuery(text);
  }, LATE_SEARCH);
  await page.waitForFunction(() => window.__heldSearchAnswer.asked);
  const before = asked.length;
  const versionBefore = await version();
  // Not awaited: it is done only once the search is answered.
  const chosen = setView(page, 'setIsUntaggedView', true);
  await holdFor(WOULD_HAVE_ASKED_MS, NOTHING_ASKED);
  assert.equal(asked.length - before, 0, 'a typed search not answered yet: the Untagged view is not asked for');
  await page.evaluate(() => window.__heldSearchAnswer.release());
  await chosen;
  await idle(page);
  assert.deepEqual({asked: asked.length - before, untagged: (await view(page)).untagged, newer: (await version()) > versionBefore},
    {asked: 1, untagged: true, newer: true}, 'then it is asked for, once, and stays');
}

export async function checkViewCommands(page) {
  await page.setViewport(WINDOW);
  // Each request that changes what a search context shows: here its order or its Untagged view.
  const asked = [];
  const note = request => {
    if (request.url().endsWith('/notes/contexts-view')) asked.push(request.url());
  };
  page.on('request', note);
  await runThenCleanUp('view commands', async () => {
    await idle(page);
    await theChipsWaitForBackgroundWork(page, asked);
    await aPaletteEntryWaitsForBackgroundWork(page, asked);
    await aPaletteEntryWaitsForACommand(page, asked);
    await twoQuickClicksAskOnce(page, asked);
    await aLateAnswerChangesNothing(page, asked);
    // The record is Chrome's (browser-smoke.mjs says why).
    if (process.env.BROWSER_TEST_BROWSER === 'chrome') await aChangeOutsideATurnIsSaid(page);
  }, async () => {
    page.off('request', note);
    await page.evaluate(() => { if (typeof window.__letTurnGo === 'function') window.__letTurnGo(); });
    await page.evaluate(() => {
      if (window.__heldSearchAnswer === undefined) return;
      window.__heldSearchAnswer.release();
      window.__heldSearchAnswer.restore();
    });
    await page.evaluate(async () => {
      const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
      if (mode.searchQuery !== '') mode.setSearchQuery('');
    });
    await closePalette(page);
    await setView(page, 'setIsUntaggedView', false);
    await setView(page, 'setSortMode', 'normal');
    await idle(page);
  });
}
