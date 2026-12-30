// A list opens with its first notes and loads more as it is scrolled (docs/design/
// differential-view-protocol.md, "The first window"). A suite that measures notes all over a
// list of its own goes to the list's end first, as a person does, so that every note is loaded.
import assert from 'node:assert/strict';
import { waitForAppFinished } from './browser-app-idle.mjs';
import { pollUntil } from './browser-waits.mjs';

const LOADED_WITHIN_MS = 30 * 1000;

/** Scrolls until the list's last note is loaded, then back to its top. For a list whose first
 * notes stay loaded meanwhile (up to 75 top-level notes, ROOT_BAND_MARGIN in snapshot.py). */
export async function loadWholeList(page) {
  const left = await pollUntil(() => page.evaluate(async () => {
    const { hasRootsBelowLoadedWindow } = await import('/static/js/modules/mode-manager/services/infinite-scroll-service.js');
    const { ModeContextInstance } = await import('/static/js/modules/mode-manager/mode-context.js');
    const hasMoreBelow = hasRootsBelowLoadedWindow();
    if (hasMoreBelow) window.scrollTo(0, document.documentElement.scrollHeight);
    else window.scrollTo(0, 0);
    return { hasMoreBelow, hasMoreAbove: ModeContextInstance.hasRootsAboveWindow() };
  }), ({ hasMoreBelow }) => !hasMoreBelow, LOADED_WITHIN_MS);
  assert.deepEqual(left, { hasMoreBelow: false, hasMoreAbove: false }, 'every note of the list is loaded');
  await waitForAppFinished(page);
}
