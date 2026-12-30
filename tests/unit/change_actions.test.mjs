import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Everything one action changes and the list after it, in one request
// (docs/design/differential-view-protocol.md, "Changes and their view in one request"). The real
// change-actions.js, with the list read and the editor's save stood in for.
const source = readFileSync(new URL(
    '../../app/static/js/modules/mode-manager/actions/change-actions.js', import.meta.url,
), 'utf8').replace(/^import [\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');

const MOVE = Object.freeze({ kind: 'move', noteId: 'moved', fields: {} });

// `unsaved`: the texts the note being edited holds when each save is made; `arriving`: what
// reaches its editor while each request is out; `fold`: it was collapsed when it was opened.
function harness({ unsaved, arriving, fold, failWith }) {
    const sent = [];
    const events = [];
    const state = { text: unsaved, saved: false, expanded: !fold };
    if (unsaved === null) state.saved = true;
    const ModeContext = {
        isEditing: true, currentNoteId: 'left', editSessionHasEdits: unsaved !== null,
        isEditingNote(noteId) { return this.isEditing && this.currentNoteId === noteId; },
    };
    const dependencies = {
        ModeContext,
        findNoteElement: () => ({}),
        editedNoteHoldsUnsavedWork: () => !state.saved,
        expandedEditSessionChanges: () => state.expanded ? [] : [{ kind: 'expand', noteId: 'left', answered() { state.expanded = true; } }],
        restoreCollapsedStateLocallyIfNeeded() { events.push('fold-back'); },
        async actionSaveNoteWith(noteId, sendWith) {
            assert.equal(noteId, ModeContext.currentNoteId);
            if (state.saved) return sendWith([]);
            return sendWith([{ kind: 'save', text: state.text, answered() { state.saved = true; } }]);
        },
        runBeforeListIsDrawn(step) { step(); },
        async withCredit(noteId, type, sendWith) { return sendWith([{ kind: 'credit', noteId, type }]); },
        // The list read: sends, tells each change its answer, then asks whether to draw.
        async actionRefreshAndMaybeSelect({ change, receiveAnswer, viewEditingNoteId, context }) {
            const answer = await change(async changes => {
                sent.push({ kinds: changes.map(({ kind }) => kind), view: viewEditingNoteId, wasEditing: ModeContext.isEditing });
                if (failWith) throw failWith;
                for (const each of changes) if (each.answered) each.answered({ kind: each.kind });
                const text = arriving.shift();
                if (text !== undefined) Object.assign(state, { text, saved: false });
                return { outcomes: changes.map(({ kind }) => ({ kind })) };
            });
            if (receiveAnswer && !receiveAnswer(answer.outcomes)) return null;
            events.push(`draw:${context}`);
            return 'drawn';
        },
    };
    const names = ['NO_NOTE_SAVED', 'NO_CREDIT', 'nothingMore', 'actionChangeNotes', 'actionLeaveNoteAndChange', 'editedNoteToSave'];
    const actions = new Function(...Object.keys(dependencies), `${source}\nreturn { ${names.join(', ')} };`)(...Object.values(dependencies));
    const leaving = {
        leave() { events.push('leave'); ModeContext.isEditing = false; ModeContext.currentNoteId = null; },
        nextNoteId: null, listChanges: () => [MOVE], credit: { noteId: 'moved', type: 'move' }, onApplied: () => events.push('applied'),
        refresh: { context: 'act' },
    };
    return { ...actions, ModeContext, sent, events, leaving };
}
const SAVED = Object.freeze({ unsaved: null, arriving: [], fold: false, failWith: null });
const TYPED = Object.freeze({ ...SAVED, unsaved: 'typed' });

test('a change goes with the edited note\'s text before it and its credit after it', async () => {
    const h = harness(TYPED);
    assert.equal(h.editedNoteToSave('left'), 'left');
    assert.equal(h.editedNoteToSave('another'), h.NO_NOTE_SAVED);
    const drawn = await h.actionChangeNotes({
        savedNoteId: 'left', listChanges: () => [MOVE], credit: { noteId: 'left', type: 'move' },
        onApplied: outcomes => h.events.push(`applied:${outcomes.length}`), refresh: { context: 'move' },
    });
    assert.equal(drawn, 'drawn');
    assert.deepEqual(h.sent.map(({ kinds }) => kinds), [['save', 'move', 'credit']]);
    assert.deepEqual(h.events, ['applied:3', 'draw:move'], 'applied is heard before the list is drawn');
});

test('a note with nothing to store is left at once, before its one request', async () => {
    const h = harness({ ...SAVED });
    assert.equal(await h.actionLeaveNoteAndChange(h.leaving), 'drawn');
    assert.deepEqual(h.sent, [{ kinds: ['move', 'credit'], view: undefined, wasEditing: false }]);
    assert.deepEqual(h.events, ['fold-back', 'leave', 'applied', 'draw:act']);
});

test('a note with unsaved text is left when the one request that stores it has answered', async () => {
    const h = harness({ ...TYPED, fold: true });
    assert.equal(await h.actionLeaveNoteAndChange(h.leaving), 'drawn');
    assert.deepEqual(h.sent, [{ kinds: ['save', 'expand', 'move', 'credit'], view: null, wasEditing: true }]);
    assert.deepEqual(h.events, ['applied', 'fold-back', 'leave', 'draw:act']);
});

test('a save that fails leaves the note open with its text', async () => {
    const h = harness({ ...TYPED, failWith: new Error('connection lost') });
    await assert.rejects(h.actionLeaveNoteAndChange(h.leaving), /connection lost/);
    assert.equal(h.ModeContext.isEditingNote('left'), true);
    assert.deepEqual(h.events, []);
});

test('text that arrives while the request is out is stored before the note is left, and the change is made once', async () => {
    const h = harness({ ...TYPED, arriving: ['dictated', 'dictated on'] });
    assert.equal(await h.actionLeaveNoteAndChange(h.leaving), 'drawn');
    assert.deepEqual(h.sent.map(({ kinds }) => kinds), [['save', 'move', 'credit'], ['save'], ['save']]);
    assert.deepEqual(h.events, ['applied', 'fold-back', 'leave', 'draw:act'], 'no list is drawn over the text');
});

test('leaving needs a note that is being edited', async () => {
    const h = harness(SAVED);
    h.ModeContext.isEditing = false;
    await assert.rejects(h.actionLeaveNoteAndChange(h.leaving), /No note is being edited/);
});
