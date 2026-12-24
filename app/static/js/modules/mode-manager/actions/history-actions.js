import { findNoteElement, redrawsEditedNoteInWindow } from '../../editing-surface.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import { stateValuesEqual } from '../../application-state.js';
import * as Logger from '../mode-logger.js';
import { ErrorHandler } from '../../error-handler.js';
import { NotesAPI } from '../../api-client.js';
import { actionChangeNotes, NO_CREDIT, NO_NOTE_SAVED } from './change-actions.js';
import { CONFIG } from '../../config.js';
import { DOMUtils } from '../../dom-utils.js';
import { scrollNoteIntoView } from '../services/scroll-restoration-service.js';
import { detachEditorSurface } from '../../editor-toolbar.js';
import { clearTagBar } from '../services/tag-bar-service.js';
import { resolveHistoryEditingState } from '../services/history-selection-policy-service.js';
import { MS_PER_SECOND } from '../../time-units.js';

const NOTHING_TO_UNDO_BANNER_SECONDS = 5;
// After an undo or redo re-renders, the changed note is scrolled into view this much later.
const SCROLL_TO_CHANGED_NOTE_DELAY_MS = 300;

function applyScrollRestore(scrollRestore, contextLabel) {
    if (!scrollRestore || typeof scrollRestore !== 'object') {
        throw new Error(`${contextLabel} response missing scrollRestore object`);
    }

    const scrollY = scrollRestore.scrollY;
    if (typeof scrollY !== 'number' || scrollY < 0) {
        throw new Error(`${contextLabel} scrollRestore.scrollY must be a non-negative number`);
    }

    const scrollAnchor = scrollRestore.scrollAnchor;
    if (scrollAnchor !== null && typeof scrollAnchor !== 'object') {
        throw new Error(`${contextLabel} scrollRestore.scrollAnchor must be an object or null`);
    }

    // History navigation can restore to the same scroll position already held by the active tab.
    if (ModeContext.getTabScrollPosition(ModeContext.activeTabId) !== scrollY) {
        ModeContext.updateActiveTabScroll(scrollY);
    }
    // The server's history snapshot can also preserve the current anchor.
    // Compare after updating Y, since that transition clears the old anchor.
    if (!stateValuesEqual(ModeContext.getTabScrollAnchor(ModeContext.activeTabId), scrollAnchor)) {
        ModeContext.updateActiveTabScrollAnchor(scrollAnchor);
    }

    return typeof scrollRestore.focusNoteId === 'string' ? scrollRestore.focusNoteId : '';
}

function _applyHistorySelectionState({
    shouldEdit,
    noteId,
    priorEditingNoteId,
}) {
    if (shouldEdit) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('History selection state requires a non-empty noteId when shouldEdit is true');
        }
        const noteChanged = ModeContext.currentNoteId !== noteId;

        if (noteChanged) {
            ModeContext.setCurrentNoteId(noteId);
        }

        if (!ModeContext.isEditing) {
            ModeContext.setEditing(true);
        }
        if (noteChanged) {
            ModeContext.resetEditSessionState({ startedCollapsed: false });
        }

        // Undo/redo can keep editing the same visible note while only content changes.
        if (ModeContext.isCaretHidden) {
            ModeContext.markCaretVisible();
        }
        return;
    }

    if (ModeContext.currentContent !== null) {
        ModeContext.setCurrentContent(null);
    }

    let cleanupTarget = null;
    if (typeof priorEditingNoteId === 'string' && priorEditingNoteId.length > 0) {
        cleanupTarget = findNoteElement(priorEditingNoteId);
    }

    if (!cleanupTarget) {
        cleanupTarget = document.querySelector(`.${CONFIG.CLASSES.NOTE}.${CONFIG.CLASSES.EDITING}`);
    }

    if (cleanupTarget) {
        DOMUtils.setNoteEditable(cleanupTarget, false);
        DOMUtils.revealCaret(cleanupTarget);
    }

    detachEditorSurface();
    clearTagBar();

    if (ModeContext.isEditing) {
        ModeContext.setEditing(false);
    }

    if (ModeContext.currentNoteId !== null) {
        ModeContext.setCurrentNoteId(null);
    }
}

export async function actionUndo() {
    await stepThroughHistory('undo', (result) => {
        Logger.logAction('undo_noop', { message: result.message });
        ErrorHandler.showInfoBanner(result.message, NOTHING_TO_UNDO_BANNER_SECONDS * MS_PER_SECOND);
    });
}

export async function actionRedo() {
    await stepThroughHistory('redo', (result) => {
        Logger.logAction('redo_noop', { message: result.message });
        // Another view's change emptied redo too (multi-view editing, 2026-11-14): say why.
        if (result.changedOnAnotherDevice === true) {
            ErrorHandler.showInfoBanner(result.message, NOTHING_TO_UNDO_BANNER_SECONDS * MS_PER_SECOND);
        }
    });
}

// One undo or redo with the edited note's unsaved text before it and the list after it, in one
// request (change-actions.js). `tellNothingToDo(result)`: there was no step to take.
async function stepThroughHistory(step, tellNothingToDo) {
    const startedAt = performance.now();
    const editedNoteId = ModeContext.currentNoteId;
    const wasEditing = ModeContext.isEditing;
    Logger.logAction(step, {
        currentNoteId: editedNoteId,
        isEditing: wasEditing,
        isDirty: ModeContext.isDirty,
        isSearching: ModeContext.isSearching
    });

    if (ModeContext.isSearching) {
        ModeContext.setSearching(false);
    }

    // Stays null when the step's own answer is lost: the list alone shows what it did.
    let result = null;
    let focusNoteId = '';
    const newContent = await actionChangeNotes({
        savedNoteId: wasEditing && ModeContext.isDirty ? editedNoteId : NO_NOTE_SAVED,
        listChanges: () => [{ ...NotesAPI.historyChange(step), answered(outcome) { result = outcome; } }],
        credit: NO_CREDIT,
        onApplied(outcomes) {
            Logger.logDebug(`${step} answered`, outcomes, Logger.LogCategory.DEBUG);
        },
        refresh: {
            startedAt,
            context: step,
            receiveAnswer() {
                if (result === null) return true;
                focusNoteId = applyScrollRestore(result.scrollRestore, step);
                if (ModeContext.isDirty) {
                    ModeContext.setDirty(false);
                }
                // focusNoteId is scroll guidance only. Saved-history navigation must not
                // create a new selection when it started in view mode.
                _applyHistorySelectionState({
                    ...resolveHistoryEditingState({
                        wasEditing, editingNoteId: editedNoteId, removesEditingTarget: result.endsEditing,
                    }),
                    priorEditingNoteId: editedNoteId,
                });
                return true;
            },
        },
    });

    if (result !== null && result.status === 'noop') {
        tellNothingToDo(result);
        return;
    }
    if (result !== null && result.status !== 'success') {
        throw new Error(`${step} failed: ${JSON.stringify(result.message)}`);
    }

    ModeContext.restoreScrollForActiveTab();
    if (focusNoteId) {
        window.setTimeout(() => {
            scrollNoteIntoView(focusNoteId, {});
        }, SCROLL_TO_CHANGED_NOTE_DELAY_MS);
    }

    // A note edited in a floating window is drawn there, not by the list.
    if (ModeContext.isEditing && await redrawsEditedNoteInWindow()) return;
    if (ModeContext.currentContent !== newContent && newContent !== null) {
        ModeContext.setCurrentContent(newContent);
    }

    ModeContext.validate();
}
