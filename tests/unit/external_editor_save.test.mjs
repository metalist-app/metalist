import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../../app/static/js/modules/mode-manager/actions/content-actions.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');

// Use the real transition rules. Only the DOM, clock-independent storage and transport are fixtures.
globalThis.sessionStorage = { getItem: () => null, setItem() {} };
const {ModeContextInstance} = await import('../../app/static/js/modules/mode-manager/mode-context.js');

function harness(initializing = false) {
    const saves = [];
    const during = {save: () => {}, inWindow: false};
    const autosaves = [];
    const note = {innerHTML:'<p>Choas</p>', dataset:{noteTags:''}, tags:''};
    const mode = new ModeContextInstance.constructor();
    mode.setCurrentNoteId('note-1');
    mode.setEditing(true);
    if (!initializing) {
        mode.setCurrentContent(note.innerHTML);
        mode.receiveEditorView('note-1', mode.editPassId, 3, '', false);
    }
    let revision = 3;
    const dependencies = {
        ModeContext:mode,
        Logger:{logAction() {}, logDebug() {}, LogCategory:{DEBUG:'debug', STATE:'state'}},
        NotesAPI:{async saveNote(noteId, content, tags, baseRevision, passId) {
            assert.equal(baseRevision, revision);
            assert.equal(passId, mode.editPassId);
            saves.push([noteId, content, tags]);
            await during.save();
            revision += 1;
            return {status:'success', revision, notesRevision:{before:revision - 1, after:revision}};
        }, saveChange:save => ({kind:'save', noteId:save.noteId, fields:{content:save.content, tags:save.tags, baseRevision:save.revision}})},
        DOMUtils:{getNoteContentHTML:element => element.innerHTML},
        findNoteElement:() => note,
        isEditingInWindow:() => during.inWindow,
        recordAutosave:(notesRevision, passId) => { autosaves.push([notesRevision, passId]); },
        getTagBarValue:element => element.tags,
        setTagBarValue(element, value) { element.tags = value; element.dataset.noteTags = value; },
        sanitizeNoteHtmlForStorage:html => html.replaceAll(' data-render-only="true"', ''),
    };
    const actions = new Function(...Object.keys(dependencies), `${source}\nreturn {actionSaveNote, actionSaveNoteOnIdle, actionSaveNoteWith, editedNoteHoldsUnsavedWork, editedNoteTextBeforeRefresh, recordTextEditorKeptThroughRefresh};`)(...Object.values(dependencies));
    return {note, mode, saves, during, autosaves, ...actions};
}

test('a failed save releases only its request and leaves the same draft ready to send', async () => {
    const h = harness();
    h.note.innerHTML = '<p>new</p>';
    h.during.save = () => { throw new Error('connection lost'); };
    await assert.rejects(h.actionSaveNote('note-1'), /connection lost/);
    assert.equal(h.mode.isDirty, true);
    h.during.save = () => {};
    await h.actionSaveNoteOnIdle('note-1');
    assert.deepEqual(h.saves[1], h.saves[0]);
    assert.equal(h.mode.isDirty, false);
});

test('only the autosave of a note edited in the list is told apart from other changes', async () => {
    const h = harness();
    const type = (text) => { h.note.innerHTML = text; };
    type('<p>one</p>');
    await h.actionSaveNote('note-1');
    assert.deepEqual(h.autosaves, [], 'an action that saves is followed by its own view, or by the next status');
    // Text the page has not heard of is no autosave's reason; typing is.
    type('<p>two</p>');
    h.mode.setCurrentContent('<p>two</p>');
    h.mode.setDirty(true);
    await h.actionSaveNoteOnIdle('note-1');
    assert.deepEqual(h.autosaves, [[{before:4, after:5}, h.mode.editPassId]]);
    // Nothing left to save, nothing to tell.
    await h.actionSaveNoteOnIdle('note-1');
    assert.equal(h.autosaves.length, 1);
    // The list shows a copy of a note edited in a floating window: it follows the save.
    h.during.inWindow = true;
    type('<p>three</p>');
    h.mode.setCurrentContent('<p>three</p>');
    h.mode.setDirty(true);
    await h.actionSaveNoteOnIdle('note-1');
    assert.equal(h.saves.length, 3);
    assert.equal(h.autosaves.length, 1);
});

test('a late reply cannot clear typing in a new pass on the same note', async () => {
    const h = harness();
    h.note.innerHTML = '<p>old pass</p>';
    h.during.save = () => {
        h.mode.setEditing(false);
        h.mode.setEditing(true);
        h.mode.receiveEditorView('note-1', h.mode.editPassId, 7, 'reopened', false);
        h.mode.setCurrentContent('<p>new pass</p>');
    };
    await h.actionSaveNote('note-1');
    assert.equal(h.mode.isDirty, true);
    assert.equal(h.mode.currentContent, '<p>new pass</p>');
    assert.equal(h.mode.savedEditorTags, 'reopened');
    assert.equal(h.mode.beginEditorSave('note-1', 'new', 'reopened', false).revision, 7);
});

for (const saveAction of ['actionSaveNote', 'actionSaveNoteOnIdle']) {
    test(`${saveAction} acknowledges only the tags sent while new tags arrive`, async () => {
        const h = harness();
        h.note.innerHTML = '<p>Chaos</p>';
        h.note.tags = 'books';
        h.during.save = () => { h.note.tags = 'books fiction'; };
        await h[saveAction]('note-1');
        assert.equal(h.note.tags, 'books fiction');
        assert.equal(h.editedNoteHoldsUnsavedWork('note-1'), true);
        await h.actionSaveNote('note-1');
        assert.deepEqual(h.saves[1], ['note-1', '<p>Chaos</p>', 'books fiction']);
    });
    test(`${saveAction} captures external correction once and records the edit`, async () => {
        const h = harness();
        h.note.innerHTML = '<p>Chaos</p>';
        await h[saveAction]('note-1');
        assert.deepEqual(h.saves, [['note-1', '<p>Chaos</p>', '']]);
        assert.equal(h.mode.editSessionHasEdits, true);
        assert.equal(h.mode.currentContent, h.note.innerHTML);
        assert.equal(h.mode.lastSavedContent, '<p>Chaos</p>');
        assert.equal(h.mode.isDirty, false);
        await h[saveAction]('note-1');
        assert.equal(h.saves.length, 1, 'Repeated observation must not create duplicate saves');
    });

    // Dictation or autocorrect while the save runs: MetaList ignores input while busy, so
    // the text reaches the editor with no input recorded (fixed 2026-10-31, docs/BUGS.md).
    test(`${saveAction} keeps the note changed when text arrived during the save`, async () => {
        const h = harness();
        h.note.innerHTML = '<p>Chaos</p>';
        h.during.save = () => { h.note.innerHTML = '<p>Chaos spoken</p>'; h.during.save = () => {}; };
        await h[saveAction]('note-1');
        assert.deepEqual(h.saves, [['note-1', '<p>Chaos</p>', '']]);
        assert.equal(h.mode.lastSavedContent, '<p>Chaos</p>');
        assert.equal(h.mode.isDirty, true, 'the spoken text was not sent, so the note is still changed');
        assert.equal(h.mode.currentContent, '<p>Chaos spoken</p>');
        await h[saveAction]('note-1');
        assert.deepEqual(h.saves[1], ['note-1', '<p>Chaos spoken</p>', '']);
        assert.equal(h.mode.isDirty, false);
    });

    test(`${saveAction} ignores changes that disappear during storage sanitization`, async () => {
        const h = harness();
        h.note.innerHTML = '<p data-render-only="true">Choas</p>';
        await h[saveAction]('note-1');
        assert.deepEqual(h.saves, []);
        assert.equal(h.mode.editSessionHasEdits, false);
    });
}

// What the close warning and the save on hiding the page ask (leaving-events.js): the editor
// itself is compared, since text can arrive with no input recorded, and asking changes nothing.
test('an edited note holds unsaved work when its text or its tag bar differs from what was saved', () => {
    const untouched = harness();
    assert.equal(untouched.editedNoteHoldsUnsavedWork('note-1'), false);

    const typed = harness();
    typed.mode.setDirty(true);
    assert.equal(typed.editedNoteHoldsUnsavedWork('note-1'), true);

    const dictated = harness();
    dictated.note.innerHTML = '<p>Chaos</p>';
    assert.equal(dictated.editedNoteHoldsUnsavedWork('note-1'), true);
    assert.equal(dictated.mode.isDirty, false, 'asking records nothing');
    assert.equal(dictated.mode.currentContent, '<p>Choas</p>');

    const renderOnly = harness();
    renderOnly.note.innerHTML = '<p data-render-only="true">Choas</p>';
    assert.equal(renderOnly.editedNoteHoldsUnsavedWork('note-1'), false);

    const tagged = harness();
    tagged.note.tags = 'groceries';
    assert.equal(tagged.editedNoteHoldsUnsavedWork('note-1'), true);
});

// Saving never expands a collapsed note; an edited one is kept expanded only on
// leaving edit mode (selection-actions.js), so it never unfolds mid-edit.
test('saving never changes a note\'s collapse state', () => {
    assert.equal(source.includes('persistExpandedEditSessionIfNeeded'), false);
    assert.equal(source.includes('expandNote'), false);
});

test('a tag bar redraw cannot make unsaved tags look saved', async () => {
    const h = harness();
    h.note.tags = 'books';
    h.note.dataset.noteTags = 'books';
    assert.equal(h.editedNoteHoldsUnsavedWork('note-1'), true);
    await h.actionSaveNote('note-1');
    assert.deepEqual(h.saves, [['note-1', '<p>Choas</p>', 'books']]);
});

test('tag-only save still persists tags without claiming a content edit', async () => {
    const h = harness();
    h.note.tags = 'books';
    await h.actionSaveNote('note-1');
    assert.deepEqual(h.saves, [['note-1', '<p>Choas</p>', 'books']]);
    assert.equal(h.mode.editSessionHasEdits, false);
    assert.equal(h.mode.savedEditorTags, 'books', 'the saved tags are the tag bar baseline');
});

test('save rejects an uninitialized active-editor snapshot', async () => {
    const h = harness();
    h.mode.setCurrentContent(null);
    await assert.rejects(h.actionSaveNote('note-1'), /requires its current content snapshot/);
    assert.deepEqual(h.saves, []);
});

test('a tag-only save marks the note changed when text arrived during it', async () => {
    const h = harness();
    h.note.tags = 'books';
    h.during.save = () => { h.note.innerHTML = '<p>Choas spoken</p>'; h.during.save = () => {}; };
    await h.actionSaveNote('note-1');
    assert.deepEqual(h.saves, [['note-1', '<p>Choas</p>', 'books']]);
    assert.equal(h.mode.isDirty, true);
    assert.equal(h.mode.editSessionHasEdits, true);
    await h.actionSaveNote('note-1');
    assert.deepEqual(h.saves[1], ['note-1', '<p>Choas spoken</p>', 'books']);
});

// A list refresh hands its callers the edited note's text, and they record it as the note's.
// Dictation during Move Note Down (2026-12-03): the text arrived while the command ran, no
// input recorded it, the refresh's caller recorded it as unchanged, and Escape skipped the save.
test('text the editor kept through a refresh, with no input recorded, counts as a change', async () => {
    const h = harness();
    h.note.innerHTML = '<p>Choas spoken</p>';
    const before = h.editedNoteTextBeforeRefresh('note-1');
    assert.equal(before, '<p>Choas spoken</p>');
    h.recordTextEditorKeptThroughRefresh(before, h.note.innerHTML);
    assert.equal(h.mode.currentContent, '<p>Choas spoken</p>');
    assert.equal(h.mode.isDirty, true);
    assert.equal(h.mode.editSessionHasEdits, true);
    await h.actionSaveNote('note-1');
    assert.deepEqual(h.saves, [['note-1', '<p>Choas spoken</p>', '']]);
});

test('a refresh that left recorded text alone records nothing', () => {
    const h = harness();
    h.recordTextEditorKeptThroughRefresh(h.editedNoteTextBeforeRefresh('note-1'), h.note.innerHTML);
    assert.equal(h.mode.isDirty, false);
    assert.equal(h.mode.editSessionHasEdits, false);
    // Only how the note is drawn differs: not an edit.
    h.note.innerHTML = '<p data-render-only="true">Choas</p>';
    h.recordTextEditorKeptThroughRefresh(h.editedNoteTextBeforeRefresh('note-1'), h.note.innerHTML);
    assert.equal(h.mode.isDirty, false);
    assert.equal(h.mode.currentContent, '<p>Choas</p>');
});

test('a refresh that drew other text for the edited note records no change', () => {
    const h = harness();
    // An undo: the server's text replaces the editor's, and the caller records it.
    const before = h.editedNoteTextBeforeRefresh('note-1');
    h.note.innerHTML = '<p>Before the edit</p>';
    h.recordTextEditorKeptThroughRefresh(before, h.note.innerHTML);
    assert.equal(h.mode.isDirty, false);
    assert.equal(h.mode.currentContent, '<p>Choas</p>');
});

test('a note that is not edited, not shown or still opening has no text to compare', () => {
    const h = harness();
    assert.equal(h.editedNoteTextBeforeRefresh(null), null);
    assert.equal(h.editedNoteTextBeforeRefresh('note-2'), null);
    h.mode.setCurrentContent(null);
    assert.equal(h.editedNoteTextBeforeRefresh('note-1'), null);
    // Nothing to compare: nothing is recorded, whatever the refresh returns.
    h.recordTextEditorKeptThroughRefresh(null, '<p>Choas</p>');
    h.recordTextEditorKeptThroughRefresh('<p>Choas</p>', null);
    assert.equal(h.mode.isDirty, false);
});

test('hiding a tab during editor startup never compares a missing base to the preview', () => {
    const h = harness(true);
    assert.equal(h.editedNoteHoldsUnsavedWork('note-1'), false);
    h.mode.receiveEditorView('note-1', h.mode.editPassId, 3, '', false);
    h.mode.setCurrentContent(h.note.innerHTML);
    h.note.innerHTML = '<p>typed before hiding</p>';
    assert.equal(h.editedNoteHoldsUnsavedWork('note-1'), true);
});

// The save as the first change of a request that makes others too (change-actions.js).
test('a save sent with other changes is acknowledged by its own answer, and only once stored', async () => {
    const h = harness();
    h.note.innerHTML = '<p>new</p>';
    const answer = await h.actionSaveNoteWith('note-1', async ([save, ...others]) => {
        assert.deepEqual(others, []);
        assert.deepEqual(save.fields, {content:'<p>new</p>', tags:'', baseRevision:3});
        assert.equal(h.mode.isDirty, true, 'unsaved until its answer');
        save.answered({revision:4});
        return {outcomes:[{kind:'save', revision:4}]};
    });
    assert.equal(answer.outcomes.length, 1);
    assert.equal(h.mode.isDirty, false);
    assert.equal(h.mode.beginEditorSave('note-1', '<p>next</p>', 'next', false).revision, 4);
    assert.deepEqual(h.saves, [], 'not sent alone as well');
});

test('an uncached duplicate retries A alone and leaves newer B unsaved', async () => {
    const h = harness();
    const a = '<p>Draft A</p>';
    const b = '<p>Draft B</p>';
    h.note.innerHTML = a;
    await h.actionSaveNoteWith('note-1', async ([save]) => {
        assert.equal(save.fields.content, a);
        h.note.innerHTML = b;
        return {alreadyApplied:true, outcomes:null};
    });
    assert.deepEqual(h.saves, [['note-1', a, '']]);
    assert.equal(h.mode.lastSavedContent, a);
    assert.equal(h.mode.currentContent, b);
    assert.equal(h.mode.isDirty, true);
    await h.actionSaveNoteOnIdle('note-1');
    assert.deepEqual(h.saves, [['note-1', a, ''], ['note-1', b, '']]);
    assert.equal(h.mode.isDirty, false);
});

test('retaining a draft during a peer refresh keeps the original revision for its batch', async () => {
    const h = harness();
    h.note.innerHTML = '<p>Local draft</p>';
    h.mode.receiveEditorView('note-1', h.mode.editPassId, 4, 'peer', false);
    const rejected = h.actionSaveNoteWith('note-1', async ([save]) => {
        assert.equal(save.fields.baseRevision, 3);
        assert.equal(h.mode.savedEditorTags, '');
        throw new Error('peer conflict');
    });
    await assert.rejects(rejected, /peer conflict/);
    assert.equal(h.mode.isDirty, true);
    assert.equal(h.mode.currentContent, '<p>Local draft</p>');
});

test('with nothing to save the other changes go alone', async () => {
    const h = harness();
    await h.actionSaveNoteWith('note-1', async saves => { assert.deepEqual(saves, []); return {outcomes:[]}; });
    assert.equal(h.mode.isDirty, false);
});

test('a save whose request failed leaves the draft ready to send, and one whose answer was lost asks for its revision', async () => {
    const h = harness();
    h.note.innerHTML = '<p>new</p>';
    await assert.rejects(h.actionSaveNoteWith('note-1', async () => { throw new Error('connection lost'); }), /connection lost/);
    assert.equal(h.mode.isDirty, true);
    // Stored, but the server was started again and no longer knows what it answered.
    await h.actionSaveNoteWith('note-1', async () => ({alreadyApplied:true, outcomes:null}));
    assert.deepEqual(h.saves, [['note-1', '<p>new</p>', '']], 'sent again by itself, which changes nothing more');
    assert.equal(h.mode.isDirty, false);
});
