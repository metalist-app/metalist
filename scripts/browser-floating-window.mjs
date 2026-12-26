import {waitForAppFinished} from './browser-app-idle.mjs';

// Opens a floating window whose own check, every half second, never comes: what the window then
// shows after a click or a drag in it can only have come from that click or drag. Before, a fold
// arrow pressed in a window showed nothing until the next check, which skips its round while
// anything runs, and the suites passed when the check happened to come in time (the nightly run,
// Firefox, 2026-12-26).
export async function openWindowWithoutItsCheck(page, noteId) {
  await page.evaluate(async id => {
    const {openFloatingNote} = await import('/static/js/modules/mode-manager/services/floating-note-service.js');
    const setPageInterval = window.setInterval;
    let checksLeftOut = 0;
    window.setInterval = (_check, everyMs) => {
      checksLeftOut += 1;
      return setPageInterval(() => {}, everyMs);
    };
    // The window's check is set as it opens, before openFloatingNote first waits for anything.
    const opening = openFloatingNote(id);
    window.setInterval = setPageInterval;
    if (checksLeftOut !== 1) throw new Error(`The window set ${checksLeftOut} checks as it opened, not one`);
    await opening;
  }, noteId);
  await waitForAppFinished(page);
}
