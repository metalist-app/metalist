import assert from 'node:assert/strict';

import {runThenCleanUp} from './suite-outcome.mjs';
import {answerNextLeaveBoxStay, leaveBoxesAnswered, waitForAppFinished} from './browser-app-idle.mjs';
import {pollUntil} from './browser-waits.mjs';

// Leaving the page (docs/ui/state-handling.md, "Leaving the page"; agreed 2026-11-27).
// Hiding it saves the note being edited at once, and nothing on screen changes. Closing or
// reloading it with unsaved typing asks first and starts the save: Stay finds the typing saved,
// and Leave still sends it, for a note whose save fits the browser's limit for a request that
// outlives its page.
//
// The suite's one page is always in front, so hiding is played: the page reports itself hidden
// and the browser's own event is dispatched, in Chrome and Firefox alike.

const TAG = 'leavingfixture';
const TYPED_TAG = 'leavingtyped';
// Over the 64 KiB a request that outlives its page may carry.
const LONG_NOTE_WORDS = 15000;

async function idle(page) {
  await waitForAppFinished(page);
}

// "Shopping" above "Long list", both tagged.
async function createFixture(page) {
  return page.evaluate(async ({tag, longWords}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    // createNote(null, '') inserts at the top, so create bottom-up.
    const long = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(long.id, `<p>Long list: ${'word '.repeat(longWords)}end.</p>`, tag);
    const shopping = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(shopping.id, '<p>Shopping: a note to edit.</p>', tag);
    return {shopping: shopping.id, long: long.id};
  }, {tag: TAG, longWords: LONG_NOTE_WORDS});
}

async function deleteFixture(page, ids) {
  await page.evaluate(async ids => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    for (const id of ids) await NotesAPI.deleteNote(id);
  }, Object.values(ids));
}

async function untilReady(page) {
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

function saved(page, noteId) {
  return page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const answer = await NotesAPI.getFloatingNote(noteId, '');
    const holder = document.createElement('div');
    holder.innerHTML = answer.notes[noteId].content;
    // Firefox types a space at a line's end as a non-breaking one.
    return {text: holder.textContent.replaceAll(' ', ' '), tags: answer.notes[noteId].tags};
  }, noteId);
}

function editedNoteId(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.isEditing ? mode.currentNoteId : null;
  });
}

// Puts the caret at the end of the note's text, or at its start in a note taller than the
// window, and types there. (The End key is no way to the end: on a Mac, Firefox scrolls the
// page with it.)
async function editNote(page, noteId, typed) {
  const point = await page.evaluate(({noteId, roomAbove}) => {
    const paragraph = document.querySelector(`#notes-container .note[data-note-id="${noteId}"] > .note-content p`);
    // Its first line below the search controls.
    window.scrollBy(0, paragraph.getBoundingClientRect().top - roomAbove);
    // The lines of its text: the paragraph's own box is one rectangle around them all.
    const text = document.createRange();
    text.selectNodeContents(paragraph);
    const lines = text.getClientRects();
    const first = lines[0];
    const last = lines[lines.length - 1];
    if (last.bottom > window.innerHeight) return {x: first.left + 4, y: first.top + first.height / 2};
    return {x: last.right - 4, y: last.top + last.height / 2};
  }, {noteId, roomAbove: ROOM_ABOVE_PX});
  await page.mouse.click(point.x, point.y);
  await page.waitForFunction(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.isEditing && !mode.isLoading;
  });
  await idle(page);
  if (typed.length > 0) await page.keyboard.type(typed);
  await idle(page);
}

async function leaveEditMode(page) {
  await page.keyboard.press('Escape');
  await idle(page);
}

// Where the user's attention is: the caret, the focused field and the scroll position.
function attention(page) {
  return page.evaluate(() => {
    const selection = window.getSelection();
    const active = document.activeElement;
    const seen = {
      caretText: selection.anchorNode === null ? null : selection.anchorNode.textContent,
      caretOffset: selection.anchorOffset,
      focused: `${active.tagName}.${active.className}`,
      scrollY: window.scrollY,
    };
    // The tag bar is a text field with a caret of its own.
    if (active instanceof HTMLInputElement) return {...seen, fieldCaret: active.selectionStart};
    return {...seen, fieldCaret: null};
  });
}

async function setHidden(page, isHidden) {
  await page.evaluate(isHidden => {
    if (isHidden) {
      Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'hidden'});
      Object.defineProperty(document, 'hidden', {configurable: true, get: () => true});
    } else {
      delete document.visibilityState;
      delete document.hidden;
    }
    document.dispatchEvent(new Event('visibilitychange'));
  }, isHidden);
}

async function hideThenShow(page) {
  await setHidden(page, true);
  await idle(page);
  await setHidden(page, false);
  await idle(page);
}

// An open page runs the code it loaded. Brought back into view, it loads MetaList's code again
// when that changed since (2026-12-04, the maintainer, after an iPhone kept running code from an
// hour before: "I need it to always load up new code"). Unchanged, it stays as it is.
async function shownAgainLoadsNewCode(page) {
  // From a page just loaded, no note edited.
  await page.reload();
  await untilReady(page);
  await search(page, TAG);
  await page.evaluate(() => { window.leavingSuiteMark = true; });
  await hideThenShow(page);
  assert.equal(await page.evaluate(() => window.leavingSuiteMark === true), true, 'shown again with the same code, the page stays');

  await page.evaluate(() => {
    const pageFetch = window.fetch;
    window.fetch = async (resource, options) => {
      const address = new URL(String(resource instanceof Request ? resource.url : resource), location.href);
      if (address.pathname !== '/') return pageFetch(resource, options);
      const html = await (await pageFetch(resource, options)).text();
      return new Response(html.replace(/\/static\/v\/[0-9a-f]+\//g, '/static/v/0123456789abcdef/'), {status: 200, headers: {'Content-Type': 'text/html'}});
    };
  });
  await setHidden(page, true);
  await setHidden(page, false);
  await page.waitForFunction(() => window.leavingSuiteMark !== true, {timeout: STAY_WAIT_MS, polling: STAY_POLL_MS});
  await untilReady(page);
  assert.equal(await page.evaluate(() => window.leavingSuiteMark), undefined, 'shown again after the code changed, the page loads it');
  await search(page, TAG);
}

// Records, for each note save the page sends from now on, whether it may outlive the page.
async function recordSaves(page) {
  await page.evaluate(() => {
    const isRecording = Array.isArray(window.__leavingSaves);
    window.__leavingSaves = [];
    // Once per page load: a second wrapper would record each save twice.
    if (isRecording) return;
    const pageFetch = window.fetch;
    window.fetch = (resource, options) => {
      const url = String(resource instanceof Request ? resource.url : resource);
      if (url.endsWith('/save')) window.__leavingSaves.push(options.keepalive);
      return pageFetch(resource, options);
    };
  });
}

function recordedSaves(page) {
  return page.evaluate(() => window.__leavingSaves);
}

function droppedCommands(page) {
  return page.evaluate(async () => {
    const {recordedTrail} = await import('/static/js/modules/problem-reports/input-recorder.js');
    return recordedTrail().commands.filter(command => command.outcome === 'dropped').map(command => command.label);
  });
}

async function hidingSavesTheText(page, ids) {
  await editNote(page, ids.shopping, ' milk');
  await recordSaves(page);
  const before = await attention(page);
  const droppedBefore = (await droppedCommands(page)).length;
  await setHidden(page, true);
  await idle(page);
  assert.ok((await saved(page, ids.shopping)).text.includes('milk'), 'hiding: the typing is saved while the page is hidden');
  assert.deepEqual(await recordedSaves(page), [true], 'hiding: one save, sent so that it outlives the page');
  await setHidden(page, false);
  await idle(page);
  assert.equal(await editedNoteId(page), ids.shopping, 'hiding: Shopping is still being edited');
  assert.deepEqual(await attention(page), before, 'hiding: the caret, the focus and the scroll position stay');
  assert.deepEqual((await droppedCommands(page)).slice(droppedBefore), [], 'hiding: no command is dropped');
  await hideThenShow(page);
  assert.equal((await recordedSaves(page)).length, 1, 'hiding again with nothing typed saves nothing');
  await page.keyboard.type(' eggs');
  await leaveEditMode(page);
  assert.ok((await saved(page, ids.shopping)).text.includes('milk eggs'), 'hiding: typing goes on where it was');
}

async function hidingSavesTheTagBar(page, ids) {
  await editNote(page, ids.shopping, '');
  await page.click(`#notes-container .note[data-note-id="${ids.shopping}"] > .note-tag-bar .note-tag-bar-input`);
  await idle(page);
  await page.evaluate(() => document.activeElement.setSelectionRange(document.activeElement.value.length, document.activeElement.value.length));
  await page.keyboard.type(` ${TYPED_TAG}`);
  await idle(page);
  const before = await attention(page);
  await hideThenShow(page);
  assert.ok((await saved(page, ids.shopping)).tags.split(' ').includes(TYPED_TAG), 'tag bar: a typed tag is saved when the page is hidden');
  // What shows: the tag bar has the keyboard, its caret and the page are where they were. (Tab
  // goes back to the end of the text whatever the text's own caret was.)
  const after = await attention(page);
  assert.deepEqual([after.focused, after.fieldCaret, after.scrollY], [before.focused, before.fieldCaret, before.scrollY],
    'tag bar: the caret stays in the tag bar where it was');
  await leaveEditMode(page);
}

// Tab normalizes the displayed tags. That local redraw must never act as a save.
async function leavingAfterTagBarTab(page, ids) {
  await editNote(page, ids.shopping, '');
  await page.keyboard.press('Tab');
  await idle(page);
  await page.waitForFunction(() => document.activeElement.classList.contains('note-tag-bar-input'));
  await page.keyboard.type(' aftertab');
  await idle(page);
  await page.keyboard.press('Tab');
  await idle(page);
  assert.equal(await page.evaluate(() => document.activeElement.isContentEditable), true);
  await leaveEditMode(page);
  const tags = (await saved(page, ids.shopping)).tags.split(' ');
  assert.ok(tags.includes('aftertab'), 'Escape after Tab saves the tag even when the text is untouched');
  assert.ok(tags.includes(TAG), 'the earlier tags survive');
}

async function longNoteIsSavedWhenHidden(page, ids) {
  await editNote(page, ids.long, ' more');
  await recordSaves(page);
  await hideThenShow(page);
  assert.deepEqual(await recordedSaves(page), [false], 'long note: its save is too large to outlive the page, and is sent as any save');
  assert.ok((await saved(page, ids.long)).text.includes('more'), 'long note: the typing is saved when the page is hidden');
  await leaveEditMode(page);
}

async function reloadingAsksAndLeaveStillSaves(page, ids) {
  await editNote(page, ids.shopping, ' bread');
  const boxesBefore = leaveBoxesAnswered(page);
  await page.reload();
  await untilReady(page);
  assert.equal(leaveBoxesAnswered(page), boxesBefore + 1, 'reload: unsaved typing asks before the page is left');
  assert.ok((await saved(page, ids.shopping)).text.includes('bread'), 'reload: Leave still sends the save');
  await search(page, TAG);
}

async function stayingKeepsEditingAndSaves(page, ids) {
  await editNote(page, ids.shopping, ' jam');
  await page.evaluate(() => { window.__leavingStayed = true; });
  const boxesBefore = leaveBoxesAnswered(page);
  answerNextLeaveBoxStay(page);
  // The page's own reload: the driver's waits for a navigation that Stay calls off.
  await page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
  await pollUntil(() => leaveBoxesAnswered(page), answered => answered !== boxesBefore, STAY_WAIT_MS);
  assert.equal(leaveBoxesAnswered(page), boxesBefore + 1, 'stay: unsaved typing asks before the page is left');
  await idle(page);
  assert.equal(await page.evaluate(() => window.__leavingStayed), true, 'stay: the page is not reloaded');
  assert.equal(await editedNoteId(page), ids.shopping, 'stay: Shopping is still being edited');
  assert.ok((await saved(page, ids.shopping)).text.includes('jam'), 'stay: the typing is saved meanwhile');
  // Saved now, so leaving does not ask again, even from edit mode.
  await page.reload();
  await untilReady(page);
  assert.equal(leaveBoxesAnswered(page), boxesBefore + 1, 'stay: with the typing saved, leaving does not ask again');
  await search(page, TAG);
}

async function nothingTypedDoesNotAsk(page, ids) {
  await editNote(page, ids.shopping, '');
  const boxesBefore = leaveBoxesAnswered(page);
  await page.reload();
  await untilReady(page);
  assert.equal(leaveBoxesAnswered(page), boxesBefore, 'nothing typed: leaving from edit mode does not ask');
  await search(page, TAG);
}

// Clear of the search controls at the top of the window.
const ROOM_ABOVE_PX = 250;
const STAY_WAIT_MS = 10000;
const STAY_POLL_MS = 50;

export async function checkLeaving(page) {
  const ids = await createFixture(page);
  const failures = [];
  // The new-code case first: after the cases that answer the leave box Stay, Firefox under the
  // driver no longer follows a reload the page starts itself (a real Firefox does).
  const cases = [shownAgainLoadsNewCode, hidingSavesTheText, hidingSavesTheTagBar, leavingAfterTagBarTab, longNoteIsSavedWhenHidden,
    reloadingAsksAndLeaveStillSaves, stayingKeepsEditingAndSaves, nothingTypedDoesNotAsk];
  await runThenCleanUp('leaving the page', async () => {
    await page.reload();
    await untilReady(page);
    await search(page, TAG);
    for (const check of cases) {
      try {
        await check(page, ids);
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failures.push(error.message);
        await page.reload();
        await untilReady(page);
        await search(page, TAG);
      }
    }
    assert.deepEqual(failures, [], `leaving the page failures:\n${failures.join('\n')}`);
  }, async () => {
    await page.reload();
    await untilReady(page);
    await search(page, '');
    await deleteFixture(page, ids);
    await page.reload();
    await untilReady(page);
  });
}
