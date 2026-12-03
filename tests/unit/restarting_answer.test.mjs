import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

import {
    classifyApiFailure,
    isNetworkTransportError,
} from '../../app/static/js/modules/api-failure-classification-service.js';
import {
    ServerRestarting,
    takingRestartAsLostConnection,
} from '../../app/static/js/modules/restarting-answer.js';

// While a hosted vault's container is stopped or starting, the service's proxy answers in its
// place: 503 with the JSON body {"restarting": true}. The page takes that as a lost connection
// (docs/ready-to-build/commit-and-shutdown-protocol.md §2.3; the maintainer, 2026-12-02).

const PAGE = 'https://notes.example.test/';
const JSON_TYPE = {'Content-Type': 'application/json'};

function answering(status, body, headers) {
    return async () => new Response(body, {status, headers});
}

function sentFrom(send, url) {
    return takingRestartAsLostConnection(send, PAGE)(url, {method: 'POST'});
}

test('the restarting answer fails the request as an unreachable server does', async () => {
    for (const body of ['{"restarting": true}', '{"restarting":true}', '{"restarting": true, "retry_after": 5}']) {
        const [outcome] = await Promise.allSettled([sentFrom(answering(503, body, JSON_TYPE), '/api2/notes/update')]);
        assert.equal(outcome.status, 'rejected', `the request was answered: ${body}`);
        const lost = outcome.reason;
        assert.ok(lost instanceof ServerRestarting);
        assert.equal(isNetworkTransportError(lost), true);
        // Not a request the caller cancelled: a change is sent again with its change ID.
        assert.notEqual(lost.name, 'AbortError');
        assert.equal(classifyApiFailure(lost, null).kind, 'network');
    }
    const withCharset = sentFrom(answering(503, '{"restarting": true}', {'Content-Type': 'application/json; charset=utf-8'}), '/api2/auth/status');
    await assert.rejects(withCharset, ServerRestarting);
});

test('any other answer reaches the caller as it was sent, its body unread', async () => {
    const others = [
        [503, '{"detail": "The files are being checked"}', JSON_TYPE],
        [503, '{"restarting": false}', JSON_TYPE],
        [503, '{"restarting": "true"}', JSON_TYPE],
        [503, 'true', JSON_TYPE],
        [503, '<html>Service Unavailable</html>', {'Content-Type': 'text/html'}],
        [503, '{"restarting": true}', {'Content-Type': 'text/plain'}],
        [503, '', {}],
        [502, '{"restarting": true}', JSON_TYPE],
        [500, '{"restarting": true}', JSON_TYPE],
        [200, '{"restarting": true}', JSON_TYPE],
    ];
    for (const [status, body, headers] of others) {
        const response = await sentFrom(answering(status, body, headers), '/api2/notes/update');
        assert.equal(response.status, status);
        assert.equal(await response.text(), body, `${status} ${body}`);
    }
});

test('only the page\'s own server restarts: another site\'s answer is its own', async () => {
    const response = await sentFrom(answering(503, '{"restarting": true}', JSON_TYPE), 'https://images.example.test/cat.png');
    assert.equal(response.status, 503);
    const fromARequest = takingRestartAsLostConnection(answering(503, '{"restarting": true}', JSON_TYPE), PAGE)(
        new Request('https://notes.example.test/api2/notes/update'), undefined,
    );
    await assert.rejects(fromARequest, ServerRestarting);
});

test('a request that fails by itself fails as before', async () => {
    const unreachable = new TypeError('Failed to fetch');
    const failing = sentFrom(async () => { throw unreachable; }, '/api2/notes/update');
    await assert.rejects(failing, error => error === unreachable);
});

test('the page takes the answer so from its first request on, the trail still seeing the 503', () => {
    const main = readFileSync(new URL('../../app/static/js/main.js', import.meta.url), 'utf8');
    const recorder = main.indexOf('\ninstallInputRecorder();');
    const restarting = main.indexOf('\ntakeRestartingAnswerAsLostConnection();');
    const overlay = main.indexOf('\ninstallGlobalErrorOverlay(');
    assert.ok(recorder !== -1 && recorder < restarting && restarting < overlay);
});
