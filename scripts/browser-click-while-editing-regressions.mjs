import assert from 'node:assert/strict';

import {runThenCleanUp} from './suite-outcome.mjs';
import {waitForAppFinished} from './browser-app-idle.mjs';
import {holdFor} from './browser-waits.mjs';
import {installSaveRequestCheck} from './browser-note-requests.mjs';

// One click on a control of the page while a note is being edited does what the control does,
// saves what was typed, and drops no command (docs/ui/command-gate.md).
//
// A click outside any note leaves edit mode, which saves the note as a command. A control that
// then asks for a command of its own while that save is still running had it dropped: the list's
// arrows left edit mode and did not scroll (found 2026-11-26, GitHub, Firefox, where a save took
// 220 ms). Each control below is clicked once while a save takes longer than the click.

// How long after the click a slow save is answered: longer than the few milliseconds between a
// click's press and its release.
const SLOW_SAVE_MS = 300;
const TAG = 'clickwhileeditingfixture';
const FOLDER = 'Clickwhileediting/';
// Wide enough for the folders tab on the left edge, which a narrow window hides.
const WINDOW = {width: 1280, height: 800};

async function idle(page) {
  await waitForAppFinished(page);
}

// "Click 1" … "Click 4" top to bottom, tagged; the last one also in a folder.
async function createFixture(page) {
  return page.evaluate(async ({tag, folder}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const ids = {};
    // createNote(null, '') inserts at the top, so create bottom-up.
    for (const number of [4, 3, 2, 1]) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>Click ${number}: a note to edit.</p>`, number === 4 ? `${tag} ${folder}` : tag);
      ids[number] = note.id;
    }
    return ids;
  }, {tag: TAG, folder: FOLDER});
}

async function deleteFixture(page, ids) {
  await page.evaluate(async ids => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    for (const id of ids) await NotesAPI.deleteNote(id);
  }, Object.values(ids));
}

async function reload(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
}

async function search(page, query) {
  await page.click('#search-input');
  await page.evaluate(() => document.getElementById('search-input').select());
  await page.keyboard.press('Backspace');
  // The search runs as you type (Enter would add a note at the top).
  if (query.length > 0) await page.keyboard.type(query);
  await idle(page);
  await page.keyboard.press('Escape');
  await idle(page);
}

// Slow saves: a save's request waits until answerSlowSaves lets it go.
async function slowSaves(page, isSlow) {
  await installSaveRequestCheck(page);
  await page.evaluate(isSlow => {
    if (!isSlow) {
      if (window.__answerSlowSaves !== undefined) window.__answerSlowSaves();
      window.fetch = window.__fetchBeforeSlowSaves;
      return;
    }
    const pageFetch = window.fetch;
    window.__fetchBeforeSlowSaves = pageFetch;
    const answered = new Promise(resolve => { window.__answerSlowSaves = resolve; });
    window.fetch = async (resource, options) => {
      const url = String(resource instanceof Request ? resource.url : resource);
      if (window.__storesTypedText(url, options)) await answered;
      return pageFetch(resource, options);
    };
  }, isSlow);
}

// The slow server answers the saves held since slowSaves, SLOW_SAVE_MS after the click.
async function answerSlowSaves(page) {
  await holdFor(SLOW_SAVE_MS, 'a slow server: the save is answered this long after the click, which lands while it runs');
  await page.evaluate(() => window.__answerSlowSaves());
}

function droppedCommands(page) {
  return page.evaluate(async () => {
    const {recordedTrail} = await import('/static/js/modules/problem-reports/input-recorder.js');
    return recordedTrail().commands.filter(command => command.outcome === 'dropped').map(command => command.label);
  });
}

function isEditing(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.isEditing;
  });
}

function savedText(page, noteId) {
  return page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const answer = await NotesAPI.getFloatingNote(noteId, '');
    const holder = document.createElement('div');
    holder.innerHTML = answer.notes[noteId].content;
    // Firefox types a space at a line's end as a non-breaking one.
    return holder.textContent.replaceAll('\u00a0', ' ');
  }, noteId);
}

// Puts the caret at the end of the note's line and types there.
async function editNote(page, noteId, typed) {
  const point = await page.evaluate(noteId => {
    const paragraph = document.querySelector(`#notes-container .note[data-note-id="${noteId}"] > .note-content p`);
    paragraph.scrollIntoView({block: 'center'});
    const rect = paragraph.getBoundingClientRect();
    return {x: rect.right - 4, y: rect.top + rect.height / 2};
  }, noteId);
  await page.mouse.click(point.x, point.y);
  await page.waitForFunction(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.isEditing && !mode.isLoading;
  });
  await idle(page);
  await page.keyboard.type(typed);
  await idle(page);
}

// One control: edit a note, click the control once while saves are slow, then what must hold.
async function clickOnce(page, ids, {name, prepare, selector, after, typed}) {
  await prepare();
  const noteId = ids[1];
  await editNote(page, noteId, typed);
  const droppedBefore = (await droppedCommands(page)).length;
  await slowSaves(page, true);
  await page.click(selector);
  await answerSlowSaves(page);
  await idle(page);
  await slowSaves(page, false);
  const dropped = (await droppedCommands(page)).slice(droppedBefore);
  assert.deepEqual(dropped, [], `${name}: no command is dropped by the click`);
  await after();
  // A control that leaves the note being edited (the menu, the chat) saves it when edit mode ends.
  if (await isEditing(page)) {
    await page.keyboard.press('Escape');
    await idle(page);
  }
  assert.ok((await savedText(page, noteId)).includes(typed.trim()), `${name}: what was typed is saved`);
}

function isVisible(page, selector) {
  return page.evaluate(selector => {
    const element = document.querySelector(selector);
    return element !== null && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  }, selector);
}

function controls(page, ids) {
  const nothing = async () => {};
  return [
    {
      name: 'menu button', selector: '#menu-button', typed: ' menu', prepare: nothing,
      after: async () => {
        assert.equal(await isVisible(page, '.command-palette-panel'), true, 'menu button: the menu opens');
        await page.keyboard.press('Escape');
        await idle(page);
      },
    },
    {
      name: 'chat button', selector: '#chat-toggle-button', typed: ' chat', prepare: nothing,
      after: async () => {
        assert.equal(await page.evaluate(() => document.body.classList.contains('pref-show-ai-chat')), true, 'chat button: the chat opens');
        await page.click('#chat-toggle-button');
        await page.waitForFunction(() => !document.body.classList.contains('pref-show-ai-chat'));
        await idle(page);
      },
    },
    {
      name: 'another note', selector: `#notes-container .note[data-note-id="${ids[2]}"] > .note-content p`, typed: ' other', prepare: nothing,
      after: async () => {
        const edited = await page.evaluate(async () => {
          const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
          return mode.currentNoteId;
        });
        assert.equal(edited, ids[2], 'another note: the note clicked is edited');
        await page.keyboard.press('Escape');
        await idle(page);
      },
    },
    {
      // The four chips beside the search box share one handler; the sort order's stands for them.
      name: 'filter chip ×', selector: '#root-sort-indicator-clear', typed: ' chip',
      prepare: async () => {
        await page.evaluate(async () => {
          const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
          await CommandPalette.setSortMode('alphabetical');
        });
        await idle(page);
        assert.equal(await isVisible(page, '#root-sort-indicator-clear'), true, 'filter chip ×: the chip shows');
      },
      after: async () => {
        assert.equal(await isVisible(page, '#root-sort-indicator-clear'), false, 'filter chip ×: the sort order is ended');
      },
    },
    {
      name: 'folder', selector: `#virtual-folders [data-virtual-folder="${FOLDER}"]`, typed: ' folder',
      prepare: async () => {
        if (!await isVisible(page, `#virtual-folders [data-virtual-folder="${FOLDER}"]`)) {
          await page.click('#virtual-folders-button');
          await idle(page);
        }
        assert.equal(await isVisible(page, `#virtual-folders [data-virtual-folder="${FOLDER}"]`), true, 'folder: its row shows');
      },
      after: async () => {
        const shown = await page.$$eval('#notes-container > .note', notes => notes.map(note => note.dataset.noteId));
        assert.deepEqual(shown, [ids[4]], 'folder: the view shows the folder');
        await search(page, TAG);
      },
    },
  ];
}

export async function checkClickWhileEditing(page) {
  const viewportBefore = page.viewport();
  await page.setViewport(WINDOW);
  const ids = await createFixture(page);
  const failures = [];
  await runThenCleanUp('click while editing', async () => {
    await reload(page);
    await search(page, TAG);
    for (const control of controls(page, ids)) {
      try {
        await clickOnce(page, ids, control);
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failures.push(error.message);
        await slowSaves(page, false);
        await page.keyboard.press('Escape');
        await idle(page);
        await search(page, TAG);
      }
    }
    assert.deepEqual(failures, [], `click while editing failures:\n${failures.join('\n')}`);
  }, async () => {
    await search(page, '');
    await deleteFixture(page, ids);
    await page.setViewport(viewportBefore);
    await reload(page);
  });
}
