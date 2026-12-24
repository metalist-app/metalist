import { findNoteElement, isEditedWindowsOwnNote } from '../../editing-surface.js';
import { KIB, MIB } from '../../byte-sizes.js';
import { MS_PER_SECOND } from '../../time-units.js';
import { escapeHtml } from '../../html-escape.js';
import { tabContextActionsHtml } from '../services/tab-context-actions.js';
import { ApplicationState } from '../../application-state.js';
import { HttpRequestError, ServerInputRejectedError, rethrowUnexpectedError } from '../../expected-errors.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import {
    createNote,
    createNoteAtTop,
    deleteNote,
    createChildNote,
    createNoteAfterParent,
    moveNoteUp,
    moveNoteDown,
    moveNoteToBottom,
    moveNoteToTop,
    indentNote,
    outdentNote,
    actionCopyNote,
    actionPasteNoteSibling,
    actionPasteNoteChild,
    splitCurrentNoteFromSelection,
    unformatCurrentNoteContent,
    actionCopyNoteById,
    deleteNoteOutsideEdit,
} from '../actions/note-actions.js';
import { actionSaveNote } from '../actions/content-actions.js';
import { confirmRemovingReferencedNote, deleteEditedNoteAskingIfReferenced } from '../services/referenced-note-removal-service.js';
import { actionDeselectNote, actionExitEditingWithoutSavingOrRefreshing, actionSaveAndExitEditingWithoutRefreshing } from '../actions/selection-actions.js';
import { blockRootNoteCreation, requireCreatedNoteId } from '../services/root-note-creation-service.js';
import { actionUndo, actionRedo } from '../actions/history-actions.js';
import {
    consumePlainPasteRequest,
    detectClipboardFormat,
    planFormatPaste,
    rememberDetectedPaste,
    requestPlainPaste,
    takeDetectedPasteUndo,
} from '../services/paste-format-detection-service.js';
import { guessPastedFormat, isPlainClipboardHtml } from '../services/paste-format-guess-service.js';
import { offerPasteFormat } from '../services/paste-format-offer-service.js';
import { checkFormattedPaste, normalizePastedText, visibleTextOfHtml } from '../services/formatted-paste-format-service.js';
import {
    executeEditorRedo,
    shouldExecuteEditorRedo,
    shouldUseApplicationHistory,
} from '../services/history-shortcut-policy-service.js';
import { actionEnterSearchMode, actionExitSearchMode } from '../actions/search-actions.js';
import { HelpModal } from '../../modals/help-modal.js';
import { closeFindBar, isFindBarOpen, isFindInput, moveToMatch, openFindBar } from '../services/find-in-list-service.js';
import { DOMUtils } from '../../dom-utils.js';
import { CONFIG } from '../../config.js';
import { NotesAPI } from '../../api-client.js';
import { ErrorHandler } from '../../error-handler.js';
import { describeDroppedItems, loneDroppedFolderEntry, readDroppedFolder } from '../services/dropped-folders.js';
import {
    fileNewNoteInFolder, virtualFoldersUpToDate, showFolderOfActiveContext, readVirtualFolders, virtualFolderAt,
} from '../services/virtual-folders-service.js';
import { CHOSEN_FOLDERS, chosenFoldersOfSearch } from '../services/folder-search-terms.js';
import { searchContextLabel } from '../services/search-context-label.js';
import { checkBackgroundWork } from '../services/background-work-cards.js';
import { isCopyOfDialogSelection } from '../services/dialog-copy-service.js';
import {
    persistTabStateSnapshot, moveTabOnServer, createTabOnServer, deleteTabOnServer, setTreeShownOnServer,
    reloadTabStateOnceViewRequestsLand,
} from '../services/tab-state-service.js';
import { getActiveDateFilter } from '../services/date-range-filter-service.js';
import { showSearchLock } from '../services/edit-lock-service.js';
import { getActiveFileFilterKind } from '../services/file-filter-service.js';
import { holdListForReplacement, measureCachedResults, cacheNotesDomForTab, restoreNotesDomForTab, cloneNotesDomForTab, clearCachedNotesDomForTab, clearActiveNotesDom } from '../services/tab-dom-cache-service.js';
import { finalizeDuplicatedTabClone, getDuplicateTabCloneOptions } from '../services/tab-duplication-service.js';
import { areScrollAnchorsEqual, computeScrollAnchor } from '../services/scroll-anchor-service.js';
import {
    blurFocusedSearchInput,
    focusSearchInputAndSelectAllText,
    resolveSearchInputDisplayQuery,
    syncSearchInputValue,
} from '../services/search-input-service.js';
import { analyzeSearchQueryInput } from '../services/search-syntax-service.js';
import { closeOpenSearchQuote } from './search-events.js';
import { buildBacklinksQuery } from '../services/backlinks-navigation-service.js';
import {
    AI_REFERENCE_VIEW_KINDS,
    captureReferenceOriginScopeForActiveTab,
    clearForwardReferencePages,
    getActiveSearchContextTabId,
    getReferencePageLabelForContext,
    getReferencePageTabForContext,
    getReferencePageTabsForContext,
    findReferenceLevelOnActivePath,
    getActiveReferenceOriginScope,
    getActiveReferenceSourceQuery,
    getActiveReferenceViewKind,
    getReferenceNavigationLabelForTab,
    getReferenceViewKindForTab,
    isViewingReferenceSource,
    popActiveReferenceChain,
    popReferenceLevelsAbove,
    popForwardReferencePage,
    popReferenceNavigationEntryForActiveTab,
    pushForwardReferencePages,
    pushReferenceNavigationEntry,
    replaceActiveReferenceNavigationQuery,
    updateReferenceSourceIndicator,
} from '../services/reference-source-navigation-service.js';
import {
    beginReferenceViewTransition,
    cancelReferenceViewTransition,
    isReferenceViewTransitionPending,
    playReferenceViewTransition,
} from '../services/reference-view-transition-service.js';
import { shouldFocusSearchInputForViewModeTab } from '../services/view-mode-search-shortcut-service.js';
import { searchContextForDigitKey } from '../services/search-context-digit-service.js';
import { isContextMenuOpen } from '../../context-menu/context-menu-service.js';
import {
    getTagBarValue,
    normalizeTagBarForNewTag,
    sanitizeTags,
    setTagBarValue,
    syncTagBar,
} from '../services/tag-bar-service.js';
import { sanitizeAndInsertExternalPaste } from '../services/html-paste-sanitizer-service.js';
import { cleanTrackingInText } from '../../url-tracking-cleaner.js';
import {
    resolveClipboardTrackingAfterPasteEvent,
    shouldCreateTopNoteForPaste,
} from '../services/clipboard-shortcut-policy-service.js';
import {
    writeRenderedNotePromiseToSystemClipboard,
    writeRenderedNoteToSystemClipboard,
} from '../services/note-clipboard-write-service.js';
import {
    addPasswordTag,
    shouldAutoTagGeneratedPasswordPaste,
} from '../services/password-clipboard-service.js';
import {
    estimateDataUrlPayloadBytes,
    getEmbedTargetImageBytes,
    getMaxClipboardImageBytes,
    getMaxPasteDataImageBytes,
    imageBlobToEmbeddedDataUrl,
} from '../services/embedded-image-service.js';
import { promptForImageFileInsertMode } from '../services/image-file-insert-choice-modal-service.js';
import { attachPickedFileToCurrentNote } from '../services/file-reference-service.js';
import { FILE_DROP, decideFileDrop, shouldCreateTopNoteForFileDrop } from '../services/file-drop-policy-service.js';
import { LINK_DROP, LINK_LIST_TYPE, decideLinkDrop, linkDropEffect, linksInUriList } from '../services/link-drop-policy-service.js';
import { takesLinkDragAt, watchWhereDragsStart } from '../services/link-drag-service.js';
import { COMPRESSIBLE_IMAGE_RE } from '../../wizard/compressible-images.js';
import { scrollNoteIntoView } from '../services/scroll-restoration-service.js';
import { shouldDeleteSelectedNoteFromKeyboard } from '../services/note-delete-shortcut-policy-service.js';
import { PASTE, decidePaste } from '../services/paste-policy-service.js';
import {
    CARET_BACK, ENTER, ESCAPE, SHORTCUT, TAG_BAR_FOCUS, decideCaretBack, decideEnter, decideEscape, decideShortcut,
    decideTagBarFocus, isKeyLeftToTextBox, needsServer,
} from '../services/key-shortcut-policy-service.js';
import {
    hideSearchContextsOverlay,
    initializeSearchContextsHover,
    isSearchContextsKeyboardCreateActive,
    updateSearchContextsOverlayPlacement,
} from '../services/search-contexts-overlay-service.js';
import { CommandPalette } from '../../command-palette/command-palette-controller.js';
import { hasWebPageName } from '../../wizard/bookmarks-file.js';
import { exportKindOf, FILE_KINDS } from '../../wizard/export-file.js';
import { IMPORT_BOOKMARKS, promptForExportDropChoice } from '../services/bookmarks-drop-choice-modal-service.js';
import { AS_FILE, promptForTextDropChoice } from '../services/text-drop-choice-modal-service.js';
import { tagsAfterTextDrop } from '../services/dropped-markdown-tag.js';
import { CommandGate } from '../services/command-gate-service.js';
import { unlessDiagramEditorOpen } from '../../excalidraw/excalidraw-editor-state.js';
import { unlessNoteFullscreenOpen } from '../services/note-fullscreen-service.js';
import { captureSelectionSnapshot, getActiveEditable } from '../../editor-selection.js';
import { handleDictatedNotePaste, undoDictatedNotePasteTags } from '../services/dictation-paste-service.js';
import { TypeAhead } from '../services/type-ahead-service.js';
import { isVaultReadOnly } from '../../deployment-profile.js';
import { ReadOnlyVault } from '../../read-only-vault.js';

// Between a search context's name and the kind of reference page it is on, in the list.
const SEARCH_CONTEXT_PAGE_SEPARATOR = ' > ';
const helpModal = new HelpModal();

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta']);
// A drop of one file only can be a bookmarks export to import.
const LONE_FILE = 1;
const ATTACH_IMAGES = 'attach';
// The folder prefix of an import that goes into no virtual folder (the import walkthrough's top).
const IMPORT_INTO_NO_FOLDER = '';
const NAVIGATION_KEYS = new Set([
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Home',
    'End',
    'PageUp',
    'PageDown',
]);
const MOVE_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const DELETE_KEYS = new Set(['Backspace', 'Delete']);
const TAG_BAR_META_SHORTCUT_KEYS = new Set(['c', 'x', 'v', 'z', 'y', 'r', 's', 'j', 'u', 'p']);
// Tabs can be dragged to reorder only when there are at least this many.
const MIN_TABS_TO_DRAG = 2;
// Clicks this soon after a tab drag ends belong to the drag, not to the tab.
const TAB_DRAG_CLICK_SUPPRESSION_MS = 500;
const PASTE_AND_DROP_TIMEOUT_SECONDS = 120;
// Several links dropped into a note being edited: one to a line.
const LINKS_SEPARATOR = '\n';
const COMMAND_BUSY_BANNER_SECONDS = 10;
const FAILURE_BANNER_SECONDS = 6;
const FAILURE_WITH_DETAIL_BANNER_SECONDS = 10;
const IMAGE_TOO_LARGE_BANNER_SECONDS = 6;
const IMAGE_SHRINK_FAILURE_BANNER_SECONDS = 6.5;
const FILE_REFERENCE_PASTE_BANNER_SECONDS = 7;
const TAB_LIMIT_BANNER_SECONDS = 6;
// A dropped folder with anything else.
const DROPPED_FOLDER_BANNER_SECONDS = 6;
const FOLDER_ON_ITS_OWN_TEXT = 'Drop a folder on its own.';
// Dropped text files ask Note or File; Markdown ones open the import walkthrough
// (docs/ready-to-build/files-shown-not-copied.md §5).
const DROPPED_TEXT_FILE_RE = /\.(md|markdown|txt)$/i;
// Between dropped text files' text put into one note.
const TEXT_FILES_SEPARATOR = '\n\n';
// How often a text file's question looks whether the drop's other files are in.
const OTHER_FILES_POLL_MS = 50;
const NO_BACKLINKS_BANNER_SECONDS = 3;

const moduleState = ApplicationState.createFields('keyboard-events', {
    savedEditingSelection: null,
    noteClipboardRequiresBrowserValidation: false,
    // The plain text the last note copy or cut put on the clipboard: a paste that
    // carries only it (⇧⌘V, Paste and Match Style) is that note.
    copiedNotePlainText: '',
    tabDragCandidateId: null,
    draggedTabId: null,
    ignoreClickAfterTabDragUntil: null,
});


function isTagBarNoteShortcut(event) {
    if (!event) {
        throw new Error('isTagBarNoteShortcut called without event');
    }
    if (typeof event.key !== 'string') {
        throw new Error('isTagBarNoteShortcut requires event.key');
    }

    if (event.key === 'Tab') {
        return true;
    }

    if (!(event.metaKey || event.ctrlKey)) {
        return false;
    }

    if (event.key === 'Enter') {
        return true;
    }
    if (DELETE_KEYS.has(event.key)) {
        return true;
    }
    if (MOVE_KEYS.has(event.key)) {
        return true;
    }
    return TAG_BAR_META_SHORTCUT_KEYS.has(shortcutKeyOf(event));
}

export function initKeyboardEvents() {
        
    // While the full-screen diagram editor is open, keys, pastes and drops belong
    // to Excalidraw; while a note is shown full screen, to that view.
    const listen = (type, handler, options) => document.addEventListener(type, unlessDiagramEditorOpen(unlessNoteFullscreenOpen(handler)), options);
    listen('keydown', handleKeyDown, { capture: true });
    listen('paste', handlePasteEvent, { capture: false });
    document.addEventListener('visibilitychange', handleVisibilityChange, { capture: false });
    watchWhereDragsStart();
    listen('dragover', handleDragOverEvent, { capture: false });
    listen('drop', handleDropEvent, { capture: false });
    listen('mousedown', handleTabDragCandidateMouseDown, { capture: true });
    listen('mouseup', clearTabDragCandidate, { capture: true });
    listen('dragstart', handleTabDragStart, { capture: true });
    listen('dragover', handleTabDragOver, { capture: true });
    listen('drop', handleTabDrop, { capture: true });
    document.addEventListener('dragend', handleTabDragEnd, { capture: true });
    document.addEventListener('click', handleTabDragClick, { capture: true });
    window.addEventListener('blur', handleWindowBlur, { capture: false });
    window.addEventListener('resize', handleSearchContextsViewportChange, { passive: true });
    initializeSearchContextsHover();
        
    Logger.logInit('Keyboard events handler');
    
    // Initialize search contexts list on startup
    updateSearchContextsList();
    updateReferenceSourceIndicator();
}

function handleSearchContextsViewportChange() {
    updateSearchContextsOverlayPlacement();
}

function markSystemClipboardAsTrusted() {
    // A successful write resolves outstanding validation, if any.
    if (moduleState.noteClipboardRequiresBrowserValidation) {
        moduleState.noteClipboardRequiresBrowserValidation = false;
    }
    // System clipboard writes can happen repeatedly while the clipboard mode is already system.
    if (ModeContext.clipboardMode !== 'system') {
        ModeContext.setClipboardMode('system');
    }
}

// The plain text a note copy puts on the clipboard (note-clipboard-write-service.js):
// a note rendered without it writes empty text.
function copiedPlainText(copyResult) {
    if (!copyResult || typeof copyResult !== 'object') {
        throw new Error('A note copy needs the rendered note');
    }
    if (copyResult.plain_text === null || copyResult.plain_text === undefined) return '';
    if (typeof copyResult.plain_text !== 'string') throw new Error('A copied note\'s plain text must be text');
    return copyResult.plain_text;
}

function markNoteClipboardAsTrusted(copiedNotePlainText) {
    if (typeof copiedNotePlainText !== 'string') {
        throw new Error('markNoteClipboardAsTrusted requires the plain text the copy wrote');
    }
    // Copying the same note again writes the same text.
    if (moduleState.copiedNotePlainText !== copiedNotePlainText) moduleState.copiedNotePlainText = copiedNotePlainText;
    if (moduleState.noteClipboardRequiresBrowserValidation) {
        moduleState.noteClipboardRequiresBrowserValidation = false;
    }
    // Note clipboard writes can refresh clipboard contents without changing clipboard mode.
    if (ModeContext.clipboardMode !== 'note') {
        ModeContext.setClipboardMode('note');
    }
}

function invalidateTrustedNoteClipboard() {
    if (ModeContext.clipboardMode !== 'note') {
        return;
    }
    // Blur and visibilitychange may report the same departure from the app.
    if (!moduleState.noteClipboardRequiresBrowserValidation) {
        moduleState.noteClipboardRequiresBrowserValidation = true;
    }
}

function handleWindowBlur() {
    invalidateTrustedNoteClipboard();
    finishTabDrag();
}

function handleVisibilityChange() {
    if (document.visibilityState !== 'hidden') {
        return;
    }
    invalidateTrustedNoteClipboard();
}

function syncClipboardTrackingFromPasteEvent(clipboardHtml, clipboardPlainText) {
    const resolved = resolveClipboardTrackingAfterPasteEvent({
        clipboardMode: ModeContext.clipboardMode,
        noteClipboardRequiresBrowserValidation: moduleState.noteClipboardRequiresBrowserValidation,
        clipboardHtml,
        clipboardPlainText,
        copiedNotePlainText: moduleState.copiedNotePlainText,
    });
    // Paste observes browser contents, including repeated pastes of trusted data.
    if (moduleState.noteClipboardRequiresBrowserValidation !== resolved.noteClipboardRequiresBrowserValidation) {
        moduleState.noteClipboardRequiresBrowserValidation = resolved.noteClipboardRequiresBrowserValidation;
    }
    // Browser paste validation can confirm the existing clipboard mode.
    if (ModeContext.clipboardMode !== resolved.clipboardMode) {
        ModeContext.setClipboardMode(resolved.clipboardMode);
    }
    return resolved.hasNoteClipboardHtml;
}

// Find in the list (docs/ui/find.md): Cmd/Ctrl+F opens the find bar anywhere but in a
// dialog (there it stays the browser's); while it is open Cmd/Ctrl+G and Shift with it
// move through the matches, and in its text box Enter, Shift+Enter and Escape do.
// Returns whether the key was find's.
function handleFindKey(event) {
    let metaOrCtrl = false;
    if (event.metaKey) {
        metaOrCtrl = true;
    } else if (event.ctrlKey) {
        metaOrCtrl = true;
    }
    if (ModeContext.modalStack.length > 0) {
        return false;
    }
    if (event.code === 'KeyF' && metaOrCtrl && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        void openFindBar();
        return true;
    }
    if (!isFindBarOpen()) {
        return false;
    }
    if (event.code === 'KeyG' && metaOrCtrl && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        void moveToMatch(event.shiftKey ? 'previous' : 'next');
        return true;
    }
    if (isFindInput(event.target) && event.key === 'Enter' && !metaOrCtrl && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        void moveToMatch(event.shiftKey ? 'previous' : 'next');
        return true;
    }
    const isInSearchBox = event.target instanceof HTMLElement && event.target.id === 'search-input';
    if (event.key === 'Escape' && !ModeContext.isEditing && !isInSearchBox) {
        event.preventDefault();
        event.stopPropagation();
        void closeFindBar();
        return true;
    }
    return false;
}

// The key a shortcut is named by. With Shift held a letter arrives in upper
// case (Control+Shift+R is 'R'); ⌘/Control shortcuts name the lower-case letter.
function shortcutKeyOf(event) {
    if ((event.metaKey || event.ctrlKey) && /^[A-Z]$/.test(event.key)) {
        return event.key.toLowerCase();
    }
    return event.key;
}

function handleKeyDown(event) {
    if (!event) {
        throw new Error('handleKeyDown called without an event object');
    }

    // ⇧⌘V / Ctrl+Shift+V pastes as plain text: the paste that follows skips format detection.
    if (event.code === 'KeyV' && event.shiftKey && (event.metaKey || event.ctrlKey)) {
        requestPlainPaste();
    }

    // The chat's batch operations remain keyboard-operable while CommandGate locks the
    // rest of the app. Never treat their Enter/Escape/arrow keys as note commands.
    if (event.target instanceof HTMLElement && event.target.closest('#ai-chat-panel')) {
        return;
    }

    if (typeof event.key !== 'string') {
        Logger.logNoop('Ignoring keyboard event missing key', {
            eventType: event.type,
            keyValue: event.key,
        });
        return;
    }

    if (handleFindKey(event)) {
        return;
    }

    if ((event.key === 'Enter' || event.key === ' ')
        && event.target instanceof HTMLElement
        && event.target.closest('.note-source-arrow, .note-backlinks-badge, #reference-source-indicator-clear, #reference-view-chip-back, #reference-view-chip-forward, .meta-value-button')) {
        return;
    }

    if (event.key === 'Enter') {
        const searchInput = document.getElementById('search-input');
        const suggestions = document.getElementById('search-suggestions');
        // Open suggestions take Enter, wherever the pointer is.
        if (searchInput && suggestions && !suggestions.hidden && document.activeElement === searchInput) {
            Logger.logNoop('Ignoring Enter for global shortcuts while search suggestions are open');
            return;
        }
        if (document.activeElement === searchInput) {
            closeOpenSearchQuote();
        }
    }

    // Never interpret typing/navigation within inputs as global shortcuts.
    // In particular, Backspace/Delete must not delete notes while editing the search box.
    // Exception: Enter in the search input is treated like a global "create note" action.
    if (isKeyLeftToTextBox(textBoxKeyFacts(event))) {
        return;
    }

    if (ModeContext.isLoading) {
        // A character typed while a clicked note opens is kept for it (type-ahead-service.js).
        if (TypeAhead.keep(event)) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        Logger.logNoop('Keyboard event ignored while system is loading', {
            key: event.key,
            meta: event.metaKey || event.ctrlKey,  // shockharness: ignore[DEF003] reason="a boolean OR of two conditions, not a fallback"
            shift: event.shiftKey,
            isLoading: true
        });
        event.preventDefault();
        event.stopPropagation();
        return;
    }

    let metaOrCtrl = false;
    if (event.metaKey) {
        metaOrCtrl = true;
    } else if (event.ctrlKey) {
        metaOrCtrl = true;
    }

    const previousKeyInfo = ModeContext.keyInfo;
    // Key-repeat and modifier-only sequences can produce identical key snapshots.
    if (
        previousKeyInfo.key !== event.key
        || previousKeyInfo.meta !== metaOrCtrl
        || previousKeyInfo.shift !== Boolean(event.shiftKey)
    ) {
        ModeContext.setKeyPressed(event.key, metaOrCtrl, event.shiftKey);
    }

    Logger.logDebug('Key pressed', {
        key: event.key,
        meta: event.metaKey || event.ctrlKey,  // shockharness: ignore[DEF003] reason="a boolean OR of two conditions, not a fallback"
        shift: event.shiftKey
    }, Logger.LogCategory.EVENT);

    revealCaretForCurrentNote();

    if (ModeContext.modalStack && ModeContext.modalStack.length > 0) {
        const targetElement = event.target instanceof Element ? event.target.closest('.modal') : null;
        if (targetElement) {
            return;
        }
        if (isCopyOfDialogSelection({ shortcutKey: shortcutKeyOf(event), metaOrCtrl, selection: window.getSelection() })) {
            return;
        }

        if (event.key !== 'Escape') {
            Logger.logNoop('Keyboard event ignored while a modal is open', {
                key: event.key,
                modalStack: ModeContext.modalStack.slice()
            });
            event.preventDefault();
            event.stopPropagation();
            return;
        }
    }

    if (ModeContext.isEditing) {
                
        const isModifierKey = MODIFIER_KEYS.has(event.key);
        const isNavigationKey = NAVIGATION_KEYS.has(event.key);
        const isFunctionKey = event.key.startsWith('F') && event.key.length > 1; 

        if (!isModifierKey && !isNavigationKey && !isFunctionKey && 
                !event.ctrlKey && !event.metaKey && event.key !== 'Escape') {

            Logger.logDebug('Detected content-changing keypress', {
                key: event.key,
                noteId: ModeContext.currentNoteId
            }, Logger.LogCategory.EVENT);

            if (!ModeContext.isDirty) {
                ModeContext.setDirty(true);
                Logger.logDebug('Content marked as dirty due to typing', {
                    key: event.key,
                    noteId: ModeContext.currentNoteId
                }, Logger.LogCategory.STATE);
            }
        }
    }
    
    if (!ModeContext.isEditing && handleSearchContextDigit(event)) {
        return;
    }

    const isSelectedDeleteShortcut = shouldDeleteSelectedNoteFromKeyboard({
        key: event.key,
        metaKey: Boolean(event.metaKey),
        ctrlKey: Boolean(event.ctrlKey),
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
    });
    // Which shortcut the key names, and whether it waits for the server, are decided in
    // key-shortcut-policy-service.js, where every case is tested.
    const pressed = {
        key: shortcutKeyOf(event),
        metaOrCtrl,
        isEditing: ModeContext.isEditing,
        deletesSelectedNote: isSelectedDeleteShortcut,
    };

    // Escape and the search still work while disconnected.
    if (!ModeContext.isConnected && needsServer(pressed)) {
        Logger.logNoop('Keyboard shortcut ignored while disconnected from server', {
            key: event.key,
            meta: metaOrCtrl,
            isConnected: false
        });
        event.preventDefault();
        event.stopPropagation();
        return;
    }

    const shortcut = decideShortcut({ ...pressed, shiftKey: Boolean(event.shiftKey), altKey: Boolean(event.altKey) });
    if (shortcut === SHORTCUT.COMMAND_PALETTE) {
        event.preventDefault();
        event.stopPropagation();
        void CommandPalette.toggle();
        return;
    }
    if (shortcut !== SHORTCUT.NONE) {
        shortcutHandlers()[shortcut](event);
    }
}

// What carries out each shortcut. ⌘V / ⇧⌘V is not among them: the browser pastes, and
// handlePasteEvent decides from what was pasted. Only MetaList's note marker in the pasted HTML
// pastes the copied note; another app's ⌘V (a dictation app typing words) is text.
function shortcutHandlers() {
    return {
        [SHORTCUT.TAG_BAR_FOCUS]: handleToggleTagBarFocusShortcut,
        [SHORTCUT.SEARCH_FOCUS]: handleViewModeSearchFocusShortcut,
        [SHORTCUT.ESCAPE]: () => handleEscapeKey(),
        [SHORTCUT.NEW_NOTE_AFTER_PARENT]: handleCreateNoteAfterParentShortcut,
        [SHORTCUT.NEW_CHILD_NOTE]: handleCreateChildNoteShortcut,
        [SHORTCUT.NEW_NOTE]: handleCreateNoteShortcut,
        [SHORTCUT.ENTER]: handleEnterKey,
        [SHORTCUT.DELETE_NOTE]: handleDeleteNoteShortcut,
        [SHORTCUT.MOVE_TO_TOP]: handleMoveNoteToTopShortcut,
        [SHORTCUT.MOVE_UP]: handleMoveNoteUpShortcut,
        [SHORTCUT.MOVE_TO_BOTTOM]: handleMoveNoteToBottomShortcut,
        [SHORTCUT.MOVE_DOWN]: handleMoveNoteDownShortcut,
        [SHORTCUT.OUTDENT]: handleOutdentNoteShortcut,
        [SHORTCUT.INDENT]: handleIndentNoteShortcut,
        [SHORTCUT.UNDO]: handleUndoShortcut,
        [SHORTCUT.REDO]: handleRedoShortcut,
        // Not awaited: each decides and prevents the default before its first await, and its
        // work runs under the CommandGate.
        [SHORTCUT.COPY_NOTE]: (event) => { void handleCopyNoteShortcut(event); },
        [SHORTCUT.CUT_NOTE]: (event) => { void handleCutNoteShortcut(event); },
        [SHORTCUT.SPLIT_NOTE]: (event) => { void handleSplitNoteShortcut(event); },
        [SHORTCUT.UNFORMAT_NOTE]: (event) => { void handleUnformatNoteShortcut(event); },
        [SHORTCUT.RETIRED_REFERENCE]: handleRetiredReferenceShortcut,
        [SHORTCUT.HELP]: handleHelpModalShortcut,
    };
}

// What isKeyLeftToTextBox (key-shortcut-policy-service.js) asks about a key and where it is typed.
function textBoxKeyFacts(event) {
    const target = event.target;
    const tagName = target instanceof HTMLElement ? target.tagName : '';
    const isInput = tagName === 'INPUT';
    const isSearchInput = isInput && target.id === 'search-input';
    const isTagBarInput = isInput && target.classList.contains('note-tag-bar-input');
    return {
        isEscape: event.key === 'Escape',
        isInTextBox: ['INPUT', 'TEXTAREA'].includes(tagName),
        isSearchBoxEnter: isSearchInput && event.key === 'Enter',
        isCommandPaletteKey: event.key === '/' && [event.metaKey, event.ctrlKey].includes(true),
        isTagBarShortcut: isTagBarInput && ModeContext.isEditing && isTagBarNoteShortcut(event),
    };
}

function handleViewModeSearchFocusShortcut(event) {
    if (!event) {
        throw new Error('handleViewModeSearchFocusShortcut called without an event object');
    }

    const modalStack = Array.isArray(ModeContext.modalStack) ? ModeContext.modalStack : [];
    // A reference page has no search box to be in: following a link from the search leaves the
    // search mode set, and Tab did nothing there (the reference-views browser suite, 2026-11-14).
    const isInSearchBox = ModeContext.isSearching && !isViewingReferenceSource();
    const shouldFocusSearch = shouldFocusSearchInputForViewModeTab({
        key: event.key,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        isEditing: ModeContext.isEditing,
        isSearching: isInSearchBox,
        isLoading: ModeContext.isLoading,
        modalStack,
    });

    if (!shouldFocusSearch) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();

    // A reference page has no search box: going to the search goes back to it first.
    if (isViewingReferenceSource()) {
        void CommandGate.run('keyboard.reference_page_to_search', async () => {
            await navigateToReferenceOrigin();
            void actionEnterSearchMode();
            focusSearchInputAndSelectAllText();
        });
        return;
    }
    void actionEnterSearchMode();
    const didFocus = focusSearchInputAndSelectAllText();
    Logger.logDebug('Search input focused via view-mode Tab shortcut', {
        didFocus,
    }, Logger.LogCategory.EVENT);
}

function handleToggleTagBarFocusShortcut(event) {
    if (!event) {
        throw new Error('handleToggleTagBarFocusShortcut called without an event object');
    }

    const activeElement = document.activeElement;
    const move = decideTagBarFocus({
        isEditing: ModeContext.isEditing,
        hasCurrentNote: Boolean(ModeContext.currentNoteId),
        isInTagBar: Boolean(activeElement && activeElement.classList
            && activeElement.classList.contains('note-tag-bar-input')),
    });
    if (move === TAG_BAR_FOCUS.NOTHING) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();

    const currentNoteId = ModeContext.currentNoteId;
    const noteElement = DOMUtils.getNoteById(currentNoteId);

	    if (move === TAG_BAR_FOCUS.TO_TEXT) {
	        const tagInput = noteElement.querySelector('.note-tag-bar-input');
	        if (!tagInput) {
	            throw new Error('Expected tag input to exist when toggling focus back to content');
	        }
	
	        const rawTags = tagInput.value;
	        if (typeof rawTags !== 'string') {
	            throw new Error('Tag input value must be string');
	        }
	        const sanitized = sanitizeTags(rawTags);
	        setTagBarValue(noteElement, sanitized);

        const contentElement = DOMUtils.getNoteContent(noteElement);
        if (!contentElement) {
            throw new Error('Note missing content element when restoring focus');
        }

        const savedSelection = moduleState.savedEditingSelection;
        if (savedSelection !== null) {
            moduleState.savedEditingSelection = null;
        }
        contentElement.focus();

        const hasSavedForThisNote = savedSelection !== null && savedSelection.noteId === currentNoteId;
        const caretBack = decideCaretBack({
            hasSavedForThisNote,
            isRangeStillInText: hasSavedForThisNote && isRangeInside(savedSelection.range, contentElement),
            hasOffset: hasSavedForThisNote && Number.isInteger(savedSelection.cursorOffset),
        });
        if (caretBack === CARET_BACK.SAVED_RANGE) {
            const selection = window.getSelection();
            if (!selection) {
                throw new Error('No selection available when restoring editor range');
            }
            selection.removeAllRanges();
            selection.addRange(savedSelection.range);
            return;
        }
        if (caretBack === CARET_BACK.SAVED_OFFSET) {
            DOMUtils.focusNote(noteElement, savedSelection.cursorOffset);
            return;
        }
        DOMUtils.focusNoteEdge(noteElement, 'end');
        return;
    }

    // A new transfer expires any range left by clicking back into the editor.
    if (moduleState.savedEditingSelection !== null) {
        moduleState.savedEditingSelection = null;
    }
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        const contentElement = DOMUtils.getNoteContent(noteElement);
        if (contentElement && range && range.commonAncestorContainer && contentElement.contains(range.commonAncestorContainer)) {
            let cursorOffset = null;
            const anchorNode = selection.anchorNode;
            if (anchorNode && contentElement.contains(anchorNode)) {
                cursorOffset = DOMUtils.getCursorOffset(noteElement);
            }
            moduleState.savedEditingSelection = {
                noteId: currentNoteId, range: range.cloneRange(), cursorOffset,
            };
        }
    }

    syncTagBar(noteElement, ModeContext.savedEditorTags);
    const tagInput = noteElement.querySelector('.note-tag-bar-input');
    if (!tagInput) {
        throw new Error('Tag input missing after syncTagBar');
    }

    normalizeTagBarForNewTag(noteElement, tagInput);

    tagInput.focus();
    const end = tagInput.value.length;
    tagInput.setSelectionRange(end, end);
}

function isRangeInside(range, element) {
    return Boolean(range.startContainer && element.contains(range.startContainer)
        && range.endContainer && element.contains(range.endContainer));
}

function revealCaretForCurrentNote() {
    // A click shows the caret; a note selected without one (a pasted note, a robot press) shows it on the first key.
    if (!ModeContext.isEditing || !ModeContext.isCaretHidden) {
        return;
    }

    const currentNoteId = ModeContext.currentNoteId;
    if (!currentNoteId) {
        return;
    }

    const noteElement = DOMUtils.getNoteById(currentNoteId);
    DOMUtils.revealCaret(noteElement);
    ModeContext.markCaretVisible();
}

function handleEscapeKey() {
    if (ModeContext.isSearching === undefined) {
        throw new Error('ModeContext missing isSearching property in handleEscapeKey');
    }

    const didHideSearchContexts = hideSearchContextsOverlay();
    // Decided in key-shortcut-policy-service.js, where every case is tested.
    const searchInput = document.getElementById('search-input');
    const { action, leavesSearch } = decideEscape({
        closedTabList: didHideSearchContexts,
        isEditing: ModeContext.isEditing,
        isOnReferencePage: isViewingReferenceSource(),
        isSearchBoxFocused: searchInput !== null && document.activeElement === searchInput,
        isSearching: ModeContext.isSearching,
    });

    if (action === ESCAPE.REFERENCE_BACK) {
        void CommandGate.run('keyboard.escape.reference', async () => {
            await navigateBackFromReferenceContext();
        });
        return;
    }
    if (action === ESCAPE.LEAVE_SEARCH_BOX) {
        blurFocusedSearchInput();
        if (leavesSearch) {
            actionExitSearchMode();
        }
        Logger.logDebug('Search input blurred via Escape key', {}, Logger.LogCategory.EVENT);
        return;
    }
    if (action === ESCAPE.TAB_LIST_ONLY) {
        Logger.logDebug('Search contexts hidden via Escape key', {}, Logger.LogCategory.EVENT);
        return;
    }
    if (action === ESCAPE.CANCEL_SEARCH) {
        ModeContext.setSearching(false);
        ModeContext.validate();
        Logger.logDebug('Search cancelled via Escape key', {}, Logger.LogCategory.EVENT);
        return;
    }
    if (action === ESCAPE.LEAVE_EDITING) {
        void CommandGate.run('keyboard.escape.deselect', async () => {
            await actionDeselectNote();
        });
        Logger.logDebug('Editing cancelled via Escape key', {
            previousNoteId: ModeContext.currentNoteId
        }, Logger.LogCategory.EVENT);
        return;
    }
    Logger.logNoop('Escape key pressed but had no effect', {
        isSearching: ModeContext.isSearching,
        isEditing: ModeContext.isEditing
    });
}

function handleEnterKey(event) {
    if (!event) {
        throw new Error('handleEnterKey called without an event object');
    }
        
    if (ModeContext.isEditing === undefined) {
        throw new Error('ModeContext missing isEditing property in handleEnterKey');
    }

    Logger.logDebug('Enter key pressed', {
        inEditor: ModeContext.isEditing,
        noteId: ModeContext.currentNoteId
    });

    // Decided in key-shortcut-policy-service.js, where every case is tested. The pointer can
    // drift over the open list while the user types in the search box: with the cursor there,
    // Enter does what it always does there (the maintainer, 2026-11-09).
    const { action, leavesSearch } = decideEnter({
        isEditing: ModeContext.isEditing,
        isSearchBoxFocused: document.activeElement === document.getElementById('search-input'),
        isTabListCreateActive: isSearchContextsKeyboardCreateActive(),
        isSearching: ModeContext.isSearching,
    });
    if (action === ENTER.TYPES) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (action === ENTER.NEW_BLANK_TAB) {
        void CommandGate.run('keyboard.enter.blank_search_context', async () => {
            await createBlankSearchContextFromHover();
        });
        return;
    }

    if (leavesSearch) {
        actionExitSearchMode();
    }

    void CommandGate.run('keyboard.enter.create', async () => {
        await createNote();
    });
}

function handleCreateNoteShortcut(event) {
    if (!event) {
        throw new Error('handleCreateNoteShortcut called without an event object');
    }

    Logger.logDebug('Create note shortcut triggered', {
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId
    }, Logger.LogCategory.EVENT);

    event.preventDefault();

	if (ModeContext.isSearching) {
		actionExitSearchMode();
	}

	void CommandGate.run('keyboard.create_note', async () => {
		await createNote();
	});
}

function handleCreateChildNoteShortcut(event) {
    if (!event) {
        throw new Error('handleCreateChildNoteShortcut called without an event object');
    }

    Logger.logDebug('Create child note shortcut triggered', {
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId
    }, Logger.LogCategory.EVENT);

    event.preventDefault();

	if (ModeContext.isSearching) {
		actionExitSearchMode();
	}

	void CommandGate.run('keyboard.create_child', async () => {
		await createChildNote();
	});
}

function handleCreateNoteAfterParentShortcut(event) {
    if (!event) {
        throw new Error('handleCreateNoteAfterParentShortcut called without an event object');
    }

    Logger.logDebug('Create note after parent shortcut triggered', {
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId
    }, Logger.LogCategory.EVENT);

    event.preventDefault();

	if (ModeContext.isSearching) {
		actionExitSearchMode();
	}

	void CommandGate.run('keyboard.create_after_parent', async () => {
		await createNoteAfterParent();
	});
}

function handleDeleteNoteShortcut(event) {
    if (!event) {
        throw new Error('handleDeleteNoteShortcut called without an event object');
    }
        
    const noteId = ModeContext.currentNoteId;

    Logger.logDebug('Delete note shortcut triggered', {
        isEditing: ModeContext.isEditing,
        currentNoteId: noteId
    }, Logger.LogCategory.EVENT);

    event.preventDefault();

	if (noteId) {
	    void deleteEditedNoteAskingIfReferenced(noteId, 'keyboard.delete');
	} else {
                
        Logger.logNoop('Delete shortcut pressed but no note is selected', {
            isEditing: ModeContext.isEditing,
            currentNoteId: null
        });
    }
}

function handleMoveNoteUpShortcut(event) {
    if (!event) {
        throw new Error('handleMoveNoteUpShortcut called without an event object');
    }

    event.preventDefault();
    event.stopPropagation();

    const noteId = ModeContext.currentNoteId;
    if (!noteId) {
        Logger.logNoop('Move up shortcut pressed but no note is selected', {
            isEditing: ModeContext.isEditing,
            currentNoteId: null
        });
        return;
    }

    Logger.logDebug('Move note up shortcut triggered', {
        noteId: ModeContext.currentNoteId
    }, Logger.LogCategory.EVENT);

	void CommandGate.run('keyboard.move_up', async () => {
		await moveNoteUp(noteId);
	});
}

function handleMoveNoteToTopShortcut(event) {
    if (!event) {
        throw new Error('handleMoveNoteToTopShortcut called without an event object');
    }

    event.preventDefault();
    event.stopPropagation();

    const noteId = ModeContext.currentNoteId;
    if (!noteId) {
        Logger.logNoop('Move to top shortcut pressed but no note is selected', {
            isEditing: ModeContext.isEditing,
            currentNoteId: null,
        });
        return;
    }

    Logger.logDebug('Move note to top shortcut triggered', {
        noteId: ModeContext.currentNoteId,
        searchQuery: ModeContext.searchQuery,
    }, Logger.LogCategory.EVENT);

    void CommandGate.run('keyboard.move_to_top', async () => {
        await moveNoteToTop(noteId);
    });
}

function handleMoveNoteToBottomShortcut(event) {
    if (!event) {
        throw new Error('handleMoveNoteToBottomShortcut called without an event object');
    }

    event.preventDefault();
    event.stopPropagation();

    const noteId = ModeContext.currentNoteId;
    if (!noteId) {
        Logger.logNoop('Move to bottom shortcut pressed but no note is selected', {
            isEditing: ModeContext.isEditing,
            currentNoteId: null,
        });
        return;
    }

    void CommandGate.run('keyboard.move_to_bottom', async () => {
        await moveNoteToBottom(noteId);
    });
}

function handleMoveNoteDownShortcut(event) {
    if (!event) {
        throw new Error('handleMoveNoteDownShortcut called without an event object');
    }

    event.preventDefault();
    event.stopPropagation();

    const noteId = ModeContext.currentNoteId;
    if (!noteId) {
        Logger.logNoop('Move down shortcut pressed but no note is selected', {
            isEditing: ModeContext.isEditing,
            currentNoteId: null
        });
        return;
    }

	Logger.logDebug('Move note down shortcut triggered', {
		noteId: ModeContext.currentNoteId
	}, Logger.LogCategory.EVENT);

	void CommandGate.run('keyboard.move_down', async () => {
		await moveNoteDown(noteId);
	});
}

function handleIndentNoteShortcut(event) {
    if (!event) {
        throw new Error('handleIndentNoteShortcut called without an event object');
    }

    event.preventDefault();
    event.stopPropagation();

    const noteId = ModeContext.currentNoteId;
    if (!noteId) {
        Logger.logNoop('Indent shortcut pressed but no note is selected', {
            isEditing: ModeContext.isEditing,
            currentNoteId: null
        });
        return;
    }

    Logger.logDebug('Indent note shortcut triggered', {
        noteId: ModeContext.currentNoteId
    }, Logger.LogCategory.EVENT);

	void CommandGate.run('keyboard.indent', async () => {
		await indentNote(noteId);
	});
}

function handleOutdentNoteShortcut(event) {
    if (!event) {
        throw new Error('handleOutdentNoteShortcut called without an event object');
    }

    event.preventDefault();
    event.stopPropagation();

    const noteId = ModeContext.currentNoteId;
    if (!noteId) {
        Logger.logNoop('Outdent shortcut pressed but no note is selected', {
            isEditing: ModeContext.isEditing,
            currentNoteId: null
        });
        return;
    }

    Logger.logDebug('Outdent note shortcut triggered', {
        noteId: ModeContext.currentNoteId
    }, Logger.LogCategory.EVENT);

	void CommandGate.run('keyboard.outdent', async () => {
		await outdentNote(noteId);
	});
}

function handleUndoShortcut(event) {
    if (!event) {
        throw new Error('handleUndoShortcut called without an event object');
    }

    // Right after a paste that added a format tag, undo also removes the tag; the
    // editor's own undo then removes the pasted text.
    undoDetectedFormatPasteTag();

    // Right after a dictated paste that added tags, undo also removes the tags.
    if (undoDictatedNotePasteTags(event)) {
        event.stopPropagation();
        return;
    }

    if (!shouldUseApplicationHistory({
        isEditing: ModeContext.isEditing,
        isDirty: ModeContext.isDirty,
        editSessionHasEdits: ModeContext.editSessionHasEdits,
    })) {
        Logger.logDebug('Undo shortcut left to the active note editor', {
            isEditing: ModeContext.isEditing,
            currentNoteId: ModeContext.currentNoteId,
            isDirty: ModeContext.isDirty,
            editSessionHasEdits: ModeContext.editSessionHasEdits
        }, Logger.LogCategory.EVENT);
        return;
    }

    Logger.logDebug('Undo shortcut triggered', {
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId
    }, Logger.LogCategory.EVENT);

    event.preventDefault();

    event.stopPropagation();

	void CommandGate.run('keyboard.undo', async () => {
		await actionUndo();
	});
}

function handleRedoShortcut(event) {
    if (!event) {
        throw new Error('handleRedoShortcut called without an event object');
    }

    if (!shouldUseApplicationHistory({
        isEditing: ModeContext.isEditing,
        isDirty: ModeContext.isDirty,
        editSessionHasEdits: ModeContext.editSessionHasEdits,
    })) {
        if (shouldExecuteEditorRedo({ isEditing: ModeContext.isEditing, key: event.key })) {
            event.preventDefault();
            event.stopPropagation();
            const didRedo = executeEditorRedo(document);
            Logger.logDebug('Redo shortcut executed in the active note editor', {
                currentNoteId: ModeContext.currentNoteId,
                didRedo,
            }, Logger.LogCategory.EVENT);
            return;
        }
        Logger.logDebug('Redo shortcut left to the active note editor', {
            isEditing: ModeContext.isEditing,
            currentNoteId: ModeContext.currentNoteId,
            isDirty: ModeContext.isDirty,
            editSessionHasEdits: ModeContext.editSessionHasEdits,
        }, Logger.LogCategory.EVENT);
        return;
    }

    Logger.logDebug('Redo shortcut triggered', {
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId
    }, Logger.LogCategory.EVENT);

    event.preventDefault();

    event.stopPropagation();

	void CommandGate.run('keyboard.redo', async () => {
		await actionRedo();
	});
}

async function handleCopyNoteShortcut(event) {
    if (!event) {
        throw new Error('handleCopyNoteShortcut called without an event object');
    }

    Logger.logDebug('Copy note shortcut triggered', {
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId
    }, Logger.LogCategory.EVENT);

    if (!ModeContext.isEditing) {
        Logger.logNoop('Copy shortcut pressed but not in editing mode', {
            isEditing: false
        });
        return;
    }

    const currentNoteId = ModeContext.currentNoteId;
    if (!currentNoteId) {
        Logger.logNoop('Copy shortcut pressed but no note is selected', {
            isEditing: true,
            currentNoteId: null
        });
        return;
    }

    const activeElement = document.activeElement;
    const activeElementIsTextInput = activeElement
        && (activeElement.tagName === 'INPUT' || activeElement.tagName === 'TEXTAREA');
    if (activeElementIsTextInput) {
        const selectionStart = activeElement.selectionStart;
        const selectionEnd = activeElement.selectionEnd;
        if (typeof selectionStart === 'number' && typeof selectionEnd === 'number' && selectionEnd > selectionStart) {
            markSystemClipboardAsTrusted();
            return;
        }
    }

    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && document.activeElement.isContentEditable) {

        Logger.logDebug('Text selection detected, using system clipboard for text copy', {}, Logger.LogCategory.EVENT);

        // Set clipboard mode to system and allow default browser behavior
        markSystemClipboardAsTrusted();
        
        return; // Let browser handle text copy
    }

    // No text selected - do note copy
    event.preventDefault();

    const copyResultPromise = CommandGate.run('keyboard.copy_note', async () => {
        return await actionCopyNote();
    });
    const clipboardResult = await writeRenderedNotePromiseToSystemClipboard({
        renderedNotePromise: copyResultPromise,
        logger: Logger,
    });
    const copyResult = clipboardResult.renderedNote;
    if (copyResult === null) {
        return;
    }
    markNoteClipboardAsTrusted(copiedPlainText(copyResult));

    Logger.logDebug('Note copied to server clipboard', {
        noteId: ModeContext.currentNoteId
    }, Logger.LogCategory.EVENT);

    if (!copyResult?.html && !copyResult?.plain_text) {
        Logger.logDebug('Copy endpoint returned no rendered content', {}, Logger.LogCategory.EVENT);
        return;
    }

    if (!clipboardResult.didWrite) {
        Logger.logDebug('Unable to write rendered note content to system clipboard', {}, Logger.LogCategory.EVENT);
    }
}

function insertPlainTextAtCurrentSelection(text) {
    if (typeof text !== 'string') {
        throw new Error('insertPlainTextAtCurrentSelection requires text string');
    }

    const inserted = document.execCommand('insertText', false, text);
    if (inserted) {
        return;
    }

    const selection = window.getSelection();
    if (!selection) {
        throw new Error('Selection API unavailable while inserting text');
    }
    if (selection.rangeCount === 0) {
        throw new Error('Selection range missing while inserting text');
    }

    const range = selection.getRangeAt(0);
    range.deleteContents();
    const textNode = document.createTextNode(text);
    range.insertNode(textNode);
    range.setStartAfter(textNode);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
}

// ⌘R makes nothing (a reference is made by typing `[[`), and it is not the
// browser's reload either: a press from habit leaves MetaList as it is.
function handleRetiredReferenceShortcut(event) {
    event.preventDefault();
    event.stopPropagation();
}

async function handleSplitNoteShortcut(event) {
    if (!event) {
        throw new Error('handleSplitNoteShortcut called without an event object');
    }

    if (!ModeContext.isEditing) {
        return;
    }

    const currentNoteId = ModeContext.currentNoteId;
    if (typeof currentNoteId !== 'string' || currentNoteId.length === 0) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();

    await CommandGate.run('keyboard.split_note', async () => {
        await splitCurrentNoteFromSelection();
    });
}

async function handleUnformatNoteShortcut(event) {
    if (!event) {
        throw new Error('handleUnformatNoteShortcut called without an event object');
    }

    if (!ModeContext.isEditing) {
        return;
    }

    const currentNoteId = ModeContext.currentNoteId;
    if (typeof currentNoteId !== 'string' || currentNoteId.length === 0) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();

    await CommandGate.run('keyboard.unformat_note', async () => {
        await unformatCurrentNoteContent(null);
    });
}

async function handleCutNoteShortcut(event) {
    if (!event) {
        throw new Error('handleCutNoteShortcut called without an event object');
    }

    Logger.logDebug('Cut note shortcut triggered', {
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
    }, Logger.LogCategory.EVENT);

    if (!ModeContext.isEditing) {
        return;
    }

    const currentNoteId = ModeContext.currentNoteId;
    if (!currentNoteId) {
        return;
    }

    const activeElement = document.activeElement;
    const isTextInput = activeElement
        && (activeElement.tagName === 'INPUT' || activeElement.tagName === 'TEXTAREA');
    if (isTextInput) {
        const selectionStart = activeElement.selectionStart;
        const selectionEnd = activeElement.selectionEnd;
        if (typeof selectionStart === 'number' && typeof selectionEnd === 'number' && selectionEnd > selectionStart) {
            markSystemClipboardAsTrusted();
            return;
        }
    }

    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && document.activeElement && document.activeElement.isContentEditable) {
        markSystemClipboardAsTrusted();
        return;
    }

    if (!ModeContext.isConnected) {
        Logger.logNoop('Cut note shortcut ignored while disconnected from server', {
            isConnected: false,
        });
        return;
    }

    event.preventDefault();
    event.stopPropagation();

    // A floating window's own note is not cut out of its window (the maintainer, 2026-11-22).
    if (isEditedWindowsOwnNote(currentNoteId)) {
        return;
    }

    // Other notes referencing it: asked first; the dialog leaves edit mode.
    const decision = await confirmRemovingReferencedNote(currentNoteId, 'cut');
    if (decision === null || decision === 'cancelled') {
        return;
    }
    let cutPlainText = '';
    const cutResult = await CommandGate.run('keyboard.cut_note', async () => {
        const copyResult = await actionCopyNoteById(currentNoteId);
        cutPlainText = copiedPlainText(copyResult);
        const renderedHtml = copyResult?.html;
        const renderedPlainText = copyResult?.plain_text;

        if (renderedHtml || renderedPlainText) {
            await writeRenderedNoteToSystemClipboard({
                renderedHtml,
                renderedPlainText,
                logger: Logger,
            });
        }

        if (decision === 'unreferenced') {
            await deleteNote(currentNoteId);
        } else {
            await deleteNoteOutsideEdit(currentNoteId);
        }
    });
    if (cutResult === null) {
        return;
    }
    markNoteClipboardAsTrusted(cutPlainText);
}


function handleHelpModalShortcut(event) {
    if (!event) {
        throw new Error('handleHelpModalShortcut called without an event object');
    }

    if (ModeContext.isEditing || ModeContext.isSearching || ModeContext.isLoading) {
        Logger.logNoop('Help modal shortcut ignored: not in idle state', {
            isEditing: ModeContext.isEditing,
            isSearching: ModeContext.isSearching,
            isLoading: ModeContext.isLoading
        });
        return;
    }

    if (ModeContext.modalStack && ModeContext.modalStack.length > 0) {
        Logger.logNoop('Help modal shortcut ignored: another modal already open', {
            stackDepth: ModeContext.modalStack.length
        });
        return;
    }

    event.preventDefault();
    event.stopPropagation();

    helpModal.open();
    Logger.logDebug('Help modal opened via keyboard shortcut', {}, Logger.LogCategory.EVENT);
}

function isImageFile(candidate) {
    if (!(candidate instanceof File)) {
        return false;
    }
    return typeof candidate.type === 'string' && candidate.type.toLowerCase().startsWith('image/');
}

function getFilesFromTransfer(transferData) {
    if (!transferData) {
        throw new Error('getFilesFromTransfer expects transferData');
    }

    const foundFiles = [];
    const seenKeys = new Set();

    const addFileCandidate = (candidate) => {
        if (!(candidate instanceof File)) {
            return;
        }
        const dedupeKey = `${candidate.name}|${candidate.size}|${candidate.type}|${candidate.lastModified}`;
        if (seenKeys.has(dedupeKey)) {
            return;
        }
        seenKeys.add(dedupeKey);
        foundFiles.push(candidate);
    };

    if (transferData.items && transferData.items.length > 0) {
        let i = 0;
        while (i < transferData.items.length) {
            const item = transferData.items[i];
            if (item && item.kind === 'file') {
                const file = item.getAsFile();
                addFileCandidate(file);
            }
            i += 1;
        }
    }

    if (transferData.files && transferData.files.length > 0) {
        let i = 0;
        while (i < transferData.files.length) {
            const file = transferData.files[i];
            addFileCandidate(file);
            i += 1;
        }
    }

    return foundFiles;
}

function getImageFilesFromTransfer(transferData) {
    const foundFiles = getFilesFromTransfer(transferData).filter((file) => isImageFile(file));
    if (foundFiles.length === 0) {
        return foundFiles;
    }

    foundFiles.sort((left, right) => right.size - left.size);
    return [foundFiles[0]];
}

function transferHasFiles(transferData) {
    if (!transferData) {
        return false;
    }

    if (transferData.items && transferData.items.length > 0) {
        let i = 0;
        while (i < transferData.items.length) {
            const item = transferData.items[i];
            if (item && item.kind === 'file') {
                return true;
            }
            i += 1;
        }
    }

    if (transferData.files && transferData.files.length > 0) {
        return true;
    }

    return false;
}

function formatKiB(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) {
        throw new Error(`formatKiB invalid bytes: ${bytes}`);
    }
    return `${(bytes / KIB).toFixed(1)} KiB`;
}

function formatMiB(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) {
        throw new Error(`formatMiB invalid bytes: ${bytes}`);
    }
    return `${(bytes / MIB).toFixed(1)} MiB`;
}

function showImageTooLargeForEmbedError(fileName) {
    const targetBytes = getEmbedTargetImageBytes();
    const maxBytes = getMaxPasteDataImageBytes();
    const label = typeof fileName === 'string' && fileName.length > 0
        ? fileName
        : 'clipboard image';
    ErrorHandler.showErrorBanner(
        `Could not shrink ${label} enough. Target ${formatKiB(targetBytes)}, hard max ${formatMiB(maxBytes)}.`,
        'error',
        IMAGE_SHRINK_FAILURE_BANNER_SECONDS * MS_PER_SECOND,
        { closable: true },
    );
}

function buildEmbeddedImageHtmlFromDataUrls(dataUrls) {
    if (!Array.isArray(dataUrls)) {
        throw new Error('buildEmbeddedImageHtmlFromDataUrls expects array');
    }
    if (dataUrls.length === 0) {
        return '';
    }

    let html = '';
    let i = 0;
    while (i < dataUrls.length) {
        const dataUrl = dataUrls[i];
        if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
            throw new Error(`Invalid data URL at index ${i}`);
        }

        const imageIndex = i + 1;
        html += `<img src="${dataUrl}" alt="pasted-image-${imageIndex}" style="max-width: 100%; width: auto; height: auto;" />`;
        if (imageIndex < dataUrls.length) {
            html += '<br />';
        }
        i += 1;
    }
    return html;
}

function clipboardHasFileUriReference(clipboardData) {
    if (!clipboardData || typeof clipboardData.getData !== 'function') {
        return false;
    }

    const uriList = clipboardData.getData('text/uri-list');
    if (typeof uriList !== 'string' || uriList.length === 0) {
        return false;
    }

    const lines = uriList.split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
        const line = lines[i].trim();
        if (line.length > 0 && !line.startsWith('#') && line.toLowerCase().startsWith('file://')) {
            return true;
        }
        i += 1;
    }
    return false;
}

function contentElementHasRenderableMedia(contentElement) {
    if (!(contentElement instanceof HTMLElement)) {
        throw new Error('contentElementHasRenderableMedia requires contentElement');
    }

    return Boolean(
        contentElement.querySelector('img,video,audio,iframe,svg,math,canvas,input,textarea,button,table,hr'),
    );
}

function isCurrentEditingNoteEmptyForPasswordAutoTag() {
    if (!ModeContext.isEditing || typeof ModeContext.currentNoteId !== 'string' || ModeContext.currentNoteId.length === 0) {
        return false;
    }

    const noteElement = DOMUtils.getNoteById(ModeContext.currentNoteId);
    const contentElement = DOMUtils.getNoteContent(noteElement);
    if (!(contentElement instanceof HTMLElement)) {
        throw new Error('Current editing note content missing');
    }

    if (contentElementHasRenderableMedia(contentElement)) {
        return false;
    }

    const renderedText = typeof contentElement.textContent === 'string'
        ? contentElement.textContent.replace(/\u00A0/g, ' ').trim()
        : '';
    return renderedText.length === 0;
}

function maybeApplyPasswordTagForClipboardPaste(clipboardPlainText) {
    if (typeof clipboardPlainText !== 'string') {
        throw new Error('maybeApplyPasswordTagForClipboardPaste requires clipboardPlainText string');
    }
    if (!ModeContext.isEditing || typeof ModeContext.currentNoteId !== 'string' || ModeContext.currentNoteId.length === 0) {
        return false;
    }

    const noteElement = DOMUtils.getNoteById(ModeContext.currentNoteId);
    const existingTags = getTagBarValue(noteElement);
    const shouldAutoTag = shouldAutoTagGeneratedPasswordPaste({
        clipboardPlainText,
        existingTags,
        noteIsEmpty: isCurrentEditingNoteEmptyForPasswordAutoTag(),
    });
    if (!shouldAutoTag) {
        return false;
    }

    const nextTags = addPasswordTag(existingTags);
    if (nextTags === existingTags) {
        return false;
    }

    setTagBarValue(noteElement, nextTags);
    return true;
}

function undoDetectedFormatPasteTag() {
    if (!ModeContext.isEditing || typeof ModeContext.currentNoteId !== 'string') {
        return;
    }
    const noteElement = DOMUtils.getNoteById(ModeContext.currentNoteId);
    const contentElement = DOMUtils.getNoteContent(noteElement);
    if (!(document.activeElement instanceof Node) || !contentElement.contains(document.activeElement)) {
        return;
    }
    const tagsBefore = takeDetectedPasteUndo({
        noteId: ModeContext.currentNoteId,
        tags: getTagBarValue(noteElement),
        content: DOMUtils.getNoteContentHTML(noteElement),
    });
    if (tagsBefore !== null) {
        setTagBarValue(noteElement, tagsBefore);
    }
}

function textBeforeSelection(contentElement) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
        throw new Error('Selection range missing while pasting');
    }
    const range = selection.getRangeAt(0);
    const before = document.createRange();
    before.setStart(contentElement, 0);
    before.setEnd(range.startContainer, range.startOffset);
    return before.toString();
}

// Empty apart from what the paste replaces: an empty note, or all of its text selected.
function isNoteOtherwiseEmptyForPaste(contentElement) {
    if (isCurrentEditingNoteEmptyForPasswordAutoTag()) {
        return true;
    }
    if (contentElementHasRenderableMedia(contentElement)) {
        return false;
    }
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
        return false;
    }
    const noteText = contentElement.textContent.replace(/\u00A0/g, ' ').trim();
    return noteText.length > 0 && selection.toString().replace(/\u00A0/g, ' ').trim() === noteText;
}

// Pasted text in an unambiguous format (JSON, a chess FEN, a diff, Mermaid,
// LaTeX) tags the note for it as it is pasted: the plain tag into an otherwise
// empty note, ((...)) and ((tag)) into a note with content
// (paste-format-detection-service.js). Returns whether it handled the paste.
// The editor merges consecutive typing into one undo step, and inserted text
// counts as typing; setting the selection again ends that step, so ⌘Z undoes the
// paste alone, as it does a normal paste.
function startSeparateUndoStep() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
        throw new Error('Selection range missing while pasting');
    }
    const range = selection.getRangeAt(0).cloneRange();
    selection.removeAllRanges();
    selection.addRange(range);
}

function handleFormatDetectingPaste(event, plainText) {
    const noteElement = DOMUtils.getNoteById(ModeContext.currentNoteId);
    const contentElement = DOMUtils.getNoteContent(noteElement);
    if (!(document.activeElement instanceof Node) || !contentElement.contains(document.activeElement)) {
        return false;
    }
    const detected = detectClipboardFormat({
        plainText,
        html: event.clipboardData.getData('text/html'),
        vscodeEditorData: event.clipboardData.getData('vscode-editor-data'),
    });
    if (detected === null) {
        return false;
    }
    const tagsBefore = getTagBarValue(noteElement);
    const plan = planFormatPaste({
        detected,
        tags: tagsBefore,
        noteIsEmpty: isNoteOtherwiseEmptyForPaste(contentElement),
        textBeforeCaret: textBeforeSelection(contentElement),
    });
    if (plan === null) {
        return false;
    }
    event.preventDefault();
    setTagBarValue(noteElement, plan.nextTags);
    startSeparateUndoStep();
    insertPlainTextAtCurrentSelection(plan.insertText);
    markCurrentNoteDirtyFromPaste('Content marked as dirty due to a format-detected paste');
    rememberDetectedPaste({
        noteId: ModeContext.currentNoteId,
        tagsBefore,
        tagsAfter: getTagBarValue(noteElement),
        contentAfter: DOMUtils.getNoteContentHTML(noteElement),
    });
    Logger.logDebug('Paste tagged by detected format', { tag: detected.tag }, Logger.LogCategory.EVENT);
    return true;
}

// Pasted text whose format is likely but not certain (CSV-like, Markdown-like,
// code in an unnamed language) is pasted as plain text, and a card offers the
// format: "Apply as Markdown" or a few languages, and "Skip"
// (paste-format-guess-service.js, paste-format-offer-service.js). Returns
// whether it handled the paste.
function handleFormatGuessingPaste(event, plainText) {
    const noteElement = DOMUtils.getNoteById(ModeContext.currentNoteId);
    const contentElement = DOMUtils.getNoteContent(noteElement);
    if (!(document.activeElement instanceof Node) || !contentElement.contains(document.activeElement)) {
        return false;
    }
    if (!isPlainClipboardHtml(event.clipboardData.getData('text/html'))) {
        return false;
    }
    const guess = guessPastedFormat(plainText);
    if (guess === null) {
        return false;
    }
    const text = normalizePastedText(plainText);
    const record = {
        noteId: ModeContext.currentNoteId,
        tagsBefore: getTagBarValue(noteElement),
        noteWasEmpty: isNoteOtherwiseEmptyForPaste(contentElement),
        textBeforeCaret: textBeforeSelection(contentElement),
        pastedText: text,
        isFormatted: false,
    };
    // Offered only where applying could happen: no format yet, not inside a wrapped region.
    if (planGuessedFormat(record, guess.options[0].tag) === null) {
        return false;
    }
    event.preventDefault();
    startSeparateUndoStep();
    insertPlainTextAtCurrentSelection(text);
    markCurrentNoteDirtyFromPaste('Content marked as dirty due to a paste with a guessed format');
    offerGuessedFormat({ record, guess });
    return true;
}

// The card for a paste just inserted as plain text (record: the note and what was pasted).
function offerGuessedFormat({ record, guess }) {
    const noteElement = DOMUtils.getNoteById(record.noteId);
    const pasted = Object.freeze({ ...record, contentAfter: DOMUtils.getNoteContentHTML(noteElement) });
    offerPasteFormat({
        noteId: pasted.noteId,
        contentElement: DOMUtils.getNoteContent(noteElement),
        kind: guess.kind,
        options: guess.options,
        pastedText: pasted.pastedText,
        onApply: (tag) => applyGuessedFormat(pasted, tag),
    });
    Logger.logDebug('Paste format offered', { kind: guess.kind, tags: guess.options.map((option) => option.tag) },
        Logger.LogCategory.EVENT);
}

// A new note made by pasting text that only looks like a format: the text goes
// in as plain text; the card is offered once the note is saved. Returns what to
// offer, or null to paste as usual.
function insertFormatGuessedPasteIntoNewNote(clipboardData) {
    if (!isPlainClipboardHtml(clipboardData.getData('text/html'))) {
        return null;
    }
    const plainText = clipboardData.getData('text/plain');
    const guess = guessPastedFormat(plainText);
    if (guess === null) {
        return null;
    }
    const noteElement = DOMUtils.getNoteById(ModeContext.currentNoteId);
    const record = {
        noteId: ModeContext.currentNoteId,
        tagsBefore: getTagBarValue(noteElement),
        noteWasEmpty: true,
        textBeforeCaret: '',
        pastedText: normalizePastedText(plainText),
        isFormatted: false,
    };
    if (planGuessedFormat(record, guess.options[0].tag) === null) {
        return null;
    }
    insertPlainTextAtCurrentSelection(record.pastedText);
    return { record, guess };
}

// A paste with formatting goes in with it; when its text without the formatting
// is a format, the card offers that format once the paste is in
// (formatted-paste-format-service.js). Checked before the paste goes in, from
// the place it goes to. Returns what to offer, or null.
function planFormattedPasteOffer({ html, plainText, noteWasEmpty, textBeforeCaret }) {
    if (html === '' || isPlainClipboardHtml(html)) {
        return null;
    }
    const offer = checkFormattedPaste({ visibleText: visibleTextOfHtml(html), plainText });
    if (offer === null) {
        return null;
    }
    const record = {
        noteId: ModeContext.currentNoteId,
        tagsBefore: getTagBarValue(DOMUtils.getNoteById(ModeContext.currentNoteId)),
        noteWasEmpty,
        textBeforeCaret,
        pastedText: offer.text,
        isFormatted: true,
    };
    if (planGuessedFormat(record, offer.options[0].tag) === null) {
        return null;
    }
    return { record, guess: { kind: offer.kind, options: offer.options } };
}

// The formatted paste about to go into the edited note, if it is checked there.
function planFormattedInlinePasteOffer(html, plainText) {
    const contentElement = DOMUtils.getNoteContent(DOMUtils.getNoteById(ModeContext.currentNoteId));
    if (!(document.activeElement instanceof Node) || !contentElement.contains(document.activeElement)) {
        return null;
    }
    return planFormattedPasteOffer({
        html,
        plainText,
        noteWasEmpty: isNoteOtherwiseEmptyForPaste(contentElement),
        textBeforeCaret: textBeforeSelection(contentElement),
    });
}

function planGuessedFormat(record, tag) {
    return planFormatPaste({
        detected: { tag, text: record.pastedText },
        tags: record.tagsBefore,
        noteIsEmpty: record.noteWasEmpty,
        textBeforeCaret: record.textBeforeCaret,
    });
}

// Apply the chosen format, as a detected format is applied at the paste: the
// plain tag in an otherwise empty note; in a note with other text the paste is
// replaced by the wrapped text (the editor's own undo takes the paste back out,
// with its selection, before the wrapped text goes in). Nothing happens when
// the note changed since the paste. ⌘Z right after removes it with the paste.
function applyGuessedFormat(pasted, tag) {
    if (!ModeContext.isEditingNote(pasted.noteId)) {
        return;
    }
    const noteElement = DOMUtils.getNoteById(pasted.noteId);
    if (DOMUtils.getNoteContentHTML(noteElement) !== pasted.contentAfter || getTagBarValue(noteElement) !== pasted.tagsBefore) {
        return;
    }
    const plan = planGuessedFormat(pasted, tag);
    if (plan === null) {
        throw new Error(`A guessed format ${tag} was offered where it cannot apply`);
    }
    if (pasted.isFormatted && pasted.noteWasEmpty) {
        // The note holds only the formatted paste: its text replaces it.
        const range = document.createRange();
        range.selectNodeContents(DOMUtils.getNoteContent(noteElement));
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        insertPlainTextAtCurrentSelection(plan.insertText);
    } else if (!pasted.noteWasEmpty) {
        document.execCommand('undo');
        startSeparateUndoStep();
        insertPlainTextAtCurrentSelection(plan.insertText);
    }
    setTagBarValue(noteElement, plan.nextTags);
    markCurrentNoteDirtyFromPaste('Content marked as dirty due to an applied paste format');
    rememberDetectedPaste({
        noteId: pasted.noteId,
        tagsBefore: pasted.tagsBefore,
        tagsAfter: getTagBarValue(noteElement),
        contentAfter: DOMUtils.getNoteContentHTML(noteElement),
    });
    Logger.logDebug('Paste format applied', { tag }, Logger.LogCategory.EVENT);
}

function buildClipboardPasteEventSnapshot(html, plainText, vscodeEditorData) {
    if (typeof html !== 'string') {
        throw new Error('buildClipboardPasteEventSnapshot expects html string');
    }
    if (typeof plainText !== 'string') {
        throw new Error('buildClipboardPasteEventSnapshot expects plainText string');
    }
    if (typeof vscodeEditorData !== 'string') {
        throw new Error('buildClipboardPasteEventSnapshot expects vscodeEditorData string');
    }

    return {
        clipboardData: {
            getData(format) {
                if (format === 'text/html') {
                    return html;
                }
                if (format === 'text/plain') {
                    return plainText;
                }
                if (format === 'vscode-editor-data') {
                    return vscodeEditorData;
                }
                return '';
            },
        },
    };
}

function getSelectionRangeSnapshot() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
        return null;
    }

    const range = selection.getRangeAt(0);
    const activeEditable = getActiveEditable();
    if (activeEditable instanceof HTMLElement && !activeEditable.contains(range.startContainer)) {
        return null;
    }
    return range.cloneRange();
}

function restoreSelectionRangeSnapshot(selectionRange) {
    if (selectionRange === null) {
        return;
    }
    if (!(selectionRange instanceof Range)) {
        throw new Error('restoreSelectionRangeSnapshot expects Range or null');
    }

    const selection = window.getSelection();
    if (!selection) {
        throw new Error('Selection API unavailable while restoring selection range');
    }

    selection.removeAllRanges();
    selection.addRange(selectionRange.cloneRange());
    captureSelectionSnapshot();
}

async function resolveImageFileHandlingMode(imageFiles, source, options) {
    if (!Array.isArray(imageFiles) || imageFiles.length === 0) {
        throw new Error('resolveImageFileHandlingMode expects non-empty imageFiles');
    }
    if (source !== 'paste' && source !== 'drop') {
        throw new Error(`resolveImageFileHandlingMode invalid source: ${source}`);
    }
    if (typeof options === 'undefined') {
        options = {};
    }
    if (options === null || typeof options !== 'object') {
        throw new Error('resolveImageFileHandlingMode options must be object');
    }

    if (source === 'paste') {
        let shouldPrompt = options.forcePrompt === true;
        if (!shouldPrompt) {
            shouldPrompt = imageFiles.length > 1;
        }
        if (!shouldPrompt) {
            shouldPrompt = imageFiles.some((file) => typeof file.name === 'string' && file.name.trim().length > 0);
        }
        if (!shouldPrompt) {
            return 'embed';
        }
    }

    return await promptForImageFileInsertMode({
        imageCount: imageFiles.length,
        source,
    });
}

async function attachFilesAsReferenceTokens(files, options) {
    if (!Array.isArray(files) || files.length === 0) {
        return false;
    }
    if (options === null || typeof options !== 'object') {
        throw new Error('attachFilesAsReferenceTokens requires options object');
    }

    const createTopNote = options.createTopNote === true;
    if (!('selectionRange' in options)) {
        throw new Error('selectionRange is required (null when there is none)');
    }
    const selectionRange = options.selectionRange;
    if (selectionRange !== null && !(selectionRange instanceof Range)) {
        throw new Error('attachFilesAsReferenceTokens selectionRange must be Range or null');
    }
    // Before any upload: the new top note may not be allowed in this sort order.
    if (createTopNote && blockRootNoteCreation('top', 'attachFilesNewTopNote')) {
        return false;
    }

    let currentTargetNoteId = createTopNote ? null : ModeContext.currentNoteId;
    let createdTopNote = false;
    let insertedAnything = false;
    let shouldRestoreSelection = selectionRange instanceof Range && !createTopNote;

    let i = 0;
    while (i < files.length) {
        const file = files[i];
        if (!(file instanceof File)) {
            throw new Error(`attachFilesAsReferenceTokens file at index ${i} is not a File`);
        }

        if (shouldRestoreSelection) {
            restoreSelectionRangeSnapshot(selectionRange);
            shouldRestoreSelection = false;
        }

        await attachPickedFileToCurrentNote(file, currentTargetNoteId, {
            createAtTop: createTopNote && !createdTopNote && currentTargetNoteId === null,
        });
        insertedAnything = true;
        currentTargetNoteId = ModeContext.currentNoteId;
        if (createTopNote) {
            createdTopNote = true;
        }
        i += 1;
    }

    return insertedAnything;
}

// While a note is being edited, every dropped file goes into it, wherever on the page it is let
// go: another note, the gap between notes, the folder tree (the maintainer, 2026-11-19; a .md let
// go a few pixels outside a child note, on its parent, went through Import to the top level).
function resolveEditingDropTarget(event) {
    if (!event) {
        throw new Error('resolveEditingDropTarget expects event');
    }
    if (!ModeContext.isEditing || !ModeContext.currentNoteId) {
        return null;
    }
    const noteElement = findNoteElement(ModeContext.currentNoteId);
    if (!(noteElement instanceof HTMLElement)) {
        return null;
    }
    const noteContent = [...noteElement.querySelectorAll('.note-content')]
        .find((content) => content.closest('.note') === noteElement);
    if (!(noteContent instanceof HTMLElement) || noteContent.getAttribute('contenteditable') !== 'true') {
        return null;
    }

    return noteContent;
}

function getCurrentEditableDropTarget() {
    const activeEditable = getActiveEditable();
    if (activeEditable instanceof HTMLElement) {
        return activeEditable;
    }

    const currentNoteId = ModeContext.currentNoteId;
    if (typeof currentNoteId !== 'string' || currentNoteId.length === 0) {
        throw new Error('Current editable drop target requires current note id');
    }

    const noteElement = findNoteElement(currentNoteId);
    if (!(noteElement instanceof HTMLElement)) {
        throw new Error(`Could not find current note element for drop target: ${currentNoteId}`);
    }

    const noteContent = noteElement.querySelector('.note-content');
    if (!(noteContent instanceof HTMLElement)) {
        throw new Error(`Current note is missing editable content: ${currentNoteId}`);
    }
    if (noteContent.getAttribute('contenteditable') !== 'true') {
        throw new Error(`Current note is not editable for drop target: ${currentNoteId}`);
    }

    return noteContent;
}

function focusDropTargetForInsertion(target, event) {
    if (!(target instanceof HTMLElement)) {
        throw new Error('focusDropTargetForInsertion requires HTMLElement target');
    }

    // Let go outside the note's text: the caret stays where it was in the note; with none there,
    // the end.
    const caretBefore = caretRangeInside(target);
    target.focus();
    const positioned = placeCaretAtDropPoint(target, event);
    if (!positioned) {
        if (caretBefore === null) {
            placeCaretAtEnd(target);
        } else {
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(caretBefore);
        }
    }
    captureSelectionSnapshot();
}

function caretRangeInside(element) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) return null;
    return range.cloneRange();
}

function focusCurrentEditableAtEnd() {
    const target = getCurrentEditableDropTarget();
    target.focus();
    placeCaretAtEnd(target);
    captureSelectionSnapshot();
    return target;
}

function placeCaretAtEnd(element) {
    if (!(element instanceof HTMLElement)) {
        throw new Error('placeCaretAtEnd expects HTMLElement');
    }

    const selection = window.getSelection();
    if (!selection) {
        throw new Error('Selection API unavailable while placing caret');
    }

    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
}

function placeCaretAtDropPoint(noteContent, event) {
    if (!(noteContent instanceof HTMLElement)) {
        throw new Error('placeCaretAtDropPoint expects HTMLElement noteContent');
    }
    if (!event) {
        throw new Error('placeCaretAtDropPoint expects event');
    }
    if (typeof event.clientX !== 'number' || typeof event.clientY !== 'number') {
        return false;
    }

    let range = null;
    if (typeof document.caretRangeFromPoint === 'function') {
        range = document.caretRangeFromPoint(event.clientX, event.clientY);
    } else if (typeof document.caretPositionFromPoint === 'function') {
        const position = document.caretPositionFromPoint(event.clientX, event.clientY);
        if (position && position.offsetNode) {
            const candidateRange = document.createRange();
            candidateRange.setStart(position.offsetNode, position.offset);
            candidateRange.collapse(true);
            range = candidateRange;
        }
    }

    if (!(range instanceof Range)) {
        return false;
    }
    if (!noteContent.contains(range.startContainer)) {
        return false;
    }

    const selection = window.getSelection();
    if (!selection) {
        throw new Error('Selection API unavailable while placing drop caret');
    }

    selection.removeAllRanges();
    selection.addRange(range);
    return true;
}

async function pasteClipboardImagesAsEmbeddedContent(files, selectionRange) {
    if (!Array.isArray(files) || files.length === 0) {
        return false;
    }

    let insertionSelectionRange = selectionRange;
    if (typeof insertionSelectionRange === 'undefined') {
        insertionSelectionRange = getSelectionRangeSnapshot();
    } else if (insertionSelectionRange !== null && !(insertionSelectionRange instanceof Range)) {
        throw new Error('pasteClipboardImagesAsEmbeddedContent selectionRange must be Range or null');
    }
    const dataUrls = [];

    let i = 0;
    while (i < files.length) {
        const file = files[i];
        if (!(file instanceof File)) {
            throw new Error(`Clipboard image at index ${i} is not a File`);
        }
        const maxClipboardBytes = getMaxClipboardImageBytes();
        if (file.size > maxClipboardBytes) {
            const maxMiB = (maxClipboardBytes / MIB).toFixed(1);
            ErrorHandler.showErrorBanner(
                `Image too large to process. Max allowed is ${maxMiB} MiB.`,
                'error',
                IMAGE_TOO_LARGE_BANNER_SECONDS * MS_PER_SECOND,
                { closable: true },
            );
            return false;
        }

        const dataUrl = await imageBlobToEmbeddedDataUrl(file);
        if (dataUrl === null) {
            showImageTooLargeForEmbedError(file.name);
            return false;
        }
        const embeddedPayloadBytes = estimateDataUrlPayloadBytes(dataUrl);
        if (embeddedPayloadBytes === null) {
            throw new Error('Embedded image data URL missing payload bytes');
        }
        Logger.logDebug('Clipboard image compressed for embed', {
            fileName: file.name,
            originalBytes: file.size,
            embeddedPayloadBytes,
            embedTargetBytes: getEmbedTargetImageBytes(),
            embedMaxBytes: getMaxPasteDataImageBytes(),
        }, Logger.LogCategory.EVENT);
        dataUrls.push(dataUrl);
        i += 1;
    }

    const html = buildEmbeddedImageHtmlFromDataUrls(dataUrls);
    if (html.length === 0) {
        return false;
    }

    const syntheticPasteEvent = buildClipboardPasteEventSnapshot(html, '', '');
    return await sanitizeAndInsertExternalPaste(syntheticPasteEvent, insertionSelectionRange);
}

async function embedDroppedImageFiles(imageFiles, selectionRange) {
    if (!Array.isArray(imageFiles) || imageFiles.length === 0) {
        return false;
    }

    const inserted = await pasteClipboardImagesAsEmbeddedContent(imageFiles, selectionRange);
    Logger.logDebug('Dropped image file handled', {
        imageCount: imageFiles.length,
        inserted,
        selectedImageBytes: imageFiles[0] ? imageFiles[0].size : null,
    }, Logger.LogCategory.EVENT);

    if (inserted) {
        captureSelectionSnapshot();
        if (!ModeContext.isDirty) {
            ModeContext.setDirty(true);
            Logger.logDebug('Content marked as dirty due to dropped embedded image', {
                noteId: ModeContext.currentNoteId,
            }, Logger.LogCategory.STATE);
        }
    }

    return inserted;
}

async function handleClipboardImageFiles(imageFiles, options) {
    if (!Array.isArray(imageFiles) || imageFiles.length === 0) {
        return {
            inserted: false,
            imageHandlingMode: null,
            wasBlocked: false,
        };
    }
    if (typeof options === 'undefined') {
        options = {};
    }
    if (options === null || typeof options !== 'object') {
        throw new Error('handleClipboardImageFiles options must be object');
    }

    const createTopNote = options.createTopNote === true;
    if (!('selectionRange' in options)) {
        throw new Error('handleClipboardImageFiles requires selectionRange (null when there is none)');
    }
    const selectionRange = options.selectionRange;
    if (selectionRange !== null && !(selectionRange instanceof Range)) {
        throw new Error('handleClipboardImageFiles selectionRange must be Range or null');
    }
    if (createTopNote && selectionRange !== null) {
        throw new Error('handleClipboardImageFiles cannot use selectionRange when creating a top note');
    }
    if (createTopNote && blockRootNoteCreation('top', 'pasteImagesNewTopNote')) {
        return {
            inserted: false,
            imageHandlingMode: null,
            wasBlocked: false,
        };
    }
    const imageHandlingMode = await resolveImageFileHandlingMode(imageFiles, 'paste', {
        forcePrompt: options.forcePrompt === true,
    });
    if (imageHandlingMode === null) {
        return {
            inserted: false,
            imageHandlingMode: null,
            wasBlocked: false,
        };
    }
    if (imageHandlingMode === 'attach') {
        const result = await CommandGate.run('keyboard.pasteImageFiles.attach', async () => {
            const inserted = await attachFilesAsReferenceTokens(imageFiles, {
                createTopNote,
                selectionRange,
            });
            if (
                createTopNote
                && inserted
                && ModeContext.isDirty
                && typeof ModeContext.currentNoteId === 'string'
                && ModeContext.currentNoteId.length > 0
            ) {
                await actionSaveNote(ModeContext.currentNoteId);
            }
            return inserted;
        }, {
            timeoutMs: PASTE_AND_DROP_TIMEOUT_SECONDS * MS_PER_SECOND,
        });
        return {
            inserted: result === true,
            imageHandlingMode,
            wasBlocked: result === null,
        };
    }

    if (createTopNote) {
        const result = await CommandGate.run('keyboard.pasteImageFiles.embedNewTopNote', async () => {
            const newNoteId = requireCreatedNoteId(await createNoteAtTop(), 'pasteImagesNewTopNote');
            focusCurrentEditableAtEnd();
            const inserted = await pasteClipboardImagesAsEmbeddedContent(imageFiles, null);
            if (inserted && !ModeContext.isDirty) {
                ModeContext.setDirty(true);
            }
            if (inserted) {
                await actionSaveNote(newNoteId);
            }
            return inserted;
        }, {
            timeoutMs: PASTE_AND_DROP_TIMEOUT_SECONDS * MS_PER_SECOND,
        });
        return {
            inserted: result === true,
            imageHandlingMode,
            wasBlocked: result === null,
        };
    }

    return {
        inserted: await pasteClipboardImagesAsEmbeddedContent(imageFiles, selectionRange),
        imageHandlingMode,
        wasBlocked: false,
    };
}

async function processDroppedFiles(droppedFiles, options) {
    if (!Array.isArray(droppedFiles) || droppedFiles.length === 0) {
        return false;
    }
    if (options === null || typeof options !== 'object') {
        throw new Error('processDroppedFiles requires options object');
    }

    const createTopNote = options.createTopNote === true;
    const imageHandlingMode = options.imageHandlingMode;
    if (imageHandlingMode !== 'embed' && imageHandlingMode !== 'attach') {
        throw new Error(`processDroppedFiles invalid imageHandlingMode: ${imageHandlingMode}`);
    }
    if (!('selectionRange' in options)) {
        throw new Error('selectionRange is required (null when there is none)');
    }
    const selectionRange = options.selectionRange;
    if (selectionRange !== null && !(selectionRange instanceof Range)) {
        throw new Error('processDroppedFiles selectionRange must be Range or null');
    }
    // Before any upload: the new top note may not be allowed in this sort order.
    if (createTopNote && blockRootNoteCreation('top', 'dropFilesNewTopNote')) {
        return false;
    }
    let currentTargetNoteId = createTopNote ? null : ModeContext.currentNoteId;
    let createdTopNote = false;
    let insertedAnything = false;
    let sawAttachedFile = false;
    let pendingSelectionRange = selectionRange;

    let i = 0;
    while (i < droppedFiles.length) {
        const file = droppedFiles[i];
        if (!(file instanceof File)) {
            throw new Error(`Dropped file at index ${i} is not a File`);
        }

        if (isImageFile(file)) {
            if (imageHandlingMode === 'attach') {
                if (pendingSelectionRange instanceof Range) {
                    restoreSelectionRangeSnapshot(pendingSelectionRange);
                    pendingSelectionRange = null;
                }
                sawAttachedFile = true;
                await attachPickedFileToCurrentNote(file, currentTargetNoteId, {
                    createAtTop: createTopNote && !createdTopNote && currentTargetNoteId === null,
                });
                insertedAnything = true;
                currentTargetNoteId = ModeContext.currentNoteId;
                if (createTopNote) {
                    createdTopNote = true;
                }
            } else {
                if (createTopNote && !createdTopNote && currentTargetNoteId === null) {
                    requireCreatedNoteId(await createNoteAtTop(), 'dropFilesNewTopNote');
                    focusCurrentEditableAtEnd();
                    currentTargetNoteId = ModeContext.currentNoteId;
                    createdTopNote = true;
                }

                const inserted = await embedDroppedImageFiles([file], pendingSelectionRange);
                if (inserted) {
                    insertedAnything = true;
                }
                pendingSelectionRange = null;
                currentTargetNoteId = ModeContext.currentNoteId;
            }
        } else {
            if (pendingSelectionRange instanceof Range) {
                restoreSelectionRangeSnapshot(pendingSelectionRange);
                pendingSelectionRange = null;
            }
            sawAttachedFile = true;
            await attachPickedFileToCurrentNote(file, currentTargetNoteId, {
                createAtTop: createTopNote && !createdTopNote && currentTargetNoteId === null,
            });
            insertedAnything = true;
            currentTargetNoteId = ModeContext.currentNoteId;
            if (createTopNote) {
                createdTopNote = true;
            }
        }

        i += 1;
    }

    let shouldSaveAfterDrop = false;
    if (createTopNote) {
        shouldSaveAfterDrop = true;
    }
    if (sawAttachedFile) {
        shouldSaveAfterDrop = true;
    }
    if (
        shouldSaveAfterDrop
        && ModeContext.isDirty
        && typeof ModeContext.currentNoteId === 'string'
        && ModeContext.currentNoteId.length > 0
    ) {
        await actionSaveNote(ModeContext.currentNoteId);
    }
    // A dropped file's text is read next, beside the user's work: shown as it goes.
    if (sawAttachedFile) void checkBackgroundWork();

    return insertedAnything;
}

function handleDragOverEvent(event) {
    if (!event || !event.dataTransfer) {
        return;
    }

    if (!transferHasFiles(event.dataTransfer)) {
        // A link dragged from a browser (docs/ui/paste-sanitization.md).
        if (!takesLinkDragAt(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = linkDropEffect(event.dataTransfer.effectAllowed);
        return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
}

function handleDropEvent(event) {
    if (!event || !event.dataTransfer) {
        return;
    }

    if (!transferHasFiles(event.dataTransfer)) {
        dropLinks(event);
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    // A read-only vault takes no files: the drop is answered by its card (read-only-vault.js).
    if (isVaultReadOnly()) {
        ReadOnlyVault.show();
        return;
    }

    // A folder is handed over as a file the browser can't read (uploading it failed with
    // "NetworkError when attempting to fetch resource", 2026-11-02): looked at before anything
    // is uploaded.
    const folderUnderDrop = virtualFolderAt(event.target);
    const dropped = describeDroppedItems(event.dataTransfer);
    const droppedFiles = getFilesFromTransfer(event.dataTransfer);
    const { action, goesIntoTreeFolder } = decideFileDrop({
        hasFolders: dropped.folderCount > 0,
        isLoneItem: dropped.itemCount === LONE_FILE,
        isOnTreeFolder: folderUnderDrop !== null,
        hasEditingTarget: resolveEditingDropTarget(event) !== null,
        hasFiles: droppedFiles.length > 0,
        hasCompressibleImage: droppedFiles.some((file) => COMPRESSIBLE_IMAGE_RE.test(file.name)),
        hasTextFile: droppedFiles.some(isDroppedTextFile),
        isLoneWebPage: droppedFiles.length === LONE_FILE && hasWebPageName(droppedFiles[0]),
    });
    let intoFolder = null;
    if (goesIntoTreeFolder) intoFolder = folderUnderDrop;
    fileDropSteps()[action]({ event, droppedFiles, intoFolder });
}

// A link dragged from a browser, the same one or another (docs/ui/paste-sanitization.md, "A link
// dropped from a browser"). While a note is being edited its address goes into that note, at
// the drop point when it is let go on the note's text, as dropped files do; otherwise it
// becomes a note at the top holding the address alone, filed in the tree folder it was let go
// on. Anything else is left to the browser, as before.
function dropLinks(event) {
    if (!takesLinkDragAt(event)) return;
    // Nor links: taken from the browser, which would open the address in place of MetaList.
    if (isVaultReadOnly()) {
        event.preventDefault();
        event.stopPropagation();
        ReadOnlyVault.show();
        return;
    }
    const links = linksInUriList(event.dataTransfer.getData(LINK_LIST_TYPE));
    const action = decideLinkDrop({
        linkCount: links.length,
        hasEditingTarget: resolveEditingDropTarget(event) !== null,
    });
    if (action === LINK_DROP.NOTHING) return;
    event.preventDefault();
    event.stopPropagation();
    let dropping = null;
    if (action === LINK_DROP.INTO_EDITED_NOTE) {
        dropping = insertLinksWhereDropped(event, links);
    } else {
        dropping = makeNotesOfLinks(links, virtualFolderAt(event.target));
    }
    void dropping.catch((error) => {
        rethrowUnexpectedError(error);
        showFileDropFailure(error);
    });
}

// Into the note being edited: the addresses at the drop point, one to a line.
async function insertLinksWhereDropped(event, links) {
    await CommandGate.runWhenFree('keyboard.dropLinksIntoNote', async () => {
        const target = resolveEditingDropTarget(event);
        if (!(target instanceof HTMLElement)) {
            throw new Error('The note a link was dropped into is no longer being edited');
        }
        focusDropTargetForInsertion(target, event);
        insertPlainTextAtCurrentSelection(links.join(LINKS_SEPARATOR));
        await actionSaveNote(ModeContext.currentNoteId);
    }, {
        timeoutMs: PASTE_AND_DROP_TIMEOUT_SECONDS * MS_PER_SECOND,
    });
}

// A note at the top for each link, holding its address alone, in the order given; on a tree
// folder, filed in it. None is left open, so each shows its page's title as any web link does,
// and the first is brought into sight.
async function makeNotesOfLinks(links, intoFolder) {
    await CommandGate.runWhenFree('keyboard.dropLinksAsNotes', async () => {
        if (ModeContext.isEditing) {
            await actionSaveAndExitEditingWithoutRefreshing();
        }
        if (blockRootNoteCreation('top', 'dropLinksAsNotes')) {
            return;
        }
        let firstLinkNoteId = null;
        // Each goes to the top: the last made first.
        for (const link of [...links].reverse()) {
            requireCreatedNoteId(await createNoteAtTop(), 'dropLinkNote');
            const noteId = ModeContext.currentNoteId;
            insertPlainTextAtCurrentSelection(link);
            await actionSaveNote(noteId);
            await actionSaveAndExitEditingWithoutRefreshing();
            if (intoFolder !== null) {
                await fileNewNoteInFolder(noteId, intoFolder);
            }
            firstLinkNoteId = noteId;
        }
        await virtualFoldersUpToDate();
        await refreshAfterDroppedFiles(firstLinkNoteId);
        scrollNoteIntoView(firstLinkNoteId, { align: 'nearest', jump: true });
    }, {
        timeoutMs: PASTE_AND_DROP_TIMEOUT_SECONDS * MS_PER_SECOND,
    });
}

// What carries out each kind of drop.
function fileDropSteps() {
    return {
        [FILE_DROP.FOLDER_WITH_OTHERS_REFUSED]: () => {
            ErrorHandler.showInfoBanner(FOLDER_ON_ITS_OWN_TEXT, DROPPED_FOLDER_BANNER_SECONDS * MS_PER_SECOND);
        },
        [FILE_DROP.FOLDER_IMPORT]: ({ event, intoFolder }) => {
            void openDroppedFolder(loneDroppedFolderEntry(event.dataTransfer), importFolderOf(intoFolder));
        },
        [FILE_DROP.NOTHING]: () => {},
        // Images dropped on a folder in the tree come in as an import does: its screen asks whether
        // to compress them, and the whole drop goes with them (the maintainer, 2026-11-08).
        [FILE_DROP.IMAGE_IMPORT]: ({ droppedFiles, intoFolder }) => {
            void CommandPalette.openImportWizardWithDroppedFiles(droppedFiles, importFolderOf(intoFolder))
                .catch((error) => {
                rethrowUnexpectedError(error);
                showFileDropFailure(error);
            });
        },
        // Dropped text files ask first: a note or a file (docs/ready-to-build/files-shown-not-copied.md §5).
        [FILE_DROP.TEXT_FILES_ASK]: ({ event, droppedFiles, intoFolder }) => {
            void dropWithTextFiles(event, droppedFiles, intoFolder).catch((error) => {
                rethrowUnexpectedError(error);
                showFileDropFailure(error);
            });
        },
        // A browser's bookmarks export asks first: import it (the default) or keep it as a file
        // (docs/design/bookmark-import.md §5). Only a lone web page is read to tell.
        [FILE_DROP.BOOKMARKS_CHECK]: ({ event, droppedFiles, intoFolder }) => {
            void dropPossibleBookmarksFile(event, droppedFiles, intoFolder).catch((error) => {
                rethrowUnexpectedError(error);
                showFileDropFailure(error);
            });
        },
        [FILE_DROP.FILES]: ({ event, droppedFiles, intoFolder }) => {
            dropFilesThere(event, droppedFiles, intoFolder);
        },
    };
}

function showFileDropFailure(error) {
    const message = error instanceof Error ? error.message : String(error);
    ErrorHandler.showErrorBanner(
        `File drop failed: ${message}`,
        'error',
        FAILURE_WITH_DETAIL_BANNER_SECONDS * MS_PER_SECOND,
        { closable: true },
    );
}

function isDroppedTextFile(file) {
    return DROPPED_TEXT_FILE_RE.test(file.name);
}

// Dropped text files (files-shown-not-copied.md §5, checks 22 to 26). Into a note being edited:
// one question, then the text (or the cards) at the drop point, then the other files. Elsewhere
// the other files come in at once, then the text files ask Note or File, a Markdown file as any
// other (the maintainer, 2026-11-19; it went straight to the walkthrough's Markdown screen).
async function dropWithTextFiles(event, droppedFiles, intoFolder) {
    const textFiles = droppedFiles.filter(isDroppedTextFile);
    const otherFiles = droppedFiles.filter((file) => !isDroppedTextFile(file));
    let editingTarget = null;
    if (intoFolder === null) editingTarget = resolveEditingDropTarget(event);
    if (editingTarget instanceof HTMLElement) {
        const choice = await promptForTextDropChoice(textFiles.map((file) => file.name));
        if (choice === null) return;
        if (choice === AS_FILE) {
            dropFilesWhereDropped(event, droppedFiles);
            return;
        }
        await insertTextFilesWhereDropped(event, textFiles);
        if (otherFiles.length > 0) dropFilesWhereDropped(event, otherFiles);
        return;
    }
    if (otherFiles.length > 0) {
        dropFilesThere(event, otherFiles, intoFolder);
        await untilNothingElseAsks();
    }
    const choice = await promptForTextDropChoice(textFiles.map((file) => file.name));
    if (choice === null) return;
    if (choice === AS_FILE) {
        dropFilesThere(event, textFiles, intoFolder);
        return;
    }
    await makeNotesOfTextFiles(textFiles, intoFolder);
}

// The drop's other files are coming in: their own question (pictures: embed or attach) and
// their upload go first, so no two dialogs open at once.
async function untilNothingElseAsks() {
    do {
        await new Promise((resolve) => setTimeout(resolve, OTHER_FILES_POLL_MS));
    } while (ModeContext.modalStack.length > 0 || CommandGate.isBusy());
}

// Note, dropped into a note being edited: the files' text at the drop point, one after another.
async function insertTextFilesWhereDropped(event, textFiles) {
    const texts = await Promise.all(textFiles.map((file) => file.text()));
    await CommandGate.runWhenFree('keyboard.dropTextIntoNote', async () => {
        const target = resolveEditingDropTarget(event);
        if (!(target instanceof HTMLElement)) {
            throw new Error('The note a text file was dropped into is no longer being edited');
        }
        focusDropTargetForInsertion(target, event);
        // A Markdown file into an empty note: the note is tagged @markdown, so it shows as
        // Markdown (dropped-markdown-tag.js).
        const noteElement = DOMUtils.getNoteById(ModeContext.currentNoteId);
        const tagsBefore = getTagBarValue(noteElement);
        const tagsAfter = tagsAfterTextDrop({
            tags: tagsBefore, fileNames: textFiles.map((file) => file.name),
            noteIsEmpty: isCurrentEditingNoteEmptyForPasswordAutoTag(),
        });
        if (tagsAfter !== tagsBefore) setTagBarValue(noteElement, tagsAfter);
        insertPlainTextAtCurrentSelection(texts.join(TEXT_FILES_SEPARATOR));
        await actionSaveNote(ModeContext.currentNoteId);
    }, {
        timeoutMs: PASTE_AND_DROP_TIMEOUT_SECONDS * MS_PER_SECOND,
    });
}

// Note, dropped elsewhere: a note at the top for each file, holding its text, in the order
// dropped; on a tree folder, filed in it. One alone stays open to edit, as a dropped file's.
async function makeNotesOfTextFiles(textFiles, intoFolder) {
    const texts = await Promise.all(textFiles.map((file) => file.text()));
    await CommandGate.runWhenFree('keyboard.dropTextFilesAsNotes', async () => {
        if (ModeContext.isEditing) {
            await actionSaveAndExitEditingWithoutRefreshing();
        }
        if (blockRootNoteCreation('top', 'dropTextFilesAsNotes')) {
            return;
        }
        const named = textFiles.map((file, index) => ({ name: file.name, text: texts[index] }));
        // Each goes to the top: the last made first.
        for (const { name, text } of named.reverse()) {
            requireCreatedNoteId(await createNoteAtTop(), 'dropTextFileNote');
            const noteId = ModeContext.currentNoteId;
            // A Markdown file's note is tagged @markdown, so it shows as Markdown.
            const noteElement = DOMUtils.getNoteById(noteId);
            const tagsBefore = getTagBarValue(noteElement);
            const tagsAfter = tagsAfterTextDrop({ tags: tagsBefore, fileNames: [name], noteIsEmpty: true });
            if (tagsAfter !== tagsBefore) setTagBarValue(noteElement, tagsAfter);
            insertPlainTextAtCurrentSelection(text);
            await actionSaveNote(noteId);
            if (intoFolder !== null || texts.length > LONE_FILE) {
                await actionSaveAndExitEditingWithoutRefreshing();
            }
            if (intoFolder !== null) {
                await fileNewNoteInFolder(noteId, intoFolder);
            }
        }
    }, {
        timeoutMs: PASTE_AND_DROP_TIMEOUT_SECONDS * MS_PER_SECOND,
    });
}

// The folder an import walkthrough started by a drop goes into: the virtual folder it was dropped
// on (the tree's top is ''); a drop outside the tree goes into no folder.
function importFolderOf(intoFolder) {
    if (intoFolder === null) return IMPORT_INTO_NO_FOLDER;
    return intoFolder;
}

// A folder dropped alone: the import walkthrough on Any folder, its files read in the browser
// (nothing sent yet), going into the folder it was dropped on.
async function openDroppedFolder(folderEntry, intoFolder) {
    const folder = await readDroppedFolder(folderEntry);
    await CommandPalette.openImportWizardWithDroppedFolder(folder, intoFolder);
}

function dropFilesThere(event, droppedFiles, intoFolder) {
    if (intoFolder === null) {
        dropFilesWhereDropped(event, droppedFiles);
        return;
    }
    void dropFilesIntoFolder(droppedFiles, intoFolder);
}

// What the drop's question says of each kind of export.
const EXPORT_DROP_WORDS = Object.freeze({
    [FILE_KINDS.BOOKMARKS]: { title: 'Bookmarks file', importLabel: 'Import Bookmarks' },
    [FILE_KINDS.METALIST]: { title: 'MetaList export', importLabel: 'Import Notes' },
});

// A lone web page that is a bookmarks or MetaList export (read from its first line) asks first.
async function dropPossibleBookmarksFile(event, droppedFiles, intoFolder) {
    const file = droppedFiles[0];
    const kind = await exportKindOf(file);
    if (kind !== FILE_KINDS.NONE) {
        const choice = await promptForExportDropChoice({ fileName: file.name, ...EXPORT_DROP_WORDS[kind] });
        if (choice === null) {
            return;
        }
        if (choice === IMPORT_BOOKMARKS) {
            await CommandPalette.openImportWizardWithExportFile(file, importFolderOf(intoFolder));
            return;
        }
    }
    dropFilesThere(event, droppedFiles, intoFolder);
}

// Files dropped on a virtual folder: the new note at the top a drop on the column makes, then
// in exactly that folder ('' the top: in none), left open no longer
// (docs/design/desktop-drops-into-folders.md §1).
// Files dropped on a folder in the tree: a note each, filed in it. Images compression shrinks
// went to the walkthrough first, so any here (a GIF) come in as files, with nothing to ask.
function dropFilesIntoFolder(droppedFiles, intoFolder) {
    return CommandGate.run('keyboard.dropFilesIntoFolder', async () => {
        return await makeANoteForEachFile(droppedFiles, ATTACH_IMAGES, intoFolder);
    }, {
        timeoutMs: PASTE_AND_DROP_TIMEOUT_SECONDS * MS_PER_SECOND,
    });
}

// Files not aimed at a note get a note each, at the top, the first file on top (the maintainer,
// 2026-11-08). With several none is left open; the first is brought into sight. A file that
// fails stops the drop, the notes made staying, and the error says which it was.
async function makeANoteForEachFile(files, imageHandlingMode, intoFolder) {
    if (ModeContext.isEditing) {
        await actionSaveAndExitEditingWithoutRefreshing();
        await refreshAfterDroppedFiles(null);
    }
    const isSeveral = files.length > LONE_FILE;
    let firstFileNoteId = null;
    for (const file of [...files].reverse()) {
        let inserted = false;
        // lint: allow-JS001 rationale="an upload can fail; the message says which file, internal errors propagate"
        try {
            inserted = await processDroppedFiles([file], { createTopNote: true, imageHandlingMode, selectionRange: null });
        } catch (error) {
            rethrowUnexpectedError(error);
            if (isSeveral) await refreshAfterDroppedFiles(null);
            throw new HttpRequestError(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (inserted === false) return false;
        const noteId = ModeContext.currentNoteId;
        if (isSeveral || intoFolder !== null) {
            await actionSaveAndExitEditingWithoutRefreshing();
        }
        if (intoFolder !== null) {
            await fileNewNoteInFolder(noteId, intoFolder);
        }
        firstFileNoteId = noteId;
        await virtualFoldersUpToDate();
    }
    if (isSeveral) {
        await refreshAfterDroppedFiles(firstFileNoteId);
        scrollNoteIntoView(firstFileNoteId, { align: 'nearest', jump: true });
    }
    return true;
}

// A note closed without a refresh still shows its files as their ![[tokens]]: this draws them.
async function refreshAfterDroppedFiles(visibleRootAnchorId) {
    const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
    await actionRefreshAndMaybeSelect({
        startedAt: performance.now(), context: 'keyboard.dropFiles', visibleRootAnchorId,
    });
}

// Files dropped where the drop lands: a note's text being edited, or a new note at the top.
function dropFilesWhereDropped(event, droppedFiles) {
    const target = resolveEditingDropTarget(event);
    const imageFiles = droppedFiles.filter((file) => isImageFile(file));
    const onlyImages = imageFiles.length === droppedFiles.length;
    const shouldCreateTopNote = shouldCreateTopNoteForFileDrop({
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        hasEditingDropTarget: target instanceof HTMLElement,
    });
    let targetSelectionRange = null;
    if (target instanceof HTMLElement) {
        focusDropTargetForInsertion(target, event);
        targetSelectionRange = getSelectionRangeSnapshot();
        if (onlyImages) {
            const selectionRange = targetSelectionRange;
            void (async () => {
                const imageHandlingMode = await resolveImageFileHandlingMode(droppedFiles, 'drop');
                if (imageHandlingMode === null) {
                    return false;
                }
                if (imageHandlingMode === 'attach') {
                    return await CommandGate.run('keyboard.dropImageFiles.attach', async () => {
                        return await attachFilesAsReferenceTokens(droppedFiles, {
                            createTopNote: false,
                            selectionRange,
                        });
                    }, {
                        timeoutMs: PASTE_AND_DROP_TIMEOUT_SECONDS * MS_PER_SECOND,
                    });
                }
                return await embedDroppedImageFiles(droppedFiles, selectionRange);
            })()
                .then((result) => {
                    if (result !== null) {
                        return;
                    }
                    ErrorHandler.showErrorBanner(
                        'Dropped image files did not start because another command is still running.',
                        'error',
                        COMMAND_BUSY_BANNER_SECONDS * MS_PER_SECOND,
                        { closable: true },
                    );
                })
                .catch((error) => {
            rethrowUnexpectedError(error);
                    const message = error instanceof Error ? error.message : String(error);
                    Logger.logDebug('Dropped image file handling failed', {
                        error: message,
                        fileCount: droppedFiles.length,
                    }, Logger.LogCategory.EVENT);
                    ErrorHandler.showErrorBanner(
                        'Failed to handle dropped image files.',
                        'error',
                        FAILURE_BANNER_SECONDS * MS_PER_SECOND,
                        { closable: true },
                    );
                });
            return;
        }
    }

    void (async () => {
        let imageHandlingMode = 'embed';
        if (imageFiles.length > 0) {
            const choice = await resolveImageFileHandlingMode(imageFiles, 'drop');
            if (choice === null) {
                return false;
            }
            imageHandlingMode = choice;
        }

        return await CommandGate.run('keyboard.dropFiles', async () => {
            if (shouldCreateTopNote) {
                return await makeANoteForEachFile(droppedFiles, imageHandlingMode, null);
            }
            return await processDroppedFiles(droppedFiles, {
                createTopNote: false,
                imageHandlingMode,
                selectionRange: targetSelectionRange,
            });
        }, {
            timeoutMs: PASTE_AND_DROP_TIMEOUT_SECONDS * MS_PER_SECOND,
        });
    })()
        .then((result) => {
            if (result === false) {
                return;
            }
            if (result === null) {
                ErrorHandler.showErrorBanner(
                    'File drop did not start because another command is still running.',
                    'error',
                    COMMAND_BUSY_BANNER_SECONDS * MS_PER_SECOND,
                    { closable: true },
                );
                return;
            }
            Logger.logDebug('Dropped files processed', {
                fileCount: droppedFiles.length,
                createTopNote: shouldCreateTopNote,
                inserted: result,
            }, Logger.LogCategory.EVENT);
        })
        .catch((error) => {
            rethrowUnexpectedError(error);
            const message = error instanceof Error ? error.message : String(error);
            Logger.logDebug('Dropped file handling failed', {
                error: message,
                fileCount: droppedFiles.length,
                onlyImages,
            }, Logger.LogCategory.EVENT);
            if (onlyImages) {
                ErrorHandler.showErrorBanner(
                    'Failed to handle dropped image files.',
                    'error',
                    FAILURE_BANNER_SECONDS * MS_PER_SECOND,
                    { closable: true },
                );
                return;
            }
            ErrorHandler.showErrorBanner(
                `File drop failed: ${message}`,
                'error',
                FAILURE_WITH_DETAIL_BANNER_SECONDS * MS_PER_SECOND,
                { closable: true },
            );
        });
}

function pasteEventHasNativeTextTarget(event) {
    if (!event) {
        throw new Error('pasteEventHasNativeTextTarget expects event');
    }

    const nativeTargetSelector = 'input, textarea, [contenteditable="true"], [contenteditable="plaintext-only"]';
    const eventTarget = event.target;
    if (eventTarget instanceof Element && eventTarget.closest(nativeTargetSelector)) {
        return true;
    }

    const activeElement = document.activeElement;
    return Boolean(activeElement instanceof Element && activeElement.closest(nativeTargetSelector));
}

function markCurrentNoteDirtyFromPaste(logMessage) {
    if (typeof logMessage !== 'string' || logMessage.length === 0) {
        throw new Error('markCurrentNoteDirtyFromPaste requires logMessage');
    }
    if (ModeContext.isDirty) {
        return;
    }

    ModeContext.setDirty(true);
    Logger.logDebug(logMessage, {
        noteId: ModeContext.currentNoteId,
    }, Logger.LogCategory.STATE);
}

async function pasteExternalContentIntoNewTopNote(pasteEventSnapshot, plainText, isPlainPaste) {
    if (!pasteEventSnapshot || !pasteEventSnapshot.clipboardData) {
        throw new Error('pasteExternalContentIntoNewTopNote requires clipboard data');
    }
    if (typeof plainText !== 'string') {
        throw new Error('pasteExternalContentIntoNewTopNote requires plainText string');
    }
    if (typeof isPlainPaste !== 'boolean') {
        throw new Error('pasteExternalContentIntoNewTopNote requires isPlainPaste boolean');
    }

    if (blockRootNoteCreation('top', 'pasteExternalNewTopNote')) {
        return {
            inserted: false,
            autoTaggedPasswordPaste: false,
        };
    }
    return await CommandGate.run('paste_event.external_new_top_note', async () => {
        const newNoteId = requireCreatedNoteId(await createNoteAtTop(), 'pasteExternalNewTopNote');
        focusCurrentEditableAtEnd();
        const autoTaggedPasswordPaste = maybeApplyPasswordTagForClipboardPaste(plainText);
        const isFormatChecked = !autoTaggedPasswordPaste && !isPlainPaste;
        const formatTagged = isFormatChecked && insertFormatDetectedPasteIntoNewNote(pasteEventSnapshot.clipboardData);
        let guessed = null;
        if (isFormatChecked && !formatTagged) guessed = insertFormatGuessedPasteIntoNewNote(pasteEventSnapshot.clipboardData);
        let inserted = formatTagged;
        if (guessed !== null) inserted = true;
        if (!inserted && isFormatChecked) {
            guessed = planFormattedPasteOffer({
                html: pasteEventSnapshot.clipboardData.getData('text/html'), plainText, noteWasEmpty: true, textBeforeCaret: '',
            });
        }
        if (!inserted) inserted = await sanitizeAndInsertExternalPaste(pasteEventSnapshot, null);
        if (inserted) {
            markCurrentNoteDirtyFromPaste('Content marked as dirty due to paste into new top note');
        }
        if (inserted || autoTaggedPasswordPaste) {
            await actionSaveNote(newNoteId);
        }
        if (inserted && guessed !== null && ModeContext.isEditingNote(newNoteId)) {
            offerGuessedFormat(guessed);
        }
        return {
            inserted,
            autoTaggedPasswordPaste,
        };
    }, {
        timeoutMs: PASTE_AND_DROP_TIMEOUT_SECONDS * MS_PER_SECOND,
    });
}

// A new note made by pasting is empty: a detected format gets the plain tag.
function insertFormatDetectedPasteIntoNewNote(clipboardData) {
    const detected = detectClipboardFormat({
        plainText: clipboardData.getData('text/plain'),
        html: clipboardData.getData('text/html'),
        vscodeEditorData: clipboardData.getData('vscode-editor-data'),
    });
    if (detected === null) {
        return false;
    }
    const noteElement = DOMUtils.getNoteById(ModeContext.currentNoteId);
    const tagsBefore = getTagBarValue(noteElement);
    const plan = planFormatPaste({ detected, tags: tagsBefore, noteIsEmpty: true, textBeforeCaret: '' });
    if (plan === null) {
        return false;
    }
    setTagBarValue(noteElement, plan.nextTags);
    insertPlainTextAtCurrentSelection(plan.insertText);
    Logger.logDebug('New note from paste tagged by detected format', { tag: detected.tag }, Logger.LogCategory.EVENT);
    return true;
}

export async function pasteCopiedNoteIntoNewTopNote() {
    if (blockRootNoteCreation('top', 'pasteNoteNewTopNote')) {
        return false;
    }
    return await CommandGate.run('paste_event.note_new_top_note', async () => {
        await NotesAPI.checkPasteAtTop();
        requireCreatedNoteId(await createNoteAtTop(), 'pasteNoteNewTopNote');
        await actionPasteNoteSibling();
        return true;
    }, {
        timeoutMs: PASTE_AND_DROP_TIMEOUT_SECONDS * MS_PER_SECOND,
    });
}


function handlePasteEvent(event) {
    if (!event || !event.clipboardData) {
        Logger.logDebug('Paste event without clipboard data - allowing default behavior', {}, Logger.LogCategory.EVENT);
        return;
    }

    const paste = readPaste(event);
    const { steps, offersFormat } = decidePaste(paste.facts);
    Logger.logDebug('Paste event detected', {
        htmlLength: paste.html.length,
        plainTextLength: paste.plainText.length,
        imageFileCount: paste.imageFiles.length,
        steps,
        ...paste.facts,
    }, Logger.LogCategory.EVENT);

    const carryOut = pasteSteps();
    for (const step of steps) {
        if (carryOut[step]({ ...paste, offersFormat })) {
            return;
        }
    }
}

// What was pasted and where the caret is: the facts decidePaste needs, and the clipboard's
// content for the step that carries the paste out.
function readPaste(event) {
    const isPlainPaste = consumePlainPasteRequest();
    const activeElement = document.activeElement;
    const hasEditableTarget = Boolean(activeElement && activeElement.isContentEditable);
    const hasCurrentNote = typeof ModeContext.currentNoteId === 'string' && ModeContext.currentNoteId.length > 0;
    const isInline = ModeContext.isEditing && hasCurrentNote && hasEditableTarget;
    const imageFiles = getImageFilesFromTransfer(event.clipboardData);
    const hasFileReference = clipboardHasFileUriReference(event.clipboardData);
    const html = event.clipboardData.getData('text/html');
    // Pasted URLs lose their tracking parameters (url-tracking-cleaner.js);
    // pasted HTML loses them in the sanitizer, link by link.
    const rawPlainText = event.clipboardData.getData('text/plain');
    const plainText = cleanTrackingInText(rawPlainText);
    const isCopiedNote = syncClipboardTrackingFromPasteEvent(html, rawPlainText);
    const hasClipboardPayload = [imageFiles.length > 0, isCopiedNote, html.length > 0, plainText.length > 0].includes(true);
    const createsTopNote = shouldCreateTopNoteForPaste({
        isEditing: ModeContext.isEditing,
        currentNoteId: ModeContext.currentNoteId,
        hasNativePasteTarget: pasteEventHasNativeTextTarget(event),
        hasClipboardPayload,
        isModalOpen: Boolean(ModeContext.modalStack && ModeContext.modalStack.length > 0),
    });
    const autoTaggedPassword = isInline && maybeApplyPasswordTagForClipboardPaste(plainText);
    return {
        event,
        html,
        plainText,
        imageFiles,
        facts: {
            isEditing: ModeContext.isEditing,
            hasCurrentNote,
            hasEditableTarget,
            createsTopNote,
            hasImageFiles: imageFiles.length > 0,
            hasFileReference,
            hasHtml: html.length > 0,
            htmlHasImage: html.includes('<img'),
            isCopiedNote,
            lostTracking: plainText !== rawPlainText,
            isPlainPaste,
            autoTaggedPassword,
        },
    };
}

// What carries out each step of a paste. Each answers whether it took the paste.
function pasteSteps() {
    return {
        [PASTE.IMAGE_FILES]: pasteImageFiles,
        [PASTE.FILE_REFERENCE_REFUSED]: refuseFileReferencePaste,
        // Dictated text whose tag phrase ("start tags") starts tags: the text before
        // it goes into the note, the words after it into the tag bar.
        [PASTE.DICTATED]: ({ event, plainText }) => handleDictatedNotePaste(
            event, DOMUtils.getNoteById(ModeContext.currentNoteId), plainText,
        ),
        [PASTE.FORMAT_DETECTED]: ({ event, plainText }) => handleFormatDetectingPaste(event, plainText),
        [PASTE.FORMAT_GUESSED]: ({ event, plainText }) => handleFormatGuessingPaste(event, plainText),
        [PASTE.CLEANED_TEXT]: pasteCleanedText,
        // ⇧⌘V (its keystroke asked for a plain paste) pastes the note as a child.
        [PASTE.COPIED_NOTE_CHILD]: ({ event }) => {
            event.preventDefault();
            void CommandGate.run('paste_event.child', async () => {
                await actionPasteNoteChild();
            });
            return true;
        },
        [PASTE.COPIED_NOTE_SIBLING]: ({ event }) => {
            event.preventDefault();
            void CommandGate.run('paste_event.sibling', async () => {
                await actionPasteNoteSibling();
            });
            return true;
        },
        [PASTE.COPIED_NOTE_NEW_TOP]: pasteCopiedNoteAsNewTopNote,
        [PASTE.SANITIZED_HTML]: pasteSanitizedHtml,
        [PASTE.EXTERNAL_NEW_TOP]: pasteExternalContentAsNewTopNote,
        [PASTE.BROWSER_DEFAULT]: ({ html, facts }) => {
            Logger.logDebug('External content detected - using browser default paste', {
                hasHtml: html.length > 0,
                autoTaggedPasswordPaste: facts.autoTaggedPassword,
            }, Logger.LogCategory.EVENT);
            if (ModeContext.isEditing && !ModeContext.isDirty) {
                markCurrentNoteDirtyFromPaste('Content marked as dirty due to paste');
            }
            return true;
        },
    };
}

function pasteImageFiles({ event, imageFiles, facts }) {
    const shouldCreateTopNote = facts.createsTopNote;
    event.preventDefault();
    const selectionRange = shouldCreateTopNote ? null : getSelectionRangeSnapshot();
    void handleClipboardImageFiles(imageFiles, {
        createTopNote: shouldCreateTopNote,
        selectionRange,
        forcePrompt: facts.hasFileReference,
    })
        .then((result) => {
            const inserted = result.inserted;
            Logger.logDebug('Clipboard image paste handled', {
                imageCount: imageFiles.length,
                inserted,
                imageHandlingMode: result.imageHandlingMode,
                createdTopNote: shouldCreateTopNote,
                wasBlocked: result.wasBlocked,
                selectedImageBytes: imageFiles[0] ? imageFiles[0].size : null,
            }, Logger.LogCategory.EVENT);

            if (result.wasBlocked) {
                ErrorHandler.showErrorBanner(
                    'Pasted image file did not start because another command is still running.',
                    'error',
                    COMMAND_BUSY_BANNER_SECONDS * MS_PER_SECOND,
                    { closable: true },
                );
                return;
            }

            if (inserted && result.imageHandlingMode === 'embed' && !shouldCreateTopNote) {
                markCurrentNoteDirtyFromPaste('Content marked as dirty due to pasted embedded image');
            }
        })
        .catch((error) => {
            rethrowUnexpectedError(error);
            const message = error instanceof Error ? error.message : String(error);
            Logger.logDebug('Clipboard image paste failed', {
                error: message,
            }, Logger.LogCategory.EVENT);
            ErrorHandler.showErrorBanner(
                'Failed to handle pasted image file.',
                'error',
                FAILURE_BANNER_SECONDS * MS_PER_SECOND,
                { closable: true },
            );
        });
    return true;
}

function refuseFileReferencePaste({ event }) {
    event.preventDefault();
    ErrorHandler.showErrorBanner(
        'Clipboard contains a file reference/icon preview, not image bytes. Open the image and copy the pixels, then paste again.',
        'error',
        FILE_REFERENCE_PASTE_BANNER_SECONDS * MS_PER_SECOND,
        { closable: true },
    );
    return true;
}

// A pasted URL that lost its tracking parameters, with no HTML to go through
// the sanitizer: MetaList inserts the cleaned text itself, since the browser
// would paste the clipboard as it is.
function pasteCleanedText({ event, plainText }) {
    event.preventDefault();
    startSeparateUndoStep();
    insertPlainTextAtCurrentSelection(plainText);
    markCurrentNoteDirtyFromPaste('Content marked as dirty due to a paste with tracking parameters removed');
    return true;
}

function pasteCopiedNoteAsNewTopNote({ event }) {
    event.preventDefault();
    void pasteCopiedNoteIntoNewTopNote()
        .then((result) => {
            if (result !== null) {
                return;
            }
            ErrorHandler.showErrorBanner(
                'Copied note paste did not start because another command is still running.',
                'error',
                COMMAND_BUSY_BANNER_SECONDS * MS_PER_SECOND,
                { closable: true },
            );
        })
        .catch((error) => {
            rethrowUnexpectedError(error);
            // A paste the server refused says why (a search that leaves the note out): the page's
            // card for refused input shows its reason, as for every other paste (2026-12-05).
            if (error instanceof ServerInputRejectedError) {
                throw error;
            }
            const message = error instanceof Error ? error.message : String(error);
            Logger.logDebug('Copied note paste into new top note failed', {
                error: message,
            }, Logger.LogCategory.EVENT);
            ErrorHandler.showErrorBanner(
                'Failed to paste copied note into a new top note.',
                'error',
                FAILURE_BANNER_SECONDS * MS_PER_SECOND,
                { closable: true },
            );
        });
    return true;
}

function pasteSanitizedHtml({ event, html, plainText, offersFormat }) {
    const pasteEventSnapshot = buildClipboardPasteEventSnapshot(
        html, plainText, event.clipboardData.getData('vscode-editor-data'),
    );
    const selectionRange = getSelectionRangeSnapshot();
    let formattedOffer = null;
    if (offersFormat) {
        formattedOffer = planFormattedInlinePasteOffer(html, plainText);
    }
    event.preventDefault();
    void sanitizeAndInsertExternalPaste(pasteEventSnapshot, selectionRange)
        .then((inserted) => {
            Logger.logDebug('External HTML paste sanitized and inserted', {
                inserted,
                htmlLength: html.length,
            }, Logger.LogCategory.EVENT);

            if (inserted && !ModeContext.isDirty) {
                markCurrentNoteDirtyFromPaste('Content marked as dirty due to sanitized external paste');
            }
            if (inserted && formattedOffer !== null && ModeContext.isEditingNote(formattedOffer.record.noteId)) {
                offerGuessedFormat(formattedOffer);
            }
        })
        .catch((error) => {
            rethrowUnexpectedError(error);
            const message = error instanceof Error ? error.message : String(error);
            Logger.logDebug('External HTML paste sanitization failed', {
                error: message,
                htmlLength: html.length,
            }, Logger.LogCategory.EVENT);
            ErrorHandler.showErrorBanner(
                'Failed to sanitize pasted HTML.',
                'error',
                FAILURE_BANNER_SECONDS * MS_PER_SECOND,
                { closable: true },
            );
        });
    return true;
}

function pasteExternalContentAsNewTopNote({ event, html, plainText, facts }) {
    const pasteEventSnapshot = buildClipboardPasteEventSnapshot(
        html, plainText, event.clipboardData.getData('vscode-editor-data'),
    );
    event.preventDefault();
    void pasteExternalContentIntoNewTopNote(pasteEventSnapshot, plainText, facts.isPlainPaste)
        .then((result) => {
            if (result === null) {
                ErrorHandler.showErrorBanner(
                    'Paste did not start because another command is still running.',
                    'error',
                    COMMAND_BUSY_BANNER_SECONDS * MS_PER_SECOND,
                    { closable: true },
                );
                return;
            }
            Logger.logDebug('External content pasted into new top note', {
                inserted: result.inserted,
                autoTaggedPasswordPaste: result.autoTaggedPasswordPaste,
            }, Logger.LogCategory.EVENT);
        })
        .catch((error) => {
            rethrowUnexpectedError(error);
            const message = error instanceof Error ? error.message : String(error);
            Logger.logDebug('External paste into new top note failed', {
                error: message,
            }, Logger.LogCategory.EVENT);
            ErrorHandler.showErrorBanner(
                'Failed to paste into a new top note.',
                'error',
                FAILURE_BANNER_SECONDS * MS_PER_SECOND,
                { closable: true },
            );
        });
    return true;
}

function getTabContextItem(target) {
    if (!(target instanceof Element)) {
        return null;
    }
    const item = target.closest('.tab-context-item');
    if (!item) {
        return null;
    }
    const searchContextsList = document.getElementById('search-contexts-list');
    if (!searchContextsList || !searchContextsList.contains(item)) {
        return null;
    }
    return item;
}

function getTabIdFromContextItem(item) {
    if (!(item instanceof Element) || !item.classList.contains('tab-context-item')) {
        throw new Error('getTabIdFromContextItem requires a tab context item');
    }
    const tabId = item.getAttribute('data-tab-id');
    if (!tabId) {
        throw new Error('Tab context item missing data-tab-id');
    }
    return tabId;
}

function clearTabDragCandidate() {
    // Most mouse events do not belong to a tab drag episode.
    if (moduleState.tabDragCandidateId === null) return;
    moduleState.tabDragCandidateId = null;
}

function clearTabDragStyling() {
    document.querySelectorAll('.tab-context-item.is-dragging, .tab-context-item.is-drop-target')
        .forEach((item) => {
            item.classList.remove('is-dragging', 'is-drop-target');
        });
    if (document.body) {
        document.body.classList.remove('tab-drag-active');
    }
}

function finishTabDrag() {
    clearTabDragCandidate();
    if (moduleState.draggedTabId !== null) moduleState.draggedTabId = null;
    clearTabDragStyling();
}

function handleTabDragCandidateMouseDown(event) {
    clearTabDragCandidate();
    if (!event || event.button !== 0 || !(event.target instanceof Element)) {
        return;
    }
    if (event.target.closest('.tab-context-action')) {
        return;
    }
    const item = getTabContextItem(event.target);
    if (!item || ModeContext.tabOrder.length < MIN_TABS_TO_DRAG) {
        return;
    }
    moduleState.tabDragCandidateId = getTabIdFromContextItem(item);
}

function handleTabDragStart(event) {
    const item = getTabContextItem(event.target);
    if (!item) {
        return;
    }
    const tabId = getTabIdFromContextItem(item);
    if (moduleState.tabDragCandidateId !== tabId || ModeContext.isLoading) {
        event.preventDefault();
        finishTabDrag();
        return;
    }
    if (!event.dataTransfer) {
        throw new Error('Tab dragstart requires dataTransfer');
    }

    moduleState.draggedTabId = tabId;
    item.classList.add('is-dragging');
    document.body.classList.add('tab-drag-active');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', tabId);
}

function handleTabDragOver(event) {
    if (moduleState.draggedTabId === null) {
        return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move';
    }

    document.querySelectorAll('.tab-context-item.is-drop-target').forEach((item) => {
        item.classList.remove('is-drop-target');
    });
    const hoveredItem = getTabContextItem(event.target);
    if (hoveredItem && getTabIdFromContextItem(hoveredItem) !== moduleState.draggedTabId) {
        hoveredItem.classList.add('is-drop-target');
    }
}

function handleTabDrop(event) {
    if (moduleState.draggedTabId === null) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();

    const sourceTabId = moduleState.draggedTabId;
    const hoveredItem = getTabContextItem(event.target);
    const hoveredTabId = hoveredItem ? getTabIdFromContextItem(hoveredItem) : null;
    moduleState.ignoreClickAfterTabDragUntil = performance.now() + TAB_DRAG_CLICK_SUPPRESSION_MS;
    finishTabDrag();

    if (hoveredTabId === null || hoveredTabId === sourceTabId) {
        return;
    }
    void CommandGate.run('tab.drag_reorder', async () => {
        await moveTabContext(sourceTabId, hoveredTabId);
    });
}

function handleTabDragEnd() {
    if (moduleState.draggedTabId !== null) {
        moduleState.ignoreClickAfterTabDragUntil = performance.now() + TAB_DRAG_CLICK_SUPPRESSION_MS;
    }
    finishTabDrag();
}

function handleTabDragClick(event) {
    if (moduleState.ignoreClickAfterTabDragUntil === null) {
        return;
    }
    if (performance.now() > moduleState.ignoreClickAfterTabDragUntil) {
        moduleState.ignoreClickAfterTabDragUntil = null;
        return;
    }
    if (!getTabContextItem(event.target)) {
        return;
    }

    moduleState.ignoreClickAfterTabDragUntil = null;
    event.preventDefault();
    event.stopImmediatePropagation();
}

// A search context whose search chooses a folder starts with the tree's folder icon, beside its
// name (the maintainer, 2026-11-07, for folder contexts, which became ordinary ones 2026-11-11).
function buildTabFolderIconHtml(tabId) {
    if (chosenFoldersOfSearch(ModeContext.tabs[tabId].searchQuery).kind !== CHOSEN_FOLDERS) return '';
    return '<span class="virtual-folder-icon tab-context-folder-icon" aria-hidden="true"></span>';
}

// The search contexts as the list numbers them. A reference page is not a search context
// (reference-cards.md): its hidden tab is not listed.
function listedSearchContextTabIds() {
    return ModeContext.tabOrder.filter((tabId) => getReferenceNavigationLabelForTab(tabId) === '');
}

// The search context in use: with a reference page shown, the search it came from.
function shownSearchContextTabId() {
    return isViewingReferenceSource() ? getActiveReferenceOriginScope().scopeTabId : ModeContext.activeTabId;
}

// A search context chosen in the list, by a click or by its number key.
async function chooseSearchContext(tabId) {
    const searchQuery = ModeContext.getExecutedSearchQuery(tabId);
    if (typeof searchQuery !== 'string') {
        throw new Error('A chosen search context\'s executed search must be a string');
    }
    hideSearchContextsOverlay();
    // A context on a reference page goes back to that page, as it was left (2026-11-14).
    let shownTabId = getReferencePageTabForContext(tabId);
    if (shownTabId === '') {
        shownTabId = tabId;
    }
    // Picking the search context already shown changes nothing: its Untagged view
    // stays until View → All Notes or its chip's × ends it (docs/ui/state-handling.md).
    let isCredited = false;
    await CommandGate.run('tab.select', async () => {
        if (shownTabId !== ModeContext.activeTabId) {
            isCredited = true;
            await switchToTabContext(shownTabId, { closes: [], creditsSearch: searchQuery });
        }
    });
    // The choice counts when nothing is switched too: shown already, or a command still running.
    if (!isCredited) await NotesAPI.recordTabSearchSelection(searchQuery);
}

// 1 to 9 choose the search context of that number while nothing is typed (the maintainer,
// 2026-11-21); true when the key did. The caller has ruled out fields, dialogs and editing.
function handleSearchContextDigit(event) {
    const tabId = searchContextForDigitKey({
        key: event.key,
        hasModifier: event.metaKey || event.ctrlKey || event.altKey || event.shiftKey,  // shockharness: ignore[DEF003] reason="a boolean OR of conditions, not a fallback"
        isMenuOpen: isContextMenuOpen(),
        listedTabIds: listedSearchContextTabIds(),
        shownTabId: shownSearchContextTabId(),
    });
    if (tabId === '') return false;
    event.preventDefault();
    event.stopPropagation();
    void chooseSearchContext(tabId);
    return true;
}

export function updateSearchContextsList() {
    const searchContextsList = document.getElementById('search-contexts-list');
    updateReferenceSourceIndicator();
    if (!searchContextsList) return;
    const tabs = ModeContext.tabs;
    const tabOrder = ModeContext.tabOrder;

    if (!CONFIG.TABS || typeof CONFIG.TABS.MAX_TABS !== 'number' || CONFIG.TABS.MAX_TABS <= 0) {
        throw new Error('CONFIG.TABS.MAX_TABS must be a positive number');
    }
    
    // Build the list of search contexts
    let contextsList = [];
    if (!Array.isArray(tabOrder) || tabOrder.length === 0) {
        throw new Error('ModeContext.tabOrder must be a non-empty array');
    }
    // A reference page is not a search context (reference-cards.md): its hidden tab is not listed,
    // and with a page shown, the search it came from is the one in use.
    const listedTabIds = listedSearchContextTabIds();
    const listedActiveTabId = shownSearchContextTabId();
    for (let i = 0; i < listedTabIds.length; i++) {
        const tabId = listedTabIds[i];
        const tabEntry = tabs[tabId];
        if (!tabEntry || typeof tabEntry !== 'object') {
            throw new Error(`ModeContext.tabs missing entry for tab ${tabId}`);
        }

        let originalQuery = tabEntry.searchQuery;
        if (typeof originalQuery !== 'string') {
            originalQuery = '';
        }
        // A context is named by its search, as its search box shows it, a folder chosen in the tree
        // included (`Projects/ @todo`), and the kind of reference page it is on, if any
        // (`miscellaneous > Source note`, 2026-11-14). The name uses the row's whole width and
        // ends in an ellipsis only where it runs out (main.css).
        const pageLabel = getReferencePageLabelForContext(tabId);
        let displayQuery = searchContextLabel({ search: originalQuery });
        if (pageLabel !== '') {
            displayQuery = `${displayQuery}${SEARCH_CONTEXT_PAGE_SEPARATOR}${pageLabel}`;
        }
        
        const isActive = tabId === listedActiveTabId;

        const actions = tabContextActionsHtml({
            tabId,
            isAtTabLimit: tabOrder.length >= CONFIG.TABS.MAX_TABS,
            // Pages' hidden tabs are not search contexts: the only context listed is never closed,
            // as when it shows its search (it offered − while on a page, 2026-11-14).
            canDelete: listedTabIds.length > 1,
        });

        const activeClass = isActive ? 'is-active' : '';
        contextsList.push(
            `<div data-tab-id="${escapeHtml(tabId)}" class="tab-context-item ${activeClass}" draggable="true">`
            + `<span class="tab-context-index">${i + 1}:</span>`
            // The search is the user's text: shown as text, never as markup.
            + `<span class="tab-context-query">${buildTabFolderIconHtml(tabId)}${escapeHtml(displayQuery)}</span>`
            + `<span class="tab-context-actions">${actions}</span>`
            + `</div>`
        );
    }
    
    if (contextsList.length > 0) {
        // The number column is as wide as the longest number and its colon, in the list's
        // monospace font: no gap left of "5:" when there are fewer than ten (main.css).
        searchContextsList.style.setProperty('--tab-context-index-width', `${String(listedTabIds.length).length + 1}ch`);
        searchContextsList.innerHTML = contextsList.join('');
        updateSearchContextsOverlayPlacement();
        
        // Add click handlers to each tab context item
        searchContextsList.querySelectorAll('.tab-context-item').forEach(item => {
            item.addEventListener('click', async (e) => {
                const tabId = e.currentTarget.getAttribute('data-tab-id');
                if (!tabId) {
                    return;
                }
                await chooseSearchContext(tabId);
            });
        });
        
        // Add click handlers for per-tab + (duplicate)
        searchContextsList.querySelectorAll('.duplicate-context').forEach(addBtn => {
            addBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (e.currentTarget.getAttribute('aria-disabled') === 'true') {
                    return;
                }
                const sourceTabId = e.currentTarget.getAttribute('data-source-tab-id');
	                void CommandGate.run('tab.duplicate', async () => {
	                    if (wasContextDeletedBeforeItsTurn(sourceTabId)) return;
	                    await duplicateTabContext(sourceTabId, true, true, CONFIG.TABS.CREATE_AND_SWITCH, false);
	                });
	            });
	        });
        
        // Add click handler for delete buttons
        searchContextsList.querySelectorAll('.delete-context').forEach(deleteBtn => {
            deleteBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                // A single tab's − is hidden: it cannot be deleted.
                if (e.currentTarget.getAttribute('aria-hidden') === 'true') {
                    return;
                }
                const deleteTabId = e.currentTarget.getAttribute('data-delete-tab-id');
	                void CommandGate.run('tab.delete', async () => {
	                    if (wasContextDeletedBeforeItsTurn(deleteTabId)) return;
	                    // Its reference pages first: left behind, another context would adopt them.
	                    await closeTabs([...getReferencePageTabsForContext(deleteTabId), deleteTabId]);
	                });
	            });
	        });

    } else {
        searchContextsList.style.display = 'none';
        updateSearchContextsOverlayPlacement();
    }

    updateReferenceSourceIndicator();
}

// The server records each notes.view response as the requesting tab's warm
// view, so a response must land in its own tab. Anything that changes which
// tab is active, or clears tab DOM, first lets in-flight view requests apply.
async function settleViewRequestsBeforeTabChange() {
    const { waitForViewRequestIdle } = await import('../actions/ui-actions.js');
    await waitForViewRequestIdle();
}

// A command on a search context waits its turn (turns.js). Another view may have deleted the
// context meanwhile, and this view taken that while the command waited: the click was on a
// context that is no longer there, and does nothing, as the server answers a request about a
// context deleted a moment ago (tab_state.py, _is_deleted_meanwhile_locked).
function wasContextDeletedBeforeItsTurn(tabId) {
    if (typeof tabId !== 'string' || tabId === '') throw new Error('A search context command needs its context');
    return !Object.hasOwn(ModeContext.tabs, tabId);
}

// The tabs as the server has them, taken (the tab shown may change) with no view request in
// flight: one started while the server was asked lands in its own tab first
// (reloadTabStateOnceViewRequestsLand, tab-state-service.js).
async function reloadTabsWithNoViewRequestInFlight() {
    const { letViewRequestLand } = await import('../actions/ui-actions.js');
    await reloadTabStateOnceViewRequestsLand(letViewRequestLand);
}

export async function switchToTabContext(tabId, options) {
    const searchStartedAt = performance.now();
	if (options === null || typeof options !== 'object') {
		throw new Error('switchToTabContext requires options object');
	}
    // Tabs that close with the switch: the pages gone back from, the context deleted.
    if (!Array.isArray(options.closes) || options.closes.includes(tabId)) {
        throw new Error('switchToTabContext requires the tabs that close, never the one to show');
    }
    closeOpenSearchQuote();
    await settleViewRequestsBeforeTabChange();
    const canAnimatePreviousView = !ModeContext.isUntaggedView
        && ModeContext.activeTabSortMode === 'normal'
        && !isViewingReferenceSource();

    if (ModeContext.isEditing) {
        await actionSaveAndExitEditingWithoutRefreshing();
    }

    const previousTabId = ModeContext.activeTabId;
    const tabOrder = ModeContext.tabOrder;
    if (!Array.isArray(tabOrder) || tabOrder.length === 0) {
        throw new Error('ModeContext.tabOrder must be a non-empty array');
    }
    const previousTabIndex = tabOrder.indexOf(previousTabId);
    if (previousTabIndex === -1) {
        throw new Error(`previousTabId not present in ModeContext.tabOrder: ${previousTabId}`);
    }
    const nextTabIndex = tabOrder.indexOf(tabId);
    if (nextTabIndex === -1) {
        throw new Error(`tabId not present in ModeContext.tabOrder: ${tabId}`);
    }
    const perfContext = `switchTab tab#${previousTabIndex + 1}→tab#${nextTabIndex + 1}`;

	ModeContext.beginIgnoreScrollEvents();
	await (async () => {
		// Where the context being left was goes with the request for the next one's list, as does
		// which one is shown (fetchContextsView): the list on screen changes at once.
		snapshotActiveTabScrollState();
		const cold = showTab(tabId, options.closes);
        if (!cold) {
            measureCachedResults(searchStartedAt);
        }

        const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
        const switchedQuery = ModeContext.searchQuery;
        const anchor = cold ? ModeContext.getTabOpeningRootId(tabId) : null;
        await actionRefreshAndMaybeSelect({
            searchStartedAt, searchKind: cold ? 'cold' : 'cached', context: perfContext,
            stillRequested: () => ModeContext.searchQuery === switchedQuery,
            visibleRootAnchorId: anchor,
            startAtListTop: cold && !anchor,
			animateNoteChanges: options.animateNoteChanges !== false
                && canAnimatePreviousView
                && ModeContext.activeTabSortMode === 'normal'
                && !isViewingReferenceSource(),
			expectedUpdatedNotesMax: options.expectedUpdatedNotesMax,
			expectedVdomOpsMax: options.expectedVdomOpsMax,
            contextChange: {
                changes: [
                    // The search chosen by hand (chooseSearchContext): its tags are credited.
                    ...(typeof options.creditsSearch === 'string'
                        ? [{ kind: 'credit-search', fields: { searchQuery: options.creditsSearch } }] : []),
                    ...options.closes.map(closedTabId => ({ kind: 'delete-tab', fields: { tabId: closedTabId } })),
                ],
                startsAfresh: false,
                receive: tabState => takeClosedTabs(tabState, options.closes),
            },
        });
		ModeContext.restoreScrollForActiveTab();
	})().finally(() => {
		ModeContext.endIgnoreScrollEvents();
	});
}

// tabId on screen in place of the tab shown: its rows as it was left, or, when it holds none (true
// is answered), the list on screen stays until its own arrives. A tab being closed keeps no rows.
function showTab(tabId, closes) {
    const previousTabId = ModeContext.activeTabId;
    const closesPrevious = closes.includes(previousTabId);
    ModeContext.switchToTab(tabId, { force: true });
    const cold = ModeContext.getTabNoteHashCount(tabId) === 0;
    if (cold) {
        clearCachedNotesDomForTab(tabId);
        holdListForReplacement(closesPrevious ? null : previousTabId);
    } else {
        if (closesPrevious) {
            clearActiveNotesDom();
        } else {
            cacheNotesDomForTab(previousTabId);
        }
        if (restoreNotesDomForTab(tabId).restored) {
            ModeContext.restoreScrollForActiveTabNow();
        }
    }
    for (const closedTabId of closes) {
        clearCachedNotesDomForTab(closedTabId);
    }
    syncSearchInputField();
    // Into or out of a reference view, the tree follows once the slide lands (navigateWithReferenceSlide).
    if (!isReferenceViewTransitionPending()) {
        showFolderOfActiveContext();
    }
    updateSearchContextsList();
    return cold;
}

// The tabs without those just closed, as the server has them.
function takeClosedTabs(tabState, closes) {
    if (closes.length === 0) return;
    // Another view deleted the tab shown meanwhile: this view takes the contexts as it hears of them.
    if (tabState.activeTabId !== ModeContext.activeTabId) return;
    ModeContext.hydrateTabState(tabState, { preserveActiveRootTracking: true });
    syncSearchInputField();
    updateSearchContextsList();
}

function snapshotActiveTabScrollState() {
    const currentScroll = Math.max(0, Math.round(window.scrollY));
    // Multiple tab commands can snapshot without an intervening scroll event.
    if (ModeContext.getTabScrollPosition(ModeContext.activeTabId) !== currentScroll) {
        ModeContext.updateActiveTabScroll(currentScroll);
    }
    const nextScrollAnchor = computeScrollAnchor({ anchorBias: 'auto' });
    // Tab commands can snapshot a view with no root anchor, leaving both anchors null.
    if (!areScrollAnchorsEqual(ModeContext.getTabScrollAnchor(ModeContext.activeTabId), nextScrollAnchor)) {
        ModeContext.updateActiveTabScrollAnchor(nextScrollAnchor);
    }
}

// A copy of sourceTabId. With copiesView, a duplicate of everything it shows (search, sort,
// date range, Files filter, folder, Untagged view); without it, a new view that starts with
// nothing (a reference view, docs/ui/state-handling.md) though its notes are cloned from the source
// for the slide.
// isPage: a reference page, the opening view's own; otherwise a search context every view shares.
async function duplicateTabContext(sourceTabId, copiesView, animateNoteChanges, shouldSwitchImmediately, isPage) {
    if (typeof copiesView !== 'boolean' || typeof isPage !== 'boolean') {
        throw new Error('duplicateTabContext requires copiesView and isPage booleans');
    }
    if (typeof animateNoteChanges !== 'boolean') {
        throw new Error('duplicateTabContext requires animateNoteChanges boolean');
    }
    if (typeof shouldSwitchImmediately !== 'boolean') {
        throw new Error('duplicateTabContext requires shouldSwitchImmediately boolean');
    }
    // The copy takes the search as the user finished it.
    closeOpenSearchQuote();
	const startedEditing = ModeContext.isEditing;

    if (startedEditing) {
        await actionSaveAndExitEditingWithoutRefreshing();
    }
    if (typeof sourceTabId !== 'string' || sourceTabId.length === 0) {
        throw new Error('sourceTabId is required for tab duplication');
    }
    if (!CONFIG.TABS || typeof CONFIG.TABS.MAX_TABS !== 'number' || CONFIG.TABS.MAX_TABS <= 0) {
        throw new Error('CONFIG.TABS.MAX_TABS must be a positive number');
    }
    if (typeof CONFIG.TABS.CREATE_AND_SWITCH !== 'boolean') {
        throw new Error('CONFIG.TABS.CREATE_AND_SWITCH must be a boolean');
    }

    if (!ModeContext.tabs[sourceTabId]) {
        throw new Error(`Cannot duplicate missing tab: ${sourceTabId}`);
    }

    const payload = ModeContext.getTabStatePayload();
	if (payload.tabOrder.length >= CONFIG.TABS.MAX_TABS) {
		ErrorHandler.showInfoBanner(
			`Search context limit reached (${CONFIG.TABS.MAX_TABS}). Close one before adding another.`,
			TAB_LIMIT_BANNER_SECONDS * MS_PER_SECOND,
		);
		return;
	}

    snapshotActiveTabScrollState();
    await persistTabStateSnapshot();

    const sourceEntry = ModeContext.tabs[sourceTabId];
    if (!sourceEntry || typeof sourceEntry !== 'object') {
        throw new Error(`Cannot duplicate tab with missing state: ${sourceTabId}`);
    }

    const response = await createTabOnServer(sourceTabId, copiesView, isPage);
    if (wasTabDeletedElsewhere(response, sourceTabId)) {
        return;
    }
    const newTabId = response?.newTabId;
    if (typeof newTabId !== 'string' || newTabId.length === 0) {
        throw new Error('Server did not return newTabId');
    }

    if (!response || typeof response !== 'object' || !response.tabs || typeof response.tabs !== 'object') {
        throw new Error('Server did not return tab-state payload');
    }
    if (!response.tabs[newTabId] || typeof response.tabs[newTabId] !== 'object') {
        throw new Error('Server tab-state response missing new tab payload');
    }

    const sourceScrollY = typeof sourceEntry.scrollY === 'number' && sourceEntry.scrollY >= 0
        ? Math.round(sourceEntry.scrollY)
        : 0;
    const sourceSearchQuery = typeof sourceEntry.searchQuery === 'string' ? sourceEntry.searchQuery : '';
    const sourceScrollAnchor = sourceEntry.scrollAnchor && typeof sourceEntry.scrollAnchor === 'object'
        ? sourceEntry.scrollAnchor
        : null;

	let sourceAnchorRootId = null;
	if (sourceTabId === ModeContext.activeTabId) {
		let anchorRootId = ModeContext.getRootAnchorId();
		if (!anchorRootId) {
			anchorRootId = ModeContext.getLastKnownRootId();
		}
		sourceAnchorRootId = anchorRootId;
	} else if (typeof sourceEntry.anchorRootId === 'string' && sourceEntry.anchorRootId.length > 0) {
		sourceAnchorRootId = sourceEntry.anchorRootId;
	}

    response.tabs[newTabId].scrollY = sourceScrollY;
    response.tabs[newTabId].searchQuery = sourceSearchQuery;
    response.tabs[newTabId].scrollAnchor = sourceScrollAnchor;
    response.tabs[newTabId].anchorRootId = sourceAnchorRootId;

    const sourceHashCount = ModeContext.getTabNoteHashCount(sourceTabId);
    const cloneResult = cloneNotesDomForTab(sourceTabId, newTabId, {
        activeTabId: ModeContext.activeTabId,
        ...getDuplicateTabCloneOptions(sourceHashCount),
    });

    await settleViewRequestsBeforeTabChange();
    ModeContext.hydrateTabState(response);
    ModeContext.cloneTabRedactedReveals(sourceTabId, newTabId);

    // When the source tab DOM is unavailable after a restart, leave the new
    // tab's diff state empty so the next notes.view round-trip can rebuild it
    // from the server instead of assuming a cloned DOM exists.
    finalizeDuplicatedTabClone({
        sourceHashCount,
        sourceTabId,
        newTabId,
        cloneResult,
        cloneTabNoteHashes: (fromTabId, toTabId) => ModeContext.cloneTabNoteHashes(fromTabId, toTabId),
        seedTabNoteHashes: (tabId, noteHashes) => ModeContext.seedTabNoteHashes(tabId, noteHashes),
        resetTabDiffCache: (tabId, options) => ModeContext.resetTabDiffCache(tabId, options),
    });
    updateSearchContextsList();

    if (shouldSwitchImmediately) {
        await switchToTabContext(newTabId, { animateNoteChanges, closes: [] });
        focusSearchInputAndSelectAllText();
        return newTabId;
    }

    return newTabId;
}

export async function createBlankSearchContextFromHover() {
    const newTabId = await openBlankSearchContext();
    if (newTabId === null) {
        return null;
    }
    focusSearchInputAndSelectAllText();
    return newTabId;
}

/**
 * A new search context searching query (an import's notes, once it is done), switched to;
 * null when the limit of search contexts is reached (a banner says so).
 */
export async function openSearchInNewSearchContext(query, context) {
    const newTabId = await openSearchContext(completeSearch(query), context);
    if (newTabId === null) {
        return null;
    }
    focusSearchInputAtEnd();
    return newTabId;
}

// A new, blank search context in Normal order, switched to in search mode; null at the limit.
async function openBlankSearchContext() {
    return openSearchContext('', 'search-context.new');
}

// A new search context searching query ('' for every note), made, shown and listed in one request.
async function openSearchContext(query, context) {
    closeOpenSearchQuote();
    const sourceTabId = ModeContext.activeTabId;
    if (typeof sourceTabId !== 'string' || sourceTabId.length === 0) {
        throw new Error('ModeContext.activeTabId must be a non-empty string');
    }
    if (isAtTabLimit()) {
        return null;
    }
    if (ModeContext.isEditing) {
        await actionSaveAndExitEditingWithoutRefreshing();
    }
    // The server starts it with nothing but its search: Normal order, no filter. A search
    // context, shared by every view.
    const newTabId = await openTab({
        change: { kind: 'new-context', fields: { copyFromTabId: sourceTabId, searchQuery: query } },
        context,
        beforeShown: () => {},
    });
    if (newTabId !== '') {
        await actionEnterSearchMode();
        return newTabId;
    }
    return null;
}

function isAtTabLimit() {
    if (!CONFIG.TABS || typeof CONFIG.TABS.MAX_TABS !== 'number' || CONFIG.TABS.MAX_TABS <= 0) {
        throw new Error('CONFIG.TABS.MAX_TABS must be a positive number');
    }
    if (ModeContext.getTabStatePayload().tabOrder.length < CONFIG.TABS.MAX_TABS) {
        return false;
    }
    ErrorHandler.showInfoBanner(
        `Search context limit reached (${CONFIG.TABS.MAX_TABS}). Close one before adding another.`,
        TAB_LIMIT_BANNER_SECONDS * MS_PER_SECOND,
    );
    return true;
}

/**
 * A tab the server makes, shows and lists in one request: a new search context ('new-context') or
 * a reference page ('open-reference'). beforeShown(newTabId) runs once the page has the tab and
 * before anything of it is on screen. Answers its id, or '' when the tab it was opened from was
 * deleted by another view a moment ago.
 */
async function openTab({ change, context, beforeShown }) {
    const sourceTabId = ModeContext.activeTabId;
    let newTabId = '';
    ModeContext.beginIgnoreScrollEvents();
    await (async () => {
        snapshotActiveTabScrollState();
        const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
        await actionRefreshAndMaybeSelect({
            startedAt: performance.now(), context, animateNoteChanges: false,
            startAtListTop: true, scrollToTopAfterRender: true,
            contextChange: {
                changes: [change],
                startsAfresh: true,
                receive: (tabState) => {
                    if (!Object.hasOwn(tabState.tabs, sourceTabId) || tabState.activeTabId === sourceTabId) return;
                    newTabId = tabState.activeTabId;
                    // The tabs with the new one in them, then the switch to it, as to any other.
                    ModeContext.hydrateTabState({ ...tabState, activeTabId: sourceTabId }, { preserveActiveRootTracking: true });
                    beforeShown(newTabId);
                    ModeContext.resetTabDiffCache(newTabId, { preserveRootAnchor: false });
                    showTab(newTabId, []);
                },
            },
        });
    })().finally(() => {
        ModeContext.endIgnoreScrollEvents();
    });
    return newTabId;
}

/**
 * A folder clicked in the tree ('' for `/`): the search of the context shown, the one before
 * replaced; with adds (⌘-click), added or taken out, the rest of the search kept
 * (docs/design/folders-tab-and-multiple-folders.md §2). Shown from the top. From a reference
 * view, back to the context it was opened from first.
 */
export async function chooseFolder(folder, adds) {
    if (typeof folder !== 'string' || typeof adds !== 'boolean') {
        throw new Error('chooseFolder requires a folder or \'\', and whether it adds');
    }
    if (isViewingReferenceSource()) {
        await navigateToReferenceOrigin();
    }
    const folderTabId = ModeContext.activeTabId;
    closeOpenSearchQuote();
    if (ModeContext.isEditing) {
        await actionSaveAndExitEditingWithoutRefreshing();
    }
    const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
    await actionRefreshAndMaybeSelect({
        startedAt: performance.now(), context: 'folderContext.choose', animateNoteChanges: false,
        startAtListTop: true, scrollToTopAfterRender: true,
        contextChange: {
            changes: [{ kind: 'folder', fields: { tabId: folderTabId, folder, adds } }],
            startsAfresh: true,
            receive: tabState => showChosenFolder(tabState, folderTabId),
        },
    });
}

// The server's answer to a folder chosen in folderTabId, before its list is drawn.
function showChosenFolder(tabState, folderTabId) {
    if (tabState.activeTabId !== folderTabId) {
        return;
    }
    ModeContext.bumpUndoContextEpoch('virtualFolder');
    // Its search, now the folder (`Projects/`, '' for `/`), and top scroll come with the answer; it is
    // the search the view now runs (folder-tags-in-search.md §2).
    ModeContext.hydrateTabState(tabState, { preserveActiveRootTracking: true });
    ModeContext.clearTabRevealedRedactions(folderTabId);
    ModeContext.clearActiveTabDiffCacheForSearchExecution(ModeContext.searchQuery, { forceClear: true });
    if (ModeContext.getRootAnchorId() !== null) {
        ModeContext.setRootAnchorId(null);
    }
    ModeContext.beginIgnoreScrollEvents();
    window.scrollTo(0, 0);
    ModeContext.endIgnoreScrollEvents();
    syncSearchInputField();
    showFolderOfActiveContext();
    updateSearchContextsList();
}

/** The folders tab: the tree shown or hidden. No search context changes, nor the note being
 * edited or the list's scroll; the column moves to make room (folders-tab-and-multiple-folders.md §1). */
export async function setFoldersTreeShown(isShown) {
    if (typeof isShown !== 'boolean') {
        throw new Error('setFoldersTreeShown requires whether the tree shows');
    }
    const showing = setTreeShownOnServer(isShown).then(showFolderOfActiveContext);
    // Its folders are asked for along with it, not once it shows: one wait for the server, not two.
    await Promise.all(isShown ? [showing, readVirtualFolders()] : [showing]);
}

export async function openReferenceInNewTab(referenceNoteId) {
    if (typeof referenceNoteId !== 'string' || referenceNoteId.length === 0) {
        throw new Error('openReferenceInNewTab requires referenceNoteId');
    }
    return openReferenceQueryInNewTabWithContext(
        referenceNoteId,
        'reference.link_open_tab',
        false,
        'source',
    );
}

/** An AI answer's references: one of them ('reference') or all of them ('references'). */
export async function openReferenceQueryInNewTab(referenceQuery, viewKind) {
    if (typeof referenceQuery !== 'string' || referenceQuery.length === 0) {
        throw new Error('openReferenceQueryInNewTab requires referenceQuery');
    }
    if (!AI_REFERENCE_VIEW_KINDS.has(viewKind)) {
        throw new Error('openReferenceQueryInNewTab requires an AI reference viewKind');
    }
    return openReferenceQueryInNewTabWithContext(
        referenceQuery,
        'reference.collection_open_tab',
        true,
        viewKind,
    );
}

export async function openBacklinksInNewTab(sourceNoteId) {
    const payload = await NotesAPI.fetchBacklinks(sourceNoteId, null);
    const query = buildBacklinksQuery(payload, sourceNoteId);
    if (query === '') {
        ErrorHandler.showInfoBanner('No notes reference this source anymore.', NO_BACKLINKS_BANNER_SECONDS * MS_PER_SECOND);
        return;
    }
    await openReferenceQueryInNewTabWithContext(query, 'reference.backlinks_open_tab', false, 'backlinks');
}

async function openReferenceQueryInNewTabWithContext(
    rawReferenceQuery,
    context,
    replaceActiveReference,
    viewKind,
) {
    if (typeof replaceActiveReference !== 'boolean') {
        throw new Error('Reference navigation requires replacement policy');
    }
    // The view is kept as the tab's search reads it, so the server can tell it still runs.
    const queryAnalysis = analyzeSearchQueryInput(rawReferenceQuery);
    if (!queryAnalysis.isComplete) {
        throw new Error('Reference navigation query must be a complete search query');
    }
    const referenceQuery = queryAnalysis.normalizedText;
    // The same AI references clicked again while they are shown: already there.
    if (
        replaceActiveReference
        && isViewingReferenceSource()
        && getActiveReferenceViewKind() === viewKind
        && getActiveReferenceSourceQuery() === referenceQuery
    ) {
        return ModeContext.activeTabId;
    }
    // A reference already open on this path: back to its level, with no new tab
    // (docs/ui/references.md, Reference views). The view shown now: already there.
    if (!replaceActiveReference) {
        const levelTabId = findReferenceLevelOnActivePath(referenceQuery, viewKind);
        if (levelTabId === ModeContext.activeTabId) {
            return levelTabId;
        }
        if (levelTabId !== '') {
            await navigateWithReferenceSlide('back', () => returnToReferenceLevel(levelTabId));
            return levelTabId;
        }
    }
    // Following another reference drops the pages that were forward, as a browser does.
    clearForwardReferencePages(getActiveSearchContextTabId());
    let resultTabId = '';
    await navigateWithReferenceSlide('forward', async () => {
        resultTabId = await openReferenceQueryBehindTransition(
            referenceQuery,
            context,
            replaceActiveReference,
            viewKind,
        );
        return resultTabId !== '';
    });
    return resultTabId;
}

/**
 * Run a reference navigation behind a still copy of the view it leaves, then show
 * the result: the column slides (forward: left, back: right) and the chip grows in
 * or out. navigate resolves to false when it did not navigate after all.
 */
async function navigateWithReferenceSlide(direction, navigate) {
    beginReferenceViewTransition(direction);
    let hasNavigated = false;
    await navigate().then((result) => {
        hasNavigated = result;
    }).finally(() => {
        // A navigation that stopped or failed leaves the view as it was.
        if (hasNavigated !== true && isReferenceViewTransitionPending()) {
            cancelReferenceViewTransition();
        }
    });
    if (typeof hasNavigated !== 'boolean') {
        throw new Error('A reference navigation must say whether it navigated');
    }
    if (!hasNavigated) {
        return false;
    }
    // A reference view opened from a folder context keeps the tree; back at a search, it closes.
    showFolderOfActiveContext();
    const isReferenceView = isViewingReferenceSource();
    // Back at the search, the input fades in with its text; into a reference view, it
    // fades out with the text it had and is emptied once out of sight.
    playReferenceViewTransition(() => {
        if (!isReferenceView) {
            syncSearchInputField();
        }
        updateReferenceSourceIndicator();
    }, () => {
        if (isReferenceView) {
            syncSearchInputField();
        }
    });
    return true;
}

async function openReferenceQueryBehindTransition(
    referenceQuery,
    context,
    replaceActiveReference,
    viewKind,
) {
    // A later AI reference replaces the AI references being viewed: no new level.
    if (
        replaceActiveReference
        && isViewingReferenceSource()
        && AI_REFERENCE_VIEW_KINDS.has(getActiveReferenceViewKind())
    ) {
        replaceActiveReferenceNavigationQuery(referenceQuery, viewKind);
        await runReferenceSearchInActiveTab(referenceQuery, context);
        return ModeContext.activeTabId;
    }

    const sourceTabId = ModeContext.activeTabId;
    // Taken as the user finished it, with a quote still open closed.
    closeOpenSearchQuote();
    if (ModeContext.isEditing) {
        await actionSaveAndExitEditingWithoutRefreshing();
    }
    const originScope = captureReferenceOriginScopeForActiveTab();
    if (isAtTabLimit()) {
        return '';
    }
    const newTabId = await openTab({
        change: { kind: 'open-reference', fields: { fromTabId: sourceTabId, referenceQuery, viewKind, originScope } },
        context,
        // The page is registered before any tab activation renders its search field.
        beforeShown: pageTabId => pushReferenceNavigationEntry(sourceTabId, pageTabId, referenceQuery, originScope, viewKind),
    });
    if (newTabId !== '') {
        await actionEnterSearchMode();
    }
    return newTabId;
}

// Another AI reference in the page shown: its search and the page's record go with the list.
async function runReferenceSearchInActiveTab(referenceQuery, context) {
    const query = completeSearch(referenceQuery);
    // Opening the same reference from the same tab can leave the search query unchanged.
    if (ModeContext.searchQuery !== query) {
        ModeContext.setSearchQuery(query);
    }
    syncSearchInputField();
    updateSearchContextsList();

    await actionEnterSearchMode();
    ModeContext.clearActiveTabDiffCacheForSearchExecution(query);
    ModeContext.resetRootTracking({ clear: true });
    window.scrollTo(0, 0);
    // Reference navigation can run while the active tab is already scrolled to top.
    if (ModeContext.getTabScrollPosition(ModeContext.activeTabId) !== 0) {
        ModeContext.updateActiveTabScroll(0);
    }
    // updateActiveTabScroll and resetRootTracking leave anchors null.
    if (ModeContext.getTabScrollAnchor(ModeContext.activeTabId) !== null) {
        ModeContext.updateActiveTabScrollAnchor(null);
    }
    // resetRootTracking clears the root anchor for the reference search.
    if (ModeContext.getRootAnchorId() !== null) {
        ModeContext.setRootAnchorId(null);
    }
    const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
    await actionRefreshAndMaybeSelect({
        startedAt: performance.now(),
        context,
        animateNoteChanges: false,
        contextChange: { changes: [], startsAfresh: false, receive: () => {} },
    });
}

// A search as the server keeps it. One the app makes itself is always complete.
function completeSearch(query) {
    const analysis = analyzeSearchQueryInput(query);
    if (!analysis.isComplete) {
        throw new Error('A search the app opens must be a complete search query');
    }
    return analysis.normalizedText;
}

function focusSearchInputAtEnd() {
    const searchInput = document.getElementById('search-input');
    if (!(searchInput instanceof HTMLInputElement)) {
        throw new Error('search-input missing from DOM');
    }
    searchInput.focus();
    searchInput.setSelectionRange(searchInput.value.length, searchInput.value.length);
}

async function moveTabContext(tabId, hoveredTabId) {
	if (ModeContext.isEditing) {
		await actionSaveAndExitEditingWithoutRefreshing();
	}
    if (typeof tabId !== 'string' || tabId.length === 0) {
        throw new Error('tabId is required for tab reorder');
    }
    if (typeof hoveredTabId !== 'string' || hoveredTabId.length === 0) {
        throw new Error('hoveredTabId is required for tab reorder');
    }

    const tabOrder = ModeContext.tabOrder;
    if (!Array.isArray(tabOrder) || tabOrder.length === 0) {
        throw new Error('ModeContext.tabOrder must be a non-empty array');
    }
    if (tabOrder.length === 1) {
        return;
    }

    if (!tabOrder.includes(tabId)) {
        throw new Error(`tabOrder missing dragged tab: ${tabId}`);
    }
    if (!tabOrder.includes(hoveredTabId)) {
        throw new Error(`tabOrder missing hovered tab: ${hoveredTabId}`);
    }
    if (tabId === hoveredTabId) {
        return;
    }

    const currentScroll = Math.max(0, Math.round(window.scrollY));
    // Reordering tabs can be requested without the page moving first.
    if (ModeContext.getTabScrollPosition(ModeContext.activeTabId) !== currentScroll) {
        ModeContext.updateActiveTabScroll(currentScroll);
    }
    const nextScrollAnchor = computeScrollAnchor({ anchorBias: 'auto' });
    // Reordering tabs can snapshot a view with no root anchor, leaving both anchors null.
    if (!areScrollAnchorsEqual(ModeContext.getTabScrollAnchor(ModeContext.activeTabId), nextScrollAnchor)) {
        ModeContext.updateActiveTabScrollAnchor(nextScrollAnchor);
    }

    ModeContext.moveTabToHoveredSlot(tabId, hoveredTabId);
    updateSearchContextsList();
    // The move is asked for by name; the copy that follows carries this view's scroll.
    await moveTabOnServer(tabId, hoveredTabId);
    await persistTabStateSnapshot();
}

/**
 * These tabs closed, in this order: a search context with its reference pages. When the one shown is
 * among them, the switch to its neighbour closes them all in one request.
 */
async function closeTabs(tabIds) {
    if (!Array.isArray(tabIds) || tabIds.length === 0) {
        throw new Error('closeTabs requires the tabs to close');
    }
    if (ModeContext.tabOrder.length <= tabIds.length) {
        return;
    }
    for (const tabId of tabIds) {
        if (!Object.hasOwn(ModeContext.tabs, tabId)) {
            throw new Error(`Cannot delete missing tab: ${tabId}`);
        }
    }
    if (tabIds.includes(ModeContext.activeTabId)) {
        await switchToTabContext(tabShownAfterClosing(tabIds), { closes: tabIds });
        return;
    }
    if (ModeContext.isEditing) {
        await actionSaveAndExitEditingWithoutRefreshing();
    }
    await settleViewRequestsBeforeTabChange();
    snapshotActiveTabScrollState();
    await persistTabStateSnapshot();
    for (const tabId of tabIds) {
        clearCachedNotesDomForTab(tabId);
        const response = await deleteTabOnServer(tabId);
        await settleViewRequestsBeforeTabChange();
        ModeContext.hydrateTabState(response, { preserveActiveRootTracking: true });
    }
    syncSearchInputField();
    updateSearchContextsList();
}

// The tab after the one shown, once these are closed one by one; at the end of the row, the one
// before it. The server picks the same way (tab_state.py, delete_tab).
function tabShownAfterClosing(tabIds) {
    let shown = ModeContext.activeTabId;
    let order = [...ModeContext.tabOrder];
    for (const tabId of tabIds) {
        const index = order.indexOf(tabId);
        order = order.filter(other => other !== tabId);
        if (shown === tabId) {
            shown = order[Math.min(index, order.length - 1)];
        }
    }
    return shown;
}

/** ▶ on a reference page: forward again to the page last gone back from, as it was left. */
export async function navigateForwardReference() {
    if (!isViewingReferenceSource()) {
        return false;
    }
    const page = popForwardReferencePage(getActiveSearchContextTabId());
    if (page === null) {
        return false;
    }
    return navigateWithReferenceSlide('forward', async () => {
        const pageTabId = await openReferenceQueryBehindTransition(page.referenceQuery, 'reference.forward', false, page.viewKind);
        if (pageTabId === '') {
            return false;
        }
        // Where the page was left: a new hidden tab shows it, scrolled back to the same place.
        window.scrollTo(0, page.scrollY);
        const scrollY = Math.max(0, Math.round(window.scrollY));
        if (ModeContext.getTabScrollPosition(ModeContext.activeTabId) !== scrollY) {
            ModeContext.updateActiveTabScroll(scrollY);
        }
        await persistTabStateSnapshot();
        return true;
    });
}

/** ← on the chip, or Escape: back one level, to where the user left it. */
export async function navigateBackFromReferenceContext() {
    if (!isViewingReferenceSource()) {
        return false;
    }
    return navigateWithReferenceSlide('back', () => leaveActiveReferenceLevel());
}

/** × on the chip: back to the search the reference views started from, at any depth. */
export async function navigateToReferenceOrigin() {
    if (!isViewingReferenceSource()) {
        return false;
    }
    return navigateWithReferenceSlide('back', () => leaveActiveReferenceChain());
}

function requireCloseReferenceTabOnBack() {
    if (
        !CONFIG.REFERENCE_NAVIGATION
        || typeof CONFIG.REFERENCE_NAVIGATION.CLOSE_REF_TAB_ON_BACK !== 'boolean'
    ) {
        throw new Error('CONFIG.REFERENCE_NAVIGATION.CLOSE_REF_TAB_ON_BACK must be a boolean');
    }
    return CONFIG.REFERENCE_NAVIGATION.CLOSE_REF_TAB_ON_BACK;
}

async function leaveActiveReferenceChain() {
    clearForwardReferencePages(getActiveSearchContextTabId());
    const chain = popActiveReferenceChain();
    const originTabId = chain[0].fromTabId;
    if (typeof originTabId !== 'string' || originTabId.length === 0) {
        throw new Error('Reference chain missing its origin tab');
    }
    if (!ModeContext.tabs[originTabId]) {
        return false;
    }

    await switchToTabContext(originTabId, {
        animateNoteChanges: false,
        closes: [...pagesToClose(chain), ...leftOverPagesOfContext(originTabId)],
    });
    updateReferenceSourceIndicator();
    return true;
}

// The tabs of the reference pages just gone back from, those another view has not closed already.
function pagesToClose(entries) {
    if (!requireCloseReferenceTabOnBack()) {
        return [];
    }
    return entries.map(entry => entry.toTabId).filter(pageTabId => Object.hasOwn(ModeContext.tabs, pageTabId));
}

/**
 * Back at a search context's search: any reference pages still open from it close. Tabs saved
 * before a context kept its page (2026-11-14) can hold older ways of pages from it; left open,
 * the next ◀ or ⏮ would land on one of those instead of the search. Asked once the pages gone back
 * from have left the record.
 */
function leftOverPagesOfContext(contextTabId) {
    return getReferencePageTabsForContext(contextTabId).filter(pageTabId => Object.hasOwn(ModeContext.tabs, pageTabId));
}

/** Back to a level further up the active reference path, closing the levels after it. */
async function returnToReferenceLevel(levelTabId) {
    const shownScrollY = Math.max(0, Math.round(window.scrollY));
    const activeTabId = ModeContext.activeTabId;
    const contextTabId = getActiveSearchContextTabId();
    const left = popReferenceLevelsAbove(levelTabId);
    // The pages left become forward, the furthest first: popReferenceLevelsAbove gives the page
    // shown now first.
    pushForwardReferencePages(contextTabId, left.map((entry) => ({
        referenceQuery: entry.referenceQuery,
        viewKind: entry.viewKind,
        scrollY: entry.toTabId === activeTabId ? shownScrollY : ModeContext.getTabScrollPosition(entry.toTabId),
    })));
    if (!ModeContext.tabs[levelTabId]) {
        return false;
    }

    await switchToTabContext(levelTabId, { animateNoteChanges: false, closes: pagesToClose(left) });
    updateReferenceSourceIndicator();
    return true;
}

async function leaveActiveReferenceLevel() {
    const shownScrollY = Math.max(0, Math.round(window.scrollY));
    const contextTabId = getActiveSearchContextTabId();
    const entry = popReferenceNavigationEntryForActiveTab();
    if (entry === null) {
        return false;
    }
    if (getReferenceViewKindForTab(entry.fromTabId) === '') {
        // Back at the search: the path ends there, with nothing forward.
        clearForwardReferencePages(contextTabId);
    } else {
        pushForwardReferencePages(contextTabId, [{
            referenceQuery: entry.referenceQuery, viewKind: entry.viewKind, scrollY: shownScrollY,
        }]);
    }

    const fromTabId = entry.fromTabId;
    const toTabId = entry.toTabId;
    if (typeof fromTabId !== 'string' || fromTabId.length === 0) {
        throw new Error('Reference back entry missing fromTabId');
    }
    if (typeof toTabId !== 'string' || toTabId.length === 0) {
        throw new Error('Reference back entry missing toTabId');
    }
    if (!ModeContext.tabs[fromTabId]) {
        return false;
    }

    await switchToTabContext(fromTabId, {
        animateNoteChanges: false,
        closes: [...pagesToClose([entry]), ...(fromTabId === contextTabId ? leftOverPagesOfContext(contextTabId) : [])],
    });

    updateReferenceSourceIndicator();
    return true;
}

// The server closed reference pages whose notes were all deleted (tab_state.py,
// close_pages_whose_notes_are_gone): the tabs, the list and the view take its state, so `foo > bar`
// reads `foo`, and a closed page shown gives way to the search it was opened from (2026-11-14).
export async function adoptClosedReferencePages() {
    await settleViewRequestsBeforeTabChange();
    const shownBefore = ModeContext.activeTabId;
    // Where each tab was left reaches the server first (it takes a save still naming the closed
    // pages): scroll is saved about once a second, and the search would come back at the top.
    snapshotActiveTabScrollState();
    await persistTabStateSnapshot();
    await reloadTabsWithNoViewRequestInFlight();
    const isShowingAnotherTab = ModeContext.activeTabId !== shownBefore;
    // Read before the notes change: emptying the page lets the window fall to the top, and the
    // scroll watcher would take that for where the search was left.
    const searchLeftAtY = ModeContext.getTabScrollPosition(ModeContext.activeTabId);
    if (isShowingAnotherTab) {
        // The page shown closed: the search it was opened from, where it was left. Placed before
        // the refresh, as a switch of contexts does: the refresh holds what is on screen in place,
        // and a restore after it was undone by that hold (the reference-views browser suite).
        clearActiveNotesDom();
        restoreNotesDomForTab(ModeContext.activeTabId);
        if (ModeContext.getTabScrollPosition(ModeContext.activeTabId) !== searchLeftAtY) {
            ModeContext.updateActiveTabScroll(searchLeftAtY);
        }
        ModeContext.restoreScrollForActiveTabNow();
    }
    syncSearchInputField();
    updateSearchContextsList();
    updateReferenceSourceIndicator();
    const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
    await actionRefreshAndMaybeSelect({ context: 'reference-pages-closed', animateNoteChanges: false });
}

// What the context shown decides about the notes: its search, sort and filters, shared by every view.
function shownContextSettings() {
    return JSON.stringify({
        tabId: ModeContext.activeTabId,
        search: ModeContext.searchQuery,
        sort: ModeContext.activeTabSortMode,
        dates: getActiveDateFilter(),
        files: getActiveFileFilterKind(),
        untagged: ModeContext.isUntaggedView,
    });
}

/**
 * Whether the server's answer says tabId was deleted by another view before this one heard of it
 * (tab_state.py answers such a request "no change", whatever it asked; agreed 2026-11-18). The
 * caller then does nothing more: there is no error to show for a context the user no longer has,
 * and this view takes the list within a second, as it hears of any delete (live-changes-service.js).
 */
export function wasTabDeletedElsewhere(response, tabId) {
    if (!response || typeof response !== 'object' || !response.tabs || typeof response.tabs !== 'object') {
        throw new Error('Server did not return tab-state payload');
    }
    if (typeof tabId !== 'string' || tabId.length === 0) {
        throw new Error('wasTabDeletedElsewhere requires the tab asked about');
    }
    return response.changed === false && !Object.hasOwn(response.tabs, tabId);
}

// Another view changed the search contexts every view shares (multi-view editing step 3, cases 11
// to 14): the tab row takes the list. When the context shown here was deleted, this view moves to
// its neighbour (the server chose it, as a delete here does); when its search, sort or filters
// changed, the list shows the new results from the top, as if chosen here. Typing is saved first in
// both. A change to another context changes only its label.
export async function adoptSharedSearchContexts() {
    await settleViewRequestsBeforeTabChange();
    const shownBefore = ModeContext.activeTabId;
    const settingsBefore = shownContextSettings();
    const searchInput = document.getElementById('search-input');
    if (!(searchInput instanceof HTMLInputElement)) {
        throw new Error('search-input missing from DOM');
    }
    const searchBoxBefore = searchInput.value;
    // Where this view was left reaches the server first; the server keeps any search another
    // view changed (tab_state.py, update).
    snapshotActiveTabScrollState();
    await persistTabStateSnapshot();
    await reloadTabsWithNoViewRequestInFlight();
    updateSearchContextsList();
    const isShowingAnotherTab = ModeContext.activeTabId !== shownBefore;
    // A search typed while this fetched stands (interaction principle 2: only the user's action
    // changes the screen). The answer holds the search as it was before the typing, so the box is
    // taken as typing again: the search it holds runs as any typed search does. Found 2026-11-15:
    // the box was cleared while the contexts were fetched after an AI answer, and the list kept
    // the old search under an empty box. A context deleted meanwhile takes its typed text with it.
    // A box that reads as the view now does was changed by a choice, not by typing: Untagged
    // turned on meanwhile empties it, and taking that for typing turned Untagged off again (the
    // live-changes suite, 2026-11-17).
    const boxAsTheViewReads = resolveSearchInputDisplayQuery(
        ModeContext.searchQuery, ModeContext.isUntaggedView, isViewingReferenceSource(),
    );
    const wasTypedMeanwhile = searchInput.value !== searchBoxBefore && searchInput.value !== boxAsTheViewReads;
    if (!isShowingAnotherTab && wasTypedMeanwhile) {
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        return;
    }
    if (!isShowingAnotherTab && shownContextSettings() === settingsBefore) {
        return;
    }
    // The notes shown change: the note being edited is saved and left first, as a switch does.
    if (ModeContext.isEditing) {
        await actionSaveAndExitEditingWithoutRefreshing();
    }
    if (isShowingAnotherTab) {
        const searchLeftAtY = ModeContext.getTabScrollPosition(ModeContext.activeTabId);
        clearActiveNotesDom();
        restoreNotesDomForTab(ModeContext.activeTabId);
        if (ModeContext.getTabScrollPosition(ModeContext.activeTabId) !== searchLeftAtY) {
            ModeContext.updateActiveTabScroll(searchLeftAtY);
        }
        ModeContext.restoreScrollForActiveTabNow();
        // A context this view never showed (another view made it) runs its search, from the top.
        const isSearchNewHere = ModeContext.getExecutedSearchQuery(ModeContext.activeTabId) !== ModeContext.searchQuery;
        ModeContext.clearActiveTabDiffCacheForSearchExecution(ModeContext.searchQuery);
        syncSearchInputField();
        updateReferenceSourceIndicator();
        const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
        await actionRefreshAndMaybeSelect({
            context: 'context-deleted-elsewhere', animateNoteChanges: false, scrollToTopAfterRender: isSearchNewHere,
        });
        return;
    }
    ModeContext.clearActiveTabDiffCacheForSearchExecution(ModeContext.searchQuery, { forceClear: true });
    syncSearchInputField();
    const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
    await actionRefreshAndMaybeSelect({
        context: 'context-changed-elsewhere', animateNoteChanges: false, scrollToTopAfterRender: true,
    });
}

// After Rename tag renamed a tag in search contexts' searches (rename_tag.py): the tabs, the search box
// and the list of search contexts show the new name, and the view runs the renamed search.
export async function adoptRenamedSearches() {
    await reloadTabsWithNoViewRequestInFlight();
    ModeContext.clearActiveTabDiffCacheForSearchExecution(ModeContext.searchQuery, { forceClear: true });
    syncSearchInputField();
    updateSearchContextsList();
    const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
    await actionRefreshAndMaybeSelect({ context: 'rename-tag', animateNoteChanges: false });
}

function syncSearchInputField() {
    const searchInput = document.getElementById('search-input');
    if (!searchInput) {
        return;
    }
    // A reference navigation keeps the bar as the user left it until it plays.
    if (isReferenceViewTransitionPending()) {
        return;
    }

    const activeQuery = ModeContext.searchQuery;
    if (typeof activeQuery !== 'string') {
        throw new Error('ModeContext.searchQuery must be a string');
    }

    syncSearchInputValue(
        searchInput,
        resolveSearchInputDisplayQuery(
            activeQuery,
            ModeContext.isUntaggedView,
            isViewingReferenceSource(),
        ),
    );
    // A search another view is typing cannot be typed here (multi-view step 4).
    showSearchLock();
}
