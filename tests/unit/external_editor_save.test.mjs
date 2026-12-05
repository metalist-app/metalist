import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../../app/static/js/modules/mode-manager/actions/content-actions.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');

function harness() {
    const saves = [];
    const during = {save: () => {}};
    const note = {innerHTML:'<p>Choas</p>', dataset:{noteTags:''}, tags:''};
    const mode = {
        currentNoteId:'note-1', currentContent:note.innerHTML, lastSavedContent:null,
        isDirty:false, editSessionHasEdits:false, isActive:false, isEditing:true,
        isEditingNote(noteId) { return this.isEditing && this.currentNoteId === noteId; },
        setCurrentContent(value) { assert.notEqual(this.currentContent, value); this.currentContent = value; },
        setLastSavedContent(value) { assert.notEqual(this.lastSavedContent, value); this.lastSavedContent = value; },
        setDirty(value) { assert.notEqual(this.isDirty, value); this.isDirty = value; },
        markEditSessionHasEdits() { assert.equal(this.editSessionHasEdits, false); this.editSessionHasEdits = true; },
    };
    const dependencies = {
        ModeContext:mode,
        Logger:{logAction() {}, logDebug() {}, LogCategory:{DEBUG:'debug', STATE:'state'}},
        NotesAPI:{async saveNote(noteId, content, tags, baseRevision) { assert.equal(baseRevision, 3); saves.push([noteId, content, tags]); during.save(); return {status:'success', revision:4}; }},
        // The revision the note was opened at, and the one each save answers with (note-revision.js).
        noteRevisionOf:() => 3,
        recordNoteRevision(element, revision) { assert.equal(revision, 4); },
        DOMUtils:{getNoteContentHTML:element => element.innerHTML},
        findNoteElement:() => note,
        getTagBarValue:element => element.tags,
        setTagBarValue(element, value) { element.tags = value; element.dataset.noteTags = value; },
        // Saved tags become the tag bar's baseline, so a later accepted proposal shows in it.
        markTagBarSaved(element, value) { element.savedTags = value; },
        sanitizeNoteHtmlForStorage:html => html.replaceAll(' data-render-only="true"', ''),
    };
    const actions = new Function(...Object.keys(dependencies), `${source}\nreturn {actionSaveNote, actionSaveNoteOnIdle, editedNoteHoldsUnsavedWork, editedNoteTextBeforeRefresh, recordTextEditorKeptThroughRefresh};`)(...Object.values(dependencies));
    return {note, mode, saves, during, ...actions};
}

for (const saveAction of ['actionSaveNote', 'actionSaveNoteOnIdle']) {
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
    typed.mode.isDirty = true;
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

test('tag-only save still persists tags without claiming a content edit', async () => {
    const h = harness();
    h.note.tags = 'books';
    await h.actionSaveNote('note-1');
    assert.deepEqual(h.saves, [['note-1', '<p>Choas</p>', 'books']]);
    assert.equal(h.mode.editSessionHasEdits, false);
    assert.equal(h.note.savedTags, 'books', 'the saved tags are the tag bar baseline');
});

test('save rejects an uninitialized active-editor snapshot', async () => {
    const h = harness();
    h.mode.currentContent = null;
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
    h.mode.currentContent = null;
    assert.equal(h.editedNoteTextBeforeRefresh('note-1'), null);
    // Nothing to compare: nothing is recorded, whatever the refresh returns.
    h.recordTextEditorKeptThroughRefresh(null, '<p>Choas</p>');
    h.recordTextEditorKeptThroughRefresh('<p>Choas</p>', null);
    assert.equal(h.mode.isDirty, false);
});
