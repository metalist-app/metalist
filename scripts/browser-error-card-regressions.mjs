import assert from 'node:assert/strict';
import { leaveBoxesAnswered, waitForAppFinished } from './browser-app-idle.mjs';

// Something went wrong (the maintainer, 2026-12-07: the red bar's "ugly programming-looking
// output" for errors that a reload fixes; docs/ui/floating-messages.md, "Something went
// wrong"). An unexpected error shows a card at the top of the upper-right message column:
// "Something went wrong." and "Reloading MetaList usually fixes it.", with Reload, Report… and
// Details ▸, which folds the technical text away; × keeps working. Nothing on the page moves,
// messages float below it, Reload saves the note being edited first, and a server older than the
// page says so in plain words.

const TITLE = 'Something went wrong.';
const RELOAD_LINE = 'Reloading MetaList usually fixes it.';
const UPDATED_LINE = 'MetaList was updated. Restart it to finish.';
const ERROR_MESSAGE = 'Snapshot answer is malformed (error card suite)';
const TYPED = ' kept-by-reload';
const NOTE_TEXT = 'Error card note';
const CARD_MAX_WIDTH_PX = 420;

async function idle(page) {
  await waitForAppFinished(page);
}

async function reloadApp(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
}

// An error no code expected, as a bug raises it: a rejection nothing handles (an error thrown from
// the suite's own script would count as another script's, which the page leaves alone).
async function failUnexpectedly(page) {
  await page.evaluate(message => {
    const promise = new Promise(() => {});
    window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', {promise, reason: new Error(message), cancelable: true}));
  }, ERROR_MESSAGE);
  await page.waitForSelector('#fatal-error-overlay', {visible: true});
}

async function card(page) {
  return page.evaluate(() => {
    const overlay = document.getElementById('fatal-error-overlay');
    const box = overlay.getBoundingClientRect();
    const note = document.querySelector('.note');
    return {
      title: overlay.querySelector('.fatal-error-title').textContent,
      line: document.getElementById('fatal-error-line').textContent,
      buttons: [...overlay.querySelectorAll('.fatal-error-actions button')].map(button => button.textContent),
      isDetailsHidden: document.getElementById('fatal-error-details').hidden,
      text: document.getElementById('fatal-error-text').textContent,
      box: {top: box.top, bottom: box.bottom, right: box.right, width: box.width},
      windowWidth: window.innerWidth,
      noteTop: note === null ? null : note.getBoundingClientRect().top,
    };
  });
}

async function cardCase(page) {
  const noteTopBefore = await page.evaluate(() => document.querySelector('.note').getBoundingClientRect().top);
  await failUnexpectedly(page);
  const shown = await card(page);
  assert.equal(shown.title, TITLE);
  assert.equal(shown.line, RELOAD_LINE);
  assert.deepEqual(shown.buttons, ['Reload', 'Report…', 'Details ▸']);
  assert.equal(shown.isDetailsHidden, true, 'the technical text is folded away');
  // A card at most as wide as the floating messages (main.css, 420 px), not across the window.
  assert(shown.box.right < shown.windowWidth && shown.box.width <= CARD_MAX_WIDTH_PX, `a card in the upper right, not a bar: ${JSON.stringify(shown.box)}`);
  assert.equal(shown.noteTop, noteTopBefore, 'nothing on the page moves');
  await page.click('#fatal-error-details-toggle');
  const open = await card(page);
  assert.equal(open.isDetailsHidden, false, 'Details opens it');
  assert.deepEqual(open.buttons, ['Reload', 'Report…', 'Details ▾']);
  assert.match(open.text, /FATAL: Snapshot answer is malformed \(error card suite\)/);
}

async function messagesBelowCase(page) {
  await page.evaluate(async () => {
    const {FloatingMessages} = await import('/static/js/modules/floating-messages.js');
    FloatingMessages.show({
      text: 'A message beside the error', type: 'info', detail: '', isClosable: true, isLasting: false, key: null, action: null,
    });
  });
  await page.waitForFunction(() => [...document.querySelectorAll('.floating-message-text')]
    .some(text => text.textContent === 'A message beside the error'));
  const placed = await page.evaluate(() => {
    const message = [...document.querySelectorAll('.floating-message')]
      .find(node => node.textContent.includes('A message beside the error'));
    return {messageTop: message.getBoundingClientRect().top,
      cardBottom: document.getElementById('fatal-error-overlay').getBoundingClientRect().bottom,
      cardHeight: getComputedStyle(document.documentElement).getPropertyValue('--fatal-overlay-height'),
      container: message.parentElement.id};
  });
  assert(placed.messageTop >= placed.cardBottom, `the message floats below the card: ${JSON.stringify(placed)}`);
}

async function closeCase(page) {
  await page.click('#fatal-error-close');
  assert.equal(await page.$('#fatal-error-overlay'), null, '× takes the card away');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fatal-overlay-height').trim()),
    '0px', 'with the card closed, messages float at the top again');
}

async function reloadKeepsTypingCase(page, noteId) {
  // The suites answer the browser's "Leave?" box themselves, and count it (browser-app-idle.mjs).
  const leaveBoxesBefore = leaveBoxesAnswered(page);
  await page.click(`.note[data-note-id="${noteId}"] .note-content`);
  await page.waitForSelector(`.note.editing[data-note-id="${noteId}"]`);
  await page.keyboard.press('End');
  await page.keyboard.type(TYPED);
  await failUnexpectedly(page);
  await Promise.all([page.waitForNavigation(), page.click('#fatal-error-reload')]);
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  assert.equal(leaveBoxesAnswered(page), leaveBoxesBefore, 'Reload saved first, so the browser had nothing to ask');
  const text = await page.$eval(`.note[data-note-id="${noteId}"] .note-content`, node => node.textContent);
  assert(text.includes(TYPED.trim()), `the typing is kept: ${JSON.stringify(text)}`);
}

// The server says it runs older code than the page (app-update/server-code answers stale): the
// page asks once as it loads, so the answer is stood in for from the page's start, while a flag
// this case sets in the tab's storage is there. Holding requests (setRequestInterception) clashed
// with the suites' own request handling.
const OLDER_SERVER_FLAG = 'errorCardSuiteOlderServer';

async function olderServerCase(page) {
  await page.evaluateOnNewDocument(flag => {
    if (sessionStorage.getItem(flag) !== 'yes') return;
    const pageFetch = window.fetch.bind(window);
    window.fetch = (resource, options) => {
      if (String(resource).endsWith('/app-update/server-code')) {
        return Promise.resolve(new Response(JSON.stringify({stale: true}), {status: 200, headers: {'Content-Type': 'application/json'}}));
      }
      return pageFetch(resource, options);
    };
  }, OLDER_SERVER_FLAG);
  await page.evaluate(flag => sessionStorage.setItem(flag, 'yes'), OLDER_SERVER_FLAG);
  await reloadApp(page);
  await failUnexpectedly(page);
  await page.waitForFunction(line => document.getElementById('fatal-error-line').textContent === line, {}, UPDATED_LINE);
  await page.evaluate(flag => sessionStorage.removeItem(flag), OLDER_SERVER_FLAG);
  await page.click('#fatal-error-close');
  await reloadApp(page);
}

export async function checkErrorCard(page) {
  await reloadApp(page);
  const noteId = await page.evaluate(async text => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const created = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(created.id, `<div>${text}</div>`, '');
    return created.id;
  }, NOTE_TEXT);
  await reloadApp(page);
  const failures = [];
  const run = async (errorCase, ...args) => {
    try {
      await errorCase(page, ...args);
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push(`${errorCase.name}: ${error.message}`);
    }
  };
  await run(cardCase);
  await run(messagesBelowCase);
  await run(closeCase);
  await run(reloadKeepsTypingCase, noteId);
  await run(olderServerCase);
  await page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(noteId);
  }, noteId);
  await idle(page);
  assert.deepEqual(failures, [], failures.join('\n'));
}
