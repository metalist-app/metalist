import { ApplicationState } from '../../application-state.js';
import { CONFIG } from '../../config.js';

const MIN_TYPING_PAUSE_MS = 120;
const RECENT_INTERVALS = 3;
const INTERVAL_HEADROOM = 1.2;
const moduleState = ApplicationState.createFields('search-debounce-service', {
    timeoutId: null,
    typing: null,
});

// A search is waiting for its delay to pass (it then runs under CommandGate).
export function isDebouncedSearchPending() {
    return moduleState.timeoutId !== null;
}

export function cancelDebouncedSearchExecution() {
    if (moduleState.timeoutId === null) {
        return;
    }
    clearTimeout(moduleState.timeoutId);
    releaseTimer();
}

function releaseTimer() {
    moduleState.timeoutId = null;
    if (moduleState.typing !== null) moduleState.typing = null;
}

// Only the pending input timer owns these intervals. No query text or typing
// history survives execution, cancellation, paste or a wait for CommandGate.
export function scheduleInputSearch({tabId, at, pasted}, execute) {
    if (pasted) {
        scheduleDebouncedSearchExecution(0, execute);
        return;
    }
    const previous = moduleState.typing;
    let delay = CONFIG.SEARCH.DEBOUNCE_MS;
    let intervals = [];
    if (previous !== null && previous.tabId === tabId && at - previous.at < delay) {
        intervals = [...previous.intervals, at - previous.at].slice(-RECENT_INTERVALS);
        const estimate = Math.round(Math.max(...intervals) * INTERVAL_HEADROOM);
        delay = Math.min(delay, Math.max(MIN_TYPING_PAUSE_MS, estimate));
    }
    scheduleDebouncedSearchExecution(delay, execute);
    moduleState.typing = {tabId, at, intervals};
}

export function scheduleDebouncedSearchExecution(delayMs, execute) {
    if (!Number.isInteger(delayMs) || delayMs < 0) {
        throw new Error('scheduleDebouncedSearchExecution requires non-negative integer delayMs');
    }
    if (typeof execute !== 'function') {
        throw new Error('scheduleDebouncedSearchExecution requires execute function');
    }

    cancelDebouncedSearchExecution();
    moduleState.timeoutId = setTimeout(() => {
        releaseTimer();
        execute();
    }, delayMs);
}

