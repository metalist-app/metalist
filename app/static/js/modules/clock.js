import { ApplicationState } from './application-state.js';

const SYSTEM_MODE = 'system';
const VIRTUAL_MODE = 'virtual';
const INITIAL_TIME = 0;
const INITIAL_TIMER_ID = 1;
const EMPTY_SIZE = 0;

const clockState = ApplicationState.createFields('app-clock', {
    mode: SYSTEM_MODE,
    virtualEpochMs: INITIAL_TIME,
    virtualMonotonicMs: INITIAL_TIME,
    nextTimerId: INITIAL_TIMER_ID,
    timers: new Map(),
});

function setField(key, value) {
    if (clockState[key] !== value) clockState[key] = value;
}

function requireFiniteNonNegative(value, label) {
    if (!Number.isFinite(value) || value < INITIAL_TIME) {
        throw new Error(`${label} requires a non-negative finite number`);
    }
}

function scheduleVirtualTimer(callback, delayMs, isInterval) {
    const id = clockState.nextTimerId;
    clockState.nextTimerId = id + 1;
    const dueMonotonicMs = clockState.virtualMonotonicMs + delayMs;
    clockState.timers.set(id, {
        id,
        callback,
        dueMonotonicMs,
        intervalMs: isInterval ? delayMs : null,
    });
    return id;
}

function nextDueTimer(targetMonotonicMs) {
    let chosen = null;
    for (const timer of clockState.timers.values()) {
        if (timer.dueMonotonicMs > targetMonotonicMs) continue;
        if (
            chosen === null
            || timer.dueMonotonicMs < chosen.dueMonotonicMs
            || (timer.dueMonotonicMs === chosen.dueMonotonicMs && timer.id < chosen.id)
        ) {
            chosen = timer;
        }
    }
    return chosen;
}

function fireDueVirtualTimer(timer) {
    if (timer.dueMonotonicMs > clockState.virtualMonotonicMs) {
        const delta = timer.dueMonotonicMs - clockState.virtualMonotonicMs;
        setField('virtualMonotonicMs', timer.dueMonotonicMs);
        setField('virtualEpochMs', clockState.virtualEpochMs + delta);
    }
    if (timer.intervalMs === null) {
        clockState.timers.delete(timer.id);
    } else {
        timer.dueMonotonicMs += timer.intervalMs;
    }
    timer.callback();
}

async function flushMicrotasks() {
    await Promise.resolve();
    await Promise.resolve();
}

/**
 * Single clock and timer boundary for the client so production uses real browser timers while
 * unit and state-machine simulations advance virtual time deterministically in 0 ms.
 */
export const AppClock = Object.freeze({
    isVirtual() {
        return clockState.mode === VIRTUAL_MODE;
    },

    now() {
        if (clockState.mode === VIRTUAL_MODE) return clockState.virtualEpochMs;
        return Date.now();
    },

    monotonicNow() {
        if (clockState.mode === VIRTUAL_MODE) return clockState.virtualMonotonicMs;
        return performance.now();
    },

    setTimeout(callback, delayMs) {
        if (typeof callback !== 'function') throw new Error('AppClock.setTimeout requires callback function');
        requireFiniteNonNegative(delayMs, 'AppClock.setTimeout');
        if (clockState.mode === VIRTUAL_MODE) {
            return scheduleVirtualTimer(callback, delayMs, false);
        }
        return globalThis.setTimeout(callback, delayMs);
    },

    clearTimeout(id) {
        if (id === null || id === undefined) return;
        if (clockState.mode === VIRTUAL_MODE) {
            if (clockState.timers.has(id)) clockState.timers.delete(id);
            return;
        }
        globalThis.clearTimeout(id);
    },

    setInterval(callback, intervalMs) {
        if (typeof callback !== 'function') throw new Error('AppClock.setInterval requires callback function');
        requireFiniteNonNegative(intervalMs, 'AppClock.setInterval');
        if (clockState.mode === VIRTUAL_MODE) {
            return scheduleVirtualTimer(callback, intervalMs, true);
        }
        return globalThis.setInterval(callback, intervalMs);
    },

    clearInterval(id) {
        if (id === null || id === undefined) return;
        if (clockState.mode === VIRTUAL_MODE) {
            if (clockState.timers.has(id)) clockState.timers.delete(id);
            return;
        }
        globalThis.clearInterval(id);
    },

    sleep(delayMs) {
        return new Promise((resolve) => {
            AppClock.setTimeout(resolve, delayMs);
        });
    },

    installVirtual({ startEpochMs, startMonotonicMs }) {
        requireFiniteNonNegative(startEpochMs, 'startEpochMs');
        requireFiniteNonNegative(startMonotonicMs, 'startMonotonicMs');
        setField('mode', VIRTUAL_MODE);
        setField('virtualEpochMs', startEpochMs);
        setField('virtualMonotonicMs', startMonotonicMs);
        setField('nextTimerId', INITIAL_TIMER_ID);
        if (clockState.timers.size > EMPTY_SIZE) clockState.timers = new Map();
    },

    restoreSystem() {
        setField('mode', SYSTEM_MODE);
        setField('virtualEpochMs', INITIAL_TIME);
        setField('virtualMonotonicMs', INITIAL_TIME);
        setField('nextTimerId', INITIAL_TIMER_ID);
        if (clockState.timers.size > EMPTY_SIZE) clockState.timers = new Map();
    },

    pendingTimerCount() {
        return clockState.timers.size;
    },

    advanceBy(ms) {
        if (clockState.mode !== VIRTUAL_MODE) throw new Error('AppClock.advanceBy requires virtual clock mode');
        requireFiniteNonNegative(ms, 'AppClock.advanceBy');
        const target = clockState.virtualMonotonicMs + ms;
        let fired = INITIAL_TIME;
        while (clockState.timers.size > EMPTY_SIZE) {
            const due = nextDueTimer(target);
            if (due === null) break;
            fireDueVirtualTimer(due);
            fired += 1;
        }
        if (target > clockState.virtualMonotonicMs) {
            const remaining = target - clockState.virtualMonotonicMs;
            setField('virtualMonotonicMs', target);
            setField('virtualEpochMs', clockState.virtualEpochMs + remaining);
        }
        return fired;
    },

    async advanceAsync(ms) {
        if (clockState.mode !== VIRTUAL_MODE) throw new Error('AppClock.advanceAsync requires virtual clock mode');
        requireFiniteNonNegative(ms, 'AppClock.advanceAsync');
        const target = clockState.virtualMonotonicMs + ms;
        let fired = INITIAL_TIME;
        while (clockState.timers.size > EMPTY_SIZE) {
            const due = nextDueTimer(target);
            if (due === null) break;
            fireDueVirtualTimer(due);
            fired += 1;
            await flushMicrotasks();
        }
        if (target > clockState.virtualMonotonicMs) {
            const remaining = target - clockState.virtualMonotonicMs;
            setField('virtualMonotonicMs', target);
            setField('virtualEpochMs', clockState.virtualEpochMs + remaining);
        }
        await flushMicrotasks();
        return fired;
    },
});
