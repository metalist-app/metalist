// Changes made in another view (multi-view editing step 3): the status revisions decide what this
// view takes again, and a change waits while the user is busy (live-changes-service.js).
import { freeGate } from './gate_stand_ins.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ApplicationState } from '../../app/static/js/modules/application-state.js';

function moduleSource(path) {
    return readFileSync(new URL(`../../app/static/js/modules/${path}`, import.meta.url), 'utf8')
        .replaceAll('\r\n', '\n')
        .replace(/^import[\s\S]*?from '[^']+';\s*/gm, '').replace(/^export /gm, '');
}

let harnessCount = 0;

function harness() {
    harnessCount += 1;
    const applied = [];
    const busy = { dialogs: [] };
    const editor = { isEditing: false, passId: 'pass-1' };
    const listeners = {};
    const source = moduleSource('mode-manager/services/live-changes-service.js')
        .replace("ApplicationState.createFields('live-changes-service'", `ApplicationState.createFields('live-changes-service-test-${harnessCount}'`)
        .replaceAll("await import('../events/keyboard-events.js')", 'keyboardEvents')
        .replaceAll("await import('../actions/ui-actions.js')", 'uiActions');
    const dependencies = {
        ApplicationState,
        ErrorHandler: { handleApiError(error) { throw error; } },
        rethrowUnexpectedError(error) { throw error; },
        ModeContext: {
            get modalStack() { return busy.dialogs; },
            get isEditing() { return editor.isEditing; }, get editPassId() { return editor.passId; }, currentNoteId: 'note-1',
        },
        // The note is not on the page here: what stays still is the window's top.
        findNoteElement: () => null, isEditingInWindow: () => false, HTMLElement: class {},
        CommandGate: freeGate(),
        isContextMenuOpen: () => false,
        isFindBarOpen: () => false,
        isMovingNoteByDrag: () => false,
        isDebouncedSearchPending: () => false,
        isReferenceViewTransitionPending: () => false,
        askOtherTabsToCheckNow: () => {},
        captureNoteAnchor: () => null,
        captureWindowTopNote: () => null,
        keyboardEvents: { async adoptSharedSearchContexts() { applied.push('contexts'); } },
        uiActions: { async actionRefreshAndMaybeSelect(options) { applied.push(options.context); } },
        document: { hidden: false },
        window: { addEventListener(type, listener) { listeners[type] = listener; }, setTimeout: () => 1, clearTimeout() {} },
        performance: { now: () => 1_000_000 },
    };
    const api = new Function(...Object.keys(dependencies),
        `${source}\nreturn { recordNotesShown, noticeStatusRevisions, noticeOwnContextsChange, recordAutosave };`)(...Object.values(dependencies));
    return { ...api, applied, busy, editor, listeners };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

function status(notes, contexts) {
    return { authenticated: true, notes_revision: notes, search_contexts_revision: contexts, edit_locks_revision: 0 };
}

test('two scrolls in one tick of the clock are no error', () => {
    // Found 2026-11-15 (exit-edit-scroll, Firefox, CI): Firefox rounds its clock, two scroll
    // events read the same time, and a state set again is refused: the page showed a fatal error.
    const { noticeStatusRevisions, listeners } = harness();
    noticeStatusRevisions(status(1, 1));
    listeners.scroll();
    listeners.scroll();
});

test('the same revision recorded twice is no change', () => {
    // Found 2026-11-14: most view answers repeat the revision, and a state set again is refused.
    const { recordNotesShown } = harness();
    recordNotesShown(4);
    recordNotesShown(4);
});

test('only a notes revision later than the one shown is refreshed', async () => {
    const { recordNotesShown, noticeStatusRevisions, applied } = harness();
    recordNotesShown(4);
    noticeStatusRevisions(status(4, 1));
    await settle();
    assert.deepEqual(applied, []);
    noticeStatusRevisions(status(5, 1));
    await settle();
    assert.deepEqual(applied, ['changed-elsewhere']);
});

test('the first contexts revision is the one loaded; a later one is taken again', async () => {
    const { recordNotesShown, noticeStatusRevisions, applied } = harness();
    recordNotesShown(4);
    noticeStatusRevisions(status(4, 7));
    await settle();
    assert.deepEqual(applied, []);
    noticeStatusRevisions(status(4, 8));
    await settle();
    assert.deepEqual(applied, ['contexts']);
});

test('a change waits while a dialog is open', async () => {
    const { recordNotesShown, noticeStatusRevisions, applied, busy } = harness();
    recordNotesShown(4);
    busy.dialogs = ['commandPalette'];
    noticeStatusRevisions(status(5, 1));
    await settle();
    assert.deepEqual(applied, []);
    busy.dialogs = [];
    noticeStatusRevisions(status(5, 1));
    await settle();
    assert.deepEqual(applied, ['changed-elsewhere']);
});

test('a change to the contexts this view made itself is not taken again', async () => {
    const { recordNotesShown, noticeStatusRevisions, noticeOwnContextsChange, applied } = harness();
    recordNotesShown(4);
    noticeStatusRevisions(status(4, 7));
    noticeOwnContextsChange({ before: 7, after: 8 });
    noticeStatusRevisions(status(4, 8));
    await settle();
    assert.deepEqual(applied, []);
});

test('a change another view made before this view\'s own is still taken', async () => {
    const { recordNotesShown, noticeStatusRevisions, noticeOwnContextsChange, applied } = harness();
    recordNotesShown(4);
    noticeStatusRevisions(status(4, 7));
    noticeOwnContextsChange({ before: 8, after: 9 });
    noticeStatusRevisions(status(4, 9));
    await settle();
    assert.deepEqual(applied, ['contexts']);
});

// Editing a note, everything of revision 4 shown.
function editing() {
    const h = harness();
    h.recordNotesShown(4);
    h.noticeStatusRevisions(status(4, 1));
    h.editor.isEditing = true;
    return h;
}

test('the autosaves of the note being edited read nothing again', async () => {
    const h = editing();
    h.recordAutosave({ before: 4, after: 5 }, 'pass-1');
    h.noticeStatusRevisions(status(5, 1));
    h.recordAutosave({ before: 5, after: 6 }, 'pass-1');
    h.noticeStatusRevisions(status(6, 1));
    await settle();
    assert.deepEqual(h.applied, []);
    // The view that closes the note says how far it is.
    assert.equal(h.recordNotesShown(6), 4, 'the list was last drawn before the autosaves');
    h.editor.isEditing = false;
    h.noticeStatusRevisions(status(6, 1));
    await settle();
    assert.deepEqual(h.applied, []);
});

test('another view\'s change is shown, before or after an autosave', async () => {
    const after = editing();
    after.recordAutosave({ before: 4, after: 5 }, 'pass-1');
    after.noticeStatusRevisions(status(6, 1));
    await settle();
    assert.deepEqual(after.applied, ['changed-elsewhere']);

    const before = editing();
    before.recordAutosave({ before: 5, after: 6 }, 'pass-1');
    before.noticeStatusRevisions(status(6, 1));
    await settle();
    assert.deepEqual(before.applied, ['changed-elsewhere'], 'the list never had revision 5');
});

test('a status that names the autosave before its answer brings nothing', async () => {
    const h = editing();
    h.busy.dialogs = ['the autosave, still running'];
    h.noticeStatusRevisions(status(5, 1));
    h.recordAutosave({ before: 4, after: 5 }, 'pass-1');
    h.busy.dialogs = [];
    h.noticeStatusRevisions(status(5, 1));
    await settle();
    assert.deepEqual(h.applied, []);
    // One that named a later change still does.
    h.busy.dialogs = ['the next autosave'];
    h.noticeStatusRevisions(status(7, 1));
    h.recordAutosave({ before: 5, after: 6 }, 'pass-1');
    h.busy.dialogs = [];
    h.noticeStatusRevisions(status(7, 1));
    await settle();
    assert.deepEqual(h.applied, ['changed-elsewhere']);
});

test('a note another view starts to edit is marked, whatever was saved here', async () => {
    const h = editing();
    h.busy.dialogs = ['the autosave, still running'];
    h.noticeStatusRevisions({ ...status(5, 1), edit_locks_revision: 1 });
    h.recordAutosave({ before: 4, after: 5 }, 'pass-1');
    h.busy.dialogs = [];
    h.noticeStatusRevisions({ ...status(5, 1), edit_locks_revision: 1 });
    await settle();
    assert.deepEqual(h.applied, ['changed-elsewhere']);
});

test('an autosave counts only for its own editing pass, and once answered', async () => {
    // The pass ended with no view of its own: the list has to follow.
    const left = editing();
    left.recordAutosave({ before: 4, after: 5 }, 'pass-1');
    left.editor.passId = 'pass-2';
    left.noticeStatusRevisions(status(5, 1));
    await settle();
    assert.deepEqual(left.applied, ['changed-elsewhere']);
    // Answered again after its first answer was lost: it changed nothing the second time.
    const lost = editing();
    lost.recordAutosave({ before: 5, after: 5 }, 'pass-1');
    lost.noticeStatusRevisions(status(5, 1));
    await settle();
    assert.deepEqual(lost.applied, ['changed-elsewhere']);
    assert.throws(() => lost.recordAutosave(undefined, 'pass-1'), /before, after/);
});
