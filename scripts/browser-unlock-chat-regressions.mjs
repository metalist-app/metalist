import assert from 'node:assert/strict';
import {waitForAppFinished} from './browser-app-idle.mjs';

// Hold the responses, not a guessed number of seconds. A ready workspace must be usable
// even if the chat server never answers. The live poll may still fetch the conversation.
function holdChatOnLoad() {
  const paths = new Set(['/api2/ai/debug', '/api2/ai/session', '/api2/ai/chat/text-counts']);
  const pending = new Set();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const fetchRequest = window.fetch.bind(window);
  window.unlockChatTest = {pending, release};
  window.fetch = async (url, options) => {
    const response = await fetchRequest(url, options);
    const path = new URL(response.url).pathname;
    if (paths.has(path)) {
      pending.add(path);
      await held;
    }
    return response;
  };
}

async function placement(page) {
  return page.evaluate(() => {
    const first = document.querySelector('.note[data-note-id]');
    const {left, top, width} = first.getBoundingClientRect();
    return {id: first.dataset.noteId, left, top, width, scroll: window.scrollY,
      theme: getComputedStyle(document.body).backgroundColor};
  });
}

async function ready(page) {
  await page.waitForSelector('[data-app-ready="true"]');
  await page.waitForSelector('#login-page', {hidden: true});
}

async function editWhileChatWaits(page, expected) {
  await page.reload();
  await page.waitForFunction(() => window.unlockChatTest.pending.size > 0);
  await ready(page);
  assert.deepEqual(await placement(page), expected);
  const selector = `[data-note-id="${expected.id}"] > .note-content`;
  await page.click(selector);
  await page.waitForFunction(s => document.querySelector(s).isContentEditable, {}, selector);
  await page.keyboard.type('Ready!');
  const draft = await page.$eval(selector, n => n.textContent);
  assert.match(draft, /Ready!/);
  const editing = await placement(page);
  await page.evaluate(() => window.unlockChatTest.release());
  await waitForAppFinished(page);
  assert.deepEqual(await placement(page), editing);
  assert.equal(await page.$eval(selector, n => n.textContent), draft);
  assert.equal(await page.$eval(selector, n => n.isContentEditable), true);
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
}

async function openWhileChatWaits(page) {
  await page.reload();
  await page.waitForFunction(() => window.unlockChatTest.pending.has('/api2/ai/session'));
  await ready(page);
  await page.click('#chat-toggle-button');
  await page.waitForSelector('#ai-chat-input', {visible: true});
  await page.type('#ai-chat-input', 'question while opening');
  await page.evaluate(() => window.unlockChatTest.release());
  await page.waitForFunction(() => window.unlockChatTest.pending.has('/api2/ai/chat/text-counts'));
  assert.equal(await page.$eval('#ai-chat-input', n => n.value), 'question while opening');
  await page.$eval('#ai-chat-input', input => {
    input.value = '';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.blur();
  });
  await waitForAppFinished(page);
}

// The lock screen replaces the workspace. Deliver a real session response to its
// detached panel and check that the retired controller never adopts that reply.
async function retireBeforeReply(page) {
  await page.reload();
  await page.waitForFunction(() => window.unlockChatTest.pending.has('/api2/ai/session'));
  await ready(page);
  await page.evaluate(() => {
    document.getElementById('ai-chat-panel').remove();
    window.unlockChatTest.release();
  });
  await waitForAppFinished(page);
  assert.equal(await page.evaluate(async () => {
    const {AiChatPanel} = await import('/static/js/modules/ai-chat/ai-chat-panel-controller.js');
    return AiChatPanel._liveMark;
  }), '', 'a late session response belongs only to the retired panel');
}

export async function checkUnlockBeforeChat(page) {
  await page.bringToFront();
  await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const {id} = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(id, '<p>Unlock before chat</p>', '');
  });
  await page.reload();
  await ready(page);
  await waitForAppFinished(page);
  const expected = await placement(page);
  assert.equal(await page.$eval('#chat-toggle-button', b => b.getAttribute('aria-pressed')), 'false');
  const preload = await page.evaluateOnNewDocument(holdChatOnLoad);
  try {
    await editWhileChatWaits(page, expected);
    await retireBeforeReply(page);
    await openWhileChatWaits(page);
  } finally {
    await page.evaluate(() => window.unlockChatTest.release());
    await page.removeScriptToEvaluateOnNewDocument(preload.identifier);
  }
  const open = await placement(page);
  await page.reload();
  await ready(page);
  await waitForAppFinished(page);
  assert.equal(await page.$eval('#chat-toggle-button', b => b.getAttribute('aria-pressed')), 'true');
  assert.deepEqual(await placement(page), open);
  await page.click('#chat-toggle-button');
  await waitForAppFinished(page);
}
