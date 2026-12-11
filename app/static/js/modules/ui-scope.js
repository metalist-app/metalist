import { ApplicationState } from './application-state.js';
import { AppClock } from './clock.js';
import { ScopeAbortedError } from './expected-errors.js';

function abortedSignal(scopeName) {
    const controller = new AbortController();
    controller.abort(new ScopeAbortedError(scopeName));
    return controller.signal;
}

/**
 * Structured cancellation scope for UI panels, modals, and restartable async tasks.
 * Aborts pending AbortControllers, cancels AppClock timers, and runs registered cleanups
 * whenever the scope exits or restarts.
 */
export class UiScope {
    constructor(name) {
        if (typeof name !== 'string' || name.length === 0) {
            throw new Error('UiScope requires a non-empty scope name');
        }
        this._name = name;
        this._generation = 0;
        this._controller = null;
        this._cleanups = new Set();
        this._timerIds = new Set();
        this._childScopes = new Set();
        this._activeTaskScope = null;
        ApplicationState.own(this, `UiScope:${name}`, new.target === UiScope);
    }

    get isActive() {
        return this._controller !== null && !this._controller.signal.aborted;
    }

    get generation() {
        return this._generation;
    }

    get signal() {
        if (this._controller !== null) {
            return this._controller.signal;
        }
        return abortedSignal(this._name);
    }

    get activeSignal() {
        if (this._activeTaskScope !== null && this._activeTaskScope.isActive) {
            return this._activeTaskScope.signal;
        }
        return this.signal;
    }

    isCurrent(generation) {
        return this.isActive && this._generation === generation;
    }

    throwIfAborted() {
        if (!this.isActive) {
            throw new ScopeAbortedError(this._name);
        }
    }

    begin() {
        const hasPendingResources = [
            this._controller !== null,
            this._childScopes.size > 0,
            this._cleanups.size > 0,
            this._timerIds.size > 0,
        ].includes(true);
        if (hasPendingResources) {
            this.abort(new ScopeAbortedError(`${this._name}:restarted`));
        }
        this._generation += 1;
        const controller = new AbortController();
        this._controller = controller;
        return {
            signal: controller.signal,
            generation: this._generation,
        };
    }

    abort(reason) {
        const children = Array.from(this._childScopes);
        if (this._childScopes.size > 0) {
            this._childScopes.clear();
        }
        if (this._activeTaskScope !== null) {
            this._activeTaskScope = null;
        }
        for (const child of children) {
            child.abort(reason);
        }

        const timerIds = Array.from(this._timerIds);
        if (this._timerIds.size > 0) {
            this._timerIds.clear();
        }
        for (const timerId of timerIds) {
            AppClock.clearTimeout(timerId);
        }

        const cleanups = Array.from(this._cleanups).reverse();
        if (this._cleanups.size > 0) {
            this._cleanups.clear();
        }
        for (const cleanup of cleanups) {
            cleanup();
        }

        const controller = this._controller;
        if (controller !== null) {
            if (reason === undefined) {
                throw new Error('UiScope.abort requires an explicit abort reason');
            }
            controller.abort(reason);
            if (this._controller !== null) {
                this._controller = null;
            }
        }
    }

    onDispose(cleanup) {
        if (typeof cleanup !== 'function') {
            throw new Error('UiScope.onDispose requires a function');
        }
        this.throwIfAborted();
        if (!this._cleanups.has(cleanup)) {
            this._cleanups.add(cleanup);
        }
        return () => {
            if (this._cleanups.has(cleanup)) {
                this._cleanups.delete(cleanup);
            }
        };
    }

    createChild(name) {
        this.throwIfAborted();
        const child = new UiScope(`${this._name}/${name}`);
        child.begin();
        if (!this._childScopes.has(child)) {
            this._childScopes.add(child);
        }
        child.onDispose(() => {
            if (this._childScopes.has(child)) {
                this._childScopes.delete(child);
            }
            if (this._activeTaskScope === child) {
                this._activeTaskScope = null;
            }
        });
        return child;
    }

    replaceTask(name) {
        this.throwIfAborted();
        const previous = this._activeTaskScope;
        if (previous !== null) {
            this._activeTaskScope = null;
            previous.abort(new ScopeAbortedError(`${this._name}:superseded`));
        }
        const next = this.createChild(name);
        if (this._activeTaskScope !== next) {
            this._activeTaskScope = next;
        }
        return next;
    }

    setTimeout(callback, delayMs) {
        if (typeof callback !== 'function') {
            throw new Error('UiScope.setTimeout requires a callback');
        }
        this.throwIfAborted();
        let timerId = null;
        timerId = AppClock.setTimeout(() => {
            if (timerId !== null && this._timerIds.has(timerId)) {
                this._timerIds.delete(timerId);
            }
            if (this.isActive) {
                callback();
            }
        }, delayMs);
        if (!this._timerIds.has(timerId)) {
            this._timerIds.add(timerId);
        }
        return timerId;
    }

    clearTimeout(timerId) {
        if (this._timerIds.has(timerId)) {
            this._timerIds.delete(timerId);
        }
        AppClock.clearTimeout(timerId);
    }
}
