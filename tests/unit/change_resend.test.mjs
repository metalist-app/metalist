import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

import {CHANGE_ID_HEADER, fetchChange} from '../../app/static/js/modules/change-resend.js';

// A change whose answer is lost is sent again with its change ID, and the server applies an ID
// once for as long as it remembers it (app/services/applied_changes.py). A suspended tab can wake
// long after that: sent again then, a new note was made twice (2026-12-25, models/README.md).

const SECOND_MS = 1000;
const HOUR_MS = 3600 * SECOND_MS;
const DAY_MS = 24 * HOUR_MS;
const START_MS = Date.UTC(2026, 11, 25, 12);
const URL_NEW_CHILD = '/api2/notes/note-1/new-child/';
const CHANGE = {method: 'POST', headers: {[CHANGE_ID_HEADER]: 'change-1'}, body: '{}'};
// The editor's save: checked by the revision it was based on, not by an ID.
const SAVE = {method: 'PUT', headers: {}, body: '{"baseRevision":3}'};

function lost() {
    return new TypeError('Failed to fetch');
}

// Lets every promise already settled run on, up to the next timer or request.
async function settle() {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

// Sends `init` with a clock the test moves. Each answer is one of `answers`, in order.
function sending(t, init, answers) {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: START_MS});
    const sent = [];
    const waiting = [...answers];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        sent.push({url, id: options.headers[CHANGE_ID_HEADER]});
        assert.ok(waiting.length > 0, 'sent more often than the test answers');
        return waiting.shift()();
    });
    const ended = Promise.allSettled([fetchChange(URL_NEW_CHILD, init)]).then(([outcome]) => outcome);
    return {sent, ended, clock: t.mock.timers};
}

const losesAnswer = () => { throw lost(); };
const answers = () => new Response('{}', {status: 200});

test('a change whose answer is lost is sent again with its change ID', async (t) => {
    const {sent, ended, clock} = sending(t, CHANGE, [losesAnswer, answers]);
    await settle();
    assert.equal(sent.length, 1);
    clock.tick(SECOND_MS);
    assert.equal((await ended).status, 'fulfilled');
    assert.deepEqual(sent.map(({id}) => id), ['change-1', 'change-1']);
});

test('a laptop closed overnight still sends its change when it wakes', async (t) => {
    const {sent, ended, clock} = sending(t, CHANGE, [losesAnswer, answers]);
    await settle();
    clock.tick(12 * HOUR_MS);
    assert.equal((await ended).status, 'fulfilled');
    assert.equal(sent.length, 2);
});

test('a tab that wakes days later does not send the change again', async (t) => {
    const {sent, ended, clock} = sending(t, CHANGE, [losesAnswer, answers]);
    await settle();
    clock.tick(8 * DAY_MS);
    const outcome = await ended;
    assert.equal(sent.length, 1, 'the server may have forgotten the change: sent again, it applies twice');
    // As when the server can't be reached: the command fails and the page reads what is there.
    assert.equal(outcome.status, 'rejected');
    assert.equal(outcome.reason.message, lost().message);
});

test('the limit is one day, to the millisecond', async (t) => {
    const {sent, ended, clock} = sending(t, CHANGE, [losesAnswer, answers]);
    await settle();
    clock.tick(DAY_MS);
    assert.equal((await ended).status, 'fulfilled');
    assert.equal(sent.length, 2);
});

test('one millisecond past the limit the change is held', async (t) => {
    const {sent, ended, clock} = sending(t, CHANGE, [losesAnswer, answers]);
    await settle();
    clock.tick(DAY_MS + 1);
    assert.equal((await ended).status, 'rejected');
    assert.equal(sent.length, 1);
});

test('the age counts from the first request, not from the last', async (t) => {
    const {sent, ended, clock} = sending(t, CHANGE, [losesAnswer, losesAnswer, answers]);
    await settle();
    clock.tick(20 * HOUR_MS);
    await settle();
    assert.equal(sent.length, 2);
    clock.tick(20 * HOUR_MS);
    assert.equal((await ended).status, 'rejected');
    assert.equal(sent.length, 2);
});

test('a first request that fails only after days is not sent again', async (t) => {
    let fail = null;
    const {sent, ended, clock} = sending(t, CHANGE, [
        () => new Promise((_resolve, reject) => { fail = () => reject(lost()); }), answers,
    ]);
    await settle();
    clock.tick(8 * DAY_MS);
    fail();
    await settle();
    clock.tick(SECOND_MS);
    assert.equal((await ended).status, 'rejected');
    assert.equal(sent.length, 1);
});

test('a clock set back leaves the age unknown, so the change is held', async (t) => {
    const {sent, ended, clock} = sending(t, CHANGE, [losesAnswer, answers]);
    await settle();
    // The computer's clock alone: the pause still ends after its second.
    t.mock.method(Date, 'now', () => START_MS - DAY_MS);
    clock.tick(SECOND_MS);
    assert.equal((await ended).status, 'rejected');
    assert.equal(sent.length, 1);
});

test('a save without a change ID is sent again however old: its revision protects it', async (t) => {
    const {sent, ended, clock} = sending(t, SAVE, [losesAnswer, answers]);
    await settle();
    clock.tick(8 * DAY_MS);
    assert.equal((await ended).status, 'fulfilled');
    assert.equal(sent.length, 2);
});

test('an unreachable server is tried four times, then the change fails', async (t) => {
    const {sent, ended, clock} = sending(t, CHANGE, [losesAnswer, losesAnswer, losesAnswer, losesAnswer]);
    for (const pauseSeconds of [1, 2, 5]) {
        await settle();
        clock.tick(pauseSeconds * SECOND_MS);
    }
    assert.equal((await ended).status, 'rejected');
    assert.equal(sent.length, 4);
});

test('a request the caller cancelled is not sent again', async (t) => {
    const cancelled = () => { throw new DOMException('cancelled', 'AbortError'); };
    const {sent, ended} = sending(t, CHANGE, [cancelled]);
    assert.equal((await ended).reason.name, 'AbortError');
    assert.equal(sent.length, 1);
});

test('the server remembers a change for days longer than the page may send it again', () => {
    const server = readFileSync(new URL('../../app/services/applied_changes.py', import.meta.url), 'utf8');
    const kept = /^CHANGE_ID_RETENTION_DAYS = (\d+)$/m.exec(server);
    assert.notEqual(kept, null, 'the server says how long it keeps change IDs');
    const page = readFileSync(new URL('../../app/static/js/modules/change-resend.js', import.meta.url), 'utf8');
    const resent = /^const RESEND_WITHIN_DAYS = (\d+);$/m.exec(page);
    assert.notEqual(resent, null, 'the page says how long it may send a change again');
    // Days to spare, for a clock that runs wrong and a request held up on its way.
    assert.ok(Number(kept[1]) - Number(resent[1]) >= 6, `kept ${kept[1]} days, sent again within ${resent[1]}`);
});
