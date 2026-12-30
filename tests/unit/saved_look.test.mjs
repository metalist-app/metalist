import assert from 'node:assert/strict';
import test from 'node:test';

import { applySavedLook } from '../../app/static/js/modules/saved-look.js';

// What the saved preferences put on the page before its first notes are drawn (auth.js).

function element(initialAttributes) {
    const attributes = new Map(Object.entries(initialAttributes));
    const classes = new Set();
    const properties = new Map();
    return {
        attributes,
        classes,
        properties,
        setAttribute: (name, value) => attributes.set(name, value),
        removeAttribute: name => attributes.delete(name),
        classList: {
            toggle: (name, isOn) => (isOn ? classes.add(name) : classes.delete(name)),
        },
        style: { setProperty: (name, value) => properties.set(name, value) },
    };
}

function lookOf(clientPreferences) {
    const root = element({});
    const body = element({});
    applySavedLook({ root, body, clientPreferences });
    return { root, body };
}

test.beforeEach(() => {
    globalThis.localStorage = { getItem: () => null };
});

test.afterEach(() => {
    delete globalThis.localStorage;
});

test('a theme with its own font comes with its base theme', () => {
    const { root } = lookOf({ 'pref.theme': 'fathom' });
    assert.equal(root.attributes.get('data-theme'), 'dark');
    assert.equal(root.attributes.get('data-skin'), 'fathom');
});

test('a plain theme has no skin, and System has neither', () => {
    const light = lookOf({ 'pref.theme': 'light' }).root;
    assert.deepEqual([...light.attributes], [['data-theme', 'light']]);
    assert.deepEqual([...lookOf({ 'pref.theme': 'system' }).root.attributes], []);

    const root = element({ 'data-theme': 'dark', 'data-skin': 'fathom' });
    applySavedLook({ root, body: element({}), clientPreferences: {} });
    assert.deepEqual([...root.attributes], []);
});

test('the note layout is on the page', () => {
    const { body } = lookOf({ 'pref.note_layout.top_level_note_size': 'same' });
    assert.equal(body.attributes.get('data-top-level-note-size'), 'same');
    assert.equal(body.attributes.get('data-child-indentation'), 'standard');
});

test('a shown AI chat takes its place at its saved width', () => {
    const { root, body } = lookOf({ 'pref.show_ai_chat': 'true', 'pref.ai.chat_width': '380' });
    assert.deepEqual([...body.classes], ['pref-show-ai-chat']);
    assert.equal(root.properties.get('--ai-chat-width'), '380px');
});

test('a hidden or never shown AI chat takes none, and a width never saved is the stylesheet\'s', () => {
    assert.deepEqual([...lookOf({ 'pref.show_ai_chat': 'false' }).body.classes], []);
    const { root, body } = lookOf({});
    assert.deepEqual([...body.classes], []);
    assert.deepEqual([...root.properties], []);
});

test('a saved value no setting has is refused', () => {
    assert.throws(() => lookOf({ 'pref.show_ai_chat': 'yes' }), /show_ai_chat/);
    for (const width of ['wide', '12', '380.5', '0380', '999999']) {
        assert.throws(() => lookOf({ 'pref.ai.chat_width': width }), /AI chat width/);
    }
});
