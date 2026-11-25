import assert from 'node:assert/strict';
import test from 'node:test';

import {
    FILE_BUTTON, FILE_CLICK, decideFileClick, fileButtonOf,
} from '../../app/static/js/modules/mode-manager/services/file-click-policy-service.js';

const { CARD_ACTION, TEXT_LINK, MEDIA_PLAY, GALLERY_TILE } = FILE_BUTTON;
const reading = { isEditing: false, isCardOutsideEditedNote: false, isConnected: true };
const editingThisNote = { isEditing: true, isCardOutsideEditedNote: false, isConnected: true };
const editingAnotherNote = { isEditing: true, isCardOutsideEditedNote: true, isConnected: true };

// Every case: [what it is, the click, what it does, whether the edit is saved and left first].
const CASES = [
    ['Open on a card', { ...reading, button: CARD_ACTION, opensInViewer: true }, FILE_CLICK.OPEN, false],
    ['Download on a card', { ...reading, button: CARD_ACTION, opensInViewer: false }, FILE_CLICK.DOWNLOAD, false],
    ['a link to a file the viewer shows', { ...reading, button: TEXT_LINK, opensInViewer: true }, FILE_CLICK.OPEN, false],
    ['a link to any other file', { ...reading, button: TEXT_LINK, opensInViewer: false }, FILE_CLICK.DOWNLOAD, false],
    ['a play button', { ...reading, button: MEDIA_PLAY, opensInViewer: false }, FILE_CLICK.PLAY, false],
    ['a gallery tile', { ...reading, button: GALLERY_TILE, opensInViewer: true }, FILE_CLICK.SHOW_GALLERY, false],

    // The maintainer, 2026-11-23: "I click Open in this mode and nothing happens".
    ['Open on another note\'s card while editing', { ...editingAnotherNote, button: CARD_ACTION, opensInViewer: true }, FILE_CLICK.OPEN, true],
    ['Download on another note\'s card while editing', { ...editingAnotherNote, button: CARD_ACTION, opensInViewer: false }, FILE_CLICK.DOWNLOAD, true],

    ['Open on a card in the note being edited', { ...editingThisNote, button: CARD_ACTION, opensInViewer: true }, FILE_CLICK.IGNORE, false],
    ['a file link while editing', { ...editingThisNote, button: TEXT_LINK, opensInViewer: true }, FILE_CLICK.IGNORE, false],
    ['a play button while editing', { ...editingThisNote, button: MEDIA_PLAY, opensInViewer: false }, FILE_CLICK.IGNORE, false],
    ['a gallery tile while editing', { ...editingThisNote, button: GALLERY_TILE, opensInViewer: true }, FILE_CLICK.IGNORE, false],

    ['Open while disconnected', { ...reading, isConnected: false, button: CARD_ACTION, opensInViewer: true }, FILE_CLICK.IGNORE_DISCONNECTED, false],
    ['a gallery tile while disconnected', { ...reading, isConnected: false, button: GALLERY_TILE, opensInViewer: true }, FILE_CLICK.IGNORE_DISCONNECTED, false],
    ['a play button while disconnected', { ...reading, isConnected: false, button: MEDIA_PLAY, opensInViewer: false }, FILE_CLICK.IGNORE_DISCONNECTED, false],
    ['Open on another note\'s card while editing and disconnected', { ...editingAnotherNote, isConnected: false, button: CARD_ACTION, opensInViewer: true }, FILE_CLICK.IGNORE_DISCONNECTED, false],
    // Editing is looked at first: nothing is said about the connection.
    ['a file link while editing and disconnected', { ...editingThisNote, isConnected: false, button: TEXT_LINK, opensInViewer: true }, FILE_CLICK.IGNORE, false],
];

for (const [what, click, action, leavesEditing] of CASES) {
    test(`${what}: ${action}`, () => {
        assert.deepEqual(decideFileClick(click), { action, leavesEditing });
    });
}

test('the edit is left only for a click that acts', () => {
    for (const [what, click] of CASES) {
        const decided = decideFileClick(click);
        if (decided.leavesEditing) {
            assert.equal([FILE_CLICK.OPEN, FILE_CLICK.DOWNLOAD].includes(decided.action), true, what);
            assert.equal(click.isEditing, true, what);
        }
    }
});

test('a button is told by its class names, a gallery tile before the link it also is', () => {
    assert.equal(fileButtonOf(['note-file-action', 'note-file-open']), CARD_ACTION);
    assert.equal(fileButtonOf(['note-file-action', 'note-file-download']), CARD_ACTION);
    assert.equal(fileButtonOf(['note-file-reference-link']), TEXT_LINK);
    assert.equal(fileButtonOf(['note-file-media-play']), MEDIA_PLAY);
    assert.equal(fileButtonOf(['note-file-reference-link', 'meta-gallery-tile']), GALLERY_TILE);
    assert.throws(() => fileButtonOf(['note-collapse-toggle']), /Not a file button/);
});

test('what cannot be is refused', () => {
    const open = { ...reading, button: CARD_ACTION, opensInViewer: true };
    assert.throws(() => decideFileClick({ ...open, button: 'card' }), /requires a file button/);
    assert.throws(() => decideFileClick({ ...open, isConnected: undefined }), /isConnected must be a boolean/);
    // Outside the edited note with no note edited, or for a button that is no card's.
    assert.throws(() => decideFileClick({ ...open, isCardOutsideEditedNote: true }), /Only a card's button/);
    assert.throws(() => decideFileClick({ ...editingAnotherNote, button: TEXT_LINK, opensInViewer: true }), /Only a card's button/);
});
