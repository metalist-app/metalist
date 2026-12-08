// Whether the person was at this page just now: its requests then say so, and the hosted
// service's health answer tells when the person last used the vault (last_interaction.py;
// deployment-profiles.md, "last_interaction_at"). A press, a key, a wheel or a touch only reaches
// a page the person is looking at; a resize counts only while the page is visible. What the person
// opens, searches, loads, changes or scrolls is sent within these seconds of their input; the
// page's own polls, and a hidden tab's, come later and don't say so.
import { MS_PER_SECOND } from './time-units.js';

export const PERSON_ACTIVE_SECONDS = 30;
const NEVER = null;
const INPUT_EVENTS = Object.freeze(['pointerdown', 'keydown', 'wheel', 'touchstart']);

// Separate from the page so a test can drive it: `now` gives milliseconds, `isVisible` the page's
// visibility.
export function createPersonActivity({now, isVisible}) {
    if (typeof now !== 'function' || typeof isVisible !== 'function') {
        throw new Error('createPersonActivity requires now and isVisible functions');
    }
    let lastInputAt = NEVER;
    const noteInput = () => { lastInputAt = now(); };
    const noteResize = () => { if (isVisible()) noteInput(); };
    return Object.freeze({
        noteInput,
        noteResize,
        wasJustActive() {
            return lastInputAt !== NEVER && now() - lastInputAt <= PERSON_ACTIVE_SECONDS * MS_PER_SECOND;
        },
        watch(target) {
            for (const name of INPUT_EVENTS) {
                target.addEventListener(name, noteInput, {capture: true, passive: true});
            }
            target.addEventListener('resize', noteResize, {passive: true});
        },
    });
}

export const personActivity = createPersonActivity({
    now: () => performance.now(),
    isVisible: () => document.visibilityState === 'visible',
});
