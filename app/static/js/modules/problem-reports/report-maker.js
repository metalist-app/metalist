import { CONFIG } from '../config.js';
import { HTTP_STATUS } from '../http-status.js';
import { HttpRequestError, ServerInputRejectedError } from '../expected-errors.js';
import { buildSessionHeaders } from '../session-auth.js';
import { ModeContextInstance as ModeContext } from '../mode-manager/mode-context.js';
import { sourcePlace } from '../joined-places.js';
import { recordedTrail } from './input-recorder.js';
import { problemReportFileName } from './report-file-names.js';

// Makes a problem report (docs/ready-to-build/error-reports.md): the page sends its draft (the
// trail, where it is, the error), and MetaList's server, which holds the notes, fills them in,
// redacts, checks and keeps it, then answers the report to be saved as a file.

const MAX_NOTES = 200;
const MAX_FRAMES = 50;
const MADE_BY_OVERLAY = 'overlay';
const MADE_BY_USER = 'user';
const PREFERENCE_CLASS_PREFIX = 'pref-';
const JSON_INDENT = 2;
const SAFE_FILE = /^[A-Za-z0-9_./-]+\.js$/;
const SAFE_FUNCTION = /^[A-Za-z0-9_$.<>]{1,80}$/;
// A stack line in Chrome (`at fn (http://host/static/js/modules/x.js:205:12)`) or Firefox
// (`fn@http://host/static/js/modules/x.js:205:12`). MetaList serves its scripts under the
// version of its files, `/static/v/<hash>/js/…`: left out of the pattern, every report came
// with no frames at all (found 2026-11-18 in a report of a failed export).
// Chrome writes `at async fn (…)` for a frame resumed after an await: `async` is not the function.
const STACK_LINE = /^\s*(?:at\s+)?(?:async\s+)?(?:(?<fn>[^\s(@]+)\s*[(@])?\s*[a-z]+:\/\/[^/]+\/static\/(?:v\/[0-9a-f]+\/)?js\/(?<file>[^:)]+):(?<line>\d+)(?::\d+)?\)?\s*$/;

export const NO_ERROR = Object.freeze({ className: '', message: '', stack: '' });

// The code's own frames from a stack: script and line, and the function when it has a plain name.
export function stackFrames(stack) {
    const frames = [];
    for (const line of stack.split('\n')) {
        const match = STACK_LINE.exec(line);
        if (match === null || !SAFE_FILE.test(match.groups.file)) continue;
        const name = match.groups.fn;
        const fn = name !== undefined && SAFE_FUNCTION.test(name) ? ` ${name}` : '';
        const place = sourcePlace(match.groups.file, Number(match.groups.line));
        frames.push(`${place.file}:${place.line}${fn}`);
        if (frames.length === MAX_FRAMES) break;
    }
    return frames;
}

function isLoggedIn() {
    return document.body.dataset.appReady === 'true';
}

// The notes the trail touched, the note being edited, and the parents above them.
function involvedNoteIds(trail, editingNote) {
    const ids = new Set(trail.inputs.map((entry) => entry.note).filter((id) => id !== ''));
    if (editingNote !== '') ids.add(editingNote);
    for (const id of [...ids]) {
        let element = document.querySelector(`.note[data-note-id="${CSS.escape(id)}"]`);
        while (element instanceof HTMLElement && element.dataset.parentId) {
            ids.add(element.dataset.parentId);
            element = document.querySelector(`.note[data-note-id="${CSS.escape(element.dataset.parentId)}"]`);
        }
    }
    return [...ids].slice(0, MAX_NOTES);
}

const NO_SKIN = '';

// The skin chosen (theme-choices.js), or none.
function skinOf(root) {
    if (!Object.hasOwn(root.dataset, 'skin')) return NO_SKIN;
    return root.dataset.skin;
}

// How big the view was: the notes in the list, those on screen, and how far it was scrolled.
function viewSize() {
    const notes = [...document.querySelectorAll('.note[data-note-id]')];
    const onScreen = notes.filter((note) => {
        const box = note.getBoundingClientRect();
        return box.height > 0 && box.bottom > 0 && box.top < window.innerHeight;
    });
    return { notesInList: notes.length, notesOnScreen: onScreen.length, scrollY: Math.max(window.scrollY, 0) };
}

export function pageDraft({ madeBy, description, error }) {
    const trail = recordedTrail();
    const loggedIn = isLoggedIn();
    const editingNote = loggedIn && ModeContext.isEditing ? ModeContext.currentNoteId : '';
    const root = document.documentElement;
    return {
        madeBy,
        description,
        error: { className: error.className, message: error.message, frames: stackFrames(error.stack) },
        window: { w: window.innerWidth, h: window.innerHeight },
        view: viewSize(),
        theme: root.dataset.theme === 'dark' ? 'dark' : 'light',
        skin: skinOf(root),
        preferences: [...document.body.classList].filter((name) => name.startsWith(PREFERENCE_CLASS_PREFIX)),
        editingNote,
        search: loggedIn ? ModeContext.getExecutedSearchQuery(ModeContext.activeTabId) : '',
        noteIds: loggedIn ? involvedNoteIds(trail, editingNote) : [],
        inputs: trail.inputs,
        commands: trail.commands,
        requests: trail.requests,
    };
}

async function answerOf(response) {
    const body = await response.json();
    if (response.status === HTTP_STATUS.BAD_REQUEST && body.inputRejected === true) {
        throw new ServerInputRejectedError(body.detail);
    }
    if (!response.ok) {
        // A request the server refused: the caller says so calmly (the red error's Export Report…
        // must never put its own failure in place of the error it reports, error-overlay.js).
        throw new HttpRequestError(`Problem report failed: ${response.status} ${response.statusText}`);
    }
    return body;
}

// A signed-in page's draft with nothing from the vault, as the login page's: the server, with no
// vault open, cannot read its notes or tags, so it gets no note, search or input to check.
function draftWithNothingFromTheVault(draft) {
    return { ...draft, editingNote: '', search: '', noteIds: [], inputs: [] };
}

function sendUnsaved(draft) {
    return fetch(CONFIG.API.PROBLEM_REPORTS.MAKE_UNSAVED, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft),
    });
}

// Sends the draft; a report made logged in is kept, one from the login page is not.
export async function makeReport(draft) {
    if (!isLoggedIn()) {
        return (await answerOf(await sendUnsaved(draft))).report;
    }
    const response = await fetch(CONFIG.API.PROBLEM_REPORTS.MAKE, {
        method: 'POST', headers: buildSessionHeaders(true), body: JSON.stringify(draft),
    });
    // The page shows a vault, but its session has ended (after a restore, the maintainer's dad,
    // 2026-11-18): the report is made as the login page's, so the error can still be sent.
    if (response.status === HTTP_STATUS.UNAUTHORIZED) {
        return (await answerOf(await sendUnsaved(draftWithNothingFromTheVault(draft)))).report;
    }
    return (await answerOf(response)).report;
}

export async function keptReports() {
    const response = await fetch(CONFIG.API.PROBLEM_REPORTS.LIST, { headers: buildSessionHeaders(false) });
    return (await answerOf(response)).reports;
}

export async function exportKeptReports(reportIds) {
    const response = await fetch(CONFIG.API.PROBLEM_REPORTS.EXPORT, {
        method: 'POST', headers: buildSessionHeaders(true), body: JSON.stringify({ reportIds }),
    });
    return (await answerOf(response)).reports;
}

// Saves as the browser saves a download (export-service.js does the same).
export function saveAsFile(content, fileName) {
    const blob = new Blob([`${JSON.stringify(content, null, JSON_INDENT)}\n`], { type: 'application/json' });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = `${fileName}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

export async function exportOverlayReport(error) {
    const report = await makeReport(pageDraft({ madeBy: MADE_BY_OVERLAY, description: '', error }));
    saveAsFile(report, problemReportFileName({ isBundle: false, savedAt: new Date() }));
}

export async function exportUserReport(description) {
    const report = await makeReport(pageDraft({ madeBy: MADE_BY_USER, description, error: NO_ERROR }));
    saveAsFile(report, problemReportFileName({ isBundle: false, savedAt: new Date() }));
}

export function exportedReportsFileName() {
    return problemReportFileName({ isBundle: true, savedAt: new Date() });
}
