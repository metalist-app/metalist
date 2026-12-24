import assert from 'node:assert/strict';
import test from 'node:test';

import { initializeSessionIdentity } from '../../app/static/js/modules/session-auth.js';
import { UsageStore } from '../../app/static/js/modules/command-palette/usage-store.js';

// A server that answers each save when the test says so.
function heldServer() {
    const originalFetch = globalThis.fetch;
    const originalSessionStorage = globalThis.sessionStorage;
    globalThis.sessionStorage = { getItem: (key) => (key === 'metalist_tab_id' ? 'test-tab' : null) };
    initializeSessionIdentity();
    const saves = [];
    globalThis.fetch = (_url, options) => new Promise((resolve) => {
        const usage = JSON.parse(options.body).command_palette_usage;
        saves.push({
            counts: Object.fromEntries(Object.entries(usage).map(([id, entry]) => [id, entry.count])),
            answer: (status) => resolve(new Response(JSON.stringify({ command_palette_usage: usage }), {
                status, headers: { 'content-type': 'application/json' },
            })),
        });
    });
    return {
        saves,
        restore() {
            globalThis.fetch = originalFetch;
            globalThis.sessionStorage = originalSessionStorage;
        },
    };
}

// Every promise already settled has run what waits on it.
function settled() {
    return new Promise((resolve) => { setImmediate(resolve); });
}

test('a use counts at once, before the server has it', async () => {
    const server = heldServer();
    try {
        const store = new UsageStore();
        const saved = store.recordUse('undo', []);
        assert.equal(store.getUsageSnapshot().undo.count, 1);
        await settled();
        server.saves[0].answer(200);
        await saved;
    } finally {
        server.restore();
    }
});

test('two uses in a row are saved one after the other, so the older counts cannot land last', async () => {
    const server = heldServer();
    try {
        const store = new UsageStore();
        const first = store.recordUse('undo', []);
        const second = store.recordUse('redo', []);
        await settled();
        assert.deepEqual(server.saves.map(({ counts }) => counts), [{ undo: 1, redo: 1 }], 'the first save sends what is counted when it leaves');
        server.saves[0].answer(200);
        await first;
        await settled();
        assert.equal(server.saves.length, 2, 'the second leaves once the first is answered');
        server.saves[1].answer(200);
        await second;
    } finally {
        server.restore();
    }
});

test('a save that failed is reported to whoever asked, and the next one is still sent', async () => {
    const server = heldServer();
    try {
        const store = new UsageStore();
        const first = assert.rejects(store.recordUse('undo', []));
        await settled();
        server.saves[0].answer(500);
        await first;
        const second = store.recordUse('undo', []);
        await settled();
        assert.deepEqual(server.saves[1].counts, { undo: 2 }, 'the next save brings the counts the failed one had');
        server.saves[1].answer(200);
        await second;
    } finally {
        server.restore();
    }
});

test('signing out waits for the save on its way, also when it fails', async () => {
    const server = heldServer();
    try {
        const store = new UsageStore();
        await store.whenSaved();
        const use = assert.rejects(store.recordUse('logout', []));
        let isDone = false;
        const waited = store.whenSaved().then(() => { isDone = true; });
        await settled();
        assert.equal(isDone, false);
        server.saves[0].answer(500);
        await use;
        await waited;
        assert.equal(isDone, true);
    } finally {
        server.restore();
    }
});
