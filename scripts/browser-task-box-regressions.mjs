import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';

// A Markdown task's box (`- [ ] …`, docs/ui/content-formatting.md). What a press does is decided
// in task-box-press-policy-service.js, whose unit test has every case; here the presses are real.
//
// 1. A press ticks the task, and the tick is written into the note; a second press empties it.
// 2. A press does not start editing the note.
// 3. In an embed of the note the box shows the task's state, and a press changes nothing.

const WINDOW = {width: 1100, height: 800};
const BOX = '.meta-markdown-task-toggle';

async function idle(page) {
  await waitForAppFinished(page);
}

async function seedNotes(page) {
  return page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const make = async (html, tags) => {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, html, tags);
      return note.id;
    };
    // The @markdown tag makes the note's text Markdown.
    const tasks = await make('<div>Tasks</div><div>- [ ] water the plants</div>', '@markdown');
    const holder = await make(`<div>Holder</div><div>![[${tasks}]]</div>`, '');
    return {tasks, holder};
  });
}

const state = (page, ids) => page.evaluate(async ({ids, box}) => {
  const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
  const ticked = selector => [...document.querySelectorAll(selector)].map(found => found.getAttribute('aria-checked'));
  return {
    own: ticked(`.note[data-note-id="${ids.tasks}"] > .note-content ${box}`),
    embedded: ticked(`.note[data-note-id="${ids.holder}"] .note-embed-node ${box}`),
    editing: mode.isEditing,
  };
}, {ids, box: BOX});

export async function checkTaskBoxes(page) {
  await page.setViewport(WINDOW);
  const ids = await seedNotes(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  await runThenCleanUp('task boxes', async () => {
    assert.deepEqual(await state(page, ids), {own: ['false'], embedded: ['false'], editing: false}, 'a task starts empty, in its note and in the embed');
    const own = `.note[data-note-id="${ids.tasks}"] > .note-content ${BOX}`;
    await page.click(own);
    await idle(page);
    assert.deepEqual(await state(page, ids), {own: ['true'], embedded: ['true'], editing: false},
      '1 and 2. a press ticks the task, the embed shows it, and the note is not being edited');
    await page.reload();
    await page.waitForSelector('[data-app-ready="true"]');
    await idle(page);
    assert.deepEqual((await state(page, ids)).own, ['true'], '1. the tick is written into the note');

    await page.click(`.note[data-note-id="${ids.holder}"] .note-embed-node ${BOX}`);
    await idle(page);
    assert.deepEqual(await state(page, ids), {own: ['true'], embedded: ['true'], editing: false}, '3. a press on the embed\'s box changes nothing');

    await page.click(own);
    await idle(page);
    assert.deepEqual(await state(page, ids), {own: ['false'], embedded: ['false'], editing: false}, '1. a second press empties the task');
  }, async () => {
    await page.evaluate(async ids => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of ids) await NotesAPI.deleteNote(id);
    }, [ids.holder, ids.tasks]);
    await page.reload();
    await page.waitForSelector('[data-app-ready="true"]');
    await idle(page);
  });
  console.log(`PASS task box regressions in ${await page.browser().version()}`);
}
