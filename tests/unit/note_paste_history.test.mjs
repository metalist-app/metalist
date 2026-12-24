import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ChangeAlreadyApplied } from '../../app/static/js/modules/expected-errors.js';
import { shouldUseApplicationHistory } from '../../app/static/js/modules/mode-manager/services/history-shortcut-policy-service.js';

// The real actions, with the one request they send stood in for.
const source = readFileSync(new URL('../../app/static/js/modules/mode-manager/actions/note-actions.js', import.meta.url), 'utf8');
const start = source.indexOf('export async function actionPasteNoteSibling()');
assert.ok(start >= 0);
const actionSource = source.slice(start).replace(/^export /gm, '');

function harness({ priorEdits, failPaste, targetText, blockRoot, answer, lostAnswer }) {
    const events = [];
    const ModeContext = {
        currentNoteId: 'blank-note', isEditing: true, isDirty: priorEdits,
        editSessionHasEdits: priorEdits, editSessionStartedCollapsed: false,
        currentContent: '<div><br></div>',
        markEditSessionHasEdits() { this.editSessionHasEdits = true; },
        resetEditSessionState() { this.editSessionHasEdits = false; },
        setCurrentContent(content) { this.currentContent = content; },
    };
    const preview = '<p>Copied note content</p>';
    const dependencies = {
        ModeContext,
        Logger: { logAction() {} },
        NotesAPI: { pasteChange: (noteId, placement) => ({ kind: `paste-${placement}`, noteId }) },
        NOTE_MADE_BEFORE: '', NO_CREDIT: null, NO_NOTE_SAVED: null, nothingMore() {},
        COPIED_NOTE_MISSING_BANNER_SECONDS: 1, MS_PER_SECOND: 1000,
        ChangeAlreadyApplied,
        async actionChangeAndOpenNote({ change, credit, receiveOutcome }) {
            events.push(ModeContext.isDirty ? `save, ${change.kind}` : change.kind);
            events.push(`credit:${JSON.stringify(credit)}`);
            if (failPaste) throw new Error('paste rejected');
            ModeContext.isDirty = false;
            if (lostAnswer) return { isOpened: false, newContent: preview };
            const opened = receiveOutcome(answer);
            events.push(`opens:${opened}`);
            return { isOpened: opened !== null, newContent: preview };
        },
        resolveNotePasteResponse(response) { return response.status === 'clipboard_empty' ? null : response.id; },
        async actionSwitchNotes() { throw new Error('The answer opens the note'); },
        scrollNoteIntoView(noteId) { events.push(`scroll:${noteId}`); },
        window: { requestAnimationFrame(callback) { callback(); } },
        ErrorHandler: { showErrorBanner() { events.push('banner'); } },
        DOMUtils: {
            getNoteById() { return { querySelector() { return null; } }; },
            getNoteContent() { return { textContent: targetText }; },
        },
        isRootNoteId() { return true; },
        // Not on a reference page (reference-page-edit-guard.js): nothing refused.
        refuseOutsideLinkedNote() { return false; },
        // No note is edited in a floating window here (editing-surface.js).
        isEditingInWindow: () => false,
        blockRootNoteCreation(placement) {
            events.push(`block-check:${placement}`);
            return blockRoot;
        },
    };
    const run = new Function(...Object.keys(dependencies),
        `${actionSource}\nreturn actionPasteNoteSibling;`)(...Object.values(dependencies));
    return { run, ModeContext, events, preview };
}
const INTO_ITSELF = Object.freeze({ status: 'pasted', id: 'blank-note' });
const BELOW = Object.freeze({ status: 'pasted', id: 'pasted-note' });
const EMPTY_TARGET = Object.freeze({
    priorEdits: false, failPaste: false, targetText: '', blockRoot: true, answer: INTO_ITSELF, lostAnswer: false,
});

for (const priorEdits of [false, true]) {
    test(`saved note paste routes the next undo to application history (prior edits: ${priorEdits})`, async () => {
        const { run, ModeContext, events, preview } = harness({ ...EMPTY_TARGET, priorEdits });
        assert.equal(await run(), true);
        assert.equal(ModeContext.currentContent, preview);
        assert.equal(ModeContext.isDirty, false);
        assert.equal(shouldUseApplicationHistory(ModeContext), true);
        // The edited note's text, the paste and the list travel in one request, and the edited note
        // is filled, not another one opened: no search credit for it.
        assert.deepEqual(events, [priorEdits ? 'save, paste-sibling' : 'paste-sibling', 'credit:null', 'opens:null', 'scroll:blank-note']);
        // Actual typing after the paste must continue to use local editor undo.
        ModeContext.markEditSessionHasEdits();
        ModeContext.isDirty = true;
        assert.equal(shouldUseApplicationHistory(ModeContext), false);
    });
}

test('a rejected paste preserves the existing local edit history', async () => {
    const { run, ModeContext, events } = harness({ ...EMPTY_TARGET, priorEdits: true, failPaste: true });
    await assert.rejects(run, /paste rejected/);
    assert.equal(ModeContext.editSessionHasEdits, true);
    assert.deepEqual(events, ['save, paste-sibling', 'credit:null']);
});

const keyboardSource = readFileSync(new URL('../../app/static/js/modules/mode-manager/events/keyboard-events.js', import.meta.url), 'utf8');
const retiredStart = keyboardSource.indexOf('function handleRetiredReferenceShortcut(event)');
const retiredEnd = keyboardSource.indexOf('async function handleSplitNoteShortcut(event)', retiredStart);
assert.ok(retiredStart >= 0 && retiredEnd > retiredStart);

test('⌘R pastes no reference, and keeps the browser from reloading the page', () => {
    const events = [];
    const run = new Function(`${keyboardSource.slice(retiredStart, retiredEnd)}\nreturn handleRetiredReferenceShortcut;`)();
    run({ preventDefault() { events.push('prevent'); }, stopPropagation() { events.push('stop'); } });
    assert.deepEqual(events, ['prevent', 'stop']);
});

test('pasting below a non-empty root note in a sorted tab is blocked before any request', async () => {
    const { run, events } = harness({ ...EMPTY_TARGET, targetText: 'Existing text' });
    assert.equal(await run(), false);
    assert.deepEqual(events, ['block-check:below']);
});

test('pasting onto an empty note fills it, so the sort order never blocks it', async () => {
    const { run, events } = harness(EMPTY_TARGET);
    assert.equal(await run(), true);
    assert.ok(!events.includes('block-check:below'));
});

test('a paste below a note with text opens the copy, which earns its credit', async () => {
    const { run, events } = harness({ ...EMPTY_TARGET, targetText: 'Existing text', blockRoot: false, answer: BELOW });
    assert.equal(await run(), true);
    assert.deepEqual(events, ['block-check:below', 'paste-sibling', 'credit:{"noteId":"","type":"edit"}', 'opens:pasted-note', 'scroll:pasted-note']);
});

test('a paste with nothing copied any more says so and changes nothing', async () => {
    const { run, events } = harness({ ...EMPTY_TARGET, answer: { status: 'clipboard_empty' } });
    assert.equal(await run(), false);
    assert.deepEqual(events, ['paste-sibling', 'credit:null', 'opens:null', 'banner']);
});

test('a paste whose answer was lost shows in the list and says so, once', async () => {
    const { run, events } = harness({ ...EMPTY_TARGET, lostAnswer: true });
    await assert.rejects(run, ChangeAlreadyApplied);
    assert.deepEqual(events, ['paste-sibling', 'credit:null']);
});
