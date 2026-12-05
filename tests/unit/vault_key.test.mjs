// The page derives the vault's key (docs/future-plans/browser-derives-vault-key.md): the same
// Argon2id as the server's, and requests that carry what was derived, never the password.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import {
    argon2idFrom, newPasswordDerived, readKeySettings, vaultKey,
} from '../../app/static/js/modules/vault-key.js';
import { passwordRequests } from '../../app/static/js/modules/password-requests.js';
import { UserInputRejected } from '../../app/static/js/modules/expected-errors.js';

const require = createRequire(import.meta.url);
const vendored = require('../../app/static/js/vendor/hash-wasm-argon2-4.13.0.min.js');
const zxcvbn = require('../../app/static/js/vendor/zxcvbn-4.4.2.js');
const argon2id = argon2idFrom(vendored);

// What the server derives for these inputs (argon2-cffi: Argon2id, 64 MiB, 3 passes, 4 lanes,
// 32 bytes, salt 00..1f), computed there on 2026-11-29.
const PASSWORD = 'aQ7!mZ2#vL9@xR4';
const SERVER_KEY = '95224c6a6569666fa700fbd5f924454d2d3c7148d943250812e70c6342bdb7df';
const UNICODE_PASSWORD = 'pässwörd ✓ 密码';
const SERVER_UNICODE_KEY = '7b484f93b8ed6ec216980e1d1d07c0d5ae556b3be387e7289cbce960cc2072dc';
const SALT_HEX = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, '0')).join('');
const NEW_SETTINGS = { time_cost: 3, memory_cost_kib: 65536, parallelism: 4, salt_bytes: 32 };
const SERVED = {
    has_password: true, algorithm: 'ARGON2ID', key_bytes: 32, key_salt: SALT_HEX, key_time_cost: 3,
    memory_cost_kib: 65536, parallelism: 4, new_password: NEW_SETTINGS,
};
const NO_PASSWORD_YET = { ...SERVED, has_password: false, key_salt: null, key_time_cost: null };

test('the page derives the same key as the server, for any text', async () => {
    const settings = readKeySettings(SERVED);
    assert.equal(await vaultKey(PASSWORD, settings, argon2id), SERVER_KEY);
    assert.equal(await vaultKey(UNICODE_PASSWORD, settings, argon2id), SERVER_UNICODE_KEY);
    // A password typed with combining marks is derived as typed, as the server would: not normalized.
    const decomposed = 'pässword';
    assert.notEqual(await vaultKey(decomposed, settings, argon2id), await vaultKey(decomposed.normalize('NFC'), settings, argon2id));
});

test('the settings the server serves are checked before anything is derived with them', async () => {
    assert.deepEqual(readKeySettings(NO_PASSWORD_YET).keySalt, null);
    for (const wrong of [
        null, { ...SERVED, algorithm: 'PBKDF2' }, { ...SERVED, key_bytes: 16 }, { ...SERVED, key_salt: 'zz' },
        { ...SERVED, key_salt: null }, { ...SERVED, memory_cost_kib: 0 }, { ...SERVED, parallelism: 1.5 },
        { ...SERVED, new_password: { ...NEW_SETTINGS, salt_bytes: 8 } }, { ...NO_PASSWORD_YET, key_salt: SALT_HEX },
    ]) {
        assert.throws(() => readKeySettings(wrong), /key settings/, JSON.stringify(wrong));
    }
    await assert.rejects(vaultKey(PASSWORD, readKeySettings(NO_PASSWORD_YET), argon2id), /has no password/);
});

test('a new password is derived with new salts, two of them, and the settings it must use', async () => {
    const salts = [Uint8Array.from({ length: 32 }, (_, index) => index), Uint8Array.from({ length: 32 }, (_, index) => 255 - index)];
    const asked = [];
    const derived = await newPasswordDerived(PASSWORD, readKeySettings(NO_PASSWORD_YET), argon2id, (count) => {
        asked.push(count);
        return salts[asked.length - 1];
    });
    assert.deepEqual(asked, [32, 32]);
    assert.deepEqual({ ...derived, key: null }, {
        // The verifier is derived with the first salt, the key with the second.
        auth_verifier: SERVER_KEY, auth_salt: SALT_HEX, key: null,
        key_salt: Array.from(salts[1], (byte) => byte.toString(16).padStart(2, '0')).join(''),
        time_cost: 3, memory_cost_kib: 65536, parallelism: 4,
    });
    assert.match(derived.key, /^[0-9a-f]{64}$/);
    assert.notEqual(derived.key, derived.auth_verifier);
    await assert.rejects(
        newPasswordDerived(PASSWORD, readKeySettings(NO_PASSWORD_YET), argon2id, () => salts[0]),
        /two salts must differ/,
    );
});

const URLS = {
    login: '/api2/auth/login', create: '/api2/auth/settings/password/create',
    change: '/api2/auth/settings/password/change', remove: '/api2/auth/settings/password/remove',
};

function requestsWhere(derivesKey) {
    let served = NO_PASSWORD_YET;
    const settingsAsked = [];
    const requests = passwordRequests({
        derivesKey, urls: URLS,
        keySettings: async () => { settingsAsked.push(served.has_password); return readKeySettings(served); },
        argon2id: async () => argon2id,
        randomBytes: (count) => globalThis.crypto.getRandomValues(new Uint8Array(count)),
        strengthEstimator: async () => zxcvbn,
    });
    return { requests, settingsAsked, setServed: (next) => { served = next; } };
}

test('where the server takes passwords, the requests are as they always were', async () => {
    const { requests, settingsAsked } = requestsWhere(false);
    assert.deepEqual(await requests.login(PASSWORD), { url: URLS.login, method: 'POST', body: { password: PASSWORD } });
    assert.deepEqual(await requests.create(PASSWORD, true),
        { url: URLS.create, method: 'POST', body: { password: PASSWORD, keeps_window_logged_in: true } });
    assert.deepEqual(await requests.change('old one', PASSWORD),
        { url: URLS.change, method: 'PUT', body: { current_password: 'old one', new_password: PASSWORD } });
    assert.deepEqual(await requests.remove(PASSWORD), { url: URLS.remove, method: 'DELETE', body: { current_password: PASSWORD } });
    assert.deepEqual(settingsAsked, [], 'nothing is derived, so no settings are asked for');
});

test('where the page derives, every request carries keys and no request carries a password', async () => {
    const { requests, setServed } = requestsWhere(true);
    const created = await requests.create(PASSWORD, false);
    assert.equal(created.url, `${URLS.create}/key`);
    assert.equal(created.body.keeps_window_logged_in, false);
    assert.deepEqual(Object.keys(created.body.new_password).sort(),
        ['auth_salt', 'auth_verifier', 'key', 'key_salt', 'memory_cost_kib', 'parallelism', 'time_cost']);

    setServed(SERVED);
    const login = await requests.login(PASSWORD);
    assert.deepEqual(login, { url: `${URLS.login}/key`, method: 'POST', body: { key: SERVER_KEY } });
    const changed = await requests.change(PASSWORD, 'cT9&pZ4*uJ1^zQ6');
    assert.deepEqual([changed.url, changed.method, changed.body.current_key], [`${URLS.change}/key`, 'PUT', SERVER_KEY]);
    assert.match(changed.body.new_password.key, /^[0-9a-f]{64}$/);
    assert.deepEqual(await requests.remove(PASSWORD),
        { url: `${URLS.remove}/key`, method: 'DELETE', body: { current_key: SERVER_KEY } });
    for (const sent of [created, login, changed]) {
        assert.ok(!JSON.stringify(sent).includes(PASSWORD), 'the password is in no request');
    }
});

test('where the page derives, it is the page that refuses a weak new password', async () => {
    // The server never sees the password there, so it cannot (auth_service.password_policy_error).
    const { requests, setServed } = requestsWhere(true);
    await assert.rejects(requests.create('short', false),
        (error) => error instanceof UserInputRejected && error.message === 'Password must be at least 12 characters');
    await assert.rejects(requests.create('x'.repeat(73), false),
        (error) => error instanceof UserInputRejected && error.message === 'Password must be no more than 72 characters');
    const predictable = 'Password is too common or predictable. Use a longer passphrase or a less predictable password.';
    await assert.rejects(requests.create('password1234', false),
        (error) => error instanceof UserInputRejected && error.message === predictable);
    setServed(SERVED);
    await assert.rejects(requests.change(PASSWORD, 'password1234'),
        (error) => error instanceof UserInputRejected && error.message === predictable);
});
