import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';
import { holdFor } from './browser-waits.mjs';

// A file embedded in a note (`.MD pkms_multi_provider_ai_integration.md`) is a card: only its
// Open and Download buttons act on the file (files-shown-not-copied.md §3, 2026-11-03: before,
// its badge and name downloaded it). The rest, the badge and name too, is the note: a click
// there edits it and a press-and-drag moves it. The link's button used to fill the note's
// width, so a click an inch right of the name downloaded the file (2026-10-21).

// The least room beside the card that a click there can land in.
const MIN_BESIDE_GAP_PX = 8;
// A floating window is narrower: its click goes halfway into the gap after the name, which must be this wide.
const MIN_FLOATING_GAP_PX = 16;
const HALF = 0.5;
const DRAG_STEPS = 12;
const DRAG_STEP_MS = 16;
// Past the neighbor note's bottom edge, so the drop lands below it.
const DROP_BELOW_PX = 6;
// Short enough to leave room beside it in a floating window with any font: Linux's wider
// fonts left 15 px after 'pkms_multi_provider_ai_integration.md' (2026-10-28).
const SHORT_NAME = 'pkms_ai_notes.md';
// The long name is a line and a half of this, measured in the note's own font, so it wraps
// onto a second line that ends well short of the first with any font (a fixed name wrapped
// differently on Linux).
const LONG_NAME_UNIT = 'a_very_long_attachment_name_that_keeps_going_';
const LONG_NAME_LINES = 1.5;
const LONG_NAME_END = 'end.md';
// Escape first hides the reference card the caret shows inside `![[…]]` (editing goes on),
// then leaves editing (docs/ui/references.md, "The preview card"; 2026-10-29).
const ESCAPES_TO_LEAVE = 2;
const TYPED_BEFORE_OPEN = ' typedbeforeopen';

async function idle(page) {
  await waitForAppFinished(page);
}

// Top to bottom: the note holding the file, then a neighbor.
async function createNotes(page) {
  return page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const neighbor = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(neighbor.id, '<p>File link neighbor</p>', '');
    const host = await NotesAPI.createNote(null, '');
    return {hostId: host.id, neighborId: neighbor.id};
  });
}

// Attaches a Markdown file to the host the way a picked or dropped file is, then leaves edit mode.
// A name a line and a half long in the host note, measured with the file link's own styles.
async function longNameFor(page, hostId) {
  const characters = await page.$eval(`.note[data-note-id="${hostId}"] > .note-content`, (content, unit) => {
    const probe = document.createElement('span');
    probe.className = 'note-file-reference-title';
    probe.style.whiteSpace = 'nowrap';
    probe.textContent = unit;
    content.append(probe);
    const unitWidth = probe.getBoundingClientRect().width;
    probe.remove();
    return {lineWidth: content.getBoundingClientRect().width, characterWidth: unitWidth / unit.length};
  }, LONG_NAME_UNIT);
  const count = Math.round(LONG_NAME_LINES * characters.lineWidth / characters.characterWidth);
  return LONG_NAME_UNIT.repeat(Math.ceil(count / LONG_NAME_UNIT.length)).slice(0, count) + LONG_NAME_END;
}

async function attachFile(page, hostId, filename) {
  await page.click(`.note[data-note-id="${hostId}"] > .note-content`);
  await idle(page);
  await page.evaluate(async ({hostId, filename}) => {
    const {attachPickedFileToCurrentNote} = await import('/static/js/modules/mode-manager/services/file-reference-service.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    // Its own bytes: a file added again is the one already stored, under its first name.
    const file = new File([`# Notes\n\n${filename}\n`], filename, {type: 'text/markdown'});
    await CommandGate.run('test.attach_file', () => attachPickedFileToCurrentNote(file, hostId));
  }, {hostId, filename});
  await idle(page);
  await page.keyboard.press('Escape');
  await idle(page);
}

// The link's parts in the main list, measured from the rendered text: the badge, the
// name's first and last lines, and the note's content box.
async function linkGeometry(page, hostId) {
  await page.waitForSelector(`.note[data-note-id="${hostId}"] .note-file-reference-title`, {visible: true});
  return page.evaluate(hostId => {
    const note = document.querySelector(`.note[data-note-id="${hostId}"]`);
    const title = note.querySelector('.note-file-reference-title');
    const range = document.createRange();
    range.selectNodeContents(title);
    const lines = [...range.getClientRects()].filter(rect => rect.width > 0);
    const box = rect => ({left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom});
    return {
      badge: box(note.querySelector('.note-file-reference-badge').getBoundingClientRect()),
      open: box(note.querySelector('.note-file-open').getBoundingClientRect()),
      download: box(note.querySelector('.note-file-download').getBoundingClientRect()),
      firstLine: box(lines[0]),
      lastLine: box(lines[lines.length - 1]),
      lineCount: new Set(lines.map(rect => Math.round(rect.top))).size,
      content: box(note.querySelector(':scope > .note-content').getBoundingClientRect()),
    };
  }, hostId);
}

function centerOf(rect) {
  return {x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2};
}

// Halfway between the end of `line` (the card's last button, or a line of its name) and the
// note's right edge: a folded note leaves little room after Download.
function besideEndOf(line, content) {
  const gap = content.right - line.right;
  assert.ok(gap >= MIN_BESIDE_GAP_PX, `the note leaves room beside it: ${gap} px`);
  return {x: line.right + gap * HALF, y: (line.top + line.bottom) / 2};
}

function editState(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.isEditing ? mode.currentNoteId : null;
  });
}

// Counts the file downloads the page asks for while `act` runs.
async function downloadsDuring(page, act) {
  let count = 0;
  const onRequest = request => {
    if (/\/api2\/files\/[^/]+\/download/.test(request.url())) count += 1;
  };
  page.on('request', onRequest);
  try {
    await act();
    await idle(page);
  } finally {
    page.off('request', onRequest);
  }
  return count;
}

async function leaveEditing(page) {
  for (let press = 0; press < ESCAPES_TO_LEAVE && (await editState(page)) !== null; press += 1) {
    await page.keyboard.press('Escape');
    await idle(page);
  }
  assert.equal(await editState(page), null, 'Escape leaves editing');
}

function viewerIsOpen(page) {
  return page.evaluate(() => document.querySelector('.file-viewer-overlay') !== null);
}

async function closeViewer(page) {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.file-viewer-overlay') === null, {timeout: 10000});
  await idle(page);
}

async function clickDownloads(page, point, label) {
  assert.equal(await downloadsDuring(page, () => page.mouse.click(point.x, point.y)), 1, `${label}: downloads the file`);
  assert.equal(await editState(page), null, `${label}: does not edit the note`);
}

async function clickOpensViewer(page, point, label) {
  assert.equal(await downloadsDuring(page, () => page.mouse.click(point.x, point.y)), 0, `${label}: downloads nothing`);
  await page.waitForSelector('.file-viewer-overlay', {timeout: 10000});
  assert.equal(await editState(page), null, `${label}: does not edit the note`);
  await closeViewer(page);
}

async function clickEdits(page, hostId, point, label) {
  assert.equal(await downloadsDuring(page, () => page.mouse.click(point.x, point.y)), 0, `${label}: does not download`);
  assert.equal(await editState(page), hostId, `${label}: edits the note`);
  await leaveEditing(page);
}

async function nameAndBadgeCases(page, ids, where) {
  const geometry = await linkGeometry(page, ids.hostId);
  await clickOpensViewer(page, centerOf(geometry.open), `${where}, click on Open`);
  await clickDownloads(page, centerOf(geometry.download), `${where}, click on Download`);
  await clickEdits(page, ids.hostId, centerOf(geometry.firstLine), `${where}, click on the name`);
  await clickEdits(page, ids.hostId, centerOf(geometry.badge), `${where}, click on the badge`);
  await clickEdits(page, ids.hostId, besideEndOf(geometry.download, geometry.content), `${where}, click right of the card`);
}

async function dragBesideNameCase(page, ids) {
  const geometry = await linkGeometry(page, ids.hostId);
  const start = besideEndOf(geometry.download, geometry.content);
  const neighborBox = await (await page.$(`.note[data-note-id="${ids.neighborId}"]`)).boundingBox();
  const targetY = neighborBox.y + neighborBox.height + DROP_BELOW_PX;
  const downloads = await downloadsDuring(page, async () => {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let step = 1; step <= DRAG_STEPS; step += 1) {
      await page.mouse.move(start.x, start.y + (targetY - start.y) * step / DRAG_STEPS);
      await holdFor(DRAG_STEP_MS, 'a drag timed as a person moves the pointer, step by step');
    }
    await page.mouse.up();
  });
  assert.equal(downloads, 0, 'a drag that starts right of the name does not download');
  const order = await page.$$eval('#notes-container > .note[data-note-id]', notes => notes.map(note => note.dataset.noteId));
  assert.ok(order.indexOf(ids.neighborId) < order.indexOf(ids.hostId),
    `a drag that starts right of the name moves the note below its neighbor: ${JSON.stringify(order)}`);
  assert.equal(await editState(page), null, 'the drag does not edit the note');
}

async function wrappedNameCase(page, ids) {
  const geometry = await linkGeometry(page, ids.hostId);
  assert.ok(geometry.lineCount >= 2, `the long name wraps (${geometry.lineCount} lines)`);
  await clickEdits(page, ids.hostId, centerOf(geometry.lastLine), 'wrapped name, click on its last line');
  await clickOpensViewer(page, centerOf(geometry.open), 'wrapped name, click on Open');
}

// While its own note is edited, the reference is text and never downloads.
async function editingCase(page, ids) {
  const geometry = await linkGeometry(page, ids.hostId);
  const beside = besideEndOf(geometry.download, geometry.content);
  await page.mouse.click(beside.x, beside.y);
  await idle(page);
  assert.equal(await editState(page), ids.hostId, 'the host is being edited');
  const point = await page.$eval(`.note[data-note-id="${ids.hostId}"] > .note-content`, content => {
    const rect = content.getBoundingClientRect();
    return {x: rect.left + rect.width / 4, y: rect.top + rect.height / 2};
  });
  assert.equal(await downloadsDuring(page, () => page.mouse.click(point.x, point.y)), 0,
    'while its own note is edited, clicking the reference does not download');
  await leaveEditing(page);
}

// While another note is edited, the card's buttons still act: the edit is saved and left first,
// as before any dialog (the maintainer, 2026-11-23: "I click Open in this mode and nothing
// happens").
async function editingAnotherNoteCase(page, ids) {
  const neighborText = () => page.$eval(`.note[data-note-id="${ids.neighborId}"] > .note-content`, content => content.innerText);
  const editNeighbor = async () => {
    await page.click(`.note[data-note-id="${ids.neighborId}"] > .note-content`);
    await idle(page);
    assert.equal(await editState(page), ids.neighborId, 'the neighbor is being edited');
  };
  await editNeighbor();
  await page.keyboard.type(TYPED_BEFORE_OPEN);
  const open = centerOf((await linkGeometry(page, ids.hostId)).open);
  assert.equal(await downloadsDuring(page, () => page.mouse.click(open.x, open.y)), 0, 'Open while another note is edited: downloads nothing');
  await page.waitForSelector('.file-viewer-overlay', {timeout: 10000});
  await idle(page);
  assert.deepEqual([await editState(page), (await neighborText()).includes(TYPED_BEFORE_OPEN)], [null, true],
    'Open while another note is edited: the edit is saved and left, and the viewer shows');
  await closeViewer(page);
  await editNeighbor();
  const download = centerOf((await linkGeometry(page, ids.hostId)).download);
  assert.equal(await downloadsDuring(page, () => page.mouse.click(download.x, download.y)), 1, 'Download while another note is edited: downloads the file');
  await idle(page);
  assert.equal(await editState(page), null, 'Download while another note is edited: the edit is left');
}

// The same with the card in a child of the note being edited, as the maintainer met it: the
// child is drawn inside its parent.
async function editingItsParentCase(page, family) {
  const [parentId, childId] = await page.evaluate(ids => [...document.querySelectorAll('#notes-container > .note')]
    .map(note => note.dataset.noteId).filter(id => ids.includes(id)), [family.hostId, family.neighborId]);
  await attachFile(page, childId, SHORT_NAME);
  await page.evaluate(async ({parentId, childId}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.indentNote(childId, parentId);
  }, {parentId, childId});
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  assert.equal(await page.$(`.note[data-note-id="${parentId}"] .note[data-note-id="${childId}"]`) !== null, true, 'the card\'s note is a child');
  await page.click(`.note[data-note-id="${parentId}"] > .note-content`);
  await idle(page);
  assert.equal(await editState(page), parentId, 'the parent is being edited');
  const open = centerOf((await linkGeometry(page, childId)).open);
  await page.mouse.click(open.x, open.y);
  await page.waitForSelector('.file-viewer-overlay', {timeout: 10000});
  await idle(page);
  assert.equal(await editState(page), null, 'Open on a child while its parent is edited: the edit is left and the viewer shows');
  await closeViewer(page);
}

// Where the file card's parts are in the floating window's read-only drawing.
function floatingGeometry(page) {
  return page.$eval('.floating-note-window', (host, half) => {
    const title = host.shadowRoot.querySelector('.note-file-reference-title');
    const range = document.createRange();
    range.selectNodeContents(title);
    const line = [...range.getClientRects()].filter(rect => rect.width > 0)[0];
    const content = host.shadowRoot.querySelector('.note-content').getBoundingClientRect();
    const open = host.shadowRoot.querySelector('.note-file-open').getBoundingClientRect();
    const actionsEnd = host.shadowRoot.querySelector('.note-file-download').getBoundingClientRect();
    return {
      name: {x: (line.left + line.right) * half, y: (line.top + line.bottom) * half},
      open: {x: (open.left + open.right) * half, y: (open.top + open.bottom) * half},
      beside: {x: actionsEnd.right + (content.right - actionsEnd.right) * half, y: (actionsEnd.top + actionsEnd.bottom) * half},
      // In whole pixels: the card's own margin, which a window placed at a fraction of a pixel
      // measures a hair under.
      gap: Math.round(content.right - actionsEnd.right),
    };
  }, HALF);
}

// Whether `noteId` is being edited in the floating window.
function isEditedInWindow(page, noteId) {
  return page.evaluate(async id => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {isEditingInWindow} = await import('/static/js/modules/editing-surface.js');
    return mode.isEditing && mode.currentNoteId === id && isEditingInWindow();
  }, noteId);
}

// In a floating window the card acts as in the list: Open opens the viewer, and a click on the
// name or beside the card edits the note, there (since notes are edited in windows, 2026-11-22),
// downloading and opening nothing.
async function floatingWindowCase(page, ids) {
  await page.evaluate(async hostId => {
    const {openFloatingNote} = await import('/static/js/modules/mode-manager/services/floating-note-service.js');
    await openFloatingNote(hostId);
  }, ids.hostId);
  await page.waitForSelector('.floating-note-window');
  await idle(page);
  let geometry = await floatingGeometry(page);
  assert.ok(geometry.gap >= MIN_FLOATING_GAP_PX, `the floating window leaves room beside the card: ${JSON.stringify(geometry)}`);
  assert.equal(await downloadsDuring(page, () => page.mouse.click(geometry.open.x, geometry.open.y)), 0,
    'floating window, click on Open: downloads nothing');
  await page.waitForSelector('.file-viewer-overlay', {timeout: 10000});
  await closeViewer(page);
  for (const [spot, label] of [['name', 'on the name'], ['beside', 'right of the card']]) {
    geometry = await floatingGeometry(page);
    assert.equal(await downloadsDuring(page, () => page.mouse.click(geometry[spot].x, geometry[spot].y)), 0,
      `floating window, click ${label}: downloads nothing`);
    await idle(page);
    assert.equal(await viewerIsOpen(page), false, `floating window, click ${label}: opens nothing`);
    assert.equal(await isEditedInWindow(page, ids.hostId), true, `floating window, click ${label}: edits the note there`);
    // As in the list, a caret in the file's name may take a first Escape for itself.
    await leaveEditing(page);
  }
  await page.evaluate(async () => {
    const {closeAllFloatingNotes} = await import('/static/js/modules/mode-manager/services/floating-note-service.js');
    closeAllFloatingNotes();
  });
  await idle(page);
}

// Like the reported note: it has a child and is collapsed.
async function collapse(page, hostId) {
  await page.evaluate(async hostId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const child = await NotesAPI.createChild(hostId, '');
    await NotesAPI.saveNoteAtCurrentRevision(child.id, '<p>File link child</p>', '');
    await NotesAPI.collapseNote(hostId);
  }, hostId);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  assert.ok(await page.$eval(`.note[data-note-id="${hostId}"]`, note => note.classList.contains('collapsed')),
    'the host is collapsed');
}

// Convert to Note (files-shown-not-copied.md §6, checks 28 to 30). The card takes the pointer only
// on its buttons, so a right-click on its name reaches the note: the menu finds the card by its
// place (found 2026-11-30: there it had no Rename File…). Then the card alone in its note becomes
// the file's Markdown, and one Undo puts the card back.
async function convertToNoteCase(page, ids) {
  const state = () => page.$eval(`.note[data-note-id="${ids.hostId}"]`, note => ({
    cards: note.querySelectorAll('.note-file-reference-link').length,
    headings: [...note.querySelectorAll(':scope > .note-content :is(h1, h2)')].map(heading => heading.textContent),
    tags: note.dataset.noteTags.split(/\s+/).filter(tag => tag !== ''),
    isEditing: note.classList.contains('editing'),
  }));
  const before = await state();
  assert.deepEqual({cards: before.cards, isEditing: before.isEditing}, {cards: 1, isEditing: false}, 'the card shows, its note not edited');

  const name = centerOf((await linkGeometry(page, ids.hostId)).firstLine);
  await page.mouse.click(name.x, name.y, {button: 'right'});
  await page.waitForSelector('[role="menuitem"]', {visible: true});
  const labels = await page.$$eval('[role="menuitem"]', items => items.map(item => item.textContent.trim()));
  assert.deepEqual(labels.slice(0, 2), ['Rename File…', 'Convert to Note'], 'a right-click on the card\'s name offers the card\'s commands first');
  await page.evaluate(() => {
    [...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === 'Convert to Note').click();
  });
  await idle(page);
  await page.waitForFunction(id => document.querySelector(`.note[data-note-id="${id}"] .note-file-reference-link`) === null, {}, ids.hostId);
  const converted = await state();
  assert.deepEqual(
    {cards: converted.cards, headings: converted.headings, isEditing: converted.isEditing, isMarkdown: converted.tags.includes('@markdown')},
    {cards: 0, headings: ['Notes'], isEditing: false, isMarkdown: true},
    'the card alone in its note became the file\'s Markdown, drawn as Markdown',
  );
  assert.deepEqual(converted.tags.filter(tag => tag !== '@markdown'), before.tags, 'the note keeps its own tags');

  await page.keyboard.down('Meta');
  await page.keyboard.press('z');
  await page.keyboard.up('Meta');
  await idle(page);
  await page.waitForSelector(`.note[data-note-id="${ids.hostId}"] .note-file-reference-link`, {visible: true});
  assert.deepEqual(await state(), before, 'one Undo puts the card and the tags back');
}

// Every case runs, and their assertion failures are reported together.
async function runCases(page, cases) {
  const failures = [];
  for (const [label, run] of cases) {
    try {
      await run();
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push(`${label}: ${error.message}`);
      await page.keyboard.press('Escape');
      await idle(page);
    }
  }
  return failures;
}

export async function checkFileLinkClicks(page) {
  const short = await createNotes(page);
  const long = await createNotes(page);
  const family = await createNotes(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  await runThenCleanUp('file link clicks', async () => {
    await attachFile(page, short.hostId, SHORT_NAME);
    await attachFile(page, long.hostId, await longNameFor(page, long.hostId));
    const failures = await runCases(page, [
      ['expanded note', () => nameAndBadgeCases(page, short, 'expanded note')],
      ['wrapped name', () => wrappedNameCase(page, long)],
      ['editing', () => editingCase(page, short)],
      ['editing another note', () => editingAnotherNoteCase(page, short)],
      ['floating window', () => floatingWindowCase(page, short)],
      ['drag', () => dragBesideNameCase(page, short)],
      ['convert to note', () => convertToNoteCase(page, short)],
    ]);
    failures.push(...await runCases(page, [
      ['collapsed note', async () => {
        await collapse(page, short.hostId);
        await nameAndBadgeCases(page, short, 'collapsed note');
      }],
      ['editing its parent', () => editingItsParentCase(page, family)],
    ]));
    if (failures.length > 0) throw new assert.AssertionError({message: failures.join('\n')});
  }, async () => {
    await page.evaluate(async (ids, familyIds) => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of ids) await NotesAPI.deleteNote(id);
      // The family's child, if it became one, goes before its parent.
      const family = [...document.querySelectorAll('.note')].map(note => note.dataset.noteId).filter(id => familyIds.includes(id));
      for (const id of family.reverse()) await NotesAPI.deleteNote(id);
    }, [short.hostId, short.neighborId, long.hostId, long.neighborId], [family.hostId, family.neighborId]);
  });
}
