import { ApplicationState } from './application-state.js';
import { AppClock } from './clock.js';
import { isTurnTaken } from './mode-manager/services/turns.js';

const NO_PENDING_TIMER = null;
const TIMER_KIND_NONE = 'none';
const TIMER_KIND_TIMEOUT = 'timeout';
const TIMER_KIND_INTERVAL = 'interval';

function isDocumentHidden() {
    return typeof document !== 'undefined' && document.hidden === true;
}

class BackgroundSchedulerRegistry {
    constructor() {
        this._tasks = new Map();
        this._timerId = NO_PENDING_TIMER;
        this._timerKind = TIMER_KIND_NONE;
        ApplicationState.own(this, 'BackgroundSchedulerRegistry', new.target === BackgroundSchedulerRegistry);
    }

    _clearActiveTimer() {
        if (this._timerId === NO_PENDING_TIMER) {
            return;
        }
        if (this._timerKind === TIMER_KIND_INTERVAL) {
            AppClock.clearInterval(this._timerId);
        } else if (this._timerKind === TIMER_KIND_TIMEOUT) {
            AppClock.clearTimeout(this._timerId);
        }
        this._timerId = NO_PENDING_TIMER;
        if (this._timerKind !== TIMER_KIND_NONE) {
            this._timerKind = TIMER_KIND_NONE;
        }
    }

    _reschedule() {
        this._clearActiveTimer();
        if (this._tasks.size === 0) {
            return;
        }
        if (AppClock.isVirtual()) {
            let earliestDueMs = null;
            for (const task of this._tasks.values()) {
                if (earliestDueMs === null || task.nextDueAtMs < earliestDueMs) {
                    earliestDueMs = task.nextDueAtMs;
                }
            }
            const delayMs = Math.max(0, earliestDueMs - AppClock.monotonicNow());
            this._timerKind = TIMER_KIND_TIMEOUT;
            this._timerId = AppClock.setTimeout(() => {
                if (this._timerId !== NO_PENDING_TIMER) {
                    this._timerId = NO_PENDING_TIMER;
                }
                if (this._timerKind !== TIMER_KIND_NONE) {
                    this._timerKind = TIMER_KIND_NONE;
                }
                this.runDueNow();
            }, delayMs);
            return;
        }
        // In live browsers, drive all repeating background monitors from one shared interval so
        // browser idle monitors treat the repeating heartbeat as background polling, not pending
        // one-shot UI work (scripts/browser-app-idle.mjs).
        let shortestIntervalMs = null;
        for (const task of this._tasks.values()) {
            if (shortestIntervalMs === null || task.intervalMs < shortestIntervalMs) {
                shortestIntervalMs = task.intervalMs;
            }
        }
        this._timerKind = TIMER_KIND_INTERVAL;
        this._timerId = AppClock.setInterval(() => {
            this.runDueNow();
        }, shortestIntervalMs);
    }

    register(spec) {
        if (!spec || typeof spec !== 'object') {
            throw new Error('BackgroundScheduler.register requires spec object');
        }
        const { name, intervalMs, run, requiresFreeTurn, runWhenHidden } = spec;
        if (typeof name !== 'string' || name.length === 0) {
            throw new Error('BackgroundScheduler.register requires non-empty task name');
        }
        if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
            throw new Error(`BackgroundScheduler task ${name} requires positive intervalMs`);
        }
        if (typeof run !== 'function') {
            throw new Error(`BackgroundScheduler task ${name} requires run function`);
        }
        if (typeof requiresFreeTurn !== 'boolean' || typeof runWhenHidden !== 'boolean') {
            throw new Error(`BackgroundScheduler task ${name} requires boolean requiresFreeTurn and runWhenHidden`);
        }
        if (this._tasks.has(name)) {
            throw new Error(`BackgroundScheduler task already registered: ${name}`);
        }
        const entry = {
            name,
            intervalMs,
            run,
            requiresFreeTurn,
            runWhenHidden,
            nextDueAtMs: AppClock.monotonicNow() + intervalMs,
        };
        this._tasks.set(name, entry);
        this._reschedule();
        return () => {
            this.unregister(name);
        };
    }

    isRegistered(name) {
        return this._tasks.has(name);
    }

    registeredNames() {
        return Array.from(this._tasks.keys());
    }

    unregister(name) {
        if (!this._tasks.has(name)) {
            return;
        }
        this._tasks.delete(name);
        this._reschedule();
    }

    unregisterAll() {
        if (this._tasks.size > 0) {
            this._tasks.clear();
        }
        this._reschedule();
    }

    runDueNow() {
        const nowMs = AppClock.monotonicNow();
        const isVirtual = AppClock.isVirtual();
        const dueTasks = [];
        for (const task of this._tasks.values()) {
            if (nowMs >= task.nextDueAtMs) {
                dueTasks.push(task);
            }
        }
        for (const task of dueTasks) {
            if (!this._tasks.has(task.name)) {
                continue;
            }
            if (!task.runWhenHidden && isDocumentHidden()) {
                task.nextDueAtMs = nowMs + task.intervalMs;
                continue;
            }
            if (task.requiresFreeTurn && isTurnTaken()) {
                // In live mode, keep the task due for the next heartbeat tick so it cannot
                // phase-lock behind an earlier task that takes a turn on the same tick.
                if (isVirtual) {
                    task.nextDueAtMs = nowMs + task.intervalMs;
                }
                continue;
            }
            task.nextDueAtMs = nowMs + task.intervalMs;
            // Rotate the task that just ran to the back for fair round-robin ordering.
            this._tasks.delete(task.name);
            this._tasks.set(task.name, task);
            task.run();
        }
        if (isVirtual) {
            this._reschedule();
        }
    }
}

export const BackgroundScheduler = new BackgroundSchedulerRegistry();
