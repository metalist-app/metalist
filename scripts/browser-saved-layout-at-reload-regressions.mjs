import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';

// A reload shows the notes in the saved Note Layout from the first moment they are on screen
// (the maintainer, 2026-12-23: over the network, the notes of a vault with top-level notes
// "Same as children" showed larger for about 300 ms and then shrank; interaction principles,
// "only the user's action changes the screen"). The layout comes with the sign-in status,
// before the first notes are drawn. The page's own later load of its saved state
// (auth/client-state) is held here until the drawn notes have been measured, so the check
// does not depend on how fast that load happens to be.

const HOLD_KEY = 'saved-layout-at-reload-test-hold';
const PALETTE = '/static/js/modules/command-palette/command-palette-controller.js';
const SAVED_LAYOUT = Object.freeze({
  'pref.note_layout.top_level_note_size': 'same',
  'pref.note_layout.child_indentation': 'wide',
  'pref.note_layout.vertical_spacing': 'spacious',
  'pref.note_layout.note_corners': 'subtle',
});
const DEFAULT_LAYOUT = Object.freeze({
  'pref.note_layout.top_level_note_size': 'larger',
  'pref.note_layout.child_indentation': 'standard',
  'pref.note_layout.vertical_spacing': 'comfortable',
  'pref.note_layout.note_corners': 'round',
});
// The body attribute each setting is shown by (note-layout-preferences.js).
const ATTRIBUTE_OF = Object.freeze({
  'pref.note_layout.top_level_note_size': 'data-top-level-note-size',
  'pref.note_layout.child_indentation': 'data-child-indentation',
  'pref.note_layout.vertical_spacing': 'data-note-vertical-spacing',
  'pref.note_layout.note_corners': 'data-note-corners',
});
// What main.css gives the saved layout: "Wide" indentation, "Spacious" spacing, "Subtle" corners.
const WIDE_INDENTATION = '3rem';
const SPACIOUS_MARGIN = '6px';
const SUBTLE_RADIUS = '4px';

async function idle(page) {
  await waitForAppFinished(page);
}

async function reloadApp(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
}

// Saves a layout through the command palette, one setting at a time; a setting that already has
// the value is left (setting a preference to the value it has is refused).
async function saveLayout(page, layout) {
  await page.evaluate(async ({layout, palette, attributeOf}) => {
    const {CommandPalette} = await import(palette);
    for (const [key, value] of Object.entries(layout)) {
      if (document.body.getAttribute(attributeOf[key]) !== value) await CommandPalette.applyPreference(key, value);
    }
  }, {layout, palette: PALETTE, attributeOf: ATTRIBUTE_OF});
  await idle(page);
}

// While HOLD_KEY is set in sessionStorage (it survives the reload), the page's load of its saved
// state is answered only once the test releases it.
async function installSavedStateHold(page) {
  await page.evaluateOnNewDocument(key => {
    if (sessionStorage.getItem(key) === null) return;
    const pageFetch = window.fetch;
    let release = null;
    const released = new Promise(resolve => { release = resolve; });
    window.__isSavedStateHeld = false;
    window.__releaseSavedState = release;
    window.fetch = async (input, init) => {
      let url = input;
      if (typeof input !== 'string') url = input.url;
      const answer = await pageFetch(input, init);
      if (String(url).endsWith('/auth/client-state')) {
        window.__isSavedStateHeld = true;
        await released;
      }
      return answer;
    };
  }, HOLD_KEY);
}

// How the two notes of the check look: the layout the page has, and where the notes are.
function look(page, ids) {
  return page.evaluate(ids => {
    const box = element => {
      const rect = element.getBoundingClientRect();
      return {x: rect.x, width: rect.width, height: rect.height};
    };
    const root = document.querySelector(`.note[data-note-id="${ids.root}"]`);
    const child = document.querySelector(`.note[data-note-id="${ids.child}"]`);
    const rootStyle = getComputedStyle(root);
    return {
      mainApp: getComputedStyle(document.getElementById('main-app')).display,
      loginPage: getComputedStyle(document.getElementById('login-page')).display,
      attributes: {
        size: document.body.getAttribute('data-top-level-note-size'),
        indentation: document.body.getAttribute('data-child-indentation'),
        spacing: document.body.getAttribute('data-note-vertical-spacing'),
        corners: document.body.getAttribute('data-note-corners'),
      },
      pageFontSize: getComputedStyle(document.documentElement).fontSize,
      rootFontSize: getComputedStyle(root.querySelector(':scope > .note-content')).fontSize,
      childFontSize: getComputedStyle(child.querySelector(':scope > .note-content')).fontSize,
      indentation: getComputedStyle(document.body).getPropertyValue('--note-child-indentation').trim(),
      marginTop: rootStyle.marginTop,
      radius: rootStyle.borderTopLeftRadius,
      root: box(root),
      child: box(child),
      childBelowRootTop: child.getBoundingClientRect().y - root.getBoundingClientRect().y,
    };
  }, ids);
}

async function savedLayoutCases(page, ids) {
  await saveLayout(page, SAVED_LAYOUT);
  await page.evaluate(key => sessionStorage.setItem(key, 'hold'), HOLD_KEY);
  await page.reload();
  // The notes are drawn, and the page's saved state has not arrived.
  await page.waitForFunction(() => window.__isSavedStateHeld === true);
  await page.waitForSelector(`.note[data-note-id="${ids.child}"]`);
  const held = await look(page, ids);
  assert.equal(await page.evaluate(() => document.body.dataset.appReady), 'false', 'the page is still starting while its saved state is held');
  assert.equal(held.mainApp, 'block', 'the notes are on screen while the saved state is held');
  assert.equal(held.loginPage, 'none', 'no login screen covers the notes');
  assert.ok(held.root.width > 0 && held.root.height > 0, 'the note is drawn');
  assert.deepEqual(
    held.attributes,
    {size: 'same', indentation: 'wide', spacing: 'spacious', corners: 'subtle'},
    'the saved layout is on the page before its saved state arrives',
  );
  assert.equal(held.rootFontSize, held.pageFontSize, 'a top-level note is the size of its children from the start');
  assert.equal(held.childFontSize, held.pageFontSize);
  assert.equal(held.indentation, WIDE_INDENTATION);
  assert.equal(held.marginTop, SPACIOUS_MARGIN);
  assert.equal(held.radius, SUBTLE_RADIUS);

  await page.evaluate(key => {
    sessionStorage.removeItem(key);
    window.__releaseSavedState();
  }, HOLD_KEY);
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  // Nothing about the two notes changed when the saved state arrived: same size, same place.
  assert.deepEqual(await look(page, ids), held, 'the notes look the same once the page has started');
}

async function cleanUp(page, ids) {
  // A failed case may have left the reload held.
  await page.evaluate(key => {
    sessionStorage.removeItem(key);
    if (typeof window.__releaseSavedState === 'function') window.__releaseSavedState();
  }, HOLD_KEY);
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  await saveLayout(page, DEFAULT_LAYOUT);
  await page.evaluate(async ids => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(ids.root);
  }, ids);
  await reloadApp(page);
}

export async function checkSavedLayoutAtReload(page) {
  await installSavedStateHold(page);
  await reloadApp(page);
  const ids = await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const root = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(root.id, '<p>Saved layout at reload: top-level note</p>', '');
    const child = await NotesAPI.createChild(root.id, '');
    await NotesAPI.saveNoteAtCurrentRevision(child.id, '<p>Saved layout at reload: child note</p>', '');
    return {root: root.id, child: child.id};
  });
  await reloadApp(page);
  await runThenCleanUp('saved layout at reload', () => savedLayoutCases(page, ids), () => cleanUp(page, ids));
}
