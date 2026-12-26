import { MS_PER_SECOND } from './time-units.js';

/**
 * Runs `overdue` once the page has been awake for `awakeMs`; answers what cancels it.
 *
 * A suspended tab (a phone showing another app, a laptop asleep) runs no timers, and wakes with
 * every one that fell due meanwhile. Waited for in steps, a sleep of any length counts as one step.
 */
export function afterAwakeTime(awakeMs, overdue) {
    if (!Number.isFinite(awakeMs) || awakeMs <= 0) throw new Error('afterAwakeTime requires a time above 0');
    let leftMs = awakeMs;
    let timerId = null;
    function waitStep() {
        const stepMs = Math.min(leftMs, MS_PER_SECOND);
        timerId = setTimeout(() => {
            leftMs -= stepMs;
            if (leftMs > 0) {
                waitStep();
                return;
            }
            overdue();
        }, stepMs);
    }
    waitStep();
    return () => { clearTimeout(timerId); };
}
