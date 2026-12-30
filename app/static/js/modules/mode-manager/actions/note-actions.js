import { isVaultReadOnly } from '../../deployment-profile.js';
import { ReadOnlyVault } from '../../read-only-vault.js';
import { findNoteElement, isEditedWindowsOwnNote, isEditingInWindow, redrawsEditedNoteInWindow } from '../../editing-surface.js';
import { ChangeAlreadyApplied } from '../../expected-errors.js';
import { showGalleryAndThoseAboveAsOutline } from '../services/gallery-view-service.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { NotesAPI } from '../../api-client.js';
import { DOMUtils } from '../../dom-utils.js';
import { CONFIG } from '../../config.js';
import { ErrorHandler } from '../../error-handler.js';
import { getTagBarValue } from '../services/tag-bar-service.js';
import { scrollWindowToYFastAnimated } from '../services/animated-scroll-service.js';
import { isRootReorderLocked } from '../services/root-sort-service.js';
import { blockRootNoteCreation } from '../services/root-note-creation-service.js';
import { selectSplitSegmentHtmls } from '../services/note-split-service.js';
import { sanitizeNoteHtmlForStorage } from '../../note-html-sanitizer.js';
import { scrollNoteIntoView, scheduleScrollNoteIntoView } from '../services/scroll-restoration-service.js';
import { captureViewportRoot } from '../services/viewport-hold-service.js';
import { shouldExitEditingBeforeCollapseToggle } from '../services/collapse-editing-policy-service.js';
import { shouldMarkExpandedEditSession } from '../services/edit-session-collapse-policy-service.js';
import { resolveNotePasteResponse } from '../services/clipboard-shortcut-policy-service.js';
import { NOTE_MADE_BEFORE, recordNoteInteractionIfNew } from '../services/search-interaction-service.js';
import {
    formattingRemovalSelectionOffsets,
    removeFormattingFromSelectedRange,
    resolveActiveFormattingRemovalRange,
    restoreFormattingRemovalSelection,
} from '../services/selected-formatting-removal-service.js';
import { actionSaveNote, applyEditorTagChange } from './content-actions.js';
import { actionChangeNotes, editedNoteToSave, NO_CREDIT, NO_NOTE_SAVED, nothingMore } from './change-actions.js';
import {
    actionChangeAndOpenNote,
    actionCreateAndEditNote,
    actionDeselectNoteAndChange,
    actionExitEditingAndChange,
    actionSwitchNotes,
} from './selection-actions.js';
import { MS_PER_SECOND } from '../../time-units.js';
import { refuseOutsideLinkedNote, searchQueryForNewNotes } from '../services/reference-page-edit-guard.js';

const ROOT_REORDER_BLOCKED_BANNER_SECONDS = 5;
const COPIED_NOTE_MISSING_BANNER_SECONDS = 6;

function hideCaretAfterProgrammaticEdit() {
    // Repeated structural commands can run while the caret is already hidden from the first command.
    if (!ModeContext.isCaretHidden) {
        ModeContext.markCaretHidden();
    }
}

// A move, indent or outdent with the edited note's save, its search credit and the list after it,
// in one request (change-actions.js). `change`: what NotesAPI sends; `refresh`: the list read's
// options. The edited note's caret hides once the change has answered, in the editing pass that
// asked. Answers what the list read answers.
async function refreshWithStructuralChange(noteId, creditType, change, refresh) {
    const pass = ModeContext.editPassId;
    return actionChangeNotes({
        savedNoteId: editedNoteToSave(noteId),
        listChanges: () => [change],
        credit: { noteId, type: creditType },
        onApplied() {
            if (pass === ModeContext.editPassId && ModeContext.isEditing) {
                hideCaretAfterProgrammaticEdit();
            }
        },
        refresh,
    });
}

// One step up or down among its siblings. With no sibling on that side nothing changes, and the
// list is only read. Siblings keep their parent, so no folder total changes.
async function refreshAfterSiblingStep(noteId, direction, refresh) {
    const step = NotesAPI.siblingStep(noteId, direction);
    if (step === null) {
        if (ModeContext.isEditing) {
            hideCaretAfterProgrammaticEdit();
        }
        return actionChangeNotes({
            savedNoteId: editedNoteToSave(noteId), listChanges: () => [], credit: NO_CREDIT, onApplied: nothingMore, refresh,
        });
    }
    return refreshWithStructuralChange(
        noteId, 'move', NotesAPI.moveChange({ noteId, ...step }), { ...refresh, keepsFolderTotals: true },
    );
}

function getFirstTextNode(fragment) {
    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT, null);
    return walker.nextNode();
}

function getLastTextNode(fragment) {
    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT, null);
    let lastNode = null;
    let currentNode = walker.nextNode();
    while (currentNode) {
        lastNode = currentNode;
        currentNode = walker.nextNode();
    }
    return lastNode;
}

function isWhitespaceOnlyTextNode(node) {
    if (!(node instanceof Text)) {
        return false;
    }
    const normalized = node.data.replace(/\u00A0/g, ' ');
    return normalized.trim().length === 0;
}

function hasNonTextRenderableContent(element) {
    if (!(element instanceof HTMLElement)) {
        return false;
    }
    return Boolean(
        element.querySelector('img,video,audio,iframe,svg,math,canvas,input,textarea,button,table,hr')
    );
}

function isVisuallyEmptyElement(node) {
    if (!(node instanceof HTMLElement)) {
        return false;
    }
    const tagName = node.tagName.toLowerCase();
    if (tagName === 'br') {
        return true;
    }
    if (hasNonTextRenderableContent(node)) {
        return false;
    }
    const normalizedText = node.textContent ? node.textContent.replace(/\u00A0/g, ' ') : '';
    return normalizedText.trim().length === 0;
}

function scheduleMovedNoteIntoView(noteId) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('scheduleMovedNoteIntoView requires a non-empty noteId');
    }
    scheduleScrollNoteIntoView(noteId, {
        scrollOptions: {
            align: 'nearest',
        },
    });
}

function removeCachedHashesForDomSubtree(noteId) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('removeCachedHashesForDomSubtree requires noteId string');
    }

    // The cache holds only what the last view rendered, so a note on screen may
    // have no entry (the differential view forgets entries the same way).
    const forgetCachedHash = (id) => {
        if (ModeContext.hasNoteHash(id)) {
            ModeContext.removeNoteHash(id);
        }
    };
    const noteElement = findNoteElement(noteId);
    if (!noteElement) {
        forgetCachedHash(noteId);
        return;
    }

    forgetCachedHash(noteId);
    const descendantElements = noteElement.querySelectorAll('.note[data-note-id]');
    descendantElements.forEach((element) => {
        const descendantId = element.dataset.noteId;
        if (typeof descendantId !== 'string' || descendantId.length === 0) {
            throw new Error('Deleted subtree descendant missing note id');
        }
        forgetCachedHash(descendantId);
    });
}

function shouldBlockRootReorder(noteId, contextLabel) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('shouldBlockRootReorder requires noteId string');
    }

    if (!isRootReorderLocked(ModeContext.activeTabSortMode)) {
        return false;
    }

    const noteElement = DOMUtils.getNoteById(noteId);
    const parentId = typeof noteElement.dataset.parentId === 'string' ? noteElement.dataset.parentId : '';
    if (parentId.length > 0) {
        return false;
    }

    Logger.logNoop('Root reorder blocked by active sort mode', {
        noteId,
        context: contextLabel,
        sortMode: ModeContext.activeTabSortMode,
    });
    ErrorHandler.showInfoBanner(
        'Root-note reordering is disabled while a sort order is active.',
        ROOT_REORDER_BLOCKED_BANNER_SECONDS * MS_PER_SECOND,
    );
    return true;
}

function isRootNoteId(noteId) {
    const noteElement = DOMUtils.getNoteById(noteId);
    return !(typeof noteElement.dataset.parentId === 'string' && noteElement.dataset.parentId.length > 0);
}

function stripEdgeEmptyNodes(fragment) {
    while (fragment.firstChild) {
        const firstChild = fragment.firstChild;
        if (isWhitespaceOnlyTextNode(firstChild) || isVisuallyEmptyElement(firstChild)) {
            fragment.removeChild(firstChild);
            continue;
        }
        break;
    }

    while (fragment.lastChild) {
        const lastChild = fragment.lastChild;
        if (isWhitespaceOnlyTextNode(lastChild) || isVisuallyEmptyElement(lastChild)) {
            fragment.removeChild(lastChild);
            continue;
        }
        break;
    }
}

function trimLeadingWhitespaceFromFragment(fragment) {
    while (true) {
        const firstTextNode = getFirstTextNode(fragment);
        if (!firstTextNode) {
            return;
        }
        const trimmed = firstTextNode.data.replace(/^\s+/, '');
        if (trimmed.length === 0) {
            const parentNode = firstTextNode.parentNode;
            if (!parentNode) {
                throw new Error('Text node missing parent during leading-trim');
            }
            parentNode.removeChild(firstTextNode);
            continue;
        }
        firstTextNode.data = trimmed;
        return;
    }
}

function trimTrailingWhitespaceFromFragment(fragment) {
    while (true) {
        const lastTextNode = getLastTextNode(fragment);
        if (!lastTextNode) {
            return;
        }
        const trimmed = lastTextNode.data.replace(/\s+$/, '');
        if (trimmed.length === 0) {
            const parentNode = lastTextNode.parentNode;
            if (!parentNode) {
                throw new Error('Text node missing parent during trailing-trim');
            }
            parentNode.removeChild(lastTextNode);
            continue;
        }
        lastTextNode.data = trimmed;
        return;
    }
}

function fragmentToHtml(fragment) {
    const container = document.createElement('div');
    container.appendChild(fragment);
    return container.innerHTML;
}

function normalizeRangeToSplitSegment(range) {
    if (!(range instanceof Range)) {
        throw new Error('normalizeRangeToSplitSegment requires Range');
    }

    const fragment = range.cloneContents();
    stripEdgeEmptyNodes(fragment);
    trimLeadingWhitespaceFromFragment(fragment);
    trimTrailingWhitespaceFromFragment(fragment);

    const text = typeof fragment.textContent === 'string' ? fragment.textContent : '';
    const html = fragmentToHtml(fragment);
    return {
        html,
        hasText: text.trim().length > 0,
    };
}

function buildSplitSegmentsFromSelection(contentElement) {
    if (!(contentElement instanceof HTMLElement)) {
        throw new Error('buildSplitSegmentsFromSelection requires content element');
    }

    const selection = window.getSelection();
    if (!selection) {
        throw new Error('Selection API unavailable while splitting note');
    }
    if (selection.rangeCount === 0) {
        return [];
    }

    const range = selection.getRangeAt(0);
    if (!contentElement.contains(range.startContainer) || !contentElement.contains(range.endContainer)) {
        return [];
    }

    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(contentElement);
    beforeRange.setEnd(range.startContainer, range.startOffset);

    const afterRange = document.createRange();
    afterRange.selectNodeContents(contentElement);
    afterRange.setStart(range.endContainer, range.endOffset);

    const candidateRanges = range.collapsed
        ? [beforeRange, afterRange]
        : [beforeRange, range.cloneRange(), afterRange];

    const normalizedSegments = [];
    for (const candidateRange of candidateRanges) {
        normalizedSegments.push(normalizeRangeToSplitSegment(candidateRange));
    }

    return selectSplitSegmentHtmls(normalizedSegments, range.collapsed);
}

export async function toggleTodoDone(noteId) {
    const startedAt = performance.now();
    Logger.logAction('toggleTodoDone', {
        noteId,
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        isLoading: ModeContext.isLoading
    });

    if (!noteId) {
        throw new Error('Cannot toggle todo/done: noteId is required');
    }

    await toggleOutsideEditing(NotesAPI.toggleTodoChange(noteId), { startedAt, context: 'toggleTodoDone' });
}

// A click on a box, a callout or a fold in a note's text: the note being edited is saved and left,
// and the list comes back changed, in one request (change-actions.js).
async function toggleOutsideEditing(change, refresh) {
    await actionExitEditingAndChange({
        listChanges: () => [change],
        credit: { noteId: change.noteId, type: 'command' },
        onApplied: nothingMore,
        refresh,
    });
}

// A click on a task's box in a Markdown note (docs/ui/content-formatting.md, Tasks).
export async function toggleMarkdownTask(noteId, taskIndex, isTicked) {
    const startedAt = performance.now();
    Logger.logAction('toggleMarkdownTask', { noteId, taskIndex, isTicked });
    await toggleOutsideEditing(
        NotesAPI.toggleTaskChange(noteId, taskIndex, isTicked), { startedAt, context: 'toggleMarkdownTask' },
    );
}

// A click on a folding callout's title in a Markdown note (docs/ui/content-formatting.md, Callouts).
export async function toggleMarkdownCallout(noteId, calloutIndex, isOpen) {
    const startedAt = performance.now();
    Logger.logAction('toggleMarkdownCallout', { noteId, calloutIndex, isOpen });
    await toggleOutsideEditing(
        NotesAPI.toggleCalloutChange(noteId, calloutIndex, isOpen), { startedAt, context: 'toggleMarkdownCallout' },
    );
}

// A click on the title of a <details> fold written in a Markdown note (docs/ui/content-formatting.md, HTML).
export async function toggleMarkdownFold(noteId, foldIndex, isOpen) {
    const startedAt = performance.now();
    Logger.logAction('toggleMarkdownFold', { noteId, foldIndex, isOpen });
    await toggleOutsideEditing(
        NotesAPI.toggleFoldChange(noteId, foldIndex, isOpen), { startedAt, context: 'toggleMarkdownFold' },
    );
}

export async function addSelectedTextAsTag(noteId, selectedText) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('addSelectedTextAsTag requires noteId string');
    }
    if (typeof selectedText !== 'string' || selectedText.length === 0) {
        throw new Error('addSelectedTextAsTag requires selectedText string');
    }

    const isEditingTarget = ModeContext.isEditingNote(noteId);
    const passId = ModeContext.editPassId;
    let response = null;
    await actionChangeNotes({
        savedNoteId: isEditingTarget ? noteId : NO_NOTE_SAVED,
        listChanges: () => [{
            ...NotesAPI.tagFromTextChange(noteId, selectedText),
            answered(outcome) {
                requireAddedTag(outcome);
                response = outcome;
                if (isEditingTarget) applyEditorTagChange(DOMUtils.getNoteById(noteId), passId, outcome);
            },
        }],
        credit: NO_CREDIT,
        onApplied: nothingMore,
        refresh: { startedAt: performance.now(), context: 'addSelectedTextAsTag' },
    });
    // Added, but which tag it became is lost with its answer: the list shows it.
    if (response === null) throw new ChangeAlreadyApplied('addSelectedTextAsTag', null);
    return response;
}

function requireAddedTag(outcome) {
    if (outcome.status !== 'added' && outcome.status !== 'exists') {
        throw new Error(`Unknown add-selected-text-tag status: ${outcome.status}`);
    }
    if (typeof outcome.tag !== 'string' || outcome.tag.length === 0) {
        throw new Error('Add-selected-text-tag response missing resolved tag');
    }
    if (typeof outcome.tags !== 'string') {
        throw new Error('Add-selected-text-tag response missing note tags');
    }
}

export async function runShellNote(noteId, timeoutSeconds) {
    Logger.logAction('runShellNote', {
        noteId,
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        isLoading: ModeContext.isLoading
    });

    if (!noteId) {
        throw new Error('Cannot run shell: noteId is required');
    }

    if (ModeContext.isEditing) {
        throw new Error(`runShellNote called while editing note ${ModeContext.currentNoteId}`);
    }

    const response = await NotesAPI.runShell(noteId, timeoutSeconds);
    await recordNoteInteractionIfNew(noteId, 'command');
    return response;
}

export async function getShellRun(noteId, runId) {
    if (!noteId) {
        throw new Error('Cannot get shell run: noteId is required');
    }
    if (!runId) {
        throw new Error('Cannot get shell run: runId is required');
    }

    return NotesAPI.getShellRun(noteId, runId);
}

// A deletion with the list after it in one request (change-actions.js). `forgetNote` runs once
// the note is deleted and before the list is drawn: the list is drawn only when the page's
// current note is still the one it was asked for.
async function deleteNoteAndRefresh(noteId, { startedAt, context, forgetNote }) {
    await actionChangeNotes({
        savedNoteId: NO_NOTE_SAVED,
        listChanges: () => [NotesAPI.deleteChange({ noteId })],
        credit: NO_CREDIT,
        onApplied() {
            removeCachedHashesForDomSubtree(noteId);
            forgetNote();
        },
        refresh: { startedAt, context },
    });
}

export async function deleteNote(noteId) {
    const startedAt = performance.now();

    Logger.logAction('deleteNote', {
        noteId,
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId
    });

    if (!noteId) {
        throw new Error('Cannot delete note: noteId is required');
    }

    if (ModeContext.currentNoteId !== noteId) {
        throw new Error(`Programming error: Deleting note ${noteId}, but currentNoteId is ${ModeContext.currentNoteId}`);
    }

    if (!ModeContext.isEditing) {
        throw new Error(`Programming error: Deleting current note ${noteId}, but isEditing is false`);
    }

    ModeContext.setEditing(false);
    ModeContext.setCurrentNoteId(null);

    if (ModeContext.currentContent !== null) {
        ModeContext.setCurrentContent(null);
    }

    if (ModeContext.isDirty) {
        ModeContext.setDirty(false);
    }

    // Edit mode was left above, so nothing of the note is left to forget.
    await deleteNoteAndRefresh(noteId, { startedAt, context: 'deleteNote', forgetNote() {} });
}

export async function deleteNoteOutsideEdit(noteId) {
    const startedAt = performance.now();

    Logger.logAction('deleteNoteOutsideEdit', {
        noteId,
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        isLoading: ModeContext.isLoading
    });

    if (!noteId) {
        throw new Error('Cannot delete note: noteId is required');
    }

    if (ModeContext.isEditing) {
        throw new Error(`Programming error: deleteNoteOutsideEdit called while editing note ${ModeContext.currentNoteId}`);
    }

    await deleteNoteAndRefresh(noteId, {
        startedAt,
        context: 'deleteNoteOutsideEdit',
        forgetNote() {
            if (ModeContext.currentNoteId === noteId) {
                ModeContext.setCurrentNoteId(null);
            }
            if (ModeContext.currentContent !== null) {
                ModeContext.setCurrentContent(null);
            }
        },
    });
}

export async function createNote() {
    const currentNoteId = ModeContext.isEditing ? ModeContext.currentNoteId : null;
    return await createNoteWithPlacement(currentNoteId === null);
}

export async function createNoteAtTop() {
    return await createNoteWithPlacement(true);
}

// The root a new top note goes above. The first loaded note is the list's first root only when
// the band of loaded roots starts there; otherwise '', and the server finds the true top.
function firstVisibleRootId() {
    const firstVisibleNote = document.querySelector('#notes-container .note');
    return firstVisibleNote && !ModeContext.hasRootsAboveWindow() ? firstVisibleNote.dataset.noteId : '';
}

/**
 * A new top note with its text and tags already in it, shown and not opened (a password, which is
 * never drawn as text on its way in): the note and the list after it in one request, the list at
 * its top. Refused where any new top note is. Answers whether it was added, and whether the view
 * shows it: a search can leave it out, and with no caret in it nothing else keeps it in the list.
 */
export async function addNoteWithTextAtTop({ content, tags, context }) {
    if (ModeContext.isEditing) throw new Error('addNoteWithTextAtTop is for when no note is being edited');
    if (isVaultReadOnly()) {
        ReadOnlyVault.show();
        return { isAdded: false, isShown: false };
    }
    if (refuseOutsideLinkedNote('root', '', '') || blockRootNoteCreation('top', context)) {
        return { isAdded: false, isShown: false };
    }
    const firstVisibleNoteId = firstVisibleRootId();
    const isTopLoaded = !ModeContext.hasRootsAboveWindow();
    if (!isTopLoaded) ModeContext.resetTabDiffCache(ModeContext.activeTabId, { preserveRootAnchor: false });
    let addedNoteId = null;
    await actionChangeNotes({
        savedNoteId: NO_NOTE_SAVED,
        listChanges: () => [{
            ...NotesAPI.newNoteWithTextChange({ content, tags, firstVisibleNoteId, searchQuery: searchQueryForNewNotes() }),
            answered(outcome) { addedNoteId = outcome.id; },
        }],
        credit: NO_CREDIT,
        onApplied: nothingMore,
        refresh: isTopLoaded ? { context } : { context, startAtListTop: true, scrollToTopAfterRender: true },
    });
    // Added, but its answer was lost: which note it is, is not known here.
    if (addedNoteId === null) throw new ChangeAlreadyApplied(context, null);
    if (isTopLoaded) scrollWindowToYFastAnimated(0);
    return { isAdded: true, isShown: findNoteElement(addedNoteId) !== null };
}

// A new note directly below another ('sibling') or under it ('child'), open for editing.
function createNoteBeside(noteId, placement, context) {
    const searchQuery = searchQueryForNewNotes();
    return actionCreateAndEditNote({
        context,
        change: NotesAPI.newNoteChange({ noteId, placement, searchQuery }),
        create() {
            if (placement === 'child') return NotesAPI.createChild(noteId, searchQuery);
            return NotesAPI.createSibling(noteId, searchQuery);
        },
    });
}

async function createNoteWithPlacement(placeAtTop) {
    if (typeof placeAtTop !== 'boolean') {
        throw new Error('createNoteWithPlacement requires boolean placeAtTop');
    }
    // A read-only vault takes no new note: answered by its card (read-only-vault.js).
    if (isVaultReadOnly()) {
        ReadOnlyVault.show();
        return null;
    }

    Logger.logAction('createNote', {
        currentNoteId: ModeContext.currentNoteId,
        isEditing: ModeContext.isEditing,
        isDirty: ModeContext.isDirty,
        placeAtTop,
    });

    const currentNoteId = ModeContext.isEditing ? ModeContext.currentNoteId : null;

    // In a floating window, beside the window's own note is outside the window: no note goes there.
    if (!placeAtTop && currentNoteId && isEditedWindowsOwnNote(currentNoteId)) {
        return null;
    }
    // A sibling of a child note is not a root note, so the sort does not limit it.
    if (!placeAtTop && currentNoteId) {
        if (refuseOutsideLinkedNote('sibling', currentNoteId, '')) {
            return null;
        }
        if (isRootNoteId(currentNoteId) && blockRootNoteCreation('below', 'createNote')) {
            return null;
        }
    } else if (refuseOutsideLinkedNote('root', '', '') || blockRootNoteCreation('top', 'createNote')) {
        return null;
    }

    let newNoteId;
    if (!placeAtTop && currentNoteId) {
        Logger.logDebug('Creating new sibling note after note', {
            currentNoteId,
            searchQuery: ModeContext.searchQuery,
        }, Logger.LogCategory.DEBUG);
        newNoteId = await createNoteBeside(currentNoteId, 'sibling', 'createNote');
    } else {
        // Editing the new note centres the band on it.
        const firstVisibleNoteId = firstVisibleRootId();

        Logger.logDebug('Creating new note at top of list', {
            firstVisibleNoteId,
            searchQuery: ModeContext.searchQuery,
        }, Logger.LogCategory.DEBUG);
        const searchQuery = searchQueryForNewNotes();
        newNoteId = await actionCreateAndEditNote({
            context: 'createNoteAtTop',
            change: NotesAPI.newTopNoteChange({ firstVisibleNoteId, searchQuery }),
            create: () => NotesAPI.createNote(firstVisibleNoteId, searchQuery),
        });
    }

    if (placeAtTop) {
        scrollWindowToYFastAnimated(0);
    }

    return newNoteId;
}

// ⌘⌥Enter: a new note one level out, right after the edited note's parent (so below
// the parent's whole branch). On a root note, or outside edit mode, there is no level
// out: it is ⌘Enter's note.
export async function createNoteAfterParent() {
    Logger.logAction('createNoteAfterParent', {
        currentNoteId: ModeContext.currentNoteId,
        isEditing: ModeContext.isEditing,
        isDirty: ModeContext.isDirty,
    });

    const currentNoteId = ModeContext.isEditing ? ModeContext.currentNoteId : null;
    // The window's own note has no level out in its window, as a root has none: ⌘Enter's note
    // (which createNote refuses there).
    if (currentNoteId === null || isRootNoteId(currentNoteId) || isEditedWindowsOwnNote(currentNoteId)) {
        return await createNote();
    }

    if (refuseOutsideLinkedNote('afterParent', currentNoteId, '')) {
        return null;
    }
    const parentNoteId = DOMUtils.getNoteById(currentNoteId).dataset.parentId;
    // Beside the window's own note is outside its window.
    if (isEditedWindowsOwnNote(parentNoteId)) {
        return null;
    }
    // A sibling of a root parent is itself a root, which a sort may forbid here.
    if (isRootNoteId(parentNoteId) && blockRootNoteCreation('below', 'createNoteAfterParent')) {
        return null;
    }

    Logger.logDebug('Creating new note after parent', {
        currentNoteId,
        parentNoteId,
        searchQuery: ModeContext.searchQuery,
    }, Logger.LogCategory.DEBUG);
    return await createNoteBeside(parentNoteId, 'sibling', 'createNoteAfterParent');
}

export async function createChildNote() {
    let startedAt = performance.now();

    Logger.logAction('createChildNote', {
        currentNoteId: ModeContext.currentNoteId,
        isEditing: ModeContext.isEditing,
        isDirty: ModeContext.isDirty
    });

    const currentNoteId = ModeContext.currentNoteId;

    if (!currentNoteId) {
        Logger.logDebug('Cannot create child note: no parent note selected', {}, Logger.LogCategory.DEBUG);
        return await createNote();
    }
    if (refuseOutsideLinkedNote('child', currentNoteId, '')) {
        return null;
    }

	    Logger.logDebug('Creating new child note under parent', { 
        parentNoteId: currentNoteId 
    }, Logger.LogCategory.DEBUG);
    
    // Under a gallery note the new note would be hidden behind its grid (gallery-view-service.js).
    await showGalleryAndThoseAboveAsOutline(currentNoteId);
    await createNoteBeside(currentNoteId, 'child', 'createChildNote');
}

export async function moveNoteUp(noteId) {
    let startedAt = performance.now();

    Logger.logAction('moveNoteUp', {
        noteId,
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        isDirty: ModeContext.isDirty
    });

    if (!noteId) {
        throw new Error('Cannot move note: noteId is required');
    }
    if (refuseOutsideLinkedNote('move', noteId, '')) {
        return;
    }
    if (shouldBlockRootReorder(noteId, 'moveNoteUp')) {
        return;
    }

    const newContent = await refreshAfterSiblingStep(noteId, 'up', { startedAt, context: 'moveNoteUp' });

    if (ModeContext.currentContent !== newContent) {
        ModeContext.setCurrentContent(newContent);
    }

    scheduleMovedNoteIntoView(noteId);
}

export async function moveNoteDown(noteId) {
    let startedAt = performance.now();

    Logger.logAction('moveNoteDown', {
        noteId,
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        isDirty: ModeContext.isDirty
    });

    if (!noteId) {
        throw new Error('Cannot move note: noteId is required');
    }
    if (refuseOutsideLinkedNote('move', noteId, '')) {
        return;
    }
    if (shouldBlockRootReorder(noteId, 'moveNoteDown')) {
        return;
    }

    const newContent = await refreshAfterSiblingStep(noteId, 'down', { startedAt, context: 'moveNoteDown' });

    if (ModeContext.currentContent !== newContent) {
        ModeContext.setCurrentContent(newContent);
    }

    scheduleMovedNoteIntoView(noteId);
}

export async function moveNoteToTop(noteId) {
    const startedAt = performance.now();

    Logger.logAction('moveNoteToTop', {
        noteId,
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        isDirty: ModeContext.isDirty,
        searchQuery: ModeContext.searchQuery,
    });

    if (!noteId) {
        throw new Error('Cannot move note to top: noteId is required');
    }
    if (shouldBlockRootReorder(noteId, 'moveNoteToTop')) {
        return;
    }

    const searchQuery = searchQueryForNewNotes();
    const newContent = await refreshWithStructuralChange(
        noteId,
        'move',
        NotesAPI.moveToEdgeChange({ noteId, edge: 'top', searchQuery }),
        { startedAt, context: 'moveNoteToTop', keepsFolderTotals: true },
    );

    if (ModeContext.currentContent !== newContent) {
        ModeContext.setCurrentContent(newContent);
    }

    scheduleMovedNoteIntoView(noteId);
}

function adjacentRootElement(rootElement, direction) {
    let sibling = direction === 'previous' ? rootElement.previousElementSibling : rootElement.nextElementSibling;
    while (sibling !== null && !sibling.classList.contains(CONFIG.CLASSES.NOTE)) {
        sibling = direction === 'previous' ? sibling.previousElementSibling : sibling.nextElementSibling;
    }
    return sibling;
}

// Move to Bottom keeps the view still (docs/ui/interaction-principles.md): the
// notes above stay where they are and the ones below close the gap. The top
// visible root normally holds still; when that root is the one leaving, the
// root above it holds instead, or, with none loaded above, the next root takes
// the leaving note's place.
function moveToBottomHold(noteId) {
    const viewportRoot = captureViewportRoot();
    if (viewportRoot === null || viewportRoot.noteId !== noteId) {
        return viewportRoot;
    }
    const leavingElement = DOMUtils.getNoteById(noteId);
    const previous = adjacentRootElement(leavingElement, 'previous');
    if (previous !== null) {
        return { kind: 'top', noteId: DOMUtils.getNoteId(previous), top: previous.getBoundingClientRect().top, keepVisible: false };
    }
    const next = adjacentRootElement(leavingElement, 'next');
    if (next !== null) {
        return { kind: 'top', noteId: DOMUtils.getNoteId(next), top: viewportRoot.top, keepVisible: false };
    }
    return viewportRoot;
}

// After its last sibling, or after the last root the view shows. The view does
// not follow it: in a short list it is seen landing, otherwise it leaves sight.
export async function moveNoteToBottom(noteId) {
    const startedAt = performance.now();

    Logger.logAction('moveNoteToBottom', {
        noteId,
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        isDirty: ModeContext.isDirty,
        searchQuery: ModeContext.searchQuery,
    });

    if (!noteId) {
        throw new Error('Cannot move note to bottom: noteId is required');
    }
    if (shouldBlockRootReorder(noteId, 'moveNoteToBottom')) {
        return;
    }

    const change = {
        listChanges: () => [NotesAPI.moveToEdgeChange({ noteId, edge: 'bottom', searchQuery: searchQueryForNewNotes() })],
        credit: { noteId, type: 'move' },
        onApplied: nothingMore,
        refresh: {
            startedAt, context: 'moveNoteToBottom', keepsFolderTotals: true,
            captureViewportHold: () => moveToBottomHold(noteId),
        },
    };
    let newContent = null;
    if (ModeContext.isEditingNote(noteId)) {
        // Not left editing a note that may now be out of sight.
        newContent = await actionExitEditingAndChange(change);
    } else {
        newContent = await actionChangeNotes({ savedNoteId: NO_NOTE_SAVED, ...change });
    }

    if (ModeContext.currentContent !== newContent) {
        ModeContext.setCurrentContent(newContent);
    }
}

// The screen position a dropped note lands at, as a viewport hold: the edge at
// the drop line stays on it, its top when moved up and its bottom when moved
// down (the drop line marks the sibling's top for BEFORE, its bottom for AFTER,
// with the usual gap between notes on the far side).
function dropLandingHold(noteId, siblingId, position, dragDirection) {
    const noteElement = DOMUtils.getNoteById(noteId);
    const noteRect = noteElement.getBoundingClientRect();
    const siblingRect = DOMUtils.getNoteById(siblingId).getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(noteElement).marginTop);
    if (Number.isNaN(gap)) {
        throw new Error('dropLandingHold: note margin-top is not a number');
    }
    let top;
    if (dragDirection === 'up') {
        top = position === 'BEFORE' ? siblingRect.top : siblingRect.bottom + gap;
    } else {
        const bottom = position === 'AFTER' ? siblingRect.bottom : siblingRect.top - gap;
        top = bottom - noteRect.height;
    }
    return { kind: 'top', noteId, top, keepVisible: false };
}

export async function moveNoteToSiblingPosition(noteId, siblingId, position, newParentId, dragDirection) {
    const startedAt = performance.now();

    Logger.logAction('moveNoteToSiblingPosition', {
        noteId,
        siblingId,
        position,
        newParentId,
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        isDirty: ModeContext.isDirty,
    });

    if (!noteId) {
        throw new Error('Cannot move note: noteId is required');
    }
    if (refuseOutsideLinkedNote('move', noteId, '')) {
        return;
    }
    if (!siblingId) {
        throw new Error('Cannot move note: siblingId is required');
    }

    const normalizedPosition = typeof position === 'string' ? position.toUpperCase() : '';
    if (normalizedPosition !== 'BEFORE' && normalizedPosition !== 'AFTER') {
        throw new Error('Cannot move note: position must be BEFORE or AFTER');
    }

    if (newParentId !== null && newParentId !== undefined && typeof newParentId !== 'string') {
        throw new Error('Cannot move note: newParentId must be a string, null, or undefined');
    }
    if (dragDirection !== 'up' && dragDirection !== 'down') {
        throw new Error('Cannot move note: dragDirection must be up or down');
    }
    if (refuseOutsideLinkedNote('drop', noteId, siblingId)) {
        return;
    }
    if ((newParentId === null || typeof newParentId === 'undefined') && shouldBlockRootReorder(noteId, 'moveNoteToSiblingPosition')) {
        return;
    }

    // Where the user dropped it (docs/ui/interaction-principles.md): taken before
    // the move, held through the re-render so the page does not follow the note.
    const landingHold = dropLandingHold(noteId, siblingId, normalizedPosition, dragDirection);

    // No parent given: among the roots.
    const parentId = typeof newParentId === 'string' ? newParentId : null;
    const newContent = await refreshWithStructuralChange(
        noteId,
        'move',
        NotesAPI.moveChange({ noteId, siblingId, position: normalizedPosition, newParentId: parentId }),
        { startedAt, context: 'moveNoteToSiblingPosition', viewportHold: landingHold },
    );

    if (ModeContext.currentContent !== newContent) {
        ModeContext.setCurrentContent(newContent);
    }

    // The note lands where it was dropped: its top at the drop line when moved
    // up, its bottom when moved down. Scroll only if that edge is hidden.
    scheduleScrollNoteIntoView(noteId, { scrollOptions: { dropEdge: dragDirection === 'up' ? 'top' : 'bottom' } });
}

export async function indentNote(noteId) {
    let startedAt = performance.now();

    Logger.logAction('indentNote', {
        noteId,
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        isDirty: ModeContext.isDirty
    });

    if (!noteId) {
        throw new Error('Cannot indent note: noteId is required');
    }
    if (refuseOutsideLinkedNote('indent', noteId, '')) {
        return;
    }

    const noteElement = DOMUtils.getNoteById(noteId);
    let prevElement = noteElement.previousElementSibling;
    while (prevElement && !prevElement.classList.contains(CONFIG.CLASSES.NOTE)) {
        prevElement = prevElement.previousElementSibling;
    }
    if (!prevElement) {
        Logger.logNoop('Indent shortcut ignored: no visible sibling above', {
            noteId,
            isEditing: ModeContext.isEditing
        });
        return;
    }
    const visiblePrevId = DOMUtils.getNoteId(prevElement);
    if (typeof visiblePrevId !== 'string' || visiblePrevId.length === 0) {
        throw new Error('Visible previous sibling missing note id');
    }

    const newContent = await refreshWithStructuralChange(
        noteId,
        'indent',
        NotesAPI.indentChange({ noteId, visiblePrevId }),
        { startedAt, context: 'indentNote' },
    );

    if (ModeContext.currentContent !== newContent) {
        ModeContext.setCurrentContent(newContent);
    }
}

export async function outdentNote(noteId) {
    let startedAt = performance.now();

    Logger.logAction('outdentNote', {
        noteId,
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        isDirty: ModeContext.isDirty
    });

    if (!noteId) {
        throw new Error('Cannot outdent note: noteId is required');
    }
    if (refuseOutsideLinkedNote('outdent', noteId, '')) {
        return;
    }

    const searchQuery = searchQueryForNewNotes();
    const newContent = await refreshWithStructuralChange(
        noteId,
        'outdent',
        NotesAPI.outdentChange({ noteId, searchQuery }),
        { startedAt, context: 'outdentNote' },
    );

    if (ModeContext.currentContent !== newContent) {
        ModeContext.setCurrentContent(newContent);
    }
}

async function setNoteCollapse(noteId, collapsed) {
    let startedAt = performance.now();

    Logger.logAction('setNoteCollapse', {
        noteId,
        collapsed,
        isEditing: ModeContext.isEditing,
        hoveredNoteId: ModeContext.hoveredNoteId
    });

    if (!noteId) {
        throw new Error('Cannot change collapse state: noteId is required');
    }

    let isTargetInsideCurrentEditSubtree = false;
    if (ModeContext.isEditing) {
        const editingNoteId = ModeContext.currentNoteId;
        if (typeof editingNoteId !== 'string' || editingNoteId.length === 0) {
            throw new Error('Invariant violation: isEditing is true but currentNoteId is missing');
        }
        const editingNoteElement = DOMUtils.getNoteById(editingNoteId);
        const targetNoteElement = DOMUtils.getNoteById(noteId);
        isTargetInsideCurrentEditSubtree = editingNoteElement.contains(targetNoteElement);
    }

    const shouldExitEditing = shouldExitEditingBeforeCollapseToggle({
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        targetNoteId: noteId,
        isTargetInsideCurrentEditSubtree,
        collapsed,
    });

    if (shouldExitEditing) {
        const editingNoteId = ModeContext.currentNoteId;
        if (!editingNoteId) {
            throw new Error('Invariant violation: isEditing is true but currentNoteId is null');
        }

        Logger.logDebug('Collapse toggle requires exiting edit mode first', {
            editingNoteId,
            targetNoteId: noteId,
            collapsed
        }, Logger.LogCategory.EVENT);

    }

    const pass = ModeContext.editPassId;
    const change = {
        listChanges: () => [NotesAPI.foldChange({ noteId, collapsed })],
        credit: collapsed ? NO_CREDIT : { noteId, type: 'expand' },
        onApplied() {
            if (!collapsed && pass === ModeContext.editPassId && shouldMarkExpandedEditSession({
                isEditing: ModeContext.isEditing,
                currentNoteId: ModeContext.currentNoteId,
                targetNoteId: noteId,
                expandedPersisted: ModeContext.editSessionExpandedPersisted,
            })) {
                ModeContext.markEditSessionExpandedPersisted();
            }
        },
        refresh: { startedAt, context: 'setNoteCollapse', keepRootWindow: true, keepsFolderTotals: true },
    };
    if (shouldExitEditing) await actionExitEditingAndChange(change);
    else await actionChangeNotes({ savedNoteId: NO_NOTE_SAVED, ...change });
}

// An arrow inside an embed (![[UUID]]): collapse is shared, so it collapses or
// expands that note everywhere. A note being edited is saved and left first,
// as for any arrow outside the edited note.
export async function setEmbeddedNoteCollapse(noteId, collapsed) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('setEmbeddedNoteCollapse requires noteId');
    }
    if (typeof collapsed !== 'boolean') {
        throw new Error('setEmbeddedNoteCollapse requires collapsed boolean');
    }
    const startedAt = performance.now();
    Logger.logAction('setEmbeddedNoteCollapse', { noteId, collapsed, isEditing: ModeContext.isEditing });
    const listChanges = () => [NotesAPI.foldChange({ noteId, collapsed })];
    const context = 'setEmbeddedNoteCollapse';
    const refresh = { keepRootWindow: true };
    if (ModeContext.isEditing) {
        await actionDeselectNoteAndChange({ context, listChanges, refresh });
        return;
    }
    await actionChangeNotes({
        savedNoteId: NO_NOTE_SAVED, listChanges, credit: NO_CREDIT, onApplied: nothingMore,
        refresh: { ...refresh, startedAt, context },
    });
}

export async function collapseNote(noteId) {
    await setNoteCollapse(noteId, true);
}

export async function expandNote(noteId) {
    await setNoteCollapse(noteId, false);
}

export async function actionCopyNoteById(noteId) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('Cannot copy note: noteId is required');
    }

    Logger.logAction('actionCopyNote', { 
        currentNoteId: ModeContext.currentNoteId,
        targetNoteId: noteId,
        isEditing: ModeContext.isEditing,
        isDirty: ModeContext.isDirty
    });

    if (ModeContext.currentNoteId === noteId && ModeContext.editSessionHasEdits) {
        await actionSaveNote(noteId);
    }

    const response = await NotesAPI.copyNote(noteId);

    return response;
}

export async function actionCopyNote() {
    const currentNoteId = ModeContext.currentNoteId;
    if (!currentNoteId) {
        throw new Error('Cannot copy note: no note selected');
    }

    return await actionCopyNoteById(currentNoteId);
}

export async function splitCurrentNoteFromSelection() {
    const currentNoteId = ModeContext.currentNoteId;
    Logger.logAction('splitCurrentNoteFromSelection', {
        currentNoteId,
        isEditing: ModeContext.isEditing,
        isDirty: ModeContext.isDirty,
    });

    if (!ModeContext.isEditing) {
        Logger.logNoop('Split shortcut ignored: not editing');
        return false;
    }
    if (typeof currentNoteId !== 'string' || currentNoteId.length === 0) {
        Logger.logNoop('Split shortcut ignored: no active note');
        return false;
    }

    const noteElement = DOMUtils.getNoteById(currentNoteId);
    const contentElement = DOMUtils.getNoteContent(noteElement);
    if (!(contentElement instanceof HTMLElement)) {
        throw new Error('Current note missing editable content element for split');
    }

    const splitSegments = buildSplitSegmentsFromSelection(contentElement)
        .map(segment => sanitizeNoteHtmlForStorage(segment));
    if (splitSegments.length <= 1) {
        Logger.logNoop('Split shortcut ignored: selection/caret produced no split', {
            segmentCount: splitSegments.length,
        });
        return false;
    }
    if (refuseOutsideLinkedNote('sibling', currentNoteId, '')) {
        return false;
    }
    if (isRootNoteId(currentNoteId) && blockRootNoteCreation('below', 'splitNote')) {
        return false;
    }

    if (!ModeContext.editSessionHasEdits) ModeContext.markEditSessionHasEdits();
    const tags = getTagBarValue(noteElement);
    const refreshedContent = await actionChangeNotes({
        savedNoteId: NO_NOTE_SAVED,
        listChanges: () => [NotesAPI.splitChange(currentNoteId, splitSegments, tags)],
        credit: NO_CREDIT,
        onApplied: nothingMore,
        refresh: { startedAt: performance.now(), context: 'splitCurrentNoteFromSelection' },
    });
    if (typeof refreshedContent === 'string' && ModeContext.currentContent !== refreshedContent) {
        ModeContext.setCurrentContent(refreshedContent);
    }

    if (ModeContext.isDirty) {
        ModeContext.setDirty(false);
    }
    // Split refresh can leave the first segment equal to the content already marked saved.
    if (ModeContext.lastSavedContent !== splitSegments[0]) {
        ModeContext.setLastSavedContent(splitSegments[0]);
    }

    return true;
}

// The range to unformat: the one the menu was opened on, else the note's active selection.
function selectionToUnformat(selectedTextRange, noteContent) {
    if (selectedTextRange === null) {
        return resolveActiveFormattingRemovalRange(noteContent);
    }
    return selectedTextRange;
}

const NOTHING_CHOSEN = null;

// The text to unformat as character positions (formattingRemovalSelectionOffsets), or
// NOTHING_CHOSEN. Its Range would not survive the save before the removal: the save can draw
// the note's text again, the Range collapses, and nothing chosen means the whole note (Firefox,
// GitHub, 2026-12-08: a second Remove Formatting in one edit cleared the whole note).
function chosenTextOffsets(selectedTextRange, noteContent) {
    const range = selectionToUnformat(selectedTextRange, noteContent);
    if (!(range instanceof Range) || range.collapsed) return NOTHING_CHOSEN;
    if (!noteContent.contains(range.startContainer) || !noteContent.contains(range.endContainer)) return NOTHING_CHOSEN;
    return formattingRemovalSelectionOffsets(noteContent, range);
}

function editedNoteContent(noteId) {
    const noteContent = DOMUtils.getNoteById(noteId).querySelector('.note-content');
    if (!(noteContent instanceof HTMLElement)) {
        throw new Error(`Unformat note content element missing: ${noteId}`);
    }
    return noteContent;
}

export async function unformatCurrentNoteContent(selectedTextRange) {
    if (selectedTextRange !== null && !(selectedTextRange instanceof Range)) {
        throw new Error('unformatCurrentNoteContent selection must be Range or null');
    }
    const currentNoteId = ModeContext.currentNoteId;
    Logger.logAction('unformatCurrentNoteContent', {
        currentNoteId,
        isEditing: ModeContext.isEditing,
        isDirty: ModeContext.isDirty,
    });

    if (!ModeContext.isEditing) {
        Logger.logNoop('Unformat shortcut ignored: not editing');
        return false;
    }
    if (typeof currentNoteId !== 'string' || currentNoteId.length === 0) {
        Logger.logNoop('Unformat shortcut ignored: no active note');
        return false;
    }

    const chosen = chosenTextOffsets(selectedTextRange, editedNoteContent(currentNoteId));
    if (chosen === NOTHING_CHOSEN && selectedTextRange === null) {
        return unformatWholeNote(currentNoteId);
    }
    if (ModeContext.editSessionHasEdits) {
        await actionSaveNote(currentNoteId);
    }

    const noteElement = DOMUtils.getNoteById(currentNoteId);
    const noteContent = editedNoteContent(currentNoteId);
    if (chosen !== NOTHING_CHOSEN) {
        const activeSelection = restoreFormattingRemovalSelection(noteContent, chosen.selectionStart, chosen.selectionEnd);
        const selectedResult = removeFormattingFromSelectedRange(
            noteElement,
            noteContent,
            activeSelection,
        );
        if (!selectedResult.changed) {
            Logger.logNoop('Remove Formatting selection already has no removable formatting');
            return false;
        }

        const updatedContent = noteContent.innerHTML;
        if (updatedContent !== ModeContext.currentContent) {
            ModeContext.setCurrentContent(updatedContent);
        }
        if (!ModeContext.editSessionHasEdits) ModeContext.markEditSessionHasEdits();
        if (!ModeContext.isDirty) {
            ModeContext.setDirty(true);
        }
        await actionSaveNote(currentNoteId);
        restoreFormattingRemovalSelection(
            noteContent,
            selectedResult.selectionStart,
            selectedResult.selectionEnd,
        );
        return true;
    }
    // The menu was opened on chosen text that is gone now: never the whole note in its place.
    Logger.logNoop('Remove Formatting ignored: the text it was opened on was drawn again before it could be read');
    return false;
}

async function unformatWholeNote(noteId) {
    let isUnchanged = false;
    const refreshedContent = await actionChangeNotes({
        savedNoteId: editedNoteToSave(noteId),
        listChanges: () => [{
            ...NotesAPI.unformatChange(noteId),
            answered(outcome) { isUnchanged = outcome.status === 'noop'; },
        }],
        credit: NO_CREDIT,
        onApplied: nothingMore,
        refresh: {
            startedAt: performance.now(),
            context: 'unformatCurrentNoteContent',
            receiveAnswer() {
                if (!isUnchanged && !ModeContext.editSessionHasEdits) ModeContext.markEditSessionHasEdits();
                return true;
            },
        },
    });
    if (typeof refreshedContent === 'string' && ModeContext.currentContent !== refreshedContent) {
        ModeContext.setCurrentContent(refreshedContent);
        // Unformat refresh can return content already saved by a pre-operation save.
        if (ModeContext.lastSavedContent !== refreshedContent) {
            ModeContext.setLastSavedContent(refreshedContent);
        }
    }
    if (isUnchanged) {
        Logger.logNoop('Remove Formatting ignored: note already has no removable formatting');
        return false;
    }

    if (ModeContext.isDirty) {
        ModeContext.setDirty(false);
    }

    return true;
}

// Pastes below the edited note (or into it, when it is empty with no children)
// the copied note.
export async function actionPasteNoteSibling() {
    const currentNoteId = ModeContext.currentNoteId;

    Logger.logAction('actionPasteNoteSibling', {
        currentNoteId,
        isEditing: ModeContext.isEditing
    });

    if (!ModeContext.isEditing || !currentNoteId) {
        throw new Error('Cannot paste sibling: no note selected');
    }
    // Pasting onto an empty note without children fills it instead (the server
    // rule), which adds no root note.
    const targetElement = DOMUtils.getNoteById(currentNoteId);
    const targetIsEmpty = DOMUtils.getNoteContent(targetElement).textContent.trim() === ''
        && targetElement.querySelector('.note') === null;
    if (!targetIsEmpty && refuseOutsideLinkedNote('sibling', currentNoteId, '')) {
        return false;
    }
    if (!targetIsEmpty && isRootNoteId(currentNoteId) && blockRootNoteCreation('below', 'pasteNoteSibling')) {
        return false;
    }

    // Filling the edited note opens no other: it was counted when it was opened.
    const credit = targetIsEmpty ? NO_CREDIT : OPENED_FROM_ANOTHER_NOTE;
    return pasteAndOpen(NotesAPI.pasteChange(currentNoteId, 'sibling'), credit);
}

// Pastes the copied note as the edited note's first child.
export async function actionPasteNoteChild() {
    const currentNoteId = ModeContext.currentNoteId;

    Logger.logAction('actionPasteNoteChild', {
        currentNoteId,
        isEditing: ModeContext.isEditing
    });

    if (!ModeContext.isEditing || !currentNoteId) {
        throw new Error('Cannot paste child: no note selected');
    }
    if (refuseOutsideLinkedNote('child', currentNoteId, '')) {
        return false;
    }
    return pasteAndOpen(NotesAPI.pasteChange(currentNoteId, 'child'), OPENED_FROM_ANOTHER_NOTE);
}

const OPENED_FROM_ANOTHER_NOTE = Object.freeze({ noteId: NOTE_MADE_BEFORE, type: 'edit' });

function sayCopiedNoteIsGone() {
    ErrorHandler.showErrorBanner(
        'The copied note is no longer available. Copy it again, then paste.',
        'error',
        COPIED_NOTE_MISSING_BANNER_SECONDS * MS_PER_SECOND,
        { closable: true },
    );
}

function showPastedNote(noteId) {
    window.requestAnimationFrame(() => {
        scrollNoteIntoView(noteId, {});
    });
}

// The edited note's save, the paste, and the list with the pasted note open, in one request
// (actionChangeAndOpenNote). `change`: the paste. Answers whether a note was pasted.
async function pasteAndOpen(change, credit) {
    if (isEditingInWindow()) return pasteInWindow(change);
    const editedNoteId = ModeContext.currentNoteId;
    let isAnswered = false;
    let pastedNoteId = null;
    const { isOpened, newContent } = await actionChangeAndOpenNote({
        context: change.kind,
        change,
        credit,
        caret: 'hidden',
        receiveOutcome(outcome) {
            isAnswered = true;
            pastedNoteId = resolveNotePasteResponse(outcome);
            return pastedNoteId === editedNoteId ? null : pastedNoteId;
        },
    });
    // Pasted, but its answer was lost: the list shows it, and which note it is is not known here.
    if (!isAnswered) throw new ChangeAlreadyApplied(change.kind, null);
    if (pastedNoteId === null) {
        sayCopiedNoteIsGone();
        return false;
    }
    if (pastedNoteId !== editedNoteId && !isOpened) {
        await actionSwitchNotes(pastedNoteId, { initialCaretVisibility: 'hidden' });
    } else if (ModeContext.currentContent !== newContent && newContent !== null) {
        ModeContext.setCurrentContent(newContent);
    }
    // The server recorded a paste into the edited note; the refreshed editor has no local edits.
    if (pastedNoteId === editedNoteId) ModeContext.resetEditSessionState({ startedCollapsed: false });
    showPastedNote(pastedNoteId);
    return true;
}

// In a floating window, which draws and opens its notes itself.
async function pasteInWindow(change) {
    const editedNoteId = ModeContext.currentNoteId;
    let pastedNoteId = null;
    await actionChangeNotes({
        savedNoteId: editedNoteToSave(editedNoteId),
        listChanges: () => [{ ...change, answered(outcome) { pastedNoteId = resolveNotePasteResponse(outcome); } }],
        credit: NO_CREDIT,
        onApplied: nothingMore,
        refresh: { startedAt: performance.now(), context: change.kind },
    });
    if (pastedNoteId === null) {
        sayCopiedNoteIsGone();
        return false;
    }
    if (pastedNoteId === editedNoteId) {
        // The window draws the note again, and the page behind stays.
        if (!await redrawsEditedNoteInWindow()) throw new Error('No note is edited in a floating window');
        ModeContext.resetEditSessionState({ startedCollapsed: false });
        return true;
    }
    await actionSwitchNotes(pastedNoteId, { initialCaretVisibility: 'hidden' });
    showPastedNote(pastedNoteId);
    return true;
}
