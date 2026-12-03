import { half } from '../../half.js';
import { editedWindowScrollArea, isEditingInWindow } from '../../editing-surface.js';
import { ApplicationState } from '../../application-state.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import * as Logger from '../mode-logger.js';
import { DOMUtils } from '../../dom-utils.js';
import { enforceTagBarInputElement, validateAndRenderTagBar } from '../services/tag-bar-service.js';
import { scrollWindowToYFastAnimated } from '../services/animated-scroll-service.js';
import { initializeTagSuggestions, updateTagSuggestions } from '../services/tag-suggestions-service.js';
import { initializeReferenceSuggestions, updateReferenceSuggestions } from '../services/reference-suggestions-service.js';
import { initializeReferenceHoverPreviews } from '../services/reference-hover-preview-service.js';
import { initializeEditPreviews } from '../services/edit-preview-service.js';
import { initializeReferenceCaretPreviews } from '../services/reference-caret-preview-service.js';
import { handleDictationPasteEvent, isDictationRawInsertInProgress, noteDictationEditSeen } from '../services/dictation-paste-service.js';


// The editing caret counts as visible while it is within this distance of the viewport.
const EDITING_CARET_VIEWPORT_MARGIN_PX = 40;
// Room kept between the caret and a floating window's edges (or its tag bar).
const EDITING_CARET_WINDOW_MARGIN_PX = 8;

const moduleState = ApplicationState.createFields('input-events', {
    lastKeyPressed: null,
});

function scrollViewportToCenterRect(rect) {
    if (!rect || typeof rect.top !== 'number' || typeof rect.height !== 'number') {
        throw new Error('scrollViewportToCenterRect requires a DOMRect-like object');
    }

    const centerY = rect.top + half(rect.height);
    const targetScrollY = Math.max(0, window.scrollY + centerY - half(window.innerHeight));
    scrollWindowToYFastAnimated(Math.round(targetScrollY));
}

function getCaretRectWithin(element) {
    if (!element) {
        throw new Error('getCaretRectWithin requires an element');
    }

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
        return null;
    }

    const range = selection.getRangeAt(0);
    const container = range.commonAncestorContainer;
    const containerElement = container && container.nodeType === Node.ELEMENT_NODE
        ? container
        : container?.parentElement;

    if (!containerElement || !element.contains(containerElement)) {
        return null;
    }

    const rect = range.getBoundingClientRect();
    if (!rect || (rect.top === 0 && rect.bottom === 0 && rect.height === 0)) {
        return null;
    }
    return rect;
}

// In a floating window (case 5): the caret stays in the window's own scrolling area, above
// the edited note's tag bar where it sticks to the area's bottom, and the page behind stays still.
function keepCaretInWindow(editedElement) {
    let target = getCaretRectWithin(editedElement);
    if (target === null) target = editedElement.getBoundingClientRect();
    const area = editedWindowScrollArea();
    const box = area.getBoundingClientRect();
    let visibleBottom = box.bottom;
    const note = editedElement.closest('.note');
    if (note === null) throw new Error('The edited text is in a note');
    const tagBar = note.querySelector(':scope > .note-tag-bar');
    if (tagBar !== null && !tagBar.contains(editedElement)) {
        visibleBottom = Math.min(visibleBottom, tagBar.getBoundingClientRect().top);
    }
    const margin = EDITING_CARET_WINDOW_MARGIN_PX;
    if (target.bottom > visibleBottom - margin) {
        area.scrollTop += Math.ceil(target.bottom - (visibleBottom - margin));
    } else if (target.top < box.top + margin) {
        area.scrollTop -= Math.ceil(box.top + margin - target.top);
    }
}

function ensureEditingCaretVisible(noteContentElement) {
    if (isEditingInWindow()) {
        keepCaretInWindow(noteContentElement);
        return;
    }
    const caretRect = getCaretRectWithin(noteContentElement);

    let targetRect = caretRect;
    if (!targetRect) {
        targetRect = noteContentElement.getBoundingClientRect();
    }

    if (!targetRect || typeof targetRect.top !== 'number' || typeof targetRect.bottom !== 'number') {
        throw new Error('ensureEditingCaretVisible requires a measurable target rect');
    }

    const margin = EDITING_CARET_VIEWPORT_MARGIN_PX;
    if (targetRect.bottom >= margin && targetRect.top <= window.innerHeight - margin) {
        return;
    }

    Logger.logDebug('Auto-scrolling to keep editing caret visible', {
        noteId: ModeContext.currentNoteId,
        hasCaretRect: Boolean(caretRect),
        rectTop: Math.round(targetRect.top),
        rectBottom: Math.round(targetRect.bottom),
    }, Logger.LogCategory.EVENT);

    scrollViewportToCenterRect(targetRect);
}

export function initInputEvents() {
        
    document.addEventListener('input', handleInput, { capture: true });
    document.addEventListener('paste', handleTagBarPaste, { capture: true });
    initializeTagSuggestions();
    initializeReferenceSuggestions();
    initializeReferenceHoverPreviews();
    initializeEditPreviews();
    initializeReferenceCaretPreviews();
        
    Logger.logInit('Input events handler');
}

// Dictated text pasted into the tag bar becomes tags (dictation-paste-service.js).
function handleTagBarPaste(event) {
    if (!(event.target instanceof Element) || !event.target.closest('.note-tag-bar-input')) {
        return;
    }
    handleDictationPasteEvent(event, 'tags');
}

function handleInput(event) {
    if (!event) {
        throw new Error('handleInput called without an event object');
    }
        
    if (!event.target) {
        throw new Error('Input event missing target element');
    }

    if (ModeContext.isLoading) {
        Logger.logNoop('Input event ignored while system is loading', {
            targetElement: event.target.tagName,
            targetValue: event.target.value?.length,
            isLoading: true
        });
        // An input event cannot be cancelled: the text is in the page already (dictation,
        // autocorrect; keys are stopped at keydown). In the note being edited, the save or the
        // list refresh that ends the command records it by reading the editor (content-actions.js).
        return;
    }
        
    const tagBarInput = event.target.closest('.note-tag-bar-input');
    if (tagBarInput) {
        // A dictated paste is inserted as is, then replaced by its cleaned text.
        if (event.isComposing || isDictationRawInsertInProgress()) {
            return;
        }

        const noteElement = tagBarInput.closest('.note');
        if (!noteElement) {
            throw new Error('Found .note-tag-bar-input without parent .note element in input handler');
        }

        const noteId = noteElement.dataset.noteId;
        if (!noteId) {
            throw new Error('Tag bar note element missing data-note-id attribute in input handler');
        }

        if (!ModeContext.isEditingNote(noteId)) {
            throw new Error(`Tag bar input fired while not editing note ${noteId}`);
        }

        noteDictationEditSeen();
        if (!ModeContext.editSessionHasEdits) ModeContext.markEditSessionHasEdits();
        enforceTagBarInputElement(tagBarInput);
        ensureEditingCaretVisible(tagBarInput);
        validateAndRenderTagBar(noteElement);
        updateTagSuggestions(tagBarInput);
        return;
    }

    const noteContent = event.target.closest('.note-content');
        
    if (noteContent) {
        const noteElement = noteContent.closest('.note');
        if (!noteElement) {
            throw new Error('Found .note-content without parent .note element in input handler');
        }
                
        const noteId = noteElement.dataset.noteId;
        if (!noteId) {
            throw new Error('Note element missing data-note-id attribute in input handler');
        }

        // A note is editable only while it is edited, so typing reaches no other note.
        if (!ModeContext.isEditingNote(noteId)) {
            throw new Error(`Note input fired while not editing note ${noteId}`);
        }

        noteDictationEditSeen();
        if (!ModeContext.editSessionHasEdits) ModeContext.markEditSessionHasEdits();

        ensureEditingCaretVisible(noteContent);
        if (!event.isComposing) updateReferenceSuggestions(noteContent, noteId);

        // The first input in a note selected without a caret (a pasted note) reveals it; later inputs keep it visible.
        if (ModeContext.isCaretHidden) {
            DOMUtils.revealCaret(noteElement);
            ModeContext.markCaretVisible();
        }

        const currentHtmlContent = DOMUtils.getNoteContentHTML(noteElement);

        if (currentHtmlContent !== ModeContext.currentContent) {
                        
            ModeContext.setCurrentContent(currentHtmlContent);

            if (!ModeContext.isDirty) {
                ModeContext.setDirty(true);
                Logger.logDebug('Content marked as dirty due to typing', { 
                    key: event.data, 
                    noteId 
                }, Logger.LogCategory.STATE);
            }
                        
            Logger.logDebug('Note content changed', { 
                noteId,
                contentLength: currentHtmlContent.length
            }, Logger.LogCategory.EVENT);
        }
    } 
    // Search input handling is now done by search-events.js
}
