// What a note's fold arrow does, and the "…" that stands for a collapsed note's children
// (docs/ui/state-handling.md). The decisions alone, so a test can run every case;
// mouse-events.js reads the press and carries it out
// (docs/future-plans/one-writer-refactoring.md, idea 6).

function requireBooleans(what, facts) {
    for (const [name, value] of Object.entries(facts)) {
        if (typeof value !== 'boolean') {
            throw new Error(`${what} ${name} must be a boolean`);
        }
    }
}

export const FOLD_ARROW_PRESS = Object.freeze({
    // While a view loads: the press is left alone, and the caller notes it.
    IGNORE_LOADING: 'ignoreLoading',
    // Disconnected: the press is taken and nothing happens; the caller notes it.
    REFUSE_DISCONNECTED: 'refuseDisconnected',
    // The arrow acts (decideFoldArrowAction).
    ACT: 'act',
});

/** Whether a press on a fold arrow reaches it. Loading comes first: nothing is taken then. */
export function decideFoldArrowPress({ isLoading, isConnected }) {
    requireBooleans('Fold arrow press', { isLoading, isConnected });
    if (isLoading) {
        return FOLD_ARROW_PRESS.IGNORE_LOADING;
    }
    if (!isConnected) {
        return FOLD_ARROW_PRESS.REFUSE_DISCONNECTED;
    }
    return FOLD_ARROW_PRESS.ACT;
}

export const FOLD_ARROW = Object.freeze({
    EXPAND: 'expand',
    COLLAPSE: 'collapse',
    // A note that cannot collapse (nothing to hide): nothing happens, and the caller notes it.
    NOTHING: 'nothing',
});

/**
 * What a fold arrow that acts does: a collapsed note opens, an open one collapses when it can.
 * Search mode is left either way (`leavesSearch`).
 */
export function decideFoldArrowAction({ isCollapsed, canCollapse, isSearching }) {
    requireBooleans('Fold arrow', { isCollapsed, canCollapse, isSearching });
    if (isCollapsed) {
        return { action: FOLD_ARROW.EXPAND, leavesSearch: isSearching };
    }
    if (canCollapse) {
        return { action: FOLD_ARROW.COLLAPSE, leavesSearch: isSearching };
    }
    return { action: FOLD_ARROW.NOTHING, leavesSearch: isSearching };
}

/**
 * A click on the "…" of a collapsed note's children opens the note; on a note already open
 * nothing happens. Search mode is left either way (`leavesSearch`).
 */
export function decideChildrenDotsClick({ isCollapsed, isSearching }) {
    requireBooleans('Children dots click', { isCollapsed, isSearching });
    if (isCollapsed) {
        return { action: FOLD_ARROW.EXPAND, leavesSearch: isSearching };
    }
    return { action: FOLD_ARROW.NOTHING, leavesSearch: isSearching };
}
