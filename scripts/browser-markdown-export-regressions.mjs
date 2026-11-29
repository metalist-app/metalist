import assert from 'node:assert/strict';

import {runThenCleanUp} from './suite-outcome.mjs';
import {waitForAppFinished} from './browser-app-idle.mjs';

// The Markdown export's walkthrough (docs/design/markdown-export.md, "The walkthrough"): a
// question to a screen, only those the export has something for, each with a few of the
// export's own notes beside it as the file would have them; then the file and its summary.

const WINDOW = {width: 1440, height: 900};
const TAG = 'mdexportfixture';
const RULE_ABOUT_THE_TRIP = `${TAG} => ${TAG}-kind`;
const RULE_ABOUT_NOTHING_HERE = `${TAG}-elsewhere => ${TAG}-other`;
const WIZARD = '#markdown-export-wizard';
const SCREEN = `${WIZARD} .wizard-screen:not(.is-leaving)`;
const STEP_TIMEOUT_MS = 20000;
// One pixel, as a note holds a pasted picture.
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function idle(page) {
  await waitForAppFinished(page);
}

// "Trip to Lisbon" with a task, an embedded note, a password and a picture under it, and
// "Plain note", which gives no question anything to ask.
async function createFixture(page) {
  return page.evaluate(async ({tag, pixel, rules}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const written = async (note, html, tags) => {
      await NotesAPI.saveNoteAtCurrentRevision(note.id, html, tags);
      return note.id;
    };
    const atTop = async (html, tags) => written(await NotesAPI.createNote(null, ''), html, tags);
    const under = async (parent, html, tags) => written(await NotesAPI.createChild(parent, ''), html, tags);
    const plain = await atTop('<p>Plain note</p>', '');
    const plan = await atTop('<p>The plan for Lisbon</p>', `${tag} plans`);
    const trip = await atTop('<p>Trip to Lisbon</p><p>Three days in May.</p>', `${tag} trips jogging:miles=3`);
    const children = [
      await under(trip, '<p>Book flights</p>', '@todo'),
      await under(trip, `<p>As planned: ![[${plan}]]</p>`, ''),
      await under(trip, '<p>hunter2</p>', '@password'),
      await under(trip, `<p>A snap <img src="${pixel}" alt="pixel"></p>`, 'node.js'),
    ];
    // Two tag rules: one about a tag the trip carries, one about no tag of these notes.
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    const ruleIds = [];
    for (const text of rules) {
      const response = await fetch('/api2/ontology/rules', {method: 'POST', headers: buildSessionHeaders(true), body: JSON.stringify({text})});
      if (!response.ok) throw new Error(`creating rule ${text} failed: ${response.status}`);
      ruleIds.push((await response.json()).id);
    }
    return {plain, plan, trip, children, ruleIds};
  }, {tag: TAG, pixel: PIXEL, rules: [RULE_ABOUT_THE_TRIP, RULE_ABOUT_NOTHING_HERE]});
}

async function deleteFixture(page, ids) {
  await page.evaluate(async ({noteIds, ruleIds}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    for (const id of ruleIds) await fetch(`/api2/ontology/rules/${id}`, {method: 'DELETE', headers: buildSessionHeaders(true)});
    for (const id of noteIds) await NotesAPI.deleteNote(id);
  }, {noteIds: [ids.plain, ids.plan, ids.trip], ruleIds: ids.ruleIds});
}

async function reload(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
}

async function openExport(page, noteId) {
  await page.evaluate(async noteId => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    void CommandPalette.openMarkdownExport(noteId);
  }, noteId);
  await page.waitForSelector(`${SCREEN} .wizard-screen-title`, {timeout: STEP_TIMEOUT_MS});
  await idle(page);
}

function stepLabels(page) {
  return page.$$eval(`${WIZARD} .wizard-progress-label`, labels => labels.map(label => label.textContent.trim()));
}

function title(page) {
  return page.$eval(`${SCREEN} .wizard-screen-title`, node => node.textContent);
}

async function onStep(page, expected) {
  await page.waitForFunction((selector, expected) => {
    const node = document.querySelector(selector);
    return node !== null && node.textContent === expected;
  }, {timeout: STEP_TIMEOUT_MS}, `${SCREEN} .wizard-screen-title`, expected);
  await idle(page);
}

// The preview beside the choices, once it has come.
async function preview(page) {
  await page.waitForFunction(selector => {
    const node = document.querySelector(selector);
    return node !== null && node.textContent !== '…';
  }, {timeout: STEP_TIMEOUT_MS}, `${SCREEN} [data-export-preview]`);
  return page.$eval(`${SCREEN} [data-export-preview]`, node => node.textContent);
}

async function choose(page, key, value) {
  await page.click(`${SCREEN} [data-choice-key="${key}"][data-choice-value="${value}"]`);
  await idle(page);
}

async function next(page) {
  await page.click(`${WIZARD} .wizard-footer .wizard-next`);
}

function isNextWaiting(page) {
  return page.$eval(`${WIZARD} .wizard-footer .wizard-next`, node => node.getAttribute('aria-disabled') === 'true');
}

async function closeExport(page) {
  await page.keyboard.press('Escape');
  await page.waitForFunction(selector => {
    const node = document.querySelector(selector);
    return node === null || node.style.display === 'none';
  }, {}, WIZARD);
  await idle(page);
}

async function everyQuestionWithItsPreview(page, ids) {
  await openExport(page, ids.trip);
  assert.deepEqual(await stepLabels(page), ['Layout', 'Tags', 'Embeds', 'Files', 'Passwords', 'Save', 'Export', 'Done'],
    'an export with everything asks every question');

  assert.equal(await title(page), 'How should your notes be laid out?');
  const outline = await preview(page);
  assert.ok(outline.startsWith('- Trip to Lisbon'), `layout: the preview is the export's own notes, got "${outline}"`);
  assert.ok(outline.includes('\n    - [ ] Book flights'), 'layout: an outline nests the notes under their note');
  await choose(page, 'layout', 'document');
  assert.ok((await preview(page)).startsWith('# Trip to Lisbon'), 'layout: Document makes the note with notes under it a heading');
  await choose(page, 'layout', 'outline');

  await next(page);
  await onStep(page, 'What about tags and dates?');
  assert.ok((await preview(page)).includes(`#${TAG} #trips #jogging`), 'tags: each note shows its own, without values');
  await choose(page, 'tags', 'left-out');
  assert.ok(!(await preview(page)).includes('#trips'), 'tags: No tags leaves them out');
  await choose(page, 'hiddenMetadata', 'dates_and_tags');
  assert.match(await preview(page), /<!-- created: .*; tags: mdexportfixture trips jogging:miles=3 -->/, 'tags: hidden tags keep their values');
  await choose(page, 'hiddenMetadata', 'none');
  await choose(page, 'tags', 'shown');

  await next(page);
  await onStep(page, 'What becomes of an embedded note?');
  assert.equal(await preview(page), '- As planned: The plan for Lisbon', 'embeds: a link, which is text when its note is outside the export');
  await choose(page, 'embeds', 'copies');
  assert.equal(await preview(page), '- As planned:\n\n    The plan for Lisbon', 'embeds: a copy writes the note out');
  await choose(page, 'embeds', 'links');

  await next(page);
  await onStep(page, 'Should the files come along?');
  assert.ok((await preview(page)).includes('![pixel](attachments/image-1.png)'), 'files: a picture is a file beside the document');
  await choose(page, 'files', 'left-out');
  assert.equal(await preview(page), '- A snap #node.js', 'files: Notes only leaves the picture out');

  await next(page);
  await onStep(page, 'What about your passwords?');
  assert.equal(await preview(page), '- ••••••••', 'passwords: hidden as MetaList hides them');
  await choose(page, 'passwords', 'included');
  assert.equal(await isNextWaiting(page), true, 'passwords: including them waits to be confirmed');
  assert.equal(await preview(page), '- ••••••••', 'passwords: still hidden until confirmed');
  await choose(page, 'passwordsConfirmed', 'yes');
  assert.equal(await isNextWaiting(page), false, 'passwords: confirmed, Next goes on');
  assert.equal(await preview(page), '- `hunter2`', 'passwords: confirmed, the password is written out');
  await choose(page, 'passwords', 'hidden');

  await next(page);
  await onStep(page, 'Name it and save');
  assert.equal(await page.$eval(`${SCREEN} [data-export-title]`, input => input.value), 'Trip to Lisbon', 'save: the title starts as the note\'s first line');
  assert.ok((await page.$eval(`${SCREEN} .wizard-warning`, node => node.textContent)).startsWith('This export is not encrypted.'),
    'save: the file is said to be unencrypted before it is saved');
  assert.equal(await page.$(`${SCREEN} [data-choice-key="documents"]`), null, 'save: one note at the top, so no file-per-note choice');
  assert.equal(await page.$eval(`${WIZARD} .wizard-footer .wizard-next`, node => node.textContent), 'Export');

  await next(page);
  await onStep(page, 'Exported');
  const saved = await page.$eval(`${SCREEN} .wizard-export-saved`, node => node.textContent);
  assert.equal(saved, '5 notes saved as Trip to Lisbon.md, and 1 tag rule.', 'done: what was saved, the rule about its tags with it');
  const differently = await page.$$eval(`${SCREEN} .wizard-export-left-out li`, items => items.map(item => item.textContent));
  assert.deepEqual(differently, [
    '1 link to a note that is not in this export, written as its text',
    '1 picture left out',
    '1 tag other apps may not read as a tag: #node.js',
  ], 'done: what was written differently or left out');
  await next(page);
  await idle(page);
}

async function onlyTheQuestionsThatApply(page, ids) {
  await openExport(page, ids.plain);
  assert.deepEqual(await stepLabels(page), ['Layout', 'Tags', 'Save', 'Export', 'Done'],
    'a plain note has no embeds, files or passwords to ask about');
  await closeExport(page);
}

async function theFileItself(page, ids) {
  const exported = await page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const options = {layout: 'outline', shows_tags: 'true', hidden_metadata: 'none', copies_embeds: 'false',
      one_file_per_root: 'false', includes_files: 'false', includes_passwords: 'false'};
    const file = await NotesAPI.fetchMarkdownExport(noteId, options, 'Trip: to Lisbon');
    return {name: file.filename, text: await file.blob.text(), notes: file.summary.note_count, rules: file.summary.rule_count};
  }, ids.trip);
  assert.equal(exported.name, 'Trip to Lisbon.md', 'file: named from its title, without what a file name cannot hold');
  assert.equal(exported.notes, 5);
  const [, header, body] = exported.text.split('---\n');
  assert.match(header, /^title: "Trip: to Lisbon"\nsource: "one note and the notes under it"\nexported: "/);
  assert.ok(body.startsWith(`\n- Trip to Lisbon #${TAG} #trips #jogging\n\n    Three days in May.\n\n    - `), `file: the outline, got "${body}"`);
  for (const line of ['    - [ ] Book flights\n', '    - As planned: The plan for Lisbon\n', '    - ••••••••\n', '    - A snap #node.js\n']) {
    assert.ok(body.includes(line), `file: holds "${line.trim()}"`);
  }
  // After its notes, the rules about its own tags (docs/design/markdown-export.md, "Tag rules").
  const [, rules] = exported.text.split('\n## MetaList tag rules\n');
  assert.ok(rules !== undefined && rules.includes(`\n${RULE_ABOUT_THE_TRIP}\n`), `file: ends with the rule about its tag, got "${rules}"`);
  assert.ok(!exported.text.includes(RULE_ABOUT_NOTHING_HERE), 'file: a rule about tags it does not hold stays out');
  assert.ok(exported.rules >= 1, 'file: its summary counts the rules written');
}

export async function checkMarkdownExport(page) {
  const viewportBefore = page.viewport();
  await page.setViewport(WINDOW);
  const ids = await createFixture(page);
  const failures = [];
  await runThenCleanUp('markdown export', async () => {
    await reload(page);
    for (const check of [everyQuestionWithItsPreview, onlyTheQuestionsThatApply, theFileItself]) {
      try {
        await check(page, ids);
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failures.push(error.message);
        await reload(page);
      }
    }
    assert.deepEqual(failures, [], `markdown export failures:\n${failures.join('\n')}`);
  }, async () => {
    await reload(page);
    await deleteFixture(page, ids);
    await page.setViewport(viewportBefore);
    await reload(page);
  });
}
