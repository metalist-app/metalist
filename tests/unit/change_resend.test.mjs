import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

import {CHANGE_ID_HEADER, fetchChange, fetchImport} from '../../app/static/js/modules/change-resend.js';

// A change whose answer is lost is sent again with its change ID, and the server applies an ID
// once for as long as it remembers it (app/services/applied_changes.py). A suspended tab can wake
// long after that: sent again then, a new note was made twice (2026-12-25, models/README.md).

const SECOND_MS = 1000;
const HOUR_MS = 3600 * SECOND_MS;
const DAY_MS = 24 * HOUR_MS;
const START_MS = Date.UTC(2026, 11, 25, 12);
const URL_NEW_CHILD = '/api2/notes/note-1/new-child/';
const URL_IMPORT = '/api2/import/folder';
const MINUTE_MS = 60 * SECOND_MS;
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
    return sendingWith(t, answers, () => fetchChange(URL_NEW_CHILD, init));
}

function importing(t, answers) {
    return sendingWith(t, answers, () => fetchImport(URL_IMPORT, CHANGE));
}

function sendingWith(t, answers, send) {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: START_MS});
    const sent = [];
    const waiting = [...answers];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        sent.push({url, id: options.headers[CHANGE_ID_HEADER]});
        assert.ok(waiting.length > 0, 'sent more often than the test answers');
        return waiting.shift()();
    });
    const ended = Promise.allSettled([send()]).then(([outcome]) => outcome);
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

// An import works for as long as its files take, silently, and a proxy on the way gives up first:
// the hosted service's after 15 minutes (504), MetaList's own HTTPS address after 30 (502). The
// import goes on. The page said it had failed, and importing again brought everything in twice
// (2026-12-27).
function givesUp(status) {
    return () => new Response('', {status});
}

// An answer that comes only when the test says so, after the time it moves the clock by.
function heldFor(clockOf, ms, answer) {
    return async () => {
        await Promise.resolve();
        clockOf().setTime(Date.now() + ms);
        return answer();
    };
}

for (const status of [502, 504]) {
    test(`an import a proxy gave up on (${status}) is asked about again with its change ID`, async (t) => {
        const {sent, ended, clock} = importing(t, [givesUp(status), answers]);
        await settle();
        assert.equal(sent.length, 1);
        clock.tick(SECOND_MS);
        assert.equal((await ended).value.status, 200);
        assert.deepEqual(sent.map(({id}) => id), ['change-1', 'change-1']);
    });
}

test('an import of hours is asked about for as long as each wait is a long one', async (t) => {
    const clockOf = () => t.mock.timers;
    const cutOffs = Array.from({length: 12}, () => heldFor(clockOf, 15 * MINUTE_MS, givesUp(504)));
    const {sent, ended, clock} = importing(t, [...cutOffs, answers]);
    for (let asked = 0; asked < cutOffs.length; asked += 1) {
        await settle();
        clock.tick(SECOND_MS);
    }
    assert.equal((await ended).value.status, 200);
    assert.equal(sent.length, 13);
});

test('a connection that drops after each long wait is asked over again too', async (t) => {
    const clockOf = () => t.mock.timers;
    const cutOffs = Array.from({length: 6}, () => heldFor(clockOf, 5 * MINUTE_MS, losesAnswer));
    const {sent, ended, clock} = importing(t, [...cutOffs, answers]);
    for (let asked = 0; asked < cutOffs.length; asked += 1) {
        await settle();
        clock.tick(SECOND_MS);
    }
    assert.equal((await ended).value.status, 200);
    assert.equal(sent.length, 7);
});

test('a proxy that gives up at once four times over is an error: no server is at work', async (t) => {
    const {sent, ended, clock} = importing(t, Array.from({length: 4}, () => givesUp(504)));
    for (const pauseSeconds of [1, 2, 5]) {
        await settle();
        clock.tick(pauseSeconds * SECOND_MS);
    }
    assert.equal((await ended).value.status, 504);
    assert.equal(sent.length, 4);
});

test('an import is asked about for a day at most', async (t) => {
    const clockOf = () => t.mock.timers;
    const {sent, ended, clock} = importing(t, [heldFor(clockOf, DAY_MS, givesUp(504)), answers]);
    await settle();
    clock.tick(SECOND_MS);
    assert.equal((await ended).value.status, 504);
    assert.equal(sent.length, 1);
});

test('an import the server refused or failed is not sent again', async (t) => {
    const {sent, ended} = importing(t, [givesUp(500)]);
    assert.equal((await ended).value.status, 500);
    assert.equal(sent.length, 1);
});

test('a change that is no import takes a proxy\'s answer as the error it is', async (t) => {
    const {sent, ended} = sending(t, CHANGE, [givesUp(504)]);
    assert.equal((await ended).value.status, 504);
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
