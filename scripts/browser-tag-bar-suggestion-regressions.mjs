import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';
import {clickAndSelectAll} from './browser-select-field.mjs';

// The tag bar's suggestions act only on a list built for the text in the bar,
// as the search box's do. While a new list is on its way, the list on screen
// is for older text: Enter then closes it and leaves the typed text alone, and
// the arrows wait for the new list. Each case holds the suggestions response,
// so the old list is on screen for certain.

const TAGS = ['quxalpha', 'quxbeta', 'zebrafoo'];
const MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

async function idle(page) {
  await waitForAppFinished(page);
}

// The edited note first, then one note per tag giving it its use.
async function createNotes(page) {
  return page.evaluate(async tags => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const ids = [];
    for (const tag of [...tags].reverse()) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>Tag bar ${tag} note</p>`, tag);
      ids.unshift(note.id);
    }
    const edited = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(edited.id, '<p>Tag bar race note</p>', '');
    ids.unshift(edited.id);
    return ids;
  }, TAGS);
}

// Tag suggestion responses wait while held, until released.
async function installHold(page) {
  await page.evaluate(() => {
    const originalFetch = window.fetch;
    window.tagSuggestionHold = {originalFetch, held: false, waiting: []};
    window.fetch = async (url, options) => {
      const response = await originalFetch(url, options);
      if (new URL(url, location.href).pathname === '/api2/notes/tag-suggestions' && window.tagSuggestionHold.held) {
        await new Promise(resolve => window.tagSuggestionHold.waiting.push(resolve));
      }
      return response;
    };
  });
}

async function hold(page) {
  await page.evaluate(() => { window.tagSuggestionHold.held = true; });
}

async function release(page) {
  await page.evaluate(() => {
    window.tagSuggestionHold.held = false;
    for (const resolve of window.tagSuggestionHold.waiting.splice(0)) resolve();
  });
  await idle(page);
}

async function waitForHeldRequest(page) {
  await page.waitForFunction(() => window.tagSuggestionHold.waiting.length > 0);
}

function tagBarState(page) {
  return page.evaluate(() => {
    const input = document.querySelector('.note.editing .note-tag-bar-input');
    const list = document.querySelector('.note.editing .note-tag-suggestions');
    const isListShown = list !== null && !list.hidden;
    const entries = isListShown ? [...list.querySelectorAll('.note-tag-suggestion')] : [];
    return {
      value: input.value,
      open: isListShown,
      entries: entries.map(entry => entry.dataset.tag),
      selected: entries.findIndex(entry => entry.classList.contains('is-selected')),
    };
  });
}

// An empty tag bar with the cursor in it, the list for the empty bar settled.
async function clearTagBar(page) {
  await clickAndSelectAll(page, '.note.editing .note-tag-bar-input');
  await page.keyboard.press('Backspace');
  await idle(page);
  assert.equal((await tagBarState(page)).value, '', 'the tag bar is empty');
}

// Type, then wait for the list built for what was typed.
async function typeAndWaitForList(page, text) {
  await page.keyboard.type(text);
  await idle(page);
  const state = await tagBarState(page);
  assert.equal(state.value, text, `typed ${text}`);
  assert.ok(state.open && state.entries.length > 0, `a list is shown for ${text}: ${JSON.stringify(state)}`);
  return state;
}

async function staleEnterCase(page) {
  await clearTagBar(page);
  const old = await typeAndWaitForList(page, 'zeb');
  assert.deepEqual(old.entries, ['zebrafoo'], 'the list for zeb');
  await hold(page);
  for (let count = 0; count < 'zeb'.length; count += 1) await page.keyboard.press('Backspace');
  await page.keyboard.type('qux');
  await waitForHeldRequest(page);
  assert.deepEqual((await tagBarState(page)).entries, ['zebrafoo'], 'the list for zeb is still on screen');
  await page.keyboard.press('Enter');
  await release(page);
  const state = await tagBarState(page);
  assert.equal(state.value, 'qux', 'Enter leaves the typed text alone');
  assert.equal(state.open, false, 'the old list is closed, and no list follows the Enter');
}

async function freshEnterCase(page) {
  await clearTagBar(page);
  const shown = await typeAndWaitForList(page, 'zeb');
  assert.equal(shown.selected, 0, 'the first suggestion is highlighted');
  await page.keyboard.press('Enter');
  await idle(page);
  assert.equal((await tagBarState(page)).value, shown.entries[0], 'Enter applies the highlighted suggestion');
}

async function freshArrowCase(page) {
  await clearTagBar(page);
  const shown = await typeAndWaitForList(page, 'qux');
  assert.ok(shown.entries.length >= 2, `the list for qux has two suggestions: ${shown.entries}`);
  await page.keyboard.press('ArrowDown');
  assert.equal((await tagBarState(page)).selected, 1, 'the arrow moves the highlight');
  await page.keyboard.press('Enter');
  await idle(page);
  assert.equal((await tagBarState(page)).value, shown.entries[1], 'Enter applies the suggestion the arrow picked');
}

async function staleArrowCase(page) {
  await clearTagBar(page);
  await typeAndWaitForList(page, 'q');
  await hold(page);
  await page.keyboard.type('u');
  await waitForHeldRequest(page);
  await page.keyboard.press('ArrowDown');
  assert.equal((await tagBarState(page)).selected, 0, 'the arrow does not move through the old list');
  await release(page);
  const state = await tagBarState(page);
  assert.equal(state.value, 'qu', 'the text is unchanged');
  assert.equal(state.open, true, 'the new list is shown');
  assert.equal(state.selected, 0, 'its first suggestion is highlighted, not one the arrow picked in the old list');
}

async function arrivesWhileTypingCase(page) {
  await clearTagBar(page);
  await hold(page);
  await page.keyboard.type('zeb');
  await waitForHeldRequest(page);
  await release(page);
  const state = await tagBarState(page);
  assert.equal(state.value, 'zeb', 'the text is unchanged');
  assert.deepEqual(state.entries, ['zebrafoo'], 'the list shown is the one for what is in the bar');
}

// A pointer at rest where the list opens highlights no entry (the maintainer, 2026-11-18: typing
// only, an entry under the pointer lit up as if chosen); once it moves over the list, pointing
// highlights the entry under it.
async function restingPointerCase(page) {
  await clearTagBar(page);
  await typeAndWaitForList(page, 'qux');
  const second = await page.evaluate(() => {
    const entries = document.querySelectorAll('.note.editing .note-tag-suggestion');
    const box = entries[entries.length - 1].getBoundingClientRect();
    return {x: box.left + box.width / 2, y: box.top + box.height / 2};
  });
  // `qux` has two entries: the first is the selected one, the last a plain one. Put the pointer
  // where the last entry is, then draw the list again under it by typing.
  await page.mouse.move(second.x, second.y);
  await clearTagBar(page);
  await typeAndWaitForList(page, 'qux');
  const pointed = () => page.evaluate(() => {
    const list = document.querySelector('.note.editing .note-tag-suggestions');
    const hovered = list.querySelector('.note-tag-suggestion:hover');
    // The entry under the pointer looks pointed at when its colour is not the one it has with
    // pointing switched off.
    const isPointed = list.classList.contains('is-pointed');
    let looksPointedAt = false;
    if (hovered !== null) {
      const shown = getComputedStyle(hovered).backgroundColor;
      list.classList.remove('is-pointed');
      looksPointedAt = getComputedStyle(hovered).backgroundColor !== shown;
      list.classList.toggle('is-pointed', isPointed);
    }
    return {isPointed, looksPointedAt};
  });
  // (A browser under test may not say an entry is under a pointer that never moved; a real one does.)
  const atRest = await pointed();
  assert.deepEqual([atRest.isPointed, atRest.looksPointedAt], [false, false], 'a pointer at rest highlights no entry');
  await page.mouse.move(second.x + 6, second.y, {steps: 3});
  const moved = await pointed();
  assert.deepEqual([moved.isPointed, moved.looksPointedAt], [true, true], 'a pointer moved over the list highlights the entry under it');
  await page.mouse.move(1, 1);
}

// The note being edited, and where it stands: its parent note and the note just above it.
function editedNote(page) {
  return page.evaluate(() => {
    const idOf = note => note === null ? null : note.dataset.noteId;
    const edited = document.querySelector('.note.editing');
    const previous = edited.previousElementSibling;
    return {
      id: idOf(edited),
      parentId: idOf(edited.parentElement.closest('.note')),
      previousId: previous !== null && previous.matches('.note') ? idOf(previous) : null,
      tags: edited.querySelector('.note-tag-bar-input').value,
    };
  });
}

function savedTags(page, noteId) {
  return page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    return (await NotesAPI.getFloatingNote(noteId, '')).notes[noteId].tags;
  }, noteId);
}

async function editTagBarOf(page, noteId) {
  await page.click(`[data-note-id="${noteId}"] > .note-content`);
  await page.waitForSelector(`.note.editing[data-note-id="${noteId}"] .note-tag-bar-input`);
  await clearTagBar(page);
}

// ⌘Enter and ⇧⌘Enter are for the note, never for the list: the new note opens and the tag being
// typed is saved as typed, also with a suggestion picked by the arrows (the maintainer,
// 2026-12-16; before, the new note came and the suggestion replaced the tag as well).
async function newNoteShortcutCase(page, {noteId, held, typed, madeIds}) {
  await editTagBarOf(page, noteId);
  const shown = await typeAndWaitForList(page, typed);
  assert.ok(!shown.entries.includes(typed), `${typed} is not itself suggested: ${shown.entries}`);
  if (shown.entries.length > 1) await page.keyboard.press('ArrowDown');
  for (const key of held) await page.keyboard.down(key);
  await page.keyboard.press('Enter');
  for (const key of [...held].reverse()) await page.keyboard.up(key);
  await page.waitForSelector(`.note.editing:not([data-note-id="${noteId}"])`);
  await idle(page);
  const made = await editedNote(page);
  madeIds.push(made.id);
  assert.equal(await savedTags(page, noteId), typed, 'the tag is saved as it was typed');
  assert.equal(made.tags, '', 'the new note has no tags');
  assert.equal(await page.$$eval('.note-tag-suggestions:not([hidden])', lists => lists.length), 0, 'no list stays open');
  return made;
}

async function siblingShortcutCase(page, {noteId, madeIds}) {
  const made = await newNoteShortcutCase(page, {noteId, held: [MODIFIER], typed: 'qux', madeIds});
  assert.deepEqual([made.parentId, made.previousId], [null, noteId], '⌘Enter adds a note just below, at the same level');
}

async function childShortcutCase(page, {noteId, madeIds}) {
  const made = await newNoteShortcutCase(page, {noteId, held: [MODIFIER, 'Shift'], typed: 'zeb', madeIds});
  assert.equal(made.parentId, noteId, '⇧⌘Enter adds a note under it');
}

export async function checkTagBarSuggestions(page) {
  const ids = await createNotes(page);
  // The notes the shortcuts add, the newest last.
  const madeIds = [];
  const target = {noteId: ids[0], madeIds};
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  await installHold(page);
  await runThenCleanUp('tag bar suggestions', async () => {
    await page.click(`[data-note-id="${ids[0]}"] > .note-content`);
    await page.waitForSelector('.note.editing .note-tag-bar-input');
    await idle(page);
    // Every case runs, and their assertion failures are reported together.
    const failures = [];
    for (const [label, run] of [
      ['Enter on an old list', staleEnterCase],
      ['Enter on an up-to-date list', freshEnterCase],
      ['arrow then Enter on an up-to-date list', freshArrowCase],
      ['arrow on an old list', staleArrowCase],
      ['a list arriving while typing', arrivesWhileTypingCase],
      ['a pointer at rest', restingPointerCase],
      // Last: they save what they type, so it is a tag in use from then on.
      ['⌘Enter with the list open', siblingShortcutCase],
      ['⇧⌘Enter with the list open', childShortcutCase],
    ]) {
      try {
        await run(page, target);
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failures.push(`${label}: ${error.message}`);
        await release(page);
      }
    }
    await clearTagBar(page);
    await page.keyboard.press('Escape');
    await idle(page);
    if (failures.length > 0) throw new assert.AssertionError({message: failures.join('\n')});
  }, async () => {
    await page.evaluate(async ids => {
      window.fetch = window.tagSuggestionHold.originalFetch;
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of ids) await NotesAPI.deleteNote(id);
    }, [...madeIds.reverse(), ...ids]);
  });
}
