import { waitForAppFinished } from './browser-app-idle.mjs';

// What an action sends, for the suites that count requests (docs/design/
// differential-view-protocol.md, "Changes and their view in one request"). Over a network every
// request an action waits for is a delay of its own, so an action sends one.

export const FOLDERS = '/api2/virtual-folders';
export const CHANGES = '/api2/notes/changes-view';

// Sent on its own schedule, with no action waiting for it: the checks for other views' changes, for
// the server's own work and for the AI's answer, the sign-in kept while in use, the count of unused
// files after a start, the tab's scroll position, and the formula or diagram preview that follows
// the caret.
const BACKGROUND = /\/(status|background-work|chat\/live|auth\/sessions|files\/unused|scroll|edit-preview)$/;

// A request with several changes reads as "changes: save, undo"; any other as its address.
function describe(request) {
  const path = new URL(request.url()).pathname;
  if (path !== CHANGES) return path;
  const {changes} = JSON.parse(request.postData());
  return `changes: ${changes.map(change => change.kind).join(', ')}`;
}

/**
 * Gives the page `window.__storesTypedText(url, options)`, for a suite that holds a save back: whether
 * a request stores the edited note's text, alone (the autosave) or before an action's changes.
 */
export async function installSaveRequestCheck(page) {
  await page.evaluate(() => {
    window.__storesTypedText = (url, options) => {
      if (url.endsWith('/save')) return true;
      if (!url.endsWith('/notes/changes-view')) return false;
      return JSON.parse(options.body).changes.some(change => change.kind === 'save');
    };
  });
}

/** Every request to MetaList's server that `act` led to, in the order sent. */
export async function requestsOf(page, act) {
  await waitForAppFinished(page);
  const requests = [];
  function observe(request) {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api2/') && !BACKGROUND.test(path)) requests.push(describe(request));
  }
  page.on('request', observe);
  try {
    await act();
    await waitForAppFinished(page);
    return requests;
  } finally {
    page.off('request', observe);
  }
}

/** Clicks at the end of a note's text, which opens it for editing. */
export async function clickInto(page, noteId) {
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

export async function pressShortcut(page, key, modifiers) {
  for (const modifier of modifiers) await page.keyboard.down(modifier);
  await page.keyboard.press(key);
  for (const modifier of [...modifiers].reverse()) await page.keyboard.up(modifier);
}

/** Holds the next request with changes until released: `await releaseChanges(page)`. */
export async function holdNextChanges(page) {
  await page.evaluate(address => {
    const realFetch = window.fetch;
    const hold = {isWaiting: false, release: null};
    const released = new Promise(resolve => { hold.release = resolve; });
    window.heldChanges = hold;
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.endsWith(address)) {
        window.fetch = realFetch;
        hold.isWaiting = true;
        await released;
      }
      return realFetch(input, init);
    };
  }, CHANGES);
}

export async function untilChangesHeld(page) {
  await page.waitForFunction(() => window.heldChanges.isWaiting);
}

export async function releaseChanges(page) {
  await page.evaluate(() => window.heldChanges.release());
}

/** The answer to the next request with changes is lost on its way back; counts what is sent. */
export async function loseNextChangesAnswer(page) {
  await page.evaluate(address => {
    const realFetch = window.fetch;
    window.changesSent = 0;
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (!url.endsWith(address)) return realFetch(input, init);
      window.changesSent += 1;
      const answer = await realFetch(input, init);
      if (window.changesSent > 1) return answer;
      throw new TypeError('Failed to fetch');
    };
  }, CHANGES);
}

/** The text a note shows, as the reader sees it. */
export function textOf(page, noteId) {
  return page.evaluate(noteId => (
    document.querySelector(`.note[data-note-id="${noteId}"] > .note-content`).innerText.trim()
  ), noteId);
}

/** The note being edited, or null. */
export function editedNoteId(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return ModeContextInstance.isEditing ? ModeContextInstance.currentNoteId : null;
  });
}

/** The text the server has for a note. */
export function storedTextOf(page, noteId) {
  return page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const {html} = await NotesAPI.getNoteFullscreen(noteId);
    const box = document.createElement('div');
    box.innerHTML = html;
    return box.innerText.trim();
  }, noteId);
}
