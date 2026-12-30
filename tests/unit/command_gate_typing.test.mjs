import assert from 'node:assert/strict';
import test from 'node:test';

// MetaList ignores keys while a command runs, and keeps letters typed while a clicked note opens
// or the edited note saves, to type them in afterwards. The command first waits for background
// work to finish (a list refresh, one request long). Letters typed during that wait were neither
// taken nor kept (2026-12-25: reconnecting refreshes the list, then saves the note).
//
// The gate, the turns and the type-ahead are the page's own.

const MODE_MANAGER = '../../app/static/js/modules/mode-manager';
const NOTE = 'note-1';

function key(character) {
    return {key: character, metaKey: false, ctrlKey: false, altKey: false};
}

function installPage(t) {
    const inserted = [];
    const before = {sessionStorage: globalThis.sessionStorage, document: globalThis.document};
    globalThis.sessionStorage = {getItem: () => null, setItem() {}, removeItem() {}, clear() {}};
    globalThis.document = {
        body: {classList: {add() {}, remove() {}}},
        execCommand: (_command, _showsUi, text) => { inserted.push(text); },
    };
    t.after(() => { Object.assign(globalThis, before); });
    return inserted;
}

async function editing(t) {
    const inserted = installPage(t);
    const {ModeContextInstance: mode} = await import(`${MODE_MANAGER}/mode-context.js`);
    const {CommandGate: gate} = await import(`${MODE_MANAGER}/services/command-gate-service.js`);
    const {TypeAhead} = await import(`${MODE_MANAGER}/services/type-ahead-service.js`);
    if (mode.currentNoteId !== NOTE) mode.setCurrentNoteId(NOTE);
    if (!mode.isEditing) mode.setEditing(true);
    t.after(() => { if (mode.isEditing) mode.setEditing(false); });
    // What the page does with a key pressed while it is loading (keyboard-events.js).
    const press = character => {
        assert.equal(mode.isLoading, true, 'the key is pressed while the gate refuses keys');
        return TypeAhead.keep(key(character));
    };
    return {mode, gate, press, inserted};
}

function held() {
    let release = null;
    const until = new Promise(resolve => { release = resolve; });
    return {until, release};
}

test('letters typed while a save waits for a list refresh are typed in after it', async (t) => {
    const {mode, gate, press, inserted} = await editing(t);
    const refresh = held();
    const refreshing = gate.queueBackground('list refresh', () => refresh.until);
    let hasStarted = false;
    const saving = gate.run('save', async () => { hasStarted = true; press('i'); }, {typingGoesTo: NOTE});
    assert.equal(press('H'), true, 'kept before the save has its turn');
    assert.equal(hasStarted, false);
    refresh.release();
    await Promise.all([refreshing, saving]);
    assert.equal(hasStarted, true);
    assert.deepEqual(inserted, ['Hi']);
    assert.equal(mode.isLoading, false);
});

test('they are typed in once the gate takes keys again, so they count as typing', async (t) => {
    const {mode, gate, press} = await editing(t);
    const seen = [];
    globalThis.document.execCommand = () => { seen.push([gate.isBusy(), mode.isLoading]); };
    await gate.run('save', async () => { press('a'); }, {typingGoesTo: NOTE});
    assert.deepEqual(seen, [[false, false]]);
});

test('a save that fails still types them in', async (t) => {
    const {gate, press, inserted} = await editing(t);
    const saving = gate.run('save', async () => { press('a'); throw new Error('no connection'); }, {typingGoesTo: NOTE});
    await assert.rejects(saving, /no connection/);
    assert.deepEqual(inserted, ['a']);
});

test('a command that leaves the note types nothing into another', async (t) => {
    const {mode, gate, press, inserted} = await editing(t);
    await gate.run('save', async () => { press('a'); mode.setEditing(false); }, {typingGoesTo: NOTE});
    assert.deepEqual(inserted, []);
});

test('a command dropped because one runs leaves that one its letters', async (t) => {
    const {gate, press, inserted} = await editing(t);
    const work = held();
    const saving = gate.run('save', () => work.until, {typingGoesTo: NOTE});
    press('a');
    assert.equal(await gate.run('another', async () => {}, {typingGoesTo: 'note-2'}), null);
    press('b');
    work.release();
    await saving;
    assert.deepEqual(inserted, ['ab']);
});

test('any other command keeps no letters, as before', async (t) => {
    const {gate, press, inserted} = await editing(t);
    await gate.run('move', async () => { assert.equal(press('a'), false); });
    assert.deepEqual(inserted, []);
});

test('a missing note id is refused, and the gate stays free', async (t) => {
    const {mode, gate} = await editing(t);
    assert.throws(() => gate.run('save', async () => {}, {typingGoesTo: null}), /requires a note id/);
    assert.deepEqual([gate.isBusy(), mode.isLoading], [false, false]);
});
