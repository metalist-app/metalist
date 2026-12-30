import assert from 'node:assert/strict';
import { waitForAppFinished } from './browser-app-idle.mjs';

// Go from a scrolled list to a different result set. Record only the writes and
// reads needed for the first view. Suggestions and folder counts are independent.
export async function checkSearchDelivery(page) {
  const ids = await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const roots = [];
    for (let i = 0; i < 40; i++) {
      const {id} = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(id, '<p>deliverytest ' + i + '</p><p>' + 'visible text '.repeat(120) + '</p>', '');
      roots.unshift(id);
    }
    return roots;
  });
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitForAppFinished(page);
  await page.evaluate(() => window.scrollTo(0, 800));
  await page.waitForFunction(() => scrollY === 800);
  const paths = [];
  const observe = request => {
    const path = new URL(request.url()).pathname;
    if (/\/notes\/(view|tab-state\/(search|scroll))$/.test(path)) paths.push(path);
  };
  page.on('request', observe);
  const {snapshot, tabState, held} = await page.evaluate(async () => {
    const {syncSearchInputValue} = await import('/static/js/modules/mode-manager/services/search-input-service.js');
    const original = window.fetch;
    const answer = Promise.withResolvers();
    const previous = document.querySelector('#notes-container > .note');
    const top = previous.getBoundingClientRect().top;
    window.fetch = async (url, options) => {
      const response = await original(url, options);
      if (String(url).endsWith('/notes/view') && JSON.parse(options.body).search === '"deliverytest"') {
        window.fetch = original;
        const body = await response.clone().json();
        answer.resolve({ ...body, held: previous.isConnected && previous.getBoundingClientRect().top === top && scrollY === 800 });
      }
      return response;
    };
    const field = document.getElementById('search-input');
    field.focus();
    syncSearchInputValue(field, '"deliverytest"');
    field.dispatchEvent(new Event('input', {bubbles: true}));
    return await answer.promise;
  });
  page.off('request', observe);
  assert.equal(held, true, 'the old results stay in place through delivery');
  assert.deepEqual(paths, ['/api2/notes/view']);
  // Each of the first eight roots has 1,589 source characters including HTML.
  // Seven fit below 12,000 and the eighth crosses the target.
  assert.deepEqual(snapshot.rootIds, ids.slice(0, 8));
  assert.equal(snapshot.rootBandMargin, 8);
  assert.equal(snapshot.searchRootCountTotal, ids.length);
  assert.equal(tabState.tabs[tabState.activeTabId].searchQuery, '"deliverytest"');
  assert.equal(tabState.tabs[tabState.activeTabId].scrollY, 0);
  await waitForAppFinished(page);
  assert.equal(await page.evaluate(() => scrollY), 0);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForFunction(id => document.querySelector('#notes-container > .note:last-of-type')?.dataset.noteId === id,
    {}, ids.at(-1));
  assert.deepEqual(await page.$$eval('#notes-container > .note', rows => rows.map(row => row.dataset.noteId)), ids);
}
