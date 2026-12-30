import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ApplicationState } from '../../app/static/js/modules/application-state.js';

// How the AI conversation stands comes with the app's status check: the page asked three things
// every second, one of them this (docs/design/hosted-search-stall.md, "One status check a second").
// The chat asks for itself while an answer is written, when another tab asks it to, and when the
// checks bring nothing.

const CHECK_MS = 1000;
const LIVELY_MS = 500;
// Three checks without a word.
const QUIET_MS = 3 * CHECK_MS;

const source = readFileSync(new URL('../../app/static/js/modules/ai-chat/ai-chat-live.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');

class AiApiError extends Error {}

const quiet = (mark) => ({ mark, isAnswering: false, waiting: [], question: null, composer: {} });
const answering = (mark) => ({ ...quiet(mark), isAnswering: true });

// Lets the answers' promise chains finish; the timers stand still.
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function following(t, firstState) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const page = { nowMs: 0, asked: [], shown: [], hear: null, askNow: null, isHidden: false, answer: async () => firstState, onShow: async () => {} };
    const dependencies = {
        ApplicationState, AiApiError,
        rethrowUnexpectedError: (error) => { if (!(error instanceof AiApiError)) throw error; },
        loadAiChatLive: () => { page.asked.push(page.nowMs); return page.answer(); },
        whenAiChatHeard: (listener) => { page.hear = listener; },
        whenAskedToCheckNow: (check) => { page.askNow = check; },
        statusCheckIntervalMs: () => CHECK_MS,
        window: { setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (id) => clearTimeout(id) },
        document: { get hidden() { return page.isHidden; } },
        performance: { now: () => page.nowMs },
    };
    const { followAiChatLive } = new Function(...Object.keys(dependencies),
        `${source}\nreturn { followAiChatLive };`)(...Object.values(dependencies));
    page.wait = async (ms) => { page.nowMs += ms; t.mock.timers.tick(ms); await settle(); };
    followAiChatLive(async (state, askedAtMs) => { page.shown.push([state.mark, askedAtMs]); await page.onShow(); });
    await settle();
    assert.deepEqual([page.asked, page.shown], [[0], [['first', 0]]], 'asked for once at the start');
    return page;
}

test('with nothing going on, the chat takes the status checks and asks nothing', async (t) => {
    const page = await following(t, quiet('first'));
    for (let check = 1; check <= 10; check += 1) {
        await page.wait(CHECK_MS);
        page.hear(quiet(`check ${check}`), page.nowMs);
        await settle();
    }
    assert.deepEqual(page.asked, [0]);
    assert.deepEqual(page.shown.at(-1), ['check 10', 10 * CHECK_MS]);
});

test('checks that leave the chat out, as from a server not yet restarted, make it ask for itself', async (t) => {
    const page = await following(t, quiet('first'));
    await page.wait(QUIET_MS - 1);
    assert.deepEqual(page.asked, [0]);
    await page.wait(1);
    assert.deepEqual(page.asked, [0, QUIET_MS]);
    await page.wait(QUIET_MS);
    assert.deepEqual(page.asked, [0, QUIET_MS, 2 * QUIET_MS]);
});

test('an answer being written is asked about every half second until it ends', async (t) => {
    const page = await following(t, quiet('first'));
    await page.wait(CHECK_MS);
    page.answer = async () => answering('writing');
    page.hear(answering('begun elsewhere'), page.nowMs);
    await settle();
    await page.wait(LIVELY_MS);
    await page.wait(LIVELY_MS);
    assert.deepEqual(page.asked, [0, 1500, 2000]);
    page.answer = async () => quiet('done');
    await page.wait(LIVELY_MS);
    assert.deepEqual(page.shown.at(-1), ['done', 2500]);
    await page.wait(QUIET_MS - 1);
    assert.deepEqual(page.asked, [0, 1500, 2000, 2500], 'then it waits for the checks again');
});

test('a check asked for before the chat\'s own answer never undoes it', async (t) => {
    const page = await following(t, quiet('first'));
    await page.wait(CHECK_MS);
    const checkAskedAtMs = page.nowMs;
    await page.wait(20);
    page.answer = async () => quiet('newer');
    page.askNow();
    await settle();
    page.hear(quiet('older'), checkAskedAtMs);
    await settle();
    assert.deepEqual(page.shown, [['first', 0], ['newer', 1020]]);
});

test('a check that comes while a state is being shown is left for the next one', async (t) => {
    const page = await following(t, quiet('first'));
    let finishShowing = null;
    page.onShow = () => new Promise((resolve) => { finishShowing = resolve; });
    page.hear(quiet('second'), 1);
    page.hear(quiet('third'), 2);
    finishShowing();
    await settle();
    assert.deepEqual(page.shown.map(([mark]) => mark), ['first', 'second']);
    page.hear(quiet('fourth'), 3);
    assert.deepEqual(page.shown.map(([mark]) => mark), ['first', 'second', 'fourth']);
});

test('another tab\'s change asked about while a state is being shown is asked for right after', async (t) => {
    const page = await following(t, quiet('first'));
    let finishShowing = null;
    page.onShow = () => new Promise((resolve) => { finishShowing = resolve; });
    page.hear(quiet('second'), 1);
    page.nowMs = 2;
    page.askNow();
    assert.deepEqual(page.asked, [0]);
    page.answer = async () => quiet('sent there');
    finishShowing();
    await settle();
    assert.deepEqual([page.asked, page.shown.at(-1)[0]], [[0, 2], 'sent there']);
});

test('a hidden tab shows nothing and asks nothing', async (t) => {
    const page = await following(t, quiet('first'));
    page.isHidden = true;
    page.hear(quiet('while hidden'), 1);
    await page.wait(QUIET_MS);
    assert.deepEqual([page.asked, page.shown], [[0], [['first', 0]]]);
});

test('a server out of reach is asked again later, and a bug is not hidden', async (t) => {
    const page = await following(t, quiet('first'));
    page.answer = async () => { throw new AiApiError('restarting'); };
    await page.wait(QUIET_MS);
    page.answer = async () => quiet('back');
    await page.wait(QUIET_MS);
    assert.deepEqual(page.shown.at(-1), ['back', 2 * QUIET_MS]);
});
