// The workspace: the notes, command palette, AI chat and reminders, and the ~340 modules under
// them. main.js and auth.js load it with import() (Auth.loadApp), after the login page shows its
// vaults or at once when no login is needed, so the login page waits for none of it (the
// maintainer, 2026-11-12: over Wi-Fi the vault list came 2.5 s late, every module downloaded
// first). It starts the workspace the same way whether the page opened logged in or after a
// login, which until now were two copies of these steps.
import { ModeManager } from './mode-manager/mode-manager-controller.js';
import { CommandPalette } from './command-palette/command-palette-controller.js';
import { ReminderSurface } from './reminder-surface-service.js';
import { ReadOnlyVault } from './read-only-vault.js';
import { initializeNoteHtmlSanitizer } from './note-html-sanitizer.js';
import { AiChatPanel } from './ai-chat/ai-chat-panel-controller.js';
import { PhoneMode } from './phone/phone-mode.js';
import { loadNewCodeIfChanged, seeWorkspaceBusyWith } from './code-freshness.js';
import { CommandGate } from './mode-manager/services/command-gate-service.js';
import { loadReminderStart, loadWorkspaceStart } from './client-state-api.js';
import { ModeContextInstance as ModeContext } from './mode-manager/mode-context.js';
import { editedNoteHoldsUnsavedWork } from './mode-manager/actions/content-actions.js';
import { watchFoldArrows } from './mode-manager/services/fold-arrow-alignment-service.js';
import { watchFoldability } from './mode-manager/services/collapse-affordance-service.js';
import { queueMermaidDiagramRendering } from './mode-manager/services/mermaid-render-service.js';
// Loaded with the workspace: it sets window.ErrorHandler for the code that reads it there.
import { ErrorHandler } from './error-handler.js';
import { leaveEditingInReadOnlyVault, sendUnsentTextAfterReconnecting } from './mode-manager/services/reconnect-save-service.js';
import { keepOnlyUnsavedNote, showNotesAgain } from './mode-manager/services/timed-out-page-service.js';

export { clearConnectionWarningForLogin } from './error-handler.js';
export { closeAllFloatingNotes } from './mode-manager/services/floating-note-service.js';

// The session timed out (auth.js). True when the note being edited holds unsaved text: the page then
// keeps that note alone, for the login; false when there is nothing to keep and the page locks.
export async function keepOnlyUnsavedText() {
    if (!await keepOnlyUnsavedNote()) return false;
    AiChatPanel.forgetConversation();
    return true;
}

// Signed back in after a server restart or a timeout (auth.js): editing resumes, the note being
// edited sends the text the server lacks, and the notes a timeout took off the page show again.
export function resumeAfterSigningBackIn() {
    ErrorHandler.handleConnectionRestored();
    void sendUnsentTextAfterReconnecting().then(showNotesAgain);
    // The restarted vault may take changes again, or no longer (read-only-vault.js).
    void ReadOnlyVault.followVaultAccess();
    // A restart may bring new code (an update): loaded once the text above is saved.
    void loadNewCodeIfChanged();
}

// Up to the workspace being shown and ready. onStage(stage) hears each step as it starts.
export async function startWorkspace({ auth, onStage }) {
    if (typeof onStage !== 'function') {
        throw new Error('startWorkspace requires onStage');
    }
    onStage('reading the note format rules');
    await initializeNoteHtmlSanitizer();
    window.ModeManager = ModeManager;
    CommandPalette.wireFolderTree();
    onStage('initializing the workspace UI');
    await ModeManager.init({});
    const notesContainer = document.getElementById('notes-container');
    if (!notesContainer) {
        throw new Error('Notes container not found after ModeManager initialization');
    }
    watchFoldArrows(notesContainer);
    watchFoldability(notesContainer);
    await queueMermaidDiagramRendering(notesContainer);
    onStage('initializing the command palette');
    // Read in one request, not a part at a time: after a sign-in the notes stay hidden until the
    // palette and the chat are ready (docs/design/hosted-search-stall.md, "Starting the page").
    const workspaceAnswers = await loadWorkspaceStart();
    await CommandPalette.init({
        savedClientState: workspaceAnswers.clientState, problemReports: workspaceAnswers.problemReports,
    });
    // Under 640 px: the phone's read-only view and capture (docs/ui/phone.md).
    PhoneMode.init();
    // New code loads when the page is shown again, but never over unsaved typing, a dialog or a command.
    seeWorkspaceBusyWith(() => ModeContext.modalStack.length > 0 || CommandGate.isBusy()
        || (ModeContext.isEditing && editedNoteHoldsUnsavedWork(ModeContext.currentNoteId)));
    onStage('initializing AI chat');
    await AiChatPanel.init({
        getSettings: () => CommandPalette.getAiSettings(),
        saveSettings: (settings) => CommandPalette.saveAiSettings(settings),
        getPanelWidth: () => CommandPalette.getAiChatPanelWidth(),
        savePanelWidth: (width) => CommandPalette.saveAiChatPanelWidth(width),
        getDiagnosticsVisible: () => CommandPalette.getAiChatDiagnosticsVisible(),
        saveDiagnosticsVisible: (isVisible) => CommandPalette.saveAiChatDiagnosticsVisible(isVisible),
        getSpendVisible: () => CommandPalette.getAiChatSpendVisible(),
        saveSpendVisible: (isVisible) => CommandPalette.saveAiChatSpendVisible(isVisible),
        getComposerHeight: () => CommandPalette.getAiChatComposerHeight(),
        saveComposerHeight: (height) => CommandPalette.saveAiChatComposerHeight(height),
        setVisible: (isVisible) => CommandPalette.applyPreference('pref.show_ai_chat', isVisible),
        openSettings: () => CommandPalette.openAiAgentSettings('keys'),
        openMenu: (menuId, scope, signal) => CommandPalette.openAgentMenu(menuId, scope, signal),
    }, { debug: workspaceAnswers.aiDebug, session: workspaceAnswers.aiSession });
    onStage('revealing the workspace');
    auth.revealMainApp();
    // A read-only vault shows its card, and its reminders rest: one that came due would change
    // the vault (vault_access.py). The same when its access changes later (read-only-vault.js).
    onStage('starting reminders');
    // Not waited for by the read-only card, which needs none of it.
    const readingForReminders = loadReminderStart();
    await ReadOnlyVault.start({
        downloadOwnCopy: () => CommandPalette.downloadOwnCopy(),
        // Started again later (the vault takes changes again), they are read again.
        startReminders: async ({ isOpening }) => CommandPalette.startReminders(isOpening ? (await readingForReminders).reminders : null),
        stopReminders: () => ReminderSurface.stop(),
        leaveEditing: () => leaveEditingInReadOnlyVault(),
    });
    onStage('starting the backup reminder');
    await CommandPalette.startBackupReminder(await readingForReminders);
    document.body.dataset.appReady = 'true';
}

// Once the workspace is ready: what follows it.
export async function afterWorkspaceReady({ auth }) {
    await auth.announceWorkspaceReady();
    CommandPalette.startUpdateNotice();
    await CommandPalette.runSetupRequestedByAddress();
}
