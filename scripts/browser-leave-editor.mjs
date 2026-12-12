// Idle describes the last observation. A background refresh can take the turn before
// the next page.evaluate, so check the active editor and leave it in one command.
export async function leaveEditorIfOpen(page) {
  await page.evaluate(async () => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {actionDeselectNote} = await import('/static/js/modules/mode-manager/actions/selection-actions.js');
    await CommandGate.runWhenFree('test.leaveEditor', async () => {
      if (mode.isEditing) await actionDeselectNote();
    });
  });
}
