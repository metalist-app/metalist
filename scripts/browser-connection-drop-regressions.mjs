import assert from 'node:assert/strict';

import {runThenCleanUp} from './suite-outcome.mjs';
import {waitForAppFinished} from './browser-app-idle.mjs';
import {setFirstPasswordAndOpenLogin} from './browser-set-password.mjs';
import {pollUntil} from './browser-waits.mjs';
import {installSaveRequestCheck} from './browser-note-requests.mjs';

// Saves that survive a bad connection, steps 1 and 2 (docs/ready-to-build/commit-and-shutdown-protocol.md
// §3.2; cases agreed 2026-11-28). When MetaList loses its server while a note is being edited,
// the note stays open: the text stays, typing goes on, and the amber card says it isn't saved.
// Leaving the note waits for the connection. Once the server answers again, the text is sent,
// "Reconnected" shows, and the caret and the scroll position stay where they were.
//
// The connection is cut in the page: every request to MetaList fails as an unreachable server's
// does, in Chrome and Firefox alike.

const TAG = 'connectiondropfixture';
const CONNECTION_LOST_TEXT = 'Not saved, reconnecting…';
const RECONNECTED_TEXT = 'Reconnected';
const NOT_SAVED_TEXT = 'Not saved: changed elsewhere';
const SAVING_TEXT = 'Saving…';
const UNDO_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';
// The status check runs every few seconds; a lost or restored connection shows by the next one.
const CONNECTION_WAIT_MS = 12000;
const POLL_MS = 50;
// Clear of the search controls at the top of the window.
const ROOM_ABOVE_PX = 250;
const PASSWORD = 'Connection-drop-only-password!2026';
const LOGIN_FIELD = '#login-panel[data-revealed="true"] #login-password';
const LOGIN_TIMEOUT_MS = 60000;
const DAY_MS = 86400000;
// Past the week the server remembers a change's ID for (app/services/applied_changes.py).
const ASLEEP_MS = 8 * DAY_MS;

async function idle(page) {
  await waitForAppFinished(page);
}

async function untilReady(page) {
  await page.waitForSelector('[data-app-ready="true"]', {timeout: LOGIN_TIMEOUT_MS});
  await idle(page);
}

async function signInIfLoginShows(page) {
  await page.waitForFunction(() => {
    const appReady = document.querySelector('[data-app-ready="true"]') !== null;
    const loginPage = document.getElementById('login-page');
    const loginVisible = loginPage !== null && getComputedStyle(loginPage).display !== 'none';
    return appReady || loginVisible;
  }, {timeout: LOGIN_TIMEOUT_MS, polling: POLL_MS});
  if (await loginShows(page)) {
    await page.type('#login-password', PASSWORD);
    await page.click('#login-form button[type="submit"]');
    await page.waitForFunction(() => getComputedStyle(document.getElementById('login-page')).display === 'none',
      {timeout: LOGIN_TIMEOUT_MS, polling: POLL_MS});
  }
}

// "Shopping", tagged.
async function createFixture(page) {
  return page.evaluate(async tag => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const shopping = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(shopping.id, '<p>Shopping: a note to edit.</p>', tag);
    return {shopping: shopping.id};
  }, TAG);
}

async function deleteFixture(page, ids) {
  await page.evaluate(async ids => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    for (const id of ids) await NotesAPI.deleteNote(id);
  }, Object.values(ids));
}

async function search(page, query) {
  await page.click('#search-input');
  await page.evaluate(() => document.getElementById('search-input').select());
  await page.keyboard.press('Backspace');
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
    return holder.textContent.replaceAll(' ', ' ');
  }, noteId);
}

function editor(page, noteId) {
  return page.evaluate(async noteId => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const content = document.querySelector(`#notes-container .note[data-note-id="${noteId}"] > .note-content`);
    return {
      editedNoteId: mode.isEditing ? mode.currentNoteId : null,
      isDirty: mode.isDirty,
      isEditable: content.isContentEditable,
      looksDisconnected: content.classList.contains('disconnected-state'),
      text: content.textContent.replaceAll(' ', ' '),
    };
  }, noteId);
}

// Puts the caret at the end of the note's text and types there.
async function editNote(page, noteId, typed) {
  const point = await page.evaluate(({noteId, roomAbove}) => {
    const paragraph = document.querySelector(`#notes-container .note[data-note-id="${noteId}"] > .note-content p`);
    window.scrollBy(0, paragraph.getBoundingClientRect().top - roomAbove);
    const text = document.createRange();
    text.selectNodeContents(paragraph);
    const lines = text.getClientRects();
    const last = lines[lines.length - 1];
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

// Where the user's attention is: the caret, the focused element and the scroll position.
function attention(page) {
  return page.evaluate(() => {
    const selection = window.getSelection();
    const active = document.activeElement;
    return {
      caretText: selection.anchorNode === null ? null : selection.anchorNode.textContent.replaceAll(' ', ' '),
      caretOffset: selection.anchorOffset,
      focused: `${active.tagName}.${active.className}`,
      scrollY: window.scrollY,
    };
  });
}

async function cardTexts(page) {
  return page.evaluate(() => [...document.querySelectorAll('.floating-message .floating-message-text')]
    .map(text => text.textContent));
}

async function waitForCard(page, text) {
  const texts = await pollUntil(() => cardTexts(page), shown => shown.includes(text), CONNECTION_WAIT_MS);
  return texts.includes(text);
}

// Every request to MetaList fails as an unreachable server's does, until restored.
async function cutConnection(page) {
  await page.evaluate(() => {
    const pageFetch = window.fetch;
    window.connectionDropTest = {restore: () => { window.fetch = pageFetch; }};
    window.fetch = async (resource, options) => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource), location.href);
      if (url.origin === location.origin) throw new TypeError('Failed to fetch');
      return pageFetch(resource, options);
    };
  });
}

async function restoreConnection(page) {
  await page.evaluate(() => window.connectionDropTest.restore());
}

// Case 2: the note stays open with its text, and typing goes on.
async function dropWhileTyping(page, ids) {
  await editNote(page, ids.shopping, ' milk');
  const before = await attention(page);
  await cutConnection(page);
  assert.equal(await waitForCard(page, CONNECTION_LOST_TEXT), true, `drop: "${CONNECTION_LOST_TEXT}" shows`);
  await idle(page);
  const during = await editor(page, ids.shopping);
  assert.equal(during.editedNoteId, ids.shopping, 'drop: Shopping is still being edited');
  assert.equal(during.isEditable, true, 'drop: Shopping can still be typed in');
  assert.equal(during.looksDisconnected, false, 'drop: Shopping does not look disabled');
  assert.ok(during.text.includes(' milk'), `drop: the typed text stays on screen (${during.text})`);
  assert.deepEqual(await attention(page), before, 'drop: the caret, the focus and the scroll position stay');
  await page.keyboard.type(' eggs');
  await idle(page);
  assert.ok((await editor(page, ids.shopping)).text.includes('milk eggs'), 'drop: typing goes on while disconnected');
}

// Case 6: leaving the note waits for the connection; the note and its text stay.
async function escapeWhileDisconnected(page, ids) {
  const before = await attention(page);
  await page.keyboard.press('Escape');
  await idle(page);
  const after = await editor(page, ids.shopping);
  assert.equal(after.editedNoteId, ids.shopping, 'Escape while disconnected: Shopping is still being edited');
  assert.ok(after.text.includes('milk eggs'), 'Escape while disconnected: the text stays');
  assert.deepEqual(await attention(page), before, 'Escape while disconnected: the caret and the scroll position stay');
}

// Case 3: the text is sent, "Reconnected" shows, and nothing else on screen changes.
async function reconnectSendsTheText(page, ids) {
  const before = await attention(page);
  await restoreConnection(page);
  assert.equal(await waitForCard(page, RECONNECTED_TEXT), true, `reconnect: "${RECONNECTED_TEXT}" shows`);
  await idle(page);
  assert.ok((await saved(page, ids.shopping)).includes('milk eggs'), 'reconnect: the text typed before and during the drop is saved');
  const after = await editor(page, ids.shopping);
  assert.equal(after.editedNoteId, ids.shopping, 'reconnect: Shopping is still being edited');
  assert.equal(after.isDirty, false, 'reconnect: Shopping is no longer marked unsaved');
  assert.deepEqual(await attention(page), before, 'reconnect: the caret, the focus and the scroll position stay');
  await page.keyboard.type(' bread');
  await page.keyboard.press('Escape');
  await idle(page);
  assert.ok((await saved(page, ids.shopping)).includes('milk eggs bread'), 'reconnect: typing and leaving work as before');
}

// A child added to Shopping with its first request or its first answer lost (step 3: change IDs).
// Returns the change IDs each request carried, how the call ended, and Shopping's children after.
function addChildLosing(page, ids, lost) {
  return page.evaluate(async ({noteId, lost}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const childrenOf = async () => {
      const answer = await NotesAPI.getFloatingNote(noteId, '');
      return Object.keys(answer.notes).filter(id => id !== noteId);
    };
    const before = await childrenOf();
    const pageFetch = window.fetch;
    const sent = [];
    let isLost = false;
    window.fetch = async (resource, options) => {
      const url = String(resource instanceof Request ? resource.url : resource);
      if (!url.includes('/new-child/')) return pageFetch(resource, options);
      sent.push(options.headers['X-Metalist-Change-Id']);
      if (isLost) return pageFetch(resource, options);
      isLost = true;
      if (lost === 'request') throw new TypeError('Failed to fetch');
      await pageFetch(resource, options);
      throw new TypeError('Failed to fetch');
    };
    const [outcome] = await Promise.allSettled([NotesAPI.createChild(noteId, '')]);
    window.fetch = pageFetch;
    const ended = outcome.status === 'fulfilled' ? 'answered' : outcome.reason.name;
    const after = await childrenOf();
    const added = after.filter(id => !before.includes(id));
    for (const id of added) await NotesAPI.deleteNote(id);
    return {sent, ended, added: added.length};
  }, {noteId: ids.shopping, lost});
}

// Step 3: a change whose request is lost on its way is sent again with the same change ID.
async function lostRequestIsSentAgain(page, ids) {
  const outcome = await addChildLosing(page, ids, 'request');
  assert.equal(outcome.sent.length, 2, 'lost request: the change is sent again');
  assert.equal(outcome.sent[0], outcome.sent[1], 'lost request: sent again with the same change ID');
  assert.equal(outcome.ended, 'answered', 'lost request: the second sending is answered');
  assert.equal(outcome.added, 1, 'lost request: one child is added');
}

// Step 3: a change whose answer is lost on its way back is sent again, and applies once.
async function lostAnswerAppliesOnce(page, ids) {
  const outcome = await addChildLosing(page, ids, 'answer');
  assert.equal(outcome.sent.length, 2, 'lost answer: the change is sent again');
  assert.equal(outcome.sent[0], outcome.sent[1], 'lost answer: sent again with the same change ID');
  assert.equal(outcome.ended, 'ChangeAlreadyApplied', 'lost answer: the server says it was applied already');
  assert.equal(outcome.added, 1, 'lost answer: one child is added, not two');
}

function shownNoteIds(page) {
  return page.evaluate(() => [...document.querySelectorAll('#notes-container .note')].map(note => note.dataset.noteId));
}

// ⌘Enter in Shopping saves it and makes a note after it, in one request. Its answer is lost, and
// the tab sleeps for eight days before the page would send it again: the server may have forgotten
// the change by then, and would make a second note (2026-12-25, models/README.md). The page holds
// it, shows a lost connection, and then the one note that was made.
async function lostAnswerAfterDaysIsNotSentAgain(page, ids) {
  const before = await shownNoteIds(page);
  await editNote(page, ids.shopping, ' oats');
  await page.evaluate(async asleepMs => {
    const {takingRestartAsLostConnection} = await import('/static/js/modules/restarting-answer.js');
    const pageFetch = window.fetch;
    const now = Date.now;
    const test = {sent: 0, isListHeld: false, restore: () => { window.fetch = pageFetch; Date.now = now; }};
    const typed = new Promise(resolve => { test.releaseList = resolve; });
    window.connectionDropTest = test;
    // The proxy answers in the vault's place once the vault has made the change. Thrown here, the
    // failure would be this script's own, which Chrome keeps from the page's error handling.
    window.fetch = takingRestartAsLostConnection(async (resource, options) => {
      const url = String(resource instanceof Request ? resource.url : resource);
      if (url.endsWith('/notes/view') && test.sent > 0) {
        test.isListHeld = true;
        await typed;
      }
      if (!url.includes('/notes/changes-view')) return pageFetch(resource, options);
      test.sent += 1;
      const answer = await pageFetch(resource, options);
      if (test.sent > 1) return answer;
      if (!answer.ok) throw new Error('the first request was not applied');
      Date.now = () => now.call(Date) + asleepMs;
      return new Response('{"restarting": true}', {status: 503, headers: {'Content-Type': 'application/json'}});
    }, location.href);
  }, ASLEEP_MS);
  await page.keyboard.down(UNDO_MODIFIER);
  await page.keyboard.press('Enter');
  await page.keyboard.up(UNDO_MODIFIER);
  // Reconnected, the page reads the list and then saves the note, which waits for the list.
  // Letters typed meanwhile are kept (command_gate_typing.test.mjs). The list request tells this
  // moment: the "Reconnected" card can be one an earlier case left.
  await page.waitForFunction(async () => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    return window.connectionDropTest.isListHeld && CommandGate.isBusy();
  }, {timeout: CONNECTION_WAIT_MS, polling: POLL_MS});
  assert.ok(await waitForCard(page, RECONNECTED_TEXT), 'asleep for days: the page says it is connected again');
  await page.keyboard.type(' honey');
  await page.evaluate(() => window.connectionDropTest.releaseList());
  await idle(page);
  assert.equal(await page.evaluate(() => window.connectionDropTest.sent), 1, 'asleep for days: the change is not sent again');
  await restoreConnection(page);
  const added = await pollUntil(async () => (await shownNoteIds(page)).filter(id => !before.includes(id)),
    found => found.length > 0, CONNECTION_WAIT_MS);
  assert.equal(added.length, 1, 'asleep for days: the one note that was made shows');
  assert.ok((await editor(page, ids.shopping)).text.includes('oats honey'), 'asleep for days: the typing stays, and what was typed during the save follows it');
  await page.keyboard.type(' jam');
  await page.keyboard.press('Escape');
  await idle(page);
  assert.ok((await saved(page, ids.shopping)).includes('oats honey jam'), 'asleep for days: typing and leaving work as before');
  await deleteFixture(page, added);
}

// The hosted service's proxy answers in the place of a vault that is stopped or starting: 503
// with {"restarting": true}. Every request to MetaList gets that answer, until restored.
async function answerAsRestarting(page) {
  await page.evaluate(async () => {
    const {takingRestartAsLostConnection} = await import('/static/js/modules/restarting-answer.js');
    const pageFetch = window.fetch;
    window.connectionDropTest = {restore: () => { window.fetch = pageFetch; }};
    window.fetch = takingRestartAsLostConnection(async (resource, options) => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource), location.href);
      if (url.origin !== location.origin) return pageFetch(resource, options);
      return new Response('{"restarting": true}', {status: 503, headers: {'Content-Type': 'application/json'}});
    }, location.href);
  });
}

// A vault restarting behind the hosted service's proxy is a lost connection, not an error
// (commit-and-shutdown-protocol.md §2.3; the maintainer, 2026-12-02): the note stays open,
// typing goes on, and the text is sent once the vault answers.
async function restartingAnswerIsALostConnection(page, ids) {
  await editNote(page, ids.shopping, ' rice');
  const before = await attention(page);
  // A lasting card from an earlier case may still show.
  const cardsBefore = await cardTexts(page);
  await answerAsRestarting(page);
  assert.equal(await waitForCard(page, CONNECTION_LOST_TEXT), true, `restarting answer: "${CONNECTION_LOST_TEXT}" shows`);
  await idle(page);
  const during = await editor(page, ids.shopping);
  assert.equal(during.editedNoteId, ids.shopping, 'restarting answer: Shopping is still being edited');
  assert.equal(during.isEditable, true, 'restarting answer: Shopping can still be typed in');
  assert.ok(during.text.includes(' rice'), `restarting answer: the typed text stays on screen (${during.text})`);
  assert.deepEqual(await attention(page), before, 'restarting answer: the caret, the focus and the scroll position stay');
  assert.deepEqual((await cardTexts(page)).filter(text => text !== CONNECTION_LOST_TEXT), cardsBefore, 'restarting answer: no error card shows');
  assert.equal(await page.evaluate(() => document.getElementById('fatal-error-overlay') !== null), false, 'restarting answer: no red error shows');
  await page.keyboard.type(' beans');
  await idle(page);
  const typed = await attention(page);
  await restoreConnection(page);
  assert.equal(await waitForCard(page, RECONNECTED_TEXT), true, `restarting answer: "${RECONNECTED_TEXT}" shows once the vault answers`);
  await idle(page);
  assert.ok((await saved(page, ids.shopping)).includes('rice beans'), 'restarting answer: the text typed before and during the restart is saved');
  const after = await editor(page, ids.shopping);
  assert.equal(after.editedNoteId, ids.shopping, 'restarting answer: Shopping is still being edited');
  assert.equal(after.isDirty, false, 'restarting answer: Shopping is no longer marked unsaved');
  assert.deepEqual(await attention(page), typed, 'restarting answer: the caret, the focus and the scroll position stay');
  await page.keyboard.press('Escape');
  await idle(page);
}

// Once the page is signed in and connected again and the note being edited holds nothing unsaved.
async function waitUntilSent(page) {
  await page.waitForFunction(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.isConnected && !mode.isDirty && !mode.isLoading;
  }, {timeout: CONNECTION_WAIT_MS, polling: POLL_MS});
  await idle(page);
}

// A request the page makes on its own the moment the server is back, before it has noticed the
// restart (a phone bringing Safari back checks the reminders): refused, it must not show a red
// error, and nothing waits for it. 2026-12-04, on an iPhone: "FATAL: Reminder request failed:
// 401" over the login screen, and Log In did nothing.
function askRemindersUnawaited(page) {
  return page.evaluate(async () => {
    const {ReminderStore} = await import('/static/js/modules/reminder-store.js');
    void ReminderStore.refresh();
  });
}

// The same for a request that does not tell the sign-in code it was refused (the AI chat's own
// requests, polled every 2 s on a phone): first after a restart, it must not show a red error
// either (2026-12-04, the iPhone again after the reminder fix).
function askAiChatUnawaited(page) {
  return page.evaluate(async () => {
    const {loadAiChatLive} = await import('/static/js/modules/ai-chat/ai-chat-api.js');
    void loadAiChatLive();
  });
}

function fatalErrorShows(page) {
  return page.evaluate(() => document.getElementById('fatal-error-overlay') !== null);
}

// Case 4, no password: the page signs back in by itself, and the text is sent as on a reconnect.
async function restartWithoutPassword(page, ids, restartServer) {
  await editNote(page, ids.shopping, ' jam');
  const before = await attention(page);
  await restartServer();
  await askAiChatUnawaited(page);
  await waitUntilSent(page);
  assert.equal(await fatalErrorShows(page), false, 'restart: a request refused before the page noticed shows no red error');
  assert.equal(new URL(page.url()).pathname, '/', 'restart: the page stays');
  assert.ok((await saved(page, ids.shopping)).includes('bread jam'), 'restart: the text typed before the restart is saved');
  const after = await editor(page, ids.shopping);
  assert.equal(after.editedNoteId, ids.shopping, 'restart: Shopping is still being edited');
  assert.equal(after.isDirty, false, 'restart: Shopping is no longer marked unsaved');
  assert.deepEqual(await attention(page), before, 'restart: the caret, the focus and the scroll position stay');
  await page.keyboard.press('Escape');
  await idle(page);
}

// A restart that brought new code (an update, a changed file): once the page is signed back in, it
// loads the new code (2026-12-04: restarting the vault left an iPhone on code from an hour before,
// signed back in as it was). The new code is the server's page naming another version. Nothing is
// typed: the next case checks Shopping's exact text (a page with unsaved typing waits, code-freshness.js).
async function restartWithNewCodeReloads(page, restartServer) {
  await page.evaluate(() => {
    window.connectionDropMark = true;
    const pageFetch = window.fetch;
    window.fetch = async (resource, options) => {
      const address = new URL(String(resource instanceof Request ? resource.url : resource), location.href);
      if (address.pathname !== '/') return pageFetch(resource, options);
      const html = await (await pageFetch(resource, options)).text();
      return new Response(html.replace(/\/static\/v\/[0-9a-f]+\//g, '/static/v/0123456789abcdef/'), {status: 200, headers: {'Content-Type': 'text/html'}});
    };
  });
  await restartServer();
  await page.waitForFunction(() => window.connectionDropMark !== true, {timeout: CONNECTION_WAIT_MS, polling: POLL_MS});
  await untilReady(page);
  assert.equal(await page.evaluate(() => window.connectionDropMark), undefined, 'restart with new code: the page loads it');
  await search(page, TAG);
}

function loginShows(page) {
  return page.evaluate(() => getComputedStyle(document.getElementById('login-page')).display !== 'none');
}

async function assertLoginWithoutConnectionWarning(page) {
  const state = await page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return {
      card: document.querySelector('.floating-message[data-key="connection"]') !== null,
      dialog: document.getElementById('error-dialog') !== null,
      banner: mode.connectionErrorBannerVisible,
      connected: mode.isConnected,
    };
  });
  assert.deepEqual(state, {card: false, dialog: false, banner: false, connected: false},
    'login clears the warning but the workspace waits for a successful sign-in');
}

async function retryPassword(page) {
  await assertLoginWithoutConnectionWarning(page);
  await page.type('#login-password', 'wrong-password');
  await page.evaluate(async () => {
    const {ErrorHandler} = await import('/static/js/modules/error-handler.js');
    ErrorHandler.handleNetworkError('a workspace request failed late');
  });
  await assertLoginWithoutConnectionWarning(page);
  await page.click('#login-form button[type="submit"]');
  await page.waitForSelector('#login-error', {visible: true});
  await assertLoginWithoutConnectionWarning(page);
}

// Case 4, a password: the login screen comes over the page; once logged in, the page is as it was
// and the text is sent.
async function restartWithPassword(page, ids, restartServer) {
  await setFirstPasswordAndOpenLogin(page, PASSWORD);
  await page.type('#login-password', PASSWORD);
  await page.click('#login-form button[type="submit"]');
  await page.waitForSelector('[data-app-ready="true"]', {timeout: LOGIN_TIMEOUT_MS});
  await page.waitForFunction(() => getComputedStyle(document.getElementById('login-page')).display === 'none');
  await idle(page);
  await search(page, TAG);
  await editNote(page, ids.shopping, ' tea');
  const before = await attention(page);
  await cutConnection(page);
  assert.equal(await waitForCard(page, CONNECTION_LOST_TEXT), true, 'the workspace warned before the restart');
  await restartServer();
  await restoreConnection(page);
  await askRemindersUnawaited(page);
  await page.waitForSelector(LOGIN_FIELD, {visible: true, timeout: CONNECTION_WAIT_MS});
  assert.equal(await fatalErrorShows(page), false, 'restart with a password: a request refused before the page noticed shows no red error');
  assert.equal(new URL(page.url()).pathname, '/', 'restart with a password: the page stays, with the login over it');
  assert.equal(await page.evaluate(id => document.querySelector(`#notes-container .note[data-note-id="${id}"]`) !== null, ids.shopping), true,
    'restart with a password: the notes stay underneath');
  await retryPassword(page);
  await page.type('#login-password', PASSWORD);
  await page.click('#login-form button[type="submit"]');
  await page.waitForFunction(() => getComputedStyle(document.getElementById('login-page')).display === 'none', {timeout: LOGIN_TIMEOUT_MS});
  await waitUntilSent(page);
  assert.equal(await loginShows(page), false, 'restart with a password: the login screen goes');
  assert.equal(await page.$('.note-content.disconnected-state'), null, 'sign-in enables editing again');
  assert.ok((await saved(page, ids.shopping)).includes('jam tea'), 'restart with a password: the text typed before the restart is saved');
  const after = await editor(page, ids.shopping);
  assert.equal(after.editedNoteId, ids.shopping, 'restart with a password: Shopping is still being edited');
  assert.deepEqual(await attention(page), before, 'restart with a password: the caret, the focus and the scroll position stay');
  await page.keyboard.press('Escape');
  await idle(page);
}

// Step 4: another view saved Shopping after this page opened it (its lock had lapsed). Leaving it
// here is refused rather than overwriting that: edit mode ends, Shopping shows as it is, and the
// typing waits on a card for copying.
async function staleSaveIsRefused(page, ids) {
  await editNote(page, ids.shopping, ' soap');
  await page.evaluate(async ({noteId, tag}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    // Simulate a separate writer without acknowledging this save in the editor.
    await NotesAPI.saveNoteAtCurrentRevision(noteId, '<p>Changed elsewhere</p>', tag);
    // Force the refresh that sometimes came between the other view's save and Escape in CI.
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const {actionRefreshAndMaybeSelect} = await import('/static/js/modules/mode-manager/actions/ui-actions.js');
    await CommandGate.runWhenFree('test.refresh', () => actionRefreshAndMaybeSelect({
      context: 'test-stale-refresh', keepEditingFocus: true,
    }));
  }, {noteId: ids.shopping, tag: TAG});
  await page.keyboard.press('Escape');
  await idle(page);
  const kept = await saved(page, ids.shopping);
  assert.equal(kept, 'Changed elsewhere', 'stale save: what was saved elsewhere stays');
  assert.equal(await waitForCard(page, NOT_SAVED_TEXT), true, `stale save: "${NOT_SAVED_TEXT}" shows`);
  await idle(page);
  assert.equal((await editor(page, ids.shopping)).editedNoteId, null, 'stale save: edit mode ends');
  assert.equal((await editor(page, ids.shopping)).text, 'Changed elsewhere', 'stale save: Shopping shows as saved elsewhere');
  const hasCopy = await page.evaluate(text => [...document.querySelectorAll('.floating-message')]
    .some(card => card.querySelector('.floating-message-text').textContent === text
      && card.querySelector('.floating-message-action')?.textContent === 'Copy'), NOT_SAVED_TEXT);
  assert.equal(hasCopy, true, 'stale save: the card offers the typing for copying');
}

// Step 5 (the maintainer, 2026-11-28): a quick save shows nothing; one over a second shows
// "Saving…" until it ends.
async function onlyASlowSaveShowsSaving(page, ids) {
  await editNote(page, ids.shopping, ' oil');
  await page.keyboard.press('Escape');
  await idle(page);
  assert.equal((await cardTexts(page)).includes(SAVING_TEXT), false, 'quick save: no "Saving…" card');
  await editNote(page, ids.shopping, ' rice');
  await installSaveRequestCheck(page);
  // A slow save: the server's answer is held until "Saving…" has shown (it shows once a save
  // has taken a second), then let go.
  await page.evaluate(() => {
    const pageFetch = window.fetch;
    let releaseSaves = null;
    const released = new Promise(resolve => { releaseSaves = resolve; });
    window.connectionDropTest = {restore: () => { window.fetch = pageFetch; }, releaseSaves};
    window.fetch = async (resource, options) => {
      const url = String(resource instanceof Request ? resource.url : resource);
      if (window.__storesTypedText(url, options)) await released;
      return pageFetch(resource, options);
    };
  });
  const typed = (await editor(page, ids.shopping)).text;
  await page.keyboard.press('Escape');
  const isSavingShown = await waitForCard(page, SAVING_TEXT);
  await page.evaluate(() => window.connectionDropTest.releaseSaves());
  assert.equal(isSavingShown, true, 'slow save: "Saving…" shows');
  await idle(page);
  await restoreConnection(page);
  assert.equal((await cardTexts(page)).includes(SAVING_TEXT), false, 'slow save: "Saving…" leaves once saved');
  assert.equal(await saved(page, ids.shopping), typed, 'slow save: the text is saved');
}

// The page hides, as when switching apps: its own event is played.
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
  await idle(page);
}

// Step 6: one editing pass is one undo step, however many saves it took (here two: one when the
// page was hidden, one on leaving the note).
async function oneEditingPassIsOneUndoStep(page, ids) {
  const before = await saved(page, ids.shopping);
  await editNote(page, ids.shopping, ' tomatoes');
  await setHidden(page, true);
  assert.ok((await saved(page, ids.shopping)).includes('tomatoes'), 'one pass: hiding the page saves the first part');
  await setHidden(page, false);
  await page.keyboard.type(' basil');
  await page.keyboard.press('Escape');
  await idle(page);
  assert.ok((await saved(page, ids.shopping)).includes('basil'), 'one pass: both saves arrive');
  await page.keyboard.down(UNDO_MODIFIER);
  await page.keyboard.press('z');
  await page.keyboard.up(UNDO_MODIFIER);
  await idle(page);
  assert.equal(await saved(page, ids.shopping), before, 'one pass: one undo takes back the whole pass');
}

export async function checkConnectionDrop(page, restartServer) {
  if (typeof restartServer !== 'function') throw new Error('checkConnectionDrop needs the server restart');
  const ids = await createFixture(page);
  await runThenCleanUp('connection drop', async () => {
    await page.reload();
    await untilReady(page);
    await search(page, TAG);
    // One story: each case starts where the one before it left the page.
    await dropWhileTyping(page, ids);
    await escapeWhileDisconnected(page, ids);
    await reconnectSendsTheText(page, ids);
    await lostRequestIsSentAgain(page, ids);
    await lostAnswerAppliesOnce(page, ids);
    await restartWithoutPassword(page, ids, restartServer);
    await restartWithNewCodeReloads(page, restartServer);
    // Last: the vault keeps its password.
    await restartWithPassword(page, ids, restartServer);
    await staleSaveIsRefused(page, ids);
    await onlyASlowSaveShowsSaving(page, ids);
    await oneEditingPassIsOneUndoStep(page, ids);
    // After the cases that check Shopping's exact text.
    await restartingAnswerIsALostConnection(page, ids);
    await lostAnswerAfterDaysIsNotSentAgain(page, ids);
  }, async () => {
    await page.evaluate(() => {
      if (window.connectionDropTest) window.connectionDropTest.restore();
    });
    await page.reload();
    await signInIfLoginShows(page);
    await untilReady(page);
    await search(page, '');
    await deleteFixture(page, ids);
    await page.reload();
    await untilReady(page);
  });
}
