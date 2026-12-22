import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// A note being edited is saved at once when the page is hidden, and closing or reloading the
// page with unsaved typing asks first and starts the save (agreed 2026-11-27;
// docs/ui/state-handling.md, "Leaving the page").

const source = readFileSync(new URL('../../app/static/js/modules/mode-manager/events/leaving-events.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\s*/gm, '').replace(/^export /gm, '');

function harness({ isEditing, holdsUnsavedWork }) {
    const listeners = { document: {}, window: {} };
    const listenOn = (target) => (type, handler, options) => {
        if (options?.capture) type = 'capture:' + type;
        assert.equal(target[type], undefined, `one ${type} listener`);
        target[type] = handler;
    };
    const document = { visibilityState: 'visible', addEventListener: listenOn(listeners.document) };
    const window = { addEventListener: listenOn(listeners.window) };
    const ModeContext = {
        isEditing,
        isConnected: true,
        currentNoteId: 'shopping', pendingEditorSaveId: null,
        isEditingNote(noteId) { return this.isEditing && noteId === this.currentNoteId; },
    };
    const saves = [];
    const departures = [];
    const typeAhead = [];
    const gate = { waiting: [], names: [] };
    const CommandGate = {
        // The command starts when the gate is free: the test frees it by hand.
        runWhenFree(name, command) {
            gate.names.push(name);
            return new Promise((resolve) => { gate.waiting.push(() => resolve(command())); });
        },
    };
    const dependencies = {
        ModeContext, CommandGate, document, window,
        releaseDepartingEditor: async id => { departures.push(id); },
        Logger: { logInit() {}, logDebug() {} },
        TypeAhead: {
            NONE: 0,
            begin(noteId) { typeAhead.push(['begin', noteId]); return 1; },
            finish(opening) { typeAhead.push(['finish', opening]); },
        },
        editedNoteHoldsUnsavedWork: (noteId) => { assert.equal(noteId, 'shopping'); return holdsUnsavedWork; },
        actionSaveNote: async (noteId) => { saves.push(noteId); },
    };
    const { initLeavingEvents } = new Function(...Object.keys(dependencies), `${source}\nreturn { initLeavingEvents };`)(...Object.values(dependencies));
    initLeavingEvents();
    async function freeGate() {
        for (const start of gate.waiting.splice(0)) start();
        await new Promise((resolve) => setImmediate(resolve));
    }
    function closeEvent() {
        return { prevented: false, returnValue: undefined, preventDefault() { this.prevented = true; } };
    }
    return { listeners, document, ModeContext, saves, departures, typeAhead, gate, freeGate, closeEvent };
}

test('hiding the page saves the note being edited at once', async () => {
    const h = harness({ isEditing: true, holdsUnsavedWork: true });
    h.document.visibilityState = 'hidden';
    h.listeners.document.visibilitychange();
    await h.freeGate();
    assert.deepEqual(h.saves, ['shopping']);
    // Letters typed on coming back while the save runs are kept, as during the autosave.
    assert.deepEqual(h.typeAhead, [['begin', 'shopping'], ['finish', 1]]);
});

test('showing the page again saves nothing', async () => {
    const h = harness({ isEditing: true, holdsUnsavedWork: true });
    h.listeners.document.visibilitychange();
    assert.deepEqual(h.gate.names, []);
});

test('hiding the page with nothing unsaved starts no command', () => {
    const h = harness({ isEditing: true, holdsUnsavedWork: false });
    h.document.visibilityState = 'hidden';
    h.listeners.document.visibilitychange();
    h.listeners.window.pagehide({persisted: false});
    assert.deepEqual(h.gate.names, []);
});

test('hiding the page while no note is edited starts no command', () => {
    const h = harness({ isEditing: false, holdsUnsavedWork: true });
    h.document.visibilityState = 'hidden';
    h.listeners.document.visibilitychange();
    assert.deepEqual(h.gate.names, []);
});

test('the page going away saves the note being edited', async () => {
    const h = harness({ isEditing: true, holdsUnsavedWork: true });
    h.listeners.window.pagehide({persisted: false});
    await h.freeGate();
    assert.deepEqual(h.saves, ['shopping']);
});

test('closing the page with unsaved typing asks first and starts the save', async () => {
    const h = harness({ isEditing: true, holdsUnsavedWork: true });
    const event = h.closeEvent();
    h.listeners.window.beforeunload(event);
    assert.equal(event.prevented, true);
    assert.equal(event.returnValue, '');
    await h.freeGate();
    assert.deepEqual(h.saves, ['shopping'], 'Stay finds the typing saved');
});

test('closing the page with nothing unsaved does not ask', () => {
    for (const state of [{ isEditing: true, holdsUnsavedWork: false }, { isEditing: false, holdsUnsavedWork: true }]) {
        const h = harness(state);
        const event = h.closeEvent();
        h.listeners.window.beforeunload(event);
        assert.equal(event.prevented, false);
        assert.equal(event.returnValue, undefined);
        assert.deepEqual(h.gate.names, []);
    }
});

test('a save that waited for a running command is skipped once the note is no longer edited', async () => {
    const h = harness({ isEditing: true, holdsUnsavedWork: true });
    h.document.visibilityState = 'hidden';
    h.listeners.document.visibilitychange();
    // The running command left edit mode, which saved the note.
    h.ModeContext.isEditing = false;
    await h.freeGate();
    assert.deepEqual(h.saves, []);
    assert.deepEqual(h.typeAhead, [['finish', 0]]);
});

// While MetaList can't reach its server the note stays open (error-handler.js): nothing is sent,
// and closing still asks; the text is sent once the server answers again.
test('while disconnected, hiding sends nothing and closing still asks', () => {
    const h = harness({ isEditing: true, holdsUnsavedWork: true });
    h.ModeContext.isConnected = false;
    h.document.visibilityState = 'hidden';
    h.listeners.document.visibilitychange();
    const event = h.closeEvent();
    h.listeners.window.beforeunload(event);
    assert.equal(event.prevented, true);
    assert.deepEqual(h.gate.names, []);
});

// A note save still arrives when its page closes while it is on its way: the browser allows
// that for a request body up to 64 KiB, and refuses a larger one outright.
test('a note save outlives its page when its body fits the browser\'s limit', async (t) => {
    const originalSessionStorage = globalThis.sessionStorage;
    globalThis.sessionStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
    const hadWindow = typeof globalThis.window !== 'undefined';
    if (!hadWindow) globalThis.window = {};
    t.after(() => {
        if (!hadWindow) delete globalThis.window;
        if (typeof originalSessionStorage === 'undefined') {
            delete globalThis.sessionStorage;
        } else {
            globalThis.sessionStorage = originalSessionStorage;
        }
    });
    const { fitsKeepalive } = await import('../../app/static/js/modules/api-client.js');
    const LIMIT_BYTES = 65536;
    assert.equal(fitsKeepalive('x'.repeat(LIMIT_BYTES)), true);
    assert.equal(fitsKeepalive('x'.repeat(LIMIT_BYTES + 1)), false);
    // Bytes count, not characters: é is two bytes.
    assert.equal(fitsKeepalive('é'.repeat(LIMIT_BYTES / 2)), true);
    assert.equal(fitsKeepalive('é'.repeat(LIMIT_BYTES / 2 + 1)), false);
    assert.throws(() => fitsKeepalive(undefined));

    const source = readFileSync(new URL('../../app/static/js/modules/api-client.js', import.meta.url), 'utf8');
    const saveNote = source.slice(source.indexOf('async saveNote('), source.indexOf('async addSelectedTextTag('));
    assert.match(saveNote, /outlivesPage: true/);
    assert.match(source, /keepalive: outlivesPage && fitsKeepalive\(requestBody\)/);
});

test('only a real departure releases the editor, identifying a pending save', async () => {
    const h = harness({isEditing:true, holdsUnsavedWork:false});
    h.document.visibilityState = 'hidden';
    h.listeners.document.visibilitychange();
    h.listeners.window.pagehide({persisted:true});
    assert.deepEqual(h.departures, []);
    h.ModeContext.pendingEditorSaveId = 'last';
    await h.listeners.window.pagehide({persisted:false});
    assert.deepEqual(h.departures, ['last']);
});

test('the close notice survives a missed pagehide listener and is sent once per event', async () => {
    for (const delivery of [['capture:pagehide'], ['pagehide'], ['capture:pagehide', 'pagehide']]) {
        for (const pending of [null, 'last']) {
            const h = harness({isEditing: true, holdsUnsavedWork: false});
            h.ModeContext.pendingEditorSaveId = pending;
            const event = {persisted: false};
            for (const phase of delivery) await h.listeners.window[phase](event);
            assert.deepEqual(h.departures, [pending]);
            assert.deepEqual(h.saves, []);
        }
    }
});
