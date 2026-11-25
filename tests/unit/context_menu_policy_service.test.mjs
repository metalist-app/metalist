import assert from 'node:assert/strict';
import test from 'node:test';

import {
    MENU, MENU_TARGET, decideContextMenu,
} from '../../app/static/js/modules/mode-manager/services/context-menu-policy-service.js';

// A right-click on something of the page that has no menu.
const ELSEWHERE = Object.freeze({
    isLoading: false,
    hasElement: true,
    isInOwnMenuArea: false,
    isInFolderTree: false,
    isOnRobot: false,
    target: MENU_TARGET.NONE,
    isPastTextUnselected: false,
    isOnTag: false,
    isOnNote: false,
    hasSelectedText: false,
    isOnLink: false,
    isOnList: false,
});
const ON_NOTE = Object.freeze({ ...ELSEWHERE, isOnNote: true, isOnList: true });
const IN_TAG_BAR = Object.freeze({ ...ON_NOTE, target: MENU_TARGET.TAG_BAR_INPUT });
const IN_SEARCH = Object.freeze({ ...ELSEWHERE, target: MENU_TARGET.SEARCH_INPUT });

const CASES = [
    ['nothing with a menu', ELSEWHERE, MENU.NONE],
    ['while loading', { ...ON_NOTE, isLoading: true }, MENU.NONE],
    ['on nothing of the page', { ...ELSEWHERE, hasElement: false }, MENU.NONE],
    ['in a full-screen note or the AI chat', { ...ON_NOTE, isInOwnMenuArea: true }, MENU.NONE],
    ['in the folder tree', { ...ELSEWHERE, isInFolderTree: true }, MENU.FOLDER_TREE],
    ['in the folder tree, in the tabs rail', { ...ELSEWHERE, isInFolderTree: true, target: MENU_TARGET.TABS_RAIL }, MENU.FOLDER_TREE],
    ['on a note\'s robot', { ...ON_NOTE, isOnRobot: true }, MENU.TAG_PROPOSALS],
    ['on a robot in the view rail', { ...ON_NOTE, isOnRobot: true, target: MENU_TARGET.VIEW_RAIL }, MENU.TAG_PROPOSALS],
    ['on a suggested tag', { ...ON_NOTE, target: MENU_TARGET.TAG_SUGGESTION }, MENU.SUGGESTED_TAG],
    ['past the tags in a tag bar', { ...IN_TAG_BAR, isPastTextUnselected: true }, MENU.TAG_BAR],
    ['past the tags wins over a tag found', { ...IN_TAG_BAR, isPastTextUnselected: true, isOnTag: true }, MENU.TAG_BAR],
    ['on a tag in a tag bar', { ...IN_TAG_BAR, isOnTag: true }, MENU.TAG_IN_TAG_BAR],
    ['in a tag bar, on no tag: not the note\'s menu', IN_TAG_BAR, MENU.NONE],
    ['past what is typed in the search box', { ...IN_SEARCH, isPastTextUnselected: true }, MENU.SEARCH_BAR],
    ['on a tag in the search box', { ...IN_SEARCH, isOnTag: true }, MENU.TAG_IN_SEARCH],
    ['in the search box, on no tag', IN_SEARCH, MENU.NONE],
    ['in the view rail', { ...ELSEWHERE, target: MENU_TARGET.VIEW_RAIL }, MENU.VIEW_RAIL],
    ['in the view rail over a note', { ...ON_NOTE, target: MENU_TARGET.VIEW_RAIL }, MENU.VIEW_RAIL],
    ['in the tabs rail', { ...ELSEWHERE, target: MENU_TARGET.TABS_RAIL }, MENU.TABS_RAIL],
    ['on a note', ON_NOTE, MENU.NOTE],
    ['on a note with text selected', { ...ON_NOTE, hasSelectedText: true }, MENU.NOTE_SELECTION],
    ['on a link in a note', { ...ON_NOTE, isOnLink: true }, MENU.LINK],
    ['on a link in a note with text selected', { ...ON_NOTE, isOnLink: true, hasSelectedText: true }, MENU.NOTE_SELECTION],
    ['on a link outside any note', { ...ELSEWHERE, isOnLink: true }, MENU.LINK],
    ['on the list between notes', { ...ELSEWHERE, isOnList: true }, MENU.VIEW],
];

for (const [what, facts, expected] of CASES) {
    test(`right-click: ${what}`, () => {
        assert.equal(decideContextMenu(facts), expected);
    });
}

test('right-click: every menu is reached by a case', () => {
    const reached = new Set(CASES.map(([, , menu]) => menu));
    assert.deepEqual([...reached].sort(), Object.values(MENU).sort());
});

test('right-click: a fact of the wrong kind is refused', () => {
    for (const name of Object.keys(ELSEWHERE).filter((key) => key !== 'target')) {
        assert.throws(() => decideContextMenu({ ...ELSEWHERE, [name]: 'yes' }), new RegExp(`Context menu ${name} must be a boolean`));
    }
    assert.throws(() => decideContextMenu({ ...ELSEWHERE, target: 'note' }), /target must be a MENU_TARGET/);
});
