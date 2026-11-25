// What a click does on four small controls: a gallery's switch, the arrows of the chip naming a
// reference view, an embedded note's fold arrow, and a shell block's script. The decisions alone,
// so a test can run every case; mouse-events.js reads the click and carries it out
// (docs/future-plans/one-writer-refactoring.md, idea 6).

function requireBooleans(what, facts) {
    for (const [name, value] of Object.entries(facts)) {
        if (typeof value !== 'boolean') {
            throw new Error(`${what} ${name} must be a boolean`);
        }
    }
}

export const CONTROL_CLICK = Object.freeze({
    // Not this control's to take: the click goes on to whatever else handles it.
    PASS: 'pass',
    // The click is taken and nothing happens.
    NOTHING: 'nothing',
    // The control does its work.
    ACT: 'act',
});

/** A gallery's switch does nothing while a note is edited; the click is taken either way. */
export function decideGallerySwitchClick({ isEditing }) {
    requireBooleans('Gallery switch click', { isEditing });
    if (isEditing) {
        return CONTROL_CLICK.NOTHING;
    }
    return CONTROL_CLICK.ACT;
}

export const VIEW_CHIP_PART = Object.freeze({
    // The chip itself, outside its buttons.
    CHIP: 'chip',
    CLOSE: 'close',
    BACK: 'back',
    FORWARD: 'forward',
});

export const VIEW_CHIP_CLICK = Object.freeze({
    NOTHING: 'nothing',
    // Disconnected: nothing happens, and the caller notes it.
    REFUSE: 'refuse',
    CLOSE: 'close',
    BACK: 'back',
    FORWARD: 'forward',
});

const VIEW_CHIP_BUTTONS = Object.freeze({
    [VIEW_CHIP_PART.CLOSE]: VIEW_CHIP_CLICK.CLOSE,
    [VIEW_CHIP_PART.BACK]: VIEW_CHIP_CLICK.BACK,
    [VIEW_CHIP_PART.FORWARD]: VIEW_CHIP_CLICK.FORWARD,
});

/**
 * A click on the chip naming a reference view is always taken. Only a button acts, and only one
 * with somewhere to go (`isUnavailable`: hidden, nowhere to go) while connected.
 */
export function decideViewChipClick({ part, isUnavailable, isConnected }) {
    if (!Object.values(VIEW_CHIP_PART).includes(part)) {
        throw new Error(`Unknown view chip part: ${part}`);
    }
    requireBooleans('View chip click', { isUnavailable, isConnected });
    if (part === VIEW_CHIP_PART.CHIP || isUnavailable) {
        return VIEW_CHIP_CLICK.NOTHING;
    }
    if (!isConnected) {
        return VIEW_CHIP_CLICK.REFUSE;
    }
    return VIEW_CHIP_BUTTONS[part];
}

/**
 * An embedded note's arrow folds that note everywhere, unless disconnected or the note showing
 * it is locked or hidden by a search: then the press passes.
 */
export function decideEmbedArrowPress({ isConnected, isHostLockedOrHidden }) {
    requireBooleans('Embed arrow press', { isConnected, isHostLockedOrHidden });
    if (!isConnected || isHostLockedOrHidden) {
        return CONTROL_CLICK.PASS;
    }
    return CONTROL_CLICK.ACT;
}

/**
 * A click on a shell block's script runs it. While a note is edited or disconnected the click
 * passes; a script already running takes the click and nothing happens; in a note locked or
 * hidden by a search it passes.
 */
export function decideShellRunClick({ isEditing, isConnected, isRunning, isNoteLockedOrHidden }) {
    requireBooleans('Shell run click', { isEditing, isConnected, isRunning, isNoteLockedOrHidden });
    if (isEditing || !isConnected) {
        return CONTROL_CLICK.PASS;
    }
    if (isRunning) {
        return CONTROL_CLICK.NOTHING;
    }
    if (isNoteLockedOrHidden) {
        return CONTROL_CLICK.PASS;
    }
    return CONTROL_CLICK.ACT;
}

export const TAG_PROPOSAL_CLICK = Object.freeze({
    // Disconnected: the click is taken and nothing happens.
    REFUSE_DISCONNECTED: 'refuseDisconnected',
    ACCEPT: 'accept',
    REJECT: 'reject',
});

/**
 * A click on a proposed tag's ✓ or ✕ in the note being edited. Both change the note on the
 * server, so neither works while disconnected.
 */
export function decideTagProposalClick({ isAccept, isConnected }) {
    requireBooleans('Tag proposal click', { isAccept, isConnected });
    if (!isConnected) {
        return TAG_PROPOSAL_CLICK.REFUSE_DISCONNECTED;
    }
    if (isAccept) {
        return TAG_PROPOSAL_CLICK.ACCEPT;
    }
    return TAG_PROPOSAL_CLICK.REJECT;
}
