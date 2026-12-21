import { isVirtualFoldersShown } from '../mode-manager/services/virtual-folders-state.js';
import { THEME_CHOICES } from '../theme-choices.js';
import {
    baseRootSortMode,
    isRootSortModeReversed,
    rootSortModeWithDirection,
} from '../mode-manager/services/root-sort-service.js';
import {
    BACKUP_REMINDER_OPTIONS,
    BACKUP_REMINDER_PREFERENCE,
} from '../backup-reminder-schedule.js';
import { serverBackupReminderDefault } from '../deployment-profile.js';
import { OWN_COPY_COMMAND_LABEL, OWN_COPY_REMINDER_LABEL, OWN_COPY_REMINDER_TOOLTIP } from '../own-copy.js';
import {
    TRIM_REMINDER_DEFAULT,
    TRIM_REMINDER_OPTIONS,
    TRIM_REMINDER_PREFERENCE,
} from '../trim-reminder-schedule.js';
import {
    PASSWORD_AUDIT_REMINDER_DEFAULT,
    PASSWORD_AUDIT_REMINDER_OPTIONS,
    PASSWORD_AUDIT_REMINDER_PREFERENCE,
} from '../password-audit/password-audit-reminder-schedule.js';

// Offered only once a problem report is kept (isCommandAvailable).
export const EXPORT_PROBLEM_REPORTS_ID = 'action.export_problem_reports';

function requireAction(actions, key) {
    if (!actions || typeof actions !== 'object') {
        throw new Error('Endpoint registry requires actions object');
    }
    const fn = actions[key];
    if (typeof fn !== 'function') {
        throw new Error(`Endpoint registry missing action: ${key}`);
    }
    return fn;
}

function readBooleanPreference(preferencesStore, key, defaultValue) {
    if (typeof key !== 'string' || key.length === 0) {
        throw new Error('readBooleanPreference requires key');
    }
    if (typeof defaultValue !== 'boolean') {
        throw new Error('readBooleanPreference requires boolean default');
    }
    const raw = preferencesStore.getRaw(key);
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

function visibilityLabel(preferencesStore, key, defaultValue, subject) {
    if (typeof subject !== 'string' || subject.length === 0) {
        throw new Error('visibilityLabel requires subject');
    }
    const isVisible = readBooleanPreference(preferencesStore, key, defaultValue);
    return `${isVisible ? 'Hide' : 'Show'} ${subject}`;
}

// Commands with a key of their own show it at the right of their row (rule 4): the
// key alone, or with Cmd (Ctrl).
export const COMMAND_SHORTCUTS = Object.freeze({
    'action.find_in_list': Object.freeze({ mod: true, alt: false, shift: false, key: 'F' }),
    'action.open_keyboard_shortcuts_help': Object.freeze({ mod: false, alt: false, shift: false, key: '?' }),
});

// A palette entry's icon, drawn from the right-click menu's icons (context-menu-service.js) so
// it matches them: Report a Problem… has a warning (the maintainer, 2026-11-12).
export const COMMAND_ICONS = Object.freeze({
    'action.report_problem': 'warning',
});

const PASSWORD_COMMANDS_WITHOUT_ONE = new Set(['form.add_password']);
// Backing up to a folder and restoring from one: not on the hosted service (deployment-profile.js).
const FOLDER_BACKUP_COMMANDS = new Set(['action.create_backup', 'pref.backup_reminder', 'form.restore_backup']);
// Its place there: the vault's own copy, downloaded through the browser, and the reminder to keep one (own-copy.js).
const OWN_COPY_COMMANDS = new Set(['action.download_own_copy', 'pref.own_copy_reminder']);
// The server's own controls: the operator's on the hosted service (deployment-profile.js). A
// container there runs one vault, so opening, creating, renaming and deleting vaults are too.
const SERVERS_OWN_COMMANDS = new Set([
    'form.manage_namespace_ports', 'form.memory_usage',
    'form.open_namespace', 'form.create_namespace', 'form.rename_current_namespace', 'form.delete_current_namespace',
]);
// What the vault holds against its plan's limits: only where it has limits, on the hosted service.
const STORAGE_ID = 'form.storage';
const REMOVE_PASSWORD_ID = 'form.remove_password';
const PASSWORD_COMMANDS_WITH_ONE = new Set(['form.change_password', REMOVE_PASSWORD_ID]);

// The commands that say themselves why they cannot open now (an error dialog: "A password is
// already set…"), so the AI hears that reason. Any other command the palette does not offer in
// this view is not opened for the AI either (2026-12-05: Storage… on a vault with no limits asked
// the server for them and failed).
export function explainsWhyNotOffered(commandId) {
    return [PASSWORD_COMMANDS_WITHOUT_ONE.has(commandId), PASSWORD_COMMANDS_WITH_ONE.has(commandId)].includes(true);
}
// What changes the notes or their files: left out of a read-only vault's menu (a lapsed hosted
// account's; the server refuses each one itself, vault_access.py). Open Reminders and Edit Tag
// Relationships… stay: they open for reading there (the maintainer, 2026-12-03), without the
// controls that change anything (reminder-modal.js, ontology-modal.js).
const CHANGING_COMMANDS = new Set([
    'form.import_wizard', 'action.attach_file_to_current_note', 'action.link_to', 'action.embed',
    'action.insert_latex', 'action.insert_csv', 'action.insert_mermaid', 'action.insert_password',
    'action.add_excalidraw_diagram', 'action.trim_unused_files', 'pref.trim_reminder',
    'action.prioritize_tag_front', 'action.prioritize_tag_back',
    'action.alphabetize_root_notes_asc', 'action.alphabetize_root_notes_desc',
    'action.reset_updated_at_to_created_at', 'action.tag_notes_in_view', 'action.replace_text',
    'action.delete_notes_in_view',
    'action.remove_all_tag_suggestions_current_context', 'form.proposals',
    // The vault's zone decides tags its rules give: a read-only vault keeps the one it has.
    'action.vault_time_zone',
]);
const ROOT_REORDER_COMMANDS = new Set([
    'action.prioritize_tag_front',
    'action.prioritize_tag_back',
    'action.alphabetize_root_notes_asc',
    'action.alphabetize_root_notes_desc',
]);

/**
 * Whether a command can apply now; one that cannot is left out of the palette (rule 5).
 * `state` is { hasPassword, isRootReorderLocked, hasFileFilter, hasProblemReports, hasFolderBackups, hasServersOwnControls, canRemovePassword,
 * hasStorageLimits, takesChanges } (a sorted tab orders its root notes itself; the File size order needs a Files filter on; Export
 * Problem Reports… needs a kept report; the hosted service has no folder backups, and a vault there
 * keeps its password).
 */
export function isCommandAvailable(commandId, state) {
    if (typeof commandId !== 'string' || commandId === '') {
        throw new Error('isCommandAvailable requires a command id');
    }
    if (typeof state.hasPassword !== 'boolean' || typeof state.isRootReorderLocked !== 'boolean'
        || typeof state.hasFileFilter !== 'boolean' || typeof state.hasProblemReports !== 'boolean'
        || typeof state.hasFolderBackups !== 'boolean' || typeof state.hasServersOwnControls !== 'boolean'
        || typeof state.canRemovePassword !== 'boolean' || typeof state.hasStorageLimits !== 'boolean'
        || typeof state.takesChanges !== 'boolean') {
        throw new Error('isCommandAvailable requires boolean hasPassword, isRootReorderLocked, hasFileFilter, hasProblemReports, hasFolderBackups, hasServersOwnControls, canRemovePassword, hasStorageLimits and takesChanges');
    }
    if (CHANGING_COMMANDS.has(commandId) && !state.takesChanges) {
        return false;
    }
    if (FOLDER_BACKUP_COMMANDS.has(commandId)) {
        return state.hasFolderBackups;
    }
    if (OWN_COPY_COMMANDS.has(commandId)) {
        return !state.hasFolderBackups;
    }
    if (SERVERS_OWN_COMMANDS.has(commandId)) {
        return state.hasServersOwnControls;
    }
    if (commandId === EXPORT_PROBLEM_REPORTS_ID) {
        return state.hasProblemReports;
    }
    if (PASSWORD_COMMANDS_WITHOUT_ONE.has(commandId)) {
        return !state.hasPassword;
    }
    if (commandId === STORAGE_ID) {
        return state.hasStorageLimits;
    }
    if (commandId === REMOVE_PASSWORD_ID && !state.canRemovePassword) {
        return false;
    }
    if (PASSWORD_COMMANDS_WITH_ONE.has(commandId)) {
        return state.hasPassword;
    }
    if (ROOT_REORDER_COMMANDS.has(commandId)) {
        return !state.isRootReorderLocked;
    }
    if (commandId === 'view.sort_mode.file_size') {
        return state.hasFileFilter;
    }
    return true;
}

export function buildCommandPaletteEndpoints(deps) {
    if (!deps || typeof deps !== 'object') {
        throw new Error('buildCommandPaletteEndpoints requires deps object');
    }

    const preferencesStore = deps.preferencesStore;
    if (!preferencesStore || typeof preferencesStore.getRaw !== 'function') {
        throw new Error('buildCommandPaletteEndpoints requires preferencesStore');
    }

    const actions = deps.actions;
    const applyPreference = requireAction(actions, 'applyPreference');
    const openAddPassword = requireAction(actions, 'openAddPassword');
    const openChangePassword = requireAction(actions, 'openChangePassword');
    const openRemovePassword = requireAction(actions, 'openRemovePassword');
    const openSessionTimeoutSettings = requireAction(actions, 'openSessionTimeoutSettings');
    const createBackup = requireAction(actions, 'createBackup');
    const downloadOwnCopy = requireAction(actions, 'downloadOwnCopy');
    const openBackupRestore = requireAction(actions, 'openBackupRestore');
    const logout = requireAction(actions, 'logout');
    const openRandomPasswordGenerator = requireAction(actions, 'openRandomPasswordGenerator');
    const openPasswordAudit = requireAction(actions, 'openPasswordAudit');
    const collapseAll = requireAction(actions, 'collapseAll');
    const expandAll = requireAction(actions, 'expandAll');
    const fullyCollapseAll = requireAction(actions, 'fullyCollapseAll');
    const fullyExpandAll = requireAction(actions, 'fullyExpandAll');
    const resetViewFilters = requireAction(actions, 'resetViewFilters');
    const resetAllPreferences = requireAction(actions, 'resetAllPreferences');
    const openSearchSuggestionStatistics = requireAction(actions, 'openSearchSuggestionStatistics');
    const openOntologyEditor = requireAction(actions, 'openOntologyEditor');
    const openFindBar = requireAction(actions, 'openFindBar');
    const openKeyboardShortcutsHelp = requireAction(actions, 'openKeyboardShortcutsHelp');
    const attachFileToCurrentNote = requireAction(actions, 'attachFileToCurrentNote');
    const addExcalidrawDiagram = requireAction(actions, 'addExcalidrawDiagram');
    const insertFormat = requireAction(actions, 'insertFormat');
    const linkTo = requireAction(actions, 'linkTo');
    const embed = requireAction(actions, 'embed');
    const trimUnusedFiles = requireAction(actions, 'trimUnusedFiles');
    const retryFailedLinkTitles = requireAction(actions, 'retryFailedLinkTitles');
    const exportCurrentViewAsHtml = requireAction(actions, 'exportCurrentViewAsHtml');
    const exportCurrentViewAsMarkdown = requireAction(actions, 'exportCurrentViewAsMarkdown');
    const reportProblem = requireAction(actions, 'reportProblem');
    const openVaultTimeZone = requireAction(actions, 'openVaultTimeZone');
    const exportProblemReports = requireAction(actions, 'exportProblemReports');
    const printView = requireAction(actions, 'printView');
    const openOpenNamespace = requireAction(actions, 'openOpenNamespace');
    const openCreateNamespace = requireAction(actions, 'openCreateNamespace');
    const openManageNamespacePorts = requireAction(actions, 'openManageNamespacePorts');
    const openRenameCurrentNamespace = requireAction(actions, 'openRenameCurrentNamespace');
    const openDeleteCurrentNamespace = requireAction(actions, 'openDeleteCurrentNamespace');
    const prioritizeTagToFront = requireAction(actions, 'prioritizeTagToFront');
    const prioritizeTagToBack = requireAction(actions, 'prioritizeTagToBack');
    const alphabetizeRootNotesAsc = requireAction(actions, 'alphabetizeRootNotesAsc');
    const alphabetizeRootNotesDesc = requireAction(actions, 'alphabetizeRootNotesDesc');
    const resetUpdatedAtToCreatedAt = requireAction(actions, 'resetUpdatedAtToCreatedAt');
    const deleteNotesInView = requireAction(actions, 'deleteNotesInView');
    const tagNotesInView = requireAction(actions, 'tagNotesInView');
    const replaceText = requireAction(actions, 'replaceText');
    const openReminders = requireAction(actions, 'openReminders');

    const openVersionInfo = requireAction(actions, 'openVersionInfo');
    const openImportWizard = requireAction(actions, 'openImportWizard');
    const toggleVirtualFolders = requireAction(actions, 'toggleVirtualFolders');
    const openMemoryUsage = requireAction(actions, 'openMemoryUsage');
    const openStorage = requireAction(actions, 'openStorage');
    const openRecentMessages = requireAction(actions, 'openRecentMessages');
    const openNoteLayoutAppearance = requireAction(actions, 'openNoteLayoutAppearance');
    const openVisualCues = requireAction(actions, 'openVisualCues');
    const openDictationSettings = requireAction(actions, 'openDictationSettings');
    const getSortMode = requireAction(actions, 'getSortMode');
    const setSortMode = requireAction(actions, 'setSortMode');
    const getIsUntaggedView = requireAction(actions, 'getIsUntaggedView');
    const setIsUntaggedView = requireAction(actions, 'setIsUntaggedView');
    const getDateRangeKind = requireAction(actions, 'getDateRangeKind');
    const getDateRangeField = requireAction(actions, 'getDateRangeField');
    const setDateRangePreset = requireAction(actions, 'setDateRangePreset');
    const setDateRangeField = requireAction(actions, 'setDateRangeField');
    const openCustomDateRange = requireAction(actions, 'openCustomDateRange');
    const getFileFilterKind = requireAction(actions, 'getFileFilterKind');
    const setFileFilter = requireAction(actions, 'setFileFilter');
    const openAiAgentSettings = requireAction(actions, 'openAiAgentSettings');
    const openCloudPrivacySettings = requireAction(actions, 'openCloudPrivacySettings');
    const openProposalManager = requireAction(actions, 'openProposalManager');
    const removeAllTagSuggestionsFromCurrentContext = requireAction(
        actions,
        'removeAllTagSuggestionsFromCurrentContext',
    );

    const defaults = {
        showSearchResultsCount: true,
        showAiChat: false,
        showAiDeveloperTools: false,
        animatedTransitions: true,
        editPreviews: true,
        theme: 'system',
        statsStyle: 'strip',
    };
    // An order and its direction are chosen apart: picking an order keeps Reverse Order.
    const sortModeActionValue = (sortMode) => (baseRootSortMode(getSortMode()) === sortMode ? 'Current' : '↵');
    const setSortOrderKeepingDirection = (sortMode) => setSortMode(
        rootSortModeWithDirection(sortMode, isRootSortModeReversed(getSortMode())),
    );

    return [
        {
            id: 'pref.show_search_results_count',
            kind: 'boolean',
            get label() {
                return visibilityLabel(
                    preferencesStore,
                    'pref.show_search_results_count',
                    defaults.showSearchResultsCount,
                    'Search Result Count',
                );
            },
            persistenceKey: 'pref.show_search_results_count',
            defaultValue: defaults.showSearchResultsCount,
            apply: (next) => applyPreference('pref.show_search_results_count', next),
        },
        {
            id: 'pref.ai.show_developer_tools',
            kind: 'boolean',
            get label() {
                return visibilityLabel(preferencesStore, 'pref.ai.show_developer_tools', defaults.showAiDeveloperTools, 'AI Developer Tools');
            },
            persistenceKey: 'pref.ai.show_developer_tools',
            defaultValue: defaults.showAiDeveloperTools,
            apply: (next) => applyPreference('pref.ai.show_developer_tools', next),
        },
        {
            id: 'pref.show_ai_chat',
            kind: 'boolean',
            get label() {
                return visibilityLabel(preferencesStore, 'pref.show_ai_chat', defaults.showAiChat, 'AI Chat');
            },
            persistenceKey: 'pref.show_ai_chat',
            defaultValue: defaults.showAiChat,
            apply: (next) => applyPreference('pref.show_ai_chat', next),
        },
        {
            id: 'pref.animated_transitions',
            kind: 'boolean',
            get label() {
                return visibilityLabel(
                    preferencesStore,
                    'pref.animated_transitions',
                    defaults.animatedTransitions,
                    'Animated Transitions',
                );
            },
            persistenceKey: 'pref.animated_transitions',
            defaultValue: defaults.animatedTransitions,
            apply: (next) => applyPreference('pref.animated_transitions', next),
        },
        {
            id: 'pref.edit_previews',
            kind: 'boolean',
            get label() {
                return visibilityLabel(preferencesStore, 'pref.edit_previews', defaults.editPreviews, 'Previews While Editing');
            },
            persistenceKey: 'pref.edit_previews',
            defaultValue: defaults.editPreviews,
            apply: (next) => applyPreference('pref.edit_previews', next),
        },
        {
            id: 'view.sort_mode.normal',
            kind: 'action',
            label: 'Sort Order: Normal',
            getValue: () => sortModeActionValue('normal'),
            closeOnExecute: true,
            execute: async () => setSortOrderKeepingDirection('normal'),
        },
        {
            id: 'view.sort_mode.created',
            kind: 'action',
            label: 'Sort Order: Datetime Created',
            getValue: () => sortModeActionValue('created'),
            closeOnExecute: true,
            execute: async () => setSortOrderKeepingDirection('created'),
        },
        {
            id: 'view.sort_mode.updated',
            kind: 'action',
            label: 'Sort Order: Datetime Last Updated',
            getValue: () => sortModeActionValue('updated'),
            closeOnExecute: true,
            execute: async () => setSortOrderKeepingDirection('updated'),
        },
        {
            id: 'view.sort_mode.alphabetical',
            kind: 'action',
            label: 'Sort Order: Alphabetical',
            getValue: () => sortModeActionValue('alphabetical'),
            closeOnExecute: true,
            execute: async () => setSortOrderKeepingDirection('alphabetical'),
        },
        {
            id: 'view.sort_mode.content_volume',
            kind: 'action',
            label: 'Sort Order: Content Volume',
            getValue: () => sortModeActionValue('content-volume'),
            closeOnExecute: true,
            execute: async () => setSortOrderKeepingDirection('content-volume'),
        },
        {
            id: 'view.sort_mode.file_size',
            kind: 'action',
            label: 'Sort Order: File Size',
            getValue: () => sortModeActionValue('file-size'),
            closeOnExecute: true,
            execute: async () => setSortOrderKeepingDirection('file-size'),
        },
        {
            id: 'view.sort_mode.reverse',
            kind: 'action',
            label: 'Sort Order: Reverse',
            getValue: () => (isRootSortModeReversed(getSortMode()) ? 'On' : 'Off'),
            closeOnExecute: true,
            execute: async () => setSortMode(rootSortModeWithDirection(
                getSortMode(),
                !isRootSortModeReversed(getSortMode()),
            )),
        },
        {
            id: 'view.all_notes',
            kind: 'action',
            label: 'View: All Notes',
            getValue: () => (getIsUntaggedView() ? '↵' : 'Current'),
            closeOnExecute: true,
            execute: async () => setIsUntaggedView(false),
        },
        {
            id: 'view.untagged_notes',
            kind: 'action',
            label: 'View: Untagged Notes',
            getValue: () => (getIsUntaggedView() ? 'Current' : '↵'),
            closeOnExecute: true,
            execute: async () => setIsUntaggedView(true),
        },
        // Date range (date-range-filter-service.js): which date, then its range.
        ...[['updated', 'Last Updated'], ['created', 'Created']].map(([field, label]) => ({
            id: `view.date_range.field.${field}`,
            kind: 'action',
            label: `Date Range: ${label}`,
            getValue: () => (getDateRangeField() === field ? 'Current' : '↵'),
            closeOnExecute: true,
            execute: async () => setDateRangeField(field),
        })),
        ...[
            ['none', 'none', 'Any Date'],
            ['today', 'today', 'Today'],
            ['last_7_days', 'last-7-days', 'Last 7 Days'],
            ['last_30_days', 'last-30-days', 'Last 30 Days'],
            ['this_year', 'this-year', 'This Year'],
        ].map(([idPart, rangeKind, label]) => ({
            id: `view.date_range.${idPart}`,
            kind: 'action',
            label: `Date Range: ${label}`,
            getValue: () => (getDateRangeKind() === rangeKind ? 'Current' : '↵'),
            closeOnExecute: true,
            execute: async () => setDateRangePreset(rangeKind),
        })),
        {
            id: 'view.date_range.custom',
            kind: 'action',
            label: 'Date Range: Custom Range…',
            getValue: () => (getDateRangeKind() === 'custom' ? 'Current' : '↵'),
            closeOnExecute: true,
            execute: async () => openCustomDateRange(),
        },
        ...[
            ['none', 'All Notes'],
            ['any', 'Any File'],
            ['image', 'Images'],
            ['pdf', 'PDFs'],
            ['markdown', 'Markdown Files'],
        ].map(([kind, label]) => ({
            id: `view.files.${kind}`,
            kind: 'action',
            label: `Notes with Files: ${label}`,
            getValue: () => (getFileFilterKind() === kind ? 'Current' : '↵'),
            closeOnExecute: true,
            execute: async () => setFileFilter(kind),
        })),
        // Notes with Links: kinds of the same filter (file-filter-kinds.js); All Notes ends them too.
        ...[
            ['links', 'Containing Links'],
            ['linked', 'Linked from Other Notes'],
            ['broken-links', 'With Broken Links'],
        ].map(([kind, label]) => ({
            id: `view.links.${kind}`,
            kind: 'action',
            label: `Notes with Links: ${label}`,
            getValue: () => (getFileFilterKind() === kind ? 'Current' : '↵'),
            closeOnExecute: true,
            execute: async () => setFileFilter(kind),
        })),
        {
            id: 'pref.theme',
            kind: 'select',
            label: 'Theme',
            persistenceKey: 'pref.theme',
            defaultValue: defaults.theme,
            options: THEME_CHOICES.map(([value, label]) => ({ value, label })),
            apply: (next) => applyPreference('pref.theme', next),
        },
        {
            // How @stats and @sum=… totals look (app/services/subtree_stats.py; main.css).
            id: 'pref.stats_style',
            kind: 'select',
            label: 'Stats Style',
            persistenceKey: 'pref.stats_style',
            defaultValue: defaults.statsStyle,
            options: [
                { value: 'strip', label: 'Strip' },
                { value: 'tiles', label: 'Tiles' },
                { value: 'ledger', label: 'Ledger' },
            ],
            apply: (next) => applyPreference('pref.stats_style', next),
        },
        {
            id: 'form.search_suggestion_statistics',
            kind: 'form',
            label: 'Search Suggestion Stats & Settings…',
            execute: async () => openSearchSuggestionStatistics(),
        },
        {
            id: 'form.ai_agent_settings',
            kind: 'form',
            label: 'AI Agent Settings…',
            execute: async () => openAiAgentSettings('keys'),
        },
        {
            id: 'form.cloud_ai_privacy',
            kind: 'form',
            label: 'Cloud AI Privacy…',
            execute: async () => openCloudPrivacySettings(),
        },
        {
            id: 'form.proposals', kind: 'form', label: 'Accept or Reject AI-Proposed Tags…',
            execute: async () => openProposalManager(),
        },
        {
            id: 'action.remove_all_tag_suggestions_current_context',
            kind: 'action',
            label: 'Reject All AI-Proposed Tags (Current Context)…',
            closeOnExecute: true,
            execute: async () => removeAllTagSuggestionsFromCurrentContext(),
        },
        {
            id: 'action.fully_expand_all',
            kind: 'action',
            label: 'Fully Expand All Notes (Current View)',
            closeOnExecute: true,
            execute: async () => fullyExpandAll(),
        },
        {
            id: 'action.fully_collapse_all',
            kind: 'action',
            label: 'Fully Collapse All Notes (Current View)',
            closeOnExecute: true,
            execute: async () => fullyCollapseAll(),
        },
        {
            id: 'action.expand_all',
            kind: 'action',
            label: 'Expand All Root Notes (Current View)',
            closeOnExecute: true,
            execute: async () => expandAll(),
        },
        {
            id: 'action.collapse_all',
            kind: 'action',
            label: 'Collapse All Root Notes (Current View)',
            closeOnExecute: true,
            execute: async () => collapseAll(),
        },
        {
            id: 'action.reset_view_filters',
            kind: 'action',
            label: 'Reset Current View Filters',
            closeOnExecute: true,
            execute: async () => resetViewFilters(),
        },
        {
            id: 'action.reset_all_preferences',
            kind: 'action',
            label: 'Reset All Preferences',
            execute: async () => resetAllPreferences(),
        },
        {
            id: 'form.add_password',
            kind: 'form',
            label: 'Add Password…',
            execute: async () => openAddPassword(),
        },
        {
            id: 'form.change_password',
            kind: 'form',
            label: 'Change Password…',
            execute: async () => openChangePassword(),
        },
        {
            id: 'form.remove_password',
            kind: 'form',
            label: 'Remove Password…',
            execute: async () => openRemovePassword(),
        },
        {
            id: 'form.session_timeout',
            kind: 'form',
            label: 'Session Idle Timeout…',
            execute: async () => openSessionTimeoutSettings(),
        },
        {
            id: 'form.reminders',
            kind: 'form',
            label: 'Open Reminders',
            execute: async () => openReminders({ search: '' }),
        },

        {
            id: 'form.version_info',
            kind: 'form',
            label: 'Version Info',
            execute: async () => openVersionInfo(),
        },
        {
            id: 'form.memory_usage',
            kind: 'form',
            label: 'Memory Usage',
            execute: async () => openMemoryUsage(),
        },
        {
            id: STORAGE_ID,
            kind: 'form',
            label: 'Storage…',
            execute: async () => openStorage(),
        },
        {
            id: 'form.recent_messages',
            kind: 'form',
            label: 'Recent Messages',
            execute: async () => openRecentMessages(),
        },
        {
            id: 'form.note_layout_appearance',
            kind: 'form',
            label: 'Note Layout & Appearance…',
            execute: async () => openNoteLayoutAppearance(),
        },
        {
            id: 'form.visual_cues',
            kind: 'form',
            label: 'Visual Cues…',
            execute: async () => openVisualCues(),
        },
        {
            id: 'form.dictation_settings',
            kind: 'form',
            label: 'Dictation Settings…',
            execute: async () => openDictationSettings(),
        },
        {
            id: 'form.open_namespace',
            kind: 'form',
            label: 'Open/Switch Vault…',
            execute: async () => openOpenNamespace(),
        },
        {
            id: 'form.import_wizard',
            kind: 'form',
            label: 'Import…',
            execute: async () => openImportWizard(),
        },
        {
            // Virtual folders, an experiment (docs/design/virtual-folders.md).
            id: 'action.toggle_virtual_folders',
            kind: 'action',
            get label() {
                return `${isVirtualFoldersShown() ? 'Hide' : 'Show'} Virtual Folders`;
            },
            closeOnExecute: true,
            execute: async () => toggleVirtualFolders(),
        },
        {
            id: 'form.create_namespace',
            kind: 'form',
            label: 'Create Vault…',
            execute: async () => openCreateNamespace(),
        },
        {
            id: 'form.manage_namespace_ports',
            kind: 'form',
            label: 'Manage Vault Ports…',
            execute: async () => openManageNamespacePorts(),
        },
        {
            id: 'form.rename_current_namespace',
            kind: 'form',
            label: 'Rename Current Vault…',
            execute: async () => openRenameCurrentNamespace(),
        },
        {
            id: 'form.delete_current_namespace',
            kind: 'form',
            label: 'Delete Vault…',
            execute: async () => openDeleteCurrentNamespace(),
        },
        {
            id: 'action.create_backup',
            kind: 'action',
            label: 'Back Up Now…',
            execute: async () => createBackup(),
        },
        {
            id: 'pref.backup_reminder',
            kind: 'select',
            label: 'Backup Reminder',
            persistenceKey: BACKUP_REMINDER_PREFERENCE,
            // The server supplies it: Weekly, or Off on the hosted service (deployment-profile.js).
            get defaultValue() {
                return serverBackupReminderDefault();
            },
            options: BACKUP_REMINDER_OPTIONS,
            apply: (next) => applyPreference(BACKUP_REMINDER_PREFERENCE, next),
        },
        {
            id: 'action.download_own_copy',
            kind: 'action',
            label: OWN_COPY_COMMAND_LABEL,
            execute: async () => downloadOwnCopy(),
        },
        {
            // The hosted service's Backup Reminder: the same choices and the same saved setting,
            // in the hosted words (own-copy.js).
            id: 'pref.own_copy_reminder',
            kind: 'select',
            label: OWN_COPY_REMINDER_LABEL,
            tooltip: OWN_COPY_REMINDER_TOOLTIP,
            persistenceKey: BACKUP_REMINDER_PREFERENCE,
            get defaultValue() {
                return serverBackupReminderDefault();
            },
            options: BACKUP_REMINDER_OPTIONS,
            apply: (next) => applyPreference(BACKUP_REMINDER_PREFERENCE, next),
        },
        {
            id: 'pref.trim_reminder',
            kind: 'select',
            label: 'Trim Reminder',
            persistenceKey: TRIM_REMINDER_PREFERENCE,
            defaultValue: TRIM_REMINDER_DEFAULT,
            options: TRIM_REMINDER_OPTIONS,
            apply: (next) => applyPreference(TRIM_REMINDER_PREFERENCE, next),
        },
        {
            id: 'pref.password_audit_reminder',
            kind: 'select',
            label: 'Password Audit Reminder',
            persistenceKey: PASSWORD_AUDIT_REMINDER_PREFERENCE,
            defaultValue: PASSWORD_AUDIT_REMINDER_DEFAULT,
            options: PASSWORD_AUDIT_REMINDER_OPTIONS,
            apply: (next) => applyPreference(PASSWORD_AUDIT_REMINDER_PREFERENCE, next),
        },
        {
            id: 'form.restore_backup',
            kind: 'form',
            label: 'Restore from Backup…',
            execute: async () => openBackupRestore(),
        },
        {
            id: 'action.logout',
            kind: 'form',
            label: 'Log Out…',
            execute: async () => logout(),
        },
        {
            id: 'form.random_password_generator',
            kind: 'form',
            label: 'Generate Random Password…',
            execute: async () => openRandomPasswordGenerator(),
        },
        {
            id: 'form.password_audit',
            kind: 'form',
            label: 'Password Audit…',
            execute: async () => openPasswordAudit(),
        },
        {
            id: 'action.find_in_list',
            kind: 'action',
            label: 'Find in List',
            execute: async () => openFindBar(),
        },
        {
            id: 'action.edit_tag_relationships',
            kind: 'action',
            label: 'Edit Tag Relationships…',
            execute: async () => openOntologyEditor(),
        },
        // The zone the vault's tag rules and searches count days in (vault-time-zone-service.js).
        {
            id: 'action.vault_time_zone',
            kind: 'action',
            label: 'Time Zone…',
            execute: async () => openVaultTimeZone(),
        },
        {
            id: 'action.export_html',
            kind: 'action',
            label: 'Export View as HTML…',
            execute: async () => exportCurrentViewAsHtml(),
        },
        {
            id: 'action.export_markdown',
            kind: 'action',
            label: 'Export View as Markdown…',
            execute: async () => exportCurrentViewAsMarkdown(),
        },
        // Problem reports (docs/ready-to-build/error-reports.md): one made on demand, with a
        // sentence about what went wrong, and the kept ones saved as one file.
        {
            id: 'action.report_problem',
            kind: 'action',
            label: 'Report a Problem…',
            execute: async () => reportProblem(),
        },
        {
            id: EXPORT_PROBLEM_REPORTS_ID,
            kind: 'action',
            label: 'Export Problem Reports…',
            execute: async () => exportProblemReports(),
        },
        {
            id: 'action.print_view',
            kind: 'action',
            label: 'Print View…',
            execute: async () => printView(),
        },
        {
            id: 'action.attach_file_to_current_note',
            kind: 'action',
            label: 'Attach File…',
            closeOnExecute: true,
            execute: async () => attachFileToCurrentNote(),
        },
        {
            id: 'action.link_to',
            kind: 'action',
            label: 'Link to…',
            closeOnExecute: true,
            execute: async () => linkTo(),
        },
        {
            id: 'action.embed',
            kind: 'action',
            label: 'Embed…',
            closeOnExecute: true,
            execute: async () => embed(),
        },
        ...['latex', 'csv', 'mermaid', 'password'].map((kind) => ({
            id: `action.insert_${kind}`,
            kind: 'action',
            label: { latex: 'Insert LaTeX', csv: 'Insert CSV', mermaid: 'Insert Mermaid Diagram', password: 'Insert Password' }[kind],
            closeOnExecute: true,
            execute: async () => insertFormat(kind),
        })),
        {
            id: 'action.add_excalidraw_diagram',
            kind: 'action',
            label: 'Add Excalidraw Diagram',
            closeOnExecute: true,
            execute: async () => addExcalidrawDiagram(),
        },
        {
            id: 'action.trim_unused_files',
            kind: 'action',
            label: 'Trim Unused Files…',
            closeOnExecute: true,
            execute: async () => trimUnusedFiles(),
        },
        {
            id: 'action.retry_failed_link_titles',
            kind: 'action',
            label: 'Retry Failed Link Titles…',
            closeOnExecute: true,
            execute: async () => retryFailedLinkTitles(),
        },
        {
            id: 'action.prioritize_tag_front',
            kind: 'action',
            label: 'Prioritize Tag to Front (Global)…',
            closeOnExecute: true,
            execute: async () => prioritizeTagToFront(),
        },
        {
            id: 'action.prioritize_tag_back',
            kind: 'action',
            label: 'Prioritize Tag to Back (Global)…',
            closeOnExecute: true,
            execute: async () => prioritizeTagToBack(),
        },
        {
            id: 'action.alphabetize_root_notes_asc',
            kind: 'action',
            label: 'Alphabetize Root Notes A-Z (Current View)…',
            closeOnExecute: true,
            execute: async () => alphabetizeRootNotesAsc(),
        },
        {
            id: 'action.alphabetize_root_notes_desc',
            kind: 'action',
            label: 'Alphabetize Root Notes Z-A (Current View)…',
            closeOnExecute: true,
            execute: async () => alphabetizeRootNotesDesc(),
        },
        {
            id: 'action.reset_updated_at_to_created_at',
            kind: 'action',
            label: 'Repair: Reset Updated Time to Created Time (Current View)…',
            closeOnExecute: true,
            execute: async () => resetUpdatedAtToCreatedAt(),
        },
        {
            id: 'action.tag_notes_in_view',
            kind: 'action',
            label: 'Add or Remove Tag (Current View)…',
            closeOnExecute: true,
            execute: async () => tagNotesInView(),
        },
        {
            id: 'action.replace_text',
            kind: 'action',
            label: 'Replace Text (Global)…',
            closeOnExecute: true,
            execute: async () => replaceText(),
        },
        {
            id: 'action.delete_notes_in_view',
            kind: 'action',
            label: 'Delete Notes (Current View)…',
            closeOnExecute: true,
            execute: async () => deleteNotesInView(),
        },
        {
            id: 'action.open_keyboard_shortcuts_help',
            kind: 'action',
            label: 'Keyboard Shortcuts',
            execute: async () => openKeyboardShortcutsHelp(),
        },
    ];
}
