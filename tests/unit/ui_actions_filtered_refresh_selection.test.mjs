import { gateWithTheTurn } from './gate_stand_ins.mjs';
import { ApplicationState } from '../../app/static/js/modules/application-state.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { clearEditingStateForHiddenFilteredNote } from '../../app/static/js/modules/mode-manager/services/filtered-refresh-selection-service.js';

// Exercise the real refresh action while modeling the diff renderer's delayed DOM removal.
const uiSource = readFileSync(new URL(
    '../../app/static/js/modules/mode-manager/actions/ui-actions.js', import.meta.url,
), 'utf8');
const refreshStart = uiSource.indexOf('export async function actionRefreshAndMaybeSelect(options)');
assert.ok(refreshStart >= 0);
const refreshSource = uiSource.slice(refreshStart).replace(/^export /gm, '');

globalThis.sessionStorage = { getItem: () => null, setItem() {} };
const {ModeContextInstance} = await import('../../app/static/js/modules/mode-manager/mode-context.js');

function refreshHarness({ isRemoved, isAnimated, isFullSnapshot, editor = null }) {
    const calls = [];
    const noteElement = { id: 'edited-note' };
    const hashes = new Set(['edited-note']);
    let isElementPresent = true;
    const snapshot = { notes: {}, rootCountTotal: 1, searchRootCountTotal: 1, rootWindowStart: 0, rootBandMargin: 75, pagesClosedAtVersion: 0, editingNoteRevision: null };
    if (isFullSnapshot) {
        snapshot.structure = isRemoved ? [] : [{ id: 'edited-note', hash: 'new' }];
    } else {
        snapshot.diffOps = isRemoved ? [{ type: 'remove', noteId: 'edited-note' }] : [];
    }
    const editState = new ModeContextInstance.constructor();
    editState.setCurrentNoteId(noteElement.id);
    editState.setEditing(true);
    const ModeContext = {
        get editPassId() { return editState.editPassId; },
        get savedEditorTags() { return editState.savedEditorTags; },
        receiveEditorView: (...args) => editState.receiveEditorView(...args),
        resetTabDiffCache(tab) { calls.push(`reset:${tab}`); },
        isEditing: true, currentNoteId: 'edited-note', currentContent: '<p>saved</p>',
        activeTabId: 'tab', isInitialPageLoad: false, isCaretHidden: false,
        knownRootCount: 1, noteCount: 1,
        getExecutedSearchQuery: () => 'implied-tag',
        getRootAnchorId: () => 'edited-note',
        getVisibleRootRange: () => ({ topRootId: 'edited-note', bottomRootId: 'edited-note' }),
        setRootWindow() {},
        getNoteHashPayload: () => ({ 'edited-note': 'old' }),
        getRootCountTotals: () => ({ rootCountTotal: 1, searchRootCountTotal: 1 }),
        hasNoteHash: (id) => hashes.has(id),
        syncNoteHashesFromSnapshot(value) {
            hashes.clear();
            value.structure.forEach(({ id }) => hashes.add(id));
        },
        setCurrentContent(value) { this.currentContent = value; },
        setEditing(value) { this.isEditing = value; },
        setCurrentNoteId(value) { this.currentNoteId = value; },
    };
    const dependencies = {
        CommandGate: gateWithTheTurn(),
        ModeContext,
        replaceHeldList() {}, setSearchHighlightPhrases() {},
        // No reference pages closed with their notes in these views.
        noticeClosedReferencePages() {},
        recordNotesShown() {},
        recordEditedRootMovedElsewhere() {},
        recordLockedRoots() {},
        // No note is edited in a floating window here (editing-surface.js).
        isEditingInWindow: () => false, markNoteEditedInWindow() {},
        noticeRefusedEdit() {},
        editedNoteTextBeforeRefresh: () => editor === null ? null : editor.before,
        recordTextEditorKeptThroughRefresh() {},
        tellOtherTabsWhatIsEdited() {},
        moduleState: ApplicationState.createFields("test.refresh", { viewRequestInFlight: false }),
        Logger: { logAction() {}, logDebug() {} },
        NotesAPI: { async fetchView() {
            if (editor !== null) {
                snapshot.editingNoteId = noteElement.id;
                snapshot.editingNoteRevision = editor.serverRevision;
                snapshot.editingNoteTags = editor.serverTags;
            }
            return { snapshot };
        } },
        CONFIG: { DEBUG: { LOG_API_CALLS: false }, EDITOR: { DEFAULT_CURSOR_POSITION: 'START' } },
        document: { querySelector: () => isElementPresent ? noteElement : null },
        findListNoteElement: () => isElementPresent ? noteElement : null,
        console: { log() {} },
        applyDifferentialView() {
            if (isRemoved) {
                hashes.delete('edited-note');
                isElementPresent = isAnimated;
            }
            return {
                notesContainer: {}, editingNoteElement: isElementPresent ? noteElement : null,
                renderedEditingNote: editor !== null && editor.redrawn,
            };
        },
        syncTagBar(element) { if (element) calls.push('sync-editor'); },
        clearTagBar() { calls.push('clear-tags'); },
        detachEditorSurface() { calls.push('detach-editor'); },
        attachEditorSurface() { calls.push('attach-editor'); },
        clearEditingStateForHiddenFilteredNote,
        initializeEditSessionCollapseStateFromNoteElement() {},
        DOMUtils: {
            getNoteContentHTML: () => '<p>saved</p>', getNoteContent: () => ({}),
            setNoteEditable() {}, revealCaret() {}, focusNoteEdge() {},
        },
        updateSearchResultsCount() {}, updateRootSortIndicator() {}, updateDateRangeIndicator() {}, updateFileFilterIndicator() {}, async updateVirtualFolders() {}, updateUntaggedViewIndicator() {}, updateReferenceSourceIndicator() {},
        rebuildRootDateSeparators() {}, rebuildFileSizePills() {}, async refreshBacklinksPanel() {},
        captureViewportRoot: () => null, holdViewportRoot() {},
        measureVisibleRootRange: () => null,
    };
    const refresh = new Function(...Object.keys(dependencies),
        `let viewRequestInFlight = false;\n${refreshSource}\nreturn actionRefreshAndMaybeSelect;`,
    )(...Object.values(dependencies));
    function baseRevision() {
        const save = editState.beginEditorSave(noteElement.id, 'test', 'other tags', false);
        editState.finishEditorSave(save);
        return save.revision;
    }
    return { refresh, ModeContext, calls, baseRevision, editState };
}

for (const isFullSnapshot of [false, true]) {
    test(`the save revision follows the editor through opening, refresh and redraw (full=${isFullSnapshot})`, async () => {
        const editor = {before: null, redrawn: false, serverRevision: 4, serverTags: 'original'};
        const { refresh, baseRevision, ModeContext } = refreshHarness({ isRemoved: false, isAnimated: false, isFullSnapshot, editor });
        await refresh({});
        assert.equal(baseRevision(), 4, 'opening a reused element starts a fresh edit');

        editor.before = '<p>saved</p>';
        editor.serverRevision = 5;
        editor.serverTags = 'changed';
        await refresh({});
        await refresh({});
        assert.equal(baseRevision(), 4, 'retaining the editor keeps its base even across repeated refreshes');

        assert.equal(ModeContext.savedEditorTags, 'original');
        editor.redrawn = true;
        await refresh({});
        assert.equal(ModeContext.savedEditorTags, 'changed');
        assert.equal(baseRevision(), 5, 'taking the server copy takes its revision even when the HTML looks the same');
    });

    for (const isAnimated of [false, true]) {
        test(`refresh clears removed edit selection before animation completes (full=${isFullSnapshot}, animated=${isAnimated})`, async () => {
            const { refresh, ModeContext, calls } = refreshHarness({
                isRemoved: true, isAnimated, isFullSnapshot,
            });
            assert.equal(await refresh({}), null);
            assert.equal(ModeContext.isEditing, false);
            assert.equal(ModeContext.currentNoteId, null);
            assert.equal(ModeContext.currentContent, null);
            assert.deepEqual(calls, ['detach-editor', 'clear-tags']);
        });
    }

    test(`refresh preserves editing when the note remains in context (full=${isFullSnapshot})`, async () => {
        const { refresh, ModeContext, calls } = refreshHarness({
            isRemoved: false, isAnimated: true, isFullSnapshot,
        });
        assert.equal(await refresh({}), '<p>saved</p>');
        assert.equal(ModeContext.isEditing, true);
        assert.equal(ModeContext.currentNoteId, 'edited-note');
        assert.ok(calls.includes('attach-editor'));
        assert.ok(!calls.includes('detach-editor'));
    });
}

test('clearEditingStateForHiddenFilteredNote clears editing selection and editor chrome', () => {
    const calls = [];
    const modeContext = {
        isEditing: true,
        currentNoteId: 'note-1',
        currentContent: '<p>draft</p>',
        setCurrentContent(value) {
            calls.push(['setCurrentContent', value]);
            this.currentContent = value;
        },
        setEditing(value) {
            calls.push(['setEditing', value]);
            this.isEditing = value;
        },
        setCurrentNoteId(value) {
            calls.push(['setCurrentNoteId', value]);
            this.currentNoteId = value;
        },
    };

    clearEditingStateForHiddenFilteredNote({
        modeContext,
        detachEditorSurfaceFn() {
            calls.push(['detachEditorSurface']);
        },
        clearTagBarFn() {
            calls.push(['clearTagBar']);
        },
    });

    assert.equal(modeContext.isEditing, false);
    assert.equal(modeContext.currentNoteId, null);
    assert.equal(modeContext.currentContent, null);
    assert.deepEqual(calls, [
        ['setCurrentContent', null],
        ['detachEditorSurface'],
        ['clearTagBar'],
        ['setEditing', false],
        ['setCurrentNoteId', null],
    ]);
});

test('an editor view overtaken by a completed exit cannot draw or acknowledge the previous pass', async () => {
    const editor = {before: null, redrawn: true, serverRevision: 4, serverTags: 'old'};
    const {refresh, ModeContext, calls, editState} = refreshHarness({
        isRemoved: false, isAnimated: false, isFullSnapshot: true, editor,
    });
    const answer = refresh({});
    editState.setEditing(false);
    ModeContext.isEditing = false;
    ModeContext.currentNoteId = null;
    await answer;
    assert.deepEqual(calls, ['reset:tab']);
    assert.equal(editState.savedEditorTags, null);
});
