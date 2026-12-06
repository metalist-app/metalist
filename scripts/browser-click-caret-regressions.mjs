import assert from 'node:assert/strict';
import { waitForAppFinished } from './browser-app-idle.mjs';
import { COMMAND_KEY } from './browser-command-key.mjs';

// The caret after a click (docs/ui/interaction-principles.md, "Click into a
// note": the clicked spot stays under the pointer, caret there). One click
// opens a note for editing with the caret showing where the click was, so
// typing can start at once: in plain text, in rendered Markdown, from another
// note being edited, on the note's padding (the nearest spot in its text), in
// a collapsed note, and on a second click in the same note. Where nothing was
// clicked in the text (a pasted note, a robot press) the caret stays hidden.

// Clicks this far inside the note's corner land on its padding, not its text.
const PADDING_INSET_PX = 4;
// Clicks this far into a line land between its first letters.
const LINE_INSET_PX = 30;
const LINES = ['First line of the note', 'Second line', 'Third line'];
// Enough paragraphs that a collapsed note hides most of them.
const COLLAPSED_NOTE_PARAGRAPHS = 12;

async function idle(page) {
  await waitForAppFinished(page);
}

async function reloadApp(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
}

async function createNote(page, html, tags) {
  return page.evaluate(async ({html, tags}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const note = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(note.id, html, tags);
    return note.id;
  }, {html, tags});
}

async function deleteNotes(page, ids) {
  await page.evaluate(async ids => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    for (const id of ids) await NotesAPI.deleteNote(id);
  }, ids);
}

function plainNote(page) {
  return createNote(page, LINES.map(line => `<p>${line}</p>`).join(''), '');
}

// A point in the note: a padding corner, or LINE_INSET_PX into one of its lines.
function pointIn(page, noteId, spot) {
  return page.evaluate(({noteId, spot, padding, inset}) => {
    const note = document.querySelector(`.note[data-note-id="${noteId}"]`);
    note.scrollIntoView({block: 'center'});
    const box = note.getBoundingClientRect();
    if (spot === 'top-left padding') return {x: box.left + padding, y: box.top + padding};
    if (spot === 'bottom-right padding') return {x: box.right - padding, y: box.bottom - padding};
    const line = [...note.querySelectorAll(':scope > .note-content p, :scope > .note-content li')]
      .find(element => element.textContent.trim().startsWith(spot));
    const rect = line.getBoundingClientRect();
    const x = rect.left + inset;
    const y = rect.top + rect.height / 2;
    // The character boundary under the point, as the browser places a caret there.
    const caret = document.caretRangeFromPoint(x, y);
    return {x, y, line: line.textContent, offset: caret.startOffset};
  }, {noteId, spot, padding: PADDING_INSET_PX, inset: LINE_INSET_PX});
}

// The note's lines with X typed at the clicked point of the clicked line.
function withTypedX(lines, point) {
  return lines.map(line => {
    if (line !== point.line) return line;
    return `${line.slice(0, point.offset)}X${line.slice(point.offset)}`;
  });
}

async function clickAt(page, point) {
  await page.mouse.click(point.x, point.y);
  await waitForAppFinished(page);
  await idle(page);
}

// What the user sees of the caret in the note being edited.
function caretState(page, noteId) {
  return page.evaluate(async noteId => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const content = document.querySelector(`.note[data-note-id="${noteId}"] > .note-content`);
    const selection = window.getSelection();
    let line = '';
    if (selection.rangeCount > 0 && content.contains(selection.anchorNode)) {
      let node = selection.getRangeAt(0).startContainer;
      if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
      line = node.closest('div, p, li').textContent;
    }
    return {
      editing: mode.isEditing && mode.currentNoteId === noteId,
      shown: !mode.isCaretHidden && !content.classList.contains('caret-hidden') && getComputedStyle(content).caretColor !== 'rgba(0, 0, 0, 0)',
      focused: document.activeElement === content,
      collapsedSelection: selection.rangeCount > 0 && selection.isCollapsed,
      line,
    };
  }, noteId);
}

function noteLines(page, noteId) {
  return page.evaluate(id => [...document.querySelectorAll(`.note[data-note-id="${id}"] > .note-content > *`)]
    .map(element => element.textContent), noteId);
}

async function assertCaretShown(page, noteId, label) {
  const state = await caretState(page, noteId);
  assert.deepEqual([state.editing, state.shown, state.focused, state.collapsedSelection], [true, true, true, true],
    `${label}: one click opens the note with the caret showing (${JSON.stringify(state)})`);
  return state;
}

// Typing goes where the caret showed.
async function assertTypingLands(page, noteId, expectedLines, label) {
  await page.keyboard.type('X');
  await waitForAppFinished(page);
  assert.deepEqual(await noteLines(page, noteId), expectedLines, `${label}: typing lands at the caret`);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await idle(page);
}

// C1: a click in the text of a note not being edited.
async function plainTextCase(page) {
  const label = 'click in the text';
  const noteId = await plainNote(page);
  await reloadApp(page);
  const point = await pointIn(page, noteId, 'Second line');
  await clickAt(page, point);
  assert.equal((await assertCaretShown(page, noteId, label)).line, 'Second line', `${label}: the caret is on the clicked line`);
  await assertTypingLands(page, noteId, withTypedX(LINES, point), label);
  await deleteNotes(page, [noteId]);
}

// C2: a click in rendered Markdown: the caret on the clicked item's source line.
async function markdownCase(page) {
  const label = 'click in rendered Markdown';
  const source = ['# Heading', '', 'A paragraph of Markdown text', '', '- A short list item', '- Another list item'];
  const noteId = await createNote(page, source.map(line => `<div>${line}</div>`).join(''), '@markdown');
  await reloadApp(page);
  await clickAt(page, await pointIn(page, noteId, 'Another list item'));
  await assertCaretShown(page, noteId, label);
  // The source shows as text lines: typing goes into the clicked item's line.
  await page.keyboard.type('X');
  await waitForAppFinished(page);
  const typedLine = await page.evaluate(id => document.querySelector(`.note[data-note-id="${id}"] > .note-content`).innerText
    .split('\n').find(line => line.includes('X')), noteId);
  assert.equal(typedLine.replace('X', ''), '- Another list item', `${label}: typing lands in the clicked item's source line, got "${typedLine}"`);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await idle(page);
  await deleteNotes(page, [noteId]);
}

// A click on a short list item (too little text around it to match the
// source on its own: the rendering drops the "- "): the caret still goes to
// that item's source line, at the clicked spot.
async function markdownShortItemCase(page) {
  const label = 'click on a short Markdown list item';
  const source = ['# Heading', '', 'A paragraph of Markdown text', '', '- item one', '- item two'];
  const noteId = await createNote(page, source.map(line => `<div>${line}</div>`).join(''), '@markdown');
  await reloadApp(page);
  const point = await pointIn(page, noteId, 'item two');
  await clickAt(page, point);
  await assertCaretShown(page, noteId, label);
  await page.keyboard.type('X');
  await waitForAppFinished(page);
  const typed = await page.evaluate(id => document.querySelector(`.note[data-note-id="${id}"] > .note-content`).innerText
    .split('\n').filter(line => line.includes('X')), noteId);
  const expected = `- ${point.line.slice(0, point.offset)}X${point.line.slice(point.offset)}`;
  assert.deepEqual(typed, [expected], `${label}: typing lands at the clicked spot of the clicked item`);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await idle(page);
  await deleteNotes(page, [noteId]);
}

// C3: a click into another note while one is being edited.
async function switchNotesCase(page) {
  const label = 'click from another note being edited';
  const firstId = await createNote(page, '<p>The note being edited</p>', '');
  const noteId = await plainNote(page);
  await reloadApp(page);
  await clickAt(page, await pointIn(page, firstId, 'The note being edited'));
  const point = await pointIn(page, noteId, 'Third line');
  await clickAt(page, point);
  assert.equal((await assertCaretShown(page, noteId, label)).line, 'Third line', `${label}: the caret is on the clicked line`);
  await assertTypingLands(page, noteId, withTypedX(LINES, point), label);
  await deleteNotes(page, [firstId, noteId]);
}

// C4: a click on the note's padding: the caret at the nearest spot in its text.
async function paddingCase(page, spot, expectedLines) {
  const label = `click on the ${spot}`;
  const noteId = await plainNote(page);
  await reloadApp(page);
  await clickAt(page, await pointIn(page, noteId, spot));
  await assertCaretShown(page, noteId, label);
  await assertTypingLands(page, noteId, expectedLines, label);
  await deleteNotes(page, [noteId]);
}

// B1-B6: a click on a border beside a line puts the caret at the nearest spot
// of that line: its start on the left, its end on the right; above the text,
// at its first line, below it, at its last. In Markdown, too, where the
// rendering drops the source's markers ("- ", "# ").
const MARKDOWN_SOURCE = ['# Heading', '', 'A paragraph of Markdown text', '', '- A short list item', '- Another list item', '', 'Last paragraph here'];

function borderPoint(page, noteId, side, beside) {
  return page.evaluate(({noteId, side, beside, padding, inset}) => {
    const note = document.querySelector(`.note[data-note-id="${noteId}"]`);
    note.scrollIntoView({block: 'center'});
    const box = note.getBoundingClientRect();
    const line = [...note.querySelectorAll(':scope > .note-content :is(p, li)')]
      .find(element => element.textContent.trim().startsWith(beside));
    const rect = line.getBoundingClientRect();
    const middle = rect.top + rect.height / 2;
    if (side === 'left') return {x: box.left + padding, y: middle};
    if (side === 'right') return {x: box.right - padding, y: middle};
    if (side === 'top') return {x: rect.left + inset, y: box.top + padding};
    return {x: rect.left + inset, y: box.bottom - padding};
  }, {noteId, side, beside, padding: PADDING_INSET_PX, inset: LINE_INSET_PX});
}

async function borderCase(page, {markdown, side, beside, expected}) {
  const label = `${markdown ? 'Markdown' : 'plain'} note, ${side} border beside "${beside}"`;
  let noteId;
  if (markdown) noteId = await createNote(page, MARKDOWN_SOURCE.map(line => `<div>${line}</div>`).join(''), '@markdown');
  else noteId = await plainNote(page);
  await reloadApp(page);
  await clickAt(page, await borderPoint(page, noteId, side, beside));
  await assertCaretShown(page, noteId, label);
  await page.keyboard.type('X');
  await waitForAppFinished(page);
  const typed = await page.evaluate(id => document.querySelector(`.note[data-note-id="${id}"] > .note-content`).innerText
    .split('\n').filter(line => line.includes('X')), noteId);
  assert.deepEqual(typed, [expected], `${label}: typing lands at the nearest spot`);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await idle(page);
  await deleteNotes(page, [noteId]);
}

// C5: a second click in the note being edited moves the caret there.
async function secondClickCase(page) {
  const label = 'second click in the same note';
  const noteId = await plainNote(page);
  await reloadApp(page);
  await clickAt(page, await pointIn(page, noteId, 'First line'));
  const point = await pointIn(page, noteId, 'Third line');
  await clickAt(page, point);
  assert.equal((await assertCaretShown(page, noteId, label)).line, 'Third line', `${label}: the caret moves to the clicked line`);
  await assertTypingLands(page, noteId, withTypedX(LINES, point), label);
  await deleteNotes(page, [noteId]);
}

// E1-E4: the edge of the note being edited (agreed with the maintainer 2026-12-05: a press a pixel
// or two too far left, on the note's own edge, left the caret where it was). Its text box reaches
// over the note's left padding and border with padding (main.css), so a press there is the
// browser's own press in the text. Checked with both shapes typed lines take: Firefox wraps each
// line in a div, Chrome leaves the first one bare.
const TYPED_SHAPES = [['Firefox', '<div>abc</div><div>def</div><div>ghi</div>'], ['Chrome', 'abc<div>def</div><div>ghi</div>']];
// Presses this far inside the note's left border (it is 1px, the note's padding 4px).
const EDGE_INSETS_PX = [1, 4];
// A hand wanders this far off the line while dragging.
const WANDER_PX = 5;

function typedLineBox(page, noteId, text) {
  return page.evaluate(({noteId, text}) => {
    const note = document.querySelector(`.note[data-note-id="${noteId}"]`);
    const walker = document.createTreeWalker(note.querySelector(':scope > .note-content'), NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node.data !== text) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      return {left: box.left, right: box.right, y: box.top + box.height / 2, border: note.getBoundingClientRect().left};
    }
    throw new Error(`No line ${text}`);
  }, {noteId, text});
}

// The selection in the note's text: what it holds and where its moving end is, as the number of
// characters before it (0: the start of "abc").
function textSelection(page, noteId) {
  return page.evaluate(id => {
    const content = document.querySelector(`.note[data-note-id="${id}"] > .note-content`);
    const selection = window.getSelection();
    const before = document.createRange();
    before.setStart(content, 0);
    before.setEnd(selection.focusNode, selection.focusOffset);
    return {text: selection.toString(), place: before.toString().length};
  }, noteId);
}

async function createChildNote(page, parentId, html) {
  return page.evaluate(async ({parentId, html}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const note = await NotesAPI.createChild(parentId, '');
    await NotesAPI.saveNoteAtCurrentRevision(note.id, html, '');
    return note.id;
  }, {parentId, html});
}

async function editingTypedNote(page, html) {
  const noteId = await createNote(page, html, '');
  await openTypedNote(page, noteId);
  return noteId;
}

async function openTypedNote(page, noteId) {
  await reloadApp(page);
  await page.evaluate(id => document.querySelector(`.note[data-note-id="${id}"]`).scrollIntoView({block: 'center'}), noteId);
  const viewed = await typedLineBox(page, noteId, 'abc');
  await clickAt(page, {x: viewed.left + 2, y: viewed.y});
  const edited = await typedLineBox(page, noteId, 'abc');
  assert.equal(edited.left, viewed.left, 'editing: the text does not move when the note is edited');
}

// A child note: the note above it is not edited, and its text must not make the child's unselectable
// (2026-12-06: Firefox then placed every press in the blank strip after the child's last line).
async function childNoteCase(page) {
  const parentId = await createNote(page, 'parent', '');
  const childId = await createChildNote(page, parentId, TYPED_SHAPES[0][1]);
  await openTypedNote(page, childId);
  await beforeLetterCases(page, childId, 'child note, Firefox');
  await deleteNotes(page, [childId, parentId]);
}

async function caretAfterGhi(page, noteId) {
  const ghi = await typedLineBox(page, noteId, 'ghi');
  await clickAt(page, {x: ghi.right + 1, y: ghi.y});
}

// Presses this far left of a line's first letter, in the blank strip before the text (as traced in
// a user's Firefox 161, 2026-12-06: there the press hit the text box itself, and Firefox put the
// caret after the last line).
const BEFORE_LETTER_PX = [1, 4, 7, 12];

// Where the caret is: the text it sits in and its place there; a caret on the note's text box
// itself (between lines, not in one) names the box.
function caretSpot(page) {
  return page.evaluate(() => {
    const selection = window.getSelection();
    const node = selection.focusNode;
    const text = node.nodeType === Node.TEXT_NODE ? node.data : `<${node.className}>`;
    return {text, offset: selection.focusOffset, isCollapsed: selection.isCollapsed};
  });
}

async function beforeLetterCases(page, noteId, shape) {
  for (const line of ['abc', 'def', 'ghi']) {
    for (const gap of BEFORE_LETTER_PX) {
      const label = `editing, ${shape} lines: ${gap}px left of "${line}"`;
      await caretAfterGhi(page, noteId);
      const box = await typedLineBox(page, noteId, line);
      await clickAt(page, {x: box.left - gap, y: box.y});
      assert.deepEqual(await caretSpot(page), {text: line, offset: 0, isCollapsed: true}, `${label}, click: the caret is at |${line}`);
      await page.mouse.move(box.left - gap, box.y);
      await page.mouse.down();
      await page.mouse.move(box.right + 1, box.y, {steps: 10});
      await page.mouse.up();
      await idle(page);
      assert.equal((await textSelection(page, noteId)).text, line, `${label}, drag right: the line is selected`);
    }
  }
}

async function editingEdgeCases(page) {
  for (const [shape, html] of TYPED_SHAPES) {
    const noteId = await editingTypedNote(page, html);
    await beforeLetterCases(page, noteId, shape);
    // E1: a click inside the border, left of "abc", the caret after "ghi": the caret goes to |abc.
    for (const inset of EDGE_INSETS_PX) {
      const label = `editing, ${shape} lines: click ${inset}px inside the border left of "abc"`;
      await caretAfterGhi(page, noteId);
      const abc = await typedLineBox(page, noteId, 'abc');
      await clickAt(page, {x: abc.border + inset, y: abc.y});
      assert.deepEqual(await textSelection(page, noteId), {text: '', place: 0}, `${label}: the caret is at |abc`);
    }
    // E2: a drag left from the end of a line, let go inside the border a little low: the whole line.
    for (const [line, place] of [['abc', 0], ['def', 3]]) {
      for (const inset of EDGE_INSETS_PX) {
        const label = `editing, ${shape} lines: drag left from ${line}| to ${inset}px inside the border`;
        await caretAfterGhi(page, noteId);
        await idle(page);
        const box = await typedLineBox(page, noteId, line);
        await page.mouse.move(box.right + 1, box.y);
        await page.mouse.down();
        await page.mouse.move(box.border + inset, box.y + WANDER_PX, {steps: 10});
        await page.mouse.up();
        await idle(page);
        assert.deepEqual(await textSelection(page, noteId), {text: line, place}, `${label}: the line is selected`);
      }
    }
    // E3: a drag from inside the border down across the lines selects from |def.
    const label = `editing, ${shape} lines: drag from inside the border beside "def" to the end of "ghi"`;
    await caretAfterGhi(page, noteId);
    const def = await typedLineBox(page, noteId, 'def');
    const ghi = await typedLineBox(page, noteId, 'ghi');
    await page.mouse.move(def.border + EDGE_INSETS_PX[0], def.y);
    await page.mouse.down();
    await page.mouse.move(ghi.right + 4, ghi.y, {steps: 10});
    await page.mouse.up();
    await idle(page);
    assert.equal((await textSelection(page, noteId)).text, 'def\nghi', `${label}: "def" and "ghi" are selected`);
    // E4: a click just outside the border still leaves the note.
    const abc = await typedLineBox(page, noteId, 'abc');
    await clickAt(page, {x: abc.border - 6, y: def.y});
    assert.equal((await caretState(page, noteId)).editing, false, `editing, ${shape} lines: a click outside the border leaves the note`);
    await deleteNotes(page, [noteId]);
  }
}

// C6: a pasted note is selected with no caret: nothing was clicked in it.
async function pastedNoteCase(page) {
  const label = 'a note pasted with ⌘V';
  const sourceId = await createNote(page, '<p>The copied note</p>', '');
  await reloadApp(page);
  await clickAt(page, await pointIn(page, sourceId, 'The copied note'));
  for (const key of ['c', 'v']) {
    // ⌘V also runs the browser's paste, as a real one does: MetaList decides
    // from what is pasted.
    let options = {};
    if (key === 'v') options = {commands: ['paste']};
    await page.keyboard.down(COMMAND_KEY);
    await page.keyboard.press(key, options);
    await page.keyboard.up(COMMAND_KEY);
    await waitForAppFinished(page);
    await idle(page);
  }
  const pasted = await page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return {id: mode.currentNoteId, hidden: mode.isCaretHidden};
  });
  assert.notEqual(pasted.id, sourceId, `${label}: the pasted copy is selected`);
  assert.equal(pasted.hidden, true, `${label}: the caret stays hidden`);
  await page.keyboard.press('Escape');
  await idle(page);
  await deleteNotes(page, [pasted.id, sourceId]);
}

// C7a: a click in a collapsed note opens it with the caret where the click was.
async function collapsedNoteCase(page) {
  const label = 'click in a collapsed note';
  const lines = Array.from({length: COLLAPSED_NOTE_PARAGRAPHS}, (_, index) => `Collapsed paragraph ${index + 1}`);
  const noteId = await createNote(page, lines.map(line => `<p>${line}</p>`).join(''), '');
  await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.collapseNote(id);
  }, noteId);
  await reloadApp(page);
  assert(await page.evaluate(id => document.querySelector(`.note[data-note-id="${id}"]`).classList.contains('collapsed'), noteId),
    `${label}: the note starts collapsed`);
  const point = await pointIn(page, noteId, 'Collapsed paragraph 1');
  await clickAt(page, point);
  assert.equal((await assertCaretShown(page, noteId, label)).line, 'Collapsed paragraph 1', `${label}: the caret is on the clicked line`);
  await assertTypingLands(page, noteId, withTypedX(lines, point), label);
  await deleteNotes(page, [noteId]);
}

// C7b: pressing a note's robot opens it with the caret hidden: no spot in its
// text was clicked.
async function robotCase(page) {
  const label = 'pressing the robot';
  const noteId = await createNote(page, '<p>A note with proposals</p>', '');
  await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.addTagProposals(id, {[id]: ['travel']});
  }, noteId);
  await reloadApp(page);
  const robot = await page.$(`.note[data-note-id="${noteId}"] .note-proposal-indicator`);
  assert.notEqual(robot, null, `${label}: the note shows its robot`);
  await robot.click();
  await waitForAppFinished(page);
  await idle(page);
  const state = await page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return {id: mode.currentNoteId, hidden: mode.isCaretHidden};
  });
  assert.deepEqual(state, {id: noteId, hidden: true}, `${label}: the note opens with the caret hidden`);
  await page.keyboard.press('Escape');
  await idle(page);
  await deleteNotes(page, [noteId]);
}

// L1-L6: clicks around note references. The rendering shows the referenced
// note (its first line, or the whole note embedded) where the source has
// [[UUID]] or ![[UUID]]; the caret still goes exactly where the click was,
// however short the text after the reference, and a click on an embedded note
// puts the caret at the start of its ![[UUID]] source.

// Notes for a case: the host's lines, with REF:name standing for a reference
// line to the named note ([[ ]], ![[ ]] or [[ |the plan]] as `mode` says), inline in a line too.
async function createReferenceFixture(page, {lines, referenced, mode}) {
  return page.evaluate(async ({lines, referenced, mode}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const ids = {};
    for (const name of referenced) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>${name} content</p>`, '');
      ids[name] = note.id;
    }
    const tokens = {
      link: name => `[[${ids[name]}]]`,
      embed: name => `![[${ids[name]}]]`,
      // Link text (docs/ui/references.md, "Link text"): the rendering shows "the plan".
      'link-text': name => `[[${ids[name]}|the plan]]`,
    };
    const token = tokens[mode];
    const source = lines.map(line => line.replace(/REF:(\w+)/g, (_, name) => token(name)));
    const host = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(host.id, source.map(line => `<div>${line}</div>`).join(''), '');
    return {host: host.id, ids, source};
  }, {lines, referenced, mode});
}

// A point before character `index` of the `occurrence`-th text node outside any
// reference that starts with `text` (so in the host's own text, not the
// referenced note's).
function hostTextPoint(page, noteId, text, occurrence, index) {
  return page.evaluate(({noteId, text, occurrence, index}) => {
    const content = document.querySelector(`.note[data-note-id="${noteId}"] > .note-content`);
    content.closest('.note').scrollIntoView({block: 'center'});
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node.parentElement.closest('.note-reference-block') !== null) continue;
      if (!node.textContent.trimStart().startsWith(text)) continue;
      if (seen < occurrence) { seen += 1; continue; }
      const start = node.textContent.indexOf(text) + index;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + 1);
      const rect = range.getBoundingClientRect();
      return {x: rect.left + 1, y: rect.top + rect.height / 2};
    }
    throw new Error(`no host text "${text}"`);
  }, {noteId, text, occurrence, index});
}

// The source lines (one per block element), as typing left them.
function sourceLines(page, noteId) {
  return page.evaluate(id => [...document.querySelectorAll(`.note[data-note-id="${id}"] > .note-content > *`)]
    .map(element => element.textContent.replaceAll(' ', ' ')), noteId);
}

async function referenceClickCase(page, {label, lines, referenced, mode, click, expected}) {
  const fixture = await createReferenceFixture(page, {lines, referenced, mode});
  await reloadApp(page);
  await clickAt(page, await click(fixture.host));
  await assertCaretShown(page, fixture.host, label);
  await page.keyboard.type('X');
  await waitForAppFinished(page);
  assert.deepEqual(await sourceLines(page, fixture.host), expected(fixture.source),
    `${label}: typing lands exactly where the click was`);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await idle(page);
  await deleteNotes(page, [fixture.host, ...Object.values(fixture.ids)]);
}

// The source with X typed in the (last) line reading `line`, after its first
// `after` characters.
function typedAt(line, after) {
  return source => {
    const typed = [...source];
    const index = typed.lastIndexOf(line);
    typed[index] = `${line.slice(0, after)}X${line.slice(after)}`;
    return typed;
  };
}

async function referenceCases(page) {
  for (const mode of ['link', 'embed', 'link-text']) {
    const own = ['foo', 'REF:baz', 'bar'];
    await referenceClickCase(page, {label: `L1 ${mode}: "bar" after the reference`, lines: own, referenced: ['baz'], mode,
      click: host => hostTextPoint(page, host, 'bar', 0, 'ba'.length), expected: typedAt('bar', 'ba'.length)});
    await referenceClickCase(page, {label: `L1 ${mode}: the start of "bar"`, lines: own, referenced: ['baz'], mode,
      click: host => hostTextPoint(page, host, 'bar', 0, 0), expected: typedAt('bar', 0)});
    await referenceClickCase(page, {label: `L2 ${mode}: "foo" before the reference`, lines: own, referenced: ['baz'], mode,
      click: host => hostTextPoint(page, host, 'foo', 0, 'fo'.length), expected: typedAt('foo', 'fo'.length)});
    await referenceClickCase(page, {label: `L4 ${mode}: after the second of two references`,
      lines: ['foo', 'REF:baz', 'mid', 'REF:qux', 'bar'], referenced: ['baz', 'qux'], mode,
      click: host => hostTextPoint(page, host, 'bar', 0, 'b'.length), expected: typedAt('bar', 'b'.length)});
    await referenceClickCase(page, {label: `L5 ${mode}: after the second reference to the same note`,
      lines: ['foo', 'REF:baz', 'mid', 'REF:baz', 'bar'], referenced: ['baz'], mode,
      click: host => hostTextPoint(page, host, 'bar', 0, 'ba'.length), expected: typedAt('bar', 'ba'.length)});
    await referenceClickCase(page, {label: `L5 ${mode}: after the first reference to the same note`,
      lines: ['foo', 'REF:baz', 'mid', 'REF:baz', 'bar'], referenced: ['baz'], mode,
      click: host => hostTextPoint(page, host, 'mid', 0, 'mi'.length), expected: typedAt('mid', 'mi'.length)});
    await referenceClickCase(page, {label: `L6 ${mode}: after a reference written inline`,
      lines: ['see REF:baz here'], referenced: ['baz'], mode,
      click: host => hostTextPoint(page, host, 'here', 0, 'he'.length),
      expected: source => [source[0].replace(' here', ' heXre')]});
  }
  // L3: a click on the embedded note itself (a note that is only the
  // ![[UUID]] reference embeds it; a lone [[UUID]] is a link): the start of
  // its ![[UUID]] source.
  await referenceClickCase(page, {label: 'L3: on the embedded note', lines: ['REF:baz'], referenced: ['baz'], mode: 'embed',
    click: host => page.evaluate(id => {
      const embed = document.querySelector(`.note[data-note-id="${id}"] .note-reference-block .note-reference-content`);
      const text = [...embed.querySelectorAll('*')].find(element => element.children.length === 0 && element.textContent.includes('baz content'));
      const rect = text.getBoundingClientRect();
      return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
    }, host),
    expected: source => [`X${source[0]}`]});
}

export async function checkClickCaret(page) {
  await reloadApp(page);
  await plainTextCase(page);
  await markdownCase(page);
  await markdownShortItemCase(page);
  await switchNotesCase(page);
  await paddingCase(page, 'top-left padding', ['XFirst line of the note', 'Second line', 'Third line']);
  await paddingCase(page, 'bottom-right padding', ['First line of the note', 'Second line', 'Third lineX']);
  await secondClickCase(page);
  for (const [side, expected] of [['left', '- XA short list item'], ['right', '- A short list itemX'],
    ['top', '# XHeading'], ['bottom', 'Last paragraph hereX']]) {
    await borderCase(page, {markdown: true, side, beside: 'A short list item', expected});
  }
  for (const [side, expected] of [['left', 'XSecond line'], ['right', 'Second lineX'],
    ['top', 'XFirst line of the note'], ['bottom', 'Third lineX']]) {
    await borderCase(page, {markdown: false, side, beside: 'Second line', expected});
  }
  await pastedNoteCase(page);
  await collapsedNoteCase(page);
  await robotCase(page);
  await referenceCases(page);
  await childNoteCase(page);
  await editingEdgeCases(page);
  await reloadApp(page);
}
