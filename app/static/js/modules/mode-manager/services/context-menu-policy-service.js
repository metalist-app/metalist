// Which menu a right-click opens. The decision alone, so a test can run every case;
// context-menu-events.js reads the page and opens it
// (docs/future-plans/one-writer-refactoring.md, idea 6).

export const MENU = Object.freeze({
    // MetaList opens no menu of its own here.
    NONE: 'none',
    FOLDER_TREE: 'folderTree',
    // The robot that counts a note's proposed tags.
    TAG_PROPOSALS: 'tagProposals',
    // A tag offered under the search box or a tag bar.
    SUGGESTED_TAG: 'suggestedTag',
    // A tag bar, past its tags.
    TAG_BAR: 'tagBar',
    // A tag typed in a tag bar.
    TAG_IN_TAG_BAR: 'tagInTagBar',
    // The search box, past what is typed.
    SEARCH_BAR: 'searchBar',
    // A tag typed in the search box.
    TAG_IN_SEARCH: 'tagInSearch',
    VIEW_RAIL: 'viewRail',
    TABS_RAIL: 'tabsRail',
    // A note with text selected in it.
    NOTE_SELECTION: 'noteSelection',
    LINK: 'link',
    NOTE: 'note',
    // The list between notes, or the empty space below a short list.
    VIEW: 'view',
});

// What context-menu-target-service.js found under the pointer, before any note.
export const MENU_TARGET = Object.freeze({
    NONE: 'none',
    TAG_SUGGESTION: 'tag-suggestion',
    TAG_BAR_INPUT: 'tag-bar-input',
    SEARCH_INPUT: 'search-input',
    VIEW_RAIL: 'view-rail',
    TABS_RAIL: 'tabs-rail',
});

const MENU_BY_PLAIN_TARGET = Object.freeze({
    [MENU_TARGET.TAG_SUGGESTION]: MENU.SUGGESTED_TAG,
    [MENU_TARGET.VIEW_RAIL]: MENU.VIEW_RAIL,
    [MENU_TARGET.TABS_RAIL]: MENU.TABS_RAIL,
});

// In a text box: [past the text with nothing selected, on a tag].
const MENUS_BY_TEXT_BOX = Object.freeze({
    [MENU_TARGET.TAG_BAR_INPUT]: [MENU.TAG_BAR, MENU.TAG_IN_TAG_BAR],
    [MENU_TARGET.SEARCH_INPUT]: [MENU.SEARCH_BAR, MENU.TAG_IN_SEARCH],
});

/**
 * The menu a right-click opens. `hasElement`: the click is on something of the page.
 * `isInOwnMenuArea`: in a full-screen note or the AI chat, which have their own. `target`: a
 * MENU_TARGET. In a text box, `isPastTextUnselected`: the click is past what is typed, with
 * nothing selected; `isOnTag`: a tag is selected or under the pointer. `hasSelectedText`: the
 * note under the pointer has text selected. `isOnList`: on the list, or on the page around it.
 */
export function decideContextMenu(facts) {
    const {
        isLoading, hasElement, isInOwnMenuArea, isInFolderTree, isOnRobot, target,
        isPastTextUnselected, isOnTag, isOnNote, hasSelectedText, isOnLink, isOnList,
    } = facts;
    for (const [name, value] of Object.entries({
        isLoading, hasElement, isInOwnMenuArea, isInFolderTree, isOnRobot,
        isPastTextUnselected, isOnTag, isOnNote, hasSelectedText, isOnLink, isOnList,
    })) {
        if (typeof value !== 'boolean') {
            throw new Error(`Context menu ${name} must be a boolean`);
        }
    }
    if (!Object.values(MENU_TARGET).includes(target)) {
        throw new Error('Context menu target must be a MENU_TARGET');
    }
    if (isLoading || !hasElement || isInOwnMenuArea) {
        return MENU.NONE;
    }
    if (isInFolderTree) {
        return MENU.FOLDER_TREE;
    }
    if (isOnRobot) {
        return MENU.TAG_PROPOSALS;
    }
    if (Object.hasOwn(MENU_BY_PLAIN_TARGET, target)) {
        return MENU_BY_PLAIN_TARGET[target];
    }
    if (Object.hasOwn(MENUS_BY_TEXT_BOX, target)) {
        return textBoxMenu(MENUS_BY_TEXT_BOX[target], { isPastTextUnselected, isOnTag });
    }
    return noteOrListMenu({ isOnNote, hasSelectedText, isOnLink, isOnList });
}

function textBoxMenu([pastTextMenu, tagMenu], { isPastTextUnselected, isOnTag }) {
    if (isPastTextUnselected) {
        return pastTextMenu;
    }
    if (isOnTag) {
        return tagMenu;
    }
    return MENU.NONE;
}

// Selected text in a note comes before a link in it; a link comes before its note.
function noteOrListMenu({ isOnNote, hasSelectedText, isOnLink, isOnList }) {
    if (isOnNote && hasSelectedText) {
        return MENU.NOTE_SELECTION;
    }
    if (isOnLink) {
        return MENU.LINK;
    }
    if (isOnNote) {
        return MENU.NOTE;
    }
    if (isOnList) {
        return MENU.VIEW;
    }
    return MENU.NONE;
}
