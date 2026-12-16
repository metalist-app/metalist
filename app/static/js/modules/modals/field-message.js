// Field messages (docs/ui/modals.md, "Messages under a field"): what is wrong with a
// field's value floats just under that field, over what is below it. Nothing moves, focus
// stays where it is, and the message leaves once the value is fine. Errors are red,
// warnings amber. Typing never opens a dialog; this is what typing gets instead.

const KINDS = new Set(['error', 'warning']);
const ANCHOR_CLASS = 'field-message-anchor';
// The space between a field and its message.
const FIELD_MESSAGE_GAP_PX = 4;
// Which side of its field a message floats on.
const UNDER_FIELD = 'under';
const ABOVE_FIELD = 'above';

function messageId(field) {
    if (!(field instanceof HTMLElement) || field.id === '') {
        throw new Error('A field message needs a field with an id');
    }
    return `${field.id}-message`;
}

function removeFieldMessage(field) {
    const existing = document.getElementById(messageId(field));
    if (existing !== null) {
        existing.remove();
        field.removeAttribute('aria-describedby');
    }
}

// The field's nearest container that draws a box (a label shown as display: contents draws
// none), which the message is placed in, so it scrolls with the field.
function boxedContainer(field) {
    let container = field.parentElement;
    while (container instanceof HTMLElement && getComputedStyle(container).display === 'contents') {
        container = container.parentElement;
    }
    if (!(container instanceof HTMLElement)) {
        throw new Error('A field message needs the field inside an element');
    }
    return container;
}

// text '' takes the message away.
export function setFieldMessage(field, text, kind) {
    placeFieldMessage(field, text, kind, UNDER_FIELD);
}

// For a field with a list of suggestions right under it (Edit Tag Relationships' condition):
// the message floats just above the field, over its label, so it covers no suggestion.
export function setFieldMessageAbove(field, text, kind) {
    placeFieldMessage(field, text, kind, ABOVE_FIELD);
}

function placeFieldMessage(field, text, kind, side) {
    if (typeof text !== 'string') {
        throw new Error('A field message needs text (empty for none)');
    }
    if (!KINDS.has(kind)) {
        throw new Error(`Unknown field message kind: ${kind}`);
    }
    if (text === '') {
        removeFieldMessage(field);
        return;
    }
    const anchor = boxedContainer(field);
    // Positioned against the field's own container, so it scrolls with the dialog.
    anchor.classList.add(ANCHOR_CLASS);
    let message = document.getElementById(messageId(field));
    if (message === null) {
        message = document.createElement('div');
        message.id = messageId(field);
        message.className = 'field-message';
        message.setAttribute('role', 'status');
        anchor.appendChild(message);
        field.setAttribute('aria-describedby', message.id);
    }
    message.dataset.kind = kind;
    message.textContent = text;
    // Placed from where it lands at 0, 0, to the fraction of a pixel, so it sits exactly
    // under the field whatever its container's borders and scrolling.
    const fieldBox = field.getBoundingClientRect();
    // Its width first: its height, which placing it above needs, follows from it.
    message.style.minWidth = `${fieldBox.width}px`;
    message.style.top = '0px';
    message.style.left = '0px';
    const origin = message.getBoundingClientRect();
    if (side === ABOVE_FIELD) {
        message.style.top = `${fieldBox.top - FIELD_MESSAGE_GAP_PX - origin.height - origin.top}px`;
    } else {
        message.style.top = `${fieldBox.bottom + FIELD_MESSAGE_GAP_PX - origin.top}px`;
    }
    message.style.left = `${fieldBox.left - origin.left}px`;
}
