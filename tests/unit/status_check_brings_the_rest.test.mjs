import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ApplicationState } from '../../app/static/js/modules/application-state.js';
import { firstSeenTimes } from '../../app/static/js/modules/mode-manager/services/background-work-seen.js';

// One status check a second brings the work the server does beside the user's and how the AI
// conversation stands; each was a request of its own (docs/design/hosted-search-stall.md).

function moduleSource(path) {
    return readFileSync(new URL(`../../app/static/js/modules/${path}`, import.meta.url), 'utf8')
        .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
}

function pollingWith(heard) {
    const dependencies = {
        ApplicationState,
        hearAiChat: (state, askedAtMs) => heard.push(['chat', state, askedAtMs]),
        hearBackgroundWork: (work, askedAtMs) => heard.push(['work', work, askedAtMs]),
        checkBackgroundWork: async () => { heard.push(['asked for the work']); },
    };
    return new Function(...Object.keys(dependencies),
        `${moduleSource('mode-manager/services/polling-service.js')}\nreturn { hearWhatGoesOnBeside };`)(...Object.values(dependencies));
}

test('the status answer hands on the work and the chat, asking for neither', async () => {
    const heard = [];
    await pollingWith(heard).hearWhatGoesOnBeside({ background_work: [], ai_chat: { mark: 'm' } }, 7);
    assert.deepEqual(heard, [['chat', { mark: 'm' }, 7], ['work', [], 7]]);
});

test('a vault being unlocked tells nothing of its chat yet', async () => {
    const heard = [];
    await pollingWith(heard).hearWhatGoesOnBeside({ background_work: [] }, 7);
    assert.deepEqual(heard, [['work', [], 7]]);
});

test('a server not restarted since the update is asked for the work as before', async () => {
    const heard = [];
    await pollingWith(heard).hearWhatGoesOnBeside({}, 7);
    assert.deepEqual(heard, [['asked for the work']]);
});

test('work done since an older answer was asked for does not show its card again', () => {
    const cards = [];
    const work = [{ key: 'import', label: 'Importing files', done: 1, total: 4, elapsedSeconds: 3 }];
    const dependencies = {
        ApplicationState, firstSeenTimes, workProgressParts: () => ({}),
        NotesAPI: {}, window: { setTimeout: () => 1 },
        FloatingMessages: { showWorkProgress: (key) => cards.push(['shown', key]), end: (key) => cards.push(['ended', key]) },
    };
    const { hearBackgroundWork } = new Function(...Object.keys(dependencies),
        `${moduleSource('mode-manager/services/background-work-cards.js')}\nreturn { hearBackgroundWork };`)(...Object.values(dependencies));
    hearBackgroundWork(work, 100);
    hearBackgroundWork([], 300);
    const cardsWhenDone = cards.length;
    hearBackgroundWork(work, 200);
    assert.equal(cards.length, cardsWhenDone, 'the answer asked for at 200 is older than the one shown');
    // Two checks within a clock's step (Firefox rounds its clock) are both taken.
    hearBackgroundWork([], 300);
});
