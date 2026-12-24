import { MIB } from './byte-sizes.js';
import { MS_PER_SECOND } from './time-units.js';

// Toggle the notes API base here to switch between v1 and v2
const API_BASE = '/api2'; // change to '/api' to switch back to v1
const API_NOTES_BASE = `${API_BASE}/notes`;
const API_AUTH_BASE = `${API_BASE}/auth`;
const API_FILES_BASE = `${API_BASE}/files`;
const API_REMINDERS_BASE = `${API_BASE}/reminders`;
const API_AI_BASE = `${API_BASE}/ai`;
// A visible view checks for changes made in other views every second in a desktop browser and every
// 2 seconds on a phone, sparing its battery and data (the maintainer, 2026-11-15; was 5, then 2).
// Tabs of one browser tell each other at once (views-in-this-browser.js).
const SYNC_POLL_INTERVAL_SECONDS = 1;
const PHONE_SYNC_POLL_INTERVAL_SECONDS = 2;
const LOADING_SPINNER_DELAY_SECONDS = 1;
const SEARCH_DEBOUNCE_MS = 300;
const INITIAL_FADE_DURATION_MS = 150;
const MAX_DATA_IMAGE_MIB = 10;
const EMBED_TARGET_IMAGE_BYTES = 350_000;
const EMBED_MAX_DIMENSION_PX = 1_600;
const MAX_CLIPBOARD_IMAGE_MIB = 30;
const MAX_TABS = 1000;

export const CONFIG = {
    API: {
        NOTES: {
            CREATE: `${API_NOTES_BASE}/new`,
            CREATE_SIBLING: (noteId) => `${API_NOTES_BASE}/new-sibling/${noteId}`,
            CREATE_CHILD: (noteId) => `${API_NOTES_BASE}/new-child/${noteId}`,
            SAVE: (noteId) => `${API_NOTES_BASE}/${noteId}/save`,
            REVISION: (noteId) => `${API_NOTES_BASE}/${noteId}/revision`,
            ADD_SELECTED_TEXT_TAG: (noteId) => `${API_NOTES_BASE}/${noteId}/add-selected-text-tag`,
            ACCEPT_TAG_PROPOSAL: (noteId) => `${API_NOTES_BASE}/${noteId}/tag-proposals/accept`,
            REJECT_TAG_PROPOSAL: (noteId) => `${API_NOTES_BASE}/${noteId}/tag-proposals/reject`,
            ADD_TAG_PROPOSALS: (noteId) => `${API_NOTES_BASE}/${noteId}/tag-proposals/add`,
            EXPORT_SUMMARY: `${API_NOTES_BASE}/export-summary`,
            OPEN_TO_TAG_PROPOSALS: (noteId) => `${API_NOTES_BASE}/${noteId}/tag-proposals/open`,
            RESOLVE_ROBOT_TAG_PROPOSALS: (noteId) => `${API_NOTES_BASE}/${noteId}/tag-proposals/resolve-all`,
            SPLIT: (noteId) => `${API_NOTES_BASE}/${noteId}/split`,
            TOGGLE_TODO: (noteId) => `${API_NOTES_BASE}/${noteId}/toggle-todo`,
            TOGGLE_MARKDOWN_TASK: (noteId) => `${API_NOTES_BASE}/${noteId}/toggle-markdown-task`,
            TOGGLE_MARKDOWN_CALLOUT: (noteId) => `${API_NOTES_BASE}/${noteId}/toggle-markdown-callout`,
            TOGGLE_MARKDOWN_FOLD: (noteId) => `${API_NOTES_BASE}/${noteId}/toggle-markdown-fold`,
            FILE_FILTER_KINDS: `${API_NOTES_BASE}/file-filter-kinds`,
            // Delete Notes (Current View)…: count for the confirmation, then delete.
            DELETE_IN_VIEW_COUNT: `${API_NOTES_BASE}/view/delete-count`,
            DELETE_IN_VIEW: `${API_NOTES_BASE}/view/delete`,
            TAG_IN_VIEW_SUGGESTIONS: `${API_NOTES_BASE}/view/tag-suggestions`,
            TAG_IN_VIEW_COUNT: `${API_NOTES_BASE}/view/tag-count`,
            TAG_IN_VIEW: `${API_NOTES_BASE}/view/tag`,
            REPLACE_TEXT_COUNT: `${API_NOTES_BASE}/replace-text-count`,
            REPLACE_TEXT: `${API_NOTES_BASE}/replace-text`,
            PASSWORD_AUDIT: `${API_NOTES_BASE}/password-audit`,
            PASSWORD_COUNT: `${API_NOTES_BASE}/password-count`,
            PASSWORD_REPLACE: (noteId) => `${API_NOTES_BASE}/${encodeURIComponent(noteId)}/password-replace`,
            UNFORMAT: (noteId) => `${API_NOTES_BASE}/${noteId}/unformat`,
            RESIZE_IMAGE: (noteId) => `${API_NOTES_BASE}/${noteId}/resize-image`,
            CONVERT_FILE_TO_NOTE: (noteId) => `${API_NOTES_BASE}/${noteId}/convert-file-to-note`,
            EDITING_IMAGE_SIZES: (noteId) => `${API_NOTES_BASE}/${noteId}/editing-image-sizes`,
            RUN_SHELL: (noteId) => `${API_NOTES_BASE}/${noteId}/run-shell`,
            RUN_SHELL_STATUS: (noteId, runId) => `${API_NOTES_BASE}/${noteId}/run-shell/${runId}`,
            MOVE: (noteId) => `${API_NOTES_BASE}/${noteId}/move`,
            MOVE_TO_TOP: (noteId) => `${API_NOTES_BASE}/${noteId}/move-to-top`,
            MOVE_TO_BOTTOM: (noteId) => `${API_NOTES_BASE}/${noteId}/move-to-bottom`,
            PRIORITIZE: `${API_NOTES_BASE}/prioritize`,
            ALPHABETIZE_ROOT_NOTES: `${API_NOTES_BASE}/alphabetize-root-notes`,
            RESET_UPDATED_AT_TO_CREATED_AT: `${API_NOTES_BASE}/reset-updated-at-to-created-at`,
            INDENT: (noteId) => `${API_NOTES_BASE}/${noteId}/indent`,
            OUTDENT: (noteId) => `${API_NOTES_BASE}/${noteId}/outdent`,
            TOGGLE_VIEW: (noteId) => `${API_NOTES_BASE}/${noteId}/toggle-view`,
            MOVE_VIEW: (noteId) => `${API_NOTES_BASE}/${noteId}/move-view`,
            MOVE_TO_TOP_VIEW: (noteId) => `${API_NOTES_BASE}/${noteId}/move-to-top-view`,
            MOVE_TO_BOTTOM_VIEW: (noteId) => `${API_NOTES_BASE}/${noteId}/move-to-bottom-view`,
            INDENT_VIEW: (noteId) => `${API_NOTES_BASE}/${noteId}/indent-view`,
            OUTDENT_VIEW: (noteId) => `${API_NOTES_BASE}/${noteId}/outdent-view`,
            DELETE_VIEW: (noteId) => `${API_NOTES_BASE}/${noteId}/delete-view`,
            NEW_TOP_VIEW: `${API_NOTES_BASE}/new-view`,
            NEW_SIBLING_VIEW: (noteId) => `${API_NOTES_BASE}/${noteId}/new-sibling-view`,
            NEW_CHILD_VIEW: (noteId) => `${API_NOTES_BASE}/${noteId}/new-child-view`,
            COLLAPSE: (noteId) => `${API_NOTES_BASE}/${noteId}/collapse`,
            EXPAND: (noteId) => `${API_NOTES_BASE}/${noteId}/expand`,
            SET_COLLAPSED_BULK: `${API_NOTES_BASE}/set-collapsed-bulk`,
            SET_COLLAPSED_IN_CONTEXT: `${API_NOTES_BASE}/set-collapsed-in-context`,
            SET_COLLAPSED_SUBTREE: (noteId) => `${API_NOTES_BASE}/${noteId}/set-collapsed-subtree`,
            DELETE: (noteId) => `${API_NOTES_BASE}/${noteId}`,
            COPY: (noteId) => `${API_NOTES_BASE}/${noteId}/copy`,
            FULLSCREEN: (noteId) => `${API_NOTES_BASE}/${noteId}/fullscreen`,
            FLOATING: (noteId) => `${API_NOTES_BASE}/${encodeURIComponent(noteId)}/floating`,
            PREVIEW: (noteId) => `${API_NOTES_BASE}/${encodeURIComponent(noteId)}/preview`,
            EXPORT_HTML: `${API_NOTES_BASE}/export-html`,
            EXPORT_MARKDOWN: `${API_NOTES_BASE}/export-markdown`,
            EXPORT_MARKDOWN_FACTS: `${API_NOTES_BASE}/export-markdown-facts`,
            EXPORT_MARKDOWN_PREVIEW: `${API_NOTES_BASE}/export-markdown-preview`,
            PASTE_SIBLING: (targetNoteId) => `${API_NOTES_BASE}/paste-sibling/${targetNoteId}`,
            PASTE_CHILD: (targetNoteId) => `${API_NOTES_BASE}/paste-child/${targetNoteId}`,
            PASTE_CHECK_TOP: `${API_NOTES_BASE}/paste-check-top`,
            UNDO: `${API_NOTES_BASE}/undo`,
            REDO: `${API_NOTES_BASE}/redo`,
            VIEW: `${API_NOTES_BASE}/view`,
            FIND: `${API_NOTES_BASE}/find`,
            FIND_FILE_SNIPPET: `${API_NOTES_BASE}/find/file-snippet`,
            TAB_STATE: `${API_NOTES_BASE}/tab-state`,
            TAB_STATE_NEW_TAB: `${API_NOTES_BASE}/tab-state/new-tab`,
            SEARCH_CONTEXT_FOR_SEARCH: `${API_NOTES_BASE}/tab-state/search-context-for-search`,
            TAB_STATE_DELETE_TAB: `${API_NOTES_BASE}/tab-state/delete-tab`,
            TAB_STATE_SORT_MODE: `${API_NOTES_BASE}/tab-state/sort-mode`,
            TAB_STATE_DATE_FILTER: `${API_NOTES_BASE}/tab-state/date-filter`,
            TAB_STATE_FILE_FILTER: `${API_NOTES_BASE}/tab-state/file-filter`,
            TAB_STATE_UNTAGGED_VIEW: `${API_NOTES_BASE}/tab-state/untagged-view`,
            TAB_STATE_SEARCH: `${API_NOTES_BASE}/tab-state/search`,
            TAB_STATE_SHOWN: `${API_NOTES_BASE}/tab-state/shown`,
            TAB_STATE_MOVE: `${API_NOTES_BASE}/tab-state/move`,
            TAB_STATE_SCROLL: `${API_NOTES_BASE}/tab-state/scroll`,
            TAB_STATE_REFERENCE_PAGE: `${API_NOTES_BASE}/tab-state/reference-page`,
            // Multi-view editing step 4: a search box left, a root taken over from another view.
            TAB_STATE_SEARCH_LOCK_RELEASE: `${API_NOTES_BASE}/tab-state/search-lock/release`,
            RELEASE_EDITING: `${API_NOTES_BASE}/edit-lock/release`,
            TAKE_OVER_EDITING: `${API_NOTES_BASE}/edit-lock/take-over`,
            TAG_INTERACTIONS: `${API_NOTES_BASE}/tag-interactions`,
            MEMORY_USAGE: `${API_NOTES_BASE}/memory-usage`,
            MEMORY_BREAKDOWN: `${API_NOTES_BASE}/memory-usage/breakdown`,
            SEARCH_SUGGESTION_INTERACTION: `${API_NOTES_BASE}/tag-interactions/search-suggestion`,
            TAB_SEARCH_INTERACTION: `${API_NOTES_BASE}/tag-interactions/tab-selection`,
            SEARCH_SUGGESTIONS: `${API_NOTES_BASE}/search-suggestions`,
            PRIORITIZE_TAG_SUGGESTIONS: `${API_NOTES_BASE}/prioritize-tag-suggestions`,
            TAG_SUGGESTIONS: `${API_NOTES_BASE}/tag-suggestions`,
            REFERENCE_SUGGESTIONS: `${API_NOTES_BASE}/reference-suggestions`,
            REFERENCE_LINES: `${API_NOTES_BASE}/reference-lines`,
            TAG_DETAILS: `${API_NOTES_BASE}/tag-details`,
            EDIT_PREVIEW: `${API_NOTES_BASE}/edit-preview`,
            FORMAT_PREVIEW: `${API_NOTES_BASE}/format-preview`,
            SEARCH_TAG_DETAILS: `${API_NOTES_BASE}/search-tag-details`,
            DICTATION_PASTE: `${API_NOTES_BASE}/dictation-paste`,
            BACKLINKS: (noteId) => `${API_NOTES_BASE}/${noteId}/backlinks`,
            OUTSIDE_REFERRERS: (noteId) => `${API_NOTES_BASE}/${noteId}/outside-referrers`,
            LINK_TITLE_RETRY: `${API_NOTES_BASE}/link-titles/retry`,
            LINK_TITLE_RETRY_STOP: `${API_NOTES_BASE}/link-titles/retry/stop`,
        },
        AUTH: {
            APP_UPDATE: `${API_AUTH_BASE}/app-update`,
            SERVER_CODE: `${API_AUTH_BASE}/app-update/server-code`,
            STATUS: `${API_AUTH_BASE}/status`,
            LOGIN: `${API_AUTH_BASE}/login`,
            // The vault's public key settings, for a page that derives its key (vault-key.js).
            KEY_SETTINGS: `${API_AUTH_BASE}/key-settings`,
            LOGIN_NAMESPACES: {
                LIST: `${API_AUTH_BASE}/login-namespaces`,
                OPEN: `${API_AUTH_BASE}/login-namespaces/open`,
            },
            LOGOUT: `${API_AUTH_BASE}/logout`,
            SESSION: `${API_AUTH_BASE}/session`,
            SESSIONS: `${API_AUTH_BASE}/sessions`,
            HYDRATE: `${API_AUTH_BASE}/hydrate`,
            HYDRATION_STATUS: `${API_AUTH_BASE}/hydration-status`,
            WORKSPACE_READY: `${API_AUTH_BASE}/workspace-ready`,
            CLIENT_STATE: `${API_AUTH_BASE}/client-state`,
            CLIENT_PREFERENCES: `${API_AUTH_BASE}/client-state/preferences`,
            COMMAND_PALETTE_USAGE: `${API_AUTH_BASE}/client-state/command-palette-usage`,
            BACKUP: {
                CREATE: `${API_AUTH_BASE}/backup/create`,
                RESTORE: `${API_AUTH_BASE}/backup/restore`,
            },
            NAMESPACES: {
                LIST: `${API_AUTH_BASE}/namespaces`,
                OPEN: `${API_AUTH_BASE}/namespaces/open`,
                SAVE_PORTS: `${API_AUTH_BASE}/namespaces/ports`,
                RENAME_CURRENT: `${API_AUTH_BASE}/namespaces/rename-current`,
                RENAME_JOB_STATUS: (jobId) => `${API_AUTH_BASE}/namespaces/rename-jobs/${jobId}`,
                DELETE: `${API_AUTH_BASE}/namespaces/delete`,
                DELETE_PREFLIGHT: `${API_AUTH_BASE}/namespaces/delete/preflight`,
                DELETE_CURRENT: `${API_AUTH_BASE}/namespaces/delete-current`,
                DELETE_JOB_STATUS: (jobId) => `${API_AUTH_BASE}/namespaces/delete-jobs/${jobId}`,
            },
            SETTINGS: {
                PASSWORD: {
                    CREATE: `${API_AUTH_BASE}/settings/password/create`,
                    CHANGE: `${API_AUTH_BASE}/settings/password/change`,
                    REMOVE: `${API_AUTH_BASE}/settings/password/remove`
                },
                SESSION_TIMEOUT: `${API_AUTH_BASE}/settings/session-timeout`,
            }
        },
        // What a hosted vault holds against its limits (app/api/routes/storage.py).
        STORAGE: `${API_BASE}/storage`,
        // A hosted vault's own copy, downloaded through the browser (app/api/routes/own_copy.py).
        OWN_COPY: {
            TIMES: `${API_BASE}/own-copy/times`,
            TICKET: `${API_BASE}/own-copy/ticket`,
            DOWNLOAD: `${API_BASE}/own-copy/download`,
        },
        BACKUP: {
            SETTINGS: `${API_BASE}/backup/settings`,
            RUN: `${API_BASE}/backup/run`,
            PLAINTEXT_CHECK: `${API_BASE}/backup/plaintext-check`,
            LIST: `${API_BASE}/backup/list`,
            TIMES: `${API_BASE}/backup/times`,
            RESTORE: `${API_BASE}/backup/restore`,
            RESTORE_PREFLIGHT: `${API_BASE}/backup/restore/preflight`,
            RESTORE_IMPORT: `${API_BASE}/backup/restore/import`,
            FOLDER_PICK: `${API_BASE}/backup/folder/pick`,
            RESTORE_FILE_PICK: `${API_BASE}/backup/restore/file/pick`,
        },
        // The Obsidian import's developer version (PLAN.md): development only.
        IMPORT: {
            FOLDER: `${API_BASE}/import/folder`,
            PREVIEW: `${API_BASE}/import/preview`,
            PICK_FOLDER: `${API_BASE}/import/pick-folder`,
            PREFIX_FOLDER: `${API_BASE}/import/prefix-folder`,
            SCAN: `${API_BASE}/import/scan`,
            // A folder dropped on the page (desktop-drops-into-folders.md §4).
            SCAN_LISTING: `${API_BASE}/import/scan-listing`,
            // The server's work beside the requests, with how far it got (background_work.py).
            BACKGROUND_WORK: `${API_BASE}/background-work`,
            UPLOADS: `${API_BASE}/import/uploads`,
            UPLOAD_FILE: (uploadId) => `${API_BASE}/import/uploads/${encodeURIComponent(uploadId)}/file`,
            DISCARD_UPLOAD: (uploadId) => `${API_BASE}/import/uploads/${encodeURIComponent(uploadId)}/discard`,
            UPLOAD_COUNTS: (uploadId) => `${API_BASE}/import/uploads/${encodeURIComponent(uploadId)}/counts`,
            IMAGES: `${API_BASE}/import/images`,
            BOOKMARKS_PREVIEW: `${API_BASE}/import/bookmarks/preview`,
            BOOKMARKS: `${API_BASE}/import/bookmarks`,
            // A MetaList export (docs/design/metalist-html-exchange.md §2).
            METALIST_PREVIEW: `${API_BASE}/import/metalist/preview`,
            METALIST_NAMING: `${API_BASE}/import/metalist/naming`,
            METALIST: `${API_BASE}/import/metalist`,
        },
        // Virtual folders, an experiment (app/api/routes/virtual_folders.py).
        // Problem reports (app/api/routes/problem_reports.py; docs/ready-to-build/error-reports.md).
        PROBLEM_REPORTS: {
            MAKE: `${API_BASE}/problem-reports`,
            MAKE_UNSAVED: `${API_BASE}/problem-reports/unsaved`,
            LIST: `${API_BASE}/problem-reports`,
            EXPORT: `${API_BASE}/problem-reports/export`,
        },
        VIRTUAL_FOLDERS: {
            LIST: `${API_BASE}/virtual-folders`,
            FOLDER_CONTEXT: `${API_BASE}/virtual-folders/folder-context`,
            TREE_SHOWN: `${API_BASE}/virtual-folders/tree-shown`,
            RENAME: `${API_BASE}/virtual-folders/rename`,
            MOVE: `${API_BASE}/virtual-folders/move`,
            FILE_NOTE: `${API_BASE}/virtual-folders/file-note`,
            DELETE: `${API_BASE}/virtual-folders/delete`,
            NOTES: `${API_BASE}/virtual-folders/notes`,
        },
        FILES: {
            UPLOAD: `${API_FILES_BASE}/upload`,
            DOWNLOAD: (fileId) => `${API_FILES_BASE}/${fileId}/download`,
            EMAIL: (fileId) => `${API_FILES_BASE}/${fileId}/email`,
            VIEW: (fileId) => `${API_FILES_BASE}/${fileId}/view`,
            EMAIL_ATTACHMENT: (fileId, index) => `${API_FILES_BASE}/${fileId}/email/attachments/${index}`,
            CONTENT: (fileId) => `${API_FILES_BASE}/${fileId}/content`,
            PREVIEWS: (fileId) => `${API_FILES_BASE}/${fileId}/previews`,
            PREVIEW: (fileId, variant) => `${API_FILES_BASE}/${fileId}/previews/${variant}`,
            FIRST_PAGE: (fileId) => `${API_FILES_BASE}/${fileId}/first-page`,
            EDIT_SESSIONS: (fileId) => `${API_FILES_BASE}/${fileId}/edit-sessions`,
            EDIT_SESSION_FINISH: (fileId, sessionId) => `${API_FILES_BASE}/${fileId}/edit-sessions/${sessionId}/finish`,
            EDIT_SESSION_DISCARD: (fileId, sessionId) => `${API_FILES_BASE}/${fileId}/edit-sessions/${sessionId}/discard`,
            NAME: (fileId) => `${API_FILES_BASE}/${fileId}/name`,
            TRIM_UNUSED: `${API_FILES_BASE}/trim-unused`,
            UNUSED: `${API_FILES_BASE}/unused`,
        },

        // The vault's own time zone (app/api/routes/vault_time_zone.py).
        VAULT_TIME_ZONE: {
            READ: `${API_BASE}/vault-time-zone`,
            SET: `${API_BASE}/vault-time-zone`,
            FIRST_BROWSER: `${API_BASE}/vault-time-zone/first-browser`,
        },

        REMINDERS: {
            LIST: API_REMINDERS_BASE,
            CREATE: API_REMINDERS_BASE,
            UPDATE: (reminderId) => `${API_REMINDERS_BASE}/${reminderId}`,
            DELETE: (reminderId) => `${API_REMINDERS_BASE}/${reminderId}`,
            ACKNOWLEDGE: (reminderId) => `${API_REMINDERS_BASE}/${reminderId}/acknowledge`,
            PRE_ACKNOWLEDGE: (reminderId) => `${API_REMINDERS_BASE}/${reminderId}/pre-acknowledge`,
            DISMISS: (reminderId) => `${API_REMINDERS_BASE}/${reminderId}/dismiss`,
            DONE: (reminderId) => `${API_REMINDERS_BASE}/${reminderId}/done`,
            PAUSE: (reminderId) => `${API_REMINDERS_BASE}/${reminderId}/pause`,
            RESUME: (reminderId) => `${API_REMINDERS_BASE}/${reminderId}/resume`,
            SKIP_NEXT: (reminderId) => `${API_REMINDERS_BASE}/${reminderId}/skip-next`,
            EVALUATE: `${API_REMINDERS_BASE}/evaluate`,
        },
        AI: {
            MODEL_CHOICES: `${API_AI_BASE}/model-choices`,
            // A provider's API-key slot: `${CREDENTIAL_BASE}/${provider}/credential`.
            CREDENTIAL_BASE: API_AI_BASE,
            OPENAI_COST: `${API_AI_BASE}/openai/cost`,
            OPENAI_COST_RESET: `${API_AI_BASE}/openai/cost/reset`,
            SESSION: `${API_AI_BASE}/session`,
            // One conversation live in every view (multi-view editing step 5).
            CHAT_LIVE: `${API_AI_BASE}/chat/live`,
            CHAT_STOP: `${API_AI_BASE}/chat/stop`,
            CHAT_COMPOSER: `${API_AI_BASE}/chat/composer`,
            CHAT_COMPOSER_RELEASE: `${API_AI_BASE}/chat/composer/release`,
            DEBUG: `${API_AI_BASE}/debug`,
            HISTORY: `${API_AI_BASE}/history`,
            CLOUD_PRIVACY_PREVIEW: `${API_AI_BASE}/cloud-privacy/preview`,
            NOTE_TAG_SUGGESTION_AVAILABILITY: (noteId) => `${API_AI_BASE}/notes/${noteId}/tag-suggestions/availability`,
            NOTE_TAG_SUGGESTIONS: (noteId) => `${API_AI_BASE}/notes/${noteId}/tag-suggestions`,
            EXPORT_TITLE_AVAILABILITY: `${API_AI_BASE}/export-title/availability`,
            EXPORT_TITLE: `${API_AI_BASE}/export-title`,
            CHAT: `${API_AI_BASE}/chat`,
            HISTORY_METER: `${API_AI_BASE}/history-meter`,
            TEXT_COUNTS: `${API_AI_BASE}/chat/text-counts`,
            MENU_RESULT: `${API_AI_BASE}/menu-result`,
            COPY_MESSAGE: (messageId) => `${API_AI_BASE}/messages/${messageId}/copy`,
        }
    },

    CLASSES: {
        NOTE: 'note',
        NOTE_CONTENT: 'note-content',
        EDITING: 'editing',
        CARET_HIDDEN: 'caret-hidden',
        LOADING: 'loading'
    },

    SYNC: {
        POLL_INTERVAL_MS: SYNC_POLL_INTERVAL_SECONDS * MS_PER_SECOND,
        PHONE_POLL_INTERVAL_MS: PHONE_SYNC_POLL_INTERVAL_SECONDS * MS_PER_SECOND,
    },

    DEBUG: {
        LOG_API_CALLS: false,
        LOG_STATE_CHANGES: false,
        LOG_VDOM_OPS: false
    },

    LOADING: {

        ARTIFICIAL_DELAY: 0,

        SPINNER_DELAY: LOADING_SPINNER_DELAY_SECONDS * MS_PER_SECOND,

        BLOCK_ACTIONS: true
    },

    SEARCH: {
        DEBOUNCE_MS: SEARCH_DEBOUNCE_MS  // First and maximum typing pause
    },

    TRANSITIONS: {
        ENABLE_INITIAL_FADE: true,  // Enable fade effect on initial page load only
        FADE_DURATION_MS: INITIAL_FADE_DURATION_MS       // Duration of fade effect in milliseconds
    },

    EDITOR: {
        DEFAULT_CURSOR_POSITION: 'END'    // Where to place cursor when entering edit mode ('START' or 'END')
    },

    PASTE: {
        MAX_DATA_IMAGE_BYTES: MAX_DATA_IMAGE_MIB * MIB,
        EMBED_TARGET_IMAGE_BYTES,
        EMBED_MAX_DIMENSION_PX,
        MAX_CLIPBOARD_IMAGE_BYTES: MAX_CLIPBOARD_IMAGE_MIB * MIB,
    },

    TABS: {
        MAX_TABS,
        CREATE_AND_SWITCH: true,
    },

    REFERENCE_NAVIGATION: {
        CLOSE_REF_TAB_ON_BACK: true,
    },
};
