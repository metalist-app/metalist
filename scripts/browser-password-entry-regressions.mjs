import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';
import { leaveEditorIfOpen } from './browser-leave-editor.mjs';
import {
  editedNoteId, holdNextChanges, releaseChanges, requestsOf, untilChangesHeld,
} from './browser-note-requests.mjs';

// A password going into a note is never readable on screen, for anyone looking over the person's
// shoulder (the maintainer, 2026-12-25; docs/ui/content-formatting.md, "A password in a note's
// text"). Every frame the page draws is read from before a password goes in until it is stored:
// A. nothing edited, Insert Password: a new top note, shown as dots, never opened, one request.
// A2. nothing edited, a password copied from the generator pasted: the same.
// B. an empty note open, Insert Password: the note is @password, saved and closed.
// C. a note with text open, Insert Password (palette, and the note menu's Insert): a region where
//    the caret (or the right-click) is, saved and closed.
// D, E. the same for a pasted password, every character kept, whatever brackets it holds; over an
//    old password inside its brackets only the password changes; a password note stays one.
// F. a note edited in a floating window: the same, the window staying open.
// G. while the save is out, and after one that failed, the password is covered.
// H. where the note would show it (inside [@LaTeX]'s brackets), nothing is typed, and it says so.
// I. with the list loaded from far down, the new note is still shown, at the top.
// J. in a search that leaves the new note out, a message says it was added.
// K. while disconnected, nothing is typed in the open note.
// L. the generator's Fit most sites' rules: ticked at first, and Insert Password follows it (A);
//    unticking it makes a password from the whole set at once, and is remembered.

const WINDOW = {width: 1100, height: 800};
const PASSWORD_LENGTH = 16;
// So much of a password in a row, readable in any one frame, is a glimpse of it.
const GLIMPSE_CHARACTERS = 4;
const DOTS = '••••••••';
const PLAIN = 'zQ7!kV2#pX9$mT4@';
// Every bracket MetaList wraps a region in, and what HTML would read as markup.
const BRACKETS = 'a}<b>&amp;"\'))[[x{{';
const COVER = 'metalist-password-cover';
const SITE_SYMBOLS = '!@#$';
const FITS_SITES = /^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[!@#$])[A-Za-z0-9!@#$]{16}$/;
// More top-level notes than a list keeps loaded (ROOT_BAND_MARGIN in snapshot.py).
const LONG_LIST_NOTES = 120;
const LONG_LIST_TAG = 'passwordentrylonglist';

const contentOf = id => `.note[data-note-id="${id}"] > .note-content`;

async function idle(page) {
  await waitForAppFinished(page);
}

async function makeNotes(page) {
  return page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const make = async (html, tags) => {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, html, tags);
      return note.id;
    };
    return {
      formula: await make('<div>Energy [E = mc^2] is</div>', '[@LaTeX]'),
      window: await make('<div>Hotel wifi</div>', ''),
      failing: await make('<div>Bank</div>', ''),
      offline: await make('<div>Offline</div>', ''),
      held: await make('<div>Library</div>', ''),
      old: await make('<div>Router ((oldsecret)) in the hall</div>', '((@password))'),
      whole: await make('<div>oldpassword</div>', '@password'),
      pasted: await make('<div>Mail account</div><div>second line</div>', 'mail'),
      menu: await make('<div>Garage door</div>', ''),
      palette: await make('<div>Login for the bank</div>', 'bank'),
      emptyPaste: await make('', ''),
      emptyInsert: await make('', ''),
    };
  });
}

// Reads what a person can read in each frame: the text of the page and of its floating windows,
// with the covered characters taken out. Kept only when it changes.
async function watchFrames(page) {
  await page.evaluate(cover => {
    const readable = () => {
      const covered = CSS.highlights.has(cover) ? [...CSS.highlights.get(cover)] : [];
      const roots = [document.body, ...[...document.querySelectorAll('.floating-note-window')].map(host => host.shadowRoot).filter(root => root !== null)];
      const parts = [];
      for (const root of roots) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          if (['SCRIPT', 'STYLE'].includes(node.parentElement?.tagName)) continue;
          let text = node.data;
          for (const range of covered) {
            if (!range.intersectsNode(node)) continue;
            const start = node === range.startContainer ? range.startOffset : 0;
            const end = node === range.endContainer ? range.endOffset : node.data.length;
            text = `${text.slice(0, start)}${' '.repeat(end - start)}${text.slice(end)}`;
          }
          parts.push(text);
        }
      }
      for (const input of document.querySelectorAll('input, textarea')) parts.push(input.value);
      return parts.join('\n');
    };
    const watch = {frames: [], isOn: true};
    window.__passwordFrames = watch;
    const each = () => {
      if (!watch.isOn) return;
      const text = readable();
      if (watch.frames.at(-1) !== text) watch.frames.push(text);
      requestAnimationFrame(each);
    };
    each();
  }, COVER);
}

async function framesWatched(page) {
  return page.evaluate(() => new Promise(resolve => {
    // One frame more, so the last state is among them.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      window.__passwordFrames.isOn = false;
      resolve(window.__passwordFrames.frames);
    }));
  }));
}

function glimpsed(frames, password) {
  for (const frame of frames) {
    for (let start = 0; start + GLIMPSE_CHARACTERS <= password.length; start += 1) {
      const part = password.slice(start, start + GLIMPSE_CHARACTERS);
      if (frame.includes(part)) return part;
    }
  }
  return null;
}

// What a note shows and holds once closed.
function noteState(page, id) {
  return page.evaluate(id => {
    const note = document.querySelector(`#notes-container .note[data-note-id="${id}"]`);
    const content = note.querySelector(':scope > .note-content');
    return {
      isEditing: note.classList.contains('editing'),
      // A region is a box of its own: the breaks around it are not the note's.
      shown: content.innerText.replace(/\s+/g, ' ').trim(),
      passwords: [...content.querySelectorAll('[data-copy-value]')].map(element => element.dataset.copyValue),
    };
  }, id);
}

// The tags the server has for a note, as its row carries them.
function tagsOf(page, id) {
  return page.$eval(`#notes-container .note[data-note-id="${id}"]`, note => note.dataset.noteTags);
}

function topNoteIds(page) {
  return page.evaluate(() => [...document.querySelectorAll('#notes-container > .note')].map(note => note.dataset.noteId));
}

async function copyFromGenerator(page, password) {
  await page.evaluate(async password => {
    const {rememberGeneratedPasswordCopy} = await import('/static/js/modules/mode-manager/services/password-clipboard-service.js');
    rememberGeneratedPasswordCopy(password);
  }, password);
}

// ⌘V: the paste event the browser gives, at the focus.
async function pressPaste(page, text) {
  await page.evaluate(text => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    // Firefox drops clipboardData given to the constructor: set it on the event.
    document.activeElement.dispatchEvent(Object.defineProperty(new ClipboardEvent('paste', {bubbles: true, cancelable: true}), 'clipboardData', {value: data}));
  }, text);
}

async function insertPassword(page) {
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.insertFormat('password');
  });
}

async function openNote(page, id) {
  await page.evaluate(selector => document.querySelector(selector).scrollIntoView({block: 'center'}), contentOf(id));
  await idle(page);
  await page.click(contentOf(id));
  await idle(page);
  await page.waitForSelector(`.note.editing[data-note-id="${id}"]`);
}

// Selects `needle` in the edited note; `isCaret`: the caret after it instead.
async function select(page, needle, isCaret) {
  await page.evaluate(({needle, isCaret}) => {
    const content = document.querySelector('.note.editing > .note-content');
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
      const start = text.data.indexOf(needle);
      if (start === -1) continue;
      const range = document.createRange();
      range.setStart(text, isCaret ? start + needle.length : start);
      range.setEnd(text, start + needle.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return;
    }
    throw new Error(`no text ${needle}`);
  }, {needle, isCaret});
}

// Which password went in: the pasted one, or the new one the closed note gives.
const pasted = password => () => password;
const newOne = state => state.passwords.at(-1);

// Runs `act` with every frame read; `passwordOf` tells which password went in.
async function neverGlimpsed(page, id, passwordOf, act, what) {
  await watchFrames(page);
  await act();
  await idle(page);
  const frames = await framesWatched(page);
  const state = await noteState(page, id);
  assert.equal(state.isEditing, false, `${what}: the note is closed`);
  assert.equal(await editedNoteId(page), null, `${what}: no note is open`);
  const put = passwordOf(state);
  assert.equal(glimpsed(frames, put), null, `${what}: no part of the password in any of ${frames.length} frames`);
  assert.ok(state.passwords.includes(put), `${what}: its copy button gives the password whole (${JSON.stringify(state.passwords)})`);
  assert.equal(await page.evaluate(name => CSS.highlights.has(name), COVER), false, `${what}: the cover is gone with the note closed`);
  return state;
}

// The watch itself: a text typed in a note is seen, so an unseen password was not shown.
async function watchSeesPlainText(page, ids) {
  await openNote(page, ids.palette);
  await select(page, 'bank', true);
  await watchFrames(page);
  await page.keyboard.type(' visible');
  await idle(page);
  assert.equal(glimpsed(await framesWatched(page), 'visible'), 'visi', 'the watch sees a text typed openly');
  await leaveEditorIfOpen(page);
  await idle(page);
}

async function newNoteCases(page, made) {
  await copyFromGenerator(page, BRACKETS);
  for (const [what, passwordOf, length, act] of [
    ['A. Insert Password with nothing edited', newOne, PASSWORD_LENGTH, () => insertPassword(page)],
    ['A2. a password pasted with nothing edited', pasted(BRACKETS), BRACKETS.length, () => pressPaste(page, BRACKETS)],
  ]) {
    await page.evaluate(() => { document.activeElement.blur(); window.scrollTo(0, document.documentElement.scrollHeight); });
    await idle(page);
    const before = await topNoteIds(page);
    const openings = await page.evaluateHandle(() => {
      const seen = {count: 0};
      const watcher = new MutationObserver(() => { if (document.querySelector('.note.editing') !== null) seen.count += 1; });
      watcher.observe(document.body, {subtree: true, childList: true, attributes: true, attributeFilter: ['class']});
      return seen;
    });
    await watchFrames(page);
    const sent = await requestsOf(page, act);
    const frames = await framesWatched(page);
    const after = await topNoteIds(page);
    assert.deepEqual(after.slice(1), before, `${what}: one new note, above the others`);
    const id = after[0];
    made.push(id);
    const state = await noteState(page, id);
    assert.equal(state.passwords.length, 1, `${what}: one password`);
    const put = passwordOf(state);
    assert.equal(state.passwords[0], put, `${what}: its copy button gives the password whole`);
    assert.equal(put.length, length, `${what}: a whole password, a new one as long as the generator makes it`);
    if (passwordOf === newOne) assert.match(put, FITS_SITES, `${what}: made as the generator makes it`);
    assert.equal(state.shown, DOTS, `${what}: shown as dots`);
    assert.equal(await tagsOf(page, id), '@password');
    assert.equal(glimpsed(frames, put), null, `${what}: no part of the password in any of ${frames.length} frames`);
    assert.equal(await openings.evaluate(seen => seen.count), 0, `${what}: no note was opened`);
    assert.deepEqual(sent, ['changes: new-with-text'], `${what}: one request`);
    assert.equal(await page.evaluate(() => window.scrollY), 0, `${what}: the list at its top, where the note is`);
  }
}

async function openNoteCases(page, ids) {
  await openNote(page, ids.emptyInsert);
  let state = await neverGlimpsed(page, ids.emptyInsert, newOne, () => insertPassword(page), 'B. Insert Password in an empty note');
  assert.equal(state.shown, DOTS);
  assert.equal(await tagsOf(page, ids.emptyInsert), '@password');

  await openNote(page, ids.palette);
  await select(page, 'Login', true);
  state = await neverGlimpsed(page, ids.palette, newOne, () => insertPassword(page), 'C. Insert Password in a note with text');
  assert.equal(state.shown, `Login ${DOTS} for the bank visible`);
  assert.equal(await tagsOf(page, ids.palette), 'bank {@password}');

  await openNote(page, ids.menu);
  const box = await page.$eval(contentOf(ids.menu), content => {
    const rect = content.getBoundingClientRect();
    return {x: rect.left + 20, y: rect.top + rect.height / 2};
  });
  await page.mouse.click(box.x, box.y, {button: 'right'});
  await idle(page);
  const itemStarting = async label => {
    const item = await page.evaluateHandle(label => [...document.querySelectorAll('[role="menuitem"]')]
      .find(entry => entry.textContent.trim().startsWith(label) && entry.getClientRects().length > 0), label);
    assert.ok(item.asElement() !== null, `the menu offers ${label}`);
    return item.asElement();
  };
  await (await itemStarting('Insert')).hover();
  await page.waitForFunction(() => [...document.querySelectorAll('[role="menuitem"]')].some(item => item.textContent.trim() === 'Password' && item.getClientRects().length > 0));
  await neverGlimpsed(page, ids.menu, newOne, async () => (await itemStarting('Password')).click(), 'C. Insert ▸ Password in the note menu');
  assert.equal(await tagsOf(page, ids.menu), '{@password}');

  await copyFromGenerator(page, PLAIN);
  await openNote(page, ids.emptyPaste);
  state = await neverGlimpsed(page, ids.emptyPaste, pasted(PLAIN), () => pressPaste(page, PLAIN), 'D. a password pasted in an empty note');
  assert.equal(state.shown, DOTS);
  assert.equal(await tagsOf(page, ids.emptyPaste), '@password');

  await copyFromGenerator(page, BRACKETS);
  await openNote(page, ids.pasted);
  await select(page, 'Mail account', true);
  state = await neverGlimpsed(page, ids.pasted, pasted(BRACKETS), () => pressPaste(page, BRACKETS), 'E. a password full of brackets pasted in a note with text');
  assert.equal(state.shown, `Mail account ${DOTS} second line`);

  await copyFromGenerator(page, PLAIN);
  await openNote(page, ids.old);
  await select(page, 'oldsecret', false);
  state = await neverGlimpsed(page, ids.old, pasted(PLAIN), () => pressPaste(page, PLAIN), 'E. a password pasted over the old one in its brackets');
  assert.deepEqual(state.passwords, [PLAIN], 'only the password changed');
  assert.equal(state.shown, `Router ${DOTS} in the hall`);
  assert.equal(await tagsOf(page, ids.old), '((@password))');

  await openNote(page, ids.whole);
  await select(page, 'oldpassword', false);
  state = await neverGlimpsed(page, ids.whole, pasted(PLAIN), () => pressPaste(page, PLAIN), 'E. a password pasted over a password note\'s');
  assert.equal(state.shown, DOTS);
  assert.equal(await tagsOf(page, ids.whole), '@password');
}

async function floatingWindowCase(page, ids) {
  await page.evaluate(async id => {
    const {openFloatingNote} = await import('/static/js/modules/mode-manager/services/floating-note-service.js');
    await openFloatingNote(id);
  }, ids.window);
  await idle(page);
  const point = await page.evaluate(id => {
    const content = document.querySelector('.floating-note-window').shadowRoot.querySelector(`.note[data-note-id="${id}"] > .note-content`);
    const range = document.createRange();
    range.selectNodeContents(content);
    const box = range.getBoundingClientRect();
    return {x: box.right - 1, y: box.top + box.height / 2};
  }, ids.window);
  await page.mouse.click(point.x, point.y);
  await idle(page);
  assert.equal(await editedNoteId(page), ids.window, 'F. the note is edited in its window');
  await page.evaluate(() => {
    getSelection().selectAllChildren(document.activeElement);
    getSelection().collapseToEnd();
  });
  await neverGlimpsed(page, ids.window, pasted(PLAIN), () => pressPaste(page, PLAIN), 'F. a password pasted in a floating window');
  assert.equal(await page.evaluate(() => document.querySelectorAll('.floating-note-window').length), 1, 'the window stays open');
  await page.evaluate(async () => {
    const {closeAllFloatingNotes} = await import('/static/js/modules/mode-manager/services/floating-note-service.js');
    closeAllFloatingNotes();
  });
  await idle(page);
}

// What the cover hides in the note still open.
function coveredText(page) {
  return page.evaluate(name => (CSS.highlights.has(name) ? [...CSS.highlights.get(name)].map(range => range.toString()).join('') : null), COVER);
}

async function slowAndFailedSaveCases(page, ids) {
  await openNote(page, ids.held);
  await select(page, 'Library', true);
  await neverGlimpsed(page, ids.held, pasted(PLAIN), async () => {
    await holdNextChanges(page);
    await pressPaste(page, PLAIN);
    await untilChangesHeld(page);
    assert.equal(await editedNoteId(page), ids.held, 'G. while the save is out, the note is still open');
    assert.equal(await coveredText(page), `{${PLAIN}}`, 'G. with the password covered');
    await releaseChanges(page);
  }, 'G. a password pasted while the server is slow');

  await openNote(page, ids.failing);
  await select(page, 'Bank', true);
  await watchFrames(page);
  await page.evaluate(() => {
    const realFetch = window.fetch;
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (!url.endsWith('/api2/notes/changes-view')) return realFetch(input, init);
      window.fetch = realFetch;
      return Promise.resolve(new Response('{"detail":"The save was refused (test).","inputRejected":true}', {status: 400, headers: {'Content-Type': 'application/json'}}));
    };
  });
  await pressPaste(page, PLAIN);
  await idle(page);
  assert.equal(await editedNoteId(page), ids.failing, 'G. a failed save leaves the note open, its text not lost');
  assert.equal(await coveredText(page), `{${PLAIN}}`, 'G. the password still covered');
  await leaveEditorIfOpen(page);
  await idle(page);
  assert.equal(glimpsed(await framesWatched(page), PLAIN), null, 'G. a failed save shows no part of the password, nor does leaving the note after it');
  assert.deepEqual((await noteState(page, ids.failing)).passwords, [PLAIN], 'G. leaving the note saves it');
}

async function refusedCase(page, ids) {
  await openNote(page, ids.formula);
  await select(page, 'E =', true);
  await watchFrames(page);
  await pressPaste(page, PLAIN);
  await idle(page);
  const frames = await framesWatched(page);
  assert.equal(glimpsed(frames, PLAIN), null, 'H. inside a formula\'s brackets the password is not shown');
  assert.equal(await editedNoteId(page), ids.formula, 'H. and the note stays open');
  assert.equal(await page.$eval('.note.editing > .note-content', content => content.textContent), 'Energy [E = mc^2] is', 'H. with nothing typed');
  assert.ok(frames.some(frame => frame.includes('A password would show here.')), 'H. and the reason said');
  await leaveEditorIfOpen(page);
  await idle(page);
}

async function hiddenByTheSearchCase(page, made) {
  const everyNote = await topNoteIds(page);
  await page.click('#search-input');
  await page.keyboard.type('-@password');
  await idle(page);
  await page.evaluate(() => document.activeElement.blur());
  const before = await topNoteIds(page);
  await watchFrames(page);
  await insertPassword(page);
  await idle(page);
  const frames = await framesWatched(page);
  assert.deepEqual(await topNoteIds(page), before, 'J. the search leaves the new note out');
  assert.ok(frames.some(frame => frame.includes('The password was added as a new note. This view does not show it.')), 'J. a message says it was added');
  await page.click('#search-input');
  await page.evaluate(() => document.getElementById('search-input').select());
  await page.keyboard.press('Backspace');
  await idle(page);
  await page.evaluate(() => document.activeElement.blur());
  const added = (await topNoteIds(page)).filter(id => !everyNote.includes(id));
  assert.equal(added.length, 1, 'J. without the search it is in the list');
  made.push(...added);
  assert.equal(glimpsed(frames, (await noteState(page, added[0])).passwords[0]), null, 'J. no part of the password in any frame');
}

async function connection(page, isConnected) {
  await page.waitForFunction(async isConnected => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return ModeContextInstance.isConnected === isConnected;
  }, {}, isConnected);
}

async function disconnectedCase(page, ids) {
  await openNote(page, ids.offline);
  await select(page, 'Offline', true);
  await page.evaluate(() => {
    const pageFetch = window.fetch;
    window.restoreConnection = () => { window.fetch = pageFetch; };
    // The status check alone finds the server gone. The scroll's own save, up to a second after the
    // note came into view, still goes through: failed too, it was an error on the page (GitHub, 2026-12-27).
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname.endsWith('/auth/status')) throw new TypeError('Failed to fetch');
      return pageFetch(input, init);
    };
  });
  await connection(page, false);
  await watchFrames(page);
  await pressPaste(page, PLAIN);
  const frames = await framesWatched(page);
  assert.equal(glimpsed(frames, PLAIN), null, 'K. while disconnected the password is not shown');
  assert.equal(await page.$eval('.note.editing > .note-content', content => content.textContent), 'Offline', 'K. and nothing is typed');
  await page.evaluate(() => window.restoreConnection());
  await connection(page, true);
  await idle(page);
  await leaveEditorIfOpen(page);
  await idle(page);
}

async function longListCase(page, made) {
  const ids = await page.evaluate(async ({count, tag}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const made = [];
    for (let index = count; index > 0; index -= 1) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>Long list ${index}</p>`, tag);
      made.push(note.id);
    }
    return made;
  }, {count: LONG_LIST_NOTES, tag: LONG_LIST_TAG});
  made.push(...ids);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  await page.click('#scroll-to-bottom-button');
  await idle(page);
  assert.equal(await page.evaluate(async () => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return ModeContextInstance.hasRootsAboveWindow();
  }), true, 'I. the list\'s first notes are not loaded');
  await watchFrames(page);
  const sent = await requestsOf(page, () => insertPassword(page));
  const frames = await framesWatched(page);
  const [first, second] = await topNoteIds(page);
  if (!made.includes(first)) made.push(first);
  const state = await noteState(page, first);
  assert.equal(state.shown, DOTS, 'I. the new note is first in the list');
  assert.equal(second, ids.at(-1), 'I. above the note that was first');
  assert.equal(await page.evaluate(() => window.scrollY), 0, 'I. and in view');
  assert.equal(glimpsed(frames, state.passwords[0]), null, `I. no part of the password in any of ${frames.length} frames`);
  assert.deepEqual(sent, ['changes: new-with-text'], 'I. one request');
}

// The character set's lines and the password shown in the open generator.
function readGenerator(page) {
  return page.evaluate(() => ({
    isTicked: document.getElementById('password-site-rules').checked,
    symbols: document.getElementById('password-charset-input').value.split('\n').at(-1),
    password: document.getElementById('password-result-output').value,
  }));
}

async function openGenerator(page) {
  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.openRandomPasswordGenerator();
  });
  await page.waitForSelector('#password-site-rules');
  return readGenerator(page);
}

async function closeGenerator(page) {
  await page.keyboard.press('Escape');
  await page.waitForSelector('#password-site-rules', {hidden: true});
}

async function siteRulesCase(page) {
  const opened = await openGenerator(page);
  assert.deepEqual([opened.isTicked, opened.symbols], [true, SITE_SYMBOLS], 'L. ticked until someone unticks it, the set showing the symbols most sites take');
  assert.match(opened.password, FITS_SITES, 'L. and the password shown fits');
  await page.click('.random-password-site-rules');
  const random = await readGenerator(page);
  assert.equal(random.isTicked, false, 'L. unticked by a click');
  assert.ok(random.symbols.length > SITE_SYMBOLS.length, `L. the whole set is back: ${random.symbols}`);
  assert.notEqual(random.password, opened.password, 'L. and a new password is made at once');
  await closeGenerator(page);
  await idle(page);
  assert.deepEqual((await openGenerator(page)).isTicked, false, 'L. still unticked when opened again');
  await closeGenerator(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  const reloaded = await openGenerator(page);
  assert.deepEqual([reloaded.isTicked, reloaded.symbols], [false, random.symbols], 'L. and after a reload');
  await page.click('.random-password-site-rules');
  const ticked = await readGenerator(page);
  assert.deepEqual([ticked.isTicked, ticked.symbols], [true, SITE_SYMBOLS], 'L. ticked again');
  assert.match(ticked.password, FITS_SITES, 'L. with a new password that fits');
  await closeGenerator(page);
  await idle(page);
}

export async function checkPasswordEntry(page) {
  await page.setViewport(WINDOW);
  await idle(page);
  const ids = await makeNotes(page);
  const made = Object.values(ids);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  await runThenCleanUp('a password going into a note', async () => {
    await watchSeesPlainText(page, ids);
    await openNoteCases(page, ids);
    await slowAndFailedSaveCases(page, ids);
    await refusedCase(page, ids);
    await floatingWindowCase(page, ids);
    await newNoteCases(page, made);
    await hiddenByTheSearchCase(page, made);
    await disconnectedCase(page, ids);
    await longListCase(page, made);
    await siteRulesCase(page);
  }, async () => {
    await leaveEditorIfOpen(page);
    await page.evaluate(async ids => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of ids) await NotesAPI.deleteNote(id);
    }, made);
    await page.reload();
    await page.waitForSelector('[data-app-ready="true"]');
    await idle(page);
  });
}
