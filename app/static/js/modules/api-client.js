import { findNoteElement, isEditingInWindow } from './editing-surface.js';
import { localDateText, twoDigits, utcOffsetText } from './local-date-text.js';
import { HTTP_STATUS } from './http-status.js';
import { ChangeAlreadyApplied, NoteChangedElsewhereError, FileEditSessionExpiredError, FileRevisionConflictError, HttpRequestError, NoteLockedElsewhereError, ServerInputRejectedError, rethrowUnexpectedError, withAuthRefusalContext } from './expected-errors.js';
import { signInGeneration } from './excalidraw/excalidraw-editor-state.js';
import { isNetworkTransportError } from './api-failure-classification-service.js';
import { CONFIG } from './config.js';
import { DOMUtils } from './dom-utils.js';
import { ModeContextInstance as ModeContext } from './mode-manager/mode-context.js';
import { ErrorHandler } from './error-handler.js';
import { computeScrollAnchor } from './mode-manager/services/scroll-anchor-service.js';
import { CommandGate } from './mode-manager/services/command-gate-service.js';
import { buildSessionHeaders, EDITOR_PAGE_HEADERS } from './session-auth.js';
import { sanitizeNoteHtmlForStorage } from './note-html-sanitizer.js';
import { describeApiFailure } from './api-error-diagnostics.js';
import { inTransferSlot } from './file-transfer-slots.js';
import { notesMayHaveChanged } from './notes-change-signal.js';
import { noticingSlowSave } from './slow-save-notice.js';
import { askOtherTabsToCheckNow } from './views-in-this-browser.js';
import { WEAK_THRESHOLDS } from './password-audit/weak-thresholds.js';

function buildAuthHeaders(includeContentType) {
    return buildSessionHeaders(includeContentType);
}

// Changes to every note a view shows: refused for a root another view edits, never taken over
// (only acting on that root takes it over).
const VIEW_WIDE_CHANGE_URLS = new Set([
    CONFIG.API.NOTES.DELETE_IN_VIEW,
    CONFIG.API.NOTES.TAG_IN_VIEW,
    CONFIG.API.NOTES.SET_COLLAPSED_BULK,
    CONFIG.API.NOTES.SET_COLLAPSED_IN_CONTEXT,
    CONFIG.API.NOTES.PRIORITIZE,
    CONFIG.API.NOTES.ALPHABETIZE_ROOT_NOTES,
    CONFIG.API.NOTES.RESET_UPDATED_AT_TO_CREATED_AT,
]);

const FILE_REVISION_HEADER = 'X-MetaList-File-Revision';
const FILE_PREVIEW_VARIANTS = ['light', 'dark'];
const MIN_SPLIT_NOTE_SEGMENTS = 2;
// A browser cancels a request when its page closes unless the request is marked keepalive,
// and refuses a keepalive request whose body is over 64 KiB (Fetch standard, "keepalive").
const KEEPALIVE_BODY_LIMIT_BYTES = 65536;
// Saves that survive a bad connection, step 3 (docs/ready-to-build/commit-and-shutdown-protocol.md
// §3.2–3.3): each change carries a random ID. One whose request fails on its way, or whose answer
// is lost, is sent again with the same ID after these pauses; the server applies it once
// (app/services/applied_changes.py). The pauses end within the command gate's watchdog (15 s).
const CHANGE_ID_HEADER = 'X-Metalist-Change-Id';
const FIRST_CHANGE_RETRY_PAUSE_MS = 1000;
const SECOND_CHANGE_RETRY_PAUSE_MS = 2000;
const LAST_CHANGE_RETRY_PAUSE_MS = 5000;
const CHANGE_RETRY_PAUSES_MS = Object.freeze([FIRST_CHANGE_RETRY_PAUSE_MS, SECOND_CHANGE_RETRY_PAUSE_MS, LAST_CHANGE_RETRY_PAUSE_MS]);

// How much of an exported page is read to check it is one: its first two lines.
const EXPORT_HEAD_BYTES = 512;
// The page starts with the mark another MetaList recognises it by (metalist-html-exchange.md §1).
const EXPORT_PAGE_START_RE = /^<!-- MetaList export, format \d+ -->\n<!DOCTYPE html>\n<html lang="en" data-theme="(?:dark|light)" data-stats-style="/;

// An exported page opens as no page of the app does (html_export.py): the server's answer is
// the export and not, say, the app's own page after a redirect.
function requireStandaloneExport(head) {
    if (!EXPORT_PAGE_START_RE.test(head)) {
        throw new Error('HTML export response was not a standalone HTML document');
    }
}

// What an export holds that its dialog offers a choice about (the export summary's own fields,
// and the same of the page with its linked notes included).
function exportHoldings(payload) {
    if (!payload || !Number.isInteger(payload.password_count) || !Number.isInteger(payload.username_count)
        || !Number.isInteger(payload.file_count) || !Number.isInteger(payload.file_bytes)
        || !Array.isArray(payload.rules) || !payload.rules.every((rule) => typeof rule === 'string')) {
        throw new Error('Export summary response missing password_count, username_count, file_count, file_bytes or rules');
    }
    return {
        passwordCount: payload.password_count, usernameCount: payload.username_count,
        fileCount: payload.file_count, fileBytes: payload.file_bytes, rules: [...payload.rules],
    };
}

function pause(ms) {
    return new Promise((resolve) => { setTimeout(resolve, ms); });
}

// A change's request, sent again with its change ID while the server can't be reached. A request
// the caller cancelled (AbortError) is not sent again.
async function fetchChange(url, init) {
    for (const pauseMs of [...CHANGE_RETRY_PAUSES_MS, null]) {
        const [outcome] = await Promise.allSettled([fetch(url, init)]);
        if (outcome.status === 'fulfilled') return outcome.value;
        const isLostOnTheWay = isNetworkTransportError(outcome.reason) && outcome.reason.name !== 'AbortError';
        if (!isLostOnTheWay || pauseMs === null) throw outcome.reason;
        await pause(pauseMs);
    }
    throw new Error('fetchChange returns or throws on its last attempt');
}

export function fitsKeepalive(requestBody) {
    if (typeof requestBody !== 'string') {
        throw new Error('fitsKeepalive requires the request body as text');
    }
    return new TextEncoder().encode(requestBody).length <= KEEPALIVE_BODY_LIMIT_BYTES;
}

function readFileRevision(response) {
    const revision = Number(response.headers.get(FILE_REVISION_HEADER));
    if (!Number.isInteger(revision) || revision < 1) {
        throw new Error(`Response is missing a valid ${FILE_REVISION_HEADER} header`);
    }
    return revision;
}

function requireFileId(fileId, methodName) {
    if (typeof fileId !== 'string' || fileId.length === 0) {
        throw new Error(`FilesAPI.${methodName} requires fileId string`);
    }
}

function requireRevision(revision, methodName) {
    if (!Number.isInteger(revision) || revision < 1) {
        throw new Error(`FilesAPI.${methodName} requires a positive integer revision`);
    }
}

async function throwFileRevisionConflict(response, description) {
    const body = await response.json();
    throw new FileRevisionConflictError(`${description}: ${body.detail}`, body.currentRevision);
}

function requireSessionId(sessionId, methodName) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
        throw new Error(`FilesAPI.${methodName} requires sessionId string`);
    }
}

// Diagram editing sessions answer with the sync UUID, which this window adopts as its own change.
async function postFileEditSession(url, body, description) {
    const response = await fetch(url, {
        method: 'POST',
        headers: buildSessionHeaders(true),
        body: JSON.stringify(body),
    });
    if (response.status === HTTP_STATUS.CONFLICT) {
        await throwFileRevisionConflict(response, description);
    }
    if (response.status === HTTP_STATUS.GONE) {
        throw new FileEditSessionExpiredError(`${description}: the editing session is no longer open`);
    }
    if (!response.ok) {
        ErrorHandler.handleApiError(null, response);
        throw new HttpRequestError(`${description} failed: ${response.status} ${response.statusText}`);
    }
    const data = await response.json();
    if (typeof data.updateUUID !== 'string' || data.updateUUID.length === 0) {
        throw new Error(`${description} response is missing updateUUID`);
    }
    if (!Number.isInteger(data.contentRevision) || data.contentRevision < 1) {
        throw new Error(`${description} response is missing contentRevision`);
    }
    if (ModeContext.lastUpdateUUID !== data.updateUUID) {
        ModeContext.setLastUpdateUUID(data.updateUUID);
        notesMayHaveChanged();
        // This tab changed a file: its other tabs show it now (views-in-this-browser.js).
        askOtherTabsToCheckNow();
    }
    return data;
}


function extractFilenameFromContentDisposition(disposition) {
    if (typeof disposition !== 'string' || disposition.length === 0) {
        return null;
    }

    const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8Match) {
        return decodeURIComponent(utf8Match[1]);
    }

    const quotedMatch = disposition.match(/filename="([^"]+)"/i);
    if (quotedMatch) {
        return quotedMatch[1];
    }

    return null;
}

export function captureViewportSnapshot() {
    return {
        scrollY: Math.max(0, Math.round(window.scrollY)),
        scrollAnchor: computeScrollAnchor({ anchorBias: 'auto' }),
    };
}

export function captureUndoContext() {
    const tabId = ModeContext.activeTabId;
    if (typeof tabId !== 'string' || tabId.length === 0) {
        throw new Error('ModeContext.activeTabId must be a non-empty string');
    }

    const epoch = ModeContext.undoContextEpoch;
    if (!Number.isInteger(epoch) || epoch < 0) {
        throw new Error('ModeContext.undoContextEpoch must be a non-negative integer');
    }

    const searchQuery = ModeContext.getExecutedSearchQuery(tabId);
    if (typeof searchQuery !== 'string') {
        throw new Error('ModeContext.getExecutedSearchQuery() must return a string');
    }

    return `tab:${tabId}|search:${searchQuery}|epoch:${epoch}`;
}

export const NotesAPI = {

    async _apiCall(url, options) {
        if (typeof url !== 'string') {
            throw new Error('NotesAPI._apiCall requires url string');
        }
        if (options === null || typeof options !== 'object') {
            throw new Error('NotesAPI._apiCall requires options object');
        }
        try {
            const isUserChange = Boolean(options.isUserChange);
            const hasTakenOver = options.hasTakenOver === true;
            const outlivesPage = options.outlivesPage === true;
            // Sent again as it is, without a change ID: repeating it changes nothing more.
            const repeatsSafely = options.repeatsSafely === true;
            const fetchOptions = { ...options };
            delete fetchOptions.isUserChange;
            delete fetchOptions.hasTakenOver;
            delete fetchOptions.outlivesPage;
            delete fetchOptions.repeatsSafely;
            delete fetchOptions.editorSaveId;
            delete fetchOptions.viewTiming;

            // Add sync context to request body for non-GET requests
            let requestBody = fetchOptions.body;
            let requestPayload = null;
            if (fetchOptions.method && fetchOptions.method !== 'GET') {
                const syncContext = {
                    clientId: ModeContext.clientId,
                    lastUpdateUUID: ModeContext.lastUpdateUUID,
                    undoContext: captureUndoContext(),
                };

                if (isUserChange) {
                    syncContext.viewport = captureViewportSnapshot();
                }

                if (requestBody) {
                    // Merge sync context with existing body
                    const existingBody = JSON.parse(requestBody);
                    requestPayload = {
                        ...existingBody,
                        ...syncContext
                    };
                    requestBody = JSON.stringify(requestPayload);
                } else {
                    // Just send sync context
                    requestPayload = syncContext;
                    requestBody = JSON.stringify(syncContext);
                }
            }

            if (CONFIG.DEBUG.LOG_API_CALLS) {
                console.log(' [API] Request:', {
                    url: url,
                    // fetch defaults a request without a method to GET.
                    method: fetchOptions.method === undefined ? 'GET' : fetchOptions.method,  // shockharness: ignore[DEF002] reason="a request may omit its method; fetch then sends GET"
                    hasBody: requestBody !== null && typeof requestBody !== 'undefined',
                });
            }

            const isChange = typeof fetchOptions.method === 'string' && fetchOptions.method !== 'GET';
            const headers = {
                ...buildSessionHeaders(true),
                ...fetchOptions.headers
            };
            if (typeof options.editorSaveId === 'string') {
                Object.assign(headers, EDITOR_PAGE_HEADERS);
                headers['X-Metalist-Editor-Save'] = options.editorSaveId;
            }
            if (isChange && !repeatsSafely) headers[CHANGE_ID_HEADER] = crypto.randomUUID();

            const init = {
                ...fetchOptions,
                body: requestBody,
                headers: headers,
                keepalive: outlivesPage && fitsKeepalive(requestBody),
            };
            const startedGeneration = signInGeneration();
            if (options.viewTiming) options.viewTiming.fetchStart = performance.now();
            const response = isChange ? await fetchChange(url, init) : await fetch(url, init);
            if (options.viewTiming) options.viewTiming.headers = performance.now();

            if (response.status === HTTP_STATUS.BAD_REQUEST && response.headers.get('content-type')?.includes('application/json')) {
                const rejection = await response.clone().json();
                if (rejection.inputRejected === true && typeof rejection.detail === 'string') {
                    // A root another view edits (multi-view step 4, case 6): acting on it takes it
                    // over, and the change is sent again once the other view has let go; a change
                    // to the whole view, or one refused again, shows the root's marker and says why.
                    if (typeof rejection.lockedRootId === 'string') {
                        const editLocks = await import('./mode-manager/services/edit-lock-service.js');
                        if (!hasTakenOver && !VIEW_WIDE_CHANGE_URLS.has(url)) {
                            await editLocks.takeOverForChange(rejection.lockedRootId);
                            const answer = await this._apiCall(url, { ...options, hasTakenOver: true });
                            const { releaseRootsNotEdited } = await import('./mode-manager/services/polling-service.js');
                            releaseRootsNotEdited();
                            return answer;
                        }
                        editLocks.recordRefusal(rejection.lockedRootId, rejection.lockedWhere);
                        throw new NoteLockedElsewhereError(rejection.detail);
                    }
                    throw new ServerInputRejectedError(rejection.detail);
                }
            }
            // A save from an older revision of the note: another view changed it since (§3.4). Edit
            // mode ends without saving, and the typing waits on a card for copying.
            if (response.status === HTTP_STATUS.CONFLICT && response.headers.get('content-type')?.includes('application/json')) {
                const refusal = await response.clone().json();
                if (refusal.noteChangedElsewhere === true) {
                    const { leaveNoteChangedElsewhere } = await import('./mode-manager/services/edit-lock-service.js');
                    leaveNoteChangedElsewhere(options.editorSaveId);
                    throw new NoteChangedElsewhereError(refusal.detail);
                }
            }
            if (!response.ok) {
                // Use centralized error handling
                ErrorHandler.handleApiError(null, response);
                throw withAuthRefusalContext(new HttpRequestError(await describeApiFailure(response)), response.status, startedGeneration);
            }

            const data = await response.json();
            if (options.viewTiming) options.viewTiming.decoded = performance.now();
            // Sent again after its answer was lost: the server had applied it (fetchChange).
            if (isChange && data !== null && data.alreadyApplied === true) {
                // The search writer can recover the missing results with a read.
                if (url === CONFIG.API.NOTES.VIEW && typeof requestPayload.searchInput === 'string') return data;
                throw new ChangeAlreadyApplied(url);
            }

            if (CONFIG.DEBUG.LOG_API_CALLS) {
                console.log(' [API] Response:', {
                    url: url,
                    status: response.status,
                });
            }

            // Extract and store update UUID if present
            if (data && data.updateUUID) {
                // Polling can return the same update UUID when nothing changed server-side.
                if (ModeContext.lastUpdateUUID !== data.updateUUID) {
                    ModeContext.setLastUpdateUUID(data.updateUUID);
                    notesMayHaveChanged();
                    // This tab changed the notes (a view only reads them, a change made elsewhere
                    // included): its other tabs show it now, not at their next status check.
                    if (url !== CONFIG.API.NOTES.VIEW) askOtherTabsToCheckNow();
                }
                if (CONFIG.DEBUG.LOG_API_CALLS) {
                    console.log(' [API] Updated sync UUID:', data.updateUUID);
                }
            }

            return data;
        } catch (error) {
            rethrowUnexpectedError(error);
            if (error && error.name === 'AbortError') {
                throw error;
            }
            if (error instanceof ChangeAlreadyApplied) {
                throw error;
            }
            console.error(' [API] request failed');

            // Handle network errors (when fetch throws)
			if (!error.message.includes('API call failed:')) {
				// This is a network/connectivity error, not an HTTP error response
				ErrorHandler.handleApiError(error, null);
			}

            throw error;
        }
    },

    async createNote(firstVisibleNoteId, searchQuery) {
        const body = {
            first_visible_note_id: firstVisibleNoteId,
            search_query: searchQuery,
            tabId: ModeContext.activeTabId,
        };

        return this._apiCall(CONFIG.API.NOTES.CREATE, {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body)
        });
    },

    async createSibling(noteId, searchQuery) {
        const body = {
            search_query: searchQuery,
            tabId: ModeContext.activeTabId,
        };

        return this._apiCall(CONFIG.API.NOTES.CREATE_SIBLING(noteId), { 
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body)
        });
    },

    async createChild(noteId, searchQuery) {
        const body = {
            search_query: searchQuery,
            tabId: ModeContext.activeTabId,
        };

        return this._apiCall(CONFIG.API.NOTES.CREATE_CHILD(noteId), { 
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body)
        });
    },

    // baseRevision: the note's revision this save starts from (ModeContext.beginEditorSave); a save from an
    // older one is refused (NoteChangedElsewhereError). editPass: the editing pass it belongs to
    // (ModeContext.editPassId): the saves of one pass make one undo step.
    // editorSaveId ties both a conflict and a page departure to the exact request.
    async saveNote(noteId, content, tags, baseRevision, editPass, editorSaveId) {
        if (!Number.isInteger(baseRevision) || baseRevision < 1) {
            throw new Error('NotesAPI.saveNote requires the note revision it starts from');
        }
        if (typeof editPass !== 'string' || editPass === '') {
            throw new Error('NotesAPI.saveNote requires the editing pass it belongs to');
        }
        const sanitizedContent = sanitizeNoteHtmlForStorage(content);
        // Slow, it shows "Saving…" (slow-save-notice.js).
        return noticingSlowSave(this._apiCall(CONFIG.API.NOTES.SAVE(noteId), {
            method: 'PUT',
            isUserChange: true,
            // Still arrives when the page is closed while it is on its way (leaving-events.js).
            outlivesPage: true,
            // The whole note: sent again, it changes nothing more (the server checks the revision).
            repeatsSafely: true,
            editorSaveId,
            body: JSON.stringify({ content: sanitizedContent, tags, baseRevision, editPass })
        }));
    },

    // A change made without an editor (the phone's capture, a script, the browser suites' fixtures):
    // it overwrites the note as it is now, so it must never stand in for an editor's save.
    async saveNoteAtCurrentRevision(noteId, content, tags) {
        const answer = await this._apiCall(CONFIG.API.NOTES.REVISION(noteId), { method: 'GET' });
        // A pass of its own: its own undo step.
        return this.saveNote(noteId, content, tags, answer.revision, crypto.randomUUID());
    },

    async addSelectedTextTag(noteId, selectedText) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.addSelectedTextTag requires noteId string');
        }
        if (typeof selectedText !== 'string' || selectedText.length === 0) {
            throw new Error('NotesAPI.addSelectedTextTag requires selectedText string');
        }
        return this._apiCall(CONFIG.API.NOTES.ADD_SELECTED_TEXT_TAG(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ selectedText }),
        });
    },

    async acceptTagProposal(noteId, proposal) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.acceptTagProposal requires noteId string');
        }
        if (typeof proposal !== 'string' || proposal.length === 0) {
            throw new Error('NotesAPI.acceptTagProposal requires proposal string');
        }
        return this._apiCall(CONFIG.API.NOTES.ACCEPT_TAG_PROPOSAL(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ proposal }),
        });
    },

    // The AI's tags (Suggest Tags with AI) for the note and maybe notes below it,
    // { noteId: [tags] }, added as proposals in one undo step.
    async addTagProposals(noteId, proposals) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.addTagProposals requires noteId string');
        }
        if (!proposals || typeof proposals !== 'object' || Object.keys(proposals).length === 0) {
            throw new Error('NotesAPI.addTagProposals requires proposals by note id');
        }
        return this._apiCall(CONFIG.API.NOTES.ADD_TAG_PROPOSALS(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ proposals }),
        });
    },

    // The view a note is in, which decides what a robot count (🤖 N) counts,
    // which children Suggest Tags with AI includes and which notes the `[[`
    // suggestions rank first.
    viewScope() {
        const tabId = ModeContext.activeTabId;
        const search = ModeContext.getExecutedSearchQuery(tabId);
        if (typeof tabId !== 'string' || tabId === '' || typeof search !== 'string') {
            throw new Error('The view scope requires the active tab and its search');
        }
        return { search, tabId, isUntaggedView: ModeContext.isUntaggedView };
    },

    // Delete Notes (Current View)…: what the view would delete, then the deletion, which the
    // server refuses if the count changed since the user confirmed it.
    async countNotesToDeleteInView() {
        return this._apiCall(CONFIG.API.NOTES.DELETE_IN_VIEW_COUNT, {
            method: 'POST', body: JSON.stringify({ ...this.viewScope(), clientId: ModeContext.clientId }),
        });
    },

    async deleteNotesInView(expectedNoteCount) {
        if (!Number.isInteger(expectedNoteCount) || expectedNoteCount < 0) {
            throw new Error('NotesAPI.deleteNotesInView requires the confirmed note count');
        }
        return this._apiCall(CONFIG.API.NOTES.DELETE_IN_VIEW, {
            method: 'POST', isUserChange: true, body: JSON.stringify({ expectedNoteCount, ...this.viewScope() }),
        });
    },

    // Add or Remove Tag (Current View)…: the tags to suggest as one is typed ('add' or 'remove'),
    // how many notes the change makes, then the change, which the server refuses if that
    // count no longer holds.
    async tagInViewSuggestions(action, prefix) {
        if ((action !== 'add' && action !== 'remove') || typeof prefix !== 'string') {
            throw new Error('NotesAPI.tagInViewSuggestions requires the action and what is typed');
        }
        return this._apiCall(CONFIG.API.NOTES.TAG_IN_VIEW_SUGGESTIONS, {
            method: 'POST', body: JSON.stringify({ action, prefix, ...this.viewScope() }),
        });
    },

    async countTagInView(action, tag) {
        if ((action !== 'add' && action !== 'remove') || typeof tag !== 'string' || tag === '') {
            throw new Error('NotesAPI.countTagInView requires the action and the tag');
        }
        return this._apiCall(CONFIG.API.NOTES.TAG_IN_VIEW_COUNT, {
            method: 'POST', body: JSON.stringify({ action, tag, ...this.viewScope() }),
        });
    },

    async tagNotesInView(action, tag, expectedNoteCount) {
        if ((action !== 'add' && action !== 'remove') || typeof tag !== 'string' || tag === ''
            || !Number.isInteger(expectedNoteCount) || expectedNoteCount < 1) {
            throw new Error('NotesAPI.tagNotesInView requires the action, the tag and the confirmed count');
        }
        return this._apiCall(CONFIG.API.NOTES.TAG_IN_VIEW, {
            method: 'POST', isUserChange: true, body: JSON.stringify({ action, tag, expectedNoteCount, ...this.viewScope() }),
        });
    },

    // Replace Text (Global)…: how many notes in the vault and matches replacing changes, then
    // the change, which the server refuses if that count of notes no longer holds.
    async countReplaceText(findText, replaceWith) {
        if (typeof findText !== 'string' || findText.trim() === '' || typeof replaceWith !== 'string') {
            throw new Error('NotesAPI.countReplaceText requires the text to replace and its replacement');
        }
        return this._apiCall(CONFIG.API.NOTES.REPLACE_TEXT_COUNT, {
            method: 'POST', body: JSON.stringify({ findText, replaceWith }),
        });
    },

    async replaceText(findText, replaceWith, expectedNoteCount) {
        if (typeof findText !== 'string' || findText.trim() === '' || typeof replaceWith !== 'string'
            || !Number.isInteger(expectedNoteCount) || expectedNoteCount < 1) {
            throw new Error('NotesAPI.replaceText requires the text, its replacement and the confirmed count');
        }
        return this._apiCall(CONFIG.API.NOTES.REPLACE_TEXT, {
            method: 'POST', isUserChange: true, body: JSON.stringify({ findText, replaceWith, expectedNoteCount }),
        });
    },

    // Password Audit (docs/ui/password-audit.md): every password checked; the answer
    // names notes, never a password.
    // fresh: the panel opening, everything checked again; else an update while it is open, which
    // checks only passwords that are new or changed.
    async passwordAudit(weakBelow, checkLeaks, fresh) {
        if (!WEAK_THRESHOLDS.includes(weakBelow) || typeof checkLeaks !== 'boolean' || typeof fresh !== 'boolean') {
            throw new Error('NotesAPI.passwordAudit requires the weak threshold, whether to check leaks and whether to start afresh');
        }
        return this._apiCall(CONFIG.API.NOTES.PASSWORD_AUDIT, {
            method: 'POST', body: JSON.stringify({ weakBelow, checkLeaks, fresh }),
        });
    },

    // How many passwords the vault holds: the audit reminder shows only when there is one.
    async passwordCount() {
        return this._apiCall(CONFIG.API.NOTES.PASSWORD_COUNT, { method: 'GET' });
    },

    // One password replaced as the audit found it; the old one goes into a note under it.
    async replacePassword(row, newPassword) {
        if (row === null || typeof row !== 'object' || typeof row.noteId !== 'string' || typeof row.passwordId !== 'string'
            || typeof newPassword !== 'string' || newPassword === '') {
            throw new Error('NotesAPI.replacePassword requires the audit row and the new password');
        }
        return this._apiCall(CONFIG.API.NOTES.PASSWORD_REPLACE(row.noteId), {
            method: 'POST', isUserChange: true,
            body: JSON.stringify({ kind: row.kind, regionIndex: row.regionIndex, fingerprint: row.fingerprint, passwordId: row.passwordId, newPassword }),
        });
    },

    // Click on a collapsed note's robot: open the way to every proposal it counts.
    async openToTagProposals(noteId) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.openToTagProposals requires noteId string');
        }
        return this._apiCall(CONFIG.API.NOTES.OPEN_TO_TAG_PROPOSALS(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(this.viewScope()),
        });
    },

    // The robot's menu: accept or reject every proposal it counts.
    async resolveRobotProposals(noteId, action, includesHiddenChildren) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.resolveRobotProposals requires noteId string');
        }
        if (action !== 'accept' && action !== 'reject') {
            throw new Error('NotesAPI.resolveRobotProposals action must be accept or reject');
        }
        if (typeof includesHiddenChildren !== 'boolean') {
            throw new Error('NotesAPI.resolveRobotProposals requires includesHiddenChildren boolean');
        }
        return this._apiCall(CONFIG.API.NOTES.RESOLVE_ROBOT_TAG_PROPOSALS(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ action, includesHiddenChildren, ...this.viewScope() }),
        });
    },

    async rejectTagProposal(noteId, proposal) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.rejectTagProposal requires noteId string');
        }
        if (typeof proposal !== 'string' || proposal.length === 0) {
            throw new Error('NotesAPI.rejectTagProposal requires proposal string');
        }
        return this._apiCall(CONFIG.API.NOTES.REJECT_TAG_PROPOSAL(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ proposal }),
        });
    },

    async splitNote(noteId, segments, tags) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.splitNote requires noteId string');
        }
        if (!Array.isArray(segments) || segments.length < MIN_SPLIT_NOTE_SEGMENTS) {
            throw new Error('NotesAPI.splitNote requires at least two segments');
        }
        for (const segment of segments) {
            if (typeof segment !== 'string') {
                throw new Error('NotesAPI.splitNote segments must be strings');
            }
        }
        if (typeof tags !== 'string') {
            throw new Error('NotesAPI.splitNote requires tags string');
        }
        const sanitizedSegments = segments.map(segment => sanitizeNoteHtmlForStorage(segment));
        return this._apiCall(CONFIG.API.NOTES.SPLIT(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ segments: sanitizedSegments, tags }),
        });
    },

    async toggleTodo(noteId) {
        return this._apiCall(CONFIG.API.NOTES.TOGGLE_TODO(noteId), {
            method: 'POST',
            isUserChange: true
        });
    },

    // A click on box taskIndex of a Markdown note's tasks; isTicked is the state asked for.
    async toggleMarkdownTask(noteId, taskIndex, isTicked) {
        if (typeof noteId !== 'string' || noteId.length === 0 || !Number.isInteger(taskIndex) || typeof isTicked !== 'boolean') {
            throw new Error('NotesAPI.toggleMarkdownTask requires noteId, taskIndex and isTicked');
        }
        return this._apiCall(CONFIG.API.NOTES.TOGGLE_MARKDOWN_TASK(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ taskIndex, isTicked }),
        });
    },

    // A click on folding callout calloutIndex's title in a Markdown note; isOpen is the state asked for.
    async toggleMarkdownCallout(noteId, calloutIndex, isOpen) {
        if (typeof noteId !== 'string' || noteId.length === 0 || !Number.isInteger(calloutIndex) || typeof isOpen !== 'boolean') {
            throw new Error('NotesAPI.toggleMarkdownCallout requires noteId, calloutIndex and isOpen');
        }
        return this._apiCall(CONFIG.API.NOTES.TOGGLE_MARKDOWN_CALLOUT(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ calloutIndex, isOpen }),
        });
    },

    // The kinds of file the Notes with Files menu lists, most files first.
    async getFileFilterKinds() {
        return this._apiCall(CONFIG.API.NOTES.FILE_FILTER_KINDS, { method: 'GET' });
    },

    // A click on the title of <details> fold foldIndex in a Markdown note; isOpen is the state asked for.
    async toggleMarkdownFold(noteId, foldIndex, isOpen) {
        if (typeof noteId !== 'string' || noteId.length === 0 || !Number.isInteger(foldIndex) || typeof isOpen !== 'boolean') {
            throw new Error('NotesAPI.toggleMarkdownFold requires noteId, foldIndex and isOpen');
        }
        return this._apiCall(CONFIG.API.NOTES.TOGGLE_MARKDOWN_FOLD(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ foldIndex, isOpen }),
        });
    },

    // The folder import (developer version, PLAN.md; source 'obsidian' or 'markdown',
    // import-sources.js): the folder, picked in the operating system's own dialog, then
    // imported into the vault in use.
    // provider: the AI the chat uses now; the answer says whether it can suggest tags.
    async pickImportFolder(source) {
        if (typeof source !== 'string' || source.length === 0) {
            throw new Error('NotesAPI.pickImportFolder requires a source');
        }
        return this._apiCall(CONFIG.API.IMPORT.PICK_FOLDER, { method: 'POST', body: JSON.stringify({ source }) });
    },

    // Virtual folders, an experiment: whether the tree shows, the tab's folder filter, and
    // the folders the view's notes are filed in.
    async listVirtualFolders() {
        return this._apiCall(CONFIG.API.VIRTUAL_FOLDERS.LIST, {
            method: 'POST', repeatsSafely: true, body: JSON.stringify(this.viewScope()),
        });
    },

    // A folder renamed, moved into another ('' for the top) or deleted, with every folder below it.
    async renameVirtualFolder(folder, newPath) {
        return this._apiCall(CONFIG.API.VIRTUAL_FOLDERS.RENAME, { method: 'POST', body: JSON.stringify({ folder, newPath }) });
    },

    async moveVirtualFolder(folder, into) {
        return this._apiCall(CONFIG.API.VIRTUAL_FOLDERS.MOVE, { method: 'POST', body: JSON.stringify({ folder, into }) });
    },

    // deleteNotes: also delete the notes filed in it, if still expectedNoteCount of them.
    async deleteVirtualFolder(folder, deleteNotes, expectedNoteCount) {
        if (typeof deleteNotes !== 'boolean' || !Number.isInteger(expectedNoteCount)) {
            throw new Error('NotesAPI.deleteVirtualFolder requires deleteNotes and the confirmed note count');
        }
        return this._apiCall(CONFIG.API.VIRTUAL_FOLDERS.DELETE, {
            method: 'POST', body: JSON.stringify({ folder, deleteNotes, expectedNoteCount }),
        });
    },

    // How many notes deleting the folder's notes would delete, and the files that go with them:
    // { noteCount, fileCount, fileBytes } (Delete Folder's checkbox).
    async countVirtualFolderNotes(folder) {
        return this._apiCall(CONFIG.API.VIRTUAL_FOLDERS.NOTES, {
            method: 'POST', body: JSON.stringify({ folder, clientId: ModeContext.clientId }),
        });
    },

    // A root note dragged onto a folder ('' the tree's top): in exactly that folder, one undo step.
    async fileNoteInVirtualFolder(noteId, folder) {
        if (typeof noteId !== 'string' || noteId === '' || typeof folder !== 'string') {
            throw new Error('NotesAPI.fileNoteInVirtualFolder requires the note and the folder');
        }
        return this._apiCall(CONFIG.API.VIRTUAL_FOLDERS.FILE_NOTE, {
            method: 'POST', isUserChange: true, body: JSON.stringify({ noteId, folder }),
        });
    },

    // What importing would do (the import wizard's summary), before anything is written.
    // An import's choices: { source, folderPath, splitMode, contentFormat, prefixFolder (the
    // folder everything goes under, as typed; '' for none; an existing one is added to), and a folder of
    // files' checklist: excludedGroups (the kinds unticked), excludedFiles and includedFiles
    // (files ticked against their kind), keepsMarkdownAsFiles; [] and false for the others }.
    _importBody(choices, caller) {
        const {
            source, folderPath, splitMode, contentFormat, prefixFolder, excludedGroups, excludedFiles, includedFiles,
            keepsMarkdownAsFiles, compressesImages, imageLongestSide, folderName, changedSince, earlierNotes,
        } = choices;
        if (typeof source !== 'string' || typeof folderPath !== 'string' || folderPath.length === 0
            || typeof splitMode !== 'string' || typeof contentFormat !== 'string'
            || typeof prefixFolder !== 'string'
            || !Array.isArray(excludedGroups) || !Array.isArray(excludedFiles) || !Array.isArray(includedFiles)
            || typeof keepsMarkdownAsFiles !== 'boolean' || typeof compressesImages !== 'boolean' || !Number.isInteger(imageLongestSide)
            || typeof folderName !== 'string' || typeof changedSince !== 'string' || typeof earlierNotes !== 'string') {
            throw new Error(`NotesAPI.${caller} requires every import choice`);
        }
        return JSON.stringify({
            source, folderPath, splitMode, contentFormat, prefixFolder, excludedGroups, excludedFiles, includedFiles,
            keepsMarkdownAsFiles, compressesImages, imageLongestSide, folderName, changedSince, earlierNotes,
        });
    },

    // A folder of files grouped by type for the import's checklist, before anything is copied.
    // changedSince: only the files changed on or after that day ('2026-11-01'; '' for all).
    async scanImportFolder(folderPath, changedSince) {
        if (typeof folderPath !== 'string' || folderPath.length === 0 || typeof changedSince !== 'string') {
            throw new Error('NotesAPI.scanImportFolder requires the folder and the day its files changed since');
        }
        return this._apiCall(CONFIG.API.IMPORT.SCAN, { method: 'POST', body: JSON.stringify({ folderPath, changedSince }) });
    },

    // A dropped folder's checklist, from the browser's list of its files ([{ path, size }]):
    // nothing is sent but the list (desktop-drops-into-folders.md §4).
    async scanImportListing(files) {
        if (!Array.isArray(files)) {
            throw new Error('NotesAPI.scanImportListing requires the files');
        }
        return this._apiCall(CONFIG.API.IMPORT.SCAN_LISTING, { method: 'POST', body: JSON.stringify({ files }) });
    },

    // A holding folder for a dropped folder's ticked files: { uploadId, folderPath }.
    async startImportUpload() {
        return this._apiCall(CONFIG.API.IMPORT.UPLOADS, { method: 'POST', body: JSON.stringify({}) });
    },

    // One ticked file, at its path in the dropped folder, with the date it was last changed:
    // its notes are dated by it, and "Changed since" reads it.
    async uploadImportFile(uploadId, path, file) {
        if (typeof uploadId !== 'string' || typeof path !== 'string' || !(file instanceof File)) {
            throw new Error('NotesAPI.uploadImportFile requires the upload, the path and the file');
        }
        // A few at a time, as previews loading meanwhile are (file-transfer-slots.js).
        const { response, answer } = await inTransferSlot(async () => {
            const formData = new FormData();
            formData.append('path', path);
            formData.append('modified', String(file.lastModified));
            formData.append('file', file);
            const sent = await fetch(CONFIG.API.IMPORT.UPLOAD_FILE(uploadId), {
                method: 'POST', headers: buildAuthHeaders(false), body: formData,
            });
            if (!sent.ok) return { response: sent, answer: null };
            return { response: sent, answer: await sent.json() };
        });
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`Import upload failed: ${response.status} ${response.statusText}`);
        }
        return answer;
    },

    // The work the server does beside the requests: [{ key, label, done, total }].
    async fetchBackgroundWork() {
        return this._apiCall(CONFIG.API.IMPORT.BACKGROUND_WORK, { method: 'GET' });
    },

    // What a folder copied up from the browser holds for the source: { fileCount, imageCount }.
    async countImportUpload(uploadId, source) {
        if (typeof uploadId !== 'string' || typeof source !== 'string') {
            throw new Error('NotesAPI.countImportUpload requires the upload and the source');
        }
        return this._apiCall(CONFIG.API.IMPORT.UPLOAD_COUNTS(uploadId), { method: 'POST', body: JSON.stringify({ source }) });
    },

    async discardImportUpload(uploadId) {
        return this._apiCall(CONFIG.API.IMPORT.DISCARD_UPLOAD(uploadId), { method: 'POST', body: JSON.stringify({}) });
    },

    // The images an import would compress: { imageCount, imageBytes, compressedBytes } (about).
    async estimateImportImages(choices) {
        return this._apiCall(CONFIG.API.IMPORT.IMAGES, { method: 'POST', body: this._importBody(choices, 'estimateImportImages') });
    },

    async previewImport(choices) {
        return this._apiCall(CONFIG.API.IMPORT.PREVIEW, { method: 'POST', body: this._importBody(choices, 'previewImport') });
    },

    async importFolder(choices) {
        return this._apiCall(CONFIG.API.IMPORT.FOLDER, { method: 'POST', body: this._importBody(choices, 'importFolder') });
    },

    // A browser's bookmarks export (docs/design/bookmark-import.md): what importing it
    // would do ({ prefixFolder, bookmarkCount, folderCount, folderTagCount, leftOut: [[title, why]] }),
    // and the import itself ({ noteCount, sourceTag }). fileText: the file as the browser read it.
    async previewBookmarkImport({ fileText, prefixFolder }) {
        if (typeof fileText !== 'string' || fileText.length === 0 || typeof prefixFolder !== 'string') {
            throw new Error('NotesAPI.previewBookmarkImport requires the file\'s text and the folder');
        }
        return this._apiCall(CONFIG.API.IMPORT.BOOKMARKS_PREVIEW, { method: 'POST', body: JSON.stringify({ fileText, prefixFolder }) });
    },

    async importBookmarks({ fileText, prefixFolder }) {
        if (typeof fileText !== 'string' || fileText.length === 0 || typeof prefixFolder !== 'string') {
            throw new Error('NotesAPI.importBookmarks requires the file\'s text and the folder');
        }
        return this._apiCall(CONFIG.API.IMPORT.BOOKMARKS, {
            method: 'POST', body: JSON.stringify({ fileText, prefixFolder }),
        });
    },

    // A MetaList export held on the server (startImportUpload, then uploadImportFile as
    // export.html): what it holds and what its import offers (import_metalist_export.summarize).
    async previewMetalistImport(uploadId) {
        if (typeof uploadId !== 'string' || uploadId === '') {
            throw new Error('NotesAPI.previewMetalistImport requires the upload');
        }
        return this._apiCall(CONFIG.API.IMPORT.METALIST_PREVIEW, { method: 'POST', body: JSON.stringify({ uploadId }) });
    },

    // Which incoming tags the vault already has, named as chosen: { overlappingTags, overlappingTagCount }.
    async metalistImportNaming({ uploadId, naming, namingText }) {
        if (typeof uploadId !== 'string' || typeof naming !== 'string' || typeof namingText !== 'string') {
            throw new Error('NotesAPI.metalistImportNaming requires the upload and the naming');
        }
        return this._apiCall(CONFIG.API.IMPORT.METALIST_NAMING, { method: 'POST', body: JSON.stringify({ uploadId, naming, namingText }) });
    },

    // { importedNotes, replacedNotes, unchangedNotes, files, rules, sourceTag }.
    async importMetalistExport({ uploadId, level, naming, namingText, again }) {
        if ([uploadId, level, naming, namingText, again].some((value) => typeof value !== 'string')) {
            throw new Error('NotesAPI.importMetalistExport requires the upload and every choice');
        }
        return this._apiCall(CONFIG.API.IMPORT.METALIST, {
            method: 'POST', body: JSON.stringify({ uploadId, level, naming, namingText, again }),
        });
    },

    // The folder a typed name makes ({ folder: cleaned, '' for none; exists; problem;
    // importedBefore: when the folder named folderName last came into it, '' for never }).
    async checkImportPrefixFolder(name, folderName) {
        if (typeof name !== 'string' || typeof folderName !== 'string') {
            throw new Error('NotesAPI.checkImportPrefixFolder requires the typed name and the folder coming in');
        }
        return this._apiCall(CONFIG.API.IMPORT.PREFIX_FOLDER, { method: 'POST', body: JSON.stringify({ name, folderName }) });
    },

    async unformatNote(noteId) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.unformatNote requires noteId string');
        }
        return this._apiCall(CONFIG.API.NOTES.UNFORMAT(noteId), {
            method: 'POST',
            isUserChange: true,
        });
    },

    async resizeImage(noteId, sourceKind, occurrenceIndex, action) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.resizeImage requires noteId string');
        }
        if (sourceKind !== 'inline' && sourceKind !== 'file') {
            throw new Error('NotesAPI.resizeImage requires inline or file sourceKind');
        }
        if (!Number.isInteger(occurrenceIndex) || occurrenceIndex < 0) {
            throw new Error('NotesAPI.resizeImage requires non-negative occurrenceIndex');
        }
        if (action !== 'bigger' && action !== 'smaller' && action !== 'reset') {
            throw new Error('NotesAPI.resizeImage requires bigger, smaller, or reset action');
        }
        return this._apiCall(CONFIG.API.NOTES.RESIZE_IMAGE(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ sourceKind, occurrenceIndex, action }),
        });
    },

    // Convert to Note: the text or Markdown file's card that is the note's occurrenceIndex-th
    // reference becomes the file's text (docs/ready-to-build/files-shown-not-copied.md §6).
    async convertFileToNote(noteId, fileId, occurrenceIndex) {
        if (typeof noteId !== 'string' || noteId.length === 0 || typeof fileId !== 'string' || fileId.length === 0) {
            throw new Error('NotesAPI.convertFileToNote requires the note id and the file id');
        }
        if (!Number.isInteger(occurrenceIndex) || occurrenceIndex < 0) {
            throw new Error('NotesAPI.convertFileToNote requires non-negative occurrenceIndex');
        }
        return this._apiCall(CONFIG.API.NOTES.CONVERT_FILE_TO_NOTE(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ fileId, occurrenceIndex }),
        });
    },

    // The size each inline image shows at in the editor, for unsaved text and tags.
    async fetchEditingImageSizes(noteId, content, tags) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.fetchEditingImageSizes requires noteId string');
        }
        if (typeof content !== 'string' || typeof tags !== 'string') {
            throw new Error('NotesAPI.fetchEditingImageSizes requires content and tags strings');
        }
        const payload = await this._apiCall(CONFIG.API.NOTES.EDITING_IMAGE_SIZES(noteId), {
            method: 'POST',
            body: JSON.stringify({ content, tags }),
        });
        if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.factors)) {
            throw new Error('Editing image sizes response must list factors');
        }
        return payload.factors;
    },

    async runShell(noteId, timeoutSeconds) {
        if (!noteId) {
            throw new Error('runShell requires noteId');
        }
        if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 0) {
            throw new Error('runShell requires non-negative integer timeoutSeconds');
        }
        const body = { timeoutSeconds };

        return this._apiCall(CONFIG.API.NOTES.RUN_SHELL(noteId), {
            method: 'POST',
            body: JSON.stringify(body)
        });
    },

    async getShellRun(noteId, runId) {
        if (!noteId) {
            throw new Error('getShellRun requires noteId');
        }
        if (!runId) {
            throw new Error('getShellRun requires runId');
        }

        return this._apiCall(CONFIG.API.NOTES.RUN_SHELL_STATUS(noteId, runId), {
            method: 'GET',
        });
    },

    async moveNote(noteId, siblingId, position, newParentId) {
        const body = {
            sibling_id: siblingId,
            position: position?.toUpperCase(),
            tab_id: ModeContext.activeTabId,
        };

        if (newParentId !== undefined) {
            body.new_parent_id = newParentId;
        }

        return this._apiCall(CONFIG.API.NOTES.MOVE(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body)
        });
    },

    async deleteNote(noteId) {
        return this._apiCall(CONFIG.API.NOTES.DELETE(noteId), { method: 'DELETE', isUserChange: true });
    },

    async collapseNote(noteId) {
        return this._apiCall(CONFIG.API.NOTES.COLLAPSE(noteId), {
            method: 'POST',
            isUserChange: true,
        });
    },

    async expandNote(noteId) {
        return this._apiCall(CONFIG.API.NOTES.EXPAND(noteId), {
            method: 'POST',
            isUserChange: true,
        });
    },

    async setCollapsedBulk(noteIds, collapsed) {
        if (!Array.isArray(noteIds)) {
            throw new Error('NotesAPI.setCollapsedBulk requires noteIds array');
        }
        for (const noteId of noteIds) {
            if (typeof noteId !== 'string' || noteId.length === 0) {
                throw new Error('NotesAPI.setCollapsedBulk requires noteIds to be non-empty strings');
            }
        }
        if (typeof collapsed !== 'boolean') {
            throw new Error('NotesAPI.setCollapsedBulk requires collapsed boolean');
        }

        const body = {
            note_ids: noteIds,
            collapsed: collapsed,
        };

        return this._apiCall(CONFIG.API.NOTES.SET_COLLAPSED_BULK, {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body),
        });
    },

    async setCollapsedInContext(searchQuery, collapsed, recursive) {
        if (typeof searchQuery !== 'string') {
            throw new Error('NotesAPI.setCollapsedInContext requires searchQuery string');
        }
        if (typeof collapsed !== 'boolean') {
            throw new Error('NotesAPI.setCollapsedInContext requires collapsed boolean');
        }
        if (typeof recursive !== 'boolean') {
            throw new Error('NotesAPI.setCollapsedInContext requires recursive boolean');
        }

        const body = {
            search_query: searchQuery,
            collapsed: collapsed,
            recursive: recursive,
        };

        return this._apiCall(CONFIG.API.NOTES.SET_COLLAPSED_IN_CONTEXT, {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body),
        });
    },

    async setCollapsedSubtree(noteId, collapsed) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.setCollapsedSubtree requires noteId string');
        }
        if (typeof collapsed !== 'boolean') {
            throw new Error('NotesAPI.setCollapsedSubtree requires collapsed boolean');
        }
        return this._apiCall(CONFIG.API.NOTES.SET_COLLAPSED_SUBTREE(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ collapsed }),
        });
    },

    async undo() {
        const undoContext = captureUndoContext();
        const url = `${CONFIG.API.NOTES.UNDO}?client_id=${encodeURIComponent(ModeContext.clientId)}&undoContext=${encodeURIComponent(undoContext)}`;
        return this._apiCall(url, { method: 'POST', isUserChange: true });
    },

    async redo() {
        const undoContext = captureUndoContext();
        const url = `${CONFIG.API.NOTES.REDO}?client_id=${encodeURIComponent(ModeContext.clientId)}&undoContext=${encodeURIComponent(undoContext)}`;
        return this._apiCall(url, { method: 'POST', isUserChange: true });
    },

    async recordNoteInteraction(noteId, interactionType) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.recordNoteInteraction requires noteId string');
        }
        if (typeof interactionType !== 'string' || interactionType.length === 0) {
            throw new Error('NotesAPI.recordNoteInteraction requires interactionType string');
        }
        const body = {
            noteId,
            interactionType,
        };
        return this._apiCall(CONFIG.API.NOTES.TAG_INTERACTIONS, {
            method: 'POST',
            body: JSON.stringify(body),
        });
    },

    async recordSearchSuggestionSelection(tag) {
        if (typeof tag !== 'string' || tag.length === 0) {
            throw new Error('NotesAPI.recordSearchSuggestionSelection requires tag string');
        }
        return this._apiCall(CONFIG.API.NOTES.SEARCH_SUGGESTION_INTERACTION, {
            method: 'POST',
            body: JSON.stringify({ tag }),
        });
    },

    async recordTabSearchSelection(searchQuery) {
        if (typeof searchQuery !== 'string') {
            throw new Error('NotesAPI.recordTabSearchSelection requires searchQuery string');
        }
        return this._apiCall(CONFIG.API.NOTES.TAB_SEARCH_INTERACTION, {
            method: 'POST',
            body: JSON.stringify({ searchQuery }),
        });
    },

    async resetSearchSuggestionHistory() {
        return this._apiCall(CONFIG.API.NOTES.TAG_INTERACTIONS, {
            method: 'DELETE',
        });
    },

    async getMemoryUsage() {
        return this._apiCall(CONFIG.API.NOTES.MEMORY_USAGE, {
            method: 'GET',
        });
    },

    async getMemoryBreakdown() {
        return this._apiCall(CONFIG.API.NOTES.MEMORY_BREAKDOWN, {
            method: 'GET',
        });
    },

    async getSearchSuggestionStatistics() {
        return this._apiCall(CONFIG.API.NOTES.TAG_INTERACTIONS, {
            method: 'GET',
        });
    },

    getNoteElement(noteId) {
        const noteElement = findNoteElement(noteId);
        if (!noteElement) {
            throw new Error(`Note not found: ${noteId}`);
        }
        return noteElement;
    },

    async fetchView(noteId, searchQuery, tabId, visibleRootRange, startAtListEnd, viewTiming, searchInput, change) {
        if (typeof noteId === 'undefined') {
            throw new Error('NotesAPI.fetchView requires noteId (use null when not editing)');
        }
        if (typeof searchQuery === 'undefined') {
            throw new Error('NotesAPI.fetchView requires searchQuery (use null when empty)');
        }
        if (typeof tabId !== 'string') {
            throw new Error('NotesAPI.fetchView requires tabId string');
        }
        if (!visibleRootRange || typeof visibleRootRange !== 'object'
            || typeof visibleRootRange.topRootId === 'undefined'
            || typeof visibleRootRange.bottomRootId === 'undefined') {
            throw new Error('NotesAPI.fetchView requires visibleRootRange {topRootId, bottomRootId} (null when unknown)');
        }
        if (typeof startAtListEnd !== 'boolean') {
            throw new Error('NotesAPI.fetchView requires startAtListEnd boolean');
        }
        const payload = {
            clientId: ModeContext.clientId,
            editingNoteId: noteId,
            findRevealNoteId: ModeContext.findRevealNoteId,
            search: searchQuery,
            tabId,
            isUntaggedView: ModeContext.isUntaggedView,
            // The server keeps this tab's warm view, so the browser sends only
            // where it is. A tab holding no view (fresh, or reset locally)
            // gets its initial window instead of a diff.
            tabViewEmpty: ModeContext.getTabNoteHashCount(tabId) === 0,
            visibleTopRootId: visibleRootRange.topRootId,
            visibleBottomRootId: visibleRootRange.bottomRootId,
            // Go to Bottom: the band that ends at the view's last root.
            startAtListEnd,
            // The edited note is edited in a floating window (editing-surface.js).
            editingInWindow: noteId !== null && isEditingInWindow(),
        };

        if (change) return this.fetchChangeView(payload, change);

        const savesSearch = typeof searchInput === 'string';
        if (savesSearch) payload.searchInput = searchInput;
        const response = await this._apiCall(CONFIG.API.NOTES.VIEW, {
            method: 'POST',
            viewTiming,
            headers: EDITOR_PAGE_HEADERS,
            // A combined search carries a change ID so a lost answer cannot replay its write.
            repeatsSafely: !savesSearch,
            body: JSON.stringify(payload)
        });

        return response;
    },

    // A change and the list after it in one request (docs/design/differential-view-protocol.md,
    // "A change and its view in one request"): the view request with the change's own fields,
    // sent to the change's route. foldChange, moveChange and their neighbours build `change`.
    async fetchChangeView(payload, change) {
        if (change === null || typeof change !== 'object' || typeof change.url !== 'string'
            || change.fields === null || typeof change.fields !== 'object') {
            throw new Error('NotesAPI.fetchChangeView requires a change with its url and fields');
        }
        return this._apiCall(change.url, {
            method: 'POST',
            isUserChange: true,
            headers: EDITOR_PAGE_HEADERS,
            body: JSON.stringify({ ...payload, ...change.fields }),
        });
    },

    foldChange({ noteId, collapsed, recordInteraction }) {
        return { url: CONFIG.API.NOTES.TOGGLE_VIEW(noteId), fields: { collapsed, recordInteraction } };
    },

    // Before or after a sibling, under the same parent or a new one (null: a root).
    moveChange({ noteId, siblingId, position, newParentId, recordInteraction }) {
        if (typeof siblingId !== 'string' || siblingId.length === 0) {
            throw new Error('NotesAPI.moveChange requires siblingId string');
        }
        if (position !== 'BEFORE' && position !== 'AFTER') {
            throw new Error('NotesAPI.moveChange position must be BEFORE or AFTER');
        }
        if (newParentId !== null && typeof newParentId !== 'string') {
            throw new Error('NotesAPI.moveChange requires newParentId string or null');
        }
        return {
            url: CONFIG.API.NOTES.MOVE_VIEW(noteId),
            fields: { sibling_id: siblingId, position, new_parent_id: newParentId, recordInteraction },
        };
    },

    // To the top ('top') or the bottom ('bottom') of its siblings, or of the view's roots for a root.
    moveToEdgeChange({ noteId, edge, searchQuery, recordInteraction }) {
        if (edge !== 'top' && edge !== 'bottom') {
            throw new Error('NotesAPI.moveToEdgeChange edge must be top or bottom');
        }
        if (searchQuery !== null && typeof searchQuery !== 'string') {
            throw new Error('NotesAPI.moveToEdgeChange requires searchQuery string or null');
        }
        const url = edge === 'top' ? CONFIG.API.NOTES.MOVE_TO_TOP_VIEW(noteId) : CONFIG.API.NOTES.MOVE_TO_BOTTOM_VIEW(noteId);
        return { url, fields: { search_query: searchQuery, recordInteraction } };
    },

    indentChange({ noteId, visiblePrevId, recordInteraction }) {
        if (typeof visiblePrevId !== 'string' || visiblePrevId.length === 0) {
            throw new Error('NotesAPI.indentChange requires visiblePrevId string');
        }
        return { url: CONFIG.API.NOTES.INDENT_VIEW(noteId), fields: { visible_prev_id: visiblePrevId, recordInteraction } };
    },

    outdentChange({ noteId, searchQuery, recordInteraction }) {
        if (searchQuery !== null && typeof searchQuery !== 'string') {
            throw new Error('NotesAPI.outdentChange requires searchQuery string or null');
        }
        return { url: CONFIG.API.NOTES.OUTDENT_VIEW(noteId), fields: { search_query: searchQuery, recordInteraction } };
    },

    // A new note, open for editing in the view it comes with. firstVisibleNoteId '': at the true top.
    newTopNoteChange({ firstVisibleNoteId, searchQuery, recordInteraction }) {
        if (typeof firstVisibleNoteId !== 'string') {
            throw new Error('NotesAPI.newTopNoteChange requires firstVisibleNoteId string');
        }
        return {
            url: CONFIG.API.NOTES.NEW_TOP_VIEW,
            fields: { first_visible_note_id: firstVisibleNoteId, search_query: searchQuery, recordInteraction },
        };
    },

    // Beside `noteId`, directly below it ('sibling'), or under it ('child').
    newNoteChange({ noteId, placement, searchQuery, recordInteraction }) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.newNoteChange requires noteId string');
        }
        if (placement !== 'sibling' && placement !== 'child') {
            throw new Error('NotesAPI.newNoteChange placement must be sibling or child');
        }
        const url = placement === 'sibling' ? CONFIG.API.NOTES.NEW_SIBLING_VIEW(noteId) : CONFIG.API.NOTES.NEW_CHILD_VIEW(noteId);
        return { url, fields: { search_query: searchQuery, recordInteraction } };
    },

    deleteChange({ noteId }) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.deleteChange requires noteId string');
        }
        return { url: CONFIG.API.NOTES.DELETE_VIEW(noteId), fields: {} };
    },

    // One step of find in the list (docs/ui/find.md): the notes text occurs in, from a
    // root position forward or before it backward.
    async findInList({ tabId, search, isUntaggedView, text, fromRootIndex, direction }) {
        if (typeof tabId !== 'string' || tabId.length === 0) {
            throw new Error('NotesAPI.findInList requires tabId');
        }
        if (typeof text !== 'string' || text.trim() === '') {
            throw new Error('NotesAPI.findInList requires text');
        }
        if (!Number.isInteger(fromRootIndex) || fromRootIndex < 0) {
            throw new Error('NotesAPI.findInList requires a root index');
        }
        if (direction !== 'forward' && direction !== 'backward') {
            throw new Error('NotesAPI.findInList direction must be forward or backward');
        }
        return this._apiCall(CONFIG.API.NOTES.FIND, {
            method: 'POST',
            body: JSON.stringify({ tabId, search, isUntaggedView, text, fromRootIndex, direction }),
        });
    },

    // The snippet find shows under a file's card when it stops on the file: { snippet }.
    async fetchFindFileSnippet(fileId, text) {
        if (typeof fileId !== 'string' || fileId.length === 0) {
            throw new Error('NotesAPI.fetchFindFileSnippet requires fileId');
        }
        if (typeof text !== 'string' || text.trim() === '') {
            throw new Error('NotesAPI.fetchFindFileSnippet requires text');
        }
        return this._apiCall(CONFIG.API.NOTES.FIND_FILE_SNIPPET, { method: 'POST', body: JSON.stringify({ fileId, text }) });
    },

    async fetchSearchSuggestions(query, windowDays) {
        if (typeof query !== 'string') {
            throw new Error('NotesAPI.fetchSearchSuggestions requires query string');
        }
        if (!Array.isArray(windowDays)) {
            throw new Error('NotesAPI.fetchSearchSuggestions requires windowDays array');
        }
        const payload = { query, windowDays };
        return this._apiCall(CONFIG.API.NOTES.SEARCH_SUGGESTIONS, {
            method: 'POST',
            body: JSON.stringify(payload)
        });
    },

    // Pasted text drawn in a format the "Apply as …" card offers: { html }.
    async fetchFormatPreview(text, tagsText) {
        if (typeof text !== 'string' || typeof tagsText !== 'string') {
            throw new Error('NotesAPI.fetchFormatPreview requires text and tags');
        }
        return this._apiCall(CONFIG.API.NOTES.FORMAT_PREVIEW, {
            method: 'POST',
            body: JSON.stringify({ text, tags_text: tagsText }),
        });
    },

    // The formula, CSV table or Mermaid diagram under the caret while editing: { kind, html, error, hasUnknownCommand, caretRow, diagramSource }.
    async fetchEditPreview(markedContentHtml, tagsText) {
        if (typeof markedContentHtml !== 'string' || typeof tagsText !== 'string') {
            throw new Error('NotesAPI.fetchEditPreview requires the marked content and the tags');
        }
        return this._apiCall(CONFIG.API.NOTES.EDIT_PREVIEW, {
            method: 'POST',
            body: JSON.stringify({ marked_content_html: markedContentHtml, tags_text: tagsText }),
        });
    },

    // About a tag in a note's tag bar (right-click): { lines }.
    async fetchTagDetails(noteId, tag, tagsText, contentHtml) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.fetchTagDetails requires noteId string');
        }
        if (typeof tag !== 'string' || tag.length === 0) {
            throw new Error('NotesAPI.fetchTagDetails requires tag string');
        }
        if (typeof tagsText !== 'string') {
            throw new Error('NotesAPI.fetchTagDetails requires tagsText string');
        }
        if (typeof contentHtml !== 'string') {
            throw new Error('NotesAPI.fetchTagDetails requires contentHtml string');
        }
        const payload = { note_id: noteId, tag, tags_text: tagsText, content_html: contentHtml };
        return this._apiCall(CONFIG.API.NOTES.TAG_DETAILS, {
            method: 'POST',
            body: JSON.stringify(payload),
        });
    },

    // About a tag in the search box (right-click): { lines }.
    async fetchSearchTagDetails(query, tagInfo, windowDays) {
        if (typeof query !== 'string') {
            throw new Error('NotesAPI.fetchSearchTagDetails requires query string');
        }
        if (!tagInfo || typeof tagInfo.tag !== 'string' || !Number.isInteger(tagInfo.start) || !Number.isInteger(tagInfo.end)) {
            throw new Error('NotesAPI.fetchSearchTagDetails requires the tag and its position');
        }
        if (!Array.isArray(windowDays)) {
            throw new Error('NotesAPI.fetchSearchTagDetails requires windowDays array');
        }
        const payload = {
            query,
            tag: tagInfo.tag,
            start: tagInfo.start,
            end: tagInfo.end,
            excluded: tagInfo.prefix === '-',
            windowDays,
        };
        return this._apiCall(CONFIG.API.NOTES.SEARCH_TAG_DETAILS, {
            method: 'POST',
            body: JSON.stringify(payload),
        });
    },

    // search: the search of the list the note is edited in (a tag it excludes is not offered unasked).
    async fetchTagSuggestions(noteId, anchors, explicitTags, prefix, contentHtml, search, signal) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.fetchTagSuggestions requires noteId string');
        }
        if (!Array.isArray(anchors)) {
            throw new Error('NotesAPI.fetchTagSuggestions requires anchors array');
        }
        if (!Array.isArray(explicitTags)) {
            throw new Error('NotesAPI.fetchTagSuggestions requires explicitTags array');
        }
        if (typeof prefix !== 'string') {
            throw new Error('NotesAPI.fetchTagSuggestions requires prefix string');
        }
        if (typeof contentHtml !== 'string') {
            throw new Error('NotesAPI.fetchTagSuggestions requires contentHtml string');
        }
        if (typeof search !== 'string') {
            throw new Error('NotesAPI.fetchTagSuggestions requires search string');
        }
        if (typeof signal !== 'undefined' && (signal === null || typeof signal !== 'object')) {
            throw new Error('NotesAPI.fetchTagSuggestions requires signal object when provided');
        }
        const payload = {
            note_id: noteId,
            anchors: anchors,
            explicit_tags: explicitTags,
            prefix: prefix,
            content_html: contentHtml,
            search: search
        };
        const options = {
            method: 'POST',
            body: JSON.stringify(payload)
        };
        if (typeof signal !== 'undefined') {
            options.signal = signal;
        }
        return this._apiCall(CONFIG.API.NOTES.TAG_SUGGESTIONS, options);
    },

    // Notes to reference for what was typed after `[[` (docs/ui/references.md, "Suggestions").
    // The search context a search link switches to, by its terms (search_links.py): { tabId, found }.
    async searchContextForSearch(search) {
        if (typeof search !== 'string' || search.trim() === '') {
            throw new Error('NotesAPI.searchContextForSearch requires a search');
        }
        return this._apiCall(CONFIG.API.NOTES.SEARCH_CONTEXT_FOR_SEARCH, {
            method: 'POST',
            body: JSON.stringify({ search }),
        });
    },

    async fetchReferenceSuggestions(query, editingNoteId, signal) {
        if (typeof query !== 'string') {
            throw new Error('NotesAPI.fetchReferenceSuggestions requires query string');
        }
        if (typeof editingNoteId !== 'string' || editingNoteId === '') {
            throw new Error('NotesAPI.fetchReferenceSuggestions requires editingNoteId');
        }
        if (signal === null || typeof signal !== 'object') {
            throw new Error('NotesAPI.fetchReferenceSuggestions requires an AbortSignal');
        }
        return this._apiCall(CONFIG.API.NOTES.REFERENCE_SUGGESTIONS, {
            method: 'POST',
            body: JSON.stringify({ query: query, editing_note_id: editingNoteId, ...this.viewScope() }),
            signal: signal
        });
    },

    // The lines of the note named before a `#` in the `[[` list, narrowed by the words after it:
    // { noteId ('' when no note is named), firstLine, lines: [{ text, isHeading }] }.
    async fetchReferenceLines(noteQuery, lineQuery, editingNoteId, signal) {
        if (typeof noteQuery !== 'string' || typeof lineQuery !== 'string') {
            throw new Error('NotesAPI.fetchReferenceLines requires the text before and after the #');
        }
        if (typeof editingNoteId !== 'string' || editingNoteId === '') {
            throw new Error('NotesAPI.fetchReferenceLines requires editingNoteId');
        }
        if (signal === null || typeof signal !== 'object') {
            throw new Error('NotesAPI.fetchReferenceLines requires an AbortSignal');
        }
        return this._apiCall(CONFIG.API.NOTES.REFERENCE_LINES, {
            method: 'POST',
            body: JSON.stringify({ note_query: noteQuery, line_query: lineQuery, editing_note_id: editingNoteId, ...this.viewScope() }),
            signal: signal
        });
    },

    // Retry failed link titles: progress (status "idle" before any run), start, stop.
    async getLinkTitleRetry() {
        return this._apiCall(CONFIG.API.NOTES.LINK_TITLE_RETRY, { method: 'GET' });
    },

    async startLinkTitleRetry() {
        return this._apiCall(CONFIG.API.NOTES.LINK_TITLE_RETRY, { method: 'POST' });
    },

    async stopLinkTitleRetry() {
        return this._apiCall(CONFIG.API.NOTES.LINK_TITLE_RETRY_STOP, { method: 'POST' });
    },

    async fetchBacklinks(noteId, searchQuery) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.fetchBacklinks requires noteId string');
        }
        if (searchQuery !== null && typeof searchQuery !== 'string') {
            throw new Error('NotesAPI.fetchBacklinks requires searchQuery string or null');
        }
        let url = CONFIG.API.NOTES.BACKLINKS(noteId);
        if (typeof searchQuery === 'string' && searchQuery.length > 0) {
            url = `${url}?search=${encodeURIComponent(searchQuery)}`;
        }
        return this._apiCall(url, {
            method: 'GET',
        });
    },

    // Where one step up ('up') or down ('down') puts a note, read from the list as shown: past
    // the sibling next to it, under the same parent. Null: no sibling on that side.
    siblingStep(noteId, direction) {
        if (direction !== 'up' && direction !== 'down') {
            throw new Error('NotesAPI.siblingStep direction must be up or down');
        }
        const noteElement = this.getNoteElement(noteId);
        const sibling = direction === 'up' ? noteElement.previousElementSibling : noteElement.nextElementSibling;
        if (!sibling || !sibling.classList.contains(CONFIG.CLASSES.NOTE)) {
            return null;
        }

        const parentId = noteElement.dataset.parentId;
        let parentIdOrNull = null;
        if (typeof parentId === 'string' && parentId.length > 0) {
            parentIdOrNull = parentId;
        }
        return {
            siblingId: DOMUtils.getNoteId(sibling),
            position: direction === 'up' ? 'BEFORE' : 'AFTER',
            newParentId: parentIdOrNull,
        };
    },

    async moveNoteUp(noteId) {
        const step = this.siblingStep(noteId, 'up');
        if (step === null) return { status: 'noop' };
        return await this.moveNote(noteId, step.siblingId, step.position, step.newParentId);
    },

    async moveNoteDown(noteId) {
        const step = this.siblingStep(noteId, 'down');
        if (step === null) return { status: 'noop' };
        return await this.moveNote(noteId, step.siblingId, step.position, step.newParentId);
    },

    async moveNoteToTop(noteId, searchQuery) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.moveNoteToTop requires noteId string');
        }
        if (searchQuery !== null && typeof searchQuery !== 'string') {
            throw new Error('NotesAPI.moveNoteToTop requires searchQuery string or null');
        }
        const body = {
            search_query: searchQuery,
            tab_id: ModeContext.activeTabId,
        };
        return this._apiCall(CONFIG.API.NOTES.MOVE_TO_TOP(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body),
        });
    },

    async moveNoteToBottom(noteId, searchQuery) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.moveNoteToBottom requires noteId string');
        }
        if (searchQuery !== null && typeof searchQuery !== 'string') {
            throw new Error('NotesAPI.moveNoteToBottom requires searchQuery string or null');
        }
        return this._apiCall(CONFIG.API.NOTES.MOVE_TO_BOTTOM(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify({ search_query: searchQuery, tab_id: ModeContext.activeTabId }),
        });
    },

    async prioritize(tag, direction, searchQuery) {
        if (typeof tag !== 'string' || tag.length === 0) {
            throw new Error('NotesAPI.prioritize requires tag string');
        }
        if (typeof direction !== 'string' || direction.length === 0) {
            throw new Error('NotesAPI.prioritize requires direction string');
        }
        if (searchQuery !== null && typeof searchQuery !== 'string') {
            throw new Error('NotesAPI.prioritize requires searchQuery string or null');
        }
        const body = {
            tag,
            direction,
            search_query: searchQuery,
            tab_id: ModeContext.activeTabId,
        };
        return this._apiCall(CONFIG.API.NOTES.PRIORITIZE, {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body),
        });
    },

    async alphabetizeRootNotes(direction, searchQuery) {
        if (typeof direction !== 'string' || direction.length === 0) {
            throw new Error('NotesAPI.alphabetizeRootNotes requires direction string');
        }
        if (searchQuery !== null && typeof searchQuery !== 'string') {
            throw new Error('NotesAPI.alphabetizeRootNotes requires searchQuery string or null');
        }
        const body = {
            direction,
            search_query: searchQuery,
            tab_id: ModeContext.activeTabId,
        };
        return this._apiCall(CONFIG.API.NOTES.ALPHABETIZE_ROOT_NOTES, {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body),
        });
    },

    async resetUpdatedAtToCreatedAt(searchQuery) {
        if (searchQuery !== null && typeof searchQuery !== 'string') {
            throw new Error('NotesAPI.resetUpdatedAtToCreatedAt requires searchQuery string or null');
        }
        const body = {
            search_query: searchQuery,
            tab_id: ModeContext.activeTabId,
        };
        return this._apiCall(CONFIG.API.NOTES.RESET_UPDATED_AT_TO_CREATED_AT, {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body),
        });
    },

    async indentNote(noteId, visiblePrevId) {
        if (typeof visiblePrevId !== 'string' || visiblePrevId.length === 0) {
            throw new Error('NotesAPI.indentNote requires visiblePrevId string');
        }
        const body = {
            visible_prev_id: visiblePrevId,
        };
        return this._apiCall(CONFIG.API.NOTES.INDENT(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body)
        });
    },

    async outdentNote(noteId, searchQuery) {
        const body = {
            search_query: searchQuery,
        };
        return this._apiCall(CONFIG.API.NOTES.OUTDENT(noteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body)
        });
    },

    async copyNote(noteId) {
        return this._apiCall(CONFIG.API.NOTES.COPY(noteId), {
            method: 'POST'
        });
    },

    async getNoteFullscreen(noteId) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('NotesAPI.getNoteFullscreen requires noteId string');
        }
        const response = await this._apiCall(CONFIG.API.NOTES.FULLSCREEN(noteId), {
            method: 'GET',
        });
        if (response === null || typeof response !== 'object') {
            throw new Error('Note fullscreen response must be an object');
        }
        if (typeof response.html !== 'string' || response.html.length === 0) {
            throw new Error('Note fullscreen response must include non-empty html');
        }
        return response;
    },

    async getFloatingNote(noteId, revision) {
        if (typeof noteId !== 'string' || noteId.length === 0 || typeof revision !== 'string') {
            throw new Error('getFloatingNote requires noteId and revision strings');
        }
        return this._apiCall(`${CONFIG.API.NOTES.FLOATING(noteId)}?revision=${encodeURIComponent(revision)}`, {
            method: 'GET',
        });
    },

    // A floating window while one of its notes is edited: its notes as the list draws them, the
    // edited one drawn for editing; status 'outside' once that note has left the window.
    async getFloatingNoteEditing(windowNoteId, editingNoteId) {
        if (typeof windowNoteId !== 'string' || windowNoteId.length === 0 || typeof editingNoteId !== 'string' || editingNoteId.length === 0) {
            throw new Error('getFloatingNoteEditing requires the window\'s note and the edited note');
        }
        return this._apiCall(`${CONFIG.API.NOTES.FLOATING(windowNoteId)}/editing?editingNoteId=${encodeURIComponent(editingNoteId)}`, {
            method: 'GET',
        });
    },

    // A reference's preview card: the top of the note as the list draws it, or
    // status 'deleted' with no markup for a note that is not there.
    async getReferencePreview(noteId) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('getReferencePreview requires a noteId string');
        }
        const response = await this._apiCall(CONFIG.API.NOTES.PREVIEW(noteId), { method: 'GET' });
        if (response === null || typeof response !== 'object' || typeof response.html !== 'string'
            || !['ready', 'deleted'].includes(response.status) || (response.status === 'ready') !== (response.html.length > 0)) {
            throw new Error('Invalid reference preview response');
        }
        return response;
    },

    async exportCurrentViewAsHtml(theme, options) {
        if (theme !== 'dark' && theme !== 'light') {
            throw new Error("NotesAPI.exportCurrentViewAsHtml requires theme 'dark' or 'light'");
        }
        if (options === null || typeof options !== 'object') {
            throw new Error('NotesAPI.exportCurrentViewAsHtml requires options object');
        }
        const { noteId, includeCredentials, includeFiles, includeData, includeRules, includeLinkedNotes, title } = options;
        if (noteId !== null && (typeof noteId !== 'string' || noteId.length === 0)) {
            throw new Error('NotesAPI.exportCurrentViewAsHtml requires noteId string or null');
        }
        if (typeof includeCredentials !== 'boolean' || typeof includeFiles !== 'boolean' || typeof title !== 'string') {
            throw new Error('NotesAPI.exportCurrentViewAsHtml requires includeCredentials and includeFiles booleans and title string');
        }
        if (typeof includeData !== 'boolean' || typeof includeRules !== 'boolean' || typeof includeLinkedNotes !== 'boolean') {
            throw new Error('NotesAPI.exportCurrentViewAsHtml requires includeData, includeRules and includeLinkedNotes booleans');
        }
        const { response, filename } = await this._fetchExportDocument({
            theme, noteId, purpose: 'download', title, includeCredentials, includeFiles, includeData, includeRules, includeLinkedNotes,
        });
        // Kept as it arrives, never as one text: a page that carries its files can be large.
        const blob = await response.blob();
        requireStandaloneExport(await blob.slice(0, EXPORT_HEAD_BYTES).text());
        return { blob: new Blob([blob], { type: 'text/html' }), filename };
    },

    // Print: the same document, light, without collapse arrows, carrying title. Paper has no
    // links to follow: a print never adds the notes its links go to.
    async fetchPrintDocument(noteId, { title, includeCredentials }) {
        if (noteId !== null && (typeof noteId !== 'string' || noteId.length === 0)) {
            throw new Error('NotesAPI.fetchPrintDocument requires noteId string or null');
        }
        if (typeof title !== 'string' || typeof includeCredentials !== 'boolean') {
            throw new Error('NotesAPI.fetchPrintDocument requires title string and includeCredentials boolean');
        }
        // Paper is read, not imported: a print carries no MetaList data.
        const { response } = await this._fetchExportDocument({
            theme: 'light', noteId, purpose: 'print', title, includeCredentials, includeFiles: false, includeData: false,
            includeRules: false, includeLinkedNotes: false,
        });
        const htmlText = await response.text();
        requireStandaloneExport(htmlText);
        if (htmlText.includes('id="login-page"') || htmlText.includes('id="main-app"')) {
            throw new Error('HTML export response included app shell markup');
        }
        return htmlText;
    },

    // What an export or print of a note (with its children) or of the view holds, for its
    // dialog: the title it starts with, how many passwords and usernames it shows, the files a
    // download would carry, whether a note has a tag of its own, and how many notes its links go
    // to that are not in it. withLinkedNotes says the same of the page with those notes included.
    async fetchExportSummary(noteId) {
        if (noteId !== null && (typeof noteId !== 'string' || noteId.length === 0)) {
            throw new Error('NotesAPI.fetchExportSummary requires noteId string or null');
        }
        const { tabId, searchQuery } = this._exportViewScope();
        const params = new URLSearchParams();
        params.set('search_query', searchQuery);
        params.set('tab_id', tabId);
        params.set('is_untagged_view', ModeContext.isUntaggedView ? 'true' : 'false');
        if (noteId !== null) {
            params.set('note_id', noteId);
        }
        const payload = await this._apiCall(`${CONFIG.API.NOTES.EXPORT_SUMMARY}?${params.toString()}`, { method: 'GET' });
        if (!payload || typeof payload.title !== 'string' || !Number.isInteger(payload.linked_note_count)) {
            throw new Error('Export summary response missing title or linked_note_count');
        }
        return {
            title: payload.title,
            ...exportHoldings(payload),
            linkedNoteCount: payload.linked_note_count,
            withLinkedNotes: exportHoldings(payload.with_linked_notes),
        };
    },

    // The view as it is shown: the tab's search as last run (a references view
    // is one too); its sort order is kept with the tab.
    _exportViewScope() {
        const tabId = ModeContext.activeTabId;
        const searchQuery = ModeContext.getExecutedSearchQuery(tabId);
        if (typeof tabId !== 'string' || tabId === '' || typeof searchQuery !== 'string') {
            throw new Error('Exporting requires the active tab and its search');
        }
        return { tabId, searchQuery };
    },

    async _fetchExportDocument({ theme, noteId, purpose, title, includeCredentials, includeFiles, includeData, includeRules, includeLinkedNotes }) {
        const { tabId, searchQuery } = this._exportViewScope();
        const params = new URLSearchParams();
        params.set('theme', theme);
        // The Stats Style the user chose, set on the page by the command palette.
        const statsStyle = document.documentElement.dataset.statsStyle;
        if (typeof statsStyle !== 'string' || statsStyle === '') {
            throw new Error('The Stats Style is not set on the page');
        }
        params.set('stats_style', statsStyle);
        params.set('search_query', searchQuery);
        params.set('tab_id', tabId);
        params.set('is_untagged_view', ModeContext.isUntaggedView ? 'true' : 'false');
        params.set('purpose', purpose);
        params.set('title', title);
        params.set('include_credentials', includeCredentials ? 'true' : 'false');
        // A download carries its files inside the page unless they were left out; a print has none.
        params.set('include_files', includeFiles ? 'true' : 'false');
        // MetaList's own data out of sight, and the tag rules with it; the notes its links go to, at the end.
        params.set('include_data', includeData ? 'true' : 'false');
        params.set('include_rules', includeRules ? 'true' : 'false');
        params.set('include_linked_notes', includeLinkedNotes ? 'true' : 'false');
        if (noteId !== null) {
            params.set('note_id', noteId);
        }
        // A download starts as the view shows it, with the note being edited open.
        let editingNoteId = '';
        if (ModeContext.currentNoteId !== null) {
            editingNoteId = ModeContext.currentNoteId;
        }
        params.set('editing_note_id', editingNoteId);

        const response = await fetch(`${CONFIG.API.NOTES.EXPORT_HTML}?${params.toString()}`, {
            method: 'GET',
            headers: buildAuthHeaders(false),
        });
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`HTML export failed: ${response.status} ${response.statusText}`);
        }

        if (response.redirected) {
            throw new Error('HTML export request was redirected unexpectedly');
        }

        const exportMarker = response.headers.get('x-metalist-export');
        if (exportMarker !== 'notes-html-v1') {
            throw new Error('HTML export response missing export marker');
        }

        const filename = extractFilenameFromContentDisposition(
            response.headers.get('content-disposition')
        );
        if (typeof filename !== 'string' || filename.length === 0) {
            throw new Error('HTML export response missing filename');
        }

        return { response, filename };
    },

    // --- The Markdown export (docs/design/markdown-export.md) ---------------------------------

    // The note with its children, or the view as its tab shows it, as query parameters.
    _markdownExportScope(noteId) {
        if (noteId !== null && (typeof noteId !== 'string' || noteId.length === 0)) {
            throw new Error('A Markdown export is of a note or, with null, of the view');
        }
        const { tabId, searchQuery } = this._exportViewScope();
        const params = new URLSearchParams();
        params.set('search_query', searchQuery);
        params.set('tab_id', tabId);
        params.set('is_untagged_view', ModeContext.isUntaggedView ? 'true' : 'false');
        if (noteId !== null) params.set('note_id', noteId);
        return params;
    },

    // What an export would hold, so its walkthrough asks only what applies.
    async fetchMarkdownExportFacts(noteId) {
        const params = this._markdownExportScope(noteId);
        return this._apiCall(`${CONFIG.API.NOTES.EXPORT_MARKDOWN_FACTS}?${params.toString()}`, { method: 'GET' });
    },

    // A few of the export's own notes as the chosen options would write them. focus: what
    // the choice beside it is about (the preview starts at the first note that has it).
    async fetchMarkdownExportPreview(noteId, options, focus) {
        const params = this._markdownExportScope(noteId);
        for (const [name, value] of Object.entries(options)) params.set(name, value);
        params.set('focus', focus);
        const payload = await this._apiCall(`${CONFIG.API.NOTES.EXPORT_MARKDOWN_PREVIEW}?${params.toString()}`, { method: 'GET' });
        if (!payload || typeof payload.markdown !== 'string') {
            throw new Error('Markdown export preview response missing its text');
        }
        return payload.markdown;
    },

    // The export itself: its file (a .md, or a .zip with the files beside it), the name to
    // save it under, and its summary.
    async fetchMarkdownExport(noteId, options, title) {
        if (typeof title !== 'string') {
            throw new Error('A Markdown export has a title, which may be empty');
        }
        const params = this._markdownExportScope(noteId);
        for (const [name, value] of Object.entries(options)) params.set(name, value);
        params.set('title', title);
        const response = await fetch(`${CONFIG.API.NOTES.EXPORT_MARKDOWN}?${params.toString()}`, {
            method: 'GET',
            headers: buildAuthHeaders(false),
        });
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`Markdown export failed: ${response.status} ${response.statusText}`);
        }
        if (response.headers.get('x-metalist-export') !== 'notes-markdown-v1') {
            throw new Error('Markdown export response missing export marker');
        }
        const filename = extractFilenameFromContentDisposition(response.headers.get('content-disposition'));
        if (typeof filename !== 'string' || filename.length === 0) {
            throw new Error('Markdown export response missing filename');
        }
        return {
            blob: await response.blob(), filename,
            summary: JSON.parse(response.headers.get('x-metalist-export-summary')),
        };
    },

    async pasteNoteSibling(targetNoteId) {
        const body = {
            search_query: ModeContext.searchQuery,
        };
        return this._apiCall(CONFIG.API.NOTES.PASTE_SIBLING(targetNoteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body),
        });
    },

    // Paste Note at Top asks before making the note it pastes into: a paste the search would
    // leave out is refused (ServerInputRejectedError) with nothing made.
    async checkPasteAtTop() {
        return this._apiCall(CONFIG.API.NOTES.PASTE_CHECK_TOP, {
            method: 'POST',
            body: JSON.stringify({ search_query: ModeContext.searchQuery, clientId: ModeContext.clientId }),
        });
    },

    async pasteNoteChild(targetNoteId) {
        const body = {
            search_query: ModeContext.searchQuery,
        };
        return this._apiCall(CONFIG.API.NOTES.PASTE_CHILD(targetNoteId), {
            method: 'POST',
            isUserChange: true,
            body: JSON.stringify(body),
        });
    },

    // How many notes outside this note's subtree reference it or a note in it:
    // the references deleting or cutting it would break.
    async getOutsideReferrerCount(noteId) {
        if (typeof noteId !== 'string' || noteId.length === 0) {
            throw new Error('getOutsideReferrerCount requires noteId');
        }
        const response = await this._apiCall(CONFIG.API.NOTES.OUTSIDE_REFERRERS(noteId), { method: 'GET' });
        if (response === null || typeof response !== 'object' || !Number.isInteger(response.count) || response.count < 0) {
            throw new Error('Outside-referrers response must carry a count');
        }
        return response.count;
    },

    // Note locks removed: single-tab session ownership enforces exclusivity.
};

// The server's words when it refused what was sent as input (app/main.py, InputRejected), or
// null for any other answer.
async function inputRefusalOf(response) {
    if (response.status !== HTTP_STATUS.BAD_REQUEST || !response.headers.get('content-type')?.includes('application/json')) {
        return null;
    }
    const rejection = await response.clone().json();
    if (rejection.inputRejected === true && typeof rejection.detail === 'string') {
        return rejection.detail;
    }
    return null;
}

export const FilesAPI = {
    async uploadFile(file) {
        if (!(file instanceof File)) {
            throw new Error('FilesAPI.uploadFile requires File');
        }

        // A few at a time (file-transfer-slots.js).
        const { response, answer, refusal } = await inTransferSlot(async () => {
            const formData = new FormData();
            formData.append('file', file);
            const sent = await fetch(CONFIG.API.FILES.UPLOAD, {
                method: 'POST',
                headers: buildAuthHeaders(false),
                body: formData,
            });
            if (!sent.ok) return { response: sent, answer: null, refusal: await inputRefusalOf(sent) };
            return { response: sent, answer: await sent.json(), refusal: null };
        });
        if (!response.ok) {
            // Refused in the server's own words (no room on the disk, or past the vault's limit of
            // files): said as they are, where the upload was asked for. Before, every refusal
            // read "File upload failed: 400 Bad Request".
            if (refusal !== null) {
                throw new ServerInputRejectedError(refusal);
            }
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`File upload failed: ${response.status} ${response.statusText}`);
        }

        return answer;
    },

    async downloadFile(fileId) {
        if (typeof fileId !== 'string' || fileId.length === 0) {
            throw new Error('FilesAPI.downloadFile requires fileId string');
        }

        // A few at a time (file-transfer-slots.js), the body read too.
        const { response, blob } = await inTransferSlot(async () => {
            const answered = await fetch(CONFIG.API.FILES.DOWNLOAD(fileId), {
                method: 'GET',
                headers: buildAuthHeaders(false),
            });
            if (!answered.ok) return { response: answered, blob: null };
            return { response: answered, blob: await answered.blob() };
        });
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`File download failed: ${response.status} ${response.statusText}`);
        }

        return {
            blob,
            filename: extractFilenameFromContentDisposition(
                response.headers.get('content-disposition')
            ),
            revision: readFileRevision(response),
        };
    },

    // A PDF's first page as a picture, for galleries (pdf_first_pages.py): { blob }.
    async downloadFirstPage(fileId) {
        if (typeof fileId !== 'string' || fileId.length === 0) {
            throw new Error('FilesAPI.downloadFirstPage requires fileId string');
        }
        const { response, blob } = await inTransferSlot(async () => {
            const answered = await fetch(CONFIG.API.FILES.FIRST_PAGE(fileId), {
                method: 'GET',
                headers: buildAuthHeaders(false),
            });
            if (!answered.ok) return { response: answered, blob: null };
            return { response: answered, blob: await answered.blob() };
        });
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`First page download failed: ${response.status} ${response.statusText}`);
        }
        return { blob };
    },

    // An email file as its card shows it: { isReadable, from, to, cc, date, subject, html, text, attachments, revision }.
    async getEmail(fileId) {
        requireFileId(fileId, 'getEmail');
        const response = await fetch(CONFIG.API.FILES.EMAIL(fileId), {
            method: 'GET',
            headers: buildAuthHeaders(false),
        });
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`Reading the email failed: ${response.status} ${response.statusText}`);
        }
        return response.json();
    },

    // One of an email file's attachments, to save: { blob, filename }.
    async downloadEmailAttachment(fileId, index) {
        requireFileId(fileId, 'downloadEmailAttachment');
        if (!Number.isInteger(index) || index < 0) {
            throw new Error('FilesAPI.downloadEmailAttachment requires an attachment index');
        }
        const response = await fetch(CONFIG.API.FILES.EMAIL_ATTACHMENT(fileId, index), {
            method: 'GET',
            headers: buildAuthHeaders(false),
        });
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`Email attachment download failed: ${response.status} ${response.statusText}`);
        }
        return {
            blob: await response.blob(),
            filename: extractFilenameFromContentDisposition(response.headers.get('content-disposition')),
        };
    },

    // Replace an Excalidraw scene in place; throws FileRevisionConflictError if it was saved elsewhere first.
    async replaceFileContent(fileId, contentBlob, filename, expectedRevision) {
        requireFileId(fileId, 'replaceFileContent');
        requireRevision(expectedRevision, 'replaceFileContent');
        if (!(contentBlob instanceof Blob)) {
            throw new Error('FilesAPI.replaceFileContent requires a Blob');
        }
        if (typeof filename !== 'string' || filename.length === 0) {
            throw new Error('FilesAPI.replaceFileContent requires filename string');
        }

        const formData = new FormData();
        formData.append('file', contentBlob, filename);
        formData.append('expected_revision', String(expectedRevision));
        const response = await fetch(CONFIG.API.FILES.CONTENT(fileId), {
            method: 'PUT',
            headers: buildAuthHeaders(false),
            body: formData,
        });
        if (response.status === HTTP_STATUS.CONFLICT) {
            await throwFileRevisionConflict(response, 'File changed elsewhere');
        }
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`File update failed: ${response.status} ${response.statusText}`);
        }
        return await response.json();
    },

    // Store the light and dark SVG previews rendered from contentRevision.
    async storeFilePreviews(fileId, previewSvgByVariant, contentRevision) {
        requireFileId(fileId, 'storeFilePreviews');
        requireRevision(contentRevision, 'storeFilePreviews');
        const formData = new FormData();
        for (const variant of FILE_PREVIEW_VARIANTS) {
            const svgText = previewSvgByVariant[variant];
            if (typeof svgText !== 'string' || !svgText.startsWith('<svg')) {
                throw new Error(`FilesAPI.storeFilePreviews requires an SVG string for ${variant}`);
            }
            formData.append(variant, new Blob([svgText], { type: 'image/svg+xml' }), `${variant}.svg`);
        }
        formData.append('content_revision', String(contentRevision));
        const response = await fetch(CONFIG.API.FILES.PREVIEWS(fileId), {
            method: 'PUT',
            headers: buildAuthHeaders(false),
            body: formData,
        });
        if (response.status === HTTP_STATUS.CONFLICT) {
            await throwFileRevisionConflict(response, 'File changed before its preview was saved');
        }
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`File preview save failed: ${response.status} ${response.statusText}`);
        }
        return await response.json();
    },

    // Snapshots the diagram on the server so the whole editing session undoes as one step.
    // Returns { sessionId, contentRevision }.
    async startEditSession(fileId) {
        requireFileId(fileId, 'startEditSession');
        const data = await postFileEditSession(CONFIG.API.FILES.EDIT_SESSIONS(fileId), {}, 'Opening the diagram');
        if (typeof data.sessionId !== 'string' || data.sessionId.length === 0) {
            throw new Error('Opening the diagram response is missing sessionId');
        }
        return { sessionId: data.sessionId, contentRevision: data.contentRevision };
    },

    // Ends the session after Done. Returns { undoStepRecorded, contentRevision }. A new diagram's
    // first session records no step of its own: undoing its insertion removes it entirely.
    async finishEditSession(fileId, sessionId, hostNoteId, contentRevision, isNewDiagram) {
        requireFileId(fileId, 'finishEditSession');
        requireSessionId(sessionId, 'finishEditSession');
        requireRevision(contentRevision, 'finishEditSession');
        if (typeof hostNoteId !== 'string' || hostNoteId.length === 0) {
            throw new Error('FilesAPI.finishEditSession requires hostNoteId string');
        }
        if (typeof isNewDiagram !== 'boolean') {
            throw new Error('FilesAPI.finishEditSession requires isNewDiagram boolean');
        }
        const data = await postFileEditSession(CONFIG.API.FILES.EDIT_SESSION_FINISH(fileId, sessionId), {
            clientId: ModeContext.clientId,
            hostNoteId,
            contentRevision,
            isNewDiagram,
            undoContext: captureUndoContext(),
            viewport: captureViewportSnapshot(),
        }, 'Saving the diagram to undo history');
        if (typeof data.undoStepRecorded !== 'boolean') {
            throw new Error('Finishing the diagram edit response is missing undoStepRecorded');
        }
        return { undoStepRecorded: data.undoStepRecorded, contentRevision: data.contentRevision };
    },

    // Restores the diagram the session opened with. Returns { contentRevision }.
    async discardEditSession(fileId, sessionId, contentRevision) {
        requireFileId(fileId, 'discardEditSession');
        requireSessionId(sessionId, 'discardEditSession');
        requireRevision(contentRevision, 'discardEditSession');
        const data = await postFileEditSession(CONFIG.API.FILES.EDIT_SESSION_DISCARD(fileId, sessionId), {
            contentRevision,
        }, 'Discarding the diagram changes');
        return { contentRevision: data.contentRevision };
    },

    // Returns { status: 'missing' } until a preview has been saved, else { status: 'ready', blob, revision }.
    async downloadFilePreview(fileId, variant) {
        requireFileId(fileId, 'downloadFilePreview');
        if (!FILE_PREVIEW_VARIANTS.includes(variant)) {
            throw new Error(`FilesAPI.downloadFilePreview unknown variant: ${variant}`);
        }
        const response = await fetch(CONFIG.API.FILES.PREVIEW(fileId, variant), {
            method: 'GET',
            headers: buildAuthHeaders(false),
        });
        if (response.status === HTTP_STATUS.NOT_FOUND) {
            return { status: 'missing' };
        }
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`File preview download failed: ${response.status} ${response.statusText}`);
        }
        return { status: 'ready', blob: await response.blob(), revision: readFileRevision(response) };
    },

    // A file as the viewer shows it: { name, kind: 'pdf' | 'page', status, html, isCut }
    // (docs/ready-to-build/files-shown-not-copied.md §4).
    async viewFile(fileId) {
        requireFileId(fileId, 'viewFile');
        const response = await fetch(CONFIG.API.FILES.VIEW(fileId), {
            method: 'GET',
            headers: buildAuthHeaders(false),
        });
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`Opening the file failed: ${response.status} ${response.statusText}`);
        }
        const view = await response.json();
        // An email's (2026-11-03) also carries its headers and attachments (file-viewer-service.js).
        if (typeof view.name !== 'string' || !['pdf', 'page', 'email'].includes(view.kind) || typeof view.status !== 'string'
            || typeof view.html !== 'string' || typeof view.isCut !== 'boolean') {
            throw new Error('File view response malformed');
        }
        return view;
    },

    // The file's name, extension included (what its cards show and its downloads use).
    async getFileName(fileId) {
        requireFileId(fileId, 'getFileName');
        const response = await fetch(CONFIG.API.FILES.NAME(fileId), {
            method: 'GET',
            headers: buildAuthHeaders(false),
        });
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`Reading the file name failed: ${response.status} ${response.statusText}`);
        }
        const data = await response.json();
        if (typeof data.name !== 'string' || data.name.length === 0) {
            throw new Error('File name response is missing name');
        }
        return data.name;
    },

    // Renames the file; name is the whole new name, its extension the file's own. A name
    // the server refuses (blank, another extension) throws ServerInputRejectedError.
    async renameFile(fileId, name) {
        requireFileId(fileId, 'renameFile');
        if (typeof name !== 'string' || name.trim() === '') {
            throw new Error('FilesAPI.renameFile requires a name');
        }
        const response = await fetch(CONFIG.API.FILES.NAME(fileId), {
            method: 'PUT',
            headers: buildAuthHeaders(true),
            body: JSON.stringify({ name }),
        });
        if (response.status === HTTP_STATUS.BAD_REQUEST && response.headers.get('content-type')?.includes('application/json')) {
            const rejection = await response.clone().json();
            if (rejection.inputRejected === true && typeof rejection.detail === 'string') {
                throw new ServerInputRejectedError(rejection.detail);
            }
        }
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`Renaming the file failed: ${response.status} ${response.statusText}`);
        }
        const data = await response.json();
        if (typeof data.name !== 'string' || data.name.length === 0) {
            throw new Error('File rename response is missing name');
        }
        return data.name;
    },

    // What Trim Unused Files would delete now: { count, size_bytes }.
    async fetchUnusedFiles() {
        const response = await fetch(CONFIG.API.FILES.UNUSED, { method: 'GET', headers: buildAuthHeaders(false) });
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`Reading unused files failed: ${response.status} ${response.statusText}`);
        }
        const data = await response.json();
        if (!Number.isInteger(data.count) || !Number.isInteger(data.size_bytes)) {
            throw new Error('Unused files response is missing count or size_bytes');
        }
        return data;
    },

    async trimUnusedFiles() {
        const response = await fetch(CONFIG.API.FILES.TRIM_UNUSED, {
            method: 'POST',
            headers: buildAuthHeaders(true),
            body: JSON.stringify({}),
        });
        if (!response.ok) {
            ErrorHandler.handleApiError(null, response);
            throw new HttpRequestError(`Trim unused files failed: ${response.status} ${response.statusText}`);
        }

        return await response.json();
    },
};

async function remindersJsonRequest(url, options) {
    if (typeof url !== 'string' || url.length === 0) {
        throw new Error('remindersJsonRequest requires url');
    }
    if (!options || typeof options !== 'object') {
        throw new Error('remindersJsonRequest requires options');
    }
    const startedGeneration = signInGeneration();
    const response = await fetch(url, {
        ...options,
        headers: {
            ...buildAuthHeaders(true),
            ...options.headers,
        },
    });
    if (!response.ok) {
        ErrorHandler.handleApiError(null, response);
        throw withAuthRefusalContext(
            new HttpRequestError(`Reminder request failed: ${response.status} ${response.statusText}`),
            response.status,
            startedGeneration,
        );
    }
    return await response.json();
}

function reminderLocalDate(value) {
    if (!(value instanceof Date)) {
        throw new Error('reminderLocalDate requires Date');
    }
    return localDateText(value);
}

function reminderLocalIso(value) {
    if (!(value instanceof Date)) {
        throw new Error('reminderLocalIso requires Date');
    }
    const dateText = reminderLocalDate(value);
    const clockText = `${twoDigits(value.getHours())}:${twoDigits(value.getMinutes())}:${twoDigits(value.getSeconds())}`;
    return `${dateText}T${clockText}${utcOffsetText(value)}`;
}

function reminderActionBody(actionName, actionPayload) {
    if (!actionPayload || typeof actionPayload !== 'object') {
        throw new Error('reminderActionBody requires actionPayload');
    }
    if (actionName === 'acknowledge') {
        const now = new Date();
        return {
            now: reminderLocalIso(now),
            local_date: reminderLocalDate(now),
            activity_kind: 'non_idle_use',
        };
    }
    if (actionName === 'pre_acknowledge') {
        if (typeof actionPayload.pre_reminder_key !== 'string' || actionPayload.pre_reminder_key.length === 0) {
            throw new Error('pre_acknowledge requires pre_reminder_key');
        }
        return {
            now: reminderLocalIso(new Date()),
            pre_reminder_key: actionPayload.pre_reminder_key,
        };
    }
    return {};
}

export const RemindersAPI = {
    async list() {
        return remindersJsonRequest(CONFIG.API.REMINDERS.LIST, {
            method: 'GET',
        });
    },

    async create(payload) {
        return remindersJsonRequest(CONFIG.API.REMINDERS.CREATE, {
            method: 'POST',
            body: JSON.stringify(payload),
        });
    },

    async update(reminderId, payload) {
        if (typeof reminderId !== 'string' || reminderId.length === 0) {
            throw new Error('RemindersAPI.update requires reminderId');
        }
        return remindersJsonRequest(CONFIG.API.REMINDERS.UPDATE(reminderId), {
            method: 'PUT',
            body: JSON.stringify(payload),
        });
    },

    async delete(reminderId) {
        if (typeof reminderId !== 'string' || reminderId.length === 0) {
            throw new Error('RemindersAPI.delete requires reminderId');
        }
        return remindersJsonRequest(CONFIG.API.REMINDERS.DELETE(reminderId), {
            method: 'DELETE',
        });
    },

    async action(reminderId, actionName, actionPayload) {
        if (typeof reminderId !== 'string' || reminderId.length === 0) {
            throw new Error('RemindersAPI.action requires reminderId');
        }
        if (!actionPayload || typeof actionPayload !== 'object') {
            throw new Error('RemindersAPI.action requires actionPayload');
        }
        const actionUrls = {
            acknowledge: CONFIG.API.REMINDERS.ACKNOWLEDGE,
            pre_acknowledge: CONFIG.API.REMINDERS.PRE_ACKNOWLEDGE,
            dismiss: CONFIG.API.REMINDERS.DISMISS,
            done: CONFIG.API.REMINDERS.DONE,
            pause: CONFIG.API.REMINDERS.PAUSE,
            resume: CONFIG.API.REMINDERS.RESUME,
            skip_next: CONFIG.API.REMINDERS.SKIP_NEXT,
        };
        const urlBuilder = actionUrls[actionName];
        if (typeof urlBuilder !== 'function') {
            throw new Error(`Unsupported reminder action: ${actionName}`);
        }
        return remindersJsonRequest(urlBuilder(reminderId), {
            method: 'POST',
            body: JSON.stringify(reminderActionBody(actionName, actionPayload)),
        });
    },

    async evaluate(payload) {
        return remindersJsonRequest(CONFIG.API.REMINDERS.EVALUATE, {
            method: 'POST',
            body: JSON.stringify(payload),
        });
    },
};
