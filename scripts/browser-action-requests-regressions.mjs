import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';
import { pollUntil } from './browser-waits.mjs';
import {
  clickInto, editedNoteId, holdNextChanges, pressShortcut, releaseChanges, requestsOf, storedTextOf, textOf,
  untilChangesHeld,
} from './browser-note-requests.mjs';

// One request for each action on a note (docs/design/differential-view-protocol.md, "Changes and
// their view in one request"; 2026-12-23): the save of the note being edited, the action's own
// change, its search credit and the list after them. Before, undoing, closing a note, going to
// another one and ticking a box sent two to four, each waiting for the one before.

const STATUS_CHECK = '/api2/auth/status';
// This many in a row with nothing between them: a request of another kind, sent as often, would show.
const STATUS_CHECKS_IN_A_ROW = 4;
const IDLE_WITHIN_MS = 20_000;

const UNDO_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

const NOTES = Object.freeze({
  other: ['<p>Action requests other</p>', ''],
  todo: ['<p>Action requests todo</p>', '@todo'],
  tasks: ['<p>- [ ] Action requests task</p>', '@markdown'],
  first: ['<p>Action requests first</p>', ''],
});

async function createNotes(page) {
  return page.evaluate(async notes => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const ids = {};
    for (const [name, [content, tags]] of Object.entries(notes)) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, content, tags);
      ids[name] = note.id;
    }
    return ids;
  }, NOTES);
}

async function typeInto(page, noteId, text) {
  await clickInto(page, noteId);
  await page.keyboard.press('End');
  await page.keyboard.type(text);
}

// With nothing going on, the status check is the page's only request (until 2026-12-24 it asked for
// the server's own work and for the AI chat as often: docs/design/hosted-search-stall.md, "One
// status check a second"). The list's place is saved once after a start, and the sign-in kept at
// most once a minute after something was done: neither comes again while nothing happens.
async function idlePageCase(page) {
  const sent = [];
  function observe(request) {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api2/')) sent.push(path);
  }
  await waitForAppFinished(page);
  page.on('request', observe);
  try {
    const onlyChecks = Array(STATUS_CHECKS_IN_A_ROW).fill(STATUS_CHECK);
    const latest = await pollUntil(
      async () => sent.slice(-STATUS_CHECKS_IN_A_ROW),
      paths => paths.join() === onlyChecks.join(),
      IDLE_WITHIN_MS,
    );
    assert.deepEqual(latest, onlyChecks, 'an idle page asks for its status alone');
  } finally {
    page.off('request', observe);
  }
}

async function leavingCases(page, ids) {
  assert.deepEqual(await requestsOf(page, () => clickInto(page, ids.first)), ['changes: credit'], 'opening a note');
  await page.keyboard.press('End');
  await page.keyboard.type(' typed');
  assert.deepEqual(await requestsOf(page, () => page.keyboard.press('Escape')), ['changes: save'], 'typed, then Escape');
  assert.equal(await editedNoteId(page), null);
  assert.equal(await storedTextOf(page, ids.first), 'Action requests first typed');

  await clickInto(page, ids.first);
  assert.deepEqual(await requestsOf(page, () => page.keyboard.press('Escape')), ['/api2/notes/view'], 'Escape with nothing typed');

  await typeInto(page, ids.first, ' more');
  assert.deepEqual(await requestsOf(page, () => clickInto(page, ids.other)), ['changes: save, credit'], 'typed, then another note');
  assert.equal(await editedNoteId(page), ids.other);
  assert.equal(await textOf(page, ids.first), 'Action requests first typed more');
  assert.equal(await storedTextOf(page, ids.first), 'Action requests first typed more');
  await page.keyboard.press('Escape');
}

async function undoCases(page, ids) {
  await typeInto(page, ids.other, ' again');
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  assert.deepEqual(await requestsOf(page, () => pressShortcut(page, 'z', [UNDO_MODIFIER])), ['changes: undo'], 'undo');
  assert.equal(await textOf(page, ids.other), 'Action requests other');
  assert.deepEqual(await requestsOf(page, () => pressShortcut(page, 'z', [UNDO_MODIFIER, 'Shift'])), ['changes: redo'], 'redo');
  assert.equal(await textOf(page, ids.other), 'Action requests other again');
  assert.equal(await editedNoteId(page), null, 'undo and redo open nothing');
}

function undoFromMenu(page) {
  return page.evaluate(async () => {
    const {actionUndo} = await import('/static/js/modules/mode-manager/actions/history-actions.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    await CommandGate.runWhenFree('test.undo', () => actionUndo());
  });
}

function savedByItself(page) {
  return page.waitForFunction(async () => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return !ModeContextInstance.isDirty;
  });
}

// Undo in a menu while a note holds text that is not saved yet: the text is saved, then undone, and
// the editor shows what is stored. So does undoing text the pause in typing saved. Typing after it
// is a new step, kept.
async function undoOverTypingCase(page, ids) {
  await typeInto(page, ids.first, ' unsaved');
  assert.deepEqual(await requestsOf(page, () => undoFromMenu(page)), ['changes: save, undo'], 'undo over unsaved text');
  assert.equal(await editedNoteId(page), ids.first, 'the note stays open');
  assert.equal(await textOf(page, ids.first), 'Action requests first typed more', 'the editor shows the undone text');

  await page.keyboard.press('End');
  await page.keyboard.type(' paused');
  await savedByItself(page);
  await waitForAppFinished(page);
  await undoFromMenu(page);
  await waitForAppFinished(page);
  assert.equal(await textOf(page, ids.first), 'Action requests first typed more', 'the editor shows the undone text, saved by itself before');
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  assert.equal(await storedTextOf(page, ids.first), 'Action requests first typed more', 'leaving saves nothing over it');
}

// The same for tags, which leave the note's "last updated" alone: saved and undone, the note is
// exactly as the list last had it, and its tag bar still has to follow.
async function undoOverTagsCase(page, ids) {
  const tagBar = `.note[data-note-id="${ids.first}"] .note-tag-bar-input`;
  const tagsShown = () => page.$eval(tagBar, input => input.value.trim());
  await clickInto(page, ids.first);
  await page.click(tagBar);
  await page.keyboard.type('undonetag');
  await waitForAppFinished(page);
  assert.equal(await tagsShown(), 'undonetag');
  assert.deepEqual(await requestsOf(page, () => undoFromMenu(page)), ['changes: save, undo'], 'undo over an unsaved tag');
  assert.equal(await tagsShown(), '', 'the tag bar shows the undone tags');
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  assert.equal(await storedTextOf(page, ids.first), 'Action requests first typed more', 'leaving saves no tag again');
}

async function toggleCases(page, ids) {
  await typeInto(page, ids.first, ' then');
  const box = `.note[data-note-id="${ids.todo}"] .meta-status-toggle`;
  await page.waitForSelector(box);
  assert.deepEqual(await requestsOf(page, () => page.click(box)), ['changes: save, toggle-todo, credit'], 'typed, then a to-do box');
  assert.equal(await editedNoteId(page), null);
  assert.equal(await storedTextOf(page, ids.first), 'Action requests first typed more then');

  const task = `.note[data-note-id="${ids.tasks}"] .meta-markdown-task-toggle`;
  await page.waitForSelector(task);
  assert.deepEqual(await requestsOf(page, () => page.click(task)), ['changes: toggle-task, credit'], 'a task box');
}

// Text that reaches the note while the request that closes it is out (dictation sends it with no
// key press) is saved as well, in a request of its own, before the note closes.
async function dictatedWhileClosingCase(page, ids) {
  await typeInto(page, ids.other, ' said');
  await holdNextChanges(page);
  await page.keyboard.press('Escape');
  await untilChangesHeld(page);
  assert.equal(await editedNoteId(page), ids.other, 'the note stays open until its text is stored');
  // One at a time: Firefox's driver sends no more at once.
  for (const character of ' aloud') await page.keyboard.sendCharacter(character);
  await releaseChanges(page);
  await waitForAppFinished(page);
  assert.equal(await editedNoteId(page), null);
  assert.equal(await textOf(page, ids.other), 'Action requests other again said aloud');
  assert.equal(await storedTextOf(page, ids.other), 'Action requests other again said aloud');
}

// Runs a command of the palette, as pressing its row does.
function runCommand(page, name, argument) {
  return page.evaluate(async (name, argument) => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette[name](argument);
  }, name, argument);
}

// Commands on every shown note leave the note being edited with its text saved, all in one request.
async function commandCases(page, ids) {
  await typeInto(page, ids.first, ' folded');
  assert.deepEqual(await requestsOf(page, () => runCommand(page, 'collapseAll')), ['changes: save, collapse-view'], 'typed, then Collapse All');
  assert.equal(await editedNoteId(page), null);
  assert.equal(await storedTextOf(page, ids.first), 'Action requests first typed more then folded');
  assert.deepEqual(await requestsOf(page, () => runCommand(page, 'expandAll')), ['changes: collapse-view'], 'Expand All');
}

// Accepting a tag the AI suggests keeps the note open, with what was typed.
async function tagSuggestionCase(page, ids) {
  await page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const {actionRefreshAndMaybeSelect} = await import('/static/js/modules/mode-manager/actions/ui-actions.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    await CommandGate.runWhenFree('test.propose', async () => {
      await NotesAPI.addTagProposals(noteId, {[noteId]: ['suggestedone', 'suggestedtwo']});
      await actionRefreshAndMaybeSelect({});
    });
  }, ids.other);
  await typeInto(page, ids.other, ' tagged');
  const press = action => page.click(`.note[data-note-id="${ids.other}"] [data-proposal-action="${action}"]`);
  assert.deepEqual(await requestsOf(page, () => press('accept')), ['changes: save, accept-tag'], 'typed, then accepting a tag');
  assert.deepEqual(await requestsOf(page, () => press('reject')), ['changes: reject-tag'], 'rejecting a tag');
  assert.equal(await editedNoteId(page), ids.other);
  assert.equal(await page.$eval(`.note[data-note-id="${ids.other}"] .note-tag-bar-input`, input => input.value.trim()), 'suggestedone');
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  // The tag is drawn after the text.
  assert.equal(await storedTextOf(page, ids.other), 'Action requests other again said aloud taggedsuggestedone');
}

export async function checkActionRequests(page) {
  const ids = await createNotes(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitForAppFinished(page);
  await runThenCleanUp('action requests', async () => {
    await idlePageCase(page);
    await leavingCases(page, ids);
    await undoCases(page, ids);
    await undoOverTypingCase(page, ids);
    await undoOverTagsCase(page, ids);
    await toggleCases(page, ids);
    await dictatedWhileClosingCase(page, ids);
    await commandCases(page, ids);
    await tagSuggestionCase(page, ids);
    assert.equal(await page.evaluate(() => document.getElementById('fatal-error-overlay')), null);
  }, async () => {
    await page.keyboard.press('Escape');
    await waitForAppFinished(page);
    await page.evaluate(async ids => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
      for (const id of [ids.other, ids.todo, ids.tasks, ids.first]) {
        await CommandGate.runWhenFree('test.delete', () => NotesAPI.deleteNote(id));
      }
    }, ids);
  });
}
