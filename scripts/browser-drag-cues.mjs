// The drag ghost and the drop line are off in a new vault (visual-cues-modal.js, 2026-12-06):
// suites that check them turn them on first, and back off when done.
export async function showDragGhostAndDropLine(page, isShown) {
  await page.evaluate(async isShown => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.applyPreference('pref.drag_ghost', isShown);
    await CommandPalette.applyPreference('pref.drop_indicator', isShown);
  }, isShown);
}
