import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';
import { holdFor } from './browser-waits.mjs';

// What the editor shows is what gets saved. A note being edited is moved with Cmd+Down or
// Cmd+Up, and text reaches its editor while the move runs.
//
// - Text that arrives with no key press (dictation, autocorrect, a writing tool) lands in the
//   editor: MetaList ignores input while a command runs, so no input records it. It is in the
//   note after Escape and after a reload. Before 2026-12-03 the move's closing refresh took the
//   editor's text as the note's recorded text without counting it as a change, Escape skipped
//   the save, and the text was reverted with no notice.
// - A key pressed while the move runs is dropped before it reaches the editor (command-gate.md);
//   one pressed after it is typed. Either way the editor and the saved note agree.

// From the shortcut to the key: at once, while the move is on its way, and after it.
const SHORTCUT_TO_KEY_MS = [0, 60, 400];
const MOVES = ['ArrowDown', 'ArrowUp'];
// Typed before the shortcut: nothing, or a letter the move saves first.
const TYPED_FIRST = ['', '-'];

async function createNotes(page) {
  return page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const ids = [];
    for (const label of ['third', 'second', 'first']) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>Typing after move ${label}</p>`, '');
      ids.unshift(note.id);
    }
    return ids;
  });
}

function shownText(page, noteId) {
  return page.evaluate(noteId => (
    document.querySelector(`.note[data-note-id="${noteId}"] > .note-content`).textContent.trim()
  ), noteId);
}

async function clickAtEndOf(page, noteId) {
  const point = await page.evaluate(noteId => {
    const content = document.querySelector(`.note[data-note-id="${noteId}"] > .note-content`);
    content.scrollIntoView({block: 'center'});
    const range = document.createRange();
    range.selectNodeContents(content);
    const rect = range.getBoundingClientRect();
    return {x: rect.right - 1, y: rect.top + rect.height / 2};
  }, noteId);
  await page.mouse.click(point.x, point.y);
  await waitForAppFinished(page);
}

async function pressMove(page, arrow) {
  await page.keyboard.down('Meta');
  await page.keyboard.press(arrow);
  await page.keyboard.up('Meta');
}

async function leaveEditing(page, noteId) {
  await waitForAppFinished(page);
  const inEditor = await shownText(page, noteId);
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  return {inEditor, afterEscape: await shownText(page, noteId)};
}

// The move's request waits until released, so what arrives meanwhile arrives while the move
// runs, however fast the machine. It is one request, the move and the list after it
// (differential-view-protocol.md, "Changes and their view in one request"). A note already at
// the end of the list has no neighbour to move past: the press then only refreshes the list
// (/notes/view, or the save with the list after it), and that request is held.
async function holdMoveRequest(page) {
  await page.evaluate(() => {
    const realFetch = window.fetch;
    const hold = {isWaiting: false, release: null};
    const released = new Promise(resolve => { hold.release = resolve; });
    window.typingAfterMoveHold = hold;
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.endsWith('/notes/changes-view') || url.endsWith('/notes/view')) {
        hold.isWaiting = true;
        await released;
        window.fetch = realFetch;
      }
      return realFetch(input, init);
    };
  });
}

async function insertDuringMove(page, noteId, arrow, typedFirst, inserted) {
  await clickAtEndOf(page, noteId);
  await page.keyboard.type(typedFirst);
  await holdMoveRequest(page);
  await pressMove(page, arrow);
  await page.waitForFunction(() => window.typingAfterMoveHold.isWaiting);
  // Text with no key press, as dictation sends it.
  await page.keyboard.sendCharacter(inserted);
  await page.evaluate(() => window.typingAfterMoveHold.release());
  return leaveEditing(page, noteId);
}

async function pressKeyAfterMove(page, noteId, arrow, typedFirst, delayMs, letter) {
  await clickAtEndOf(page, noteId);
  await page.keyboard.type(typedFirst);
  await pressMove(page, arrow);
  // 0 ms is the key at once, with no wait.
  if (delayMs > 0) await holdFor(delayMs, 'the time from the shortcut to the key is what this case varies');
  await page.keyboard.type(letter);
  return leaveEditing(page, noteId);
}

export async function checkTypingAfterMove(page) {
  const ids = await createNotes(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitForAppFinished(page);
  const middle = ids[1];
  await runThenCleanUp('typing after move', async () => {
    let expected = await shownText(page, middle);
    let letterCode = 'a'.charCodeAt(0);
    const nextLetter = () => {
      const letter = String.fromCharCode(letterCode);
      letterCode += 1;
      return letter;
    };
    for (const arrow of MOVES) {
      for (const typedFirst of TYPED_FIRST) {
        const inserted = nextLetter();
        const label = `"${typedFirst}" typed, Cmd+${arrow}, "${inserted}" inserted while the move runs`;
        const {inEditor, afterEscape} = await insertDuringMove(page, middle, arrow, typedFirst, inserted);
        expected += typedFirst + inserted;
        assert.equal(inEditor, expected, `${label}: the editor shows it`);
        assert.equal(afterEscape, expected, `${label}: it is in the note after Escape`);
      }
    }
    for (const delayMs of SHORTCUT_TO_KEY_MS) {
      for (const arrow of MOVES) {
        for (const typedFirst of TYPED_FIRST) {
          const letter = nextLetter();
          const label = `"${typedFirst}" typed, Cmd+${arrow}, "${letter}" pressed ${delayMs} ms later`;
          const {inEditor, afterEscape} = await pressKeyAfterMove(page, middle, arrow, typedFirst, delayMs, letter);
          const withoutLetter = expected + typedFirst;
          assert.ok([withoutLetter, withoutLetter + letter].includes(inEditor),
            `${label}: the editor shows the note with the letter or without it, got "${inEditor}"`);
          assert.equal(afterEscape, inEditor, `${label}: what the editor showed is the note after Escape`);
          expected = inEditor;
        }
      }
    }
    await page.reload();
    await page.waitForSelector('[data-app-ready="true"]');
    await waitForAppFinished(page);
    assert.equal(await shownText(page, middle), expected, 'the note is the same after a reload');
  }, async () => {
    await page.evaluate(async ids => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of ids) await NotesAPI.deleteNote(id);
    }, ids);
  });
}
