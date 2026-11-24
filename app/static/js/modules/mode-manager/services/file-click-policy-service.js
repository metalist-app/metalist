// What a click on a file's button does (docs/ready-to-build/files-shown-not-copied.md §3): the
// decision alone, so a test can run every case; mouse-events.js reads the click and carries it
// out (docs/future-plans/one-writer-refactoring.md, idea 6).

// The buttons a file has: Open and Download on its card, its name linked in a note's text, the
// play button of a sound or film, and a gallery's tile.
export const FILE_BUTTON = Object.freeze({
    CARD_ACTION: 'cardAction',
    TEXT_LINK: 'textLink',
    MEDIA_PLAY: 'mediaPlay',
    GALLERY_TILE: 'galleryTile',
});

export const FILE_CLICK = Object.freeze({
    // Nothing happens, and nothing is said.
    IGNORE: 'ignore',
    // Nothing happens while the server cannot be reached; the caller notes it.
    IGNORE_DISCONNECTED: 'ignoreDisconnected',
    SHOW_GALLERY: 'showGallery',
    PLAY: 'play',
    OPEN: 'open',
    DOWNLOAD: 'download',
});

const BUTTON_BY_CLASS = Object.freeze([
    ['meta-gallery-tile', FILE_BUTTON.GALLERY_TILE],
    ['note-file-media-play', FILE_BUTTON.MEDIA_PLAY],
    ['note-file-action', FILE_BUTTON.CARD_ACTION],
    ['note-file-reference-link', FILE_BUTTON.TEXT_LINK],
]);

/** Which of a file's buttons carries these class names. A gallery's tile is told first: it is
 * also a file link. */
export function fileButtonOf(classNames) {
    if (!Array.isArray(classNames) || classNames.some((name) => typeof name !== 'string')) {
        throw new Error('fileButtonOf requires the button\'s class names');
    }
    const found = BUTTON_BY_CLASS.find(([className]) => classNames.includes(className));
    if (found === undefined) {
        throw new Error(`Not a file button: ${classNames.join(' ')}`);
    }
    return found[1];
}

/**
 * What a click on `button` (a FILE_BUTTON) does.
 * - While a note is edited, Open and Download on a card outside that note still act, the edit
 *   saved and left first, as before any dialog (the maintainer, 2026-11-23); every other file
 *   button is ignored, a card in the note being edited among them (there it is text).
 * - Disconnected, nothing acts.
 * - Open, or a link to a file the viewer shows (`opensInViewer`), opens it; Download, or a
 *   link to any other file, downloads it.
 * `isCardOutsideEditedNote`: the button is a card's, and its note is not the one being edited;
 * false when no note is edited.
 */
export function decideFileClick({ button, isEditing, isCardOutsideEditedNote, isConnected, opensInViewer }) {
    if (!Object.values(FILE_BUTTON).includes(button)) {
        throw new Error(`File click requires a file button, got ${button}`);
    }
    for (const [name, value] of Object.entries({ isEditing, isCardOutsideEditedNote, isConnected, opensInViewer })) {
        if (typeof value !== 'boolean') {
            throw new Error(`File click ${name} must be a boolean`);
        }
    }
    if (isCardOutsideEditedNote && !(isEditing && button === FILE_BUTTON.CARD_ACTION)) {
        throw new Error('Only a card\'s button, while a note is edited, is outside the edited note');
    }
    if (isEditing && !isCardOutsideEditedNote) {
        return { action: FILE_CLICK.IGNORE, leavesEditing: false };
    }
    if (!isConnected) {
        return { action: FILE_CLICK.IGNORE_DISCONNECTED, leavesEditing: false };
    }
    if (button === FILE_BUTTON.GALLERY_TILE) {
        return { action: FILE_CLICK.SHOW_GALLERY, leavesEditing: false };
    }
    if (button === FILE_BUTTON.MEDIA_PLAY) {
        return { action: FILE_CLICK.PLAY, leavesEditing: false };
    }
    if (opensInViewer) {
        return { action: FILE_CLICK.OPEN, leavesEditing: isEditing };
    }
    return { action: FILE_CLICK.DOWNLOAD, leavesEditing: isEditing };
}
