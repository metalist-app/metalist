import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';

// A reload shows the notes in the saved look from the first moment they are on screen (the
// maintainer, 2026-12-23: on the hosted service every note showed larger for about 300 ms after
// a refresh and then went back; interaction principles, "only the user's action changes the
// screen"). Three saved settings arrived after the notes, each a visible change over the
// network: Note Layout, a theme with its own font (Fathom draws notes in a monospace font at 90%
// size), and the AI chat, which narrows and moves the notes. They come with the sign-in status,
// before the first notes are drawn. The folder tree, which moves the notes too, comes with the
// search contexts (until 2026-12-24 it showed only once the palette had started). The page's own
// later load of its saved state (workspace-start) is held here until the drawn notes have been
// measured, so the check does not depend on how fast that load happens to be.

const HOLD_KEY = 'saved-layout-at-reload-test-hold';
const PALETTE = '/static/js/modules/command-palette/command-palette-controller.js';
const CLIENT_STATE = '/static/js/modules/client-state-api.js';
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
// A theme with its own font, and the AI chat at a width of its own.
const SAVED_THEME_AND_CHAT = Object.freeze({
  'pref.theme': 'fathom',
  'pref.show_ai_chat': 'true',
  'pref.ai.chat_width': '380',
});
const DEFAULT_THEME_AND_CHAT = Object.freeze({'pref.theme': 'system', 'pref.show_ai_chat': 'false'});
const CHAT_WIDTH_PX = 380;
// The tree at a width of its own, kept in this browser (virtual-folders-width.js).
const TREE_WIDTH_KEY = 'metalist.virtual_folders.width';
const TREE_WIDTH_PX = 300;
// Wide enough for the tree, the notes' 480px and the chat.
const WINDOW_FOR_ALL = Object.freeze({width: 1600, height: 900});
// Wide enough for the chat at that width beside the notes' least 480px (main.css narrows it otherwise).
const WIDE_WINDOW = Object.freeze({width: 1280, height: 900});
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

// Saves settings through the command palette, one at a time; one that already has the value is
// left (setting a preference to the value it has is refused).
async function savePreferences(page, wanted) {
  await page.evaluate(async ({wanted, palette, clientState}) => {
    const {CommandPalette} = await import(palette);
    const {loadWorkspaceStart} = await import(clientState);
    const {preferences} = (await loadWorkspaceStart()).clientState;
    for (const [key, value] of Object.entries(wanted)) {
      if (preferences[key] !== value) await CommandPalette.applyPreference(key, value);
    }
  }, {wanted, palette: PALETTE, clientState: CLIENT_STATE});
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
      if (String(url).endsWith('/workspace-start')) {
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
    const contentStyle = getComputedStyle(root.querySelector(':scope > .note-content'));
    const chat = document.getElementById('ai-chat-panel').getBoundingClientRect();
    const tree = document.getElementById('virtual-folders');
    const resizer = document.querySelector('.virtual-folders-resizer').getBoundingClientRect();
    return {
      tree: tree.hidden ? null : {right: tree.getBoundingClientRect().right, handle: resizer.x + resizer.width / 2},
      mainApp: getComputedStyle(document.getElementById('main-app')).display,
      loginPage: getComputedStyle(document.getElementById('login-page')).display,
      attributes: {
        size: document.body.getAttribute('data-top-level-note-size'),
        indentation: document.body.getAttribute('data-child-indentation'),
        spacing: document.body.getAttribute('data-note-vertical-spacing'),
        corners: document.body.getAttribute('data-note-corners'),
      },
      pageFontSize: getComputedStyle(document.documentElement).fontSize,
      theme: document.documentElement.getAttribute('data-theme'),
      skin: document.documentElement.getAttribute('data-skin'),
      fontFamily: contentStyle.fontFamily,
      color: contentStyle.color,
      chat: {x: chat.x, width: chat.width},
      rootFontSize: contentStyle.fontSize,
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

// Reloads with the saved state held: how the notes look before it arrives, and once the page has
// finished starting.
async function looksAtReload(page, ids) {
  await page.evaluate(key => sessionStorage.setItem(key, 'hold'), HOLD_KEY);
  await page.reload();
  // The notes are drawn, and the page's saved state has not arrived.
  await page.waitForFunction(() => window.__isSavedStateHeld === true);
  await page.waitForSelector(`.note[data-note-id="${ids.child}"]`);
  const first = await look(page, ids);
  assert.equal(await page.evaluate(() => document.body.dataset.appReady), 'false', 'the page is still starting while its saved state is held');
  assert.equal(first.mainApp, 'block', 'the notes are on screen while the saved state is held');
  assert.equal(first.loginPage, 'none', 'no login screen covers the notes');
  assert.ok(first.root.width > 0 && first.root.height > 0, 'the note is drawn');
  await page.evaluate(key => {
    sessionStorage.removeItem(key);
    window.__releaseSavedState();
  }, HOLD_KEY);
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  return {first, started: await look(page, ids)};
}

async function savedLayoutCase(page, ids) {
  await savePreferences(page, SAVED_LAYOUT);
  const {first, started} = await looksAtReload(page, ids);
  assert.deepEqual(
    first.attributes,
    {size: 'same', indentation: 'wide', spacing: 'spacious', corners: 'subtle'},
    'the saved layout is on the page before its saved state arrives',
  );
  assert.equal(first.rootFontSize, first.pageFontSize, 'a top-level note is the size of its children from the start');
  assert.equal(first.childFontSize, first.pageFontSize);
  assert.equal(first.indentation, WIDE_INDENTATION);
  assert.equal(first.marginTop, SPACIOUS_MARGIN);
  assert.equal(first.radius, SUBTLE_RADIUS);
  // Nothing about the two notes changed when the saved state arrived: same size, same place.
  assert.deepEqual(started, first, 'the notes look the same once the page has started');
}

async function savedThemeAndChatCase(page, ids) {
  await page.setViewport(WIDE_WINDOW);
  await savePreferences(page, SAVED_THEME_AND_CHAT);
  const {first, started} = await looksAtReload(page, ids);
  assert.equal(first.theme, 'dark');
  assert.equal(first.skin, 'fathom', 'the theme with its own font is on the page before its saved state arrives');
  assert.ok(first.fontFamily.startsWith('ui-monospace'), `the notes are in the theme's font, got ${first.fontFamily}`);
  assert.equal(first.chat.width, CHAT_WIDTH_PX, 'the AI chat has its place at its saved width');
  assert.deepEqual(started, first, 'the notes look the same once the page has started');
}

async function setTreeShown(page, isShown) {
  await page.evaluate(async isShown => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const {setFoldersTreeShown} = await import('/static/js/modules/mode-manager/events/keyboard-events.js');
    const {isVirtualFoldersShown} = await import('/static/js/modules/mode-manager/services/virtual-folders-service.js');
    if (isVirtualFoldersShown() !== isShown) await CommandGate.runWhenFree('test.tree_shown', () => setFoldersTreeShown(isShown), null);
  }, isShown);
  await idle(page);
}

// The tree beside the notes, alone and with the chat: the notes never move sideways.
async function folderTreeCase(page, ids) {
  await page.setViewport(WINDOW_FOR_ALL);
  await page.evaluate((key, width) => localStorage.setItem(key, String(width)), TREE_WIDTH_KEY, TREE_WIDTH_PX);
  for (const isChatShown of ['false', 'true']) {
    await savePreferences(page, {'pref.show_ai_chat': isChatShown});
    await setTreeShown(page, false);
    const hidden = await looksAtReload(page, ids);
    assert.equal(hidden.first.tree, null, 'no tree while it is hidden');
    assert.deepEqual(hidden.started, hidden.first, 'the tree hidden: the notes stay where they are');
    await setTreeShown(page, true);
    const {first, started} = await looksAtReload(page, ids);
    assert.equal(first.tree.handle, first.tree.right, 'the tree is there with the first notes, its handle on its edge');
    assert.ok(first.tree.right > TREE_WIDTH_PX && first.root.x >= first.tree.right, 'at its kept width, the notes clear of it');
    // Beside the tree the notes start elsewhere than without it: a tree that came late would move them.
    assert.notEqual(first.root.x, hidden.first.root.x, 'the tree moves the notes');
    assert.deepEqual(started, first, 'the notes and the tree stay where they were drawn');
  }
}

async function cleanUp(page, ids, viewport) {
  // A failed case may have left the reload held.
  await page.evaluate(key => {
    sessionStorage.removeItem(key);
    if (typeof window.__releaseSavedState === 'function') window.__releaseSavedState();
  }, HOLD_KEY);
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  await savePreferences(page, {...DEFAULT_LAYOUT, ...DEFAULT_THEME_AND_CHAT});
  await setTreeShown(page, false);
  await page.evaluate(key => localStorage.removeItem(key), TREE_WIDTH_KEY);
  await page.evaluate(async ids => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(ids.root);
  }, ids);
  await page.setViewport(viewport);
  await reloadApp(page);
}

export async function checkSavedLayoutAtReload(page) {
  const viewport = page.viewport();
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
  await runThenCleanUp('saved layout at reload', async () => {
    await savedLayoutCase(page, ids);
    await savedThemeAndChatCase(page, ids);
    await folderTreeCase(page, ids);
  }, () => cleanUp(page, ids, viewport));
}
