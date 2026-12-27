import assert from 'node:assert/strict';

import {runThenCleanUp} from './suite-outcome.mjs';
import {installRequestMonitor, waitForAppFinished} from './browser-app-idle.mjs';
import {setFirstPasswordAndOpenLogin} from './browser-set-password.mjs';
import {pollUntil} from './browser-waits.mjs';

// A session that times out (docs/ui/state-handling.md, "A session that ends"; agreed 2026-12-27,
// after the hosted service found both on 0.39.1). The server's own idle timeout runs out, at its
// shortest, one minute, for four tabs of one browser at once:
// 1. "reading", in front and untouched: it goes to Session locked by itself. Before, its notes
//    stayed on screen until a click.
// 2. "typing", which lost its connection with unsaved text: once the server answers, the login
//    screen covers it, every other note has left the page, and the login saves the text, the notes
//    back around it and the caret where it was. Before, it went to Session locked and the text was lost.
// 3. "inWindow", the same for a note edited in a floating window.
// 4. "outdated", whose note was changed elsewhere before its login: the change stays, and the text
//    waits on the "Not saved" card.
// 5. "asleep", whose computer slept before the autosave: waking after the timeout, the save itself
//    is the first request refused. The text is kept and saved in the same way.

const PASSWORD = 'Session-timeout-only-password!2026';
const TAG = 'sessiontimeoutfixture';
const LOGIN_FIELD = '#login-panel[data-revealed="true"] #login-password';
const LOGIN_TIMEOUT_MS = 60000;
const CHECK_WAIT_MS = 12000;
const POLL_MS = 50;
// The autosave, 10 s after the typing, and the check that follows it.
const AUTOSAVE_WAIT_MS = 30000;
// The one-minute timeout, and the status check that finds it on a slow machine.
const TIMES_OUT_WITHIN_MS = 90000;
const NOT_SAVED_TEXT = 'Not saved: changed elsewhere';
const CHANGED_ELSEWHERE = 'Shopping, changed elsewhere';

async function openTab(browser, address) {
  const page = await browser.newPage();
  // Shown only: a request the timeout refused is one too, and an expected one (hasRedError).
  page.on('pageerror', error => console.error('TAB ERROR', error.message));
  await installRequestMonitor(page);
  await page.goto(address);
  await untilReady(page);
  return page;
}

async function untilReady(page) {
  await page.waitForSelector('[data-app-ready="true"]', {timeout: LOGIN_TIMEOUT_MS});
  await page.waitForFunction(() => getComputedStyle(document.getElementById('login-page')).display === 'none',
    {timeout: LOGIN_TIMEOUT_MS, polling: POLL_MS});
  await waitForAppFinished(page);
}

async function logIn(page) {
  await page.type('#login-password', PASSWORD);
  await page.click('#login-form button[type="submit"]');
}

// "Trip plan" with "Tickets" (and "Train" under it) and "Packing"; "Garden" with "Roses" and
// "Tulips"; "Shopping"; "Reading list".
async function createFixture(page) {
  return page.evaluate(async tag => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const write = (note, text) => NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>${text}</p>`, tag);
    const roots = {};
    for (const name of ['Reading list', 'Shopping', 'Garden', 'Trip plan']) {
      const root = await NotesAPI.createNote(null, '');
      await write(root, name);
      roots[name] = root.id;
    }
    const tickets = await NotesAPI.createChild(roots['Trip plan'], '');
    await write(tickets, 'Tickets');
    const train = await NotesAPI.createChild(tickets.id, '');
    await write(train, 'Train');
    const packing = await NotesAPI.createSibling(tickets.id, '');
    await write(packing, 'Packing');
    const roses = await NotesAPI.createChild(roots.Garden, '');
    await write(roses, 'Roses');
    const tulips = await NotesAPI.createSibling(roses.id, '');
    await write(tulips, 'Tulips');
    return {roots, shopping: roots.Shopping, garden: roots.Garden, tickets: tickets.id, roses: roses.id};
  }, TAG);
}

async function setIdleTimeout(page, minutes) {
  await page.evaluate(async minutes => {
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    const response = await fetch('/api2/auth/settings/session-timeout',
      {method: 'PUT', headers: buildSessionHeaders(true), body: JSON.stringify({idle_timeout_minutes: minutes})});
    if (!response.ok) throw new Error(`Setting the timeout failed: ${response.status}: ${await response.text()}`);
  }, minutes);
}

// Every request to MetaList fails as an unreachable server's does, until restored.
async function cutConnection(page) {
  await page.evaluate(() => {
    const pageFetch = window.fetch;
    window.sessionTimeoutTest = {restore: () => { window.fetch = pageFetch; }};
    window.fetch = async (resource, options) => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource), location.href);
      if (url.origin === location.origin) throw new TypeError('Failed to fetch');
      return pageFetch(resource, options);
    };
  });
}

// Answers as the server does once this page's sign-in has timed out, the save being the first request
// to hear it: the order of a computer that slept before the autosave. The login goes to the server.
async function timeOutAtTheNextSave(page) {
  await page.evaluate(() => {
    const pageFetch = window.fetch;
    const test = {hasRefusedSave: false, restore: () => { window.fetch = pageFetch; }};
    window.sessionTimeoutTest = test;
    const refused = () => new Response(JSON.stringify({detail: 'Authentication required'}),
      {status: 401, headers: {'Content-Type': 'application/json'}});
    window.fetch = async (resource, options) => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource), location.href);
      if (url.pathname.endsWith('/auth/login')) test.restore();
      if (url.origin !== location.origin || url.pathname.endsWith('/auth/login')) return pageFetch(resource, options);
      if (url.pathname.endsWith('/auth/status')) {
        const answer = await pageFetch(resource, options);
        if (!test.hasRefusedSave) return answer;
        return Response.json({...await answer.json(), authenticated: false, has_password: true, sign_in_timed_out: true});
      }
      if (test.hasRefusedSave) return refused();
      if (options?.method !== 'PUT' && options?.method !== 'POST' && options?.method !== 'PATCH') return pageFetch(resource, options);
      if (!url.pathname.includes('/notes/')) return pageFetch(resource, options);
      test.hasRefusedSave = true;
      return refused();
    };
  });
}

async function restoreConnection(page) {
  await page.evaluate(() => window.sessionTimeoutTest.restore());
}

// Clicks the end of the note's text, in the list or in a floating window, and types there once the
// connection is gone, so that the server has none of it.
async function typeWithoutConnection(page, noteId, inWindow, typed) {
  await typeAfter(page, {noteId, inWindow, typed, prepare: cutConnection});
}

async function typeAfter(page, {noteId, inWindow, typed, prepare}) {
  const point = await page.evaluate(({noteId, inWindow}) => {
    const root = inWindow ? document.querySelector('.floating-note-window').shadowRoot : document.getElementById('notes-container');
    const paragraph = root.querySelector(`.note[data-note-id="${noteId}"] > .note-content p`);
    const text = document.createRange();
    text.selectNodeContents(paragraph);
    const box = text.getBoundingClientRect();
    return {x: box.right - 2, y: box.top + box.height / 2};
  }, {noteId, inWindow});
  await page.mouse.click(point.x, point.y);
  await page.waitForFunction(async noteId => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.isEditing && mode.currentNoteId === noteId && !mode.isLoading;
  }, {timeout: CHECK_WAIT_MS, polling: POLL_MS}, noteId);
  await waitForAppFinished(page);
  await page.evaluate(() => {
    getSelection().selectAllChildren(document.activeElement.querySelector('p'));
    getSelection().collapseToEnd();
  });
  await prepare(page);
  await page.keyboard.type(typed);
}

// Where the user's attention is: the edited note, the caret and where the note is on screen.
function attention(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const selection = getSelection();
    const note = document.activeElement.closest('.note');
    return {
      editedNoteId: mode.isEditing ? mode.currentNoteId : null,
      focusedNoteId: note === null ? null : note.dataset.noteId,
      caretText: selection.anchorNode === null ? null : selection.anchorNode.textContent.replaceAll('\u00a0', ' '),
      caretOffset: selection.anchorOffset,
      top: note === null ? null : Math.round(note.getBoundingClientRect().top),
    };
  });
}

// The text of every note the page holds, on screen or not: the list's, and each window's both drawings.
function notesHeld(page) {
  return page.evaluate(() => {
    const texts = root => [...root.querySelectorAll('.note > .note-content')].map(content => content.textContent.replaceAll('\u00a0', ' '));
    const windows = [...document.querySelectorAll('.floating-note-window')].flatMap(host => texts(host.shadowRoot));
    return [...texts(document), ...windows].filter(text => text !== '').sort();
  });
}

function hasRedError(page) {
  return page.evaluate(() => document.getElementById('fatal-error-overlay') !== null);
}

function browserStorage(page) {
  return page.evaluate(() => JSON.stringify([{...sessionStorage}, {...localStorage}]));
}

function savedText(page, noteId) {
  return page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const answer = await NotesAPI.getFloatingNote(noteId, '');
    const holder = document.createElement('div');
    holder.innerHTML = answer.notes[noteId].content;
    return holder.textContent.replaceAll('\u00a0', ' ');
  }, noteId);
}

async function waitUntilSent(page) {
  await page.waitForFunction(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return mode.isConnected && !mode.isDirty && !mode.isLoading;
  }, {timeout: CHECK_WAIT_MS, polling: POLL_MS});
  await waitForAppFinished(page);
}

// The connection is back after the timeout: the login screen covers the page.
async function comesBackSignedOut(page, story, held, typed) {
  await page.bringToFront();
  await restoreConnection(page);
  await showsOnlyTheUnsavedNote(page, story, held, typed);
}

async function showsOnlyTheUnsavedNote(page, story, held, typed) {
  await page.waitForFunction(field => location.pathname === '/locked' || document.querySelector(field)?.checkVisibility() === true,
    {timeout: AUTOSAVE_WAIT_MS, polling: POLL_MS}, LOGIN_FIELD);
  assert.equal(new URL(page.url()).pathname, '/', `${story}: the page stays, with the login screen over it`);
  assert.equal(await page.evaluate(() => document.getElementById('main-app').checkVisibility()), false, `${story}: no note shows`);
  assert.deepEqual(await notesHeld(page), held, `${story}: only the note with unsaved text stays in the page`);
  assert.equal((await browserStorage(page)).includes(typed.trim()), false, `${story}: the unsaved text is not in the browser's storage`);
  assert.equal(await hasRedError(page), false, `${story}: no red error`);
}

async function readingLocksByItself(page) {
  assert.equal(await page.evaluate(() => document.hidden), false, 'reading: the untouched tab is in front');
  assert.ok((await notesHeld(page)).includes('Reading list'), 'reading: the notes show until the timeout');
  const path = await pollUntil(async () => new URL(page.url()).pathname, shown => shown === '/locked', TIMES_OUT_WITHIN_MS);
  assert.equal(path, '/locked', 'reading: with no click, the page goes to Session locked once the session has timed out');
}

async function typingIsSavedByTheLogin(page, ids, before, notesBefore) {
  await comesBackSignedOut(page, 'typing', ['Tickets to Lisbon'], ' to Lisbon');
  await logIn(page);
  await untilReady(page);
  await waitUntilSent(page);
  assert.equal(await savedText(page, ids.tickets), 'Tickets to Lisbon', 'typing: the login saves the text');
  const notes = await pollUntil(() => notesHeld(page), held => held.length === notesBefore.length, CHECK_WAIT_MS);
  assert.deepEqual(notes, notesBefore, 'typing: the notes are back');
  assert.deepEqual(await attention(page), before, 'typing: the note is still edited, where it was, with its caret');
}

async function windowTypingIsSavedByTheLogin(page, ids, before, notesBefore) {
  await logIn(page);
  await untilReady(page);
  await waitUntilSent(page);
  assert.equal(await savedText(page, ids.roses), 'Roses and thorns', 'in a window: the login saves the text');
  const notes = await pollUntil(() => notesHeld(page), held => held.length === notesBefore.length, CHECK_WAIT_MS);
  assert.deepEqual(notes, notesBefore, 'in a window: the notes are back, in the list and the window');
  assert.deepEqual(await attention(page), before, 'in a window: the note is still edited there, with its caret');
}

async function sleptBeforeTheAutosave(page, ids) {
  await typeAfter(page, {noteId: ids.shopping, inWindow: false, typed: ' bags', prepare: timeOutAtTheNextSave});
  const before = await attention(page);
  await showsOnlyTheUnsavedNote(page, 'asleep', ['Shopping bags'], ' bags');
  await logIn(page);
  await untilReady(page);
  await waitUntilSent(page);
  assert.equal(await savedText(page, ids.shopping), 'Shopping bags', 'asleep: the login saves the text');
  assert.deepEqual(await attention(page), before, 'asleep: the note is still edited, where it was, with its caret');
  const notes = await pollUntil(() => notesHeld(page), held => held.includes('Reading list'), CHECK_WAIT_MS);
  assert.ok(notes.includes('Reading list') && notes.includes('Train'), 'asleep: the notes are back');
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
}

async function outdatedTextIsRefused(page, ids) {
  await logIn(page);
  await untilReady(page);
  const cards = await pollUntil(() => page.evaluate(() => [...document.querySelectorAll('.floating-message')].map(card => ({
    text: card.querySelector('.floating-message-text').textContent,
    action: card.querySelector('.floating-message-action')?.textContent,
  }))), shown => shown.some(({text}) => text === NOT_SAVED_TEXT), CHECK_WAIT_MS);
  assert.ok(cards.some(({text, action}) => text === NOT_SAVED_TEXT && action === 'Copy'), `outdated: "${NOT_SAVED_TEXT}" offers the text`);
  await waitForAppFinished(page);
  assert.equal(await savedText(page, ids.shopping), CHANGED_ELSEWHERE, 'outdated: what was saved elsewhere stays');
  const notes = await pollUntil(() => notesHeld(page), held => held.includes('Trip plan') && held.includes(CHANGED_ELSEWHERE), CHECK_WAIT_MS);
  assert.ok(notes.includes(CHANGED_ELSEWHERE) && notes.includes('Trip plan'), 'outdated: the notes show as saved');
}

export async function checkSessionTimeout(reading, browser) {
  await setFirstPasswordAndOpenLogin(reading, PASSWORD);
  await logIn(reading);
  await untilReady(reading);
  const ids = await createFixture(reading);
  const address = new URL('/', reading.url()).href;
  const tabs = [];
  await runThenCleanUp('session timeout', async () => {
    await setIdleTimeout(reading, 1);
    for (let count = 0; count < 3; count += 1) tabs.push(await openTab(browser, address));
    const [typing, inWindow, outdated] = tabs;
    await outdated.bringToFront();
    await sleptBeforeTheAutosave(outdated, ids);
    await typing.bringToFront();
    // The other tab's change arrives with the status check.
    const typingShows = await pollUntil(() => notesHeld(typing), held => held.includes('Shopping bags'), CHECK_WAIT_MS);
    const typingNotes = typingShows.map(text => (text === 'Tickets' ? 'Tickets to Lisbon' : text)).sort();
    await typeWithoutConnection(typing, ids.tickets, false, ' to Lisbon');
    const typingBefore = await attention(typing);
    await inWindow.bringToFront();
    await inWindow.evaluate(async id => {
      const {openFloatingNote} = await import('/static/js/modules/mode-manager/services/floating-note-service.js');
      await openFloatingNote(id);
    }, ids.garden);
    await waitForAppFinished(inWindow);
    await typeWithoutConnection(inWindow, ids.roses, true, ' and thorns');
    const windowBefore = await attention(inWindow);
    await outdated.bringToFront();
    await typeWithoutConnection(outdated, ids.shopping, false, ' for Friday');
    await reading.bringToFront();
    await reading.reload();
    await untilReady(reading);

    await readingLocksByItself(reading);

    // Every tab meets the timeout before the first login gives the browser a sign-in again.
    await comesBackSignedOut(outdated, 'outdated', ['Shopping bags for Friday'], ' for Friday');
    // The window's own read-only drawing is empty until editing leaves it, as the list's copy is.
    await comesBackSignedOut(inWindow, 'in a window', ['Roses and thorns'], ' and thorns');
    await typingIsSavedByTheLogin(typing, ids, typingBefore, typingNotes);
    await typing.evaluate(async ({noteId, text, tag}) => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      await NotesAPI.saveNoteAtCurrentRevision(noteId, `<p>${text}</p>`, tag);
    }, {noteId: ids.shopping, text: CHANGED_ELSEWHERE, tag: TAG});
    await inWindow.bringToFront();
    const everyNote = ['Garden', 'Packing', 'Reading list', 'Roses and thorns', CHANGED_ELSEWHERE, 'Tickets to Lisbon', 'Train', 'Trip plan', 'Tulips'];
    // The list's own notes, and the window's Garden, Roses and Tulips.
    await windowTypingIsSavedByTheLogin(inWindow, ids, windowBefore, [...everyNote, 'Garden', 'Roses and thorns', 'Tulips'].sort());
    await outdated.bringToFront();
    await outdatedTextIsRefused(outdated, ids);
    for (const tab of tabs) assert.equal(await hasRedError(tab), false, 'no tab met a red error');
  }, async () => {
    for (const tab of tabs) await tab.close({runBeforeUnload: false});
    await reading.bringToFront();
    await reading.goto(address);
    await reading.waitForSelector(`${LOGIN_FIELD}, [data-app-ready="true"]`, {timeout: LOGIN_TIMEOUT_MS});
    if (await reading.evaluate(field => document.querySelector(field)?.checkVisibility() === true, LOGIN_FIELD)) await logIn(reading);
    await untilReady(reading);
    await setIdleTimeout(reading, 0);
    await reading.evaluate(async ids => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of ids) await NotesAPI.deleteNote(id);
    }, Object.values(ids.roots));
  });
}
