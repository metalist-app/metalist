import { ApplicationState } from '../../application-state.js';
import { ModeContextInstance as ModeContext } from '../mode-context.js';
import { carriesLinkList, takesLinkDrag } from './link-drop-policy-service.js';

// A link dragged over MetaList: whether MetaList takes it (the notes column and the folder tree
// ask the same question). A link dragged from MetaList itself is told apart by where the drag
// began, since what it carries is the same as a link from another window.

const moduleState = ApplicationState.createFields('link-drag-service', {
    startedInThisPage: false,
});

function noteDragStart(startedInThisPage) {
    if (moduleState.startedInThisPage !== startedInThisPage) moduleState.startedInThisPage = startedInThisPage;
}

export function watchWhereDragsStart() {
    document.addEventListener('dragstart', () => noteDragStart(true), { capture: true });
    document.addEventListener('dragend', () => noteDragStart(false), { capture: true });
    // A drag whose source left the page while it was dragged never says it ended: the next
    // press in the page begins something new.
    document.addEventListener('mousedown', () => noteDragStart(false), { capture: true });
}

const TEXT_FIELDS = 'input, textarea';

/** Whether MetaList takes what is dragged over or dropped on `event.target` as a link. */
export function takesLinkDragAt(event) {
    const transfer = event.dataTransfer;
    const types = Array.from(transfer.types);
    return takesLinkDrag({
        hasLinkList: carriesLinkList(types),
        hasFiles: types.includes('Files'),
        startedInThisPage: moduleState.startedInThisPage,
        isOnTextField: event.target instanceof Element && event.target.closest(TEXT_FIELDS) !== null,
        hasOpenDialog: ModeContext.modalStack.length > 0,
    });
}
