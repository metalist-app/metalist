// A note's save shows nothing while it is quick: the user knows what they typed (principle 5,
// docs/ui/interaction-principles.md). One that takes longer than SLOW_SAVE_NOTICE_MS (a slow
// connection to a hosted MetaList) shows a "Saving…" card until it ends; a lost connection shows
// "Not saved, reconnecting…" as before (the maintainer, 2026-11-28;
// docs/ready-to-build/commit-and-shutdown-protocol.md §3.5).
import { ApplicationState } from './application-state.js';
import { FloatingMessages } from './floating-messages.js';

const SLOW_SAVE_NOTICE_MS = 1000;
const SLOW_SAVE_KEY = 'slow-note-save';
const SLOW_SAVE_TEXT = 'Saving…';

const noticeState = ApplicationState.createFields('slow-save-notice', {
    savesRunning: 0,
    isShown: false,
});

function showIfStillSaving() {
    if (noticeState.savesRunning === 0 || noticeState.isShown) return;
    noticeState.isShown = true;
    FloatingMessages.showProgress(SLOW_SAVE_KEY, SLOW_SAVE_TEXT);
}

function finishOne(timer) {
    window.clearTimeout(timer);
    noticeState.savesRunning -= 1;
    if (noticeState.savesRunning !== 0 || !noticeState.isShown) return;
    noticeState.isShown = false;
    FloatingMessages.end(SLOW_SAVE_KEY);
}

// The save's own promise, settled as it settles; the card shows while a slow one runs.
export function noticingSlowSave(saving) {
    if (!(saving instanceof Promise)) {
        throw new Error('noticingSlowSave requires the save under way');
    }
    noticeState.savesRunning += 1;
    const timer = window.setTimeout(showIfStillSaving, SLOW_SAVE_NOTICE_MS);
    return saving.finally(() => finishOne(timer));
}
