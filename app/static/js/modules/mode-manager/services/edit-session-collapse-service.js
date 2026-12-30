import { NotesAPI } from '../../api-client.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import { setNoteCollapsedLocally } from './collapse-affordance-service.js';
import {
    shouldPersistExpandedEditSession,
    shouldRestoreCollapsedStateLocally,
} from './edit-session-collapse-policy-service.js';

// The change that stores an edited, collapsed note as expanded, in a list (empty when there is
// nothing to store). Asked for when leaving edit mode, never while editing, so the note does not
// unfold mid-edit; its answer shows the note so.
export function expandedEditSessionChanges(noteElement) {
    if (!(noteElement instanceof HTMLElement)) {
        throw new Error('expandedEditSessionChanges requires note element');
    }
    const noteId = noteElement.dataset.noteId;
    if (typeof noteId !== 'string' || noteId.length === 0) {
        throw new Error('expandedEditSessionChanges requires a note id');
    }

    const shouldPersist = shouldPersistExpandedEditSession({
        startedCollapsed: ModeContext.editSessionStartedCollapsed,
        hasEdits: ModeContext.editSessionHasEdits,
        expandedPersisted: ModeContext.editSessionExpandedPersisted,
    });
    if (!shouldPersist) {
        return [];
    }

    const passId = ModeContext.editPassId;
    return [{
        ...NotesAPI.foldChange({ noteId, collapsed: false }),
        answered() {
            if (ModeContext.editPassId !== passId) return;
            ModeContext.markEditSessionExpandedPersisted();
            setNoteCollapsedLocally(noteElement, false);
        },
    }];
}

export function restoreCollapsedStateLocallyIfNeeded(noteElement) {
    if (!(noteElement instanceof HTMLElement)) {
        throw new Error('restoreCollapsedStateLocallyIfNeeded requires note element');
    }

    const shouldRestore = shouldRestoreCollapsedStateLocally({
        startedCollapsed: ModeContext.editSessionStartedCollapsed,
        hasEdits: ModeContext.editSessionHasEdits,
        expandedPersisted: ModeContext.editSessionExpandedPersisted,
    });
    if (!shouldRestore) {
        return false;
    }

    setNoteCollapsedLocally(noteElement, true);
    return true;
}

export function initializeEditSessionCollapseStateFromNoteElement(noteElement) {
    if (!(noteElement instanceof HTMLElement)) {
        throw new Error('initializeEditSessionCollapseStateFromNoteElement requires note element');
    }
    if (ModeContext.editSessionStartedCollapsed || ModeContext.editSessionHasEdits || ModeContext.editSessionExpandedPersisted) {
        return false;
    }

    const startedCollapsed = noteElement.dataset.isCollapsed === 'true';
    if (!startedCollapsed) {
        return false;
    }

    ModeContext.resetEditSessionState({ startedCollapsed: true });
    return true;
}

export {
    shouldPersistExpandedEditSession,
    shouldRestoreCollapsedStateLocally,
} from './edit-session-collapse-policy-service.js';
