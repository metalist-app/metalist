import assert from 'node:assert/strict';
import { waitForAppFinished } from './browser-app-idle.mjs';

// Long chats (docs/ui/ai-chat.md): the AI summarizes earlier turns by itself, at Send, when the
// chat outgrows its budget; the user has no command for it (the maintainer, 2026-12-06: Summarize
// Now was removed). The history meter shows how full the history is; a summary's entry sits after
// the last turn it replaced, and opening it keeps its header line in place.
//
// The page stands in for the server's chat: a transcript of answered turns, and a summary made
// as Send's automatic one would make it.

const TURN_COUNT = 6;
const LONG_ANSWER_SENTENCES = 12;

async function installFakeServer(page) {
    await page.evaluate(async ({turnCount, sentences}) => {
        const {AiChatPanel} = await import('/static/js/modules/ai-chat/ai-chat-panel-controller.js');
        const {stateValuesEqual} = await import('/static/js/modules/application-state.js');
        const {provider, model} = AiChatPanel._getSettings();
        const groups = [{provider, label: 'OpenAI', models: [model]}];
        if (!stateValuesEqual(AiChatPanel._modelGroups, groups)) AiChatPanel._modelGroups = groups;
        AiChatPanel._syncSettingsControls();
        const fake = {originalFetch: window.fetch, transcript: [], summaries: [], chats: 0};
        window.chatSummaryTest = fake;
        const message = (id, role, content) => ({
            id, role, content, rendered_content: role === 'assistant' ? `<p>${content}</p>` : '',
            thinking: '', rendered_thinking: '', status: 'complete', error: '', provider: 'openai', model,
            visibility: 'sent', activities: [],
        });
        fake.addTurn = (number) => fake.transcript.push(
            message(`user-${number}`, 'user', `Question ${number}`),
            message(`assistant-${number}`, 'assistant', `Answer ${number}. ${'A long sentence of the answer. '.repeat(sentences)}`),
        );
        for (let number = 1; number <= turnCount; number += 1) fake.addTurn(number);
        const json = (body, status) => new Response(JSON.stringify(body), {
            status, headers: {'Content-Type': 'application/json'},
        });
        window.fetch = async (url, options) => {
            const path = new URL(url, location.href).pathname;
            const method = options && options.method ? options.method : 'GET';
            if (path === '/api2/ai/session' && method === 'GET') {
                return json({
                    messages: [...fake.transcript], summaries: [...fake.summaries],
                    mark: AiChatPanel._liveMark, text_counts: {sent_bytes: 0, received_bytes: 0},
                }, 200);
            }
            if (path === '/api2/ai/session' && method === 'DELETE') {
                fake.transcript.splice(0);
                fake.summaries.splice(0);
                return json({message: 'Chat cleared'}, 200);
            }
            if (path === '/api2/ai/history-meter') {
                // A token per four characters of what the AI still sees directly.
                const sent = fake.transcript.filter(shown => shown.visibility === 'sent');
                const turnTokens = Math.round(sent.reduce((total, shown) => total + shown.content.length, 0) / 4);
                return json({
                    summary_tokens: fake.summaries.length > 0 ? 50 : 0, turn_count: sent.length / 2,
                    turn_tokens: turnTokens, action_tokens: 0, budget_tokens: 32000, context_tokens: 1050000,
                    last_request: {total: 48200, instructions: 9800, history: 13400, this_turn: 25000},
                }, 200);
            }
            if (path === '/api2/ai/chat') {
                fake.chats += 1;
                return json({detail: 'No Send expected'}, 409);
            }
            return fake.originalFetch(url, options);
        };
        // The server's automatic summary at Send: every turn so far becomes one entry.
        fake.summarize = () => {
            for (const shown of fake.transcript) shown.visibility = 'summarized';
            fake.summaries.push({
                id: `summary-${fake.summaries.length + 1}`, content: 'The chat so far, in short.',
                rendered_content: '<ul><li>The chat so far, in short.</li><li>Second point.</li></ul>',
                after_message_id: fake.transcript.at(-1).id, visibility: 'sent',
            });
        };
        await AiChatPanel._loadSession({shouldScrollToBottom: true, isForChangeElsewhere: false});
    }, {turnCount: TURN_COUNT, sentences: LONG_ANSWER_SENTENCES});
}

function menuLabels(page) {
    return page.$$eval('.context-menu.is-visible button', buttons => buttons
        .filter(button => button.getClientRects().length).map(button => button.textContent.trim()));
}

// The menu is read once it shows: Firefox draws it a moment later (CI, 2026-11-04). The answer is
// in view and still first: a click scrolls it there itself, and that scroll's event, a frame after
// the menu opened, closes the menu as any scroll does (Linux, 2026-11-15).
async function rightClickAnswer(page, messageId) {
    const selector = `[data-message-id="${messageId}"] .ai-chat-message-content`;
    await page.evaluate(selector => new Promise(resolve => {
        document.querySelector(selector).scrollIntoView({block: 'nearest'});
        requestAnimationFrame(() => requestAnimationFrame(resolve));
    }), selector);
    await page.click(selector, {button: 'right'});
    await page.waitForSelector('.context-menu.is-visible button', {visible: true});
}

// Where an element's top and bottom sit, measured from the top of the chat's scroll area,
// and `end`: where the last item's bottom sits when the chat is scrolled to its end (above
// the chat's bottom padding).
function placeInChat(page, selector) {
    return page.evaluate(selector => {
        const chat = document.getElementById('ai-chat-messages');
        const box = chat.getBoundingClientRect();
        const element = document.querySelector(selector).getBoundingClientRect();
        const end = box.height - parseFloat(getComputedStyle(chat).paddingBottom);
        return {top: element.top - box.top, bottom: element.bottom - box.top, end};
    }, selector);
}

export async function checkAiChatSummary(page) {
    await page.evaluate(async () => {
        const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
        await CommandPalette.applyPreference('pref.show_ai_chat', true);
    });
    await page.waitForFunction(async () => {
        const {AiChatPanel} = await import('/static/js/modules/ai-chat/ai-chat-panel-controller.js');
        return !AiChatPanel._isLoadingModels;
    });
    await installFakeServer(page);
    try {
        const latest = `assistant-${TURN_COUNT}`;

        // The history meter sits above the message box and shows how full the history is.
        await page.waitForSelector('#ai-chat-history-meter:not([hidden])');
        const meterBefore = await page.$eval('.ai-chat-history-meter-label', node => node.textContent);
        assert.match(meterBefore, /^History [1-9]\d*%$/, 'the meter shows the history taken');
        await page.hover('#ai-chat-history-meter');
        const details = await page.$eval('.ai-chat-history-meter-details', node => ({
            shown: getComputedStyle(node).display !== 'none',
            rows: [...node.querySelectorAll('.ai-chat-history-meter-row > span:first-child')].map(cell => cell.textContent),
        }));
        assert(details.shown, 'hovering the meter shows its breakdown');
        assert.deepEqual(details.rows, ['Summary', `Turns (${TURN_COUNT})`, "Agent's records", 'Free until summary',
            'Last request', 'Instructions', 'History', 'Question, notes and pages']);
        await page.mouse.move(0, 0);
        const chatBox = await page.$eval('#ai-chat-messages', node => node.getBoundingClientRect().height);

        // An answer's menu has Copy Response only: summarizing is the AI's, at Send.
        await rightClickAnswer(page, latest);
        assert.deepEqual(await menuLabels(page), ['Copy Response'], 'no Summarize Now');
        await page.keyboard.press('Escape');

        // A summary made at Send: its entry sits right after the last turn it replaced.
        await page.evaluate(async () => {
            window.chatSummaryTest.summarize();
            const {AiChatPanel} = await import('/static/js/modules/ai-chat/ai-chat-panel-controller.js');
            await AiChatPanel._loadSession({shouldScrollToBottom: true, isForChangeElsewhere: false});
        });
        await waitForAppFinished(page);
        const entry = await placeInChat(page, '[data-summary-id="summary-1"]');
        const latestAfter = await placeInChat(page, `[data-message-id="${latest}"]`);
        assert(latestAfter.bottom < entry.top, 'the entry sits after the latest turn it replaced');
        assert.equal(await page.$eval(`[data-message-id="${latest}"]`, node => node.classList.contains('is-summarized')), true,
            'the summarized turns stay on screen, marked');
        const meterAfter = await page.$eval('.ai-chat-history-meter-label', node => node.textContent);
        assert.equal(meterAfter, 'History 0%', 'after the summary only the short summary is left');
        assert.equal(await page.$eval('#ai-chat-messages', node => node.getBoundingClientRect().height), chatBox,
            'the meter updating moves nothing');

        // Opening the entry keeps its header line where it is.
        const headerBefore = await placeInChat(page, '[data-summary-id="summary-1"] > summary');
        await page.click('[data-summary-id="summary-1"] > summary');
        await waitForAppFinished(page);
        const headerAfter = await placeInChat(page, '[data-summary-id="summary-1"] > summary');
        assert.equal(Math.round(headerAfter.top), Math.round(headerBefore.top), 'opening the entry keeps its header line still');
        await page.click('[data-summary-id="summary-1"] > summary');

        // The entry's own menu copies it, and has nothing else.
        await page.click('[data-summary-id="summary-1"] > summary', {button: 'right'});
        await page.waitForSelector('.context-menu.is-visible button', {visible: true});
        assert.deepEqual(await menuLabels(page), ['Copy Response'], "the entry's menu: Copy Response only");
        await page.keyboard.press('Escape');
    } finally {
        await page.evaluate(() => { window.fetch = window.chatSummaryTest.originalFetch; delete window.chatSummaryTest; });
    }
    console.log('PASS a summary made at Send shows after its turns, opens in place; no Summarize Now');
}
