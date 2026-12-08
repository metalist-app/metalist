import { NotesAPI } from '../api-client.js';
import { bookmarksFileChoices, EXPORTED_FILE_SOURCE, hasWebPageName, isBookmarksExportText } from './bookmarks-file.js';

export { EXPORTED_FILE_SOURCE };

// A file chosen on the import's Exported file step, or dropped on MetaList: a MetaList export
// or a browser's bookmarks export, told apart by its first line, never by its name
// (docs/design/metalist-html-exchange.md §2; the maintainer, 2026-12-07: "it should just be
// something that is automatically detected").

// exchange_export.py's EXPORT_MARK, any format: a newer one is refused by the server, saying so.
const METALIST_MARK_RE = /^﻿?<!-- MetaList export, format [0-9]+ -->/;
// Enough of the start of a file to read its first line.
const HEAD_BYTES = 256;
// The path the server holds the export under (import_metalist_export.py's HELD_FILE_PATH).
const HELD_FILE_PATH = 'export.html';

export const FILE_KINDS = Object.freeze({ NONE: '', BOOKMARKS: 'bookmarks', METALIST: 'metalist' });
export const NOT_AN_EXPORT = 'That file isn\'t a MetaList export or a bookmarks file. Choose one of those.';

export function isMetalistExportText(text) {
    if (typeof text !== 'string') {
        throw new Error('isMetalistExportText requires text');
    }
    return METALIST_MARK_RE.test(text);
}

async function headOf(file) {
    return file.slice(0, HEAD_BYTES).text();
}

/** The kind of export a file is (FILE_KINDS), read from its first line. */
export async function exportKindOf(file) {
    if (!(file instanceof File)) {
        throw new Error('exportKindOf requires a File');
    }
    if (!hasWebPageName(file)) return FILE_KINDS.NONE;
    const head = await headOf(file);
    if (isMetalistExportText(head)) return FILE_KINDS.METALIST;
    if (isBookmarksExportText(head)) return FILE_KINDS.BOOKMARKS;
    return FILE_KINDS.NONE;
}

/**
 * The walkthrough's choices for a MetaList export: the file sent to the server's holding folder
 * (it may be large: it streams there), and what the server read of it. A damaged or newer file
 * is refused by the server, its banner saying why, and nothing is chosen.
 */
async function metalistFileChoices(file) {
    const started = await NotesAPI.startImportUpload();
    let isRead = false;
    // A file the server refuses (its banner says why) leaves nothing held behind.
    const summary = await NotesAPI.uploadImportFile(started.uploadId, HELD_FILE_PATH, file)
        .then(() => NotesAPI.previewMetalistImport(started.uploadId))
        .then((answer) => {
            isRead = true;
            return answer;
        })
        .finally(() => {
            if (!isRead) void NotesAPI.discardImportUpload(started.uploadId);
        });
    return {
        source: EXPORTED_FILE_SOURCE, fileKind: FILE_KINDS.METALIST, exportFileName: file.name, exportFileProblem: '',
        metalistUploadId: started.uploadId, metalist: summary,
    };
}

/** The choices for a chosen or dropped file, whichever kind it is, or why it can't be imported. */
export async function exportFileChoices(file) {
    if (!(file instanceof File)) {
        throw new Error('exportFileChoices requires a File');
    }
    const kind = await exportKindOf(file);
    if (kind === FILE_KINDS.METALIST) return metalistFileChoices(file);
    if (kind === FILE_KINDS.BOOKMARKS) return { ...await bookmarksFileChoices(file), fileKind: FILE_KINDS.BOOKMARKS };
    return { source: EXPORTED_FILE_SOURCE, fileKind: FILE_KINDS.NONE, exportFileName: file.name, exportFileProblem: NOT_AN_EXPORT };
}
