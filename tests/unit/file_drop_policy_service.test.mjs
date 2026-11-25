import assert from 'node:assert/strict';
import test from 'node:test';

import { FILE_DROP, decideFileDrop, shouldCreateTopNoteForFileDrop } from '../../app/static/js/modules/mode-manager/services/file-drop-policy-service.js';

test('a drop outside the note being edited makes new notes', () => {
    assert.equal(shouldCreateTopNoteForFileDrop({
        isEditing: true, currentNoteId: 'new-note', hasEditingDropTarget: false,
    }), true);
});

test('a drop on the note being edited goes in it', () => {
    assert.equal(shouldCreateTopNoteForFileDrop({
        isEditing: true, currentNoteId: 'new-note', hasEditingDropTarget: true,
    }), false);
});

test('a drop with no note being edited makes new notes', () => {
    assert.equal(shouldCreateTopNoteForFileDrop({
        isEditing: false, currentNoteId: null, hasEditingDropTarget: false,
    }), true);
});

test('rejects editing state without a current note id', () => {
    assert.throws(
        () => shouldCreateTopNoteForFileDrop({ isEditing: true, currentNoteId: null, hasEditingDropTarget: false }),
        /requires currentNoteId while editing/,
    );
});

// One ordinary file dropped on the list while nothing is edited.
const ONE_FILE = Object.freeze({
    hasFolders: false,
    isLoneItem: true,
    isOnTreeFolder: false,
    hasEditingTarget: false,
    hasFiles: true,
    hasCompressibleImage: false,
    hasTextFile: false,
    isLoneWebPage: false,
});
const ON_TREE = Object.freeze({ ...ONE_FILE, isOnTreeFolder: true });
const EDITING = Object.freeze({ ...ONE_FILE, hasEditingTarget: true });
// A folder is handed over as a file the browser cannot read.
const FOLDER = Object.freeze({ ...ONE_FILE, hasFolders: true, hasFiles: false });

const DROP_CASES = [
    ['a file on the list comes in where dropped', ONE_FILE, FILE_DROP.FILES, false],
    ['a file on a tree folder goes into it', ON_TREE, FILE_DROP.FILES, true],
    ['a file while editing goes into the note', EDITING, FILE_DROP.FILES, false],
    ['a file on the tree while editing goes into the note', { ...ON_TREE, hasEditingTarget: true }, FILE_DROP.FILES, false],
    ['a folder alone opens the import', FOLDER, FILE_DROP.FOLDER_IMPORT, false],
    ['a folder alone on a tree folder imports into it', { ...FOLDER, isOnTreeFolder: true }, FILE_DROP.FOLDER_IMPORT, true],
    ['a folder on the tree while editing still imports into the tree folder',
        { ...FOLDER, isOnTreeFolder: true, hasEditingTarget: true }, FILE_DROP.FOLDER_IMPORT, true],
    ['a folder with files is refused',
        { ...FOLDER, isLoneItem: false, hasFiles: true, isOnTreeFolder: true }, FILE_DROP.FOLDER_WITH_OTHERS_REFUSED, false],
    ['two folders are refused', { ...FOLDER, isLoneItem: false }, FILE_DROP.FOLDER_WITH_OTHERS_REFUSED, false],
    ['nothing readable does nothing', { ...ON_TREE, hasFiles: false }, FILE_DROP.NOTHING, false],
    ['an image on a tree folder opens the import', { ...ON_TREE, hasCompressibleImage: true }, FILE_DROP.IMAGE_IMPORT, true],
    ['an image with a text file on a tree folder opens the import',
        { ...ON_TREE, isLoneItem: false, hasCompressibleImage: true, hasTextFile: true }, FILE_DROP.IMAGE_IMPORT, true],
    ['an image on the list comes in where dropped', { ...ONE_FILE, hasCompressibleImage: true }, FILE_DROP.FILES, false],
    ['an image on the tree while editing goes into the note',
        { ...ON_TREE, hasEditingTarget: true, hasCompressibleImage: true }, FILE_DROP.FILES, false],
    ['a text file asks', { ...ONE_FILE, hasTextFile: true }, FILE_DROP.TEXT_FILES_ASK, false],
    ['a text file on a tree folder asks', { ...ON_TREE, hasTextFile: true }, FILE_DROP.TEXT_FILES_ASK, true],
    ['a text file while editing asks', { ...EDITING, hasTextFile: true }, FILE_DROP.TEXT_FILES_ASK, false],
    ['a lone web page is checked for bookmarks', { ...ONE_FILE, isLoneWebPage: true }, FILE_DROP.BOOKMARKS_CHECK, false],
    ['a lone web page on a tree folder is checked for bookmarks', { ...ON_TREE, isLoneWebPage: true }, FILE_DROP.BOOKMARKS_CHECK, true],
    ['a lone web page that counts as text asks as text',
        { ...ONE_FILE, isLoneWebPage: true, hasTextFile: true }, FILE_DROP.TEXT_FILES_ASK, false],
];

for (const [what, facts, action, goesIntoTreeFolder] of DROP_CASES) {
    test(`file drop: ${what}`, () => {
        assert.deepEqual(decideFileDrop(facts), { action, goesIntoTreeFolder });
    });
}

test('file drop: every action is reached by a case', () => {
    const reached = new Set(DROP_CASES.map(([, , action]) => action));
    assert.deepEqual([...reached].sort(), Object.values(FILE_DROP).sort());
});

test('file drop: a fact that is not a boolean is refused', () => {
    for (const name of Object.keys(ONE_FILE)) {
        assert.throws(() => decideFileDrop({ ...ONE_FILE, [name]: 1 }), new RegExp(`File drop ${name} must be a boolean`));
    }
});
