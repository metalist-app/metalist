import assert from 'node:assert/strict';
import { waitForAppFinished } from './browser-app-idle.mjs';

// No AI set up (the maintainer, 2026-12-07: "first time open AI tab, ask to setup API key, or
// have a prominent button or link to bring you to that menu"; docs/ui/ai-chat.md, "No AI set
// up"). The chat shows "No AI is set up." and Set Up AI… between its messages and its message
// box; the button opens AI Agent Settings on Keys. A Send refused because no AI is set up keeps
// its reason above the card. Saving a key there hides the card as the dialog closes; without a key again, the
// card is back the next time the chat opens. Nothing pops up and nothing is remembered.

const TEST_KEY = 'sk-browser-suite-made-up-key';

async function idle(page) {
  await waitForAppFinished(page);
}

async function setTestKey(page, isSet) {
  await page.evaluate(async ({isSet, key}) => {
    const api = await import('/static/js/modules/ai-chat/ai-chat-api.js');
    if (isSet) await api.saveAiCredential('openai', key);
    else await api.clearAiCredential('openai');
  }, {isSet, key: TEST_KEY});
}

async function showChat(page, isShown) {
  await page.evaluate(async isShown => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.applyPreference('pref.show_ai_chat', isShown);
  }, isShown);
  await idle(page);
}

// The card, the last message and the message box, where the page shows them.
async function chatState(page) {
  return page.evaluate(() => {
    const card = document.getElementById('ai-chat-setup');
    const messages = document.querySelectorAll('#ai-chat-messages .ai-chat-message');
    const last = messages.length === 0 ? null : messages[messages.length - 1];
    const box = (element) => {
      const rect = element.getBoundingClientRect();
      return {top: rect.top, bottom: rect.bottom};
    };
    return {
      isCardShown: !card.hidden && card.getBoundingClientRect().height > 0,
      cardText: card.querySelector('.ai-chat-setup-text').textContent,
      buttonText: document.getElementById('ai-chat-setup-button').textContent,
      card: box(card),
      lastMessage: last === null ? null : {...box(last), text: last.textContent},
      composer: box(document.getElementById('ai-chat-form')),
    };
  });
}

async function noKeyCase(page) {
  await setTestKey(page, false);
  await showChat(page, false);
  await showChat(page, true);
  const shown = await chatState(page);
  assert.equal(shown.isCardShown, true, 'no AI set up: the card shows');
  assert.equal(shown.cardText, 'No AI is set up.');
  assert.equal(shown.buttonText, 'Set Up AI…');
  assert.equal(shown.card.bottom, shown.composer.top, 'the card sits right above the message box');
}

async function refusedSendCase(page) {
  await page.click('#ai-chat-input');
  await page.keyboard.type('hello');
  await page.click('#ai-chat-send');
  await page.waitForFunction(() => /not set up/.test(document.getElementById('ai-chat-messages').textContent));
  await idle(page);
  const refused = await chatState(page);
  assert.match(refused.lastMessage.text, /The AI is not set up/);
  assert.equal(refused.isCardShown, true, 'the card stays under the refusal');
  assert(refused.lastMessage.bottom <= refused.card.top, 'the refusal is above the card');
}

async function buttonCase(page) {
  await page.click('#ai-chat-setup-button');
  await page.waitForSelector('#ai-agent-settings-modal #ai-agent-api-key', {visible: true});
  // The dialog draws again once it knows whether a key is saved; type after that, as a person does.
  await idle(page);
  assert.equal(await page.$eval('#ai-agent-section-keys', tab => tab.getAttribute('aria-selected')), 'true',
    'Set Up AI… opens AI Agent Settings on Keys');
  // Saving a key there: the card is gone once the dialog closes.
  await page.type('#ai-agent-api-key', TEST_KEY);
  await page.click('#ai-agent-key-save');
  await idle(page);
  await page.keyboard.press('Escape');
  await idle(page);
  assert.equal((await chatState(page)).isCardShown, false, 'a key saved: no card');
}

async function keyRemovedCase(page) {
  await setTestKey(page, false);
  await showChat(page, false);
  await showChat(page, true);
  assert.equal((await chatState(page)).isCardShown, true, 'without a key again, the card is back when the chat opens');
}

export async function checkAiSetup(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  const failures = [];
  for (const setupCase of [noKeyCase, refusedSendCase, buttonCase, keyRemovedCase]) {
    try {
      await setupCase(page);
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push(`${setupCase.name}: ${error.message}`);
    }
  }
  await setTestKey(page, false);
  await showChat(page, false);
  assert.deepEqual(failures, [], failures.join('\n'));
}
