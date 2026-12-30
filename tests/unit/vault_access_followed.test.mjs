// A vault's access can change under an open page: the hosted service restarts the vault when its
// account's state changes, and the page hears the new access at its status check, without a reload
// (docs/future-plans/hosted-account-states.md §3.1, "Across a restart").
import assert from 'node:assert/strict';
import test from 'node:test';

import {
    VAULT_ACCESS_CHANGED_EVENT, isVaultReadOnly, noteVaultAccess,
} from '../../app/static/js/modules/deployment-profile.js';

const CARD_ID = 'read-only-vault-notice';

// Enough of a page for the card: elements found by id once appended, and events heard.
function fakePage(vaultAccess) {
    const elements = new Map();
    const heard = [];
    const listeners = [];
    function element() {
        return {
            children: [], listeners: {}, dataset: {}, setAttribute() {},
            append(...children) {
                this.children.push(...children);
                for (const child of children) if (child.id) elements.set(child.id, child);
            },
            addEventListener(name, listener) { this.listeners[name] = listener; },
            remove() { elements.delete(this.id); },
        };
    }
    const profile = element();
    profile.id = 'deployment-profile';
    profile.dataset = { deployment: 'hosted', vaultAccess, accountAddress: 'https://account.example' };
    elements.set(profile.id, profile);
    return {
        getElementById: (id) => elements.get(id) ?? null,
        createElement: element,
        body: { appendChild(node) { elements.set(node.id, node); } },
        addEventListener(type, listener) { listeners.push({ type, listener }); },
        dispatchEvent(event) {
            heard.push(event.type);
            for (const { type, listener } of listeners) if (type === event.type) listener(event);
        },
        heard,
    };
}

async function startedOn(page) {
    globalThis.document = page;
    // A module per test: each page has its own card.
    const { ReadOnlyVault } = await import(`../../app/static/js/modules/read-only-vault.js?page=${Math.random()}`);
    const calls = [];
    await ReadOnlyVault.start({
        downloadOwnCopy: async () => { calls.push('download'); },
        startReminders: async ({ isOpening }) => { calls.push(isOpening ? 'start reminders' : 'start reminders again'); },
        stopReminders: () => { calls.push('stop reminders'); },
        leaveEditing: () => { calls.push('leave editing'); },
    });
    return { ReadOnlyVault, calls };
}

test('the page takes the vault\'s access from the server, and says when it changed', () => {
    const page = fakePage('read-only');
    globalThis.document = page;
    assert.equal(isVaultReadOnly(), true);
    noteVaultAccess('read-only');
    assert.deepEqual(page.heard, [], 'the same access is no change');
    noteVaultAccess('full');
    assert.equal(isVaultReadOnly(), false);
    assert.deepEqual(page.heard, [VAULT_ACCESS_CHANGED_EVENT]);
    assert.throws(() => noteVaultAccess('lapsed'), /Unknown vault access from the server: lapsed/);
    assert.throws(() => noteVaultAccess(undefined), /Unknown vault access from the server/);
    assert.equal(isVaultReadOnly(), false, 'an unknown access changes nothing');
    delete globalThis.document;
});

test('a vault that takes changes starts its reminders and shows no card', async () => {
    const page = fakePage('full');
    const { calls } = await startedOn(page);
    assert.deepEqual(calls, ['start reminders']);
    assert.equal(page.getElementById(CARD_ID), null);
    delete globalThis.document;
});

test('a read-only vault shows its card and its reminders rest', async () => {
    const page = fakePage('read-only');
    const { calls } = await startedOn(page);
    assert.deepEqual(calls, ['stop reminders', 'leave editing']);
    assert.notEqual(page.getElementById(CARD_ID), null);
    delete globalThis.document;
});

test('after subscribing the card goes and the reminders start, once', async () => {
    const page = fakePage('read-only');
    const { ReadOnlyVault, calls } = await startedOn(page);
    calls.length = 0;
    await ReadOnlyVault.followVaultAccess();
    assert.deepEqual(calls, [], 'nothing changed: nothing is done');
    noteVaultAccess('full');
    await ReadOnlyVault.followVaultAccess();
    await ReadOnlyVault.followVaultAccess();
    assert.deepEqual(calls, ['start reminders again'], 'the ones read as the page opened are old by now');
    assert.equal(page.getElementById(CARD_ID), null);
    delete globalThis.document;
});

test('the card goes as soon as the server says the vault takes changes, before the sign-in', async () => {
    const page = fakePage('read-only');
    const { calls } = await startedOn(page);
    calls.length = 0;
    noteVaultAccess('full');
    assert.equal(page.getElementById(CARD_ID), null);
    assert.deepEqual(calls, [], 'the reminders wait for the sign-in');
    delete globalThis.document;
});

test('a vault that becomes read-only shows the card, rests its reminders and ends the edit', async () => {
    const page = fakePage('full');
    const { ReadOnlyVault, calls } = await startedOn(page);
    calls.length = 0;
    noteVaultAccess('read-only');
    await ReadOnlyVault.followVaultAccess();
    await ReadOnlyVault.followVaultAccess();
    assert.deepEqual(calls, ['stop reminders', 'leave editing']);
    assert.notEqual(page.getElementById(CARD_ID), null);
    delete globalThis.document;
});

test('a card hidden with its × stays hidden while the access is the same', async () => {
    const page = fakePage('read-only');
    const { ReadOnlyVault } = await startedOn(page);
    page.getElementById(CARD_ID).remove();
    await ReadOnlyVault.followVaultAccess();
    assert.equal(page.getElementById(CARD_ID), null);
    delete globalThis.document;
});

test('a status check that answers before the page has started sets nothing up', async () => {
    globalThis.document = fakePage('read-only');
    const { ReadOnlyVault } = await import(`../../app/static/js/modules/read-only-vault.js?page=${Math.random()}`);
    await ReadOnlyVault.followVaultAccess();
    assert.equal(document.getElementById(CARD_ID), null);
    delete globalThis.document;
});
