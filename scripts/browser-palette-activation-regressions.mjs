import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';


// One activation of a command palette item does one thing. Picking an item first
// records the use (a round trip to the server) and only then runs it; a second
// activation in that time (a double-click, Enter twice, a click then Enter) used to
// run the item again, so a dialog opened twice: "[BaseModal] ontologyModal is already
// open" (reported 2026-10-19). The cases agreed with the user:
//   1. double-click a dialog item: it opens once, no error
//   2. Enter twice quickly: it opens once
//   3. a click, then Enter while it starts: it opens once
//   4. double-click an on/off setting: it toggles once
//   5. an item, then another after the first finished: both run
// and after each one the user is still signed in ("ontology ontology" then Enter, and
// Enter twice, were reported to sign the user out).

const DIALOG_ITEM = 'action.edit_tag_relationships';
const DIALOG_QUERY = 'ontology';
const DIALOG_ELEMENT = '#ontology-modal';
const TOGGLE_ITEM = 'pref.show_search_results_count';
const TOGGLE_QUERY = 'results count';
const SECOND_DIALOG_ITEM = 'form.version_info';
const SECOND_DIALOG_QUERY = 'pypi';

async function idle(page) {
  await waitForAppFinished(page);
}

function fatalText(page) {
  return page.evaluate(() => {
    const overlay = document.getElementById('fatal-error-overlay');
    return overlay ? overlay.textContent : '';
  });
}

async function openPaletteAt(page, query, endpointId) {
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.open();
  });
  await page.waitForSelector('#command-palette-input', {visible: true});
  await page.type('#command-palette-input', query);
  const row = await page.waitForSelector(`#command-palette-results [data-endpoint-id="${endpointId}"]`, {visible: true});
  // The typed query puts the item first, so Enter activates the same row.
  assert.equal(await page.$eval('#command-palette-results [data-endpoint-id]', first => first.dataset.endpointId),
    endpointId, `"${query}" lists ${endpointId} first`);
  return row;
}

function openModals(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return [...ModeContextInstance.modalStack];
  });
}

async function closeDialog(page) {
  await page.keyboard.press('Escape');
  await page.waitForFunction(async () => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return ModeContextInstance.modalStack.length === 0;
  });
  await idle(page);
}

// Still signed in: neither the login panel nor the lock page took over.
async function assertSignedIn(page, label) {
  const state = await page.evaluate(() => ({
    path: window.location.pathname,
    loginShown: document.querySelector('#login-panel[data-revealed="true"]') !== null,
    appReady: document.querySelector('[data-app-ready="true"]') !== null,
  }));
  assert.deepEqual(state, {path: '/', loginShown: false, appReady: true}, `${label}: still signed in`);
}

async function assertOpenedOnce(page, label) {
  await idle(page);
  assert.equal(await fatalText(page), '', `${label}: no error`);
  await assertSignedIn(page, label);
  assert.deepEqual(await openModals(page), ['ontologyModal'], `${label}: the dialog is open once`);
  await page.waitForSelector(DIALOG_ELEMENT, {visible: true});
  await closeDialog(page);
}

async function doubleClickDialogItem(page) {
  const row = await openPaletteAt(page, DIALOG_QUERY, DIALOG_ITEM);
  const box = await row.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, {count: 2});
  await assertOpenedOnce(page, 'double-click');
}

async function enterTwice(page) {
  await openPaletteAt(page, DIALOG_QUERY, DIALOG_ITEM);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await assertOpenedOnce(page, 'Enter twice');
}

async function queryTypedTwice(page) {
  await openPaletteAt(page, `${DIALOG_QUERY} ${DIALOG_QUERY}`, DIALOG_ITEM);
  await page.keyboard.press('Enter');
  await assertOpenedOnce(page, 'query typed twice');
}

async function clickThenEnter(page) {
  const row = await openPaletteAt(page, DIALOG_QUERY, DIALOG_ITEM);
  await row.click();
  await page.keyboard.press('Enter');
  await assertOpenedOnce(page, 'click then Enter');
}

function toggleValue(page) {
  return page.evaluate(async id => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    const endpoint = CommandPalette._endpoints.find(entry => entry.id === id);
    return CommandPalette._getBoolean(endpoint.persistenceKey, endpoint.defaultValue);
  }, TOGGLE_ITEM);
}

async function doubleClickToggle(page) {
  const before = await toggleValue(page);
  const row = await openPaletteAt(page, TOGGLE_QUERY, TOGGLE_ITEM);
  const box = await row.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, {count: 2});
  await idle(page);
  assert.equal(await fatalText(page), '', 'double-clicking a setting: no error');
  assert.equal(await toggleValue(page), !before, 'double-clicking a setting toggles it once');
  // Put it back, with one deliberate activation.
  await page.keyboard.press('Enter');
  await idle(page);
  assert.equal(await toggleValue(page), before, 'the setting is back as it was');
  await page.keyboard.press('Escape');
  await idle(page);
}

// A Show/Hide item names what choosing it does (the maintainer, 2026-12-06): "Hide …" while
// it is on, "Show …" while it is off, also right after choosing it with the menu still open.
// Before, the menu's copy of its items kept the label each had when the page loaded.
function rowState(page, id) {
  return page.$eval(`#command-palette-results [data-endpoint-id="${id}"]`, row => ({
    label: row.querySelector('.command-palette-row-label').textContent.trim(),
    value: row.querySelector('.command-palette-row-value')?.textContent.trim(),
  }));
}

async function openPalette(page) {
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.open();
  });
  await page.waitForSelector('#command-palette-input', {visible: true});
}

async function clickRow(page, id) {
  await page.$eval(`#command-palette-results [data-endpoint-id="${id}"]`, row => row.scrollIntoView({block: 'center'}));
  await page.click(`#command-palette-results [data-endpoint-id="${id}"]`);
  await idle(page);
}

async function showHideLabelsFollowTheirState(page) {
  const toggles = await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    return CommandPalette._endpoints.filter(entry => entry.kind === 'boolean').map(entry => entry.id);
  });
  assert.ok(toggles.length >= 5, `the menu's on/off items: ${toggles}`);
  await openPalette(page);
  const failures = [];
  for (const id of toggles) {
    const before = await rowState(page, id);
    await clickRow(page, id);
    const after = await rowState(page, id);
    await clickRow(page, id);
    const back = await rowState(page, id);
    for (const [moment, state] of [['before', before], ['chosen', after], ['chosen again', back]]) {
      const isOn = state.value === '[x]';
      if (!state.label.startsWith(isOn ? 'Hide ' : 'Show ')) failures.push(`${id} ${moment}: "${state.label}" ${state.value}`);
    }
    if (after.value === before.value || back.value !== before.value) failures.push(`${id} did not toggle and come back`);
  }
  await page.keyboard.press('Escape');
  await idle(page);
  // Show/Hide Virtual Folders closes the menu: its label follows on the next opening.
  for (let turn = 0; turn < 2; turn++) {
    await openPalette(page);
    const {label} = await rowState(page, 'action.toggle_virtual_folders');
    const isShown = await page.evaluate(async () => {
      const {isVirtualFoldersShown} = await import('/static/js/modules/mode-manager/services/virtual-folders-state.js');
      return isVirtualFoldersShown();
    });
    if (label !== `${isShown ? 'Hide' : 'Show'} Virtual Folders`) failures.push(`virtual folders, turn ${turn}: "${label}" while shown is ${isShown}`);
    await clickRow(page, 'action.toggle_virtual_folders');
  }
  assert.deepEqual(failures, []);
}

// A new vault's drag cues (the maintainer, 2026-12-06): the direction cursor on, the drag ghost
// and the drop indicator off; the Visual Cues… window shows the same. Checked for each cue
// nothing has saved yet (the suites share one test vault).
const NEW_VAULT_DRAG_CUES = {
  'pref.drag_ghost': ['pref-drag-ghost', 'visual-cues-drag-ghost', false],
  'pref.drop_indicator': ['pref-drop-indicator', 'visual-cues-drop-indicator', false],
  'pref.drag_direction_icon': ['pref-drag-direction-icon', 'visual-cues-drag-direction-icon', true],
};

async function newVaultDragCues(page) {
  const unsaved = await page.evaluate(async keys => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    return keys.filter(key => CommandPalette._preferences.getRaw(key) === null);
  }, Object.keys(NEW_VAULT_DRAG_CUES));
  assert.ok(unsaved.includes('pref.drag_direction_icon'), `a cue nothing has saved yet: ${unsaved}`);
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.openVisualCues();
  });
  await page.waitForSelector('#visual-cues-modal', {visible: true});
  const shown = await page.evaluate(cues => Object.fromEntries(Object.entries(cues).map(([key, [bodyClass, checkboxId]]) =>
    [key, [document.body.classList.contains(bodyClass), document.getElementById(checkboxId).checked]])), NEW_VAULT_DRAG_CUES);
  await closeDialog(page);
  for (const key of unsaved) {
    const isOn = NEW_VAULT_DRAG_CUES[key][2];
    assert.deepEqual(shown[key], [isOn, isOn], `${key}: ${isOn ? 'on' : 'off'} in a new vault, page and window alike`);
  }
}

async function twoItemsInTurn(page) {
  await openPaletteAt(page, DIALOG_QUERY, DIALOG_ITEM);
  await page.keyboard.press('Enter');
  await assertOpenedOnce(page, 'first item');
  await openPaletteAt(page, SECOND_DIALOG_QUERY, SECOND_DIALOG_ITEM);
  await page.keyboard.press('Enter');
  await idle(page);
  assert.equal(await fatalText(page), '', 'second item: no error');
  assert.deepEqual(await openModals(page), ['versionInfoModal'], 'the second item runs too');
  await closeDialog(page);
}

export async function checkPaletteActivation(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  await runThenCleanUp('palette activation', async () => {
    // Every case runs, and their assertion failures are reported together.
    const failures = [];
    for (const [label, run] of [['double-click a dialog item', doubleClickDialogItem], ['Enter twice', enterTwice],
      ['query typed twice', queryTypedTwice],
      ['click then Enter', clickThenEnter], ['double-click a setting', doubleClickToggle],
      ['two items in turn', twoItemsInTurn], ['Show/Hide labels follow their state', showHideLabelsFollowTheirState],
      ['a new vault\'s drag cues', newVaultDragCues]]) {
      try {
        await run(page);
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failures.push(`${label}: ${error.message}`);
        // A failed case leaves whatever it opened: reload to a clean page for the next.
        await page.reload();
        await page.waitForSelector('[data-app-ready="true"]');
        await idle(page);
      }
    }
    if (failures.length > 0) throw new assert.AssertionError({message: failures.join('\n')});
  }, async () => {});
}
