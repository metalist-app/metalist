// While a note is being edited, dropped files go in it wherever they are let go; with none being
// edited, each file gets its own note (the maintainer, 2026-11-19; before, only files let go on
// the note being edited went in it, and a drop a few pixels outside it went to the top level).
export function shouldCreateTopNoteForFileDrop({
    isEditing,
    currentNoteId,
    hasEditingDropTarget,
}) {
    if (typeof isEditing !== 'boolean') {
        throw new Error('File drop isEditing must be a boolean');
    }
    if (currentNoteId !== null && typeof currentNoteId !== 'string') {
        throw new Error('File drop currentNoteId must be a string or null');
    }
    if (isEditing && (typeof currentNoteId !== 'string' || currentNoteId.length === 0)) {
        throw new Error('File drop requires currentNoteId while editing');
    }
    if (!isEditing && currentNoteId !== null) {
        throw new Error('File drop cannot have currentNoteId outside editing mode');
    }
    if (typeof hasEditingDropTarget !== 'boolean') {
        throw new Error('File drop hasEditingDropTarget must be a boolean');
    }

    if (!isEditing) {
        return true;
    }
    return !hasEditingDropTarget;
}

export const FILE_DROP = Object.freeze({
    // A folder with anything else: refused, with the reason shown.
    FOLDER_WITH_OTHERS_REFUSED: 'folderWithOthersRefused',
    // A folder alone: the import walkthrough.
    FOLDER_IMPORT: 'folderImport',
    // Nothing the browser can read.
    NOTHING: 'nothing',
    // Images on a folder in the tree: the import walkthrough, which asks about compressing them.
    IMAGE_IMPORT: 'imageImport',
    // Text files ask first: a note or a file.
    TEXT_FILES_ASK: 'textFilesAsk',
    // A lone web page may be a bookmarks export: read to tell, then asked about.
    BOOKMARKS_CHECK: 'bookmarksCheck',
    // The files come in where they were dropped.
    FILES: 'files',
});

/**
 * What a drop of files from the desktop does (docs/ready-to-build/desktop-drops-into-folders.md).
 * `goesIntoTreeFolder`: what is dropped goes into the folder of the tree it was let go on. Files,
 * while a note is being edited, go into that note instead (`hasEditingTarget`); a folder cannot
 * go inside a note.
 *
 * `hasFolders`: a folder is among what was dropped; `isLoneItem`: one thing was dropped.
 * `hasFiles`: the browser can read at least one file. `hasCompressibleImage`: one is an image
 * compression shrinks. `isLoneWebPage`: one file, named as a web page.
 */
export function decideFileDrop(facts) {
    const {
        hasFolders, isLoneItem, isOnTreeFolder, hasEditingTarget, hasFiles, hasCompressibleImage,
        hasTextFile, isLoneWebPage,
    } = facts;
    for (const [name, value] of Object.entries({
        hasFolders, isLoneItem, isOnTreeFolder, hasEditingTarget, hasFiles, hasCompressibleImage,
        hasTextFile, isLoneWebPage,
    })) {
        if (typeof value !== 'boolean') {
            throw new Error(`File drop ${name} must be a boolean`);
        }
    }
    if (hasFolders && !isLoneItem) {
        return { action: FILE_DROP.FOLDER_WITH_OTHERS_REFUSED, goesIntoTreeFolder: false };
    }
    if (hasFolders) {
        return { action: FILE_DROP.FOLDER_IMPORT, goesIntoTreeFolder: isOnTreeFolder };
    }
    const goesIntoTreeFolder = isOnTreeFolder && !hasEditingTarget;
    if (!hasFiles) {
        return { action: FILE_DROP.NOTHING, goesIntoTreeFolder: false };
    }
    if (goesIntoTreeFolder && hasCompressibleImage) {
        return { action: FILE_DROP.IMAGE_IMPORT, goesIntoTreeFolder };
    }
    if (hasTextFile) {
        return { action: FILE_DROP.TEXT_FILES_ASK, goesIntoTreeFolder };
    }
    if (isLoneWebPage) {
        return { action: FILE_DROP.BOOKMARKS_CHECK, goesIntoTreeFolder };
    }
    return { action: FILE_DROP.FILES, goesIntoTreeFolder };
}
