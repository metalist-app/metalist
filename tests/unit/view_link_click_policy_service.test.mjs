import assert from 'node:assert/strict';
import test from 'node:test';

import {
    SEARCH_LINK_GOES, VIEW_LINK, VIEW_LINK_CLICK, decideSearchLinkTarget, decideViewLinkClick,
} from '../../app/static/js/modules/mode-manager/services/view-link-click-policy-service.js';

const { BACKLINKS, SEARCH, EMBED_FOLD, EMBED_RESULT, EMBED_ELSEWHERE } = VIEW_LINK;
const reading = { isEditing: false, isConnected: true };
const editing = { isEditing: true, isConnected: true };
const offline = { isEditing: false, isConnected: false };
const editingOffline = { isEditing: true, isConnected: false };

// Every case: [what it is, the click, what it does, whether the edit is saved and left first].
const CASES = [
    ['the Referenced by badge', { ...reading, link: BACKLINKS }, VIEW_LINK_CLICK.OPEN_BACKLINKS, false],
    ['a search link', { ...reading, link: SEARCH }, VIEW_LINK_CLICK.OPEN_SEARCH, false],
    ['an embedded search\'s result', { ...reading, link: EMBED_RESULT }, VIEW_LINK_CLICK.OPEN_NOTE, false],
    ['an embedded search\'s arrow', { ...reading, link: EMBED_FOLD }, VIEW_LINK_CLICK.FOLD_EMBED, false],
    ['elsewhere in an embedded search', { ...reading, link: EMBED_ELSEWHERE }, VIEW_LINK_CLICK.IGNORE, false],

    // A view opened over a note being edited: the edit is saved and left first.
    ['the Referenced by badge, while editing', { ...editing, link: BACKLINKS }, VIEW_LINK_CLICK.OPEN_BACKLINKS, true],
    ['a search link, while editing', { ...editing, link: SEARCH }, VIEW_LINK_CLICK.OPEN_SEARCH, true],
    ['an embedded search\'s result, while editing', { ...editing, link: EMBED_RESULT }, VIEW_LINK_CLICK.OPEN_NOTE, true],
    // Folding opens no view: the edit goes on.
    ['an embedded search\'s arrow, while editing', { ...editing, link: EMBED_FOLD }, VIEW_LINK_CLICK.FOLD_EMBED, false],
    ['elsewhere in an embedded search, while editing', { ...editing, link: EMBED_ELSEWHERE }, VIEW_LINK_CLICK.IGNORE, false],

    ['the Referenced by badge, disconnected', { ...offline, link: BACKLINKS }, VIEW_LINK_CLICK.IGNORE_DISCONNECTED, false],
    ['a search link, disconnected', { ...offline, link: SEARCH }, VIEW_LINK_CLICK.IGNORE_DISCONNECTED, false],
    ['an embedded search\'s result, disconnected', { ...offline, link: EMBED_RESULT }, VIEW_LINK_CLICK.IGNORE_DISCONNECTED, false],
    // The fold is kept in the page: it needs no server.
    ['an embedded search\'s arrow, disconnected', { ...offline, link: EMBED_FOLD }, VIEW_LINK_CLICK.FOLD_EMBED, false],
    ['elsewhere in an embedded search, disconnected', { ...offline, link: EMBED_ELSEWHERE }, VIEW_LINK_CLICK.IGNORE, false],
    // The edit is not left for a click that does nothing.
    ['a search link, editing and disconnected', { ...editingOffline, link: SEARCH }, VIEW_LINK_CLICK.IGNORE_DISCONNECTED, false],
];

for (const [what, click, action, leavesEditing] of CASES) {
    test(`${what}: ${action}`, () => {
        assert.deepEqual(decideViewLinkClick(click), { action, leavesEditing });
    });
}

test('every link has a row for reading, editing and disconnected', () => {
    for (const link of Object.values(VIEW_LINK)) {
        for (const state of [reading, editing, offline]) {
            const rows = CASES.filter(([, click]) => click.link === link
                && click.isEditing === state.isEditing && click.isConnected === state.isConnected);
            assert.equal(rows.length, 1, `${link} ${JSON.stringify(state)}`);
        }
    }
});

test('a search link goes to the search context with its terms, or a new one', () => {
    assert.equal(decideSearchLinkTarget({ found: false, tabId: '', activeTabId: 'a' }), SEARCH_LINK_GOES.NEW_CONTEXT);
    assert.equal(decideSearchLinkTarget({ found: true, tabId: 'b', activeTabId: 'a' }), SEARCH_LINK_GOES.OTHER_CONTEXT);
    // Already there: the context you are in is left as it is.
    assert.equal(decideSearchLinkTarget({ found: true, tabId: 'a', activeTabId: 'a' }), SEARCH_LINK_GOES.STAYS);
});

test('what cannot be is refused', () => {
    assert.throws(() => decideViewLinkClick({ ...reading, link: 'tag' }), /requires a link/);
    assert.throws(() => decideViewLinkClick({ link: SEARCH, isEditing: false }), /isConnected must be a boolean/);
    assert.throws(() => decideSearchLinkTarget({ found: undefined, tabId: 'a', activeTabId: 'a' }), /whether a search context was found/);
    assert.throws(() => decideSearchLinkTarget({ found: true, tabId: '', activeTabId: 'a' }), /must have an id/);
    assert.throws(() => decideSearchLinkTarget({ found: false, tabId: '', activeTabId: '' }), /needs the search context shown/);
});
