// What a click does on the links that open another view: the Referenced by badge, a link that
// opens a search, and an embedded search (docs/ui/references.md, docs/ready-to-build/search-links.md).
// The decision alone, so a test can run every case; mouse-events.js reads the click and carries
// it out (docs/future-plans/one-writer-refactoring.md, idea 6).

export const VIEW_LINK = Object.freeze({
    // The Referenced by badge of a note.
    BACKLINKS: 'backlinks',
    // A link that opens a search; an embedded search's heading and "… and N more" are such links.
    SEARCH: 'search',
    // In an embedded search: its fold arrow, one of its results, and the rest of it.
    EMBED_FOLD: 'embedFold',
    EMBED_RESULT: 'embedResult',
    EMBED_ELSEWHERE: 'embedElsewhere',
});

export const VIEW_LINK_CLICK = Object.freeze({
    // Nothing happens, and nothing is said.
    IGNORE: 'ignore',
    // Nothing happens while the server cannot be reached; the caller notes it.
    IGNORE_DISCONNECTED: 'ignoreDisconnected',
    OPEN_BACKLINKS: 'openBacklinks',
    OPEN_SEARCH: 'openSearch',
    FOLD_EMBED: 'foldEmbed',
    OPEN_NOTE: 'openNote',
});

const OPENS = Object.freeze({
    [VIEW_LINK.BACKLINKS]: VIEW_LINK_CLICK.OPEN_BACKLINKS,
    [VIEW_LINK.SEARCH]: VIEW_LINK_CLICK.OPEN_SEARCH,
    [VIEW_LINK.EMBED_RESULT]: VIEW_LINK_CLICK.OPEN_NOTE,
});

/**
 * What a click on `link` (a VIEW_LINK) does.
 * - An embedded search's arrow folds it, connected or not; a click elsewhere in it does nothing.
 * - Every other link opens its view, and a note being edited is saved and left first, as for
 *   any view opened over it. Disconnected, none of them acts.
 */
export function decideViewLinkClick({ link, isEditing, isConnected }) {
    if (!Object.values(VIEW_LINK).includes(link)) {
        throw new Error(`View link click requires a link, got ${link}`);
    }
    for (const [name, value] of Object.entries({ isEditing, isConnected })) {
        if (typeof value !== 'boolean') {
            throw new Error(`View link click ${name} must be a boolean`);
        }
    }
    if (link === VIEW_LINK.EMBED_FOLD) {
        return { action: VIEW_LINK_CLICK.FOLD_EMBED, leavesEditing: false };
    }
    if (link === VIEW_LINK.EMBED_ELSEWHERE) {
        return { action: VIEW_LINK_CLICK.IGNORE, leavesEditing: false };
    }
    if (!isConnected) {
        return { action: VIEW_LINK_CLICK.IGNORE_DISCONNECTED, leavesEditing: false };
    }
    return { action: OPENS[link], leavesEditing: isEditing };
}

export const SEARCH_LINK_GOES = Object.freeze({
    // No search context has these terms: a new one.
    NEW_CONTEXT: 'newContext',
    // Another search context has them: that one is shown.
    OTHER_CONTEXT: 'otherContext',
    // The context shown has them: nothing changes.
    STAYS: 'stays',
});

/**
 * Where a search link goes, from the server's answer about its search (`found`, and the
 * `tabId` of the search context with the same terms): the context you were in is left as it
 * was (search-links.md §3).
 */
export function decideSearchLinkTarget({ found, tabId, activeTabId }) {
    if (typeof found !== 'boolean') {
        throw new Error('A search link\'s answer must say whether a search context was found');
    }
    if (typeof activeTabId !== 'string' || activeTabId === '') {
        throw new Error('A search link needs the search context shown');
    }
    if (!found) {
        return SEARCH_LINK_GOES.NEW_CONTEXT;
    }
    if (typeof tabId !== 'string' || tabId === '') {
        throw new Error('A search context found for a search link must have an id');
    }
    if (tabId === activeTabId) {
        return SEARCH_LINK_GOES.STAYS;
    }
    return SEARCH_LINK_GOES.OTHER_CONTEXT;
}
