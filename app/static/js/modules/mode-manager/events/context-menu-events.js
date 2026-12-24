import { findNoteElement, isEditedWindowsOwnNote } from '../../editing-surface.js';
import { currentThemeChoice } from '../../theme-choices.js';
import { showVirtualFoldersMenu } from '../services/virtual-folders-service.js';
import { MS_PER_SECOND } from '../../time-units.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import { ApplicationState } from '../../application-state.js';
import { DOMUtils } from '../../dom-utils.js';
import { getSearchSuggestionWindowDays } from '../services/search-suggestion-windows-service.js';
import * as Logger from '../mode-logger.js';
import { actionExitSearchMode } from '../actions/search-actions.js';
import {
    actionDeselectNote,
    actionExitEditingAndChange,
    actionSaveAndExitEditingWithoutRefreshing,
    actionSelectNote,
    actionSwitchNotes,
} from '../actions/selection-actions.js';
import { actionSaveNote } from '../actions/content-actions.js';
import { actionChangeNotes, NO_CREDIT, NO_NOTE_SAVED, nothingMore } from '../actions/change-actions.js';
import {
    actionCopyNoteById,
    addSelectedTextAsTag,
    actionPasteNoteChild,
    actionPasteNoteSibling,
    createChildNote,
    createNoteAfterParent,
    createNote,
    createNoteAtTop,
    deleteNote,
    deleteNoteOutsideEdit,
    indentNote,
    moveNoteDown,
    moveNoteToBottom,
    moveNoteToTop,
    moveNoteUp,
    outdentNote,
    unformatCurrentNoteContent,
} from '../actions/note-actions.js';
import { CommandGate } from '../services/command-gate-service.js';
import { captureEditingFocus, contentTextOf, restoreEditingFocus } from '../services/viewport-hold-service.js';
import { editingFocusAtRightPress, rememberEditingFocusAtRightPress } from '../services/right-press-focus-service.js';
import { applyEditingImageSizes } from '../services/editing-image-size-service.js';
import {
    prepareDeleteNoteContextAction,
    prepareOutlineMoveContextAction,
} from '../services/note-context-menu-action-service.js';
import { writeRenderedNoteToSystemClipboard } from '../services/note-clipboard-write-service.js';
import { downloadFileReference } from '../services/file-reference-service.js';
import { renameFileFromMenu } from '../services/file-rename-service.js';
import { cardAtPoint, cardFileName, cardPlaceOf, convertsToNote } from '../services/file-to-note.js';
import { convertFileCardToNote } from '../services/file-to-note-service.js';
import { referenceInsertRange, rememberSelectionAtRightPress } from '../services/reference-insert-point-service.js';
import { insertFormatAt } from '../services/insert-format-service.js';
import { insertKindsFor } from '../services/insert-format-plan.js';
import { typeReferenceOpener } from '../services/reference-suggestions-service.js';
import { confirmRemovingReferencedNote } from '../services/referenced-note-removal-service.js';
import {
    copyImageFromContext,
    openImageInNewTabFromContext,
    resolveImageContextFromElement,
    saveImageFromContext,
    zoomImageFromContext,
} from '../services/image-context-menu-action-service.js';
import {
    copyLinkToClipboard,
    openLinkInNewTabFromContext,
    resolveLinkContextFromElement,
} from '../services/link-context-menu-action-service.js';
import {
    resolvePriorityContextMenuTarget,
    resolveReferenceContextFromElement,
} from '../services/context-menu-target-service.js';
import { MENU, MENU_TARGET, decideContextMenu } from '../services/context-menu-policy-service.js';
import { OntologyModal } from '../../modals/ontology-modal.js';
import { findTagAtIndexInTagBar } from '../services/tag-syntax-service.js';
import { findSearchTagAtIndex, findUnfillableSearchTerm } from '../services/search-syntax-service.js';
import { getInputCaretIndexFromPoint, isInputPointPastText } from '../../context-menu/input-caret-service.js';
import { buildContextMenuItems, SUGGEST_TAGS_WITH_AI_ID } from '../../context-menu/context-menu-registry.js';
import {
    closeContextMenu, initContextMenuService, NO_CONTEXT_MENU, showContextMenu, updateContextMenu,
} from '../../context-menu/context-menu-service.js';
import { CommandPalette } from '../../command-palette/command-palette-controller.js';
import { NotesAPI } from '../../api-client.js';
import { FILE_KINDS_ON_THEIR_WAY, STANDARD_FILE_KINDS } from '../services/file-filter-kinds.js';
import { normalizeSelectedTextForTagAction } from '../services/selected-text-tag-service.js';
import {
    ADD_STYLE_OPTIONS,
    appendStyleTagToken,
    buildStyleApplicationPlan,
} from '../services/add-style-service.js';
import { getTagBarValue, setTagBarValue } from '../services/tag-bar-service.js';
import { isAskingAiForTags, setAiTagSuggestionStatus } from '../services/tag-proposal-service.js';
import { AiApiError, loadNoteTagSuggestionAvailability, requestNoteTagSuggestions } from '../../ai-chat/ai-chat-api.js';
import { ErrorHandler } from '../../error-handler.js';
import { printNotes } from '../services/print-service.js';
import { exportNotes } from '../services/export-service.js';
import { openNoteFullscreen } from '../services/note-fullscreen-service.js';
import { openFloatingNote } from '../services/floating-note-service.js';
import {
    createBlankSearchContextFromHover,
    openReferenceInNewTab,
    pasteCopiedNoteIntoNewTopNote,
} from './keyboard-events.js';
import { actionRedo, actionUndo } from '../actions/history-actions.js';
import { hasRootsBelowLoadedWindow } from '../services/infinite-scroll-service.js';
import { isRootReorderLocked } from '../services/root-sort-service.js';
import { getDateRangeField } from '../services/date-range-filter-service.js';
import { addDiagramToNote, openDiagramEditor } from '../../excalidraw/excalidraw-actions.js';
import { unlessDiagramEditorOpen } from '../../excalidraw/excalidraw-editor-state.js';
import { serverRenderedHtml } from '../../server-rendered-html.js';

const ontologyModal = new OntologyModal();
const AI_TAG_FAILURE_BANNER_SECONDS = 8;
const noteMenuState = ApplicationState.createFields('note-context-menu', {
    // The tag bar's menu opens only for the latest right-click.
    requestSerial: 0,
    // Whether the server last let the AI suggest tags, for whichever note: what a menu shows
    // until the server has said for its own note.
    couldSuggestTagsWithAi: false,
});
const ABOUT_THIS_TAG = 'About this tag';
const WHY_SUGGESTED = 'Why suggested';

async function resizeImageFromContext(imageContext, action) {
    if (imageContext === null || typeof imageContext !== 'object') {
        throw new Error('resizeImageFromContext requires imageContext object');
    }
    if (action !== 'bigger' && action !== 'smaller' && action !== 'reset') {
        throw new Error('resizeImageFromContext requires a supported action');
    }
    const hostNoteId = imageContext.hostNoteId;
    const occurrenceIndex = imageContext.occurrenceIndex;
    if (typeof hostNoteId !== 'string' || hostNoteId.length === 0) {
        throw new Error('Image resize context requires hostNoteId');
    }
    if (!Number.isInteger(occurrenceIndex) || occurrenceIndex < 0) {
        throw new Error('Image resize context requires non-negative occurrenceIndex');
    }

    // Where the user is working in the edited note, so the resize leaves it there.
    let editingFocus = null;
    if (ModeContext.isEditingNote(hostNoteId)) {
        const editedNote = findNoteElement(hostNoteId);
        if (!(editedNote instanceof HTMLElement)) {
            throw new Error(`Editing note element missing before image resize: ${hostNoteId}`);
        }
        // Where the user was before the right-click moved the caret; a menu opened
        // without a right press (from the keyboard) found it where it is now.
        editingFocus = editingFocusAtRightPress(hostNoteId);
        if (editingFocus === null) {
            editingFocus = captureEditingFocus(editedNote);
        }
    }
    const passId = ModeContext.editPassId;
    let shiftedFocus = null;
    let isShownInEditor = false;
    // The edited note as the resize left it, before the list is drawn. The list learns the saved
    // note too: its tags, and the fingerprint that tells a later undo apart from this state.
    const showInEditor = (response) => {
        const noteElement = findNoteElement(hostNoteId);
        if (!(noteElement instanceof HTMLElement)) {
            throw new Error(`Editing note element missing after image resize: ${hostNoteId}`);
        }
        const noteContent = noteElement.querySelector('.note-content');
        if (!(noteContent instanceof HTMLElement)) {
            throw new Error(`Editing note content missing after image resize: ${hostNoteId}`);
        }
        // A size tag change alone leaves the text, and the caret in it, as it was;
        // braces added or removed shift a caret after them by their length. Images count
        // as one unit each, as in the saved caret (viewport-hold-service.js).
        const textBefore = contentTextOf(noteContent);
        if (noteContent.innerHTML !== response.content) {
            noteContent.innerHTML = serverRenderedHtml(response.content);
        }
        // In the same frame as the new text, so an image never shows at full size between.
        applyEditingImageSizes(noteContent, response.editingImageSizes);
        setTagBarValue(noteElement, response.tags);
        if (editingFocus !== null) {
            shiftedFocus = shiftedEditingFocus(editingFocus, textBefore, contentTextOf(noteContent));
            restoreEditingFocus(noteElement, shiftedFocus);
        }
        ModeContext.receiveEditorView(hostNoteId, passId, response.revision, response.tags, true);
        if (ModeContext.currentContent !== response.content) {
            ModeContext.setCurrentContent(response.content);
        }
        if (ModeContext.lastSavedContent !== response.content) {
            ModeContext.setLastSavedContent(response.content);
        }
        if (ModeContext.isDirty) {
            ModeContext.setDirty(false);
        }
        isShownInEditor = true;
    };
    const isEditingHost = ModeContext.isEditingNote(hostNoteId);
    await actionChangeNotes({
        savedNoteId: isEditingHost ? hostNoteId : NO_NOTE_SAVED,
        listChanges: () => [{
            ...NotesAPI.resizeImageChange(hostNoteId, { sourceKind: imageContext.sourceKind, occurrenceIndex, action }),
            answered(response) {
                if (typeof response.content !== 'string' || typeof response.tags !== 'string') {
                    throw new Error('Image resize response must include content and tags');
                }
                if (!Array.isArray(response.editingImageSizes)) {
                    throw new Error('Image resize response must include editingImageSizes');
                }
                if (ModeContext.isEditingNote(hostNoteId)) showInEditor(response);
            },
        }],
        credit: NO_CREDIT,
        onApplied: nothingMore,
        refresh: {
            startedAt: performance.now(),
            context: isEditingHost ? `resizeImage.${action}.editing` : `resizeImage.${action}`,
            // Everything is saved, the resize last: ⌘Z undoes it first, then what was typed before
            // (as after a saved paste, the session's history restarts).
            receiveAnswer() {
                if (isShownInEditor) {
                    ModeContext.resetEditSessionState({ startedCollapsed: ModeContext.editSessionStartedCollapsed });
                }
                return true;
            },
        },
    });
    if (shiftedFocus !== null) {
        restoreEditingFocus(findNoteElement(hostNoteId), shiftedFocus);
    }
}

// Captured editing focus moved through a text change: positions after the first
// changed character shift by the change in length.
// A resize adds or removes only the braces of an image's size scope.
const SCOPE_BRACES = new Set(['{', '}']);
const SCOPE_CLOSE = '}';

// Where each content position before a resize is after it (index = position before).
// The texts are walked side by side, and only braces may differ. A caret stays
// outside a scope the resize adds or removes: an added `{` goes after it, an added
// `}` before it, and a caret inside a removed scope lands beside its image.
function contentPositionsAcrossResize(textBefore, textAfter) {
    const positions = new Array(textBefore.length + 1);
    let before = 0;
    let after = 0;
    while (before < textBefore.length || after < textAfter.length) {
        if (before < textBefore.length && after < textAfter.length && textBefore[before] === textAfter[after]) {
            if (positions[before] === undefined) positions[before] = after;
            before += 1;
            after += 1;
        } else if (before < textBefore.length && SCOPE_BRACES.has(textBefore[before])) {
            if (positions[before] === undefined) positions[before] = after;
            before += 1;
        } else if (after < textAfter.length && SCOPE_BRACES.has(textAfter[after])) {
            if (positions[before] === undefined && textAfter[after] !== SCOPE_CLOSE) positions[before] = after;
            after += 1;
        } else {
            throw new Error(`An image resize changed the note beyond its size braces at ${before}`);
        }
    }
    if (positions[before] === undefined) positions[before] = after;
    return positions;
}

function shiftedEditingFocus(focus, textBefore, textAfter) {
    if (focus.kind !== 'content' || textBefore === textAfter) {
        return focus;
    }
    const positions = contentPositionsAcrossResize(textBefore, textAfter);
    const shift = (position) => {
        if (!Number.isInteger(position) || position < 0 || position >= positions.length) {
            throw new Error(`Saved caret position ${position} is outside the note (${textBefore.length})`);
        }
        return positions[position];
    };
    return { ...focus, anchorPosition: shift(focus.anchorPosition), focusPosition: shift(focus.focusPosition) };
}

// The HTML element a right-click acts on: the clicked element, or for text, math
// (MathML) and drawings (SVG, such as Mermaid diagrams) the nearest HTML element
// around it, so the note's menu opens instead of the browser's.
function resolveEventElement(target) {
    let node = target;
    if (node && node.nodeType === Node.TEXT_NODE) {
        node = node.parentElement;
    }
    while (node instanceof Element && !(node instanceof HTMLElement)) {
        node = node.parentElement;
    }
    if (node instanceof HTMLElement) {
        return node;
    }
    return null;
}

function resolveTagFromSelection(rawValue, selectionStart, selectionEnd, findTagAtIndex) {
    if (!Number.isInteger(selectionStart) || !Number.isInteger(selectionEnd)) {
        return null;
    }
    if (selectionEnd <= selectionStart) {
        return null;
    }
    const selectionTag = findTagAtIndex(rawValue, selectionStart);
    if (!selectionTag) {
        return null;
    }
    if (selectionEnd <= selectionTag.end) {
        return selectionTag;
    }
    return null;
}

function resolveTagFromInput(event, input, findTagAtIndex) {
    if (!event) {
        throw new Error('resolveTagFromInput called without event');
    }
    if (!(input instanceof HTMLInputElement)) {
        throw new Error('resolveTagFromInput requires input element');
    }
    if (typeof findTagAtIndex !== 'function') {
        throw new Error('resolveTagFromInput requires findTagAtIndex function');
    }

    const rawValue = input.value;
    if (typeof rawValue !== 'string') {
        throw new Error('Input value must be string');
    }

    const selectionStart = input.selectionStart;
    const selectionEnd = input.selectionEnd;
    const selectionTag = resolveTagFromSelection(rawValue, selectionStart, selectionEnd, findTagAtIndex);
    if (selectionTag) {
        return selectionTag;
    }

    if (typeof event.clientX !== 'number' || typeof event.clientY !== 'number') {
        throw new Error('Context menu event missing coordinates');
    }
    const clickIndex = getInputCaretIndexFromPoint(input, event.clientX);
    const clickTag = findTagAtIndex(rawValue, clickIndex);
    if (clickTag) {
        return clickTag;
    }

    if (Number.isInteger(selectionStart)) {
        return findTagAtIndex(rawValue, selectionStart);
    }

    return null;
}

async function openOntologyModalWithFocus(tag) {
    if (typeof tag !== 'string' || tag.trim() === '') {
        throw new Error('openOntologyModalWithFocus requires non-empty tag');
    }

    if (ModeContext.isLoading) {
        return;
    }

    if (Array.isArray(ModeContext.modalStack) && ModeContext.modalStack.length > 0) {
        const topModal = ModeContext.topModal;
        if (topModal !== 'ontologyModal') {
            return;
        }
    }

    if (ModeContext.isSearching) {
        actionExitSearchMode();
    }

    if (ModeContext.isEditing) {
        const result = await CommandGate.run('contextMenu.ontology.exit_editing', async () => {
            await actionDeselectNote();
        });
        if (result === null) {
            return;
        }
    }

    if (ontologyModal.isOpen) {
        await ontologyModal.setFocusTag(tag);
        return;
    }

    ontologyModal.suppressSearchFocusOnce();
    ontologyModal.suppressSearchResultsOnce();
    ontologyModal.open();
    await ontologyModal.setFocusTag(tag);
}

function showTagContextMenu(event, tag, source, explanation) {
    if (typeof tag !== 'string' || tag.trim() === '') {
        return;
    }
    if (!event) {
        throw new Error('showTagContextMenu called without event');
    }
    if (typeof event.clientX !== 'number' || typeof event.clientY !== 'number') {
        throw new Error('Context menu event missing coordinates');
    }
    event.preventDefault();
    event.stopPropagation();
    openTagContextMenu({ x: event.clientX, y: event.clientY }, tag, source, explanation);
}

// A tag already in the tag bar or the search box: the menu opens at once with its actions, and the
// tag's facts are added below them when the server has looked them up.
function showEnteredTagContextMenu(event, tag, source, fetchDetails) {
    if (typeof tag !== 'string' || tag.trim() === '') {
        return;
    }
    if (typeof event.clientX !== 'number' || typeof event.clientY !== 'number') {
        throw new Error('Context menu event missing coordinates');
    }
    event.preventDefault();
    event.stopPropagation();
    const position = { x: event.clientX, y: event.clientY };
    const menu = openTagContextMenu(position, tag, source, { heading: ABOUT_THIS_TAG, lines: [] });
    void fetchDetails().then((response) => {
        if (!response || !Array.isArray(response.lines) || response.lines.length === 0) {
            throw new Error('Tag details response requires lines');
        }
        updateContextMenu(menu, tagContextMenuItems(tag, source, { heading: ABOUT_THIS_TAG, lines: response.lines }));
    });
}

function tagContextMenuItems(tag, source, explanation) {
    if (typeof source !== 'string' || source.trim() === '') {
        throw new Error('tagContextMenuItems requires source string');
    }
    const context = { kind: 'tag', tag, source, explanation };
    const items = buildContextMenuItems(context, {
        onEditTagRelationships: (focusTag) => {
            void openOntologyModalWithFocus(focusTag);
        },
    });
    if (!Array.isArray(items) || items.length === 0) {
        throw new Error('Tag context menu has no items');
    }
    return items;
}

function openTagContextMenu(position, tag, source, explanation) {
    return showContextMenu({
        items: tagContextMenuItems(tag, source, explanation),
        position,
        onClose: null,
    });
}

function showViewRailContextMenu(event) {
    showViewContextMenu(event);
}

function showTabsRailContextMenu(event) {
    showViewContextMenu(event);
}

function readCssPixelVariable(name) {
    if (typeof name !== 'string' || name.trim() === '') {
        throw new Error('readCssPixelVariable requires name');
    }
    const rawValue = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const parsed = Number.parseFloat(rawValue);
    if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`CSS variable ${name} must be a non-negative pixel value`);
    }
    return parsed;
}

function isInRightRail(event) {
    if (typeof event.clientX !== 'number') {
        throw new Error('Context menu event missing clientX');
    }
    const edge = readCssPixelVariable('--side-rail-edge');
    const width = readCssPixelVariable('--side-rail-width');
    return event.clientX >= window.innerWidth - edge - width;
}

function isInLeftTabRail(event) {
    if (typeof event.clientX !== 'number') {
        throw new Error('Context menu event missing clientX');
    }
    const edge = readCssPixelVariable('--side-rail-edge');
    const width = readCssPixelVariable('--side-rail-width');
    return event.clientX <= edge + width;
}

function resolveContextNoteElement(element) {
    if (!(element instanceof HTMLElement)) {
        return null;
    }

    const noteElement = element.closest('.note');
    if (!(noteElement instanceof HTMLElement)) {
        return null;
    }
    if (noteElement.classList.contains('locked')) {
        return null;
    }
    if (noteElement.classList.contains('search-redacted')) {
        return null;
    }
    const noteId = noteElement.dataset.noteId;
    if (typeof noteId !== 'string' || noteId.trim() === '') {
        throw new Error('Context-menu note element missing data-note-id');
    }
    return noteElement;
}

async function focusNoteForContextAction(noteId) {
    if (typeof noteId !== 'string' || noteId.trim() === '') {
        throw new Error('focusNoteForContextAction requires noteId');
    }

    if (ModeContext.isSearching) {
        actionExitSearchMode();
    }

    if (ModeContext.isEditing) {
        if (ModeContext.currentNoteId === noteId) {
            return;
        }
        await actionSwitchNotes(noteId, { initialCaretVisibility: 'hidden' });
        return;
    }

    await actionSelectNote(noteId, { initialCaretVisibility: 'hidden' });
}

function resolveSelectedTextRangeForNote(noteElement) {
    if (!(noteElement instanceof HTMLElement)) {
        throw new Error('resolveSelectedTextRangeForNote requires note element');
    }

    const noteContent = noteElement.querySelector('.note-content');
    if (!(noteContent instanceof HTMLElement)) {
        throw new Error('Context-menu note missing content element');
    }

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        return null;
    }
    if (selection.toString().length === 0) {
        return null;
    }
    if (!noteContent.contains(selection.anchorNode) || !noteContent.contains(selection.focusNode)) {
        return null;
    }

    return selection.getRangeAt(0).cloneRange();
}

async function copySelectedTextRange(selectedTextRange) {
    if (!(selectedTextRange instanceof Range)) {
        throw new Error('copySelectedTextRange requires Range');
    }

    const selection = window.getSelection();
    if (!selection) {
        throw new Error('Selection API unavailable');
    }
    selection.removeAllRanges();
    selection.addRange(selectedTextRange.cloneRange());

    const copied = document.execCommand('copy');
    if (copied) {
        if (ModeContext.clipboardMode !== 'system') {
            ModeContext.setClipboardMode('system');
        }
        return;
    }

    const selectedText = selectedTextRange.toString();
    const clipboard = navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== 'function') {
        throw new Error('Unable to copy selected text: Clipboard API unavailable');
    }
    await clipboard.writeText(selectedText);
    if (ModeContext.clipboardMode !== 'system') {
        ModeContext.setClipboardMode('system');
    }
}

function insertStyleScopeAroundRange(noteContent, selectedTextRange, plan) {
    if (!(noteContent instanceof HTMLElement)) {
        throw new Error('insertStyleScopeAroundRange requires note content element');
    }
    if (!(selectedTextRange instanceof Range) || selectedTextRange.collapsed) {
        throw new Error('insertStyleScopeAroundRange requires a non-collapsed Range');
    }
    if (!noteContent.contains(selectedTextRange.startContainer) || !noteContent.contains(selectedTextRange.endContainer)) {
        throw new Error('Add Style selection must remain inside the editing note');
    }
    if (!plan || typeof plan !== 'object') {
        throw new Error('insertStyleScopeAroundRange requires style plan');
    }
    if (typeof plan.openToken !== 'string' || plan.openToken.length === 0) {
        throw new Error('Scoped style plan missing openToken');
    }
    if (typeof plan.closeToken !== 'string' || plan.closeToken.length === 0) {
        throw new Error('Scoped style plan missing closeToken');
    }

    const startBoundary = selectedTextRange.cloneRange();
    startBoundary.collapse(true);
    const endBoundary = selectedTextRange.cloneRange();
    endBoundary.collapse(false);

    const closeNode = document.createTextNode(plan.closeToken);
    endBoundary.insertNode(closeNode);
    const openNode = document.createTextNode(plan.openToken);
    startBoundary.insertNode(openNode);

    const styledRange = document.createRange();
    styledRange.setStartAfter(openNode);
    styledRange.setEndBefore(closeNode);
    return styledRange;
}

function restoreStyleSelection(noteContent, styledRange) {
    if (!(noteContent instanceof HTMLElement)) {
        throw new Error('restoreStyleSelection requires note content element');
    }
    if (styledRange !== null && !(styledRange instanceof Range)) {
        throw new Error('restoreStyleSelection requires Range or null');
    }
    noteContent.focus();
    if (styledRange === null) {
        return;
    }
    const selection = window.getSelection();
    if (!selection) {
        throw new Error('Selection API unavailable after Add Style');
    }
    selection.removeAllRanges();
    selection.addRange(styledRange);
}

function insertKindsAt(noteElement, referenceRange) {
    if (referenceRange === null) return [];
    return insertKindsFor(getTagBarValue(noteElement));
}

async function addStyleFromContextMenu(noteId, styleTag, selectedTextRange) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('addStyleFromContextMenu requires noteId');
    }
    if (typeof styleTag !== 'string' || styleTag.length === 0) {
        throw new Error('addStyleFromContextMenu requires styleTag');
    }
    if (!ModeContext.isEditingNote(noteId)) {
        throw new Error('Add Style requires the target note to be actively edited');
    }
    if (selectedTextRange !== null && !(selectedTextRange instanceof Range)) {
        throw new Error('Add Style selection must be Range or null');
    }

    const noteElement = findNoteElement(noteId);
    if (!(noteElement instanceof HTMLElement)) {
        throw new Error(`Add Style note element missing: ${noteId}`);
    }
    const noteContent = noteElement.querySelector('.note-content');
    if (!(noteContent instanceof HTMLElement)) {
        throw new Error(`Add Style note content missing: ${noteId}`);
    }

    const tagBarText = getTagBarValue(noteElement);
    const contentText = typeof noteContent.textContent === 'string' ? noteContent.textContent : '';
    const hasSelection = selectedTextRange instanceof Range && !selectedTextRange.collapsed;
    const plan = buildStyleApplicationPlan({
        styleTag,
        contentText,
        tagBarText,
        hasSelection,
    });
    const nextTags = appendStyleTagToken(tagBarText, plan.tagToken);
    if (!hasSelection && nextTags === tagBarText) {
        restoreStyleSelection(noteContent, null);
        return;
    }

    let styledRange = null;
    if (hasSelection) {
        styledRange = insertStyleScopeAroundRange(noteContent, selectedTextRange, plan);
    }
    setTagBarValue(noteElement, nextTags);

    const nextContent = noteContent.innerHTML;
    if (nextContent !== ModeContext.currentContent) {
        ModeContext.setCurrentContent(nextContent);
    }
    if (!ModeContext.isDirty) {
        ModeContext.setDirty(true);
    }
    restoreStyleSelection(noteContent, styledRange);
    await actionSaveNote(noteId);
    restoreStyleSelection(noteContent, styledRange);
}

function markContextMenuNoteClipboard(noteId) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('markContextMenuNoteClipboard requires noteId');
    }
    if (ModeContext.clipboardMode !== 'note') {
        ModeContext.setClipboardMode('note');
    }
}

async function copyNoteFromContextMenu(noteId) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('copyNoteFromContextMenu requires noteId');
    }

    const copyResult = await actionCopyNoteById(noteId);
    const renderedHtml = copyResult?.html;
    const renderedPlainText = copyResult?.plain_text;
    if (renderedHtml || renderedPlainText) {
        await writeRenderedNoteToSystemClipboard({
            renderedHtml,
            renderedPlainText,
            logger: Logger,
        });
    }

    const copiedNoteId = copyResult?.note_id;
    markContextMenuNoteClipboard(
        typeof copiedNoteId === 'string' && copiedNoteId.length > 0 ? copiedNoteId : noteId,
    );
}

async function addNoteAtTopFromContextMenu() {
    if (ModeContext.isEditing) {
        throw new Error('Add Note at Top context action requires non-editing mode');
    }
    if (ModeContext.isSearching) {
        actionExitSearchMode();
    }
    await createNoteAtTop();
}

async function setNoteSubtreeCollapsedFromContextMenu(noteId, collapsed) {
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('Recursive note collapse requires noteId');
    }
    if (typeof collapsed !== 'boolean') {
        throw new Error('Recursive note collapse requires collapsed boolean');
    }
    await actionExitEditingAndChange({
        listChanges: () => [NotesAPI.foldSubtreeChange(noteId, collapsed)],
        credit: NO_CREDIT,
        onApplied: nothingMore,
        refresh: { animateNoteChanges: false },
    });
}

function isMacPlatform() {
    return navigator.platform.toUpperCase().includes('MAC');
}

function adjacentNoteElement(noteElement, direction) {
    let sibling = direction === 'previous' ? noteElement.previousElementSibling : noteElement.nextElementSibling;
    while (sibling !== null && !sibling.classList.contains('note')) {
        sibling = direction === 'previous' ? sibling.previousElementSibling : sibling.nextElementSibling;
    }
    return sibling;
}

// Which outline moves can happen from this note: the same ones its keyboard
// shortcuts would make (docs/ui/controls.md).
function describeOutlinePosition(noteElement) {
    const hasChildrenFlag = noteElement.dataset.hasChildren;
    if (hasChildrenFlag !== 'true' && hasChildrenFlag !== 'false') {
        throw new Error('Context menu note missing hasChildren flag');
    }
    const parentId = typeof noteElement.dataset.parentId === 'string' ? noteElement.dataset.parentId : '';
    const isRoot = parentId.length === 0;
    const hasPrevious = adjacentNoteElement(noteElement, 'previous') !== null;
    const hasNext = adjacentNoteElement(noteElement, 'next') !== null;
    const isReorderLocked = isRoot && isRootReorderLocked(ModeContext.activeTabSortMode);
    const canMoveUp = !isReorderLocked && (hasPrevious || (isRoot && ModeContext.hasRootsAboveWindow()));
    const canMoveDown = !isReorderLocked && (hasNext || (isRoot && hasRootsBelowLoadedWindow()));
    return {
        hasChildren: hasChildrenFlag === 'true',
        canMoveToTop: canMoveUp,
        canMoveToBottom: canMoveDown,
        canMoveUp,
        canMoveDown,
        canIndent: hasPrevious,
        canOutdent: !isRoot,
        // One level out from a note right under a floating window's own note is beside that
        // note, outside the window: none is made there (the maintainer, 2026-11-22).
        canAddNoteOneLevelOut: !isRoot && !isEditedWindowsOwnNote(parentId),
    };
}

// The menu's moves act on the clicked note like its shortcuts do on the
// edited one; another note being edited is saved first.
function runOutlineMove(commandName, targetNoteId, moveFn) {
    void CommandGate.run(`contextMenu.note.${commandName}`, async () => {
        await prepareOutlineMoveContextAction({
            targetNoteId,
            modeContext: ModeContext,
            exitSearchModeFn: actionExitSearchMode,
            saveActiveNoteFn: actionSaveNote,
        });
        await moveFn(targetNoteId);
    });
}

// The note actions the phone's ☰ keeps from this menu, with this menu's words, offered when this
// menu offers them (docs/design/phone-same-app.md §2), and run as this menu runs them.
// The group of a row that is not in one: it shows on its own.
export const NO_GROUP = '';

export function phoneNoteMenuRows(noteId) {
    const noteElement = findNoteElement(noteId);
    if (!(noteElement instanceof HTMLElement)) {
        throw new Error(`Phone menu note element missing: ${noteId}`);
    }
    const outline = describeOutlinePosition(noteElement);
    const isWindowsOwnNote = isEditedWindowsOwnNote(noteId);
    // With this menu's icons (context-menu-registry.js), drawn beside each row, and in this menu's
    // order and groups: Add, Move and Outline (2026-12-05, the maintainer: "hierarchical the way
    // they are on the desktop"). NO_GROUP: a row of its own.
    const rows = [
        [true, 'copy', 'Copy Note', 'copy', NO_GROUP],
        [ModeContext.clipboardMode === 'note', 'paste', 'Paste Sibling Note', 'paste', NO_GROUP],
        [!isWindowsOwnNote, 'add-sibling', 'Add Sibling Note', 'add_sibling', 'add'],
        [true, 'add-child', 'Add Child Note', 'add_child', 'add'],
        [outline.canMoveToTop, 'move-top', 'Move to Top', 'arrow_top', 'move'],
        [outline.canMoveUp, 'move-up', 'Move Up', 'arrow_up', 'move'],
        [outline.canMoveDown, 'move-down', 'Move Down', 'arrow_down', 'move'],
        [outline.canMoveToBottom, 'move-bottom', 'Move to Bottom', 'arrow_bottom', 'move'],
        [outline.hasChildren, 'fully-expand', 'Fully Expand', 'expand_all', 'outline'],
        [outline.hasChildren, 'fully-collapse', 'Fully Collapse', 'collapse_all', 'outline'],
        // Added 2026-12-04 (the maintainer): the phone has no Cmd+arrows to indent with.
        [outline.canIndent, 'indent', 'Indent', 'indent', 'outline'],
        [outline.canOutdent, 'outdent', 'Outdent', 'outdent', 'outline'],
        [!isWindowsOwnNote, 'delete', 'Delete Note', 'trash', NO_GROUP],
    ];
    return rows.filter(([isOffered]) => isOffered).map(([, action, label, icon, group]) => ({ action, label, icon, group }));
}

function deleteNoteFromMenu(targetNoteId) {
    if (isEditedWindowsOwnNote(targetNoteId)) {
        throw new Error('Delete Note is not offered for a floating window\'s own note');
    }
    // Other notes referencing it: asked first; the dialog leaves edit mode.
    void confirmRemovingReferencedNote(targetNoteId, 'delete').then((decision) => {
        if (decision === null || decision === 'cancelled') {
            return;
        }
        void CommandGate.run('contextMenu.note.delete', async () => {
            const deleteMode = await prepareDeleteNoteContextAction({
                targetNoteId,
                modeContext: ModeContext,
                exitSearchModeFn: actionExitSearchMode,
                saveAndExitEditingFn: actionSaveAndExitEditingWithoutRefreshing,
            });
            if (deleteMode === 'selected-edit') {
                await deleteNote(targetNoteId);
                return;
            }
            if (deleteMode !== 'outside-edit') {
                throw new Error(`Unknown context-menu delete mode: ${deleteMode}`);
            }
            await deleteNoteOutsideEdit(targetNoteId);
        });
    });
}

export function runNoteMenuAction(action, targetNoteId) {
    const actions = {
        'add-sibling': () => void CommandGate.run('contextMenu.note.add_sibling', async () => {
            await focusNoteForContextAction(targetNoteId);
            await createNote();
        }),
        'add-child': () => void CommandGate.run('contextMenu.note.add_child', async () => {
            await focusNoteForContextAction(targetNoteId);
            await createChildNote();
        }),
        copy: () => void CommandGate.run('contextMenu.note.copy', async () => {
            await copyNoteFromContextMenu(targetNoteId);
        }),
        paste: () => void CommandGate.run('contextMenu.note.paste', async () => {
            await focusNoteForContextAction(targetNoteId);
            await actionPasteNoteSibling();
        }),
        'move-top': () => runOutlineMove('move_to_top', targetNoteId, moveNoteToTop),
        'move-up': () => runOutlineMove('move_up', targetNoteId, moveNoteUp),
        'move-down': () => runOutlineMove('move_down', targetNoteId, moveNoteDown),
        'move-bottom': () => runOutlineMove('move_to_bottom', targetNoteId, moveNoteToBottom),
        indent: () => runOutlineMove('indent', targetNoteId, indentNote),
        outdent: () => runOutlineMove('outdent', targetNoteId, outdentNote),
        'fully-expand': () => void CommandGate.run('contextMenu.note.fully_expand', async () => {
            await setNoteSubtreeCollapsedFromContextMenu(targetNoteId, false);
        }),
        'fully-collapse': () => void CommandGate.run('contextMenu.note.fully_collapse', async () => {
            await setNoteSubtreeCollapsedFromContextMenu(targetNoteId, true);
        }),
        delete: () => deleteNoteFromMenu(targetNoteId),
    };
    if (!Object.hasOwn(actions, action)) {
        throw new Error(`Unknown note menu action: ${action}`);
    }
    actions[action]();
}

// Suggest Tags with AI applies while editing the note, when an AI is set up and
// may see the note as edited (unsaved tags and text included), and no request
// for it is still running.
async function canSuggestTagsWithAi(noteElement, noteId) {
    if (isAskingAiForTags(noteId)) {
        return false;
    }
    const canSuggest = await loadNoteTagSuggestionAvailability({
        noteId,
        provider: CommandPalette.getAiSettings().provider,
        tags: getTagBarValue(noteElement),
        contentHtml: DOMUtils.getNoteContentHTML(noteElement),
    });
    if (noteMenuState.couldSuggestTagsWithAi !== canSuggest) {
        noteMenuState.couldSuggestTagsWithAi = canSuggest;
    }
    return canSuggest;
}

// What a menu shows before the server has answered canSuggestTagsWithAi: what it last said.
function expectsTagSuggestionsWithAi(noteId) {
    return noteMenuState.couldSuggestTagsWithAi && !isAskingAiForTags(noteId);
}

// The server turned out to refuse the AI this note (a private tag was just typed): the row dims
// where it is, so no other row moves under the pointer. The next menu leaves it out.
function withTagSuggestionsOff(items) {
    return items.map((item) => (item.id === SUGGEST_TAGS_WITH_AI_ID ? { ...item, enabled: false } : item));
}

function isEditingNote(noteId) {
    return ModeContext.isEditingNote(noteId);
}

// The note may have left the page (scrolled far away) while the AI worked.
function showAiTagStatus(noteId, status, detail) {
    const noteElement = DOMUtils.getNoteById(noteId);
    setAiTagSuggestionStatus({
        noteId,
        status,
        detail,
        noteElement: noteElement instanceof HTMLElement ? noteElement : null,
        isEditing: isEditingNote(noteId),
    });
}

// "2 of 3" while batches are asked for a note with children; nothing for one batch.
function batchProgress(completed, total) {
    return total > 1 ? `${Math.min(completed + 1, total)} of ${total}` : '';
}

// Suggest Tags with AI (docs/ui/tag-bar.md): save, ask the AI outside the
// command gate (typing and other commands go on meanwhile), then add what it
// proposes as undoable proposals. "Asking the AI…" holds the row's place.
async function suggestTagsWithAi(noteId, includeChildren, focus) {
    if (typeof includeChildren !== 'boolean') {
        throw new Error('suggestTagsWithAi requires includeChildren boolean');
    }
    if (focus !== 'existing' && focus !== 'new' && focus !== 'both') {
        throw new Error(`suggestTagsWithAi requires which tags, got ${focus}`);
    }
    await CommandGate.runWhenFree('contextMenu.suggestTagsWithAi.save', async () => {
        // Text and tags typed so far (it skips when nothing changed): the AI sees them.
        await actionSaveNote(noteId);
        showAiTagStatus(noteId, 'asking', '');
    });
    const settings = CommandPalette.getAiSettings();
    const request = {
        noteId, includeChildren, focus, scope: NotesAPI.viewScope(),
        provider: settings.provider, model: settings.model, thinkingLevel: settings.thinkingLevel,
        onProgress: (completed, total) => showAiTagStatus(noteId, 'asking', batchProgress(completed, total)),
    };
    let tags = null;
    try {
        tags = await requestNoteTagSuggestions(request);
    } catch (error) {
        if (!(error instanceof AiApiError)) {
            throw error;
        }
        showAiTagStatus(noteId, '', '');
        ErrorHandler.showInfoBanner(`The AI couldn't suggest tags: ${error.message}`, AI_TAG_FAILURE_BANNER_SECONDS * MS_PER_SECOND);
    }
    if (tags === null) {
        return;
    }
    // The answer may arrive while another command runs: it waits, it is never dropped.
    await CommandGate.runWhenFree('contextMenu.suggestTagsWithAi.add', async () => {
        let addedCount = 0;
        if (Object.keys(tags).length > 0) {
            // What was typed while the AI worked goes first, as when accepting a proposal, so the
            // list that shows the proposals keeps it.
            await actionChangeNotes({
                savedNoteId: isEditingNote(noteId) ? noteId : NO_NOTE_SAVED,
                listChanges: () => [{
                    ...NotesAPI.proposeTagsChange(noteId, tags),
                    answered(outcome) {
                        if (!Number.isInteger(outcome.addedCount)) {
                            throw new Error('Adding tag proposals must answer how many were added');
                        }
                        addedCount = outcome.addedCount;
                    },
                }],
                credit: NO_CREDIT,
                onApplied: nothingMore,
                refresh: { startedAt: performance.now(), context: 'contextMenu.suggestTagsWithAi', keepEditingFocus: true },
            });
        }
        showAiTagStatus(noteId, addedCount > 0 ? '' : 'nothing-new', '');
    });
}

// Right-click past the tags in the edited note's tag bar: Suggest Tags with AI, when the AI may be
// used; otherwise nothing opens. It opens at once if the AI could be used last time, and closes in
// the rare case the server now refuses. The tag bar keeps its text, caret and focus.
function showTagBarContextMenu(event, input) {
    const noteElement = input.closest('.note');
    if (!(noteElement instanceof HTMLElement) || typeof noteElement.dataset.noteId !== 'string') {
        throw new Error('Tag bar input missing its note');
    }
    const noteId = noteElement.dataset.noteId;
    event.preventDefault();
    event.stopPropagation();
    if (!isEditingNote(noteId)) {
        return;
    }
    const position = { x: event.clientX, y: event.clientY };
    const requestSerial = noteMenuState.requestSerial + 1;
    noteMenuState.requestSerial = requestSerial;
    const open = () => showContextMenu({
        items: buildContextMenuItems({ kind: 'tag-bar', noteId, hasChildren: noteElement.dataset.hasChildren === 'true' }, {
            onSuggestTagsWithAi: (targetNoteId, includeChildren, focus) => {
                void suggestTagsWithAi(targetNoteId, includeChildren, focus);
            },
        }),
        position,
        onClose: null,
    });
    const expectedMenu = expectsTagSuggestionsWithAi(noteId) ? open() : NO_CONTEXT_MENU;
    void canSuggestTagsWithAi(noteElement, noteId).then((canSuggest) => {
        if (expectedMenu !== NO_CONTEXT_MENU) {
            if (!canSuggest) closeContextMenu(expectedMenu);
            return;
        }
        if (!canSuggest || requestSerial !== noteMenuState.requestSerial || !isEditingNote(noteId)) {
            return;
        }
        open();
    });
}

// Accept or reject every proposal a robot count covers: the note's own, and
// while it shows collapsed, those of its hidden children the view shows. One
// undo step; a note being edited is saved first and keeps its caret.
async function resolveAllTagProposals(noteId, action, includesHiddenChildren) {
    await CommandGate.runWhenFree(`contextMenu.tagProposals.${action}All`, async () => {
        await actionChangeNotes({
            savedNoteId: ModeContext.isEditing ? ModeContext.currentNoteId : NO_NOTE_SAVED,
            listChanges: () => [NotesAPI.resolveProposalsChange(noteId, action, includesHiddenChildren)],
            credit: NO_CREDIT,
            onApplied: nothingMore,
            refresh: {
                startedAt: performance.now(), context: `contextMenu.tagProposals.${action}All`, keepEditingFocus: true,
            },
        });
    });
}

function showTagProposalsContextMenu(event, robot) {
    const noteElement = robot.closest('.note');
    if (!(noteElement instanceof HTMLElement) || typeof noteElement.dataset.noteId !== 'string') {
        throw new Error('Robot count missing its note');
    }
    // What the robot counted when it was right-clicked.
    const includesHiddenChildren = noteElement.classList.contains('collapsed');
    event.preventDefault();
    event.stopPropagation();
    const items = buildContextMenuItems({ kind: 'tag-proposals', noteId: noteElement.dataset.noteId }, {
        onResolveAllTagProposals: (targetNoteId, action) => {
            void resolveAllTagProposals(targetNoteId, action, includesHiddenChildren);
        },
    });
    showContextMenu({ items, position: { x: event.clientX, y: event.clientY }, onClose: null });
}

// The file card ([[id]]) a right-click is on, or null. The press reaches an embedded card only
// on its buttons (file-to-note.js, cardAtPoint): anywhere else on it, it is found by its place.
const FILE_CARD = '.note-file-reference-link[data-file-ref-id]';

function fileCardAt(event, noteElement) {
    if (!(event.target instanceof Element)) {
        return null;
    }
    const pressed = event.target.closest(FILE_CARD);
    if (pressed !== null) {
        return pressed;
    }
    return cardAtPoint(noteElement.querySelectorAll(FILE_CARD), event.clientX, event.clientY);
}

// The file a right-clicked file card names, or null with no card.
function fileCardFileIdAt(card) {
    if (card === null) {
        return null;
    }
    const fileId = card.getAttribute('data-file-ref-id');
    if (typeof fileId !== 'string' || fileId === '') {
        throw new Error('File card is missing its file id');
    }
    return fileId;
}

// A right-clicked card of a text or Markdown file, as Convert to Note needs it: the file and
// where its card stands. Null with no card, and for any other file's card.
function fileCardToConvertAt(card) {
    if (card === null || !convertsToNote(cardFileName(card))) {
        return null;
    }
    const place = cardPlaceOf(card);
    if (place === null) {
        return null;
    }
    return { fileId: card.getAttribute('data-file-ref-id'), place };
}

// The file a right-click on an audio or video player names, or null elsewhere.
function filePlayerFileIdAt(target) {
    if (!(target instanceof Element)) {
        return null;
    }
    const player = target.closest('.note-file-media-embed[data-file-ref-id]');
    if (player === null) {
        return null;
    }
    const fileId = player.getAttribute('data-file-ref-id');
    if (typeof fileId !== 'string' || fileId === '') {
        throw new Error('A player is missing its file id');
    }
    return fileId;
}

function showNoteContextMenu(event, noteId, imageContext, selectedTextRange, referenceContext) {
    if (typeof noteId !== 'string' || noteId.trim() === '') {
        return;
    }
    if (!event) {
        throw new Error('showNoteContextMenu called without event');
    }
    if (typeof event.clientX !== 'number' || typeof event.clientY !== 'number') {
        throw new Error('Context menu event missing coordinates');
    }
    const noteElement = findNoteElement(noteId);
    if (!(noteElement instanceof HTMLElement)) {
        throw new Error(`Context menu note element missing: ${noteId}`);
    }
    const fileCard = fileCardAt(event, noteElement);
    const createdTimestamp = noteElement.dataset.noteCreatedDisplay;
    const updatedTimestamp = noteElement.dataset.noteUpdatedDisplay;
    if (typeof createdTimestamp !== 'string' || createdTimestamp.length === 0) {
        throw new Error(`Context menu note missing created timestamp: ${noteId}`);
    }
    if (typeof updatedTimestamp !== 'string' || updatedTimestamp.length === 0) {
        throw new Error(`Context menu note missing updated timestamp: ${noteId}`);
    }

    const hasSelectedText = selectedTextRange instanceof Range;
    const selectedTextForTag = hasSelectedText
        ? normalizeSelectedTextForTagAction(selectedTextRange.toString())
        : null;
    const hasNoteClipboard = ModeContext.clipboardMode === 'note';
    // A paste fills a note with no text and no children (the server's rule, paste_sibling.py).
    const isBlankNote = DOMUtils.getNoteContent(noteElement).textContent.trim() === ''
        && noteElement.dataset.hasChildren === 'false';
    // Where Link to… and Embed… type: in the edited note's text, at the right-click
    // (or around the text selected before it).
    const referenceRange = referenceInsertRange(noteElement, event.target, event.clientX, event.clientY);
    const outline = describeOutlinePosition(noteElement);
    const context = {
        kind: 'note',
        noteId,
        // The note a floating window shows, edited in it: neither deleted nor given a sibling there.
        isWindowsOwnNote: isEditedWindowsOwnNote(noteId),
        isMac: isMacPlatform(),
        ...outline,
        noteTimestamps: {
            created: createdTimestamp,
            updated: updatedTimestamp,
        },
        imageContext,
        fileCardFileId: fileCardFileIdAt(fileCard),
        fileCardToConvert: fileCardToConvertAt(fileCard),
        filePlayerFileId: filePlayerFileIdAt(event.target),
        hasSelectedText,
        hasNoteClipboard,
        isBlankNote,
        canInsertReference: referenceRange !== null,
        // Insert ▸ offers only where Link to… can type, in the note being edited.
        insertKinds: insertKindsAt(noteElement, referenceRange),
        canAddStyle: ModeContext.isEditingNote(noteId),
        canRemoveFormatting: ModeContext.isEditingNote(noteId),
        canAddDiagram: ModeContext.isEditingNote(noteId),
        canEditDiagram: true,
        canAddNoteAtTop: !ModeContext.isEditing && findUnfillableSearchTerm(ModeContext.searchQuery) === null,
        canViewFullscreen: true,
        canOpenFloatingNote: true,
    };
    if (referenceContext !== null) {
        if (typeof referenceContext !== 'object') {
            throw new Error('Reference context must be an object or null');
        }
        context.referenceNoteId = referenceContext.referenceNoteId;
    }
    if (context.canAddStyle) {
        context.styleOptions = ADD_STYLE_OPTIONS.filter(
            (option) => !option.selectionOnly || (selectedTextRange !== null && !selectedTextRange.collapsed),
        );
    }
    if (selectedTextForTag !== null) {
        context.selectedTextForTag = selectedTextForTag;
    }
    const buildItems = (canSuggestTags) => {
        const items = buildContextMenuItems({ ...context, canSuggestTagsWithAi: canSuggestTags }, {
            onCopySelection: () => {
                void CommandGate.run('contextMenu.selection.copy', async () => {
                    await copySelectedTextRange(selectedTextRange);
                });
            },
            onAddSelectionAsTag: (targetNoteId, selectedText) => {
                void CommandGate.run('contextMenu.selection.add_as_tag', async () => {
                    await addSelectedTextAsTag(targetNoteId, selectedText);
                });
            },
            onAddStyle: (targetNoteId, styleTag) => {
                void CommandGate.run('contextMenu.note.add_style', async () => {
                    await addStyleFromContextMenu(targetNoteId, styleTag, selectedTextRange);
                });
            },
            onRemoveFormatting: (targetNoteId) => {
                void CommandGate.run('contextMenu.note.remove_formatting', async () => {
                    if (!ModeContext.isEditingNote(targetNoteId)) {
                        throw new Error('Remove Formatting requires the target note to be actively edited');
                    }
                    await unformatCurrentNoteContent(selectedTextRange);
                });
            },
            onCopyNote: (targetNoteId) => runNoteMenuAction('copy', targetNoteId),
            onPasteNote: (targetNoteId) => runNoteMenuAction('paste', targetNoteId),
            onPasteNoteChild: (targetNoteId) => {
                void CommandGate.run('contextMenu.note.paste_child', async () => {
                    await focusNoteForContextAction(targetNoteId);
                    await actionPasteNoteChild();
                });
            },
            onLinkTo: (targetNoteId) => {
                typeReferenceOpener(targetNoteId, referenceRange, 'link');
            },
            onEmbed: (targetNoteId) => {
                typeReferenceOpener(targetNoteId, referenceRange, 'embed');
            },
            onInsertFormat: (targetNoteId, kind) => {
                void CommandGate.run('contextMenu.note.insert_format', async () => {
                    await insertFormatAt(targetNoteId, referenceRange, kind);
                });
            },
            onOpenReferenceSource: (referenceNoteId) => {
                void CommandGate.run('contextMenu.reference.open_source', async () => {
                    await openReferenceInNewTab(referenceNoteId);
                });
            },
            onCopyImage: (targetImageContext) => {
                void CommandGate.run('contextMenu.image.copy', async () => {
                    await copyImageFromContext(targetImageContext);
                });
            },
            onMakeImageBigger: (targetImageContext) => {
                void CommandGate.run('contextMenu.image.make_bigger', async () => {
                    await resizeImageFromContext(targetImageContext, 'bigger');
                });
            },
            onMakeImageSmaller: (targetImageContext) => {
                void CommandGate.run('contextMenu.image.make_smaller', async () => {
                    await resizeImageFromContext(targetImageContext, 'smaller');
                });
            },
            onResetImageSize: (targetImageContext) => {
                void CommandGate.run('contextMenu.image.reset_size', async () => {
                    await resizeImageFromContext(targetImageContext, 'reset');
                });
            },
            onSaveImage: (targetImageContext) => {
                void CommandGate.run('contextMenu.image.save', async () => {
                    await saveImageFromContext(targetImageContext);
                });
            },
            onZoomImage: (targetImageContext) => {
                void CommandGate.run('contextMenu.image.zoom', async () => {
                    // Zoom is full screen: leave edit mode first as Escape does (saved,
                    // place kept), as View Note Full Screen does (interaction principle 6).
                    if (ModeContext.isEditing) await actionDeselectNote();
                    await zoomImageFromContext(targetImageContext);
                });
            },
            onAddDiagram: (targetNoteId) => {
                void addDiagramToNote(targetNoteId);
            },
            onSuggestTagsWithAi: (targetNoteId, includeChildren, focus) => {
                void suggestTagsWithAi(targetNoteId, includeChildren, focus);
            },
            onEditDiagram: (targetImageContext) => {
                void openDiagramEditor(targetImageContext.fileId, targetImageContext.hostNoteId);
            },
            onRenameFile: (fileId) => {
                void renameFileFromMenu(fileId);
            },
            onConvertFileToNote: (card) => {
                void convertFileCardToNote(card.fileId, card.place);
            },
            onDownloadFile: (fileId) => {
                void CommandGate.run('contextMenu.download_file', () => downloadFileReference(fileId));
            },
            onSaveDiagram: (targetImageContext) => {
                void CommandGate.run('contextMenu.diagram.save', async () => {
                    await downloadFileReference(targetImageContext.fileId);
                });
            },
            onOpenImageInNewTab: (targetImageContext) => {
                void CommandGate.run('contextMenu.image.open_new_tab', async () => {
                    await openImageInNewTabFromContext(targetImageContext);
                });
            },
            onExportNoteHtml: (targetNoteId) => {
                void exportNotes(targetNoteId, CommandPalette.getAiSettings());
            },
            onExportViewHtml: () => {
                void exportNotes(null, CommandPalette.getAiSettings());
            },
            onExportNoteMarkdown: (targetNoteId) => {
                void CommandPalette.openMarkdownExport(targetNoteId);
            },
            onExportViewMarkdown: () => {
                void CommandPalette.openMarkdownExport(null);
            },
            onPrintNote: (targetNoteId) => {
                void printNotes(targetNoteId, CommandPalette.getAiSettings());
            },
            onPrintView: () => {
                void printNotes(null, CommandPalette.getAiSettings());
            },
            onViewNoteFullscreen: (targetNoteId) => {
                void CommandGate.run('contextMenu.note.view_fullscreen', async () => {
                    // Leaving edit mode as Escape does (saved, place kept): closing
                    // full screen returns to the note's normal view.
                    if (ModeContext.isEditing) await actionDeselectNote();
                    await openNoteFullscreen(targetNoteId);
                });
            },
            onOpenFloatingNote: (targetNoteId) => {
                void CommandGate.run('contextMenu.note.floating', async () => {
                    if (ModeContext.isEditing) await actionSaveNote(ModeContext.currentNoteId);
                    await openFloatingNote(targetNoteId);
                });
            },
            onFullyExpandNote: (targetNoteId) => runNoteMenuAction('fully-expand', targetNoteId),
            onFullyCollapseNote: (targetNoteId) => runNoteMenuAction('fully-collapse', targetNoteId),
            onAddSiblingNote: (targetNoteId) => runNoteMenuAction('add-sibling', targetNoteId),
            onAddChildNote: (targetNoteId) => runNoteMenuAction('add-child', targetNoteId),
            onAddNoteOneLevelOut: (targetNoteId) => {
                void CommandGate.run('contextMenu.note.add_one_level_out', async () => {
                    await focusNoteForContextAction(targetNoteId);
                    await createNoteAfterParent();
                });
            },
            onAddNoteAtTop: () => {
                void CommandGate.run('contextMenu.note.add_at_top', async () => {
                    await addNoteAtTopFromContextMenu();
                });
            },
            onDeleteNote: (targetNoteId) => runNoteMenuAction('delete', targetNoteId),
            onMoveNoteToTop: (targetNoteId) => runNoteMenuAction('move-top', targetNoteId),
            onMoveNoteToBottom: (targetNoteId) => runNoteMenuAction('move-bottom', targetNoteId),
            onMoveNoteUp: (targetNoteId) => runNoteMenuAction('move-up', targetNoteId),
            onMoveNoteDown: (targetNoteId) => runNoteMenuAction('move-down', targetNoteId),
            onIndentNote: (targetNoteId) => runOutlineMove('indent', targetNoteId, indentNote),
            onOutdentNote: (targetNoteId) => runOutlineMove('outdent', targetNoteId, outdentNote),
        });
        if (!Array.isArray(items) || items.length === 0) {
            throw new Error(`The note's context menu has no items: ${noteId}`);
        }
        return items;
    };

    event.preventDefault();
    event.stopPropagation();
    const position = { x: event.clientX, y: event.clientY };
    if (!isEditingNote(noteId)) {
        showContextMenu({ items: buildItems(false), position, onClose: null });
        return;
    }
    // Whether Suggest Tags with AI applies needs the server (an AI set up, the privacy settings).
    // The menu opens at once as the server last said, with room for the row, so nothing moves up.
    const isExpected = expectsTagSuggestionsWithAi(noteId);
    const itemsWithSuggestions = buildItems(true);
    const menu = showContextMenu({
        items: buildItems(isExpected), roomFor: itemsWithSuggestions, position, onClose: null,
    });
    void canSuggestTagsWithAi(noteElement, noteId).then((canSuggest) => {
        if (canSuggest === isExpected || !isEditingNote(noteId)) {
            return;
        }
        updateContextMenu(menu, canSuggest ? itemsWithSuggestions : withTagSuggestionsOff(itemsWithSuggestions));
    });
}

function showLinkContextMenu(event, linkContext, referenceContext) {
    if (!event) {
        throw new Error('showLinkContextMenu called without event');
    }
    if (typeof event.clientX !== 'number' || typeof event.clientY !== 'number') {
        throw new Error('Context menu event missing coordinates');
    }
    if (linkContext === null || typeof linkContext !== 'object') {
        throw new Error('showLinkContextMenu requires linkContext object');
    }

    const context = { kind: 'link', linkContext };
    if (referenceContext !== null) {
        if (typeof referenceContext !== 'object') {
            throw new Error('Reference context must be an object or null');
        }
        context.referenceNoteId = referenceContext.referenceNoteId;
    }
    const items = buildContextMenuItems(context, {
        onOpenReferenceSource: (referenceNoteId) => {
            void CommandGate.run('contextMenu.reference.open_source', async () => {
                await openReferenceInNewTab(referenceNoteId);
            });
        },
        onCopyLink: (targetLinkContext) => {
            void CommandGate.run('contextMenu.link.copy', async () => {
                await copyLinkToClipboard(targetLinkContext);
            });
        },
        onOpenLinkInNewTab: (targetLinkContext) => {
            void CommandGate.run('contextMenu.link.open_new_tab', async () => {
                await openLinkInNewTabFromContext(targetLinkContext);
            });
        },
    });

    if (!Array.isArray(items) || items.length === 0) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();

    showContextMenu({
        items,
        position: { x: event.clientX, y: event.clientY },
        onClose: null,
    });
}

// What the view shows (All notes or Untagged) and its order: the background menu's,
// and the search box's past what is typed.
function buildViewAndOrderHandlers() {
    return {
        onSetUntaggedView: (isUntaggedView) => {
            void CommandGate.run('contextMenu.view.untagged', async () => {
                await CommandPalette.setIsUntaggedView(isUntaggedView);
            });
        },
        onSetSortMode: (sortMode) => {
            void CommandGate.run('contextMenu.view.sort_mode', async () => {
                await CommandPalette.setSortMode(sortMode);
            });
        },
        onSetDateRangeField: (field) => {
            void CommandGate.run('contextMenu.view.date_range_field', async () => {
                await CommandPalette.setDateRangeField(field);
            });
        },
        onSetDateRangePreset: (rangeKind) => {
            void CommandGate.run('contextMenu.view.date_range', async () => {
                await CommandPalette.setDateRangePreset(rangeKind);
            });
        },
        // The dialog waits for the user, so it runs outside the command gate.
        onOpenCustomDateRange: () => {
            void CommandPalette.openCustomDateRange();
        },
        onSetFileFilter: (kind) => {
            void CommandGate.run('contextMenu.view.file_filter', async () => {
                await CommandPalette.setFileFilter(kind);
            });
        },
    };
}

// The date range and Files filter as their menus tick them.
function filterMenuContext(fileFilterKinds) {
    return {
        dateRangeKind: CommandPalette.getDateRangeKind(),
        dateRangeField: getDateRangeField(),
        fileFilterKind: CommandPalette.getFileFilterKind(),
        fileFilterKinds,
    };
}

// Opens a menu with Notes with Files in it. Which kinds of file notes hold is asked of the server
// each time, so its submenu lists the kinds there are now; the menu itself does not wait for them.
// With no server, the kinds always listed.
function openMenuWithFileKinds(position, buildItems) {
    if (!ModeContext.isConnected) {
        showContextMenu({ items: buildItems([...STANDARD_FILE_KINDS]), position, onClose: null });
        return;
    }
    const menu = showContextMenu({ items: buildItems(FILE_KINDS_ON_THEIR_WAY), position, onClose: null });
    void NotesAPI.getFileFilterKinds().then(({ kinds }) => updateContextMenu(menu, buildItems(kinds)));
}

// Right-clicking the search box past what is typed (or an empty box): View and Sort by.
function showSearchBarContextMenu(event) {
    if (typeof event.clientX !== 'number' || typeof event.clientY !== 'number') {
        throw new Error('Context menu event missing coordinates');
    }
    const context = {
        kind: 'search-bar',
        isUntaggedView: ModeContext.isUntaggedView === true,
        sortMode: ModeContext.activeTabSortMode,
    };
    openMenuWithFileKinds({ x: event.clientX, y: event.clientY }, (fileFilterKinds) => (
        buildContextMenuItems({ ...context, ...filterMenuContext(fileFilterKinds) }, buildViewAndOrderHandlers())
    ));
}

function showViewContextMenu(event) {
    if (!event) {
        throw new Error('showViewContextMenu called without event');
    }
    if (typeof event.clientX !== 'number' || typeof event.clientY !== 'number') {
        throw new Error('Context menu event missing coordinates');
    }

    const scrollToTopButton = document.getElementById('scroll-to-top-button');
    const scrollToBottomButton = document.getElementById('scroll-to-bottom-button');
    if (!(scrollToTopButton instanceof HTMLButtonElement) || !(scrollToBottomButton instanceof HTMLButtonElement)) {
        throw new Error('scroll-to-top or scroll-to-bottom button missing');
    }
    const context = {
        kind: 'view',
        isMac: isMacPlatform(),
        isEditing: ModeContext.isEditing,
        canPasteNoteAtTop: ModeContext.clipboardMode === 'note',
        // Go to Top and Bottom are offered when the arrow could act (not at that end already).
        canGoToTop: !scrollToTopButton.disabled,
        canGoToBottom: !scrollToBottomButton.disabled,
        isUntaggedView: ModeContext.isUntaggedView === true,
        theme: currentThemeChoice(document.documentElement),
        sortMode: ModeContext.activeTabSortMode,
        searchAllowsNewNotes: findUnfillableSearchTerm(ModeContext.searchQuery) === null,
    };
    const handlers = {
        onPasteNoteAtTop: () => {
            void pasteCopiedNoteIntoNewTopNote();
        },
        onUndo: () => {
            void CommandGate.run('contextMenu.view.undo', async () => {
                await actionUndo();
            });
        },
        onRedo: () => {
            void CommandGate.run('contextMenu.view.redo', async () => {
                await actionRedo();
            });
        },
        // The up arrow's own behaviour (loading the start of the list if needed).
        onGoToTop: () => {
            scrollToTopButton.click();
        },
        onGoToBottom: () => {
            scrollToBottomButton.click();
        },
        onExpandAll: () => {
            void CommandPalette.expandAll();
        },
        onCollapseAll: () => {
            void CommandPalette.collapseAll();
        },
        onFullyExpandAll: () => {
            void CommandPalette.fullyExpandAll();
        },
        onFullyCollapseAll: () => {
            void CommandPalette.fullyCollapseAll();
        },
        ...buildViewAndOrderHandlers(),
        onSetTheme: (theme) => {
            void CommandPalette.applyPreference('pref.theme', theme);
        },
        onNewTab: () => {
            void CommandGate.run('contextMenu.view.new_tab', async () => {
                await createBlankSearchContextFromHover();
            });
        },
        onOpenNamespace: () => {
            void CommandPalette.openOpenNamespace();
        },
        onOpenReminders: () => {
            void CommandPalette.openReminders({ search: '' });
        },
        onLogOut: () => {
            void CommandPalette.logout();
        },
        onAddNoteAtTop: () => {
            void CommandGate.run('contextMenu.view.add_at_top', async () => {
                await addNoteAtTopFromContextMenu();
            });
        },
        onExportViewHtml: () => {
            void exportNotes(null, CommandPalette.getAiSettings());
        },
        onExportViewMarkdown: () => {
            void CommandPalette.openMarkdownExport(null);
        },
        onPrintView: () => {
            void printNotes(null, CommandPalette.getAiSettings());
        },
        onTagNotesInView: () => {
            void CommandPalette.tagNotesInView();
        },
        onReplaceText: () => {
            void CommandPalette.replaceText();
        },
    };

    event.preventDefault();
    event.stopPropagation();
    openMenuWithFileKinds({ x: event.clientX, y: event.clientY }, (fileFilterKinds) => (
        buildContextMenuItems({ ...context, ...filterMenuContext(fileFilterKinds) }, handlers)
    ));
}

function handleContextMenu(event) {
    if (!event) {
        throw new Error('handleContextMenu called without event');
    }
    const where = readContextMenuTarget(event);
    // Decided in context-menu-policy-service.js, where every case is tested.
    contextMenus()[decideContextMenu(where.facts)](event, where);
}

const NO_CONTEXT_MENU_FACTS = Object.freeze({
    isInOwnMenuArea: false,
    isInFolderTree: false,
    isOnRobot: false,
    target: MENU_TARGET.NONE,
    isPastTextUnselected: false,
    isOnTag: false,
    isOnNote: false,
    hasSelectedText: false,
    isOnLink: false,
    isOnList: false,
});

// What is under a right-click: the facts decideContextMenu needs, and what the menu acts on.
function readContextMenuTarget(event) {
    const element = resolveEventElement(event.target);
    const isLoading = ModeContext.isLoading;
    if (!element) {
        return { facts: { ...NO_CONTEXT_MENU_FACTS, isLoading, hasElement: false } };
    }
    // The chat controller owns the entire response bubble, including padding that overlaps
    // the coordinate-based side rail and links inside the response.
    const isInOwnMenuArea = element.closest('.note-fullscreen-overlay, #ai-chat-panel, .ai-chat-message-assistant[data-message-id]') !== null;
    // The virtual folders tree has a menu of its own (an experiment).
    const isInFolderTree = element.closest('#virtual-folders') !== null;
    if (isLoading || isInOwnMenuArea || isInFolderTree) {
        return { facts: { ...NO_CONTEXT_MENU_FACTS, isLoading, hasElement: true, isInOwnMenuArea, isInFolderTree } };
    }
    const priorityTarget = resolvePriorityContextMenuTarget(element, {
        isInLeftRail: isInLeftTabRail(event),
        isInRightRail: isInRightRail(event),
    });
    const robot = element.closest('.note-proposal-indicator');
    let target = MENU_TARGET.NONE;
    if (priorityTarget) target = priorityTarget.kind;
    const textBox = readContextMenuTextBox(event, robot, priorityTarget);
    // A robot, a suggestion, a text box or a rail has its own menu: the note under it is not looked at.
    const looksAtNote = robot === null && !priorityTarget;
    let noteElement = null;
    let selectedTextRange = null;
    let linkContext = null;
    if (looksAtNote) {
        noteElement = resolveContextNoteElement(element);
        linkContext = resolveLinkContextFromElement(element);
    }
    if (noteElement) selectedTextRange = resolveSelectedTextRangeForNote(noteElement);
    const notesContainer = document.getElementById('notes-container');
    if (notesContainer === null) {
        throw new Error('notes-container element missing');
    }
    return {
        element,
        robot,
        priorityTarget,
        tagInfo: textBox.tagInfo,
        noteElement,
        selectedTextRange,
        linkContext,
        facts: {
            isLoading,
            hasElement: true,
            isInOwnMenuArea,
            isInFolderTree,
            isOnRobot: robot !== null,
            target,
            isPastTextUnselected: textBox.isPastTextUnselected,
            isOnTag: textBox.isOnTag,
            isOnNote: Boolean(noteElement),
            hasSelectedText: Boolean(selectedTextRange),
            isOnLink: Boolean(linkContext),
            // On the list between notes, or on nothing but the page: the empty space below a short list.
            isOnList: [notesContainer.contains(element), element.contains(notesContainer)].includes(true),
        },
    };
}

const TAG_FINDER_BY_TEXT_BOX = Object.freeze({
    [MENU_TARGET.TAG_BAR_INPUT]: { find: findTagAtIndexInTagBar, nameField: 'text' },
    [MENU_TARGET.SEARCH_INPUT]: { find: findSearchTagAtIndex, nameField: 'tag' },
});

// In a tag bar or the search box: whether the click is past what is typed with nothing selected,
// and the tag selected or under the pointer.
function readContextMenuTextBox(event, robot, priorityTarget) {
    const nothing = { isPastTextUnselected: false, isOnTag: false, tagInfo: null };
    if (robot !== null || !priorityTarget || !Object.hasOwn(TAG_FINDER_BY_TEXT_BOX, priorityTarget.kind)) {
        return nothing;
    }
    const input = priorityTarget.element;
    if (input.selectionStart === input.selectionEnd && isInputPointPastText(input, event.clientX)) {
        return { ...nothing, isPastTextUnselected: true };
    }
    const { find, nameField } = TAG_FINDER_BY_TEXT_BOX[priorityTarget.kind];
    const tagInfo = resolveTagFromInput(event, input, find);
    return {
        isPastTextUnselected: false,
        isOnTag: Boolean(tagInfo && typeof tagInfo[nameField] === 'string'),
        tagInfo,
    };
}

// What opens each menu.
function contextMenus() {
    return {
        [MENU.NONE]: () => {},
        [MENU.FOLDER_TREE]: (event) => showVirtualFoldersMenu(event),
        [MENU.TAG_PROPOSALS]: (event, { robot }) => showTagProposalsContextMenu(event, robot),
        [MENU.SUGGESTED_TAG]: (event, { priorityTarget }) => {
            showTagContextMenu(event, priorityTarget.tag, priorityTarget.source, {
                heading: WHY_SUGGESTED, lines: priorityTarget.reasons,
            });
        },
        // Past the tags (or an empty bar), with nothing selected: the tag bar's own menu.
        [MENU.TAG_BAR]: (event, { priorityTarget }) => showTagBarContextMenu(event, priorityTarget.element),
        [MENU.TAG_IN_TAG_BAR]: (event, { priorityTarget, tagInfo }) => {
            const input = priorityTarget.element;
            const noteElement = input.closest('.note');
            if (!noteElement || typeof noteElement.dataset.noteId !== 'string') {
                throw new Error('Tag bar input missing its note');
            }
            showEnteredTagContextMenu(event, tagInfo.text, 'tag-bar', () => NotesAPI.fetchTagDetails(
                noteElement.dataset.noteId, tagInfo.text, input.value, DOMUtils.getNoteContentHTML(noteElement),
            ));
        },
        // Past what is typed (or an empty box), with nothing selected: View and Sort by.
        [MENU.SEARCH_BAR]: showSearchBarContextMenu,
        [MENU.TAG_IN_SEARCH]: (event, { priorityTarget, tagInfo }) => {
            const query = priorityTarget.element.value;
            showEnteredTagContextMenu(event, tagInfo.tag, 'search', () => NotesAPI.fetchSearchTagDetails(
                query, tagInfo, getSearchSuggestionWindowDays(),
            ));
        },
        [MENU.VIEW_RAIL]: (event) => showViewRailContextMenu(event),
        [MENU.TABS_RAIL]: (event) => showTabsRailContextMenu(event),
        [MENU.NOTE_SELECTION]: (event, { element, noteElement, selectedTextRange }) => {
            showNoteContextMenu(
                event,
                noteElement.dataset.noteId,
                resolveImageContextFromElement(element),
                selectedTextRange,
                resolveReferenceContextFromElement(element),
            );
        },
        [MENU.LINK]: (event, { element, linkContext }) => {
            showLinkContextMenu(event, linkContext, resolveReferenceContextFromElement(element));
        },
        [MENU.NOTE]: (event, { element, noteElement }) => {
            showNoteContextMenu(
                event,
                noteElement.dataset.noteId,
                resolveImageContextFromElement(element),
                null,
                resolveReferenceContextFromElement(element),
            );
        },
        [MENU.VIEW]: showViewContextMenu,
    };
}

// ⌘+ and ⌘− (Ctrl off a Mac) over a picture or diagram in the list make it bigger
// or smaller, as its menu's Make Bigger and Make Smaller do, in a note being edited
// or not. Anywhere else the keys zoom the page as usual.
// The key is known by where it is (event.code: the +/= key and the keypad's +), so a
// keyboard layout or a browser that reports another character still resizes; an
// event without a code (a synthetic one) is known by its character.
const IMAGE_RESIZE_ACTION_BY_KEY_CODE = Object.freeze({
    Equal: 'bigger', NumpadAdd: 'bigger', Minus: 'smaller', NumpadSubtract: 'smaller',
});
const IMAGE_RESIZE_ACTION_BY_KEY = Object.freeze({ '=': 'bigger', '+': 'bigger', '-': 'smaller', '_': 'smaller' });

// 'bigger', 'smaller', or '' for a key that resizes nothing.
function imageResizeActionForKey(event) {
    if (Object.hasOwn(IMAGE_RESIZE_ACTION_BY_KEY_CODE, event.code)) {
        return IMAGE_RESIZE_ACTION_BY_KEY_CODE[event.code];
    }
    if (event.code === '' && Object.hasOwn(IMAGE_RESIZE_ACTION_BY_KEY, event.key)) {
        return IMAGE_RESIZE_ACTION_BY_KEY[event.key];
    }
    return '';
}

// Where the pointer last was: the picture under it is found from here when a key
// is pressed, since :hover is not set on a picture re-rendered under a still pointer.
const imageResizePointerState = ApplicationState.createFields('image-resize-pointer', {
    clientX: null,
    clientY: null,
});

function rememberPointerForImageResize(event) {
    if (imageResizePointerState.clientX !== event.clientX) imageResizePointerState.clientX = event.clientX;
    if (imageResizePointerState.clientY !== event.clientY) imageResizePointerState.clientY = event.clientY;
}

function imageUnderPointer() {
    if (imageResizePointerState.clientX === null || imageResizePointerState.clientY === null) {
        return null;
    }
    const element = document.elementFromPoint(imageResizePointerState.clientX, imageResizePointerState.clientY);
    if (!(element instanceof HTMLImageElement) || element.closest('#notes-container') === null) {
        return null;
    }
    return element;
}

function handleImageResizeShortcut(event) {
    const hasCommandKey = isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    const action = imageResizeActionForKey(event);
    if (!hasCommandKey || event.altKey || action === '') {
        return;
    }
    const image = imageUnderPointer();
    if (image === null) {
        return;
    }
    const imageContext = resolveImageContextFromElement(image);
    if (imageContext === null) {
        return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    void CommandGate.run(`keyboard.image.${action}`, async () => {
        await resizeImageFromContext(imageContext, action);
    });
}

export function initContextMenuEvents() {
    initContextMenuService();
    document.addEventListener('mousemove', rememberPointerForImageResize, { capture: true, passive: true });
    // On window, before the page (and the browser's zoom) sees the key.
    window.addEventListener('keydown', unlessDiagramEditorOpen(handleImageResizeShortcut), { capture: true });
    // Before the browser may select the word under the pointer (macOS).
    document.addEventListener('mousedown', rememberSelectionAtRightPress, { capture: true });
    // Firefox moves the caret at pointerdown, before mousedown.
    document.addEventListener('pointerdown', rememberEditingFocusAtRightPress, { capture: true });
    document.addEventListener('contextmenu', unlessDiagramEditorOpen(handleContextMenu), { capture: true });
    // Right-click never shows the browser's own menu anywhere in MetaList (inputs,
    // the chat panel and overlays included): where MetaList has no menu, nothing opens.
    window.addEventListener('contextmenu', (event) => event.preventDefault(), { capture: true });
    Logger.logInit('Context menu events handler');
}
