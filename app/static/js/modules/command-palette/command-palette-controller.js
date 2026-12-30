import { AI_CHAT_COMPOSER_MAXIMUM_HEIGHT, AI_CHAT_COMPOSER_MINIMUM_HEIGHT, AI_CHAT_MAXIMUM_WIDTH, AI_CHAT_MINIMUM_WIDTH, savedAiChatWidth } from '../ai-chat/ai-chat-size-limits.js';
import { openAgentMenu } from '../ai-chat/agent-menu-actions.js';
import { addDiagramToNote } from '../excalidraw/excalidraw-actions.js';
import { insertFormatAtCaret } from '../mode-manager/services/insert-format-service.js';
import { PASSWORD_KIND } from '../mode-manager/services/insert-format-plan.js';
import { addNewPasswordNote } from '../mode-manager/services/password-insert-service.js';
import { captureActiveAgentScope } from '../ai-chat/ai-chat-panel-controller.js';
import { showUpdateNotice } from '../app-update-service.js';
import { BackupReminder } from '../backup-reminder-service.js';
import {
    FOLDER_BACKUP_REMINDER_ACTION,
    FOLDER_BACKUP_REMINDER_DISMISS,
    backupReminderMessage,
} from '../backup-reminder-schedule.js';
import {
    OWN_COPY_REMINDER_ACTION,
    ownCopyDescription,
    ownCopyDownloadAddress,
    ownCopyReminderMessage,
    readOwnCopyOffer,
    startOwnCopyDownload,
} from '../own-copy.js';
import { TrimReminder } from '../trim-reminder-service.js';
import { ReminderSurface } from '../reminder-surface-service.js';
import { PasswordAuditReminder } from '../password-audit/password-audit-reminder.js';
import { trimConfirmationText } from '../trim-reminder-schedule.js';
import { receiveSearchSuggestionPreferences } from '../mode-manager/services/search-suggestion-windows-service.js';
import { receiveGalleryOutlineNotes } from '../mode-manager/services/gallery-view-service.js';
import { receiveFoldedSearchEmbeds } from '../mode-manager/services/search-embed-service.js';
import { ApplicationState, stateValuesEqual } from '../application-state.js';
import { ChangeAlreadyApplied, HttpRequestError, rethrowUnexpectedError } from '../expected-errors.js';
import { showFatalError } from '../error-overlay.js';
import {
    openProposalMenu,
    removeAllTagSuggestionsFromCurrentContext,
} from '../ai-chat/proposal-menu.js';
import { ModeContextInstance as ModeContext } from '../mode-manager/mode-context.js';
import { actionRefreshAndMaybeSelect } from '../mode-manager/actions/ui-actions.js';
import { scrollNoteIntoView } from '../mode-manager/services/scroll-restoration-service.js';
import { actionUndo } from '../mode-manager/actions/history-actions.js';
import {
    actionDeselectNote,
    actionExitEditingAndChange,
    actionSaveAndExitEditingWithoutRefreshing,
} from '../mode-manager/actions/selection-actions.js';
import { NO_CREDIT, nothingMore } from '../mode-manager/actions/change-actions.js';
import { FilesAPI, NotesAPI } from '../api-client.js';
import { CONFIG } from '../config.js';
import {
    persistClientPreferences,
    persistCommandPaletteUsage,
} from '../client-state-api.js';
import { migrateLegacyClientState } from '../client-state-migration.js';
import { ErrorHandler } from '../error-handler.js';
import {
    AddPasswordModal,
    ChangePasswordModal,
    fetchHasPassword,
    RemovePasswordModal,
} from '../modals/password-modal.js';
import { SessionTimeoutModal } from '../modals/session-timeout-modal.js';
import { BackupResultModal } from '../modals/backup-result-modal.js';
import { BackupRestoreModal } from '../modals/backup-restore-modal.js';
import { BackupSettingsModal } from '../modals/backup-settings-modal.js';
import { OntologyModal } from '../modals/ontology-modal.js';
import { openPasswordAudit } from '../password-audit/password-audit-panel.js';
import { RandomPasswordModal } from '../modals/random-password-modal.js';
import { PASSWORD_SITE_RULES_PREFERENCE, PASSWORDS_FIT_SITE_RULES_USUALLY, receivePasswordSiteRules } from '../password-site-rules.js';
import { HelpModal } from '../modals/help-modal.js';
import { LinkTitleRetryModal } from '../modals/link-title-retry-modal.js';
import {
    fetchHasOtherNamespace,
    ManageNamespacePortsModal,
    RenameNamespaceModal,
    OpenNamespaceModal,
} from '../modals/namespace-modals.js';
import { DeleteNamespaceModal } from '../modals/delete-namespace-modal.js';
import { PrioritizeModal } from '../modals/prioritize-modal.js';
import { TAG_ADD, TagInViewModal } from '../modals/tag-in-view-modal.js';
import { ReplaceTextModal } from '../modals/replace-text-modal.js';
import { AlphabetizeRootNotesModal } from '../modals/alphabetize-root-notes-modal.js';
import { ResetUpdatedAtModal } from '../modals/reset-updated-at-modal.js';
import { ReminderModal } from '../modals/reminder-modal.js';
import { printNotes } from '../mode-manager/services/print-service.js';
import { THEME_CHOICES, isManuscriptSkin, isSkinTheme, skinBaseTheme } from '../theme-choices.js';
import { setSkinInitialsActive } from '../skin-initials.js';
import { setOldeWordsActive } from '../skin-olde-words.js';
import { setSkinPointerActive } from '../skin-pointer.js';
import { exportNotes } from '../mode-manager/services/export-service.js';
import { ProblemReportModal } from '../modals/problem-report-modal.js';
import { VaultTimeZoneModal } from '../modals/vault-time-zone-modal.js';
import { VaultTimeZone } from '../vault-time-zone-service.js';
import { ProblemReportsExportModal } from '../modals/problem-reports-export-modal.js';
import { exportKeptReports, exportUserReport, exportedReportsFileName, keptReports, saveAsFile } from '../problem-reports/report-maker.js';

import { VersionInfoModal } from '../modals/version-info-modal.js';
import { ImportWizard, MarkdownExportWizard, NewVaultWizard } from '../wizard/setup-wizards.js';
import { validateExportFacts } from '../wizard/markdown-export-choices.js';
import { exportFileChoices, FILE_KINDS } from '../wizard/export-file.js';
import { chosenFileChoices, droppedFilesChoices, droppedFilesStartStep, droppedFolderChoices } from '../wizard/import-wizard-steps.js';
import { holdDroppedFolder } from '../mode-manager/services/dropped-folders.js';
import { MemoryUsageModal } from '../modals/memory-usage-modal.js';
import { StorageModal } from '../modals/storage-modal.js';
import { StorageWarnings } from '../storage/storage-warnings.js';
import { readStorageUse } from '../storage/storage-use.js';
import { showErrorDialogFor } from '../modals/error-dialog.js';
import { RecentMessagesModal } from '../modals/recent-messages-modal.js';
import { NoteLayoutAppearanceModal } from '../modals/note-layout-appearance-modal.js';
import { VisualCuesModal, VISUAL_CUE_OPTIONS } from '../modals/visual-cues-modal.js';
import { DictationSettingsModal } from '../modals/dictation-settings-modal.js';
import {
    DEFAULT_DICTATION_NEGATE,
    DEFAULT_DICTATION_QUOTE_CLOSE,
    DEFAULT_DICTATION_QUOTE_OPEN,
    DEFAULT_DICTATION_TAG_PHRASE,
    DICTATION_NEGATE_PREFERENCE,
    DICTATION_QUOTE_CLOSE_PREFERENCE,
    DICTATION_QUOTE_OPEN_PREFERENCE,
    DICTATION_TAG_PHRASE_PREFERENCE,
} from '../mode-manager/services/dictation-note-paste.js';
import { receiveDictationPhrases } from '../mode-manager/services/dictation-paste-service.js';
import { SearchSuggestionStatisticsModal } from '../modals/search-suggestion-statistics-modal.js';
import { ConfirmationModal } from '../modals/confirmation-modal.js';
import { AiAgentSettingsModal, DEFAULT_WARN_ABOVE_MB, NEVER_WARNS } from '../modals/ai-agent-settings-modal.js';
import {
    AI_THINKING_LEVEL_OPTIONS,
    DEFAULT_AI_THINKING_LEVEL,
    validateAiThinkingLevel,
} from '../ai-chat/ai-thinking-level-service.js';
import {
    AGENT_RETRIEVAL_PREFERENCE_KEYS,
    readAgentRetrievalSettings,
    validateAgentRetrievalSettings,
} from '../ai-chat/agent-retrieval-settings.js';
import { AI_PROVIDERS, aiProvider } from '../ai-chat/ai-providers.js';
import {
    CLOUD_PRIVACY_POLICY_PREFERENCE_KEY,
    readCloudPrivacyPolicy,
    serializeCloudPrivacyPolicy,
    validateCloudPrivacyPolicy,
} from '../ai-chat/cloud-privacy-policy.js';
import {
    AGENT_WEB_ACCESS_MODE_PREFERENCE_KEY,
    readAgentWebAccessMode,
    validateAgentWebAccessMode,
} from '../ai-chat/agent-web-settings.js';
import {
    resolveSearchInputDisplayQuery,
    syncSearchInputValue,
} from '../mode-manager/services/search-input-service.js';
import { isViewingReferenceSource } from '../mode-manager/services/reference-source-navigation-service.js';
import { CommandGate } from '../mode-manager/services/command-gate-service.js';
import { FloatingMessages } from '../floating-messages.js';
import { findBarText, openFindBar } from '../mode-manager/services/find-in-list-service.js';
import { cancelDebouncedSearchExecution } from '../mode-manager/services/search-debounce-service.js';
import { attachPickedFileToCurrentNote, pickFileForAttachment } from '../mode-manager/services/file-reference-service.js';
import { isRootReorderLocked, normalizeRootSortMode } from '../mode-manager/services/root-sort-service.js';
import { blockRootNoteCreation, requireCreatedNoteId } from '../mode-manager/services/root-note-creation-service.js';
import { createNoteAtTop } from '../mode-manager/actions/note-actions.js';
import { typeReferenceOpenerAtCaret } from '../mode-manager/services/reference-suggestions-service.js';
import { VAULT_WIZARD_STEP, readSetupSteps, writeSetupSteps } from '../new-vault-setup.js';
import { resetInfiniteScrollState } from '../mode-manager/services/infinite-scroll-service.js';
import { FILE_FILTER_KINDS, getActiveFileFilterKind } from '../mode-manager/services/file-filter-service.js';
import { isFileFilterKind } from '../mode-manager/services/file-filter-kinds.js';
import {
    DATE_RANGE_KINDS,
    OPEN_DATE,
    getActiveDateFilter,
    getDateRangeField,
    rememberDateRangeField,
} from '../mode-manager/services/date-range-filter-service.js';
import { DateRangeModal } from '../modals/date-range-modal.js';
import { settleResult } from '../async-result.js';
import { buildSessionHeaders } from '../session-auth.js';
import { isValidTagToken } from '../tag-token.js';
import { updateSearchContextsOverlayPlacement } from '../mode-manager/services/search-contexts-overlay-service.js';
import {
    adoptRenamedSearches, chooseFolder, navigateToReferenceOrigin, openSearchInNewSearchContext, setFoldersTreeShown,
} from '../mode-manager/events/keyboard-events.js';
import { FolderNameModal } from '../modals/folder-name-modal.js';
import { deletedNotesAndFilesText, filesDeletedTooSentence } from '../files-with-notes-text.js';
import { DeleteFolderModal } from '../modals/delete-folder-modal.js';
import { LogOutModal } from '../modals/log-out-modal.js';
import {
    openTo, toggleVirtualFoldersTree, wireVirtualFolders,
} from '../mode-manager/services/virtual-folders-service.js';
import {
    DEFAULT_SEARCH_SUGGESTION_WINDOWS_VALUE,
    parseSearchSuggestionWindowsValue,
    serializeSearchSuggestionWindows,
} from '../mode-manager/services/search-suggestion-windows-service.js';

import { shouldActivateCommandPaletteRowClick } from './click-activation-service.js';
import { saveUsageBesideActivation } from './activation-auth-policy.js';
import { waitForCommandAvailability } from './backup-command-availability.js';
import {
    COMMAND_ICONS, COMMAND_SHORTCUTS,
    buildCommandPaletteEndpoints,
    isCommandAvailable,
    explainsWhyNotOffered,
} from './endpoint-registry.js';
import { formatMenuShortcut } from '../context-menu/context-menu-registry.js';
import { contextMenuIconMarkup } from '../context-menu/context-menu-service.js';
import { Auth } from '../auth.js';
import { canRemovePassword, hasFolderBackups, hasServersOwnControls, hasStorageLimits, isVaultReadOnly, pageDeployment } from '../deployment-profile.js';
import { PreferencesStore } from './preferences-store.js';
import {
    collectCommandPaletteTags,
    withLabelWords,
    findNearMissTags,
    loadCommandPaletteTagMap,
    validateCommandPaletteTagMappings,
} from './tag-config-loader.js';
import { UsageStore } from './usage-store.js';
import {
    NOTE_LAYOUT_PREFERENCE_KEYS,
    applyNoteLayoutSettings,
    noteLayoutSettingsFromPreferences,
    validateNoteLayoutSettings,
} from './note-layout-preferences.js';
import { MS_PER_SECOND } from '../time-units.js';


// Bounds on the stored AI chat panel width and composer height, in pixels.

// How long banners stay up: a short notice, a command's outcome, an error.
const NOTICE_BANNER_SECONDS = 5;
const RESULT_BANNER_SECONDS = 6;
const ERROR_BANNER_SECONDS = 10;

// Command-gate watchdog for commands that may run long (file upload, prioritize, backup run).
const LONG_COMMAND_TIMEOUT_SECONDS = 120;


// A dropped MetaList export opens on its choices; Back Up First comes back to the Summary
// (import-wizard-steps.js's step keys).
const METALIST_START_STEP = 'metalistWhat';
const SUMMARY_STEP = 'summary';
const COPYING_DROPPED_FILES_KEY = 'copyingDroppedFiles';
const COPYING_DROPPED_FILES_TEXT = 'Copying your files…';

// A theme change cross-fades the whole page from the old colours to the new (main.css,
// ::view-transition(root)). Opening in the saved theme, a background tab, reduced motion and
// Animated transitions off switch at once, as does a browser without view transitions.
// An import of files dropped on the page. Its notes take none of the search's tags (the
// maintainer, 2026-11-11: bookmarks dropped in the journal search came in as journal entries).
function droppedHere() {
    return { isDrop: true };
}

function setOrRemoveAttribute(element, name, value) {
    if (value === null) {
        element.removeAttribute(name);
    } else {
        element.setAttribute(name, value);
    }
}

function themeAttributeOf(theme) {
    if (isSkinTheme(theme)) {
        return skinBaseTheme(theme);
    }
    return theme === 'system' ? null : theme;
}

const themeState = ApplicationState.createFields('command-palette-theme', {
    // The theme a fade is about to show: the browser changes the page a frame or two after it is
    // asked to. Until then the page still has the theme before.
    onItsWay: null,
});

function applyTheme(theme) {
    if (themeState.onItsWay === theme) return;
    const root = document.documentElement;
    const nextTheme = themeAttributeOf(theme);
    const nextSkin = isSkinTheme(theme) ? theme : null;
    // The manuscript's marks; each does nothing when it is already as asked.
    const setMarks = () => {
        const isManuscript = nextSkin !== null && isManuscriptSkin(nextSkin);
        setSkinInitialsActive(isManuscript);
        setOldeWordsActive(isManuscript);
        setSkinPointerActive(isManuscript);
    };
    const isOnThePage = root.getAttribute('data-theme') === nextTheme && root.getAttribute('data-skin') === nextSkin;
    if (themeState.onItsWay === null && isOnThePage) {
        // At start the saved theme is on the page already (saved-look.js), without its marks.
        setMarks();
        return;
    }
    const setTheme = () => {
        // Changed again before this one showed: the later one is shown instead.
        if (themeState.onItsWay !== theme) return;
        themeState.onItsWay = null;
        setOrRemoveAttribute(root, 'data-theme', nextTheme);
        setOrRemoveAttribute(root, 'data-skin', nextSkin);
        // After the attribute: the marks measure against the skin's own sizes.
        setMarks();
    };
    const isFaded = document.body.dataset.appReady === 'true'
        && !document.hidden
        && document.body.classList.contains('pref-animated-transitions')
        && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        && typeof document.startViewTransition === 'function';
    themeState.onItsWay = theme;
    if (!isFaded) {
        setTheme();
        return;
    }
    const transition = document.startViewTransition(setTheme);
    transition.ready.catch((error) => { // shockharness: ignore[EXC002] reason="changing the theme again mid-fade (Enter cycles it) skips this fade with an AbortError; the newer theme is already applied, so nothing is left to do"
        rethrowUnexpectedError(error);
    });
}

function trimToken(token) {
    if (typeof token !== 'string') {
        throw new Error('trimToken requires string');
    }
    return token.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
}

const BACKUP_COMMAND_AVAILABILITY_TIMEOUT_MS = 30000;
const BACKUP_COMMAND_AVAILABILITY_POLL_INTERVAL_MS = 50;
const MAX_SUGGESTED_TAGS = 10;
// The AI Privacy tab's Send file text (app/services/agent/cloud_privacy.py, FILE_TEXT_PREFERENCE_KEY).
const FILE_TEXT_PREFERENCE_KEY = 'pref.ai.send_file_text';
// Warn before sending more than this many MB of text, 0 never (cloud_privacy.py, SEND_WARNING_PREFERENCE_KEY).
const SEND_WARNING_PREFERENCE_KEY = 'pref.ai.warn_above_mb';

function tokenizeQuery(rawQuery) {
    if (typeof rawQuery !== 'string') {
        throw new Error('tokenizeQuery requires rawQuery string');
    }

    const lower = rawQuery.toLowerCase();
    const endsWithSpace = lower.length > 0 && /\s$/.test(lower);
    const rawTokens = lower.split(/\s+/).filter((t) => t.length > 0);
    const cleanedTokens = rawTokens.map(trimToken).filter((t) => t.length > 0);

    if (cleanedTokens.length === 0) {
        return { committed: [], prefix: null };
    }

    if (endsWithSpace) {
        return { committed: cleanedTokens, prefix: null };
    }

    if (cleanedTokens.length === 1) {
        return { committed: [], prefix: cleanedTokens[0] };
    }

    return {
        committed: cleanedTokens.slice(0, cleanedTokens.length - 1),
        prefix: cleanedTokens[cleanedTokens.length - 1],
    };
}

function endpointMatchesTags(endpoint, committedTokens) {
    if (!endpoint || typeof endpoint !== 'object') {
        throw new Error('endpointMatchesTags requires endpoint');
    }
    if (!Array.isArray(committedTokens)) {
        throw new Error('endpointMatchesTags requires committedTokens array');
    }
    if (!(endpoint.tags instanceof Set)) {
        throw new Error('Endpoint missing tags Set');
    }

    for (const token of committedTokens) {
        if (typeof token !== 'string') {
            throw new Error('Committed tokens must be strings');
        }
        if (!endpoint.tags.has(token)) {
            return false;
        }
    }
    return true;
}

function endpointMatchesPrefix(endpoint, prefix) {
    if (!endpoint || typeof endpoint !== 'object') {
        throw new Error('endpointMatchesPrefix requires endpoint');
    }
    if (typeof prefix !== 'string' || prefix.length === 0) {
        throw new Error('endpointMatchesPrefix requires prefix string');
    }
    if (!(endpoint.tags instanceof Set)) {
        throw new Error('Endpoint missing tags Set');
    }

    for (const tag of endpoint.tags) {
        if (tag.startsWith(prefix)) {
            return true;
        }
    }
    return false;
}

function sortMatchesByUsage(matches, usageSnapshot) {
    if (!Array.isArray(matches)) {
        throw new Error('sortMatchesByUsage requires matches array');
    }
    if (!usageSnapshot || typeof usageSnapshot !== 'object') {
        throw new Error('sortMatchesByUsage requires usageSnapshot');
    }

    return matches.slice().sort((a, b) => {
        const au = Object.prototype.hasOwnProperty.call(usageSnapshot, a.id) ? usageSnapshot[a.id] : null;
        const bu = Object.prototype.hasOwnProperty.call(usageSnapshot, b.id) ? usageSnapshot[b.id] : null;

        const aCount = au && typeof au.count === 'number' ? au.count : 0;
        const bCount = bu && typeof bu.count === 'number' ? bu.count : 0;
        if (aCount !== bCount) {
            return bCount - aCount;
        }

        const aLast = au && typeof au.lastUsedAt === 'number' ? au.lastUsedAt : 0;
        const bLast = bu && typeof bu.lastUsedAt === 'number' ? bu.lastUsedAt : 0;
        if (aLast !== bLast) {
            return bLast - aLast;
        }

        return a.label.localeCompare(b.label);
    });
}

function computeSuggestedTags(matches, committedTokens, prefix, usageSnapshot) {
    if (!Array.isArray(matches)) {
        throw new Error('computeSuggestedTags requires matches array');
    }
    if (!Array.isArray(committedTokens)) {
        throw new Error('computeSuggestedTags requires committedTokens array');
    }
    if (prefix !== null && typeof prefix !== 'string') {
        throw new Error('computeSuggestedTags prefix must be string or null');
    }
    if (!usageSnapshot || typeof usageSnapshot !== 'object') {
        throw new Error('computeSuggestedTags requires usageSnapshot');
    }

    const committedSet = new Set(committedTokens);
    const total = matches.length;
    const tagStats = new Map();

    for (const endpoint of matches) {
        for (const tag of endpoint.tags) {
            if (committedSet.has(tag)) {
                continue;
            }
            if (prefix && !tag.startsWith(prefix)) {
                continue;
            }
            if (!tagStats.has(tag)) {
                tagStats.set(tag, { endpointIds: new Set(), usage: 0 });
            }
            const stat = tagStats.get(tag);
            stat.endpointIds.add(endpoint.id);
        }
    }

    for (const [tag, stat] of tagStats.entries()) {
        let usage = 0;
        for (const endpointId of stat.endpointIds) {
            const record = Object.prototype.hasOwnProperty.call(usageSnapshot, endpointId)
                ? usageSnapshot[endpointId]
                : null;
            if (record && typeof record.count === 'number') {
                usage += record.count;
            }
        }
        stat.usage = usage;
    }

    const suggestions = [];
    for (const [tag, stat] of tagStats.entries()) {
        const matchCount = stat.endpointIds.size;
        const narrowingPower = total > 0 ? (total - matchCount) / total : 0;
        suggestions.push({ tag, matchCount, narrowingPower, usage: stat.usage });
    }

    suggestions.sort((a, b) => {
        if (a.narrowingPower !== b.narrowingPower) {
            return b.narrowingPower - a.narrowingPower;
        }
        if (a.usage !== b.usage) {
            return b.usage - a.usage;
        }
        return a.tag.localeCompare(b.tag);
    });

    return suggestions.slice(0, MAX_SUGGESTED_TAGS).map((s) => s.tag);
}

// A command that changes the shown notes, and the list after it, in one request; a note being
// edited is saved and left with it. `receive(outcome)` reads what the change answered before the
// list is drawn (`refresh`: how); that answer is what this answers.
async function changeShownNotes(change, receive, refresh) {
    let answered = null;
    await actionExitEditingAndChange({
        listChanges: () => [{
            ...change,
            answered(outcome) {
                answered = outcome;
                receive(outcome);
            },
        }],
        credit: NO_CREDIT,
        onApplied: nothingMore,
        refresh,
    });
    // Done, but what it answered is lost: the list shows it, and there is nothing to report.
    if (answered === null) throw new ChangeAlreadyApplied(refresh.context, null);
    return answered;
}

// A new order of the list can't be undone, so undo starts afresh once it is `done` (its status).
function startNewUndoHistory(reason, done) {
    return ({ status }) => {
        if (status === done) ModeContext.bumpUndoContextEpoch(reason);
    };
}

class CommandPaletteController {
    constructor() {
        this._initialized = false;
        this._tagMap = null;
        this._allTags = new Set();
        this._endpoints = [];

        this._isOpen = false;
        // An activation is recording its use or running: further ones are ignored.
        this._isActivating = false;
        this._previousFocus = null;
        this._previousSelection = null;
        // How often each item was used, as of opening: rows and suggested keywords keep that
        // order until the palette closes, so a use never moves the row under the pointer
        // (docs/ui/command-palette.md, Results). Uses still count, from the next opening.
        this._openingUsage = null;

        this._preferences = new PreferencesStore();
        this._usage = new UsageStore();

        this._ontologyModal = null;
        this._backupSettingsModal = null;
        this._backupResultModal = null;
        this._backupRestoreModal = null;
        this._addPasswordModal = null;
        this._changePasswordModal = null;
        this._removePasswordModal = null;
        this._randomPasswordModal = null;
        this._helpModal = null;
        this._linkTitleRetryModal = null;
        this._sessionTimeoutModal = null;
        this._openNamespaceModal = null;
        this._manageNamespacePortsModal = null;
        this._renameNamespaceModal = null;
        this._deleteNamespaceModal = null;
        this._prioritizeModal = null;
        this._tagInViewModal = null;
        this._replaceTextModal = null;
        this._alphabetizeRootNotesModal = null;
        this._dateRangeModal = null;
        this._resetUpdatedAtModal = null;
        this._reminderModal = null;

        this._versionInfoModal = null;
        this._importWizard = null;
        this._markdownExportWizard = null;
        this._newVaultWizard = null;
        this._folderNameModal = null;
        this._deleteFolderModal = null;
        this._logOutModal = null;
        this._memoryUsageModal = null;
        this._storageModal = null;
        this._problemReportModal = null;
        this._vaultTimeZoneModal = null;
        this._problemReportsExportModal = null;
        // Whether a problem report is kept, for Export Problem Reports… (asked at start, then
        // set by each report made here).
        this._hasProblemReports = false;
        this._recentMessagesModal = null;
        this._noteLayoutAppearanceModal = null;
        this._visualCuesModal = null;
        this._dictationSettingsModal = null;
        this._searchSuggestionStatisticsModal = null;
        this._confirmationModal = null;
        this._aiAgentSettingsModal = null;

        this._elements = null;

        this._handleKeyDown = this._handleKeyDown.bind(this);
        this._handleInput = this._handleInput.bind(this);
        this._handleClick = this._handleClick.bind(this);
        this._handleOpenRemindersRequest = this._handleOpenRemindersRequest.bind(this);


        ApplicationState.own(this, 'CommandPaletteController', new.target === CommandPaletteController);
    }

    // The folder tree's clicks, before the first view draws it: it is there before init has run.
    wireFolderTree() {
        wireVirtualFolders({
            // In the command gate, waiting for a command still running (a click while editing:
            // the note's save), so one click leaves the note and shows the folder.
            setFilter: async (folder, adds) => CommandGate.runWhenFree('virtualFolders.chooseFolder', async () => chooseFolder(folder, adds)),
            setTreeShown: async (isShown) => CommandGate.runWhenFree('virtualFolders.setTreeShown', async () => setFoldersTreeShown(isShown)),
            confirm: async (context) => this._confirmAction('virtualFolders.confirm', context),
            askName: async (form) => this._askFolderName(form),
            askDeleteFolder: async (form) => this._askDeleteFolder(form),
            afterChange: async () => actionRefreshAndMaybeSelect({ startedAt: performance.now(), context: 'virtualFolders.change' }),
            // The server renamed the folder in every search context's search: the page takes them up.
            afterRename: async () => adoptRenamedSearches(),
            undo: async () => CommandGate.run('virtualFolders.undoMove', async () => actionUndo()),
        });
    }

    // savedClientState and problemReports: what the page read as it started (GET /workspace-start).
    async init({ savedClientState, problemReports }) {
        if (this._initialized) {
            return;
        }
        const clientState = await migrateLegacyClientState({
            clientState: savedClientState,
            persistClientPreferencesFn: persistClientPreferences,
            persistCommandPaletteUsageFn: persistCommandPaletteUsage,
        });
        this._tagMap = await loadCommandPaletteTagMap();
        if (problemReports.reports.length > 0) {
            this._hasProblemReports = true;
        }
        this._preferences.replaceAll(clientState.preferences);
        document.addEventListener('metalist:bulk-preferences', (event) => {
            this._preferences.replaceAll(event.detail);
        });

        this._usage.replaceAll(clientState.command_palette_usage);

        this._allTags = collectCommandPaletteTags(this._tagMap);

        this._endpoints = buildCommandPaletteEndpoints({
            preferencesStore: this._preferences,
            actions: {
                applyPreference: this.applyPreference.bind(this),
                openAddPassword: this.openAddPassword.bind(this),
                openChangePassword: this.openChangePassword.bind(this),
                openRemovePassword: this.openRemovePassword.bind(this),
                openSessionTimeoutSettings: this.openSessionTimeoutSettings.bind(this),
                openOntologyEditor: this.openOntologyEditor.bind(this),
                openFindBar: () => openFindBar(),
                createBackup: this.createBackup.bind(this),
                downloadOwnCopy: this.downloadOwnCopy.bind(this),
                openBackupRestore: this.openBackupRestore.bind(this),
                logout: this.logout.bind(this),
                openRandomPasswordGenerator: this.openRandomPasswordGenerator.bind(this),
                openPasswordAudit: this.openPasswordAudit.bind(this),
                collapseAll: this.collapseAll.bind(this),
                expandAll: this.expandAll.bind(this),
                fullyCollapseAll: this.fullyCollapseAll.bind(this),
                fullyExpandAll: this.fullyExpandAll.bind(this),
                resetViewFilters: this.resetViewFilters.bind(this),
                resetAllPreferences: this.resetAllPreferences.bind(this),
                openSearchSuggestionStatistics: this.openSearchSuggestionStatistics.bind(this),
                openKeyboardShortcutsHelp: this.openKeyboardShortcutsHelp.bind(this),
                exportCurrentViewAsHtml: this.exportCurrentViewAsHtml.bind(this),
                exportCurrentViewAsMarkdown: this.exportCurrentViewAsMarkdown.bind(this),
                reportProblem: this.reportProblem.bind(this),
                openVaultTimeZone: this.openVaultTimeZone.bind(this),
                exportProblemReports: this.exportProblemReports.bind(this),
                printView: this.printView.bind(this),
                attachFileToCurrentNote: this.attachFileToCurrentNote.bind(this),
                addExcalidrawDiagram: this.addExcalidrawDiagram.bind(this),
                insertFormat: this.insertFormat.bind(this),
                linkTo: () => this.typeReferenceOpener('link'),
                embed: () => this.typeReferenceOpener('embed'),
                trimUnusedFiles: this.trimUnusedFiles.bind(this),
                retryFailedLinkTitles: this.retryFailedLinkTitles.bind(this),
                openOpenNamespace: this.openOpenNamespace.bind(this),
                openCreateNamespace: this.openCreateNamespace.bind(this),
                toggleVirtualFolders: this.toggleVirtualFolders.bind(this),
                openManageNamespacePorts: this.openManageNamespacePorts.bind(this),
                openRenameCurrentNamespace: this.openRenameCurrentNamespace.bind(this),
                openDeleteCurrentNamespace: this.openDeleteCurrentNamespace.bind(this),
                prioritizeTagToFront: this.prioritizeTagToFront.bind(this),
                prioritizeTagToBack: this.prioritizeTagToBack.bind(this),
                alphabetizeRootNotesAsc: this.alphabetizeRootNotesAsc.bind(this),
                alphabetizeRootNotesDesc: this.alphabetizeRootNotesDesc.bind(this),
                resetUpdatedAtToCreatedAt: this.resetUpdatedAtToCreatedAt.bind(this),
                deleteNotesInView: this.deleteNotesInView.bind(this),
                tagNotesInView: this.tagNotesInView.bind(this),
                replaceText: this.replaceText.bind(this),
                openReminders: this.openReminders.bind(this),

                openVersionInfo: this.openVersionInfo.bind(this),
                openImportWizard: this.openImportWizard.bind(this),
                openMemoryUsage: this.openMemoryUsage.bind(this),
                openStorage: this.openStorage.bind(this),
                openRecentMessages: this.openRecentMessages.bind(this),
                openNoteLayoutAppearance: this.openNoteLayoutAppearance.bind(this),
                openVisualCues: this.openVisualCues.bind(this),
                openDictationSettings: this.openDictationSettings.bind(this),
                getSortMode: this.getSortMode.bind(this),
                setSortMode: this.setSortMode.bind(this),
                getIsUntaggedView: this.getIsUntaggedView.bind(this),
                setIsUntaggedView: this.setIsUntaggedView.bind(this),
                getDateRangeKind: this.getDateRangeKind.bind(this),
                getFileFilterKind: this.getFileFilterKind.bind(this),
                setFileFilter: this.setFileFilter.bind(this),
                getDateRangeField: getDateRangeField,
                setDateRangePreset: this.setDateRangePreset.bind(this),
                setDateRangeField: this.setDateRangeField.bind(this),
                openCustomDateRange: this.openCustomDateRange.bind(this),
                openAiAgentSettings: this.openAiAgentSettings.bind(this),
                openCloudPrivacySettings: this.openCloudPrivacySettings.bind(this),
                openProposalManager: async () => {
                    if (await this._prepareForModalOpen('proposalManager')) await openProposalMenu();
                },
                removeAllTagSuggestionsFromCurrentContext: async () => {
                    const confirmed = await this._confirmAction(
                        'commandPalette.removeAllTagSuggestionsFromCurrentContext.confirm',
                        {
                            eyebrow: 'Tag Proposals',
                            title: 'Remove all suggestions?',
                            description: 'Remove every pending tag suggestion in the current context? This cannot be undone and will clear undo/redo.',
                            confirmLabel: 'Remove All',
                            isDangerous: true,
                        },
                    );
                    if (confirmed) {
                        await removeAllTagSuggestionsFromCurrentContext();
                    }
                },
            },
        });

        this._mergeAndValidateTags();
        this._ensureDom();

        this._applyPreferenceEffectsFromStorage();

        this._initialized = true;
        document.addEventListener('metalist:open-reminders', this._handleOpenRemindersRequest);

    }

    _mergeAndValidateTags() {
        validateCommandPaletteTagMappings(this._endpoints, this._tagMap);
        this._tagMap = withLabelWords(this._tagMap, this._endpoints);
        this._allTags = collectCommandPaletteTags(this._tagMap);
        for (const endpoint of this._endpoints) {
            endpoint.tags = this._tagMap.get(endpoint.id);
        }
    }

    _ensureDom() {
        const existing = document.getElementById('command-palette-modal');
        if (existing) {
            this._elements = this._resolveElements(existing);
            return;
        }

        const modal = document.createElement('div');
        modal.id = 'command-palette-modal';
        modal.className = 'modal command-palette-modal';
        modal.style.display = 'none';
        modal.innerHTML = `
            <div class="command-palette-panel" role="dialog" aria-modal="true">
                <div class="command-palette-input-row">
                    <input
                        id="command-palette-input"
                        class="command-palette-input"
                        type="text"
                        autocomplete="off"
                        autocorrect="off"
                        autocapitalize="off"
                        spellcheck="false"
                        placeholder="Type keywords to find a command…"
                    />
                </div>
                <div id="command-palette-suggestions" class="command-palette-suggestions"></div>
                <div id="command-palette-results" class="command-palette-results"></div>
            </div>
        `;
        document.body.appendChild(modal);
        this._elements = this._resolveElements(modal);
    }

    _resolveElements(modal) {
        const panel = modal.querySelector('.command-palette-panel');
        const input = modal.querySelector('#command-palette-input');
        const suggestions = modal.querySelector('#command-palette-suggestions');
        const results = modal.querySelector('#command-palette-results');

        if (!(panel instanceof HTMLElement)) {
            throw new Error('Command palette panel missing');
        }
        if (!(input instanceof HTMLInputElement)) {
            throw new Error('Command palette input missing');
        }
        if (!(suggestions instanceof HTMLElement)) {
            throw new Error('Command palette suggestions missing');
        }
        if (!(results instanceof HTMLElement)) {
            throw new Error('Command palette results missing');
        }

        return { modal, panel, input, suggestions, results };
    }

    _applyPreferenceEffectsFromStorage() {
        // Search contexts always show (the maintainer, 2026-11-02: too useful to hide). The stored
        // pref.show_tab_ui stays a known preference that nothing reads, so a vault holding it
        // still loads in an older MetaList.
        document.body.classList.add('pref-show-tab-ui');

        const showSearchResultsCount = this._getBoolean(
            'pref.show_search_results_count',
            true,
        );
        document.body.classList.toggle(
            'pref-show-search-results-count',
            showSearchResultsCount,
        );

        const showAiChat = this._getBoolean('pref.show_ai_chat', false);
        const wasAiChatVisible = document.body.classList.contains('pref-show-ai-chat');
        document.body.classList.toggle('pref-show-ai-chat', showAiChat);

        if (wasAiChatVisible !== showAiChat) {
            document.dispatchEvent(new CustomEvent('metalist:ai-chat-visibility-changed', {
                detail: { isVisible: showAiChat },
            }));
        }

        // Show AI Developer Tools (off by default): the chat's eye, $, history export and Agent
        // Debug (main.css), and diagnostics only while it is on (ai-chat-panel-controller.js).
        const showAiDeveloperTools = this._getBoolean('pref.ai.show_developer_tools', false);
        const wasShowingAiDeveloperTools = document.body.classList.contains('pref-show-ai-developer-tools');
        document.body.classList.toggle('pref-show-ai-developer-tools', showAiDeveloperTools);
        if (wasShowingAiDeveloperTools !== showAiDeveloperTools) {
            document.dispatchEvent(new CustomEvent('metalist:ai-developer-tools-changed'));
        }

        const animatedTransitions = this._getBoolean('pref.animated_transitions', true);
        document.body.classList.toggle('pref-animated-transitions', animatedTransitions);

        const editPreviews = this._getBoolean('pref.edit_previews', true);
        document.body.classList.toggle('pref-edit-previews', editPreviews);

        // The drag cues (Visual Cues…), each with its own default (visual-cues-modal.js).
        for (const cue of VISUAL_CUE_OPTIONS) {
            document.body.classList.toggle(cue.bodyClass, this._getBoolean(cue.key, cue.isOnByDefault));
        }

        receiveDictationPhrases(this._dictationPhrases());

        receivePasswordSiteRules(this._getBoolean(PASSWORD_SITE_RULES_PREFERENCE, PASSWORDS_FIT_SITE_RULES_USUALLY));

        receiveGalleryOutlineNotes(this._getText('pref.gallery_outline_notes', '[]'));
        receiveFoldedSearchEmbeds(this._getText('pref.folded_search_embeds', '[]'));

        receiveSearchSuggestionPreferences({
            windows: this._getText('pref.search_suggestion_windows', DEFAULT_SEARCH_SUGGESTION_WINDOWS_VALUE),
            showLabels: this._getBoolean('pref.show_search_suggestion_window_labels', true),
            limitCredits: this._getBoolean('pref.limit_note_credits_per_search_context', true),
        });

        applyNoteLayoutSettings(document.body, this._readNoteLayoutSettings());

        void BackupReminder.preferencesChanged();
        void TrimReminder.preferencesChanged();
        void PasswordAuditReminder.preferencesChanged();

        applyTheme(this._getSelect('pref.theme', THEME_CHOICES.map(([value]) => value), 'system'));
        // How @stats and @sum=… totals look; exports and prints take it from the page too.
        document.documentElement.dataset.statsStyle = this._getSelect('pref.stats_style', ['strip', 'tiles', 'ledger'], 'strip');

        const tabIndicator = document.getElementById('tab-indicator');
        if (tabIndicator) {
            tabIndicator.style.display = 'none';
        }

        const searchContextsList = document.getElementById('search-contexts-list');
        if (searchContextsList) {
            updateSearchContextsOverlayPlacement();
        }

    }

    _getBoolean(key, defaultValue) {
        if (typeof key !== 'string' || key.length === 0) {
            throw new Error('_getBoolean requires key string');
        }
        if (typeof defaultValue !== 'boolean') {
            throw new Error('_getBoolean requires defaultValue boolean');
        }

        const raw = this._preferences.getRaw(key);
        if (raw === null) {
            return defaultValue;
        }
        if (raw === 'true') {
            return true;
        }
        if (raw === 'false') {
            return false;
        }
        throw new Error(`Invalid stored boolean for ${key}`);
    }

    _getText(key, defaultValue) {
        if (typeof key !== 'string' || key.length === 0) {
            throw new Error('_getText requires key string');
        }
        if (typeof defaultValue !== 'string') {
            throw new Error('_getText requires defaultValue string');
        }

        const raw = this._preferences.getRaw(key);
        if (raw === null) {
            return defaultValue;
        }
        if (typeof raw !== 'string') {
            throw new Error(`Invalid stored text for ${key}`);
        }
        return raw;
    }

    _getSelect(key, allowed, defaultValue) {
        if (typeof key !== 'string' || key.length === 0) {
            throw new Error('_getSelect requires key string');
        }
        if (!Array.isArray(allowed) || allowed.length === 0) {
            throw new Error('_getSelect requires allowed values array');
        }
        if (typeof defaultValue !== 'string' || defaultValue.length === 0) {
            throw new Error('_getSelect requires defaultValue string');
        }

        const raw = this._preferences.getRaw(key);
        if (raw === null) {
            return defaultValue;
        }
        if (!allowed.includes(raw)) {
            throw new Error(`Invalid stored select value for ${key}`);
        }
        return raw;
    }

    _readNoteLayoutSettings() {
        const saved = {};
        for (const preferenceKey of Object.values(NOTE_LAYOUT_PREFERENCE_KEYS)) {
            const raw = this._preferences.getRaw(preferenceKey);
            if (raw !== null) saved[preferenceKey] = raw;
        }
        return noteLayoutSettingsFromPreferences(saved);
    }

    // A dialog's Save writes the settings it shows. Only the ones that changed are written,
    // and nothing when none did: the store rejects a write that changes nothing, and Save
    // with nothing changed (or changed back) must close the dialog like any Save.
    // Returns whether anything changed.
    async _saveChangedPreferences(updates) {
        const changed = Object.fromEntries(
            Object.entries(updates).filter(([key, value]) => this._preferences.getRaw(key) !== value),
        );
        if (Object.keys(changed).length === 0) return false;
        await this._preferences.setMany(changed);
        return true;
    }

    async _saveNoteLayoutSettings(settings) {
        const validated = validateNoteLayoutSettings(settings);
        const didChange = await this._saveChangedPreferences({
            [NOTE_LAYOUT_PREFERENCE_KEYS.topLevelNoteSize]: validated.topLevelNoteSize,
            [NOTE_LAYOUT_PREFERENCE_KEYS.childIndentation]: validated.childIndentation,
            [NOTE_LAYOUT_PREFERENCE_KEYS.verticalSpacing]: validated.verticalSpacing,
            [NOTE_LAYOUT_PREFERENCE_KEYS.noteCorners]: validated.noteCorners,
        });
        if (didChange) this._applyPreferenceEffectsFromStorage();
    }

    getAiSettings() {
        const openAiRetrievalSettings = readAgentRetrievalSettings(
            (key) => this._preferences.getRaw(key),
            'openai',
        );
        // The provider and model last picked in the chat; a vault that never picked one
        // starts on the first provider's default model.
        const provider = this._getSelect(
            'pref.ai.provider',
            AI_PROVIDERS.map((entry) => entry.provider),
            AI_PROVIDERS[0].provider,
        );
        const retrievalSettings = openAiRetrievalSettings;
        return {
            provider,
            model: this._getText(`pref.ai.${provider}_model`, aiProvider(provider).defaultModel),
            thinkingLevel: this._getSelect(
                'pref.ai.thinking_level',
                AI_THINKING_LEVEL_OPTIONS.map((option) => option.value),
                DEFAULT_AI_THINKING_LEVEL,
            ),
            webAccessMode: readAgentWebAccessMode(
                (key) => this._preferences.getRaw(key),
            ),
            openAiRetrievalSettings,
            sendsFileText: this._getSelect(FILE_TEXT_PREFERENCE_KEY, ['true', 'false'], 'false') === 'true',
            warnAboveMb: this._warnAboveMb(),
            cloudPrivacyPolicy: readCloudPrivacyPolicy(
                (key) => this._preferences.getRaw(key),
            ),
            ...retrievalSettings,
        };
    }

    getAiChatPanelWidth() {
        return savedAiChatWidth(this._preferences.getRaw('pref.ai.chat_width'));
    }

    async saveAiChatPanelWidth(width) {
        if (!Number.isInteger(width) || width < AI_CHAT_MINIMUM_WIDTH || width > AI_CHAT_MAXIMUM_WIDTH) {
            throw new Error(`AI chat width must be an integer from ${AI_CHAT_MINIMUM_WIDTH} to ${AI_CHAT_MAXIMUM_WIDTH}`);
        }
        await this._preferences.setRaw('pref.ai.chat_width', String(width));
    }

    getAiChatDiagnosticsVisible() {
        return this._getBoolean('pref.ai.show_diagnostics', false);
    }

    async saveAiChatDiagnosticsVisible(isVisible) {
        if (typeof isVisible !== 'boolean') {
            throw new Error('AI chat diagnostic visibility must be boolean');
        }
        await this._preferences.setRaw(
            'pref.ai.show_diagnostics',
            isVisible ? 'true' : 'false',
        );
    }

    getAiChatSpendVisible() {
        return this._getBoolean('pref.ai.show_spend', false);
    }

    async saveAiChatSpendVisible(isVisible) {
        if (typeof isVisible !== 'boolean') {
            throw new Error('AI chat spend visibility must be boolean');
        }
        await this._preferences.setRaw('pref.ai.show_spend', isVisible ? 'true' : 'false');
    }

    getAiChatComposerHeight() {
        const rawHeight = this._preferences.getRaw('pref.ai.composer_height');
        if (rawHeight === null) {
            return null;
        }
        const height = Number(rawHeight);
        if (
            !Number.isInteger(height)
            || height < AI_CHAT_COMPOSER_MINIMUM_HEIGHT
            || height > AI_CHAT_COMPOSER_MAXIMUM_HEIGHT
            || String(height) !== rawHeight
        ) {
            throw new Error('Stored AI chat composer height is invalid');
        }
        return height;
    }

    async saveAiChatComposerHeight(height) {
        if (
            !Number.isInteger(height)
            || height < AI_CHAT_COMPOSER_MINIMUM_HEIGHT
            || height > AI_CHAT_COMPOSER_MAXIMUM_HEIGHT
        ) {
            throw new Error(`AI chat composer height must be an integer from ${AI_CHAT_COMPOSER_MINIMUM_HEIGHT} to ${AI_CHAT_COMPOSER_MAXIMUM_HEIGHT}`);
        }
        await this._preferences.setRaw('pref.ai.composer_height', String(height));
    }

    async _saveAiSettings(settings) {
        if (!settings || typeof settings !== 'object') {
            throw new Error('_saveAiSettings requires settings object');
        }
        aiProvider(settings.provider);
        if (typeof settings.model !== 'string' || settings.model.trim() === '') {
            throw new Error('AI settings require model');
        }
        const thinkingLevel = validateAiThinkingLevel(settings.thinkingLevel);
        await this._preferences.setMany({
            'pref.ai.provider': settings.provider,
            [`pref.ai.${settings.provider}_model`]: settings.model.trim(),
            'pref.ai.thinking_level': thinkingLevel,
        });
        document.dispatchEvent(new CustomEvent(
            'metalist:ai-settings-changed',
            { detail: { reloadModels: false } },
        ));
    }

    async saveAiSettings(settings) {
        await this._saveAiSettings(settings);
    }

    // 1 MB until changed; 0 when turned off.
    _warnAboveMb() {
        const saved = this._preferences.getRaw(SEND_WARNING_PREFERENCE_KEY);
        if (saved === null) return DEFAULT_WARN_ABOVE_MB;
        if (!/^(0|[1-9][0-9]*)$/.test(saved)) throw new Error(`Unsupported send warning preference: ${saved}`);
        return Number(saved);
    }

    async _saveAiAgentSettings(settings) {
        if (!settings || typeof settings !== 'object') {
            throw new Error('_saveAiAgentSettings requires settings object');
        }
        if (typeof settings.sendsFileText !== 'boolean') {
            throw new Error('_saveAiAgentSettings requires sendsFileText');
        }
        if (!Number.isInteger(settings.warnAboveMb) || settings.warnAboveMb < NEVER_WARNS) {
            throw new Error('_saveAiAgentSettings requires warnAboveMb, a whole number of MB');
        }
        const openAiRetrievalSettings = validateAgentRetrievalSettings(
            settings.openAiRetrievalSettings,
            'openai',
        );
        const cloudPrivacyPolicy = validateCloudPrivacyPolicy(
            settings.cloudPrivacyPolicy,
        );
        const webAccessMode = validateAgentWebAccessMode(settings.webAccessMode);
        // The model in use is picked in the chat (saveAiSettings).
        const didChange = await this._saveChangedPreferences({
            [AGENT_RETRIEVAL_PREFERENCE_KEYS.windowPercent]: String(openAiRetrievalSettings.windowPercent),
            [CLOUD_PRIVACY_POLICY_PREFERENCE_KEY]: serializeCloudPrivacyPolicy(
                cloudPrivacyPolicy,
            ),
            [AGENT_WEB_ACCESS_MODE_PREFERENCE_KEY]: webAccessMode,
            [FILE_TEXT_PREFERENCE_KEY]: settings.sendsFileText ? 'true' : 'false',
            [SEND_WARNING_PREFERENCE_KEY]: String(settings.warnAboveMb),
        });
        if (!didChange) return;
        document.dispatchEvent(new CustomEvent(
            'metalist:ai-settings-changed',
            { detail: { reloadModels: true } },
        ));
    }

    isOpen() {
        return this._isOpen;
    }

    async toggle() {
        if (!this._initialized) {
            await this.init();
        }

        if (this._isOpen) {
            this.close();
            return;
        }

        await this.open();
    }

    async open() {
        if (!this._initialized) {
            await this.init();
        }
        if (this._isOpen) {
            throw new Error('Command palette already open');
        }
        if (ModeContext.isLoading) {
            return;
        }
        if (ModeContext.modalStack && ModeContext.modalStack.length > 0) {
            return;
        }

        // Opening a menu is not a mutation; successful bulk actions set their own boundary.
        cancelDebouncedSearchExecution();

        this._previousFocus = {
            element: document.activeElement instanceof HTMLElement ? document.activeElement : null,
            scrollY: Math.max(0, Math.round(window.scrollY)),
        };

        ModeContext.pushModal('commandPalette');

        const { modal, input } = this._elements;
        modal.style.display = 'block';
        this._isOpen = true;

        this._previousSelection = { query: input.value, selectedIndex: 0 };
        this._openingUsage = this._usage.getUsageSnapshot();
        input.value = '';

        this._render();
        input.focus();

        document.addEventListener('keydown', this._handleKeyDown, { capture: true });
        input.addEventListener('input', this._handleInput);
        modal.addEventListener('click', this._handleClick);
    }

    close() {
        if (!this._isOpen) {
            throw new Error('Command palette is not open');
        }

        const { modal, input } = this._elements;
        modal.style.display = 'none';
        this._isOpen = false;

        document.removeEventListener('keydown', this._handleKeyDown, { capture: true });
        input.removeEventListener('input', this._handleInput);
        modal.removeEventListener('click', this._handleClick);

        ModeContext.removeModal('commandPalette');

        const previousFocus = this._previousFocus;
        this._previousFocus = null;
        this._previousSelection = null;
        this._openingUsage = null;
        window.scrollTo(0, previousFocus.scrollY);
        if (previousFocus.element !== null) previousFocus.element.focus();
    }

    _handleClick(event) {
        if (!event) {
            throw new Error('Command palette click handler missing event');
        }
        const { modal } = this._elements;
        if (event.target === modal) {
            this.close();
        }
    }

    _handleInput() {
        this._render();
    }

    async _handleKeyDown(event) {
        if (!event) {
            throw new Error('Command palette key handler missing event');
        }
        if (!this._isOpen) {
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            this.close();
            return;
        }

        if (event.key === 'ArrowDown') {
            event.preventDefault();
            event.stopPropagation();
            this._previousSelection.selectedIndex += 1;
            this._render();
            return;
        }

        if (event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            this._previousSelection.selectedIndex -= 1;
            this._render();
            return;
        }

        if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            await this._activateSelected();
            return;
        }

        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            event.stopPropagation();
            const direction = event.key === 'ArrowLeft' ? -1 : 1;
            await this._adjustSelected(direction);
        }
    }

    _requireOpeningUsage() {
        if (this._openingUsage === null) {
            throw new Error('Command palette usage is read only while it is open');
        }
        return this._openingUsage;
    }

    _render() {
        const { input, suggestions, results } = this._elements;
        const usageSnapshot = this._requireOpeningUsage();

        const tokenization = tokenizeQuery(input.value);
        const committedTokens = tokenization.committed;
        const prefix = tokenization.prefix;

        // The same commands _getVisibleMatches offers, so a row's index is the command it shows.
        const baseMatches = this._availableEndpoints().filter((e) => endpointMatchesTags(e, committedTokens));

        let matches = baseMatches;
        if (typeof prefix === 'string' && prefix.length > 0) {
            matches = baseMatches.filter((e) => endpointMatchesPrefix(e, prefix));
        }

        if (committedTokens.length === 0) {
            matches = sortMatchesByUsage(matches, usageSnapshot);
        } else {
            matches = matches.slice().sort((a, b) => a.label.localeCompare(b.label));
        }

        const suggested = computeSuggestedTags(baseMatches, committedTokens, prefix, usageSnapshot);
        suggestions.innerHTML = '';
        for (const tag of suggested) {
            const el = document.createElement('span');
            el.className = 'command-palette-suggestion';
            el.textContent = tag;
            el.addEventListener('click', () => {
                const nextQuery = committedTokens.concat([tag]).join(' ') + ' ';
                input.value = nextQuery;
                if (this._previousSelection.selectedIndex !== 0) this._previousSelection.selectedIndex = 0;
                this._render();
                input.focus();
            });
            suggestions.appendChild(el);
        }

        results.innerHTML = '';
        if (matches.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'command-palette-empty';

            const offender = this._findOffendingToken(committedTokens);
            if (offender) {
                empty.textContent = `No matches (try removing: ${offender})`;
            } else {
                empty.textContent = 'No matches';
            }
            results.appendChild(empty);

            let nearMissToken = null;
            if (typeof prefix === 'string' && prefix.length > 0) {
                nearMissToken = prefix;
            } else if (typeof offender === 'string' && offender.length > 0) {
                nearMissToken = offender;
            }

            const nearMisses = findNearMissTags(this._allTags, nearMissToken);
            if (nearMisses.length > 0) {
                const hint = document.createElement('div');
                hint.className = 'command-palette-empty';
                hint.textContent = `Similar tags: ${nearMisses.join(', ')}`;
                results.appendChild(hint);
            }
            return;
        }

        const normalizedIndex = ((this._previousSelection.selectedIndex % matches.length) + matches.length) % matches.length;
        if (this._previousSelection.selectedIndex !== normalizedIndex) this._previousSelection.selectedIndex = normalizedIndex;

        for (let idx = 0; idx < matches.length; idx += 1) {
            const endpoint = matches[idx];
            const row = document.createElement('div');
            row.className = 'command-palette-row' + (idx === normalizedIndex ? ' selected' : '');
            row.dataset.endpointId = endpoint.id;

            const label = document.createElement('div');
            label.className = 'command-palette-row-label';
            label.textContent = endpoint.label;
            // A command's explanation, where it has one, is its tooltip (docs/ui/modals.md: no explaining text on screen).
            if (Object.hasOwn(endpoint, 'tooltip')) {
                row.title = endpoint.tooltip;
            }
            if (Object.hasOwn(COMMAND_ICONS, endpoint.id)) {
                label.classList.add('command-palette-row-label-with-icon');
                label.insertAdjacentHTML('afterbegin', contextMenuIconMarkup(COMMAND_ICONS[endpoint.id], 'command-palette-row-icon'));
            }
            row.appendChild(label);

            if (Object.hasOwn(COMMAND_SHORTCUTS, endpoint.id)) {
                const shortcut = document.createElement('div');
                shortcut.className = 'command-palette-row-shortcut';
                shortcut.textContent = formatMenuShortcut({
                    isMac: navigator.platform.toUpperCase().includes('MAC'),
                    ...COMMAND_SHORTCUTS[endpoint.id],
                });
                row.appendChild(shortcut);
            }

            const value = document.createElement('div');
            value.className = 'command-palette-row-value';
            value.textContent = this._formatEndpointValue(endpoint);
            row.appendChild(value);

            row.addEventListener('click', async () => {
                if (!shouldActivateCommandPaletteRowClick({
                    row,
                    selection: window.getSelection(),
                })) {
                    return;
                }
                if (this._previousSelection.selectedIndex !== idx) this._previousSelection.selectedIndex = idx;
                await this._activateSelected();
            });

            results.appendChild(row);
        }
    }

    _findOffendingToken(committedTokens) {
        if (!Array.isArray(committedTokens) || committedTokens.length === 0) {
            return null;
        }

        for (let idx = 0; idx < committedTokens.length; idx += 1) {
            const candidate = committedTokens[idx];
            const reduced = committedTokens.slice(0, idx).concat(committedTokens.slice(idx + 1));
            const matches = this._availableEndpoints().filter((e) => endpointMatchesTags(e, reduced));
            if (matches.length > 0) {
                return candidate;
            }
        }
        return null;
    }

    // The commands that can apply now: Add Password only without one, Change and Remove
    // Password only with one, reordering root notes only in an unsorted tab.
    _availableEndpoints() {
        if (typeof Auth.hasPassword !== 'boolean') {
            throw new Error('The palette needs to know whether the vault has a password');
        }
        const state = {
            hasPassword: Auth.hasPassword,
            isRootReorderLocked: isRootReorderLocked(this.getSortMode()),
            hasFileFilter: this.getFileFilterKind() !== FILE_FILTER_KINDS.NONE,
            hasProblemReports: this._hasProblemReports,
            hasFolderBackups: hasFolderBackups(pageDeployment()),
            hasServersOwnControls: hasServersOwnControls(pageDeployment()),
            canRemovePassword: canRemovePassword(pageDeployment()),
            hasStorageLimits: hasStorageLimits(pageDeployment()),
            takesChanges: !isVaultReadOnly(),
        };
        return this._endpoints.filter((endpoint) => isCommandAvailable(endpoint.id, state));
    }

    _formatEndpointValue(endpoint) {
        if (endpoint.kind === 'boolean') {
            const value = this._getBoolean(endpoint.persistenceKey, endpoint.defaultValue);
            return value ? '[x]' : '[ ]';
        }
        if (endpoint.kind === 'select') {
            const raw = this._getSelectValue(endpoint);
            const option = endpoint.options.find((o) => o.value === raw);
            return option ? option.label : raw;
        }
        if (endpoint.kind === 'action') {
            if (typeof endpoint.getValue === 'function') {
                const value = endpoint.getValue();
                if (typeof value !== 'string') {
                    throw new Error(`Endpoint ${endpoint.id} returned invalid action value`);
                }
                return value;
            }
            return '↵';
        }
        // The label says when a dialog asks for more ("…"); the value column only says Enter acts.
        if (endpoint.kind === 'form') {
            return '↵';
        }
        return '';
    }

    _getVisibleMatches() {
        const { input } = this._elements;
        const tokenization = tokenizeQuery(input.value);
        const committed = tokenization.committed;
        const prefix = tokenization.prefix;
        const usageSnapshot = this._requireOpeningUsage();

        const baseMatches = this._availableEndpoints().filter((e) => endpointMatchesTags(e, committed));
        let matches = baseMatches;
        if (typeof prefix === 'string' && prefix.length > 0) {
            matches = baseMatches.filter((e) => endpointMatchesPrefix(e, prefix));
        }

        if (committed.length === 0) {
            matches = sortMatchesByUsage(matches, usageSnapshot);
        } else {
            matches = matches.slice().sort((a, b) => a.label.localeCompare(b.label));
        }
        return matches;
    }

    // One activation does one thing: a second one while the first is still starting (Enter
    // twice, a click then Enter) used to run it again, so a dialog opened twice ("already open").
    async _activateSelected() {
        if (this._isActivating) {
            return;
        }
        this._isActivating = true;
        // Cleared however the activation ends, also by an expected failure shown as a banner.
        await this._activateSelectedOnce().finally(() => {
            this._isActivating = false;
        });
    }

    async _activateSelectedOnce() {
        const matches = this._getVisibleMatches();
        if (matches.length === 0) {
            return;
        }
        const idx = this._previousSelection.selectedIndex;
        const normalized = ((idx % matches.length) + matches.length) % matches.length;
        const endpoint = matches[normalized];

        const tokenization = tokenizeQuery(this._elements.input.value);

        const usageTokens = [];
        for (const token of tokenization.committed) {
            usageTokens.push(token);
        }
        if (typeof tokenization.prefix === 'string' && tokenization.prefix.length > 0) {
            usageTokens.push(tokenization.prefix);
        }
        void saveUsageBesideActivation({
            saveUsage: () => this._usage.recordUse(endpoint.id, usageTokens),
            handleAuthenticationRequired: (message) => ErrorHandler.handleAuthError(message),
        });

        // An entry chosen while a command still runs (an autosave, a search started by a timer)
        // runs after it, not beside it: the user chose it on purpose, so it is not dropped
        // (agreed 2026-11-22, case 3). What the entry does next finds the gate free.
        await CommandGate.whenFree();

        if (endpoint.kind === 'boolean') {
            const current = this._getBoolean(endpoint.persistenceKey, endpoint.defaultValue);
            await this._applyAndRender(() => endpoint.apply(!current));
            return;
        }
        if (endpoint.kind === 'select') {
            const current = this._getSelectValue(endpoint);
            const next = endpoint.options.findIndex((o) => o.value === current);
            const index = next >= 0 ? (next + 1) % endpoint.options.length : 0;
            await this._applyAndRender(() => endpoint.apply(endpoint.options[index].value));
            return;
        }
        if (typeof endpoint.execute === 'function') {
            if (endpoint.closeOnExecute === true && this._isOpen) {
                this.close();
            }
            await endpoint.execute();
            if (this._isOpen) {
                this._render();
            }
        }
    }

    async _adjustSelected(direction) {
        if (direction !== -1 && direction !== 1) {
            throw new Error('_adjustSelected requires direction -1 or 1');
        }
        const matches = this._getVisibleMatches();
        if (matches.length === 0) {
            return;
        }
        const idx = this._previousSelection.selectedIndex;
        const normalized = ((idx % matches.length) + matches.length) % matches.length;
        const endpoint = matches[normalized];
        if (endpoint.kind !== 'select') {
            return;
        }

        const current = this._getSelectValue(endpoint);
        const currentIndex = endpoint.options.findIndex((o) => o.value === current);
        const baseIndex = currentIndex >= 0 ? currentIndex : 0;
        const nextIndex = ((baseIndex + direction) % endpoint.options.length + endpoint.options.length) % endpoint.options.length;
        await this._applyAndRender(() => endpoint.apply(endpoint.options[nextIndex].value));
    }

    // A setting changes on screen at once and is saved behind it, so its row shows the new value
    // before the server answers. What the server decides (a sort order) shows once it has.
    async _applyAndRender(apply) {
        const applied = apply();
        this._render();
        await applied;
        this._render();
    }

    _getSelectValue(endpoint) {
        if (!endpoint || typeof endpoint !== 'object') {
            throw new Error('_getSelectValue requires endpoint object');
        }
        const allowed = endpoint.options.map((o) => o.value);
        if (typeof endpoint.getValue === 'function') {
            const raw = endpoint.getValue();
            if (!allowed.includes(raw)) {
                throw new Error(`Endpoint ${endpoint.id} returned invalid select value`);
            }
            return raw;
        }
        return this._getSelect(endpoint.persistenceKey, allowed, endpoint.defaultValue);
    }

    async applyPreference(prefKey, value) {
        if (typeof prefKey !== 'string' || prefKey.length === 0) {
            throw new Error('applyPreference requires prefKey string');
        }
        if (typeof value === 'boolean') {
            await this._showWhileSaving(this._preferences.setRaw(prefKey, value ? 'true' : 'false'));
            return;
        }
        if (typeof value === 'string') {
            await this._showWhileSaving(this._preferences.setRaw(prefKey, value));
            return;
        }
        throw new Error('applyPreference requires boolean or string value');
    }

    // The store answers with the new value from the moment it is asked to change (preferences-store.js).
    async _showWhileSaving(saved) {
        this._applyPreferenceEffectsFromStorage();
        await saved;
    }

    async resetAllPreferences() {
        await this._showWhileSaving(this._preferences.clearAll());
    }

    async _performSearchSuggestionHistoryReset() {
        const result = await CommandGate.run('search.reset_suggestion_history', async () => {
            const payload = await NotesAPI.resetSearchSuggestionHistory();
            if (!payload || typeof payload !== 'object') {
                throw new Error('Reset search suggestion history response missing body');
            }
            if (!Number.isInteger(payload.deletedCount) || payload.deletedCount < 0) {
                throw new Error('Reset search suggestion history response requires deletedCount');
            }
            return payload;
        });
        if (result === null) {
            throw new Error('Reset search suggestion history was blocked by another command');
        }
        return true;
    }

    async _confirmAction(commandName, context) {
        const isReady = await this._prepareForModalOpen(commandName);
        if (!isReady) {
            return false;
        }
        if (this._confirmationModal === null) {
            this._confirmationModal = new ConfirmationModal();
        }
        return await this._confirmationModal.openForConfirmation(context);
    }

    _readSearchSuggestionWindows() {
        const storedValue = this._preferences.getRaw('pref.search_suggestion_windows');
        if (storedValue === null) {
            return parseSearchSuggestionWindowsValue(DEFAULT_SEARCH_SUGGESTION_WINDOWS_VALUE);
        }
        return parseSearchSuggestionWindowsValue(storedValue);
    }

    _readShowSearchSuggestionWindowLabels() {
        return this._getBoolean('pref.show_search_suggestion_window_labels', true);
    }

    _readLimitNoteCreditsPerSearchContext() {
        return this._getBoolean('pref.limit_note_credits_per_search_context', true);
    }

    async _saveSearchSuggestionWindows(
        windowDays,
        showWindowLabels,
        limitNoteCreditsPerSearchContext,
    ) {
        if (typeof showWindowLabels !== 'boolean') {
            throw new Error('showWindowLabels must be boolean');
        }
        if (typeof limitNoteCreditsPerSearchContext !== 'boolean') {
            throw new Error('limitNoteCreditsPerSearchContext must be boolean');
        }
        const serialized = serializeSearchSuggestionWindows(windowDays);
        const didChange = await this._saveChangedPreferences({
            'pref.search_suggestion_windows': serialized,
            'pref.show_search_suggestion_window_labels': showWindowLabels ? 'true' : 'false',
            'pref.limit_note_credits_per_search_context': (
                limitNoteCreditsPerSearchContext ? 'true' : 'false'
            ),
        });
        if (didChange) this._applyPreferenceEffectsFromStorage();
    }

    getSortMode() {
        return ModeContext.activeTabSortMode;
    }

    /**
     * A change of what the search context shown shows, as a command (CommandGate.asCommand).
     * It was asked of the context shown now. When that is no longer the one shown once its turn
     * comes (another view deleted it meanwhile, and this view took that while the change
     * waited), it does nothing: made late, it would change a context the user did not choose.
     * The server answers the same for a context deleted a moment ago (tab_state.py).
     */
    _asViewCommand(name, change) {
        const askedOf = ModeContext.activeTabId;
        return CommandGate.asCommand(name, async () => {
            if (ModeContext.activeTabId !== askedOf) return;
            await change();
        });
    }

    async setSortMode(sortMode) {
        return this._asViewCommand('view.sortMode', () => this._setSortMode(sortMode));
    }

    async _setSortMode(sortMode) {
        const normalizedSortMode = normalizeRootSortMode(sortMode);
        const activeTabId = ModeContext.activeTabId;
        if (typeof activeTabId !== 'string' || activeTabId.length === 0) {
            throw new Error('ModeContext.activeTabId must be a non-empty string');
        }

        const currentSortMode = ModeContext.activeTabSortMode;
        if (currentSortMode === normalizedSortMode) {
            return;
        }

        if (ModeContext.isEditing) {
            await actionSaveAndExitEditingWithoutRefreshing();
        }

        ModeContext.bumpUndoContextEpoch(`sortMode.${normalizedSortMode}`);
        await this._changeViewFromTop(`sortMode.${normalizedSortMode}`, {
            kind: 'sort-mode', fields: { tabId: activeTabId, sortMode: normalizedSortMode },
        });
    }

    // The active tab's date range (date-range-filter-service.js): 'none' when it shows every date.
    getDateRangeKind() {
        const filter = getActiveDateFilter();
        if (filter === null) {
            return DATE_RANGE_KINDS.NONE;
        }
        return filter.rangeKind;
    }

    /** Any date ('none') or a preset range, on the field the menu ticks. */
    async setDateRangePreset(rangeKind) {
        if (rangeKind === DATE_RANGE_KINDS.CUSTOM || !Object.values(DATE_RANGE_KINDS).includes(rangeKind)) {
            throw new Error(`setDateRangePreset requires a preset range, not ${rangeKind}`);
        }
        await this.setDateFilter({
            field: getDateRangeField(), rangeKind, fromDate: OPEN_DATE, toDate: OPEN_DATE,
        });
    }

    /** Created or Last updated: the active range moves to it; with none, the next range uses it. */
    async setDateRangeField(field) {
        rememberDateRangeField(field);
        const filter = getActiveDateFilter();
        if (filter === null || filter.field === field) {
            return;
        }
        await this.setDateFilter({ ...filter, field });
    }

    async setDateFilter(filter) {
        return this._asViewCommand('view.dateFilter', () => this._setDateFilter(filter));
    }

    async _setDateFilter(filter) {
        const activeTabId = ModeContext.activeTabId;
        if (typeof activeTabId !== 'string' || activeTabId.length === 0) {
            throw new Error('ModeContext.activeTabId must be a non-empty string');
        }
        const current = getActiveDateFilter();
        if (filter.rangeKind === DATE_RANGE_KINDS.NONE && current === null) {
            return;
        }
        if (current !== null && JSON.stringify({ ...current }) === JSON.stringify({ ...filter })) {
            return;
        }
        if (ModeContext.isEditing) {
            await actionSaveAndExitEditingWithoutRefreshing();
        }
        ModeContext.bumpUndoContextEpoch(`dateFilter.${filter.rangeKind}`);
        await this._changeViewFromTop(`dateFilter.${filter.rangeKind}`, {
            kind: 'date-filter', fields: { tabId: activeTabId, ...filter },
        });
    }

    // Virtual folders, an experiment (virtual-folders-service.js): the toggle.
    async toggleVirtualFolders() {
        toggleVirtualFoldersTree();
    }

    // A virtual folder's name (FolderNameModal), or null when nothing changes.
    async _askFolderName(form) {
        const isReady = await this._prepareForModalOpen('virtualFolders.name');
        if (!isReady) {
            return null;
        }
        if (this._folderNameModal === null) {
            this._folderNameModal = new FolderNameModal();
        }
        return this._folderNameModal.openFor(form);
    }

    // Delete Folder's question (DeleteFolderModal): { deleteNotes }, or null when nothing changes.
    async _askDeleteFolder(form) {
        const isReady = await this._prepareForModalOpen('virtualFolders.delete');
        if (!isReady) {
            return null;
        }
        if (this._deleteFolderModal === null) {
            this._deleteFolderModal = new DeleteFolderModal();
        }
        return this._deleteFolderModal.openFor(form);
    }

    // The active tab's Files filter (file-filter-service.js): 'none' when it shows every note.
    getFileFilterKind() {
        return getActiveFileFilterKind();
    }

    /** Any note ('none'), every note with an attached file ('any'), or one kind of file. */
    async setFileFilter(kind) {
        return this._asViewCommand('view.fileFilter', () => this._setFileFilter(kind));
    }

    async _setFileFilter(kind) {
        if (!isFileFilterKind(kind)) {
            throw new Error(`setFileFilter requires a Files filter kind, not ${kind}`);
        }
        const activeTabId = ModeContext.activeTabId;
        if (typeof activeTabId !== 'string' || activeTabId.length === 0) {
            throw new Error('ModeContext.activeTabId must be a non-empty string');
        }
        if (getActiveFileFilterKind() === kind) {
            return;
        }
        if (ModeContext.isEditing) {
            await actionSaveAndExitEditingWithoutRefreshing();
        }
        ModeContext.bumpUndoContextEpoch(`fileFilter.${kind}`);
        await this._changeViewFromTop(`fileFilter.${kind}`, { kind: 'file-filter', fields: { tabId: activeTabId, kind } });
    }

    /**
     * The context shown lists other notes, or in another order: the change and its list in one
     * request (fetchContextsView, tab-state-service.js), from the top. Not held to the note that was
     * on top: the new view can list it far down, and the page followed it there (2026-11-09).
     *
     * A view request already in flight was answered as the view was: this one runs after it, not
     * instead, and starts afresh whatever that answer left. Its roots on screen and the view they
     * cached belong to the old order or its window, and asking with them opened the sorted list
     * partway down (2026-10-27).
     */
    async _changeViewFromTop(context, change) {
        const { tabId } = change.fields;
        await actionRefreshAndMaybeSelect({
            startedAt: performance.now(),
            context,
            animateNoteChanges: false,
            startAtListTop: true,
            scrollToTopAfterRender: true,
            contextChange: {
                changes: [change],
                startsAfresh: true,
                receive: (tabState) => {
                    // Another view deleted the context a moment ago: this view hears of it with the contexts.
                    if (tabState.activeTabId !== tabId) return;
                    ModeContext.hydrateTabState(tabState, { emitUpdate: false });
                    if (change.kind === 'untagged-view') this._syncSearchFieldToView();
                    this._showChangedViewFromTop(tabId);
                    resetInfiniteScrollState();
                },
            },
        });
    }

    // Untagged shows in the search field, as the context's search does.
    _syncSearchFieldToView() {
        const searchInput = document.getElementById('search-input');
        if (!(searchInput instanceof HTMLInputElement)) {
            throw new Error('search-input missing from DOM');
        }
        syncSearchInputValue(searchInput, resolveSearchInputDisplayQuery(
            ModeContext.searchQuery, ModeContext.isUntaggedView, isViewingReferenceSource(),
        ));
    }

    // A view that now shows other notes starts again at its top, as after a new sort order.
    _showChangedViewFromTop(activeTabId) {
        ModeContext.clearTabRevealedRedactions(activeTabId);
        ModeContext.resetTabDiffCache(activeTabId, { preserveRootAnchor: false });
        if (ModeContext.getTabScrollPosition(activeTabId) !== 0) {
            ModeContext.updateTabScroll(activeTabId, 0, { emit: false });
        }
        if (ModeContext.getTabScrollAnchor(activeTabId) !== null) {
            ModeContext.updateTabScrollAnchor(activeTabId, null, { emit: false });
        }
        if (ModeContext.getRootAnchorId() !== null) {
            ModeContext.setRootAnchorId(null);
        }
        ModeContext.beginIgnoreScrollEvents();
        window.scrollTo(0, 0);
        ModeContext.endIgnoreScrollEvents();
    }

    /** The From/To dialog; a chosen range filters the active tab. */
    async openCustomDateRange() {
        const isReady = await this._prepareForModalOpen('commandPalette.dateRange.custom');
        if (!isReady) {
            return;
        }
        if (this._dateRangeModal === null) {
            this._dateRangeModal = new DateRangeModal();
        }
        const current = getActiveDateFilter();
        let fromDate = OPEN_DATE;
        let toDate = OPEN_DATE;
        if (current !== null && current.rangeKind === DATE_RANGE_KINDS.CUSTOM) {
            fromDate = current.fromDate;
            toDate = current.toDate;
        }
        const chosen = await this._dateRangeModal.openForRange({ field: getDateRangeField(), fromDate, toDate });
        if (chosen === null) {
            return;
        }
        rememberDateRangeField(chosen.field);
        await CommandGate.run('commandPalette.dateRange.custom.apply', async () => {
            await this.setDateFilter({ ...chosen, rangeKind: DATE_RANGE_KINDS.CUSTOM });
        });
    }

    getIsUntaggedView() {
        return ModeContext.isUntaggedView;
    }

    async setIsUntaggedView(isUntaggedView) {
        return this._asViewCommand('view.untagged', () => this._setIsUntaggedView(isUntaggedView));
    }

    async _setIsUntaggedView(isUntaggedView) {
        if (typeof isUntaggedView !== 'boolean') {
            throw new Error('isUntaggedView must be a boolean');
        }
        const activeTabId = ModeContext.activeTabId;
        if (typeof activeTabId !== 'string' || activeTabId.length === 0) {
            throw new Error('ModeContext.activeTabId must be a non-empty string');
        }
        if (ModeContext.isUntaggedView === isUntaggedView) {
            return;
        }

        if (ModeContext.isEditing) {
            await actionSaveAndExitEditingWithoutRefreshing();
        }

        ModeContext.bumpUndoContextEpoch(`untaggedView.${isUntaggedView ? 'on' : 'off'}`);
        // Each search context keeps its own Untagged view (docs/ui/state-handling.md).
        await this._changeViewFromTop(`untaggedView.${isUntaggedView ? 'on' : 'off'}`, {
            kind: 'untagged-view', fields: { tabId: activeTabId, isUntaggedView },
        });
    }

    // Print the view as shown (print-service.js): the palette closes first.
    async printView() {
        if (this.isOpen()) {
            this.close();
        }
        await printNotes(null, this.getAiSettings());
    }

    // Export the view as shown (export-service.js): the palette closes first.
    async exportCurrentViewAsHtml() {
        if (this.isOpen()) {
            this.close();
        }
        await exportNotes(null, this.getAiSettings());
    }

    // Export the view as Markdown: the palette closes first, then the walkthrough opens.
    async exportCurrentViewAsMarkdown() {
        if (this.isOpen()) {
            this.close();
        }
        await this.openMarkdownExport(null);
    }

    // The Markdown export's walkthrough (docs/design/markdown-export.md), for a note with its
    // children or, with null, for the view. What the export holds is asked first, so the
    // walkthrough opens with only the questions that apply.
    async openMarkdownExport(noteId) {
        const isReady = await this._prepareForModalOpen('commandPalette.openMarkdownExport');
        if (!isReady) {
            return;
        }
        const facts = validateExportFacts(await NotesAPI.fetchMarkdownExportFacts(noteId));
        if (this._markdownExportWizard === null) {
            this._markdownExportWizard = new MarkdownExportWizard(this._wizardServices());
        }
        this._markdownExportWizard.setExport(noteId, facts);
        await this._markdownExportWizard.open();
    }

    // Time Zone… (docs/ui/controls.md, "Vault time zone"): the zone the vault's tag rules count
    // days in. Saving another one decides the tags of the date rules again and redraws the list.
    async openVaultTimeZone() {
        const isReady = await this._prepareForModalOpen('commandPalette.openVaultTimeZone');
        if (!isReady) {
            return;
        }
        if (this._vaultTimeZoneModal === null) {
            this._vaultTimeZoneModal = new VaultTimeZoneModal();
        }
        const zone = await this._vaultTimeZoneModal.ask(VaultTimeZone.zoneTheDialogOpensOn());
        if (zone === null) {
            return;
        }
        await CommandGate.run('commandPalette.vaultTimeZone.change', async () => VaultTimeZone.change(zone));
    }

    // The card's Switch (vault-time-zone-service.js): the list is drawn again with the tags
    // the date rules now give, so a note being edited is saved and left first, as before a dialog.
    async switchVaultTimeZone(zone) {
        const isReady = await this._prepareForModalOpen('commandPalette.switchVaultTimeZone');
        if (!isReady) {
            return;
        }
        await CommandGate.run('commandPalette.vaultTimeZone.switch', async () => VaultTimeZone.change(zone));
    }

    // Report a Problem… (docs/ready-to-build/error-reports.md §1): the sentence typed goes into
    // the report as typed; the report is kept and saved as a file to send.
    async reportProblem() {
        const isReady = await this._prepareForModalOpen('commandPalette.reportProblem');
        if (!isReady) {
            return;
        }
        if (this._problemReportModal === null) {
            this._problemReportModal = new ProblemReportModal();
        }
        const description = await this._problemReportModal.ask();
        if (description === null) {
            return;
        }
        await CommandGate.run('commandPalette.reportProblem.export', async () => exportUserReport(description));
        if (!this._hasProblemReports) {
            this._hasProblemReports = true;
        }
    }

    // Export Problem Reports… (§4): the kept reports, picked, saved as one file.
    async exportProblemReports() {
        const isReady = await this._prepareForModalOpen('commandPalette.exportProblemReports');
        if (!isReady) {
            return;
        }
        const summaries = await keptReports();
        if (summaries.length === 0) {
            throw new Error('Export Problem Reports… offered with no kept report');
        }
        if (this._problemReportsExportModal === null) {
            this._problemReportsExportModal = new ProblemReportsExportModal();
        }
        const reportIds = await this._problemReportsExportModal.askFor(summaries);
        if (reportIds === null) {
            return;
        }
        await CommandGate.run('commandPalette.exportProblemReports.export', async () => {
            saveAsFile(await exportKeptReports(reportIds), exportedReportsFileName());
        });
    }

    async attachFileToCurrentNote() {
        if (this.isOpen()) {
            this.close();
        }

        const attachResult = await settleResult(async () => {
            const preferredNoteId = ModeContext.isEditing ? ModeContext.currentNoteId : null;
            // Outside edit mode the file goes into a new top note, which the sort order may not allow.
            if (preferredNoteId === null && blockRootNoteCreation('top', 'attachFile')) {
                return null;
            }
            const file = await pickFileForAttachment();
            if (file === null) {
                ErrorHandler.showInfoBanner(
                    'Attach file canceled or no file was selected.',
                    NOTICE_BANNER_SECONDS * MS_PER_SECOND,
                );
                return null;
            }

            const result = await CommandGate.run('commandPalette.attachFileToCurrentNote', async () => {
                return await attachPickedFileToCurrentNote(file, preferredNoteId);
            }, {
                timeoutMs: LONG_COMMAND_TIMEOUT_SECONDS * MS_PER_SECOND,
            });
            if (result === null) {
                ErrorHandler.showErrorBanner(
                    'Attach file did not start because another command is still running.',
                    'error',
                    ERROR_BANNER_SECONDS * MS_PER_SECOND,
                    { closable: true },
                );
            }
            return result;
        });
        if (!attachResult.ok) {
            const error = attachResult.error;
            if (
                error instanceof Error
                && (error.message.includes('File upload failed:') || error.message.includes('API call failed:'))
            ) {
                throw error;
            }
            const message = error instanceof Error ? error.message : 'Unknown error';
            console.error('Attach file failed');
            ErrorHandler.showErrorBanner(
                `Attach file failed: ${message}`,
                'error',
                ERROR_BANNER_SECONDS * MS_PER_SECOND,
                { closable: true },
            );
        }
    }

    // Link to… and Embed…: `[[` or `![[` at the caret, opening the suggestions; outside
    // edit mode in a new top note, as an attached file goes (docs/ui/references.md).
    async typeReferenceOpener(kind) {
        if (this.isOpen()) {
            this.close();
        }
        if (!ModeContext.isEditing) {
            if (blockRootNoteCreation('top', 'typeReferenceOpener')) {
                return;
            }
            await CommandGate.run('commandPalette.addNoteForReference', async () => {
                requireCreatedNoteId(await createNoteAtTop(), 'typeReferenceOpener');
            });
        }
        // Outside the gate: MetaList ignores typing while a command runs, and this
        // typing is what opens the suggestions.
        typeReferenceOpenerAtCaret(kind);
    }

    // Insert LaTeX / CSV / Mermaid Diagram at the caret (insert-format-service.js); outside
    // edit mode in a new top note, as Link to… does. A password's new note is not opened: it is
    // never shown as text (password-insert-service.js).
    async insertFormat(kind) {
        if (this.isOpen()) {
            this.close();
        }
        if (!ModeContext.isEditing && kind === PASSWORD_KIND) {
            await CommandGate.run('commandPalette.addPasswordNote', addNewPasswordNote);
            return;
        }
        if (!ModeContext.isEditing) {
            if (blockRootNoteCreation('top', 'insertFormat')) {
                return;
            }
            await CommandGate.run('commandPalette.addNoteForInsert', async () => {
                requireCreatedNoteId(await createNoteAtTop(), 'insertFormat');
            });
        }
        await CommandGate.run('commandPalette.insertFormat', async () => {
            await insertFormatAtCaret(kind);
        });
    }

    async addExcalidrawDiagram() {
        if (this.isOpen()) {
            this.close();
        }
        const preferredNoteId = ModeContext.isEditing ? ModeContext.currentNoteId : null;
        await addDiagramToNote(preferredNoteId);
    }

    async trimUnusedFiles() {
        // The confirmation says what goes: the same files the trim reminder totals (unused_files.py).
        const unused = await FilesAPI.fetchUnusedFiles();
        if (unused.count === 0) {
            ErrorHandler.showInfoBanner('No unused files to trim.', RESULT_BANNER_SECONDS * MS_PER_SECOND);
            return;
        }
        const confirmed = await this._confirmAction(
            'commandPalette.trimUnusedFiles.confirm',
            {
                eyebrow: 'File Storage',
                title: 'Trim Unused Files?',
                description: trimConfirmationText({ count: unused.count, sizeBytes: unused.size_bytes }),
                confirmLabel: 'Trim Files',
                isDangerous: true,
            },
        );
        if (!confirmed) {
            return;
        }

        const result = await CommandGate.run('commandPalette.trimUnusedFiles', () => this._trimUnusedFilesNow());
        if (result === null) {
            return;
        }
        void TrimReminder.preferencesChanged();

        ErrorHandler.showInfoBanner(
            `Trimmed ${result.deleted_count} unused file(s).`,
            RESULT_BANNER_SECONDS * MS_PER_SECOND,
        );
    }

    // Deletes the files no note uses and shows the notes again: inside a command (Trim Unused
    // Files, or Back Up Now with "Trim … first" ticked).
    async _trimUnusedFilesNow() {
        if (ModeContext.isEditing) {
            await actionSaveAndExitEditingWithoutRefreshing();
        }
        const payload = await FilesAPI.trimUnusedFiles();
        if (!payload || typeof payload !== 'object') {
            throw new Error('Trim unused files response missing body');
        }
        if (!Number.isInteger(payload.deleted_count) || payload.deleted_count < 0) {
            throw new Error('Trim unused files response missing deleted_count');
        }
        if (!Array.isArray(payload.deleted_file_ids)) {
            throw new Error('Trim unused files response missing deleted_file_ids');
        }
        await actionRefreshAndMaybeSelect({});
        return payload;
    }

    // Retry failed link titles (docs/ui/command-palette.md): opens the dialog,
    // which shows a run in progress or offers to start one; nothing runs until
    // its Retry button is pressed.
    async retryFailedLinkTitles() {
        const progress = await NotesAPI.getLinkTitleRetry();
        const isReady = await this._prepareForModalOpen('commandPalette.retryFailedLinkTitles');
        if (!isReady) {
            return;
        }
        if (this._linkTitleRetryModal === null) {
            this._linkTitleRetryModal = new LinkTitleRetryModal();
        }
        await this._linkTitleRetryModal.openWithProgress(progress);
    }

    async _prioritizeTag(direction) {
        if (direction !== 'front' && direction !== 'back') {
            throw new Error("direction must be 'front' or 'back'");
        }
        if (isRootReorderLocked(ModeContext.activeTabSortMode)) {
            ErrorHandler.showInfoBanner(
                'Root-note reordering is disabled while a sort order is active.',
                NOTICE_BANNER_SECONDS * MS_PER_SECOND,
            );
            return;
        }
        const isReady = await this._prepareForModalOpen(`commandPalette.prioritize.${direction}`);
        if (!isReady) {
            return;
        }

        const searchQuery = ModeContext.searchQuery;
        if (typeof searchQuery !== 'string') {
            throw new Error('ModeContext.searchQuery must be a string');
        }

        if (this._prioritizeModal === null) {
            this._prioritizeModal = new PrioritizeModal();
        }

        const tag = await this._prioritizeModal.openForDirection({
            direction,
            searchQuery,
        });
        if (tag === null) {
            return;
        }
        if (!isValidTagToken(tag)) {
            ErrorHandler.showErrorBanner(
                'That input is not a valid tag token. This action only supports a single tag (no spaces, quotes, regex, or parentheses).',
                'error',
                ERROR_BANNER_SECONDS * MS_PER_SECOND,
                { closable: true },
            );
            return;
        }

        const result = await CommandGate.run(`commandPalette.prioritize.${direction}`, async () => {
            const change = NotesAPI.prioritizeChange({ tag, direction, searchQuery });
            return changeShownNotes(change, startNewUndoHistory(`prioritize.${direction}`, 'moved'), {
                resetViewCacheBeforeFetch: true,
                scrollToTopAfterRender: direction === 'front',
                context: `prioritize.${direction}`,
            });
        }, {
            showLoadingImmediately: true,
            timeoutMs: LONG_COMMAND_TIMEOUT_SECONDS * MS_PER_SECOND,
        });
        if (result === null) {
            return;
        }
        if (result.status === 'noop') {
            if (result.reason === 'no_matches') {
                ErrorHandler.showInfoBanner(
                    `No root notes matched tag "${tag}".`,
                    RESULT_BANNER_SECONDS * MS_PER_SECOND,
                );
                return;
            }
            if (result.reason === 'already_prioritized') {
                ErrorHandler.showInfoBanner(
                    `Tag "${tag}" is already prioritized to the ${direction}.`,
                    RESULT_BANNER_SECONDS * MS_PER_SECOND,
                );
                return;
            }
        }
    }

    async prioritizeTagToFront() {
        await this._prioritizeTag('front');
    }

    async prioritizeTagToBack() {
        await this._prioritizeTag('back');
    }

    async _alphabetizeRootNotes(direction) {
        if (direction !== 'asc' && direction !== 'desc') {
            throw new Error("direction must be 'asc' or 'desc'");
        }
        if (isRootReorderLocked(ModeContext.activeTabSortMode)) {
            ErrorHandler.showInfoBanner(
                'Root-note reordering is disabled while a sort order is active.',
                NOTICE_BANNER_SECONDS * MS_PER_SECOND,
            );
            return;
        }
        const isReady = await this._prepareForModalOpen(`commandPalette.alphabetizeRootNotes.${direction}`);
        if (!isReady) {
            return;
        }

        const searchQuery = ModeContext.searchQuery;
        if (typeof searchQuery !== 'string') {
            throw new Error('ModeContext.searchQuery must be a string');
        }

        if (this._alphabetizeRootNotesModal === null) {
            this._alphabetizeRootNotesModal = new AlphabetizeRootNotesModal();
        }

        const confirmed = await this._alphabetizeRootNotesModal.openForDirection({
            direction,
            searchQuery,
        });
        if (!confirmed) {
            return;
        }

        const result = await CommandGate.run(`commandPalette.alphabetizeRootNotes.${direction}`, async () => {
            const change = NotesAPI.alphabetizeChange({ direction, searchQuery });
            const context = `alphabetizeRootNotes.${direction}`;
            return changeShownNotes(change, startNewUndoHistory(context, 'moved'), { context });
        });
        if (result === null) {
            return;
        }
        if (result.status === 'noop') {
            if (result.reason === 'not_enough_roots') {
                ErrorHandler.showInfoBanner(
                    'There are not enough visible root notes to alphabetize.',
                    RESULT_BANNER_SECONDS * MS_PER_SECOND,
                );
                return;
            }
            if (result.reason === 'already_alphabetized') {
                const directionLabel = direction === 'asc' ? 'A-Z' : 'Z-A';
                ErrorHandler.showInfoBanner(
                    `Visible root notes are already alphabetized ${directionLabel}.`,
                    RESULT_BANNER_SECONDS * MS_PER_SECOND,
                );
                return;
            }
        }
    }

    async alphabetizeRootNotesAsc() {
        await this._alphabetizeRootNotes('asc');
    }

    async alphabetizeRootNotesDesc() {
        await this._alphabetizeRootNotes('desc');
    }

    // Delete Notes (Current View)… (docs/ui/command-palette.md): the notes the view finds, each
    // with everything under it, or every note when nothing narrows the view; confirmed with
    // the count (as the list counts notes: those under them uncounted), which the server
    // checks again before it deletes.
    async deleteNotesInView() {
        const isReady = await this._prepareForModalOpen('commandPalette.deleteNotesInView');
        if (!isReady) {
            return;
        }
        const { noteCount, isWholeVault, fileCount, fileBytes } = await NotesAPI.countNotesToDeleteInView();
        if (![noteCount, fileCount, fileBytes].every(Number.isInteger) || typeof isWholeVault !== 'boolean') {
            throw new Error('Delete-in-view count response malformed');
        }
        // The files only these notes use go with them (the maintainer, 2026-11-18).
        const filesToo = filesDeletedTooSentence({ noteCount, fileCount, fileBytes });
        if (noteCount === 0) {
            FloatingMessages.show({
                text: 'This view shows no notes to delete.', type: 'info', detail: '', isClosable: false, isLasting: false, key: null, action: null,
            });
            return;
        }
        let title = `Delete the ${noteCount} notes in this view?`;
        let description = `This deletes the ${noteCount} notes this view's search finds, each with the notes under it. Notes above them stay.`;
        if (isWholeVault) {
            title = `Delete all ${noteCount} notes in this vault?`;
            description = `No search is active, so this deletes all ${noteCount} notes in this vault, with the notes under them.`;
        }
        const confirmed = await this._confirmAction('commandPalette.deleteNotesInView.confirm', {
            eyebrow: 'Delete Notes',
            title,
            description: `${description}${filesToo} ⌘Z can't bring them back, and undo history is cleared; only a backup can.`,
            confirmLabel: `Delete ${noteCount} Notes`,
            isDangerous: true,
        });
        if (!confirmed) {
            return;
        }
        await CommandGate.run('commandPalette.deleteNotesInView', async () => {
            const result = await changeShownNotes(NotesAPI.deleteViewChange(noteCount), nothingMore, {
                startedAt: performance.now(), context: 'deleteNotesInView',
            });
            FloatingMessages.show({
                text: deletedNotesAndFilesText({ noteCount: result.deletedCount, fileCount: result.deletedFileCount }), type: 'success', detail: '', isClosable: false, isLasting: false, key: null, action: null,
            });
        });
        // The deleted notes' files went with them. The trim reminder still checks at once: files
        // unused before, or kept for another tab's undo, may remain.
        await TrimReminder.check();
    }

    // Add or Remove Tag (Current View)… (docs/ui/command-palette.md): a tag added to the notes
    // the view finds, or removed from every note it shows from them down; one ⌘Z undoes it.
    async tagNotesInView() {
        const isReady = await this._prepareForModalOpen('commandPalette.tagNotesInView');
        if (!isReady) {
            return;
        }
        if (this._tagInViewModal === null) {
            this._tagInViewModal = new TagInViewModal();
        }
        const choice = await this._tagInViewModal.openForView();
        if (choice === null) {
            return;
        }
        await CommandGate.run('commandPalette.tagNotesInView', async () => {
            const change = NotesAPI.tagViewChange({
                action: choice.action, tag: choice.tag, expectedNoteCount: choice.noteCount,
            });
            const result = await changeShownNotes(change, nothingMore, { startedAt: performance.now(), context: 'tagNotesInView' });
            if (!Number.isInteger(result.changedCount)) {
                throw new Error('Tag in view response malformed');
            }
            const notes = result.changedCount === 1 ? '1 note' : `${result.changedCount} notes`;
            const text = choice.action === TAG_ADD ? `Added ${choice.tag} to ${notes}.` : `Removed ${choice.tag} from ${notes}.`;
            FloatingMessages.show({
                text, type: 'success', detail: '', isClosable: false, isLasting: false, key: null, action: null,
            });
        });
    }

    // Replace Text (Global)… (docs/ui/command-palette.md): every match in the text of every note
    // in the vault, whatever the search, starting from what the find bar looks for; one ⌘Z
    // undoes it.
    async replaceText() {
        const findText = findBarText();
        const isReady = await this._prepareForModalOpen('commandPalette.replaceText');
        if (!isReady) {
            return;
        }
        if (this._replaceTextModal === null) {
            this._replaceTextModal = new ReplaceTextModal();
        }
        const choice = await this._replaceTextModal.openForView(findText);
        if (choice === null) {
            return;
        }
        await CommandGate.run('commandPalette.replaceText', async () => {
            const change = NotesAPI.replaceTextChange({
                findText: choice.findText, replaceWith: choice.replaceWith, expectedNoteCount: choice.noteCount,
            });
            const result = await changeShownNotes(change, nothingMore, { startedAt: performance.now(), context: 'replaceText' });
            if (!Number.isInteger(result.changedCount) || !Number.isInteger(result.matchCount)) {
                throw new Error('Replace text response malformed');
            }
            const notes = result.changedCount === 1 ? '1 note' : `${result.changedCount} notes`;
            FloatingMessages.show({
                text: `Replaced ${choice.findText.trim()} in ${notes}.`, type: 'success', detail: '',
                isClosable: false, isLasting: false, key: null, action: null,
            });
        });
    }

    async resetUpdatedAtToCreatedAt() {
        const isReady = await this._prepareForModalOpen('commandPalette.resetUpdatedAtToCreatedAt');
        if (!isReady) {
            return;
        }

        const searchQuery = ModeContext.searchQuery;
        if (typeof searchQuery !== 'string') {
            throw new Error('ModeContext.searchQuery must be a string');
        }

        if (this._resetUpdatedAtModal === null) {
            this._resetUpdatedAtModal = new ResetUpdatedAtModal();
        }

        const confirmed = await this._resetUpdatedAtModal.openForSearchContext({
            searchQuery,
        });
        if (!confirmed) {
            return;
        }

        const result = await CommandGate.run('commandPalette.resetUpdatedAtToCreatedAt', async () => {
            const change = NotesAPI.resetUpdatedChange({ searchQuery });
            const context = 'resetUpdatedAtToCreatedAt';
            return changeShownNotes(change, startNewUndoHistory(context, 'updated'), {
                resetViewCacheBeforeFetch: true, context,
            });
        });
        if (result === null) {
            return;
        }
        if (result.status === 'noop') {
            if (result.reason === 'no_roots') {
                ErrorHandler.showInfoBanner(
                    'There are no root notes in the current view.',
                    RESULT_BANNER_SECONDS * MS_PER_SECOND,
                );
                return;
            }
            if (result.reason === 'already_reset') {
                ErrorHandler.showInfoBanner(
                    'Root updated times already match created times in the current view.',
                    RESULT_BANNER_SECONDS * MS_PER_SECOND,
                );
                return;
            }
        }
        if (result.status === 'updated') {
            ErrorHandler.showInfoBanner(
                `Reset updated time on ${result.changedNoteCount} note(s).`,
                RESULT_BANNER_SECONDS * MS_PER_SECOND,
            );
        }
    }

    async resetViewFilters() {
        const result = await CommandGate.run('commandPalette.resetViewFilters', async () => {
            ModeContext.bumpUndoContextEpoch('commandPalette.resetViewFilters');

            if (ModeContext.isEditing) {
                await actionSaveAndExitEditingWithoutRefreshing();
            }

            // Untagged off and the search cleared go with the list.
            const changes = ModeContext.isUntaggedView
                ? [{ kind: 'untagged-view', fields: { tabId: ModeContext.activeTabId, isUntaggedView: false } }]
                : [];

            const searchInput = document.getElementById('search-input');
            if (!(searchInput instanceof HTMLInputElement)) {
                throw new Error('search-input missing from DOM');
            }
            const analysis = syncSearchInputValue(searchInput, '');
            // Reset can be invoked when filters are already clear.
            if (ModeContext.searchQuery !== analysis.normalizedText) {
                ModeContext.setSearchQuery(analysis.normalizedText);
            }
            ModeContext.clearActiveTabDiffCacheForSearchExecution(analysis.normalizedText);
            ModeContext.resetRootTracking({ clear: true });
            window.scrollTo(0, 0);
            // Reset can be invoked from an already-top unfiltered view.
            if (ModeContext.getTabScrollPosition(ModeContext.activeTabId) !== 0) {
                ModeContext.updateActiveTabScroll(0);
            }
            // updateActiveTabScroll and resetRootTracking leave anchors null.
            if (ModeContext.getTabScrollAnchor(ModeContext.activeTabId) !== null) {
                ModeContext.updateActiveTabScrollAnchor(null);
            }
            // resetRootTracking clears the root anchor before refresh.
            if (ModeContext.getRootAnchorId() !== null) {
                ModeContext.setRootAnchorId(null);
            }

            await actionRefreshAndMaybeSelect({ contextChange: { changes, startsAfresh: true, receive: () => {} } });
        });
        if (result === null) {
            return;
        }
    }

    async collapseAll() {
        await this._setAllNotesCollapsed('collapseAll', true, false);
    }

    async expandAll() {
        await this._setAllNotesCollapsed('expandAll', false, false);
    }

    async fullyCollapseAll() {
        await this._setAllNotesCollapsed('fullyCollapseAll', true, true);
    }

    async fullyExpandAll() {
        await this._setAllNotesCollapsed('fullyExpandAll', false, true);
    }

    async _setAllNotesCollapsed(commandName, collapsed, recursive) {
        if (typeof commandName !== 'string' || commandName.length === 0) {
            throw new Error('_setAllNotesCollapsed requires commandName');
        }
        if (typeof collapsed !== 'boolean' || typeof recursive !== 'boolean') {
            throw new Error('_setAllNotesCollapsed requires boolean state');
        }
        const result = await CommandGate.run(`commandPalette.${commandName}`, async () => {
            ModeContext.bumpUndoContextEpoch(`commandPalette.${commandName}`);
            const change = NotesAPI.foldViewChange({ searchQuery: ModeContext.searchQuery, collapsed, recursive });
            await changeShownNotes(change, nothingMore, { animateNoteChanges: false, context: commandName });
        });
        if (result === null) {
            return;
        }
    }

    _buildAuthHeaders(includeContentType) {
        return buildSessionHeaders(includeContentType);
    }

    async _authRequest(url, method, bodyObject) {
        if (typeof url !== 'string' || url.length === 0) {
            throw new Error('_authRequest requires url string');
        }
        if (typeof method !== 'string' || method.length === 0) {
            throw new Error('_authRequest requires method string');
        }
        if (bodyObject !== null && typeof bodyObject !== 'object') {
            throw new Error('_authRequest bodyObject must be object or null');
        }

        const hasBody = bodyObject !== null;
        const response = await fetch(url, {
            method,
            headers: this._buildAuthHeaders(hasBody),
            body: hasBody ? JSON.stringify(bodyObject) : undefined,
        });

        let payload = null;
        const contentType = response.headers.get('content-type');
        if (typeof contentType === 'string' && contentType.includes('application/json')) {
            payload = await response.json();
        }

        if (!response.ok) {
            if (payload && typeof payload === 'object' && typeof payload.detail === 'string') {
                throw new HttpRequestError(`Request failed (${response.status}): ${payload.detail}`);
            }
            throw new HttpRequestError(`Request failed (${response.status})`);
        }

        if (payload === null) {
            throw new Error('Response payload missing');
        }
        return payload;
    }

    _clearSessionState() {
        sessionStorage.removeItem('metalist_client_id');
    }

    async _prepareForModalOpen(commandName) {
        if (typeof commandName !== 'string' || commandName.length === 0) {
            throw new Error('_prepareForModalOpen requires commandName');
        }
        if (ModeContext.isEditing) {
            const result = await CommandGate.run(`${commandName}.exitEditing`, async () => {
                await actionDeselectNote();
            });
            if (result === null) {
                return false;
            }
        }
        if (ModeContext.isSearching) {
            ModeContext.setSearching(false);
        }
        if (this.isOpen()) {
            this.close();
        }
        return true;
    }

    async _handleOpenRemindersRequest(event) {
        if (!event || typeof event !== 'object') {
            throw new Error('Open reminders event missing');
        }
        const detail = event.detail;
        if (!detail || typeof detail !== 'object') {
            throw new Error('Open reminders event detail missing');
        }
        if (typeof detail.search !== 'string') {
            throw new Error('Open reminders search must be string');
        }
        await this.openReminders({ search: detail.search });
    }

    async _openBackupResultModal(resultContext) {
        if (!resultContext || typeof resultContext !== 'object') {
            throw new Error('_openBackupResultModal requires resultContext object');
        }
        if (this._backupResultModal === null) {
            this._backupResultModal = new BackupResultModal();
        }
        const isReady = await this._prepareForModalOpen('commandPalette.backupResult');
        if (!isReady) {
            return;
        }

        await this._backupResultModal.openWithResult(resultContext);
    }

    async _openBackupSettingsModal() {
        if (this._backupSettingsModal === null) {
            this._backupSettingsModal = new BackupSettingsModal();
        }
        const isReady = await this._prepareForModalOpen('commandPalette.backupSettings');
        if (!isReady) {
            return null;
        }
        return await this._backupSettingsModal.openForBackup();
    }

    // Before a vault without a password is backed up into a synced folder, ask once per
    // folder and vault (docs/ui/command-palette.md, `Back Up Now…`). The vaults agreed to,
    // or null when the person cancels.
    async _confirmPlaintextSync(backupSettings) {
        const check = await this._authRequest(CONFIG.API.BACKUP.PLAINTEXT_CHECK, 'POST', {
            folder_path: backupSettings.folder_path,
            selected_namespaces: backupSettings.selected_namespaces,
        });
        if (typeof check.provider !== 'string' || !Array.isArray(check.unprotected_namespaces)) {
            throw new Error('Plaintext sync check response missing provider or unprotected_namespaces');
        }
        if (check.unprotected_namespaces.length === 0) {
            return [];
        }
        const names = check.unprotected_namespaces.map((namespace) => `"${namespace}"`).join(', ');
        const verb = check.unprotected_namespaces.length === 1 ? 'has' : 'have';
        const confirmed = await this._confirmAction('commandPalette.createBackup.plaintextSync', {
            eyebrow: 'Backup',
            title: 'Back Up Without a Password?',
            description: `This folder syncs to ${check.provider}, and ${names} ${verb} no password, so its notes will be readable there. Set a vault password, or back up anyway.`,
            confirmLabel: 'Back Up Anyway',
            isDangerous: true,
        });
        if (!confirmed) {
            return null;
        }
        return check.unprotected_namespaces;
    }

    // Back Up Now…, from the menu or the reminder's card, which is away until this ends.
    async createBackup() {
        return BackupReminder.whileBackingUp(() => this._createBackup());
    }

    async _createBackup() {
        const modalResult = await this._openBackupSettingsModal();
        if (modalResult === null) {
            return;
        }
        if (!modalResult || typeof modalResult !== 'object') {
            throw new Error('Backup settings modal result missing');
        }
        if (modalResult.action !== 'run_backup') {
            return;
        }
        const backupSettings = modalResult.settings;
        if (!backupSettings || typeof backupSettings !== 'object') {
            throw new Error('Backup settings modal result missing settings');
        }
        const acknowledged = await this._confirmPlaintextSync(backupSettings);
        if (acknowledged === null) {
            return;
        }
        // A new object: the dialog's result is its own owned state.
        const runSettings = { ...backupSettings, plaintext_sync_acknowledged: acknowledged };

        await waitForCommandAvailability({
            isBusy: () => CommandGate.isBusy(),
            isLoading: () => ModeContext.isLoading,
            timeoutMs: BACKUP_COMMAND_AVAILABILITY_TIMEOUT_MS,
            pollIntervalMs: BACKUP_COMMAND_AVAILABILITY_POLL_INTERVAL_MS,
        });
        if (typeof modalResult.trimUnusedFilesFirst !== 'boolean') {
            throw new Error('Backup settings modal result missing trimUnusedFilesFirst');
        }
        const backupResult = await CommandGate.run('commandPalette.createBackup', async () => {
            // Ticked in the dialog: the files no note uses go first, so the backup is without them.
            if (modalResult.trimUnusedFilesFirst) {
                await this._trimUnusedFilesNow();
            }
            const payload = await this._authRequest(CONFIG.API.BACKUP.RUN, 'POST', runSettings);
            if (!payload || typeof payload !== 'object') {
                throw new Error('Backup run response missing body');
            }
            if (!Array.isArray(payload.results) || payload.results.length === 0) {
                throw new Error('Backup run response missing results');
            }
            return payload.results;
        }, {
            timeoutMs: LONG_COMMAND_TIMEOUT_SECONDS * MS_PER_SECOND,
        });
        if (backupResult === null) {
            throw new Error('Backup command was dropped after waiting for browser availability');
        }
        if (!Array.isArray(backupResult) || backupResult.length === 0) {
            throw new Error('Backup run expected results array from CommandGate');
        }

        if (modalResult.trimUnusedFilesFirst) {
            void TrimReminder.preferencesChanged();
        }
        await BackupReminder.backupMade();
        await this._openBackupResultModal({
            results: backupResult,
        });
    }

    // Log Out asks whether to sign out this device or every device (LogOutModal; multi-view
    // editing, 2026-11-14). A note being edited is saved and left before it asks.
    async logout() {
        const isReady = await this._prepareForModalOpen('commandPalette.logout');
        if (!isReady) {
            return;
        }
        if (this._logOutModal === null) {
            this._logOutModal = new LogOutModal();
        }
        const choice = await this._logOutModal.ask();
        if (choice === null) {
            return;
        }
        await this.logOutNow({ everyDevice: choice.everyDevice });
    }

    // Signs out this device, or every device, without asking (the phone's Lock and Sign Out).
    async logOutNow({ everyDevice }) {
        if (typeof everyDevice !== 'boolean') {
            throw new Error('logOutNow requires everyDevice');
        }
        await CommandGate.run('commandPalette.logout', async () => {
            if (ModeContext.isEditing) {
                await actionSaveAndExitEditingWithoutRefreshing();
            }
            // Signed out, the save of this command's use would be refused.
            await this._usage.whenSaved();

            await fetch(CONFIG.API.AUTH.LOGOUT, {
                method: 'POST',
                headers: buildSessionHeaders(true),
                body: JSON.stringify({ every_device: everyDevice }),
            }).finally(() => {
                this._clearSessionState();
                window.location.reload();
            });
        });
    }

    // True once the palette shows the row (or itself); false when the view does not offer it now.
    async showAgentMenuEntry(id) {
        await this.open();
        if (!this._isOpen || id === 'command_palette') return true;
        const index = this._getVisibleMatches().findIndex((entry) => entry.id === id);
        if (index < 0) {
            if (!this._endpoints.some((entry) => entry.id === id)) throw new Error(`Missing palette destination: ${id}`);
            this.close();
            return false;
        }
        // Highlighting the same row as last time is not a state change.
        const selection = { query: '', selectedIndex: index };
        if (!stateValuesEqual(this._previousSelection, selection)) this._previousSelection = selection;
        this._render();
        const row = this._elements.results.querySelector('.selected');
        if (row) row.scrollIntoView({ block: 'nearest' });
        return true;
    }

    async openAgentMenu(menuId, scope, signal) {
        return await openAgentMenu({
            menuId, endpoints: this._endpoints, signal,
            isCurrent: () => stateValuesEqual(scope, captureActiveAgentScope()),
            hasOpenModal: () => ModeContext.modalStack.length > 0 || ModeContext.isLoading,
            queryElement: (selector) => document.querySelector(selector),
            showMenuEntry: (id) => this.showAgentMenuEntry(id),
            isOffered: (id) => [explainsWhyNotOffered(id), this._availableEndpoints().some((endpoint) => endpoint.id === id)].includes(true),
        });
    }

    async openBackupRestore() {
        const isReady = await this._prepareForModalOpen('commandPalette.openBackupRestore');
        if (!isReady) {
            return;
        }

        if (this._backupRestoreModal === null) {
            this._backupRestoreModal = new BackupRestoreModal();
        }
        await this._backupRestoreModal.open();
    }

    // Over the new vault wizard: its "Use This Password" fills the wizard's fields (onUse).
    async _openPasswordGeneratorToUse(onUse) {
        await this._passwordGenerator().openToUse(onUse);
    }

    _passwordGenerator() {
        if (this._randomPasswordModal === null) {
            this._randomPasswordModal = new RandomPasswordModal((isOn) => this.applyPreference(PASSWORD_SITE_RULES_PREFERENCE, isOn));
        }
        return this._randomPasswordModal;
    }

    async openRandomPasswordGenerator() {
        const isReady = await this._prepareForModalOpen('commandPalette.openRandomPasswordGenerator');
        if (!isReady) {
            return;
        }

        await this._passwordGenerator().open();
    }

    // Password Audit (docs/ui/password-audit.md): a movable panel; its threshold and
    // leak check are remembered per vault.
    async openPasswordAudit() {
        const isReady = await this._prepareForModalOpen('commandPalette.openPasswordAudit');
        if (!isReady) {
            return;
        }
        await openPasswordAudit({
            weakBelow: Number(this._getText('pref.password_audit.weak_below', '3')),
            checkLeaks: this._getBoolean('pref.password_audit.check_leaks', false),
            // Each audit that runs restarts the reminder's clock.
            onAudited: (openIssues) => PasswordAuditReminder.audited(openIssues),
            savePreferences: async ({ weakBelow, checkLeaks }) => {
                if (String(weakBelow) !== this._getText('pref.password_audit.weak_below', '3')) {
                    await this.applyPreference('pref.password_audit.weak_below', String(weakBelow));
                }
                if (checkLeaks !== this._getBoolean('pref.password_audit.check_leaks', false)) {
                    await this.applyPreference('pref.password_audit.check_leaks', checkLeaks);
                }
            },
        });
    }

    async openOntologyEditor() {
        const isReady = await this._prepareForModalOpen('commandPalette.openOntologyEditor');
        if (!isReady) {
            return;
        }

        if (this._ontologyModal === null) {
            this._ontologyModal = new OntologyModal();
        }
        await this._ontologyModal.open();
    }

    async openKeyboardShortcutsHelp() {
        const isReady = await this._prepareForModalOpen('commandPalette.openKeyboardShortcutsHelp');
        if (!isReady) {
            return;
        }

        if (this._helpModal === null) {
            this._helpModal = new HelpModal();
        }
        await this._helpModal.open();
    }

    async openOpenNamespace() {
        const isReady = await this._prepareForModalOpen('commandPalette.openOpenNamespace');
        if (!isReady) {
            return;
        }
        // With no other namespace, opening one means creating one.
        const hasOtherResult = await settleResult(() => fetchHasOtherNamespace());
        if (!hasOtherResult.ok) {
            // Not held up while it shows: what asked to open the vault picker learns at once.
            void showErrorDialogFor(hasOtherResult.error, null);
            return;
        }
        if (!hasOtherResult.value) {
            await this._newVaultWizardFor({ continuesSetup: false }).open();
            return;
        }

        if (this._openNamespaceModal === null) {
            this._openNamespaceModal = new OpenNamespaceModal();
        }
        await this._openNamespaceModal.open();
    }

    // Create Vault is the new vault wizard's first step (PLAN.md, phase 2).
    async openCreateNamespace() {
        const isReady = await this._prepareForModalOpen('commandPalette.openCreateNamespace');
        if (!isReady) {
            return;
        }
        await this._newVaultWizardFor({ continuesSetup: false }).open();
    }

    async openManageNamespacePorts() {
        const isReady = await this._prepareForModalOpen('commandPalette.openManageNamespacePorts');
        if (!isReady) {
            return;
        }

        if (this._manageNamespacePortsModal === null) {
            this._manageNamespacePortsModal = new ManageNamespacePortsModal();
        }
        await this._manageNamespacePortsModal.open();
    }

    async openRenameCurrentNamespace() {
        const isReady = await this._prepareForModalOpen('commandPalette.openRenameCurrentNamespace');
        if (!isReady) {
            return;
        }

        if (this._renameNamespaceModal === null) {
            this._renameNamespaceModal = new RenameNamespaceModal();
        }
        await this._renameNamespaceModal.open();
    }

    async openDeleteCurrentNamespace() {
        const isReady = await this._prepareForModalOpen('commandPalette.openDeleteCurrentNamespace');
        if (!isReady) {
            return;
        }

        if (this._deleteNamespaceModal === null) {
            this._deleteNamespaceModal = new DeleteNamespaceModal();
        }
        await this._deleteNamespaceModal.open();
    }

    async openAddPassword() {
        const isReady = await this._prepareForModalOpen('commandPalette.openAddPassword');
        if (!isReady) {
            return;
        }

        if (this._addPasswordModal === null) {
            this._addPasswordModal = new AddPasswordModal();
        }
        await this._addPasswordModal.open();
    }

    async openChangePassword() {
        const isReady = await this._prepareForModalOpen('commandPalette.openChangePassword');
        if (!isReady) {
            return;
        }
        // With no password yet, changing it means adding one.
        if (!(await fetchHasPassword())) {
            if (this._addPasswordModal === null) {
                this._addPasswordModal = new AddPasswordModal();
            }
            await this._addPasswordModal.open();
            return;
        }

        if (this._changePasswordModal === null) {
            this._changePasswordModal = new ChangePasswordModal();
        }
        await this._changePasswordModal.open();
    }

    async openRemovePassword() {
        const isReady = await this._prepareForModalOpen('commandPalette.openRemovePassword');
        if (!isReady) {
            return;
        }

        if (this._removePasswordModal === null) {
            this._removePasswordModal = new RemovePasswordModal();
        }
        await this._removePasswordModal.open();
    }

    async openSessionTimeoutSettings() {
        const isReady = await this._prepareForModalOpen('commandPalette.openSessionTimeoutSettings');
        if (!isReady) {
            return;
        }

        if (this._sessionTimeoutModal === null) {
            this._sessionTimeoutModal = new SessionTimeoutModal();
        }
        await this._sessionTimeoutModal.open();
    }

    async openReminders(options) {
        if (!options || typeof options !== 'object') {
            throw new Error('openReminders options must be object');
        }
        const search = options.search;
        if (typeof search !== 'string') {
            throw new Error('openReminders search must be string');
        }
        if (this._reminderModal !== null && this._reminderModal.isOpen) {
            this._reminderModal.setSearchQuery(search);
            return;
        }
        const isReady = await this._prepareForModalOpen('commandPalette.openReminders');
        if (!isReady) {
            return;
        }

        if (this._reminderModal === null) {
            this._reminderModal = new ReminderModal();
        }
        await this._reminderModal.open({ search });
    }

    // The due reminders on screen, folded or not as the preferences say. firstReminders: the ones
    // the page started with, or null to read them.
    async startReminders(firstReminders) {
        await ReminderSurface.start({ preferences: this._preferences, firstReminders });
    }

    // `first`: what the page read for them as it started (GET /workspace-start/reminders).
    async startBackupReminder(first) {
        // The hosted service has no backup folder for the reminder's clock to read: there it
        // reminds to keep one's own copy, by when that was last downloaded.
        if (hasFolderBackups(pageDeployment())) {
            await this._startFolderBackupReminder(first.backupTimes);
        } else {
            await this._startOwnCopyReminder(first.ownCopyTimes);
        }
        await this._startOtherReminders(first);
        await this._startVaultTimeZone(first.vaultTimeZone);
    }

    async _startFolderBackupReminder(firstTimes) {
        await BackupReminder.start({
            preferences: this._preferences,
            firstTimes,
            fetchBackupTimes: () => this._authRequest(CONFIG.API.BACKUP.TIMES, 'GET', null),
            openBackup: () => this.createBackup(),
            wording: {
                message: backupReminderMessage,
                actionLabel: FOLDER_BACKUP_REMINDER_ACTION,
                dismissLabel: FOLDER_BACKUP_REMINDER_DISMISS,
            },
        });
    }

    async _startOwnCopyReminder(firstTimes) {
        const asBackupTimes = (payload) => {
            if (!payload || !Array.isArray(payload.downloaded_times)) {
                throw new Error('Own copy times response missing downloaded_times');
            }
            return { backup_times: payload.downloaded_times };
        };
        await BackupReminder.start({
            preferences: this._preferences,
            firstTimes: asBackupTimes(firstTimes),
            fetchBackupTimes: async () => asBackupTimes(await this._authRequest(CONFIG.API.OWN_COPY.TIMES, 'GET', null)),
            openBackup: () => this.downloadOwnCopy(),
            wording: {
                message: ownCopyReminderMessage,
                actionLabel: OWN_COPY_REMINDER_ACTION,
                dismissLabel: 'Hide this reminder for a day',
            },
        });
    }

    // Download Your Own Copy… (the hosted service): the dialog says about how large the copy
    // is before it starts; the browser then saves it as any download, straight to disk.
    async downloadOwnCopy() {
        return BackupReminder.whileBackingUp(() => this._downloadOwnCopy());
    }

    async _downloadOwnCopy() {
        const offer = readOwnCopyOffer(await this._authRequest(CONFIG.API.OWN_COPY.TICKET, 'POST', null));
        const confirmed = await this._confirmAction(
            'commandPalette.downloadOwnCopy.confirm',
            {
                eyebrow: 'Your Own Copy',
                title: 'Download Your Own Copy?',
                description: ownCopyDescription(offer.sizeBytes),
                confirmLabel: 'Download',
                isDangerous: false,
            },
        );
        if (!confirmed) {
            return;
        }
        startOwnCopyDownload(ownCopyDownloadAddress(CONFIG.API.OWN_COPY.DOWNLOAD, offer.ticket));
        await BackupReminder.ownCopyDownloadStarted();
    }

    async _startVaultTimeZone(firstZone) {
        await VaultTimeZone.start({
            preferences: this._preferences,
            firstZone,
            takeFirstBrowsersZone: () => this._authRequest(CONFIG.API.VAULT_TIME_ZONE.FIRST_BROWSER, 'POST', {}),
            setZone: (zone) => this._authRequest(CONFIG.API.VAULT_TIME_ZONE.SET, 'PUT', { zone }),
            switchZone: (zone) => this.switchVaultTimeZone(zone),
            afterChange: async () => actionRefreshAndMaybeSelect({}),
        });
    }

    async _startOtherReminders(first) {
        await TrimReminder.start({
            preferences: this._preferences,
            firstUnused: first.unusedFiles,
            fetchUnusedFiles: () => FilesAPI.fetchUnusedFiles(),
            openTrim: () => this.trimUnusedFiles(),
        });
        await PasswordAuditReminder.start({
            preferences: this._preferences,
            firstCount: first.passwordCount,
            fetchPasswordCount: () => NotesAPI.passwordCount(),
            openAudit: () => this.openPasswordAudit(),
        });
        // Only a hosted vault has limits to warn about (storage-warnings.js).
        if (hasStorageLimits(pageDeployment())) {
            await StorageWarnings.start({
                preferences: this._preferences,
                firstStorage: first.storage,
                fetchStorage: () => this._authRequest(CONFIG.API.STORAGE, 'GET', null),
                openStorage: () => this.openStorage(),
            });
        }
    }

    async notifyAppUpdate() {
        await showUpdateNotice(this._preferences, () => this.openVersionInfo());
    }

    // Startup shows the update notice once the release check answers, without waiting
    // for it. The notice handles a check that found nothing itself, so a failure here is
    // a bug: unexpected errors reach the global overlay, any other shows as fatal too.
    startUpdateNotice() {
        void this.notifyAppUpdate().catch((error) => {
            rethrowUnexpectedError(error);
            showFatalError('The update notice could not be shown', error.stack, error.name);
        });
    }

    // Storage… (the hosted service): what the vault holds against its limits, read as it opens.
    async openStorage() {
        const isReady = await this._prepareForModalOpen('commandPalette.openStorage');
        if (!isReady) {
            return;
        }
        const use = readStorageUse(await this._authRequest(CONFIG.API.STORAGE, 'GET', null));
        if (this._storageModal === null) {
            this._storageModal = new StorageModal();
        }
        this._storageModal.openWith(use);
    }

    async openMemoryUsage() {
        const isReady = await this._prepareForModalOpen('commandPalette.openMemoryUsage');
        if (!isReady) {
            return;
        }
        if (this._memoryUsageModal === null) {
            this._memoryUsageModal = new MemoryUsageModal(
                NotesAPI.getMemoryUsage.bind(NotesAPI),
                NotesAPI.getMemoryBreakdown.bind(NotesAPI),
            );
        }
        await this._memoryUsageModal.open();
    }

    async openRecentMessages() {
        const isReady = await this._prepareForModalOpen('commandPalette.openRecentMessages');
        if (!isReady) {
            return;
        }
        if (this._recentMessagesModal === null) {
            this._recentMessagesModal = new RecentMessagesModal();
        }
        await this._recentMessagesModal.open();
    }

    // A new vault runs the setup Create Vault asked for (PLAN.md, slice 1d;
    // new-vault-setup.js): each step's dialog in turn, the next once it closes. Each step
    // leaves the address as it starts, so adding a password, which reloads the vault, goes
    // on after the login with the steps left.
    // A new vault opened by Create Vault goes on with the wizard (#setup=wizard), once.
    async runSetupRequestedByAddress() {
        const steps = readSetupSteps();
        if (steps.length === 0) return;
        writeSetupSteps([]);
        if (steps.length !== 1 || steps[0] !== VAULT_WIZARD_STEP) {
            throw new Error(`Unknown new vault setup: ${steps.join('+')}`);
        }
        // A vault given a password meanwhile (another window) is set up already.
        if (Auth.hasPassword) return;
        await this._untilClosed(
            () => this._newVaultWizardFor({ continuesSetup: true }).open(), () => this._newVaultWizard,
        );
    }

    // Opens a dialog and waits until it closes; one that did not open is done at once.
    async _untilClosed(open, modalOf) {
        await open();
        const modal = modalOf();
        if (modal === null || !modal.isOpen) return;
        await new Promise((resolve) => {
            const onClosed = (event) => {
                if (event.detail.modalName !== modal.modalName) return;
                document.removeEventListener('metalist:modal-closed', onClosed);
                resolve();
            };
            document.addEventListener('metalist:modal-closed', onClosed);
        });
    }

    // Import… (PLAN.md, phase 2).
    async openImportWizard() {
        await this._openImportWizardWith(null, null);
    }

    // A dropped bookmarks export the person chose to import: Browser bookmarks chosen and its
    // File step filled in; Next, Next, Import (docs/design/bookmark-import.md §5).
    // intoFolder: the virtual folder it was dropped on ('Projects/'), '' for none: the import's
    // folder starts there (docs/design/desktop-drops-into-folders.md).
    /** A MetaList or bookmarks export dropped on the page: Exported file chosen, the file in,
     * read (metalist-html-exchange.md §2; bookmark-import.md §5). A MetaList export opens on its choices. */
    async openImportWizardWithExportFile(file, intoFolder) {
        const choices = chosenFileChoices(await exportFileChoices(file));
        if (choices.fileKind === FILE_KINDS.METALIST) {
            await this._openImportWizardWith({ ...choices, ...droppedHere() }, METALIST_START_STEP);
            return;
        }
        await this._openImportWizardWith({ ...choices, prefixText: `${intoFolder}${choices.prefixText}`, ...droppedHere() }, null);
    }

    /** A folder dropped on the page: Any folder chosen, the folder in, its files read. */
    async openImportWizardWithDroppedFolder(folder, intoFolder) {
        await this._openImportWizardWith({ ...droppedFolderChoices(holdDroppedFolder(folder), folder, intoFolder), ...droppedHere() }, null);
    }

    /** Files dropped on the page that go through the walkthrough from partway: text files with
     * Markdown among them, or images on a folder in the tree. Copying them can take a while. */
    async openImportWizardWithDroppedFiles(files, intoFolder) {
        FloatingMessages.showProgress(COPYING_DROPPED_FILES_KEY, COPYING_DROPPED_FILES_TEXT);
        const choices = await droppedFilesChoices(files, intoFolder)
            .finally(() => FloatingMessages.end(COPYING_DROPPED_FILES_KEY));
        await this._openImportWizardWith({ ...choices, ...droppedHere() }, droppedFilesStartStep(files));
    }

    async _openImportWizardWith(presetChoices, startStep) {
        const isReady = await this._prepareForModalOpen('commandPalette.openImportWizard');
        if (!isReady) {
            return;
        }
        if (this._importWizard === null) {
            this._importWizard = new ImportWizard(this._wizardServices());
        }
        this._importWizard.setPresetChoices(presetChoices);
        this._importWizard.setStartStep(startStep);
        await this._importWizard.open();
    }

    // What the wizards need from the app: the chat's AI settings, and, once notes came in, a
    // new search context of them (searching the import's tag); at the limit of search
    // contexts, the list as it is, refreshed.
    _wizardServices() {
        return {
            getAiSettings: this.getAiSettings.bind(this),
            saveAiSettings: this.saveAiSettings.bind(this),
            // The new vault wizard sets the password keeping this window logged in.
            setPassword: async (password, onProgress) => Auth.setPasswordKeepingThisWindow(password, onProgress),
            openPasswordGenerator: async (onUse) => this._openPasswordGeneratorToUse(onUse),
            afterImport: async (sourceTag) => {
                // Its own search context; the tree stays shown or hidden as it was
                // (docs/design/folders-tab-and-multiple-folders.md §1).
                const newTabId = await openSearchInNewSearchContext(sourceTag, 'importWizard.showImported');
                if (newTabId === null) {
                    await actionRefreshAndMaybeSelect({ startedAt: performance.now(), context: 'importWizard' });
                }
            },
            announceImport: (text) => {
                FloatingMessages.show({ text, type: 'success', detail: '', isClosable: false, isLasting: false, key: null, action: null });
            },
            // A dropped folder that made a new folder, with the tree showing: that folder, in
            // sight in the tree, chosen as a click on it chooses it (the maintainer, 2026-11-09).
            showImportedFolder: async (folder) => {
                openTo(folder);
                await chooseFolder(folder, false);
            },
            // Loose files dropped on the page: their notes in the search context they were dropped in,
            // which stays as it is (the maintainer, 2026-11-03), after its last note (2026-11-07).
            // The view brings the import's first note into sight, moving the
            // least distance (docs/ui/interaction-principles.md, principle 3).
            // Replace can't be undone (metalist-html-exchange.md §2.5): Back Up Now first, then the
            // walkthrough again on its Summary, its file still held there.
            backUpFirst: async (wizard) => {
                const choices = { ...wizard.choices };
                wizard.closeKeepingHeldExport();
                await this.createBackup();
                await this._openImportWizardWith(choices, SUMMARY_STEP);
            },
            showDroppedImport: async (firstRootId) => {
                if (typeof firstRootId !== 'string' || firstRootId === '') {
                    throw new Error('showDroppedImport requires the import\'s first note');
                }
                await actionRefreshAndMaybeSelect({
                    startedAt: performance.now(), context: 'importWizard.showDropped', visibleRootAnchorId: firstRootId,
                });
                scrollNoteIntoView(firstRootId, { align: 'nearest', jump: true });
            },
        };
    }

    // The new vault wizard: from Vault (Create Vault), or, in the new vault, from Password on.
    _newVaultWizardFor({ continuesSetup }) {
        if (this._newVaultWizard === null) {
            this._newVaultWizard = new NewVaultWizard(this._wizardServices());
        }
        this._newVaultWizard.setContinuesSetup(continuesSetup);
        return this._newVaultWizard;
    }

    async openVersionInfo() {
        const isReady = await this._prepareForModalOpen('commandPalette.openVersionInfo');
        if (!isReady) {
            return;
        }
        if (this._versionInfoModal === null) {
            this._versionInfoModal = new VersionInfoModal();
        }
        await this._versionInfoModal.open();
    }

    async openNoteLayoutAppearance() {
        const isReady = await this._prepareForModalOpen('commandPalette.openNoteLayoutAppearance');
        if (!isReady) {
            return;
        }
        if (this._noteLayoutAppearanceModal === null) {
            this._noteLayoutAppearanceModal = new NoteLayoutAppearanceModal(
                this._readNoteLayoutSettings.bind(this),
                this._saveNoteLayoutSettings.bind(this),
            );
        }
        await this._noteLayoutAppearanceModal.open();
    }

    async openVisualCues() {
        const isReady = await this._prepareForModalOpen('commandPalette.openVisualCues');
        if (!isReady) {
            return;
        }
        if (this._visualCuesModal === null) {
            this._visualCuesModal = new VisualCuesModal(
                () => Object.fromEntries(VISUAL_CUE_OPTIONS.map((option) => [option.key, this._getBoolean(option.key, option.isOnByDefault)])),
                (key, enabled) => this.applyPreference(key, enabled),
            );
        }
        await this._visualCuesModal.open();
    }

    _dictationPhrase(key, defaultPhrase) {
        const stored = this._preferences.getRaw(key);
        if (stored === null) {
            return defaultPhrase;
        }
        return stored;
    }

    _dictationPhrases() {
        return {
            tagPhrase: this._dictationPhrase(DICTATION_TAG_PHRASE_PREFERENCE, DEFAULT_DICTATION_TAG_PHRASE),
            quoteOpen: this._dictationPhrase(DICTATION_QUOTE_OPEN_PREFERENCE, DEFAULT_DICTATION_QUOTE_OPEN),
            quoteClose: this._dictationPhrase(DICTATION_QUOTE_CLOSE_PREFERENCE, DEFAULT_DICTATION_QUOTE_CLOSE),
            negate: this._dictationPhrase(DICTATION_NEGATE_PREFERENCE, DEFAULT_DICTATION_NEGATE),
        };
    }

    async _saveDictationPhrases({ tagPhrase, quoteOpen, quoteClose, negate }) {
        const didChange = await this._saveChangedPreferences({
            [DICTATION_TAG_PHRASE_PREFERENCE]: tagPhrase,
            [DICTATION_QUOTE_OPEN_PREFERENCE]: quoteOpen,
            [DICTATION_QUOTE_CLOSE_PREFERENCE]: quoteClose,
            [DICTATION_NEGATE_PREFERENCE]: negate,
        });
        if (didChange) this._applyPreferenceEffectsFromStorage();
    }

    async openDictationSettings() {
        const isReady = await this._prepareForModalOpen('commandPalette.openDictationSettings');
        if (!isReady) {
            return;
        }
        if (this._dictationSettingsModal === null) {
            this._dictationSettingsModal = new DictationSettingsModal(
                () => this._dictationPhrases(),
                (phrases) => this._saveDictationPhrases(phrases),
            );
        }
        await this._dictationSettingsModal.open();
    }

    // section: the tab it opens on (AI_SETTINGS_SECTIONS: keys, privacy, reading, tagging).
    async openAiAgentSettings(section) {
        if (typeof section !== 'string') {
            throw new Error('openAiAgentSettings requires the tab to open on');
        }
        const isReady = await this._prepareForModalOpen('commandPalette.openAiAgentSettings');
        if (!isReady) {
            return;
        }
        if (this._aiAgentSettingsModal === null) {
            this._aiAgentSettingsModal = new AiAgentSettingsModal(
                this.getAiSettings.bind(this),
                this._saveAiAgentSettings.bind(this),
            );
        }
        await this._aiAgentSettingsModal.openOn(section);
    }

    async openCloudPrivacySettings() {
        await this.openAiAgentSettings('privacy');
    }

    async openSearchSuggestionStatistics() {
        const isReady = await this._prepareForModalOpen(
            'commandPalette.openSearchSuggestionStatistics',
        );
        if (!isReady) {
            return;
        }
        if (this._searchSuggestionStatisticsModal === null) {
            this._searchSuggestionStatisticsModal = new SearchSuggestionStatisticsModal(
                NotesAPI.getSearchSuggestionStatistics.bind(NotesAPI),
                this._readSearchSuggestionWindows.bind(this),
                this._readShowSearchSuggestionWindowLabels.bind(this),
                this._readLimitNoteCreditsPerSearchContext.bind(this),
                this._saveSearchSuggestionWindows.bind(this),
                this._performSearchSuggestionHistoryReset.bind(this),
            );
        }
        await this._searchSuggestionStatisticsModal.open();
    }
}

export const CommandPalette = new CommandPaletteController();
