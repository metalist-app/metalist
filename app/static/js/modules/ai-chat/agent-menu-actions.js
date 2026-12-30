import { HttpRequestError, rethrowUnexpectedError } from '../expected-errors.js';
import { staticFileAddress } from '../static-file-address.js';

// Dialog destinations open their forms; operation destinations only highlight a menu entry.
// A dialog destination's command must return once its form is open: the AI's request waits for it.
// A command that waits for its dialog's answer (Report a Problem…, Time Zone…) is a palette destination.
const ERROR_DIALOG_TEXT = '#error-dialog .error-dialog-text';

// Highlights the palette row or opens the dialog: false when the palette does not offer the row or
// the command now (isOffered: the palette's own rule, as command-palette-controller.js gives it).
async function presentMenuEntry(target, endpoints, showMenuEntry, isOffered) {
    if (target.presentation === 'palette') {
        const isRowShown = await showMenuEntry(target.id);
        if (isRowShown !== true && isRowShown !== false) throw new Error('showMenuEntry says whether the row is offered');
        return isRowShown;
    }
    if (target.presentation !== 'dialog') throw new Error('Invalid menu presentation');
    const endpoint = endpoints.find((entry) => entry.id === target.id);
    if (!endpoint || typeof endpoint.execute !== 'function') throw new Error(`Missing menu command: ${target.id}`);
    if (!isOffered(target.id)) return false;
    await endpoint.execute();
    return true;
}

export async function openAgentMenu({ menuId, endpoints, isCurrent, hasOpenModal, queryElement, showMenuEntry, isOffered, signal }) {
    const response = await fetch(staticFileAddress('config/agent-menu-actions.json'), { signal });
    if (!response.ok) throw new HttpRequestError('Could not load menu catalog');
    const catalog = await response.json();
    const target = catalog.find((entry) => entry.id === menuId);
    if (!target) throw new Error(`Unsupported agent menu: ${menuId}`);
    if (signal.aborted) return { status: 'cancelled', detail: 'Request was cancelled.' };
    if (!isCurrent()) return { status: 'unavailable', detail: 'The active context changed.' };
    if (hasOpenModal()) return { status: 'unavailable', detail: 'Another dialog is already open.' };
    if (typeof isOffered !== 'function') throw new Error('openAgentMenu requires isOffered');
    const isPresented = await presentMenuEntry(target, endpoints, showMenuEntry, isOffered);
    // A row the view does not offer now (File size sort while Notes with Files is off).
    if (!isPresented) return { status: 'unavailable', detail: `${target.label} is not offered in this view right now.` };
    const isShown = (selector) => {
        const element = queryElement(selector);
        return Boolean(element) && element.getClientRects().length > 0;
    };
    // A dialog that could not open says why in the error dialog (modals/error-dialog.js):
    // the AI is told that reason, not that the dialog opened.
    if (isShown(ERROR_DIALOG_TEXT)) {
        return { status: 'unavailable', detail: queryElement(ERROR_DIALOG_TEXT).textContent };
    }
    if (isShown(target.selector)) {
        return { status: 'opened', detail: target.label };
    }
    // Some destinations open another dialog when theirs cannot act (Open/Switch
    // namespace with no other namespace opens Create namespace): say which.
    if ('alternate_dialog' in target && isShown(target.alternate_dialog.selector)) {
        return { status: 'opened', detail: target.alternate_dialog.label };
    }
    return { status: 'unavailable', detail: 'The dialog did not open.' };
}

export async function executeAgentMenuRequest({ event, signal, openMenu, acknowledge }) {
    if (signal.aborted) return;
    let result;
    // lint: allow-JS001 rationale="acknowledge external UI/network failures; internal errors propagate"
    try {
        result = await openMenu(event.menu_id, event.scope, signal);
    // lint: allow-JS001 rationale="cancelled or failed external requests are acknowledged without masking programming errors"
    } catch (error) {
        rethrowUnexpectedError(error);
        if (signal.aborted) return;
        if (!(error instanceof HttpRequestError)) throw error;
        result = { status: 'unavailable', detail: error.message };
    }
    if (signal.aborted) return;
    await acknowledge({ request_id: event.request_id, ...result });
}
