import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ApplicationState } from '../../app/static/js/modules/application-state.js';
import * as FOLDER_TERMS from '../../app/static/js/modules/mode-manager/services/folder-search-terms.js';

// The folder tree is read only while it shows (docs/design/hosted-search-stall.md, "The folder tree"):
// until 2026-12-24 every view asked for it, shown or not.

const source = readFileSync(new URL('../../app/static/js/modules/mode-manager/services/virtual-folders-service.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export \{.*\r?\n/gm, '').replace(/^export /gm, '');

const HOME = 'home';
const REFERENCE = 'reference';

function answerFor(search) {
    const { kind, folders } = FOLDER_TERMS.chosenFoldersOfSearch(search);
    return {
        chosenKind: kind, chosenFolders: folders, folders: ['Work/', 'Work/Client/'],
        noteCounts: { '': 3, 'Work/': 2, 'Work/Client/': 1 }, noteTotals: { '': 3, 'Work/': 2, 'Work/Client/': 1 },
    };
}

function tree() {
    const page = { isShown: false, isReference: false, asked: [], answers: [], html: '', isOn: false };
    const element = {
        hidden: true, addEventListener() {}, setAttribute() {},
        get innerHTML() { return page.html; }, set innerHTML(html) { page.html = html; },
    };
    class Button { setAttribute() {} }
    const button = new Button();
    const mode = { tabs: { [HOME]: { searchQuery: '' }, [REFERENCE]: { searchQuery: 'the note' } }, isUntaggedViewOf: () => false };
    Object.defineProperty(mode, 'activeTabId', { get: () => (page.isReference ? REFERENCE : HOME) });
    const dependencies = {
        ApplicationState, ...FOLDER_TERMS, ModeContext: mode, HTMLButtonElement: Button, escapeHtml: (text) => text,
        isVirtualFoldersShown: () => page.isShown,
        isViewingReferenceSource: () => page.isReference,
        getActiveReferenceChain: () => [{ fromTabId: HOME }],
        initVirtualFoldersWidth() {},
        analyzeSearchQueryInput: (text) => ({ sanitizedText: text }),
        NotesAPI: {
            viewScope: () => ({ search: mode.tabs[mode.activeTabId].searchQuery, tabId: mode.activeTabId, isUntaggedView: false }),
            listVirtualFolders: (scope) => {
                page.asked.push(scope);
                return new Promise((resolve) => page.answers.push(() => resolve(answerFor(scope.search))));
            },
        },
        document: {
            getElementById: (id) => (id === 'virtual-folders' ? element : button),
            body: { classList: { toggle: (_, isOn) => { page.isOn = isOn; } } },
        },
    };
    const service = new Function(...Object.keys(dependencies),
        `${source}\nreturn { updateVirtualFolders, readVirtualFolders, startVirtualFolders, showFolderOfActiveContext };`)(...Object.values(dependencies));
    return { page, mode, ...service };
}

test('a view with the tree hidden asks nothing', async () => {
    const { page, updateVirtualFolders } = tree();
    await updateVirtualFolders();
    await updateVirtualFolders();
    assert.deepEqual([page.asked, page.html, page.isOn], [[], '', false]);
});

test('the tree has its place before its folders are read', () => {
    const { page, startVirtualFolders } = tree();
    page.isShown = true;
    startVirtualFolders();
    assert.deepEqual([page.isOn, page.html, page.asked], [true, '', []]);
});

test('opened, it waits for its own read rather than show counts of an earlier search', async () => {
    const { page, mode, updateVirtualFolders, readVirtualFolders, showFolderOfActiveContext } = tree();
    page.isShown = true;
    const first = updateVirtualFolders();
    page.answers[0]();
    await first;
    assert.match(page.html, /Work\//);
    page.isShown = false;
    mode.tabs[HOME].searchQuery = 'Work/Client/';
    await updateVirtualFolders();
    // The click asks for the folders and to show the tree at once: here the second is answered first.
    const opening = readVirtualFolders();
    page.isShown = true;
    showFolderOfActiveContext();
    assert.deepEqual([page.isOn, page.html], [true, '']);
    page.answers[1]();
    await opening;
    // The folder searched for while the tree was hidden is there to see, its parent open.
    assert.match(page.html, /data-virtual-folder="Work\/Client\/"/);
    assert.equal(page.asked.length, 2);
});

test('an answer overtaken by a later view\'s is not drawn', async () => {
    const { page, mode, updateVirtualFolders } = tree();
    page.isShown = true;
    mode.tabs[HOME].searchQuery = 'Work/Client/';
    const earlier = updateVirtualFolders();
    mode.tabs[HOME].searchQuery = '';
    const later = updateVirtualFolders();
    page.answers[1]();
    await later;
    const drawn = page.html;
    page.answers[0]();
    await earlier;
    assert.equal(page.html, drawn);
});

test('a reference view keeps the folders of its search, and reads them there if they are not here', async () => {
    const { page, mode, updateVirtualFolders, readVirtualFolders } = tree();
    mode.tabs[HOME].searchQuery = 'Work/';
    page.isReference = true;
    await updateVirtualFolders();
    assert.deepEqual(page.asked, [], 'hidden');
    page.isShown = true;
    const opening = readVirtualFolders();
    page.answers[0]();
    await opening;
    assert.deepEqual(page.asked, [{ search: 'Work/', tabId: HOME, isUntaggedView: false }]);
    await updateVirtualFolders();
    assert.equal(page.asked.length, 1, 'a later view there keeps them');
});
