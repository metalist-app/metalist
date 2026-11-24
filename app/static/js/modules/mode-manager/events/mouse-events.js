import { isCopyOfNoteEditedInWindow, startDraggingInWindow, stopDraggingInWindow } from '../../editing-surface.js';
import { half } from '../../half.js';
import { ApplicationState } from '../../application-state.js';
import { rethrowUnexpectedError } from '../../expected-errors.js';
import { TypeAhead } from '../services/type-ahead-service.js';
import { navigateToFootnoteWithExpansion } from '../services/footnote-navigation-service.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { createNote, collapseNote, expandNote, getShellRun, moveNoteToSiblingPosition, indentNote, outdentNote, setEmbeddedNoteCollapse, toggleMarkdownCallout, toggleMarkdownFold, toggleMarkdownTask, toggleTodoDone, runShellNote } from '../actions/note-actions.js';
import { actionSelectNote, actionDeselectNote, actionSwitchNotes } from '../actions/selection-actions.js';
import { captureClickAnchor } from '../services/viewport-hold-service.js';
import { actionEnterSearchMode, actionExitSearchMode } from '../actions/search-actions.js';
import { DOMUtils } from '../../dom-utils.js'; 
import { normalizeTagBarForNewTag, placeTagBarCaretAfterLastTag } from '../services/tag-bar-service.js';
import { updateTagSuggestions } from '../services/tag-suggestions-service.js';
import { selectTagOnDoubleClick } from '../services/tag-input-selection-service.js';
import { selectUuidOnDoubleClick } from '../services/uuid-double-click-service.js';
import { openDiagramEditor, resolveDiagramTarget } from '../../excalidraw/excalidraw-actions.js';
import { unlessDiagramEditorOpen } from '../../excalidraw/excalidraw-editor-state.js';
import {
    hideSearchSuggestionsForSearchContextHover,
    hideSearchSuggestionsForSearchContextPointerMove,
} from '../services/search-suggestions-service.js';
import {
    hideSearchContextsOverlay,
    hideSearchContextsOverlayForPointerMove,
} from '../services/search-contexts-overlay-service.js';
import { CommandGate } from '../services/command-gate-service.js';
import { showLinkedText } from '../services/find-in-list-service.js';
import { handleValueButtonClick, VALUE_BUTTONS_SELECTOR } from '../services/value-buttons-service.js';
import { deleteEditedNoteAskingIfReferenced } from '../services/referenced-note-removal-service.js';
import { actionSaveNote } from '../actions/content-actions.js';
import { CommandPalette } from '../../command-palette/command-palette-controller.js';
import { NotesAPI } from '../../api-client.js';
import { isContextMenuInteractionTarget } from '../../context-menu/context-menu-target-service.js';
import { downloadEmailAttachment, downloadFileReference } from '../services/file-reference-service.js';
import { openFileViewer, opensInViewer } from '../services/file-viewer-service.js';
import { FILE_BUTTON, FILE_CLICK, decideFileClick, fileButtonOf } from '../services/file-click-policy-service.js';
import { REFERENCE_CLICK, REFERENCE_LINK, decideReferenceClick } from '../services/reference-click-policy-service.js';
import { TASK_BOX_PRESS, decideTaskBoxPress } from '../services/task-box-press-policy-service.js';
import { NOTE_SHELL_PRESS, decideNoteShellPress, opensNote } from '../services/note-shell-press-policy-service.js';
import {
    CONTROL_CLICK, VIEW_CHIP_CLICK, VIEW_CHIP_PART,
    decideEmbedArrowPress, decideGallerySwitchClick, decideShellRunClick, decideViewChipClick,
} from '../services/control-click-policy-service.js';
import {
    FOLD_ARROW, FOLD_ARROW_PRESS, decideChildrenDotsClick, decideFoldArrowAction, decideFoldArrowPress,
} from '../services/fold-arrow-policy-service.js';
import {
    ROBOT_EDIT, decideOutsidePress, decideRobotEdit, decideSearchFieldPress,
} from '../services/page-press-policy-service.js';
import { FOLD_TITLE_CLICK, decideFoldTitleClick } from '../services/fold-title-click-policy-service.js';
import { VALUE_CLICK, decideCopyableClick, decideEmailClick } from '../services/value-click-policy-service.js';
import {
    SEARCH_LINK_GOES, VIEW_LINK, VIEW_LINK_CLICK, decideSearchLinkTarget, decideViewLinkClick,
} from '../services/view-link-click-policy-service.js';
import { zoomGallery } from '../services/image-context-menu-action-service.js';
import {
    galleryElementOf, galleryNoteIdOf, goToGalleryItem, isGalleryNoteListed, toggleGalleryOutline,
} from '../services/gallery-view-service.js';
import { toggleSearchEmbedFold } from '../services/search-embed-service.js';
import { playMediaFile } from '../services/media-player-service.js';
import { parseDecimalInteger } from '../../decimal-integer.js';
import { revealRedactedNoteWithScrollPreservation } from '../services/search-redaction-reveal-service.js';
import { resolveVerticalSiblingDropDestination, updateMoveDragGestureState } from '../services/note-drag-service.js';
import { hideNoteDragIndicators, renderNoteDragIndicators } from '../services/note-drag-indicator-service.js';
import { dropNoteOnFolder, noteDropAt, showNoteDropTarget } from '../services/virtual-folders-service.js';
import { isRootReorderLocked } from '../services/root-sort-service.js';
import {
    isViewModeNoteDisclosureToggle,
    viewModeCalloutTitleAt,
    isViewModeNoteLink,
    resolveNonContentNoteSelectionTarget,
} from '../services/note-click-target-service.js';
import {
    SHELL_CLOSE_SELECTOR,
    SHELL_RUNNING_CLASS,
    SHELL_SELECTOR,
    ensureShellOutputElement,
    ensureShellOutputStructure,
    renderShellError,
    renderShellSnapshot,
    NO_EXIT_CODE,
} from '../services/shell-output-service.js';
import {
    navigateBackFromReferenceContext,
    navigateForwardReference,
    navigateToReferenceOrigin,
    openReferenceInNewTab,
    openReferenceQueryInNewTab,
    openBacklinksInNewTab,
    openSearchInNewSearchContext,
    switchToTabContext,
} from './keyboard-events.js';


const moduleState = ApplicationState.createFields('mouse-events', {
    selectionDragContext: null,
    ignoreClickAfterSelectionDrag: null,
    moveDragContext: null,
    ignoreClickAfterMoveDrag: null,
    // While a note is dragged in a floating window: its scrolling area and scroll listener.
    windowDragScroll: null,
    ignoreClickAfterMouseDownAction: null,
    // The timer of a single click on a rendered diagram, waiting out the double-click window.
    pendingDiagramClickEdit: null,
});


const MOVE_DRAG_COMMIT_THRESHOLD_PX = 20;
// A single click on a rendered diagram edits its note only once a second click,
// which would make it a double-click (open the diagram editor), can no longer come.
// Browsers do not expose the system's double-click speed; this covers most.
const DIAGRAM_SINGLE_CLICK_EDIT_DELAY_MS = 400;
const MOVE_DRAG_COMMIT_THRESHOLD_SQ = MOVE_DRAG_COMMIT_THRESHOLD_PX * MOVE_DRAG_COMMIT_THRESHOLD_PX;
// The cursor icon shown for each drag direction.
const DRAG_DIRECTION_ICONS = { up: 'up', down: 'down', right: 'indent', left: 'outdent' };
const CREDENTIAL_VALUE_SELECTOR = '.meta-credential-value';
const EMAIL_VALUE_SELECTOR = '.meta-email-value';
const STATUS_TOGGLE_SELECTOR = '.meta-status-toggle';
// A task's box in a Markdown note (- [ ] milk).
const MARKDOWN_TASK_TOGGLE_SELECTOR = '.meta-markdown-task-toggle';
// The arrow of a note shown inside an embed (![[UUID]]).
const EMBED_COLLAPSE_TOGGLE_SELECTOR = '.note-embed-collapse-toggle[data-embed-collapse-note-id]';
const CREDENTIAL_COPY_CLASS = 'meta-credential-copied';
const COPYABLE_SELECTOR = '.meta-copyable';
const COPYABLE_COPY_CLASS = 'meta-copyable-copied';
const COLLAPSED_CHILDREN_INDICATOR_SELECTOR = '.note-collapsed-children-indicator';
const TAG_PROPOSAL_ACTION_SELECTOR = '.note-tag-proposal-action';
const SHELL_RUN_TIMEOUT_SECONDS = 0;
const SHELL_POLL_INTERVAL_MS = 250;
// The click a browser fires on release after a drag is ignored for this long.
const CLICK_AFTER_DRAG_IGNORE_MS = 500;
// A drag in a floating window scrolls the window when the pointer is this near its top or
// bottom edge, by this much at each move of the pointer.
const WINDOW_DRAG_EDGE_PX = 24;
const WINDOW_DRAG_SCROLL_STEP_PX = 12;
const INDENT_DROP_LINE_MIN_WIDTH_PX = 24;
// How many elements under a press the log names, innermost first.
const PRESS_PATH_LOG_DEPTH = 6;
// The length of the meta-credential-copied animation in main.css (0.7s).
const COPY_FEEDBACK_ANIMATION_MS = 700;
const copyFeedbackTimers = ApplicationState.createWeakCollection('copyFeedbackTimers', 'map');

export function initMouseEvents() {
    // While the full-screen diagram editor is open, every pointer event belongs to Excalidraw.
    const listen = (type, handler, options) => document.addEventListener(type, unlessDiagramEditorOpen(handler), options);
    listen('mousedown', beginMouseGesture, { capture: true });
    listen('pointercancel', cancelMouseGesture, { capture: true });
    window.addEventListener('blur', cancelMouseGesture);
    listen('mousedown', handleCollapseToggleMouseDown, { capture: true });
    listen('mousedown', handleImmediateMouseDown, { capture: true });
    listen('mousedown', handleMoveDragMouseDown, { capture: true });
    listen('dragstart', preventViewedPictureDrag, { capture: true });
    listen('mousemove', handleMoveDragMouseMove, { capture: true });
    listen('scroll', handleMoveDragScroll, { capture: true, passive: true });
    listen('mousemove', handleSearchSuggestionsPointerMove, { capture: true, passive: true });
    listen('mousemove', handleSearchContextsPointerMove, { capture: true, passive: true });
    listen('mouseup', handleMoveDragMouseUp, { capture: true });
    listen('mousedown', handleSelectionDragMouseDown, { capture: true });
    listen('mouseup', handleSelectionDragMouseUp, { capture: true });
    listen('click', handleClick, { capture: true });
    listen('dblclick', selectTagOnDoubleClick, { capture: true });
    listen('dblclick', selectUuidOnDoubleClick, { capture: true });
    listen('dblclick', handleDiagramDoubleClick, { capture: true });
    listen('mouseover', handleMouseOver, { capture: true });
    listen('mouseout', handleMouseOut, { capture: true });

    Logger.logInit('Mouse events handler');
}


// Whether a click on `noteElement` is in the note being edited: not when it is the list's copy
// of a note edited in a floating window, where a click moves the editing to the list.
function isEditedHere(noteId, noteElement) {
    return ModeContext.isEditingNote(noteId) && !isCopyOfNoteEditedInWindow(noteElement);
}
function handleDiagramDoubleClick(event) {
    if (event.button !== 0) {
        return;
    }
    const diagram = resolveDiagramTarget(event.target);
    if (diagram === null) {
        return;
    }
    // Full-screen and floating note views are read-only.
    if (event.target.closest('.note-fullscreen-overlay, .floating-note-window')) {
        return;
    }
    // The first click of this double-click is waiting to edit the note: it does not.
    cancelPendingDiagramClickEdit();
    event.preventDefault();
    event.stopPropagation();
    void openDiagramEditor(diagram.fileId, diagram.hostNoteId);
}

// A single click on a rendered diagram edits its note, as a click on its text does,
// once the double-click window has passed. Editing shows the note's source, where the
// diagram is only its reference, so starting at once would take the diagram away from
// the second click of a double-click. The clicked spot is captured now, before anything
// changes, as for any click into a note.
function scheduleDiagramClickEdit(event) {
    cancelPendingDiagramClickEdit();
    const noteContent = event.target.closest('.note-content');
    if (!(noteContent instanceof HTMLElement)) {
        throw new Error('Rendered diagram is outside note content');
    }
    const noteElement = noteContent.closest('.note');
    if (!(noteElement instanceof HTMLElement)) {
        throw new Error('Rendered diagram note content has no note');
    }
    const noteId = noteElement.dataset.noteId;
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('Rendered diagram note is missing data-note-id');
    }
    const enterEditOptions = {
        initialCaretVisibility: 'visible',
        clickAnchor: captureClickAnchor(noteElement, event.clientX, event.clientY),
    };
    moduleState.pendingDiagramClickEdit = window.setTimeout(() => {
        moduleState.pendingDiagramClickEdit = null;
        if (isEditedHere(noteId, noteElement)) {
            return;
        }
        if (ModeContext.isSearching) {
            actionExitSearchMode();
        }
        if (ModeContext.currentNoteId) {
            void CommandGate.run('mouse.diagram_switch_note', async () => {
                await actionSwitchNotes(noteId, enterEditOptions);
            });
        } else {
            void CommandGate.run('mouse.diagram_select_note', async () => {
                await actionSelectNote(noteId, enterEditOptions);
            });
        }
    }, DIAGRAM_SINGLE_CLICK_EDIT_DELAY_MS);
}

function cancelPendingDiagramClickEdit() {
    if (moduleState.pendingDiagramClickEdit === null) {
        return;
    }
    window.clearTimeout(moduleState.pendingDiagramClickEdit);
    moduleState.pendingDiagramClickEdit = null;
}

function beginMouseGesture(event) {
    if (event.button !== 0) return;
    // A new press ends the previous gesture even if DOM replacement, release
    // elsewhere, or leaving the window prevented its click from arriving.
    cancelMouseGesture();
}

function cancelMouseGesture() {
    if (moduleState.moveDragContext?.dragActive) setMoveDragCursorActive(false);
    stopWindowDrag();
    for (const field of [
        'moveDragContext', 'selectionDragContext', 'ignoreClickAfterMoveDrag',
        'ignoreClickAfterSelectionDrag', 'ignoreClickAfterMouseDownAction',
    ]) {
        if (moduleState[field] !== null) moduleState[field] = null;
    }
}

function isShellInteractiveTarget(target) {
    if (!(target instanceof Element)) {
        return false;
    }
    return target.closest(SHELL_CLOSE_SELECTOR) !== null;
}

function stopImmediatePropagationIfAvailable(event) {
    if (typeof event.stopImmediatePropagation === 'function') {
        event.stopImmediatePropagation();
        return;
    }
    event.stopPropagation();
}

function rememberMouseDownHandledClick(target, reason) {
    if (!(target instanceof Node)) {
        throw new Error('rememberMouseDownHandledClick requires target node');
    }
    if (typeof reason !== 'string' || reason.length === 0) {
        throw new Error('rememberMouseDownHandledClick requires reason');
    }
    moduleState.ignoreClickAfterMouseDownAction = {
        target,
        reason,
    };
}

function isRelatedToMouseDownTarget(clickTarget, mouseDownTarget) {
    if (!(clickTarget instanceof Node) || !(mouseDownTarget instanceof Node)) {
        return false;
    }
    if (clickTarget === mouseDownTarget) {
        return true;
    }
    if (clickTarget.contains(mouseDownTarget)) {
        return true;
    }
    if (mouseDownTarget.contains(clickTarget)) {
        return true;
    }
    return false;
}

function consumeClickAfterMouseDownAction(event) {
    const pendingClick = moduleState.ignoreClickAfterMouseDownAction;
    if (!pendingClick) return false;
    moduleState.ignoreClickAfterMouseDownAction = null;
    // Keyboard/programmatic activation is a new action, not a mouse release.
    if (event.detail === 0) return false;
    if (!isRelatedToMouseDownTarget(event.target, pendingClick.target)) {
        return false;
    }

    Logger.logNoop('Click ignored after mousedown action', {
        reason: pendingClick.reason,
    });
    event.preventDefault();
    event.stopPropagation();
    return true;
}

function isMouseDownOutsideEditExclusion(target) {
    if (!(target instanceof Element)) {
        return false;
    }
    if (isContextMenuInteractionTarget(target)) {
        return true;
    }
    return target.closest(
        [
            '.modal',
            '#rich-text-toolbar',
            '#file-reference-input',
            '.note-tag-bar',
            '#search-contexts-list',
            '#reference-source-indicator',
            '#root-sort-indicator',
            '#date-range-indicator',
            // A folder clicked saves and leaves the note itself, then shows the folder: one click.
            '#virtual-folders',
            // The tab opening and closing the tree: when a folder context shows, the view
            // changes and it saves and leaves the note itself; otherwise editing goes on.
            '#virtual-folders-button',
            '#file-filter-indicator',
            '#untagged-view-indicator',
            '#menu-button',
            '#chat-toggle-button',
            // The arrows leave edit mode themselves before going to an end of the list.
            '#scroll-to-top-button',
            '#scroll-to-bottom-button',
            // The card offering a format for a paste acts on the note being edited.
            '.paste-format-offer',
            // App notices (a new release, the backup reminder) act on their own: a button
            // that opens a dialog saves and leaves the note itself, and × leaves it be.
            '.app-notice-stack',
            // The Reminders popup (reminder-surface-service.js) handles its own presses too.
            '#reminder-surface',
            // So do the floating messages (their ×) and the image zoom (its × and backdrop).
            '#floating-messages',
            // And the Password Audit panel: its Go to and Replace… act through their own commands.
            '#password-audit-panel',
            '.image-zoom-overlay',
            '#ai-chat-panel',
            '.add-note',
            '#trash-can',
            '.note-collapse-toggle',
            EMBED_COLLAPSE_TOGGLE_SELECTOR,
            COLLAPSED_CHILDREN_INDICATOR_SELECTOR,
            '.note-reference-link',
            // A search link opens its search, saving and leaving the note being edited first;
            // an embedded search's results open their notes, and its arrow folds it.
            '.note-search-link',
            '.note-search-embed',
            '.note-backlinks-link',
            '.ai-chat-open-all-references',
            // A file linked in text, a card's Open and Download, a player: a click elsewhere on an
            // embedded file's card edits the note (files-shown-not-copied.md §3).
            'button.note-file-reference-link',
            '.note-file-action',
            '.meta-gallery-switch',
            '.note-file-media-embed',
            // A click on a copyable value copies it; a password's eye shows it.
            CREDENTIAL_VALUE_SELECTOR,
            VALUE_BUTTONS_SELECTOR,
            EMAIL_VALUE_SELECTOR,
            COPYABLE_SELECTOR,
            SHELL_SELECTOR,
            SHELL_CLOSE_SELECTOR,
        ].join(',')
    ) !== null;
}

function handleSearchFieldMouseDown(event, searchField) {
    if (!searchField) {
        return false;
    }
    hideSearchContextsOverlay();

    // Decided in page-press-policy-service.js, where every case is tested.
    const { entersSearch } = decideSearchFieldPress({
        isEditing: ModeContext.isEditing,
        isSearching: ModeContext.isSearching,
    });
    if (!entersSearch) {
        return false;
    }

    void CommandGate.run('mouse.enter_search_mode', async () => {
        await actionEnterSearchMode();
    });

    rememberMouseDownHandledClick(searchField, 'search_field');
    Logger.logDebug('Mouse down in search field', {}, Logger.LogCategory.EVENT);
    return true;
}

function handleNoteShellMouseDown(event, noteElement) {
    if (!noteElement) {
        return false;
    }

    const noteId = noteElement.dataset.noteId;
    // What the press does is decided in note-shell-press-policy-service.js, where every case is
    // tested.
    const isEditedInPlace = typeof noteId === 'string' && noteId !== '' && isEditedHere(noteId, noteElement);
    const { action, leavesSearch } = decideNoteShellPress({
        isConnected: ModeContext.isConnected,
        isLoading: ModeContext.isLoading,
        isLocked: noteElement.classList.contains('locked'),
        isHiddenBySearch: noteElement.classList.contains('search-redacted'),
        isSearching: ModeContext.isSearching,
        isEditedHere: isEditedInPlace,
        hasCurrentNote: Boolean(ModeContext.currentNoteId),
        isCaretHiddenInNote: ModeContext.isCaretHidden && Boolean(noteId) && ModeContext.currentNoteId === noteId,
    });
    if (action === NOTE_SHELL_PRESS.PASS) {
        return false;
    }
    if (action === NOTE_SHELL_PRESS.REFUSE_LOCKED) {
        Logger.logNoop('Mousedown on locked note shell ignored', {
            noteId,
            reason: 'note_locked',
        });
        event.preventDefault();
        event.stopPropagation();
        return true;
    }
    if (!noteId) {
        throw new Error('Note shell mousedown target missing data-note-id attribute');
    }

    if (action === NOTE_SHELL_PRESS.REVEAL_HIDDEN) {
        const revealResult = revealRedactedNoteWithScrollPreservation(noteId);
        Logger.logAction('reveal search-redacted note', {
            noteId,
            result: revealResult.reason,
            revealedCount: revealResult.revealedCount,
            scopeNoteId: revealResult.scopeNoteId,
        });
        rememberMouseDownHandledClick(noteElement, 'redacted_note_shell');
        event.preventDefault();
        event.stopPropagation();
        return true;
    }

    // Captured now, before anything changes: the clicked spot stays under
    // the pointer once the note shows its editable source, with the caret
    // showing there (docs/ui/interaction-principles.md, "Click into a note").
    const enterEditOptions = {
        initialCaretVisibility: 'visible',
        clickAnchor: captureClickAnchor(noteElement, event.clientX, event.clientY),
    };
    if (leavesSearch) {
        actionExitSearchMode();
    }

    if (opensNote(action)) {
        openNoteFromShellPress(action, noteId, enterEditOptions);
    }
    if (action === NOTE_SHELL_PRESS.SHOW_CARET) {
        DOMUtils.revealCaret(noteElement);
        ModeContext.markCaretVisible();
    }

    rememberMouseDownHandledClick(noteElement, 'note_shell');
    event.preventDefault();
    event.stopPropagation();
    return true;
}

// The note opened for editing by a press on its shell: from another note being edited
// (SWITCH_NOTE), which is saved first, or from none (SELECT_NOTE).
function openNoteFromShellPress(action, noteId, enterEditOptions) {
    // Keys typed while it opens are kept and typed into it (type-ahead-service.js);
    // only the command that runs opens it (a click right after a mouse-down finds it busy).
    let opening = TypeAhead.NONE;
    if (action === NOTE_SHELL_PRESS.SWITCH_NOTE) {
        void CommandGate.run('mouse.switch_note', async () => {
            opening = TypeAhead.begin(noteId);
            await actionSwitchNotes(noteId, enterEditOptions);
        }).then(() => TypeAhead.finish(opening));
    } else {
        void CommandGate.run('mouse.select_note', async () => {
            opening = TypeAhead.begin(noteId);
            await actionSelectNote(noteId, enterEditOptions);
        }).then(() => TypeAhead.finish(opening));
    }

    Logger.logDebug('Mouse down in note shell - selecting note', {
        noteId,
        isEditing: true,
    }, Logger.LogCategory.EVENT);
}

function handleOutsideMouseDown(event) {
    // Decided in page-press-policy-service.js, where every case is tested.
    const isOnNoteParts = [
        event.target.closest('.note-content') !== null,
        Boolean(resolveNonContentNoteSelectionTarget(event.target)),
    ];
    const { leavesEditing, leavesSearch, isTaken } = decideOutsidePress({
        isOnNote: isOnNoteParts.includes(true),
        isOnOwnControl: isMouseDownOutsideEditExclusion(event.target),
        isEditing: ModeContext.isEditing,
        isSearching: ModeContext.isSearching,
    });

    if (leavesEditing) {
        void CommandGate.run('mouse.deselect', async () => {
            await actionDeselectNote();
        });
        Logger.logDebug('Mouse down outside any note - exiting edit mode', {
            isEditing: false,
            currentNoteId: null,
            pressed: describePressPath(event),
        }, Logger.LogCategory.EVENT);
    }

    if (leavesSearch) {
        actionExitSearchMode();
    }

    if (isTaken) {
        rememberMouseDownHandledClick(event.target, 'outside_note');
    }
    return isTaken;
}

// Pressing a note's robot count (🤖 N), unlike pressing the note: on a
// collapsed note it opens the way to every proposal it counts (one undo step),
// then the highest note with proposals of its own goes into edit mode, which
// may be a child of the pressed one (docs/ui/tag-bar.md). An open note's robot
// counts only its own, so that note is edited. Another edited note is saved
// first, as when switching notes; the caret goes to the note's end, hidden.
function handleRobotPress(event, robot) {
    const note = robot.closest('.note');
    if (!(note instanceof HTMLElement) || typeof note.dataset.noteId !== 'string') {
        throw new Error('Robot count missing its note');
    }
    const noteId = note.dataset.noteId;
    // Read now: the press may redraw the note.
    const showsCollapsed = note.classList.contains('collapsed');
    event.preventDefault();
    rememberMouseDownHandledClick(robot, 'proposal_robot');
    if (ModeContext.isSearching) {
        actionExitSearchMode();
    }
    void CommandGate.runWhenFree('mouse.proposal_robot', async () => {
        let editNoteId = noteId;
        if (showsCollapsed) {
            const response = await NotesAPI.openToTagProposals(noteId);
            if (typeof response.editNoteId !== 'string' || response.editNoteId === '') {
                throw new Error('Opening to tag proposals must name the note to edit');
            }
            editNoteId = response.editNoteId;
            if (response.status === 'opened') {
                // Imported here: ui-actions imports this module.
                const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
                await actionRefreshAndMaybeSelect({
                    startedAt: performance.now(),
                    context: 'mouse.proposal_robot',
                    keepEditingFocus: true,
                });
            }
        }
        // Decided in page-press-policy-service.js, where every case is tested.
        const edit = decideRobotEdit({
            isEditingThatNote: ModeContext.isEditingNote(editNoteId),
            hasCurrentNote: Boolean(ModeContext.currentNoteId),
        });
        const enterEditOptions = { initialCaretVisibility: 'hidden' };
        if (edit === ROBOT_EDIT.SWITCH_NOTE) {
            await actionSwitchNotes(editNoteId, enterEditOptions);
        }
        if (edit === ROBOT_EDIT.SELECT_NOTE) {
            await actionSelectNote(editNoteId, enterEditOptions);
        }
    });
}

function handleImmediateMouseDown(event) {
    if (!event) {
        throw new Error('handleImmediateMouseDown called without an event object');
    }
    if (typeof event.button !== 'number') {
        throw new Error(`Invalid MouseEvent: missing button (type: ${event.type})`);
    }
    if (event.button !== 0) {
        return;
    }
    if (!event.target) {
        throw new Error('Immediate mousedown missing target element');
    }
    if (!(event.target instanceof Element)) {
        return;
    }

    if (isWritingAssistantInteraction(event)) return;

    if (isViewModeNoteDisclosureToggle(event.target)) {
        return;
    }

    if (isViewModeNoteLink(event.target)) {
        return;
    }

    if (event.target.closest('.modal') || isContextMenuInteractionTarget(event.target) || isShellInteractiveTarget(event.target)) {
        return;
    }

    if (event.target.closest(COLLAPSED_CHILDREN_INDICATOR_SELECTOR)) {
        event.preventDefault();
        event.stopPropagation();
        return;
    }

    if (event.target.closest(`.meta-footnote-link, .note-backlinks-link, .note-source-arrow, ${VALUE_BUTTONS_SELECTOR}`)) {
        return;
    }

    if (event.target.closest(TAG_PROPOSAL_ACTION_SELECTOR)) {
        event.preventDefault();
        event.stopPropagation();
        return;
    }

    if (ModeContext.isLoading) {
        return;
    }

    const robot = event.target.closest('.note-proposal-indicator');
    if (robot !== null) {
        handleRobotPress(event, robot);
        return;
    }

    const todoToggle = event.target.closest(STATUS_TOGGLE_SELECTOR);
    if (todoToggle && handleTodoToggleClick(event)) {
        rememberMouseDownHandledClick(todoToggle, 'todo_toggle');
        stopImmediatePropagationIfAvailable(event);
        return;
    }

    const taskToggle = event.target.closest(MARKDOWN_TASK_TOGGLE_SELECTOR);
    if (taskToggle && handleMarkdownTaskToggleClick(event, taskToggle)) {
        rememberMouseDownHandledClick(taskToggle, 'markdown_task_toggle');
        stopImmediatePropagationIfAvailable(event);
        return;
    }

    const embedCollapseToggle = event.target.closest(EMBED_COLLAPSE_TOGGLE_SELECTOR);
    if (embedCollapseToggle && handleEmbedCollapseToggle(event, embedCollapseToggle)) {
        rememberMouseDownHandledClick(embedCollapseToggle, 'embed_collapse_toggle');
        stopImmediatePropagationIfAvailable(event);
        return;
    }

    const searchField = event.target.closest('#search-input');
    if (handleSearchFieldMouseDown(event, searchField)) {
        return;
    }
    if (searchField) {
        return;
    }

    const noteShellSelectionTarget = resolveNonContentNoteSelectionTarget(event.target);
    if (handleNoteShellMouseDown(event, noteShellSelectionTarget)) {
        return;
    }

    handleOutsideMouseDown(event);
}

function handleSelectionDragMouseDown(event) {
    if (!event) {
        throw new Error('handleSelectionDragMouseDown called without an event object');
    }
    if (typeof event.button !== 'number') {
        throw new Error(`Invalid MouseEvent: missing button (type: ${event.type})`);
    }
    if (event.button !== 0) {
        return;
    }
    if (!event.target) {
        throw new Error('Selection drag mousedown missing target element');
    }

    if (!ModeContext.isEditing || !ModeContext.currentNoteId) {
        if (moduleState.selectionDragContext !== null) moduleState.selectionDragContext = null;
        return;
    }

    const noteContent = event.target.closest('.note-content');
    if (!noteContent) {
        if (moduleState.selectionDragContext !== null) moduleState.selectionDragContext = null;
        return;
    }

    const noteElement = noteContent.closest('.note');
    if (!noteElement) {
        throw new Error('Found .note-content without parent .note element in selection drag handler');
    }

    const noteId = noteElement.dataset.noteId;
    if (!noteId) {
        throw new Error('Note element missing data-note-id attribute in selection drag handler');
    }

    if (noteId !== ModeContext.currentNoteId) {
        if (moduleState.selectionDragContext !== null) moduleState.selectionDragContext = null;
        return;
    }

    moduleState.selectionDragContext = {
        noteId,
        noteContent,
        startedAt: performance.now(),
    };
}

function setMoveDragCursorActive(isActive) {
    const body = document.body;
    if (!body) {
        throw new Error('Document body missing while toggling drag cursor');
    }
    body.classList.toggle('note-drag-active', Boolean(isActive));
    if (!isActive) {
        hideNoteDragIndicators();
    }
}

function handleMoveDragMouseDown(event) {
    if (!event) {
        throw new Error('handleMoveDragMouseDown called without an event object');
    }
    if (!event.target) {
        throw new Error('Move drag mousedown missing target element');
    }
    // A press in the list: any drag left over from a floating window is over.
    stopWindowDrag();
    beginMoveDrag(event, event.target, null);
}

// Dragging a note inside a floating window (agreed 2026-11-22; docs/ui/state-handling.md,
// "Dragging in a floating window"): the list's own drag, finding its notes in the window's
// drawing (editing-surface.js). A window keeps its presses to itself, so floating-note-service.js
// passes them on here, with the element really under the pointer (`target`: an event that
// leaves a window's shadow root names only the window).
// `floatingWindow`: { tree, scrollArea }, the window's drawing and its scrolling area.
export function beginMoveDragInWindow(event, target, floatingWindow) {
    if (!(target instanceof Element) || floatingWindow === null || typeof floatingWindow !== 'object'
        || !(floatingWindow.tree instanceof HTMLElement) || !(floatingWindow.scrollArea instanceof HTMLElement)) {
        throw new Error('beginMoveDragInWindow requires the pressed element and the window');
    }
    stopWindowDrag();
    beginMoveDrag(event, target, floatingWindow);
}

export function continueMoveDragInWindow(event, target) {
    const context = moduleState.moveDragContext;
    if (!context || context.floatingWindow === null) return;
    continueMoveDrag(event, target);
}

export function finishMoveDragInWindow(event, target) {
    const context = moduleState.moveDragContext;
    if (!context || context.floatingWindow === null) return;
    finishMoveDrag(event, target);
}

/** A click that ends a drag in a floating window is no click on the note (as in the list). */
export function takeClickAfterMoveDrag() {
    const ignored = moduleState.ignoreClickAfterMoveDrag;
    if (ignored === null) return false;
    moduleState.ignoreClickAfterMoveDrag = null;
    return performance.now() <= ignored.ignoreUntil;
}

// The scroll listener of the window a note is dragged in, with the window it is on.
function stopWindowDrag() {
    const watched = moduleState.windowDragScroll;
    if (watched !== null) {
        watched.scrollArea.removeEventListener('scroll', watched.onScroll);
        moduleState.windowDragScroll = null;
    }
    stopDraggingInWindow();
}

// The window scrolled while a note is dragged in it (its edge reached, or the wheel): the notes
// moved under a still pointer by `scrolledBy`, so the drag is measured from where the note is
// now, and the drop is resolved again.
function followWindowScroll(scrolledBy) {
    const context = moduleState.moveDragContext;
    if (!context || context.floatingWindow === null) return;
    context.startY -= scrolledBy;
    context.ghostRect = null;
    if (context.dragActive) {
        const under = context.floatingWindow.tree.getRootNode().elementFromPoint(context.lastX, context.lastY);
        renderMoveDragIndicators(context, under);
    }
}

// Near the top or bottom edge of the window's scrolling area, a drag scrolls it (case 5); the
// page behind does not move.
function scrollWindowAtItsEdges(context, clientY) {
    const area = context.floatingWindow.scrollArea;
    const box = area.getBoundingClientRect();
    if (clientY < box.top + WINDOW_DRAG_EDGE_PX) {
        area.scrollTop -= WINDOW_DRAG_SCROLL_STEP_PX;
    } else if (clientY > box.bottom - WINDOW_DRAG_EDGE_PX) {
        area.scrollTop += WINDOW_DRAG_SCROLL_STEP_PX;
    }
}

// Whether `noteElement`, in a floating window's drawing, is the window's own note or right under it.
function isWindowsOwnNoteElement(noteElement, floatingWindow) {
    return floatingWindow !== null && noteElement.parentElement === floatingWindow.tree;
}

function isRightUnderWindowsOwnNote(noteElement, floatingWindow) {
    if (floatingWindow === null) return false;
    const parent = noteElement.parentElement.closest('.note');
    return parent !== null && isWindowsOwnNoteElement(parent, floatingWindow);
}

function beginMoveDrag(event, target, floatingWindow) {
    if (typeof event.button !== 'number') {
        throw new Error(`Invalid MouseEvent: missing button (type: ${event.type})`);
    }
    if (event.button !== 0) {
        return;
    }
    if (isViewModeNoteDisclosureToggle(target)) {
        return;
    }
    if (isViewModeNoteLink(target)) {
        return;
    }
    if (target instanceof Element && target.closest(SHELL_SELECTOR)) {
        return;
    }
    if (isShellInteractiveTarget(target)) {
        return;
    }
    if (target instanceof Element && target.closest(`${STATUS_TOGGLE_SELECTOR}, ${MARKDOWN_TASK_TOGGLE_SELECTOR}, .meta-footnote-link, .note-backlinks-link, .note-source-arrow, ${VALUE_BUTTONS_SELECTOR}`)) {
        return;
    }

    if (ModeContext.isLoading) {
        return;
    }

    if (ModeContext.isEditing) {
        return;
    }

    const noteContent = target.closest('.note-content');
    if (!noteContent) {
        return;
    }

    const noteElement = noteContent.closest('.note');
    if (!noteElement) {
        throw new Error('Found .note-content without parent .note element in move drag handler');
    }

    if (noteElement.classList.contains('locked') || noteElement.classList.contains('search-redacted')) {
        return;
    }
    // The window's own note stays where it is: any move would take it out of its window (case 3).
    if (isWindowsOwnNoteElement(noteElement, floatingWindow)) {
        return;
    }

    const noteId = noteElement.dataset.noteId;
    if (!noteId) {
        throw new Error('Note element missing data-note-id attribute in move drag handler');
    }

    if (event.clientX === undefined || event.clientY === undefined) {
        throw new Error(`Invalid MouseEvent: missing coordinates (type: ${event.type})`);
    }

    moduleState.moveDragContext = {
        noteId,
        startX: event.clientX,
        startY: event.clientY,
        dragActive: false,
        hasCrossedActivationThreshold: false,
        // Viewport rect of the dragged row, measured once when the drag starts.
        ghostRect: null,
        lastX: event.clientX,
        lastY: event.clientY,
        // The floating window the note is dragged in ({ tree, scrollArea }), or null in the list.
        floatingWindow,
    };
    if (floatingWindow !== null) {
        startDraggingInWindow(floatingWindow.tree);
        const scrollArea = floatingWindow.scrollArea;
        const watched = { scrollArea, at: scrollArea.scrollTop, onScroll: null };
        watched.onScroll = () => {
            const scrolledBy = scrollArea.scrollTop - watched.at;
            watched.at = scrollArea.scrollTop;
            followWindowScroll(scrolledBy);
        };
        scrollArea.addEventListener('scroll', watched.onScroll, { passive: true });
        moduleState.windowDragScroll = watched;
    }
}

// A press-and-drag that starts on a picture in a note being viewed moves the note,
// as one on its text does. The browser's own image drag would carry the picture away
// instead and take the mouse moves the note drag needs; Copy Image and Save Image in
// the picture's menu take a picture out. While the note is edited, and in full-screen
// and floating views, pictures are left as they are.
function preventViewedPictureDrag(event) {
    if (!(event.target instanceof HTMLImageElement)) {
        return;
    }
    const noteContent = event.target.closest('#notes-container .note-content');
    if (noteContent === null) {
        return;
    }
    const noteElement = noteContent.closest('.note');
    if (!(noteElement instanceof HTMLElement)) {
        throw new Error('Picture note content has no note');
    }
    const noteId = noteElement.dataset.noteId;
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('Picture note is missing data-note-id');
    }
    if (ModeContext.isEditingNote(noteId)) {
        return;
    }
    event.preventDefault();
}

function handleMoveDragMouseMove(event) {
    if (!event) {
        throw new Error('handleMoveDragMouseMove called without an event object');
    }
    continueMoveDrag(event, event.target);
}

function continueMoveDrag(event, target) {
    const context = moduleState.moveDragContext;
    if (!context) {
        return;
    }
    if (event.clientX === undefined || event.clientY === undefined) {
        throw new Error(`Invalid MouseEvent: missing coordinates (type: ${event.type})`);
    }

    const dx = event.clientX - context.startX;
    const dy = event.clientY - context.startY;
    const nextGestureState = updateMoveDragGestureState(
        {
            dragActive: context.dragActive,
            hasCrossedActivationThreshold: context.hasCrossedActivationThreshold,
        },
        { dx, dy },
    );
    const shouldBeActive = nextGestureState.dragActive;
    // Crossing is recorded once per gesture, even if later movements stay past
    // the threshold or return to the origin.
    if (!context.hasCrossedActivationThreshold && nextGestureState.hasCrossedActivationThreshold) {
        context.hasCrossedActivationThreshold = true;
    }

    if (shouldBeActive && !context.dragActive) {
        context.dragActive = true;
        setMoveDragCursorActive(true);
    }
    if (!shouldBeActive && context.dragActive) {
        context.dragActive = false;
        setMoveDragCursorActive(false);
    }

    if (context.dragActive) {
        event.preventDefault();
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
            selection.removeAllRanges();
        }
        if (context.lastX !== event.clientX) context.lastX = event.clientX;
        if (context.lastY !== event.clientY) context.lastY = event.clientY;
        renderMoveDragIndicators(context, target);
        if (context.floatingWindow !== null) {
            scrollWindowAtItsEdges(context, event.clientY);
        }
    }
}

// Scrolling mid-drag moves notes under a still pointer; re-resolve the drop.
function handleMoveDragScroll() {
    const context = moduleState.moveDragContext;
    if (!context || !context.dragActive) {
        return;
    }
    renderMoveDragIndicators(context, document.elementFromPoint(context.lastX, context.lastY));
}

// The dragged row's viewport rect, plus how far the ghost may travel: only as
// far as a release could actually take the note.
function measureDragGhostRect(noteElement) {
    const noteRect = noteElement.getBoundingClientRect();
    // The ghost outlines everything that moves: the note and its visible
    // children (a collapsed note renders, and so moves, as just its row).
    const height = noteRect.height;

    // Vertical: reordering stays among siblings, from the first sibling's top
    // to the bottom of the last sibling's subtree. Sorted views pin roots.
    const siblings = getDirectSiblingNotes(noteElement);
    if (siblings.length === 0) {
        throw new Error('Dragged note is missing from its own sibling list');
    }
    const parentId = getNormalizedParentId(noteElement);
    let minOffsetY = 0;
    let maxOffsetY = 0;
    if (parentId !== null || !isRootReorderLocked(ModeContext.activeTabSortMode)) {
        minOffsetY = Math.min(0, siblings[0].getBoundingClientRect().top - noteRect.top);
        maxOffsetY = Math.max(0, siblings[siblings.length - 1].getBoundingClientRect().bottom - height - noteRect.top);
    }

    // Horizontal: one level in (under the note above), one level out (to the
    // parent's position).
    let maxOffsetX = 0;
    const previous = getPreviousSiblingNoteElement(noteElement);
    if (previous !== null) {
        maxOffsetX = Math.max(0, childContentLeft(previous) - noteRect.left);
    }
    let minOffsetX = 0;
    if (parentId !== null && !isRightUnderWindowsOwnNote(noteElement, draggedWindow())) {
        minOffsetX = Math.min(0, DOMUtils.getNoteById(parentId).getBoundingClientRect().left - noteRect.left);
    }
    return { left: noteRect.left, top: noteRect.top, width: noteRect.width, height, minOffsetX, maxOffsetX, minOffsetY, maxOffsetY };
}

function renderMoveDragIndicators(context, pointerTarget) {
    // Over the virtual folders' tree the drag is a drop into the folder under the pointer: the
    // folder highlights and the column shows no drop (docs/ready-to-build/virtual-folders.md §4).
    const folderDrop = noteDropAt(pointerTarget, DOMUtils.getNoteById(context.noteId));
    showNoteDropTarget(folderDrop === null ? null : folderDrop.row);
    if (folderDrop !== null) {
        hideNoteDragIndicators();
        return;
    }
    // The ghost, drop indicator and direction icon are separate preferences
    // (all on by default; CSS hides whichever is off). Drags work the same either way.
    const bodyClasses = document.body.classList;
    if (!['pref-drag-ghost', 'pref-drop-indicator', 'pref-drag-direction-icon'].some((name) => bodyClasses.contains(name))) {
        return;
    }
    const noteElement = DOMUtils.getNoteById(context.noteId);
    if (context.ghostRect === null) {
        context.ghostRect = measureDragGhostRect(noteElement);
    }
    const dx = context.lastX - context.startX;
    const dy = context.lastY - context.startY;
    // The ghost moves only along the axis that decides the drop: vertical
    // drags reorder, horizontal drags indent or outdent.
    const horizontal = Math.abs(dx) > Math.abs(dy);
    const drop = describeDropIndicator(noteElement, resolveMoveDragDrop(context.noteId, dx, dy, context.lastY, pointerTarget), pointerTarget);
    // Only a possible move gets a direction icon.
    let cursor = null;
    if (drop !== null) {
        cursor = DRAG_DIRECTION_ICONS[resolveDragDirection(dx, dy)];
    }
    renderNoteDragIndicators({
        ghost: {
            rect: context.ghostRect,
            offsetX: horizontal ? clamp(dx, context.ghostRect.minOffsetX, context.ghostRect.maxOffsetX) : 0,
            offsetY: horizontal ? 0 : clamp(dy, context.ghostRect.minOffsetY, context.ghostRect.maxOffsetY),
        },
        drop,
        cursor,
    });
}

function clamp(value, min, max) {
    if (!(min <= max)) {
        throw new Error(`clamp range is inverted: ${min} > ${max}`);
    }
    return Math.min(max, Math.max(min, value));
}

function viewportRect(element) {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

// Left edge where a new child of parentElement would render.
function childContentLeft(parentElement) {
    const children = parentElement.querySelector(':scope > .note-children');
    if (children && children.getBoundingClientRect().width > 0) {
        return children.getBoundingClientRect().left;
    }
    // No children shown yet: resolve the indentation variable (any CSS unit)
    // with a detached probe, so the parent itself is never touched.
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;height:0;width:var(--note-child-indentation)';
    document.body.appendChild(probe);
    const indentation = probe.getBoundingClientRect().width;
    probe.remove();
    if (!(indentation > 0)) {
        throw new Error('--note-child-indentation did not resolve to a positive width');
    }
    const style = window.getComputedStyle(parentElement);
    const contentLeft = parentElement.getBoundingClientRect().left
        + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft);
    return contentLeft + indentation;
}

function getPreviousSiblingNoteElement(noteElement) {
    let cursor = noteElement.previousElementSibling;
    while (cursor && !cursor.classList.contains('note')) {
        cursor = cursor.previousElementSibling;
    }
    return cursor;
}

// Where a release at this point would put the note, or null when it would
// change nothing. Release and the live indicators share this one decision.
function resolveMoveDragDrop(noteId, dx, dy, clientY, pointerTarget) {
    if ((dx * dx) + (dy * dy) < MOVE_DRAG_COMMIT_THRESHOLD_SQ) {
        return null;
    }
    const direction = resolveDragDirection(dx, dy);
    if (direction === 'up' || direction === 'down') {
        // Reordering stays among siblings. Overshooting the block means "to that
        // end": the pointer is clamped to the first sibling's top or the lowest
        // sibling's bottom, where the ghost also stops.
        const siblings = getDirectSiblingNotes(DOMUtils.getNoteById(noteId));
        const blockTop = siblings[0].getBoundingClientRect().top;
        const blockBottom = siblings[siblings.length - 1].getBoundingClientRect().bottom;
        let dropY = clientY;
        let dropTarget = pointerTarget;
        if (clientY < blockTop || clientY > blockBottom) {
            dropY = clamp(clientY, blockTop, blockBottom);
            // Outside the block the pointer is over no sibling.
            dropTarget = null;
        }
        const destination = resolveVerticalMoveDestination(noteId, dropY, direction, dropTarget);
        if (!destination) {
            return null;
        }
        return { kind: 'reorder', direction, ...destination };
    }
    if (direction === 'right') {
        return { kind: 'indent' };
    }
    // One level out from right under a floating window's own note is out of the window (case 3).
    if (isRightUnderWindowsOwnNote(DOMUtils.getNoteById(noteId), draggedWindow())) {
        return null;
    }
    return { kind: 'outdent' };
}

// A drag in a floating window is released: the move is made, or nothing is (too short a drag, a
// move that is not possible, no connection). Either way the drag lets go of the window.
function releaseWindowDrag(context, { dx, dy, distanceSq, clientY, target }) {
    if (distanceSq < MOVE_DRAG_COMMIT_THRESHOLD_SQ || ModeContext.isEditing || !ModeContext.isConnected) {
        stopWindowDrag();
        return;
    }
    // The drop is resolved as the indicators resolved it, with the drag's own context, which the
    // release has just cleared.
    moduleState.moveDragContext = context;
    const drop = resolveMoveDragDrop(context.noteId, dx, dy, clientY, target);
    moduleState.moveDragContext = null;
    if (drop === null) {
        stopWindowDrag();
        return;
    }
    // The window's drawing stays where the notes are found until the move is made.
    void CommandGate.run(`mouse.window_drag_${drop.kind}`, async () => {
        await moveDroppedNoteInWindow(context.noteId, drop);
    }).finally(stopWindowDrag);
}

// The floating window the note is being dragged in, or null in the list.
function draggedWindow() {
    const context = moduleState.moveDragContext;
    if (!context) return null;
    return context.floatingWindow;
}

// The move a drag in a floating window ends in. The list's own moves also keep the list's page
// where the note landed and scroll it into view; here the page behind stays as it is, and the
// window draws the move at its next refresh.
async function moveDroppedNoteInWindow(noteId, drop) {
    if (drop.kind === 'indent') {
        await indentNote(noteId);
        return;
    }
    if (drop.kind === 'outdent') {
        await outdentNote(noteId);
        return;
    }
    await NotesAPI.moveNote(noteId, drop.siblingId, drop.position, drop.newParentId);
    const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
    await actionRefreshAndMaybeSelect({ startedAt: performance.now(), context: 'moveDroppedNoteInWindow' });
}

// Overlay geometry for a resolved drop: the note it is placed relative to, and
// a line where the note will land (at child depth for indent).
function describeDropIndicator(noteElement, drop, pointerTarget) {
    if (drop === null) {
        return null;
    }
    if (drop.kind === 'reorder') {
        if (drop.newParentId === null && isRootReorderLocked(ModeContext.activeTabSortMode)) {
            return null;
        }
        const siblingRect = viewportRect(DOMUtils.getNoteById(drop.siblingId));
        const lineTop = drop.position === 'BEFORE' ? siblingRect.top - 1 : siblingRect.top + siblingRect.height + 1;
        // Outline the note under the pointer; the line already marks the gap.
        const hoveredId = getHoveredDirectSiblingNoteId(noteElement, pointerTarget);
        let targetRect = siblingRect;
        if (hoveredId !== null) {
            targetRect = viewportRect(DOMUtils.getNoteById(hoveredId));
        }
        return { targetRect, line: { left: siblingRect.left, top: lineTop, width: siblingRect.width } };
    }
    if (drop.kind === 'indent') {
        // Indent makes the note the last child of the visible note above it.
        const previous = getPreviousSiblingNoteElement(noteElement);
        if (previous === null) {
            return null;
        }
        const targetRect = viewportRect(previous);
        const lineLeft = childContentLeft(previous);
        const right = targetRect.left + targetRect.width;
        return {
            targetRect,
            line: { left: lineLeft, top: targetRect.top + targetRect.height + 1, width: Math.max(INDENT_DROP_LINE_MIN_WIDTH_PX, right - lineLeft) },
        };
    }
    if (drop.kind === 'outdent') {
        // Outdent places the note right after its parent.
        const parentId = getNormalizedParentId(noteElement);
        if (parentId === null) {
            return null;
        }
        const targetRect = viewportRect(DOMUtils.getNoteById(parentId));
        return { targetRect, line: { left: targetRect.left, top: targetRect.top + targetRect.height + 1, width: targetRect.width } };
    }
    throw new Error(`Unknown drop kind: ${drop.kind}`);
}

function resolveDragDirection(dx, dy) {
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    if (absX > absY) {
        return dx > 0 ? 'right' : 'left';
    }
    return dy > 0 ? 'down' : 'up';
}

function getDirectSiblingNotes(noteElement) {
    const container = noteElement.parentElement;
    if (!container) {
        throw new Error('Dragged note is missing its sibling container');
    }
    return Array.from(container.children).filter((child) => (
        child instanceof HTMLElement && child.classList.contains('note')
    ));
}

function getAdjacentSiblingNoteId(noteElement, direction) {
    if (direction !== 'previous' && direction !== 'next') {
        throw new Error('getAdjacentSiblingNoteId direction must be previous or next');
    }

    let cursor = direction === 'previous' ? noteElement.previousElementSibling : noteElement.nextElementSibling;
    while (cursor && !cursor.classList.contains('note')) {
        cursor = direction === 'previous' ? cursor.previousElementSibling : cursor.nextElementSibling;
    }

    if (!cursor) {
        return null;
    }
    return DOMUtils.getNoteId(cursor);
}

function getNormalizedParentId(noteElement) {
    const rawParentId = noteElement.dataset.parentId;
    if (typeof rawParentId !== 'string' || rawParentId.length === 0) {
        return null;
    }
    return rawParentId;
}

function getHoveredDirectSiblingNoteId(noteElement, eventTarget) {
    if (!(eventTarget instanceof Node)) {
        return null;
    }

    const siblingNotes = getDirectSiblingNotes(noteElement);
    for (const siblingNote of siblingNotes) {
        if (siblingNote === noteElement) {
            continue;
        }
        if (siblingNote.contains(eventTarget)) {
            return DOMUtils.getNoteId(siblingNote);
        }
    }

    return null;
}

function resolveVerticalMoveDestination(noteId, dropY, dragDirection, eventTarget) {
    if (!noteId) {
        throw new Error('resolveVerticalMoveDestination requires noteId');
    }
    if (typeof dropY !== 'number' || Number.isNaN(dropY)) {
        throw new Error('resolveVerticalMoveDestination requires numeric dropY');
    }
    if (dragDirection !== 'up' && dragDirection !== 'down') {
        throw new Error('resolveVerticalMoveDestination requires dragDirection up|down');
    }

    const noteElement = DOMUtils.getNoteById(noteId);
    const siblingPlacements = getDirectSiblingNotes(noteElement)
        .filter((element) => element !== noteElement)
        .map((element) => {
            const rect = element.getBoundingClientRect();
            return {
                id: DOMUtils.getNoteId(element),
                midY: rect.top + half(rect.height),
            };
        });

    return resolveVerticalSiblingDropDestination({
        siblingPlacements,
        dropY,
        currentPrevId: getAdjacentSiblingNoteId(noteElement, 'previous'),
        currentNextId: getAdjacentSiblingNoteId(noteElement, 'next'),
        parentId: getNormalizedParentId(noteElement),
        hoveredSiblingId: getHoveredDirectSiblingNoteId(noteElement, eventTarget),
        dragDirection,
    });
}

function handleMoveDragMouseUp(event) {
    if (!event) {
        throw new Error('handleMoveDragMouseUp called without an event object');
    }
    finishMoveDrag(event, event.target);
}

function finishMoveDrag(event, target) {
    const context = moduleState.moveDragContext;
    if (!context) {
        return;
    }
    if (typeof event.button !== 'number') {
        throw new Error(`Invalid MouseEvent: missing button (type: ${event.type})`);
    }
    if (event.button !== 0) {
        return;
    }
    if (event.clientX === undefined || event.clientY === undefined) {
        throw new Error(`Invalid MouseEvent: missing coordinates (type: ${event.type})`);
    }

    moduleState.moveDragContext = null;
    if (context.dragActive) {
        setMoveDragCursorActive(false);
    }
    showNoteDropTarget(null);

    const dx = event.clientX - context.startX;
    const dy = event.clientY - context.startY;
    const distanceSq = dx * dx + dy * dy;
    if (context.hasCrossedActivationThreshold) {
        moduleState.ignoreClickAfterMoveDrag = {
            ignoreUntil: performance.now() + CLICK_AFTER_DRAG_IGNORE_MS,
        };
        event.preventDefault();
        event.stopPropagation();
    }

    if (context.floatingWindow !== null) {
        releaseWindowDrag(context, { dx, dy, distanceSq, clientY: event.clientY, target });
        return;
    }

    if (distanceSq < MOVE_DRAG_COMMIT_THRESHOLD_SQ) {
        return;
    }

    if (ModeContext.isEditing) {
        return;
    }

    if (!ModeContext.isConnected) {
        Logger.logNoop('Move drag ignored while disconnected from server', {
            noteId: context.noteId,
            direction: resolveDragDirection(dx, dy),
            isConnected: false,
        });
        return;
    }

    if (!context.noteId) {
        throw new Error('Move drag context missing noteId on mouseup');
    }

    const folderDrop = noteDropAt(event.target, DOMUtils.getNoteById(context.noteId));
    if (folderDrop !== null) {
        void CommandGate.run('mouse.drag_into_folder', async () => {
            await dropNoteOnFolder(context.noteId, folderDrop);
        });
        return;
    }
    const drop = resolveMoveDragDrop(context.noteId, dx, dy, event.clientY, event.target);
    if (drop === null) {
        return;
    }
    if (drop.kind === 'reorder') {
        void CommandGate.run(`mouse.drag_reorder_${drop.direction}`, async () => {
            await moveNoteToSiblingPosition(
                context.noteId,
                drop.siblingId,
                drop.position,
                drop.newParentId,
                drop.direction,
            );
        });
        return;
    }
    if (drop.kind === 'indent') {
        void CommandGate.run('mouse.drag_indent', async () => {
            await indentNote(context.noteId);
        });
        return;
    }
    void CommandGate.run('mouse.drag_outdent', async () => {
        await outdentNote(context.noteId);
    });
}

function handleSelectionDragMouseUp(event) {
    if (!event) {
        throw new Error('handleSelectionDragMouseUp called without an event object');
    }
    if (typeof event.button !== 'number') {
        throw new Error(`Invalid MouseEvent: missing button (type: ${event.type})`);
    }
    if (event.button !== 0) {
        return;
    }
    if (!event.target) {
        throw new Error('Selection drag mouseup missing target element');
    }

    const context = moduleState.selectionDragContext;
    if (!context) return;
    moduleState.selectionDragContext = null;

    if (!ModeContext.isEditingNote(context.noteId)) {
        return;
    }

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        return;
    }

    const anchorNode = selection.anchorNode;
    const focusNode = selection.focusNode;
    if (!anchorNode || !focusNode) {
        throw new Error('Selection missing anchorNode/focusNode after selection drag');
    }

    if (!context.noteContent.contains(anchorNode) || !context.noteContent.contains(focusNode)) {
        return;
    }

    const releasedOutsideContent = !event.target.closest('.note-content');
    if (!releasedOutsideContent) {
        return;
    }

    moduleState.ignoreClickAfterSelectionDrag = {
        noteId: context.noteId,
        ignoreUntil: performance.now() + CLICK_AFTER_DRAG_IGNORE_MS,
    };
}

function handleCollapseToggleMouseDown(event) {
    if (!event) {
        throw new Error('handleCollapseToggleMouseDown called without an event object');
    }

    if (!event.target) {
        throw new Error('Collapse toggle mousedown missing target element');
    }

    if (typeof event.button !== 'number') {
        throw new Error(`Invalid MouseEvent: missing button (type: ${event.type})`);
    }

    if (event.button !== 0) {
        return;
    }

    const collapseToggle = event.target.closest('.note-collapse-toggle');
    if (!collapseToggle) {
        return;
    }

    const noteElement = collapseToggle.closest('.note');
    if (!noteElement) {
        throw new Error('Collapse toggle mousedown missing parent note element');
    }

    // Decided in fold-arrow-policy-service.js, where every case is tested.
    const press = decideFoldArrowPress({
        isLoading: ModeContext.isLoading,
        isConnected: ModeContext.isConnected,
    });
    if (press === FOLD_ARROW_PRESS.IGNORE_LOADING) {
        Logger.logNoop('Collapse toggle mousedown ignored while system is loading', {
            eventType: event.type,
            isLoading: true
        });
        return;
    }

    if (press === FOLD_ARROW_PRESS.REFUSE_DISCONNECTED) {
        Logger.logNoop('Collapse toggle mousedown ignored while disconnected from server', {
            eventType: event.type,
            targetElement: collapseToggle.tagName,
            isConnected: false
        });
        event.preventDefault();
        event.stopPropagation();
        return;
    }

    rememberMouseDownHandledClick(noteElement, 'collapse_toggle');
    handleCollapseToggleInteraction(event, collapseToggle, 'mousedown');
}

function isWritingAssistantInteraction(event) {
    // Suggestion cards live outside the note, often inside a shadow root.
    // Let the assistant apply its correction before any save/deselect. A
    // closed shadow root retargets the event to its Grammarly host. Grammarly
    // renames its elements between versions (grammarly-extension,
    // grammarly-desktop-integration, grammarly-popups...), so any grammarly-*
    // element counts, as does a host it marks data-grammarly-shadow-root.
    return event.composedPath().some(target => target instanceof Element
        && (target.localName.startsWith('grammarly-') || target.hasAttribute('data-grammarly-shadow-root')));
}

// The elements under a press, innermost first, for the log: when a press
// outside the note ends editing unexpectedly, this names what was pressed.
function describePressPath(event) {
    return event.composedPath()
        .filter(target => target instanceof Element)
        .slice(0, PRESS_PATH_LOG_DEPTH)
        .map((element) => {
            let label = element.localName;
            if (element.id !== '') label += `#${element.id}`;
            if (typeof element.className === 'string' && element.className.trim() !== '') {
                label += `.${element.className.trim().split(/\s+/)[0]}`;
            }
            return label;
        })
        .join(' < ');
}

function handleClick(event) {
    if (!event) {
        throw new Error('handleClick called without an event object');
    }
        
    if (event.clientX === undefined || event.clientY === undefined) {
        throw new Error(`Invalid MouseEvent: missing coordinates (type: ${event.type})`);
    }
        
    if (!event.target) {
        throw new Error('Click event missing target element');
    }

    if (isWritingAssistantInteraction(event)) return;
    // The card offering a format for a paste handles its own clicks (paste-format-offer-service.js).
    if (event.target instanceof Element && event.target.closest('.paste-format-offer')) return;
    // App notices (a new release, the backup reminder), the Reminders popup and the Password Audit
    // panel handle their own clicks too: the list taking one swallowed a second Go to (2026-11-12).
    if (event.target instanceof Element && event.target.closest('.app-notice-stack, #reminder-surface, #floating-messages, .image-zoom-overlay, #password-audit-panel')) return;

    if (isViewModeNoteDisclosureToggle(event.target)) {
        handleMarkdownCalloutTitleClick(event);
        return;
    }

    // Consume the gesture before any target-specific early return. Holding the
    // mouse button does not expire an action already performed on mousedown.
    if (consumeClickAfterMouseDownAction(event)) return;

    if (event.target.closest('#ai-chat-panel, #chat-toggle-button')) {
        if (handleAiChatOpenAllReferencesClick(event)) return;
        handleReferenceLinkClick(event);
        return;
    }

    if (event.target instanceof Element && event.target.closest('.modal')) {
        return;
    }

    if (isContextMenuInteractionTarget(event.target)) {
        return;
    }
    if (isShellInteractiveTarget(event.target)) {
        return;
    }
    if (resolveDiagramTarget(event.target) !== null) {
        // Full-screen and floating note views are read-only.
        if (event.target.closest('.note-fullscreen-overlay, .floating-note-window')) {
            return;
        }
        // The second click of a double-click is handled by handleDiagramDoubleClick.
        if (event.detail === 1) {
            scheduleDiagramClickEdit(event);
        } else {
            cancelPendingDiagramClickEdit();
        }
        return;
    }

    const footnoteButton = event.target instanceof Element
        ? event.target.closest('.meta-footnote-link')
        : null;
    if (footnoteButton) {
        event.preventDefault();
        event.stopPropagation();
        void CommandGate.run('mouse.footnote', async () => {
            await navigateToFootnoteWithExpansion(footnoteButton, expandNote, (id) => DOMUtils.getNoteById(id));
        });
        return;
    }

    const proposalAction = event.target instanceof Element
        ? event.target.closest(TAG_PROPOSAL_ACTION_SELECTOR)
        : null;
    if (proposalAction) {
        const noteId = proposalAction.dataset.noteId;
        const proposal = proposalAction.dataset.proposal;
        const action = proposalAction.dataset.proposalAction;
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('Tag proposal action missing note id');
        }
        if (typeof proposal !== 'string' || proposal.length === 0) {
            throw new Error('Tag proposal action missing proposal');
        }
        if (action !== 'accept' && action !== 'reject') {
            throw new Error('Tag proposal action must be accept or reject');
        }
        if (!ModeContext.isEditingNote(noteId)) {
            throw new Error('Tag proposal action requires the target note to be actively edited');
        }
        event.preventDefault();
        event.stopPropagation();
        void CommandGate.run(`tagProposal.${action}`, async () => {
            // Saves typed text and tags first (it skips when nothing changed), so
            // the refresh shows the accepted tag beside what was typed.
            await actionSaveNote(noteId);
            if (action === 'accept') {
                await NotesAPI.acceptTagProposal(noteId, proposal);
            } else {
                await NotesAPI.rejectTagProposal(noteId, proposal);
            }
            const { actionRefreshAndMaybeSelect } = await import('../actions/ui-actions.js');
            await actionRefreshAndMaybeSelect({
                startedAt: performance.now(),
                context: `tagProposal.${action}`,
                keepEditingFocus: true,
            });
            if (action === 'accept') {
                placeTagBarCaretAfterLastTag(DOMUtils.getNoteById(noteId));
            }
        });
        return;
    }

    if (ModeContext.isLoading) {
        Logger.logNoop('Click event ignored while system is loading', {
            eventType: event.type,
            targetElement: event.target.tagName,
            isLoading: true
        });
        return; 
    }

    if (moduleState.ignoreClickAfterMoveDrag && performance.now() > moduleState.ignoreClickAfterMoveDrag.ignoreUntil) {
        moduleState.ignoreClickAfterMoveDrag = null;
    }
    if (moduleState.ignoreClickAfterMoveDrag) {
        moduleState.ignoreClickAfterMoveDrag = null;
        event.preventDefault();
        event.stopPropagation();
        return;
    }

    if (
        moduleState.ignoreClickAfterSelectionDrag &&
        moduleState.ignoreClickAfterSelectionDrag.noteId === ModeContext.currentNoteId &&
        performance.now() <= moduleState.ignoreClickAfterSelectionDrag.ignoreUntil
    ) {
        if (moduleState.ignoreClickAfterSelectionDrag !== null) moduleState.ignoreClickAfterSelectionDrag = null;
        event.preventDefault();
        event.stopPropagation();
        return;
    }

    if (handleReferenceSourceIndicatorClick(event)) {
        return;
    }

    if (handleAiChatOpenAllReferencesClick(event)) {
        return;
    }

    if (handleGallerySwitchClick(event)) {
        return;
    }

    if (handleSearchLinkClick(event)) {
        return;
    }

    if (handleSearchEmbedClick(event)) {
        return;
    }

    if (handleFileReferenceClick(event)) {
        return;
    }

    if (handleBacklinksLinkClick(event)) {
        return;
    }

    // A password's eye (value-buttons-service.js).
    if (handleValueButtonClick(event, event.target)) {
        return;
    }

    // A click on a password or username copies it, in a link to its note too; the rest of the
    // link (its reference icon) goes to the note.
    if (handleCredentialCopyClick(event)) {
        return;
    }

    if (handleReferenceLinkClick(event)) {
        return;
    }

    if (handleTodoToggleClick(event)) {
        return;
    }

    if (handleEmailClick(event)) {
        return;
    }

    if (handleCopyableClick(event)) {
        return;
    }

    if (handleShellRunClick(event)) {
        return;
    }

    // Specific in-app link actions above keep their behavior. Ordinary anchors
    // use browser navigation without also selecting their host note for editing.
    if (isViewModeNoteLink(event.target)) {
        return;
    }

    const rootSortIndicator = event.target.closest('#root-sort-indicator');
    if (rootSortIndicator) {
        event.preventDefault();
        event.stopPropagation();
        const clearButton = event.target.closest('#root-sort-indicator-clear');
        if (clearButton) {
            // A command, as the date and file chips' ×: a second click while it runs is dropped.
            void CommandGate.run('rootSortIndicator.clear', async () => {
                await CommandPalette.setSortMode('normal');
            });
        }
        return;
    }

    const dateRangeIndicator = event.target.closest('#date-range-indicator');
    if (dateRangeIndicator) {
        event.preventDefault();
        event.stopPropagation();
        if (event.target.closest('#date-range-indicator-clear')) {
            void CommandGate.run('dateRangeIndicator.clear', async () => {
                await CommandPalette.setDateRangePreset('none');
            });
        }
        return;
    }

    const fileFilterIndicator = event.target.closest('#file-filter-indicator');
    if (fileFilterIndicator) {
        event.preventDefault();
        event.stopPropagation();
        if (event.target.closest('#file-filter-indicator-clear')) {
            void CommandGate.run('fileFilterIndicator.clear', async () => {
                await CommandPalette.setFileFilter('none');
            });
        }
        return;
    }

    const untaggedViewIndicator = event.target.closest('#untagged-view-indicator');
    if (untaggedViewIndicator) {
        event.preventDefault();
        event.stopPropagation();
        const clearButton = event.target.closest('#untagged-view-indicator-clear');
        if (clearButton) {
            void CommandGate.run('untaggedViewIndicator.clear', async () => {
                await CommandPalette.setIsUntaggedView(false);
            });
        }
        return;
    }

    const menuButton = event.target.closest('#menu-button');
    if (menuButton) {
        event.preventDefault();
        event.stopPropagation();
        void CommandPalette.toggle();
        return;
    }

    // The tree's tab acts on its own click (virtual-folders-service.js): unless a folder
    // context shows, editing goes on.
    if (event.target.closest('#virtual-folders-button')) {
        return;
    }

    if (moduleState.ignoreClickAfterSelectionDrag !== null) moduleState.ignoreClickAfterSelectionDrag = null;

    const toolbarElement = event.target.closest('#rich-text-toolbar');
    if (toolbarElement) {
        Logger.logDebug('Click inside rich text toolbar', {
            eventType: event.type
        }, Logger.LogCategory.EVENT);
        return;
    }

    const fileReferenceInputElement = event.target.closest('#file-reference-input');
    if (fileReferenceInputElement) {
        Logger.logDebug('Click on hidden file reference input ignored', {
            eventType: event.type,
        }, Logger.LogCategory.EVENT);
        return;
    }

    const tagBarElement = event.target.closest('.note-tag-bar');
    if (tagBarElement) {
        const tagBarInput = event.target.closest('.note-tag-bar-input');
        if (tagBarInput && event.detail === 1) {
            const noteElement = tagBarInput.closest('.note');
            const noteId = noteElement?.dataset?.noteId;
            if (noteElement && noteId && ModeContext.isEditingNote(noteId)) {
                const valueAtClick = tagBarInput.value;
                window.setTimeout(() => {
                    if (!ModeContext.isEditingNote(noteId)) {
                        return;
                    }
                    if (document.activeElement !== tagBarInput) {
                        return;
                    }
                    // Typed since the click: the typing stands. The tidy-up below rewrites the box,
                    // and on a busy page it ran after the first characters (`@stats` kept as `ats`,
                    // 2026-11-15; interaction principle 2: only the user's action changes the screen).
                    if (tagBarInput.value !== valueAtClick) {
                        return;
                    }

                    const value = typeof tagBarInput.value === 'string' ? tagBarInput.value : '';
                    const end = value.length;
                    const selectionStart = tagBarInput.selectionStart;
                    const selectionEnd = tagBarInput.selectionEnd;
                    if (selectionStart !== end || selectionEnd !== end) {
                        return;
                    }

                    normalizeTagBarForNewTag(noteElement, tagBarInput);
                    updateTagSuggestions(tagBarInput);
                }, 0);
            }
        }

        Logger.logDebug('Click inside tag bar', {
            eventType: event.type
        }, Logger.LogCategory.EVENT);
        return;
    }

    const tabContextsElement = event.target.closest('#search-contexts-list');
    if (tabContextsElement) {
        return;
    }
    
    // Check if we're disconnected from server
    if (!ModeContext.isConnected) {
        const noteContent = event.target.closest('.note-content');
        const searchField = event.target.closest('#search-input');
        const createButton = event.target.closest('.add-note');
        const collapseToggle = event.target.closest('.note-collapse-toggle');
        const collapsedChildrenIndicator = event.target.closest(COLLAPSED_CHILDREN_INDICATOR_SELECTOR);
        
        // Only allow certain actions when disconnected
        if (noteContent || createButton || collapseToggle || collapsedChildrenIndicator) {
            Logger.logNoop('Click event ignored while disconnected from server', {
                eventType: event.type,
                targetElement: event.target.tagName,
                isConnected: false
            });
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        // Allow clicking on search field even when disconnected
    }

    const coordinates = {
        x: event.clientX,
        y: event.clientY
    };

    const collapseToggle = event.target.closest('.note-collapse-toggle');
    if (collapseToggle) {
        handleCollapseToggleInteraction(event, collapseToggle, 'click');
        return;
    }

    const collapsedChildrenIndicator = event.target.closest(COLLAPSED_CHILDREN_INDICATOR_SELECTOR);
    if (collapsedChildrenIndicator) {
        handleCollapsedChildrenIndicatorClick(event, collapsedChildrenIndicator);
        return;
    }

    const noteContent = event.target.closest('.note-content');
    const noteShellSelectionTarget = resolveNonContentNoteSelectionTarget(event.target);
    const searchField = event.target.closest('#search-input');
    const createButton = event.target.closest('.add-note');
    const deleteButton = event.target.closest('#trash-can');

    if (deleteButton) {
                
        if (ModeContext.isSearching) {
            actionExitSearchMode();
        }

        const noteId = ModeContext.currentNoteId;
                
        if (noteId) {
            Logger.logDebug('Delete button clicked for current note', { 
                noteId,
                coordinates 
            }, Logger.LogCategory.EVENT);

            void deleteEditedNoteAskingIfReferenced(noteId, 'mouse.delete');
        } else {
                        
            Logger.logNoop('Delete button clicked but no note is selected', { 
                coordinates 
            });
        }
    } else if (noteContent) {
        const noteElement = noteContent.closest('.note');
        if (!noteElement) {
            throw new Error('Found .note-content without parent .note element');
        }
        
        // Check if note is locked - don't allow interaction
        if (noteElement.classList.contains('locked')) {
            Logger.logNoop('Click on locked note ignored', {
                noteId: noteElement.dataset.noteId,
                reason: 'note_locked'
            });
            event.preventDefault();
            event.stopPropagation();
            return;
        }

        const noteId = noteElement.dataset.noteId;
        if (!noteId) {
            throw new Error('Note element missing data-note-id attribute');
        }

        if (noteElement.classList.contains('search-redacted')) {
            const revealResult = revealRedactedNoteWithScrollPreservation(noteId);
            Logger.logAction('reveal search-redacted note', {
                noteId,
                result: revealResult.reason,
                revealedCount: revealResult.revealedCount,
                scopeNoteId: revealResult.scopeNoteId,
            });
            event.preventDefault();
            event.stopPropagation();
            return;
        }
                
        const rect = noteContent.getBoundingClientRect();
        if (!rect || typeof rect.left !== 'number' || typeof rect.right !== 'number' || 
                typeof rect.top !== 'number' || typeof rect.bottom !== 'number') {
            throw new Error(`Invalid bounding rect for note content: ${JSON.stringify(rect)}`);
        }
                
        const isWithinBounds = (
            coordinates.x >= rect.left &&
            coordinates.x <= rect.right &&
            coordinates.y >= rect.top &&
            coordinates.y <= rect.bottom
        );
                
        if (isWithinBounds) {
            if (ModeContext.isSearching) {
                console.log('DEBUG: About to call exitSearchMode', {
                    isSearching: ModeContext.isSearching,
                    where: 'click in note'
                });
                actionExitSearchMode();
            } else {
                console.log('DEBUG: Search mode already inactive', {
                    isSearching: ModeContext.isSearching,
                    where: 'click in note'
                });
            }

            // Captured now, before anything changes: the clicked spot stays under
            // the pointer once the note shows its editable source, with the caret showing there.
            const enterEditOptions = {
                initialCaretVisibility: 'visible',
                clickAnchor: captureClickAnchor(noteElement, event.clientX, event.clientY),
            };
            if (!isEditedHere(noteId, noteElement)) {
                // Don't calculate or save cursor position when entering edit mode
                // The click position on rendered content (e.g., LaTeX) doesn't map meaningfully
                // to cursor position in source text

                if (ModeContext.currentNoteId) {
                    // Keys typed while it opens are kept and typed into it (type-ahead-service.js);
                    // only the command that runs opens it (a click right after a mouse-down finds it busy).
                    let opening = TypeAhead.NONE;
                    void CommandGate.run('mouse.switch_note', async () => {
                        opening = TypeAhead.begin(noteId);
                        await actionSwitchNotes(noteId, enterEditOptions);
                    }).then(() => TypeAhead.finish(opening));
                } else {
                    // Keys typed while it opens are kept and typed into it (type-ahead-service.js);
                    // only the command that runs opens it (a click right after a mouse-down finds it busy).
                    let opening = TypeAhead.NONE;
                    void CommandGate.run('mouse.select_note', async () => {
                        opening = TypeAhead.begin(noteId);
                        await actionSelectNote(noteId, enterEditOptions);
                    }).then(() => TypeAhead.finish(opening));
                }

                Logger.logDebug('Click in note content - selecting note', {
                    noteId,
                    coordinates,
                    isEditing: true
                }, Logger.LogCategory.EVENT);
            } else {
                // A click in a note selected without a caret (a pasted note) shows it.
                if (ModeContext.isCaretHidden && ModeContext.currentNoteId === noteId) {
                    DOMUtils.revealCaret(noteElement);
                    ModeContext.markCaretVisible();
                }

                Logger.logNoop('Click in already selected note - no action needed', {
                    noteId,
                    coordinates,
                    isEditing: true
                });
            }
        } else {
			            
			if (ModeContext.isEditing) {
				void CommandGate.run('mouse.deselect', async () => {
					await actionDeselectNote();
				});
			}
                        
            Logger.logDebug('Click near note but outside content bounds', {
                noteId,
                coordinates,
                elementBounds: {
                    left: rect.left,
                    right: rect.right,
                    top: rect.top,
                    bottom: rect.bottom
                },
                isEditing: false
            }, Logger.LogCategory.EVENT);
        }
	} else if (noteShellSelectionTarget) {
        const noteElement = noteShellSelectionTarget;

        if (noteElement.classList.contains('locked')) {
            Logger.logNoop('Click on locked note ignored', {
                noteId: noteElement.dataset.noteId,
                reason: 'note_locked'
            });
            event.preventDefault();
            event.stopPropagation();
            return;
        }

        const noteId = noteElement.dataset.noteId;
        if (!noteId) {
            throw new Error('Note shell selection target missing data-note-id attribute');
        }

        if (noteElement.classList.contains('search-redacted')) {
            const revealResult = revealRedactedNoteWithScrollPreservation(noteId);
            Logger.logAction('reveal search-redacted note', {
                noteId,
                result: revealResult.reason,
                revealedCount: revealResult.revealedCount,
                scopeNoteId: revealResult.scopeNoteId,
            });
            event.preventDefault();
            event.stopPropagation();
            return;
        }

        if (ModeContext.isSearching) {
            console.log('DEBUG: About to call exitSearchMode', {
                isSearching: ModeContext.isSearching,
                where: 'click in note shell'
            });
            actionExitSearchMode();
        } else {
            console.log('DEBUG: Search mode already inactive', {
                isSearching: ModeContext.isSearching,
                where: 'click in note shell'
            });
        }

        // Captured now, before anything changes: the clicked spot stays under
        // the pointer once the note shows its editable source, with the caret showing there.
        const enterEditOptions = {
            initialCaretVisibility: 'visible',
            clickAnchor: captureClickAnchor(noteElement, event.clientX, event.clientY),
        };
        if (!isEditedHere(noteId, noteElement)) {
            if (ModeContext.currentNoteId) {
                // Keys typed while it opens are kept and typed into it (type-ahead-service.js);
                // only the command that runs opens it (a click right after a mouse-down finds it busy).
                let opening = TypeAhead.NONE;
                void CommandGate.run('mouse.switch_note', async () => {
                    opening = TypeAhead.begin(noteId);
                    await actionSwitchNotes(noteId, enterEditOptions);
                }).then(() => TypeAhead.finish(opening));
            } else {
                // Keys typed while it opens are kept and typed into it (type-ahead-service.js);
                // only the command that runs opens it (a click right after a mouse-down finds it busy).
                let opening = TypeAhead.NONE;
                void CommandGate.run('mouse.select_note', async () => {
                    opening = TypeAhead.begin(noteId);
                    await actionSelectNote(noteId, enterEditOptions);
                }).then(() => TypeAhead.finish(opening));
            }

            Logger.logDebug('Click in note shell - selecting note', {
                noteId,
                coordinates,
                isEditing: true
            }, Logger.LogCategory.EVENT);
        } else {
            // A click on a note selected without a caret (a pasted note) shows it.
            if (ModeContext.isCaretHidden && ModeContext.currentNoteId === noteId) {
                DOMUtils.revealCaret(noteElement);
                ModeContext.markCaretVisible();
            }

            Logger.logNoop('Click in already selected note shell - no action needed', {
                noteId,
                coordinates,
                isEditing: true
            });
        }
	} else if (searchField) {
		void CommandGate.run('mouse.enter_search_mode', async () => {
			await actionEnterSearchMode();
		});
	                
		Logger.logDebug('Click in search field', { coordinates }, Logger.LogCategory.EVENT);
	} else if (createButton) {
        
        if (ModeContext.isLoading) {
            Logger.logNoop('Create button clicked while system is loading - ignoring', {
                coordinates,
                isLoading: true
            });
            return; 
        }
                
        if (ModeContext.isSearching) {
            console.log('DEBUG: About to call exitSearchMode', { 
                isSearching: ModeContext.isSearching, 
                where: 'create note button' 
            });
            actionExitSearchMode();
        } else {
            console.log('DEBUG: Search mode already inactive', { 
                isSearching: ModeContext.isSearching, 
                where: 'create note button' 
            });
        }
                
        Logger.logDebug('Create note button clicked', { coordinates }, Logger.LogCategory.EVENT);
		void CommandGate.run('mouse.create_note', async () => {
			await createNote();
		});
	} else {

		if (ModeContext.isEditing) {
			void CommandGate.run('mouse.deselect', async () => {
				await actionDeselectNote();
			});
			            
			Logger.logDebug('Click outside any note - exiting edit mode', {
				coordinates,
                isEditing: false,
                currentNoteId: null
            }, Logger.LogCategory.EVENT);
        }

        if (ModeContext.isSearching) {
            console.log('DEBUG: About to call exitSearchMode', { 
                isSearching: ModeContext.isSearching, 
                where: 'click outside handler' 
            });
            actionExitSearchMode();
        } else {
            console.log('DEBUG: Search mode already inactive', { 
                isSearching: ModeContext.isSearching, 
                where: 'click outside handler' 
            });
        }
    }
}

function handleAiChatOpenAllReferencesClick(event) {
    if (!event.target) {
        throw new Error('AI reference collection click missing target element');
    }
    const link = event.target.closest('.ai-chat-open-all-references');
    if (!link) {
        return false;
    }

    event.preventDefault();
    event.stopPropagation();

    // What the click does is decided in reference-click-policy-service.js, where every case is tested.
    const { action, leavesEditing } = decideReferenceClick({
        link: REFERENCE_LINK.AI_ALL_REFERENCES,
        isEditing: ModeContext.isEditing,
        isInCopiedAiAnswer: isInCopiedAiAnswer(link),
        isConnected: ModeContext.isConnected,
    });
    if (action === REFERENCE_CLICK.IGNORE) {
        return true;
    }
    if (action === REFERENCE_CLICK.IGNORE_DISCONNECTED) {
        Logger.logNoop('AI reference collection click ignored while disconnected', {
            isConnected: false,
        });
        return true;
    }

    const referenceQuery = link.dataset.refQuery;
    if (typeof referenceQuery !== 'string' || referenceQuery.length === 0) {
        throw new Error('AI reference collection link missing reference query');
    }

    void CommandGate.run('mouse.open_reference_collection_in_new_tab', async () => {
        await leaveEditing(leavesEditing);
        await openReferenceQueryInNewTab(referenceQuery, 'references');
    });
    return true;
}

// An AI answer copied into a note: its links act while that note is edited.
function isInCopiedAiAnswer(link) {
    return link.closest('.ai-chat-message-content[data-markdown-rendered="true"]') !== null;
}

// What a click on a link that opens another view does (the Referenced by badge, a search link,
// an embedded search) is decided in view-link-click-policy-service.js, where every case is
// tested. Returns the decision, having noted a click ignored while disconnected.
function decideViewLink(link, what) {
    const decided = decideViewLinkClick({ link, isEditing: ModeContext.isEditing, isConnected: ModeContext.isConnected });
    if (decided.action === VIEW_LINK_CLICK.IGNORE_DISCONNECTED) {
        Logger.logNoop(`${what} click ignored while disconnected`, { isConnected: false });
    }
    return decided;
}

function handleBacklinksLinkClick(event) {
    const link = event.target.closest('.note-backlinks-link');
    if (!link) {
        return false;
    }
    event.preventDefault();
    event.stopPropagation();
    const { action, leavesEditing } = decideViewLink(VIEW_LINK.BACKLINKS, 'Referenced by badge');
    if (action !== VIEW_LINK_CLICK.OPEN_BACKLINKS) {
        return true;
    }
    const sourceNoteId = link.dataset.sourceNoteId;
    if (typeof sourceNoteId !== 'string' || sourceNoteId.length === 0) {
        throw new Error('Referenced by badge missing source note id');
    }
    // The Referenced by badge (docs/ui/references.md): a note being edited is saved and
    // left first, as for any view the badge opens over it.
    void CommandGate.run('mouse.open_backlinks', async () => {
        await leaveEditing(leavesEditing);
        await openBacklinksInNewTab(sourceNoteId);
    });
    return true;
}

// A link that opens a search (search_links.py): the search context with the same terms, or a new
// one; the context you were in is left as it was (docs/ready-to-build/search-links.md §3).
function handleSearchLinkClick(event) {
    const link = event.target instanceof Element ? event.target.closest('.note-search-link') : null;
    if (link === null) {
        return false;
    }
    event.preventDefault();
    event.stopPropagation();
    const { action, leavesEditing } = decideViewLink(VIEW_LINK.SEARCH, 'Search link');
    if (action !== VIEW_LINK_CLICK.OPEN_SEARCH) {
        return true;
    }
    const search = link.dataset.searchQuery;
    if (typeof search !== 'string' || search.trim() === '') {
        throw new Error('A search link must carry its search');
    }
    void CommandGate.run('mouse.open_search_link', async () => {
        await leaveEditing(leavesEditing);
        const answer = await NotesAPI.searchContextForSearch(search);
        const goes = decideSearchLinkTarget({ found: answer.found, tabId: answer.tabId, activeTabId: ModeContext.activeTabId });
        if (goes === SEARCH_LINK_GOES.NEW_CONTEXT) {
            await openSearchInNewSearchContext(search, 'search-link');
        }
        if (goes === SEARCH_LINK_GOES.OTHER_CONTEXT) {
            await switchToTabContext(answer.tabId, {});
        }
    });
    return true;
}

// Which part of an embedded search was clicked.
function searchEmbedPartOf(target) {
    if (target.closest('.note-search-embed-toggle') !== null) {
        return VIEW_LINK.EMBED_FOLD;
    }
    if (target.closest('.note-search-embed-result[data-result-note-id]') !== null) {
        return VIEW_LINK.EMBED_RESULT;
    }
    return VIEW_LINK.EMBED_ELSEWHERE;
}

// An embedded search (search_links.py, search-links.md §11): its arrow folds it; a result goes to its
// note as a note link does. The heading and "… and N more" are search links (handleSearchLinkClick).
function handleSearchEmbedClick(event) {
    const embed = event.target instanceof Element ? event.target.closest('.note-search-embed') : null;
    if (embed === null) {
        return false;
    }
    event.preventDefault();
    event.stopPropagation();
    const { action, leavesEditing } = decideViewLink(searchEmbedPartOf(event.target), 'Embedded search result');
    if (action === VIEW_LINK_CLICK.FOLD_EMBED) {
        const toggle = event.target.closest('.note-search-embed-toggle');
        void CommandGate.run('mouse.fold_search_embed', async () => {
            await toggleSearchEmbedFold(toggle);
        });
        return true;
    }
    if (action !== VIEW_LINK_CLICK.OPEN_NOTE) {
        return true;
    }
    const result = event.target.closest('.note-search-embed-result[data-result-note-id]');
    void CommandGate.run('mouse.open_search_embed_result', async () => {
        await leaveEditing(leavesEditing);
        await openReferenceInNewTab(result.dataset.resultNoteId);
    });
    return true;
}

function handleReferenceLinkClick(event) {
    if (!event.target) {
        throw new Error('Reference interaction missing target element');
    }
    const link = event.target.closest('.note-reference-link');
    if (!link) {
        return false;
    }

    event.preventDefault();
    event.stopPropagation();

    // An AI answer's reference carries the search that found its evidence, and opens that.
    const referenceQueryElement = link.closest('[data-ref-query]');
    let kind = REFERENCE_LINK.NOTE;
    if (referenceQueryElement !== null) {
        kind = REFERENCE_LINK.AI_REFERENCE;
    }
    const { action, leavesEditing } = decideReferenceClick({
        link: kind,
        isEditing: ModeContext.isEditing,
        isInCopiedAiAnswer: isInCopiedAiAnswer(link),
        isConnected: ModeContext.isConnected,
    });
    if (action === REFERENCE_CLICK.IGNORE) {
        return true;
    }
    if (action === REFERENCE_CLICK.IGNORE_DISCONNECTED) {
        Logger.logNoop('Reference link click ignored while disconnected', {
            isConnected: false,
        });
        return true;
    }

    if (action === REFERENCE_CLICK.OPEN_QUERY) {
        const referenceQuery = referenceQueryElement.dataset.refQuery;
        if (typeof referenceQuery !== 'string' || referenceQuery.length === 0) {
            throw new Error('AI reference link missing exact evidence query');
        }
        void CommandGate.run('mouse.open_ai_reference_in_new_tab', async () => {
            await leaveEditing(leavesEditing);
            await openReferenceQueryInNewTab(referenceQuery, 'reference');
        });
        return true;
    }

    const container = link.closest('.note-reference-block');
    if (!container) {
        throw new Error('Reference interaction missing .note-reference-block container');
    }
    const referenceNoteId = container.dataset.refNoteId;
    if (typeof referenceNoteId !== 'string' || referenceNoteId.length === 0) {
        throw new Error('Reference link missing target note id');
    }

    // A link to a place in the note ([[note#words]]) carries its words; a link to the whole note, none.
    const section = container.getAttribute('data-ref-section');
    void CommandGate.run('mouse.open_reference_in_new_tab', async () => {
        await leaveEditing(leavesEditing);
        await openReferenceInNewTab(referenceNoteId);
        if (section !== null) {
            await showLinkedText(section);
        }
    });
    return true;
}

// The picture a gallery tile shows, once loaded: the theme's one, for a drawing.
function shownPictureOf(tile) {
    const picture = Array.from(tile.querySelectorAll('img')).find((image) => (
        image.currentSrc !== '' && !image.hidden && getComputedStyle(image).display !== 'none'
    ));
    return picture === undefined ? null : picture;
}

function isGalleryDrawing(tile) {
    return tile.querySelector('.note-file-excalidraw-embed') !== null;
}

function showGalleryFullScreen(clickedTile) {
    const gallery = galleryElementOf(clickedTile);
    if (gallery === null) {
        throw new Error('A gallery tile must be in a note');
    }
    const galleryNoteId = galleryNoteIdOf(gallery);
    const pictures = [];
    let index = -1;
    for (const tile of clickedTile.closest('.meta-gallery-grid').querySelectorAll('.meta-gallery-tile')) {
        const picture = shownPictureOf(tile);
        if (picture === null) {
            continue;
        }
        if (tile === clickedTile) {
            index = pictures.length;
        }
        // A PDF's picture is its first page (note_gallery.py): Open shows the whole PDF. A
        // drawing's Open is its editor.
        const isFirstPage = tile.querySelector('[data-picture-source="first-page"]') !== null;
        const isDrawing = isGalleryDrawing(tile);
        pictures.push({
            src: picture.currentSrc, alt: picture.alt, noteId: tile.dataset.galleryNoteId,
            openFileId: isFirstPage || isDrawing ? tile.dataset.fileRefId : '',
            isDrawing,
        });
    }
    // A drawing opens in its editor, as a double-click on a drawing in a note does (the maintainer,
    // 2026-11-11): full screen showed a drawing faint on the dimmed list.
    if (isGalleryDrawing(clickedTile)) {
        void openDiagramEditor(clickedTile.dataset.fileRefId, clickedTile.dataset.galleryNoteId);
        return;
    }
    // A click on a tile opens what it shows (the maintainer, 2026-11-21: "I click on it and
    // nothing happens"). A picture opens full screen, below. Every other file opens in the
    // viewer: a PDF, whether its tile shows its first page, is still loading it or shows its
    // badge; a Markdown, text, code or data file drawn as a small page; a file shown by its
    // badge; and an image whose picture has not loaded yet.
    const isPdf = clickedTile.querySelector('[data-picture-source="first-page"]') !== null;
    const hasFile = clickedTile.hasAttribute('data-file-ref-id');
    if (hasFile && (isPdf || index === -1)) {
        void CommandGate.run('mouse.open_file_viewer', async () => {
            await openFileViewer(clickedTile.dataset.fileRefId);
        });
        return;
    }
    // A picture written in the note's text (no file) that has not loaded has nothing to show yet.
    if (index === -1) {
        return;
    }
    zoomGallery({
        pictures,
        index,
        // From an embed whose source the list doesn't show there is no note to go to: no button.
        canGoToNote: isGalleryNoteListed(galleryNoteId),
        onGoToNote: (noteId) => {
            void CommandGate.run('mouse.gallery_go_to_note', async () => {
                await goToGalleryItem(galleryNoteId, noteId);
            });
        },
        onOpen: (picture) => {
            if (picture.isDrawing) {
                void openDiagramEditor(picture.openFileId, picture.noteId);
                return;
            }
            void CommandGate.run('mouse.open_file_viewer', async () => {
                await openFileViewer(picture.openFileId);
            });
        },
    });
}

// The switch beside a gallery's fold arrow: its grid or its children (gallery-view-service.js).
function handleGallerySwitchClick(event) {
    const toggle = event.target instanceof Element ? event.target.closest('.meta-gallery-switch') : null;
    if (toggle === null) {
        return false;
    }
    event.preventDefault();
    event.stopPropagation();
    // Decided in control-click-policy-service.js, where every case is tested.
    if (decideGallerySwitchClick({ isEditing: ModeContext.isEditing }) === CONTROL_CLICK.NOTHING) {
        return true;
    }
    const gallery = galleryElementOf(toggle);
    if (gallery === null) {
        throw new Error('A gallery switch must be in a note');
    }
    const galleryNoteId = galleryNoteIdOf(gallery);
    void CommandGate.run('mouse.gallery_switch', async () => {
        await toggleGalleryOutline(galleryNoteId);
    });
    return true;
}

function handleFileReferenceClick(event) {
    if (!event.target) {
        throw new Error('File reference click missing target element');
    }

    const button = event.target.closest('button.note-file-reference-link, .note-file-action, .note-file-media-play');
    if (!button) {
        return false;
    }

    event.preventDefault();
    event.stopPropagation();

    // What the click does is decided in file-click-policy-service.js, where every case is tested.
    const kind = fileButtonOf([...button.classList]);
    const isCardOutsideEditedNote = ModeContext.isEditing && kind === FILE_BUTTON.CARD_ACTION && isOutsideEditedNote(button);
    const { action, leavesEditing } = decideFileClick({
        button: kind,
        isEditing: ModeContext.isEditing,
        isCardOutsideEditedNote,
        isConnected: ModeContext.isConnected,
        opensInViewer: opensInViewer(button),
    });
    if (action === FILE_CLICK.IGNORE) {
        return true;
    }
    if (action === FILE_CLICK.IGNORE_DISCONNECTED) {
        Logger.logNoop('File reference click ignored while disconnected', {
            isConnected: false,
        });
        return true;
    }
    // A gallery's tile shows its picture full screen among the gallery's others, once it has
    // loaded (note_gallery.py); a picture written in a note's text has no file id.
    if (action === FILE_CLICK.SHOW_GALLERY) {
        showGalleryFullScreen(button);
        return true;
    }

    const fileId = button.dataset.fileRefId;
    if (typeof fileId !== 'string' || fileId.length === 0) {
        throw new Error('File reference click missing file id');
    }
    if (action === FILE_CLICK.PLAY) {
        void CommandGate.run('mouse.play_media_file', async () => {
            await playMediaFile(button);
        });
        return true;
    }
    if (action === FILE_CLICK.OPEN) {
        void CommandGate.run('mouse.open_file_viewer', async () => {
            await leaveEditing(leavesEditing);
            await openFileViewer(fileId);
        });
        return true;
    }
    void CommandGate.run('mouse.download_file_reference', async () => {
        await leaveEditing(leavesEditing);
        await downloadFileReference(fileId);
    });
    return true;
}

// The edit saved and left, when the click asks for it and a note is still edited as its
// command's turn comes.
async function leaveEditing(leavesEditing) {
    if (leavesEditing && ModeContext.isEditing) {
        await actionDeselectNote();
    }
}

// Whether `button` is in no part of the note being edited.
function isOutsideEditedNote(button) {
    const note = button.closest('.note');
    if (note === null) {
        throw new Error('A file card button must be in a note');
    }
    return note.dataset.noteId !== ModeContext.currentNoteId;
}

function handleReferenceSourceIndicatorClick(event) {
    if (!event.target) {
        throw new Error('Reference source indicator click missing target element');
    }

    const indicator = event.target.closest('#reference-source-indicator');
    if (!indicator) {
        return false;
    }

    event.preventDefault();
    event.stopPropagation();

    // Decided in control-click-policy-service.js, where every case is tested.
    const { part, button } = viewChipPartOf(event.target);
    const action = decideViewChipClick({
        part,
        // An arrow with nowhere to go is hidden and does nothing.
        isUnavailable: button !== null && button.classList.contains('is-unavailable'),
        isConnected: ModeContext.isConnected,
    });
    if (action === VIEW_CHIP_CLICK.REFUSE) {
        Logger.logNoop('Reference source indicator close ignored while disconnected', {
            isConnected: false,
        });
    }
    if (action === VIEW_CHIP_CLICK.BACK) {
        void CommandGate.run('mouse.reference_view_back', async () => {
            await navigateBackFromReferenceContext();
        });
    }
    if (action === VIEW_CHIP_CLICK.FORWARD) {
        void CommandGate.run('mouse.reference_view_forward', async () => {
            await navigateForwardReference();
        });
    }
    if (action === VIEW_CHIP_CLICK.CLOSE) {
        void CommandGate.run('mouse.reference_source_close', async () => {
            await navigateToReferenceOrigin();
        });
    }
    return true;
}

// Which part of the chip naming a reference view was clicked, and its button (null for the
// chip itself).
function viewChipPartOf(target) {
    const buttonSelectors = [
        [VIEW_CHIP_PART.CLOSE, '#reference-source-indicator-clear'],
        [VIEW_CHIP_PART.BACK, '#reference-view-chip-back'],
        [VIEW_CHIP_PART.FORWARD, '#reference-view-chip-forward'],
    ];
    for (const [part, selector] of buttonSelectors) {
        const button = target.closest(selector);
        if (button !== null) {
            return { part, button };
        }
    }
    return { part: VIEW_CHIP_PART.CHIP, button: null };
}

function isLockedOrHiddenBySearch(noteElement) {
    return ['locked', 'search-redacted'].some((name) => noteElement.classList.contains(name));
}

// An embedded note's arrow: collapses or expands that note everywhere.
function handleEmbedCollapseToggle(event, toggle) {
    const hostElement = toggle.closest('.note');
    if (!hostElement) {
        throw new Error('Embed collapse arrow missing its host note element');
    }
    // Decided in control-click-policy-service.js, where every case is tested.
    const action = decideEmbedArrowPress({
        isConnected: ModeContext.isConnected,
        isHostLockedOrHidden: isLockedOrHiddenBySearch(hostElement),
    });
    if (action === CONTROL_CLICK.PASS) {
        return false;
    }
    const noteId = toggle.dataset.embedCollapseNoteId;
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('Embed collapse arrow missing its note id');
    }
    const collapse = toggle.getAttribute('aria-expanded') === 'true';
    event.preventDefault();
    event.stopPropagation();
    void CommandGate.run('mouse.toggle_embed_collapse', async () => {
        await setEmbeddedNoteCollapse(noteId, collapse);
    });
    return true;
}

function handleTodoToggleClick(event) {
    if (!event) {
        throw new Error('handleTodoToggleClick called without an event object');
    }
    if (!event.target) {
        throw new Error('Todo toggle click missing target element');
    }

    const toggleElement = event.target.closest(STATUS_TOGGLE_SELECTOR);
    if (!toggleElement) {
        return false;
    }

    const noteElement = toggleElement.closest('.note');
    if (!noteElement) {
        throw new Error('Todo toggle missing parent note element');
    }
    const press = decideTaskBoxPressOn(toggleElement, noteElement);
    if (press === TASK_BOX_PRESS.PASS) {
        return false;
    }
    event.preventDefault();
    event.stopPropagation();
    if (press === TASK_BOX_PRESS.NOTHING) {
        return true;
    }
    const noteId = noteElement.dataset.noteId;
    if (!noteId) {
        throw new Error('Todo toggle note missing its note id');
    }

    void CommandGate.run('mouse.toggle_todo', async () => {
        await toggleTodoDone(noteId);
    });

    return true;
}

// What a press on a task's box in `noteElement` does, decided in
// task-box-press-policy-service.js, where every case is tested.
function decideTaskBoxPressOn(box, noteElement) {
    return decideTaskBoxPress({
        isConnected: ModeContext.isConnected,
        isNoteLockedOrHidden: noteElement.classList.contains('locked') || noteElement.classList.contains('search-redacted'),
        isInEmbed: box.closest('.note-embed-node, .note-search-embed') !== null,
    });
}

// As the @todo box (handleTodoToggleClick): a press ticks or empties the task; in an
// embed it shows its source's state and does nothing; a locked or search-hidden note
// changes nothing.
function handleMarkdownTaskToggleClick(event, toggleElement) {
    const noteElement = toggleElement.closest('.note');
    if (!noteElement) {
        throw new Error('Markdown task box missing its note element');
    }
    const press = decideTaskBoxPressOn(toggleElement, noteElement);
    if (press === TASK_BOX_PRESS.PASS) {
        return false;
    }
    event.preventDefault();
    event.stopPropagation();
    if (press === TASK_BOX_PRESS.NOTHING) {
        return true;
    }
    const noteId = noteElement.dataset.noteId;
    const taskIndex = Number(toggleElement.dataset.taskIndex);
    if (!noteId || !Number.isInteger(taskIndex)) {
        throw new Error('Markdown task box missing its note id or task index');
    }
    const isTicked = toggleElement.getAttribute('aria-checked') !== 'true';
    void CommandGate.run('mouse.toggle_markdown_task', async () => {
        await toggleMarkdownTask(noteId, taskIndex, isTicked);
    });
    return true;
}

// A click on a folding callout's title, or a <details> fold's (docs/ui/content-formatting.md,
// Callouts and HTML): the browser opens or closes it at once, and its - or + (the fold's
// open attribute) is written into the note so the fold stays; in an embed it folds there
// only, and a locked or search-hidden note changes nothing.
function handleMarkdownCalloutTitleClick(event) {
    const summary = viewModeCalloutTitleAt(event.target);
    if (summary === null) {
        return;
    }
    const noteElement = summary.closest('.note');
    // Decided in fold-title-click-policy-service.js, where every case is tested.
    const click = decideFoldTitleClick({
        isConnected: ModeContext.isConnected,
        isInEmbed: summary.closest('.note-embed-node') !== null,
        isNoteLockedOrHidden: noteElement.classList.contains('locked') || noteElement.classList.contains('search-redacted'),
    });
    if (click === FOLD_TITLE_CLICK.FOLD_HERE_ONLY) {
        return;
    }
    if (click === FOLD_TITLE_CLICK.REFUSE) {
        event.preventDefault();
        return;
    }
    const fold = summary.parentElement;
    const noteId = noteElement.dataset.noteId;
    // The click's own toggle comes after this handler: the state asked for is the opposite.
    const isOpen = !fold.open;
    if (fold.classList.contains('meta-markdown-html-fold')) {
        const foldIndex = Number(fold.dataset.foldIndex);
        if (!noteId || !Number.isInteger(foldIndex)) {
            throw new Error('Markdown fold title missing its note id or fold index');
        }
        void CommandGate.run('mouse.toggle_markdown_fold', async () => {
            await toggleMarkdownFold(noteId, foldIndex, isOpen);
        });
        return;
    }
    const calloutIndex = Number(fold.dataset.calloutIndex);
    if (!noteId || !Number.isInteger(calloutIndex)) {
        throw new Error('Markdown callout title missing its note id or callout index');
    }
    void CommandGate.run('mouse.toggle_markdown_callout', async () => {
        await toggleMarkdownCallout(noteId, calloutIndex, isOpen);
    });
}

function handleCredentialCopyClick(event) {
    if (!event) {
        throw new Error('handleCredentialCopyClick called without an event object');
    }
    if (!event.target) {
        throw new Error('Credential copy click missing target element');
    }

    const valueElement = event.target.closest(CREDENTIAL_VALUE_SELECTOR);
    if (!valueElement) {
        return false;
    }

    const copyValue = valueElement.dataset.copyValue;
    if (typeof copyValue !== 'string') {
        throw new Error('Credential value missing data-copy-value attribute');
    }

    event.preventDefault();
    event.stopPropagation();

    triggerCopyFeedback(valueElement, CREDENTIAL_COPY_CLASS);
    void copyTextToClipboard(copyValue, valueElement, CREDENTIAL_COPY_CLASS);
    // A credential's copy says nothing of the value, not even its length.
    Logger.logAction('credential.copy', {});
    return true;
}

function handleEmailClick(event) {
    if (!event) {
        throw new Error('handleEmailClick called without an event object');
    }
    if (!event.target) {
        throw new Error('Email click missing target element');
    }

    const emailElement = event.target.closest(EMAIL_VALUE_SELECTOR);
    if (!emailElement) {
        return false;
    }

    if (decideEmailClick({ isEditing: ModeContext.isEditing }) === VALUE_CLICK.PASS) {
        return false;
    }

    event.stopPropagation();
    return true;
}

function handleCopyableClick(event) {
    if (!event) {
        throw new Error('handleCopyableClick called without an event object');
    }
    if (!event.target) {
        throw new Error('Copyable click missing target element');
    }

    const copyableElement = event.target.closest(COPYABLE_SELECTOR);
    if (!copyableElement) {
        return false;
    }

    let copyValue = '';
    if (typeof copyableElement.dataset.copyValue === 'string') {
        copyValue = copyableElement.dataset.copyValue;
    } else if (copyableElement.textContent !== null) {
        copyValue = copyableElement.textContent;
    }
    copyValue = normalizeCopyableText(copyValue);

    const selection = window.getSelection();
    // Decided in value-click-policy-service.js, where every case is tested.
    const click = decideCopyableClick({
        isEditing: ModeContext.isEditing,
        hasSelection: selection !== null && !selection.isCollapsed,
        isOnLink: event.target.closest('a') !== null,
        text: copyValue,
    });
    if (click === VALUE_CLICK.PASS) {
        return false;
    }

    event.preventDefault();
    event.stopPropagation();

    void copyTextToClipboard(copyValue, copyableElement, COPYABLE_COPY_CLASS);
    Logger.logAction('copyable.copy', { valueLength: copyValue.length });
    return true;
}

// A note being dragged to a new place: a change from another view waits until it lands
// (live-changes-service.js).
export function isMovingNoteByDrag() {
    return moduleState.moveDragContext !== null;
}

export function normalizeCopyableText(text) {
    if (typeof text !== 'string') {
        return '';
    }
    const normalized = text.replace(/\u00a0/g, ' ');
    if (!normalized.includes('\n')) {
        return normalized.trimStart();
    }
    const lines = normalized.split('\n');
    const nonEmpty = lines.filter((line) => line.trim() !== '');
    if (nonEmpty.length === 0) {
        return normalized;
    }
    const indents = nonEmpty.map((line) => line.match(/^[ \\t]*/)[0].length);
    const minIndent = Math.min(...indents);
    if (minIndent <= 0) {
        return normalized;
    }
    return lines
        .map((line) => (line.startsWith(' '.repeat(minIndent)) ? line.slice(minIndent) : line))
        .join('\n');
}

function delayShellPoll() {
    return new Promise((resolve) => {
        window.setTimeout(resolve, SHELL_POLL_INTERVAL_MS);
    });
}

async function runShellSession(shellElement, outputElement, noteId) {
    if (!(shellElement instanceof HTMLElement)) {
        throw new Error('runShellSession requires shellElement');
    }
    if (!(outputElement instanceof HTMLElement)) {
        throw new Error('runShellSession requires outputElement');
    }
    if (typeof noteId !== 'string' || noteId === '') {
        throw new Error('runShellSession requires noteId');
    }

    let snapshot = await runShellNote(noteId, SHELL_RUN_TIMEOUT_SECONDS);
    ensureShellOutputStructure(outputElement, noteId);
    renderShellSnapshot(outputElement, shellElement, snapshot);
    const runId = snapshot.runId;
    if (typeof runId !== 'string' || runId === '') {
        return;
    }

    while (snapshot.status === 'running') {
        await delayShellPoll();
        snapshot = await getShellRun(noteId, runId);
        renderShellSnapshot(outputElement, shellElement, snapshot);
    }
}

function handleShellRunClick(event) {
    if (!event) {
        throw new Error('handleShellRunClick called without an event object');
    }
    if (!event.target) {
        throw new Error('Shell run click missing target element');
    }
    const scriptElement = event.target.closest('.meta-shell-script');
    if (!scriptElement) {
        return false;
    }
    const shellElement = scriptElement.closest(SHELL_SELECTOR);
    if (!shellElement) {
        return false;
    }

    const noteElement = shellElement.closest('.note');
    if (!noteElement) {
        throw new Error('Shell click missing parent note element');
    }
    // Decided in control-click-policy-service.js, where every case is tested.
    const action = decideShellRunClick({
        isEditing: ModeContext.isEditing,
        isConnected: ModeContext.isConnected,
        isRunning: shellElement.classList.contains(SHELL_RUNNING_CLASS),
        isNoteLockedOrHidden: isLockedOrHiddenBySearch(noteElement),
    });
    if (action === CONTROL_CLICK.PASS) {
        return false;
    }
    if (action === CONTROL_CLICK.NOTHING) {
        return true;
    }
    const noteId = noteElement.dataset.noteId;
    if (!noteId) {
        throw new Error('Shell click note missing data-note-id attribute');
    }

    event.preventDefault();
    event.stopPropagation();

    const outputElement = ensureShellOutputElement(shellElement);
    ensureShellOutputStructure(outputElement, noteId);
    renderShellSnapshot(outputElement, shellElement, {
        runId: '',
        status: 'running',
        exitCode: NO_EXIT_CODE,
        stdout: '',
        stderr: '',
        durationMs: 0,
        errorMessage: '',
    });

    void runShellSession(shellElement, outputElement, noteId).catch((error) => {
            rethrowUnexpectedError(error);
        renderShellError(outputElement, shellElement, error);
        shellElement.classList.remove(SHELL_RUNNING_CLASS);
    });

    return true;
}

export async function copyTextToClipboard(text, valueElement, feedbackClass) {
    if (typeof text !== 'string') {
        throw new Error('copyTextToClipboard requires a string');
    }
    if (typeof feedbackClass !== 'string' || feedbackClass === '') {
        throw new Error('copyTextToClipboard requires feedbackClass string');
    }

    const clipboard = navigator.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
        const writePromise = clipboard.writeText(text);
        if (writePromise && typeof writePromise.then === 'function') {
            const writeSucceeded = await writePromise
                .then(() => true)
                .catch((error) => {
            rethrowUnexpectedError(error);
                    let errorMessage = String(error);
                    if (error && typeof error.message === 'string') {
                        errorMessage = error.message;
                    }
                    Logger.logDebug('Clipboard writeText failed', {
                        error: errorMessage
                    }, Logger.LogCategory.EVENT);
                    return false;
                });

            if (writeSucceeded) {
                triggerCopyFeedback(valueElement, feedbackClass);
                return;
            }
        }
    }

    const body = document.body;
    if (!body) {
        throw new Error('Document body missing during clipboard fallback');
    }

    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';

    body.appendChild(textarea);
    textarea.focus();
    textarea.select();

    const execPromise = Promise.resolve().then(() => document.execCommand('copy'));
    const success = await execPromise
        .catch((error) => {
            rethrowUnexpectedError(error);
            let errorMessage = String(error);
            if (error && typeof error.message === 'string') {
                errorMessage = error.message;
            }
            Logger.logDebug('Clipboard fallback threw an error', {
                error: errorMessage
            }, Logger.LogCategory.EVENT);
            return false;
        })
        .finally(() => {
            body.removeChild(textarea);
        });

    if (!success) {
        Logger.logDebug('Clipboard fallback copy failed', {
            valueLength: text.length
        }, Logger.LogCategory.EVENT);
        return;
    }

    triggerCopyFeedback(valueElement, feedbackClass);
}

function triggerCopyFeedback(valueElement, feedbackClass) {
    if (!valueElement || !valueElement.classList) {
        return;
    }
    if (typeof feedbackClass !== 'string' || feedbackClass === '') {
        return;
    }

    if (!document.body.contains(valueElement) && valueElement.isConnected !== true) {
        return;
    }

    const existingTimer = copyFeedbackTimers.get(valueElement);
    if (existingTimer) {
        window.clearTimeout(existingTimer);
    }

    const alreadyAnimating = valueElement.classList.contains(feedbackClass);
    if (!alreadyAnimating) {
        valueElement.classList.remove(feedbackClass);
        void valueElement.offsetWidth;
        valueElement.classList.add(feedbackClass);
    }

    const timer = window.setTimeout(() => {
        valueElement.classList.remove(feedbackClass);
    }, COPY_FEEDBACK_ANIMATION_MS);
    copyFeedbackTimers.set(valueElement, timer);
}

function handleCollapseToggleInteraction(event, collapseToggle, interactionSource) {
    if (!collapseToggle) {
        throw new Error('handleCollapseToggleInteraction called without target collapse toggle');
    }

    if (event.clientX === undefined || event.clientY === undefined) {
        throw new Error(`Invalid MouseEvent: missing coordinates (type: ${event.type})`);
    }

    const noteElement = collapseToggle.closest('.note');
    if (!noteElement) {
        throw new Error('Collapse toggle activated without parent .note element');
    }

    const noteId = noteElement.dataset?.noteId;
    if (!noteId) {
        throw new Error('Collapse toggle activated without a parent note id');
    }

    const coordinates = {
        x: event.clientX,
        y: event.clientY
    };

    const isCurrentlyCollapsed = noteElement.dataset.isCollapsed === 'true';
    const canCollapse = noteElement.dataset.canCollapse !== 'false';

    Logger.logDebug(
        interactionSource === 'mousedown' ? 'Collapse toggle pressed' : 'Collapse toggle clicked',
        {
            noteId,
            isCurrentlyCollapsed,
            canCollapse,
            coordinates
        },
        Logger.LogCategory.EVENT
    );

    const searchInput = document.getElementById('search-input');
    if (searchInput && typeof searchInput.blur === 'function') {
        searchInput.blur();
    }
    // Decided in fold-arrow-policy-service.js, where every case is tested.
    const { action, leavesSearch } = decideFoldArrowAction({
        isCollapsed: isCurrentlyCollapsed,
        canCollapse,
        isSearching: ModeContext.isSearching,
    });
    if (leavesSearch) {
        actionExitSearchMode();
    }

    event.preventDefault();
    event.stopPropagation();

    if (action === FOLD_ARROW.EXPAND) {
        void CommandGate.run('mouse.expand_note', async () => {
            await expandNote(noteId);
        });
        return;
    }

    if (action === FOLD_ARROW.COLLAPSE) {
        void CommandGate.run('mouse.collapse_note', async () => {
            await collapseNote(noteId);
        });
        return;
    }

    Logger.logNoop('Collapse toggle ignored: note cannot collapse', {
        noteId
    });
}

function handleCollapsedChildrenIndicatorClick(event, indicator) {
    if (!indicator) {
        throw new Error('handleCollapsedChildrenIndicatorClick called without indicator');
    }
    if (event.clientX === undefined || event.clientY === undefined) {
        throw new Error(`Invalid MouseEvent: missing coordinates (type: ${event.type})`);
    }

    const noteElement = indicator.closest('.note');
    if (!noteElement) {
        throw new Error('Collapsed children indicator activated without parent .note element');
    }

    const noteId = noteElement.dataset?.noteId;
    if (!noteId) {
        throw new Error('Collapsed children indicator activated without a parent note id');
    }

    event.preventDefault();
    event.stopPropagation();

    const searchInput = document.getElementById('search-input');
    if (searchInput && typeof searchInput.blur === 'function') {
        searchInput.blur();
    }
    // Decided in fold-arrow-policy-service.js, where every case is tested.
    const { action, leavesSearch } = decideChildrenDotsClick({
        isCollapsed: noteElement.dataset.isCollapsed === 'true',
        isSearching: ModeContext.isSearching,
    });
    if (leavesSearch) {
        actionExitSearchMode();
    }

    if (action === FOLD_ARROW.NOTHING) {
        Logger.logNoop('Collapsed children indicator ignored: note is already expanded', {
            noteId,
        });
        return;
    }

    Logger.logDebug('Collapsed children indicator clicked', {
        noteId,
        coordinates: {
            x: event.clientX,
            y: event.clientY,
        },
    }, Logger.LogCategory.EVENT);

    void CommandGate.run('mouse.expand_note', async () => {
        await expandNote(noteId);
    });
}

function handleMouseOver(event) {
    if (!event) {
        throw new Error('handleMouseOver called without an event object');
    }

    const target = event.target;
    if (!target) {
        throw new Error('Mouseover event missing target element');
    }

    if (target instanceof Element && target.closest('#search-input')) {
        hideSearchContextsOverlay();
        return;
    }

    const noteElement = target.closest('.note');
    if (!noteElement) {
        return;
    }

    const noteId = noteElement.dataset.noteId;
    if (!noteId) {
        throw new Error('Note element missing data-note-id attribute in handleMouseOver');
    }

    if (ModeContext.hoveredNoteId === noteId) {
        return;
    }

    ModeContext.setHoveredNoteId(noteId);
    const didHideSearchSuggestions = hideSearchSuggestionsForSearchContextHover({
        isSearching: ModeContext.isSearching,
        noteId,
        pointerClientY: event.clientY,
    });

    Logger.logDebug('Pointer entered note', {
        noteId,
        isEditing: ModeContext.isEditing,
        didHideSearchSuggestions,
    }, Logger.LogCategory.EVENT);
}

function handleSearchSuggestionsPointerMove(event) {
    if (!event) {
        throw new Error('handleSearchSuggestionsPointerMove called without an event object');
    }

    const didHideSearchSuggestions = hideSearchSuggestionsForSearchContextPointerMove({
        isSearching: ModeContext.isSearching,
        pointerClientX: event.clientX,
        pointerClientY: event.clientY,
    });

    if (!didHideSearchSuggestions) {
        return;
    }

    Logger.logDebug('Search suggestions hidden after pointer left search context', {
        pointerClientX: Math.round(event.clientX),
        pointerClientY: Math.round(event.clientY),
    }, Logger.LogCategory.EVENT);
}

function handleSearchContextsPointerMove(event) {
    if (!event) {
        throw new Error('handleSearchContextsPointerMove called without an event object');
    }

    const didHideSearchContexts = hideSearchContextsOverlayForPointerMove({
        pointerClientX: event.clientX,
        pointerClientY: event.clientY,
    });

    if (!didHideSearchContexts) {
        return;
    }

    Logger.logDebug('Search contexts hidden after pointer left hover bounds', {
        pointerClientX: Math.round(event.clientX),
        pointerClientY: Math.round(event.clientY),
    }, Logger.LogCategory.EVENT);
}

function handleMouseOut(event) {
    if (!event) {
        throw new Error('handleMouseOut called without an event object');
    }

    const target = event.target;
    if (!target) {
        throw new Error('Mouseout event missing target element');
    }

    const noteElement = target.closest('.note');
    if (!noteElement) {
        return;
    }

    const noteId = noteElement.dataset.noteId;
    if (!noteId) {
        throw new Error('Note element missing data-note-id attribute in handleMouseOut');
    }

    const relatedTarget = event.relatedTarget;
    if (relatedTarget && noteElement.contains(relatedTarget)) {
        return;
    }

    if (ModeContext.hoveredNoteId !== noteId) {
        return;
    }

    ModeContext.setHoveredNoteId(null);

    Logger.logDebug('Pointer left note', {
        noteId
    }, Logger.LogCategory.EVENT);
}
