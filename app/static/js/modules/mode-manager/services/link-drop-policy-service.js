import { cleanTrackingFromUrl } from '../../url-tracking-cleaner.js';

// What a link dragged from a browser does when it is dropped on MetaList
// (docs/ui/paste-sanitization.md, "A link dropped from a browser"; agreed 2026-11-02).

// How every browser hands a dragged link over, one address per line.
export const LINK_LIST_TYPE = 'text/uri-list';
// Only addresses of web pages become notes; javascript:, file:, data: and the rest never do.
const WEB_SCHEMES = Object.freeze(['http:', 'https:']);
const COMMENT_MARK = '#';

export const LINK_DROP = Object.freeze({
    // Left to the browser, as before: no web address among what was dropped.
    NOTHING: 'nothing',
    // While a note is being edited the links go into it, wherever they are let go.
    INTO_EDITED_NOTE: 'intoEditedNote',
    // A note for each link, at the top; on a folder of the tree, filed in it.
    NEW_NOTES: 'newNotes',
});

/** Whether a drag carries a link list: all a browser says before the drop. */
export function carriesLinkList(types) {
    if (types === null || typeof types !== 'object' || typeof types.length !== 'number') {
        throw new Error('carriesLinkList requires the drag\'s types');
    }
    return Array.from(types).includes(LINK_LIST_TYPE);
}

/**
 * The web addresses of a dropped link list, in the order given, each once, without their
 * tracking parameters. Lines that are comments, or no http(s) address, are left out.
 */
export function linksInUriList(uriList) {
    if (typeof uriList !== 'string') {
        throw new Error('linksInUriList requires the link list as text');
    }
    const links = [];
    for (const line of uriList.split(/\r?\n/)) {
        const address = line.trim();
        if (address === '' || address.startsWith(COMMENT_MARK) || !URL.canParse(address)) continue;
        if (!WEB_SCHEMES.includes(new URL(address).protocol)) continue;
        const cleaned = cleanTrackingFromUrl(address);
        if (!links.includes(cleaned)) links.push(cleaned);
    }
    return links;
}

function requireBooleans(facts) {
    for (const [name, value] of Object.entries(facts)) {
        if (typeof value !== 'boolean') {
            throw new Error(`Link drop ${name} must be a boolean`);
        }
    }
}

/**
 * Whether MetaList takes a dragged link, asked while it is dragged over the page and again
 * when it is dropped. `hasLinkList`: the drag carries a link list. `hasFiles`: it carries
 * files, so it stays a file drop. `startedInThisPage`: it was dragged from MetaList itself.
 * `isOnTextField`: it is over a field of its own (the search box, a tag bar, a field of a
 * dialog), where the browser puts the address as text. `hasOpenDialog`: a dialog is open.
 */
export function takesLinkDrag(facts) {
    const { hasLinkList, hasFiles, startedInThisPage, isOnTextField, hasOpenDialog } = facts;
    requireBooleans({ hasLinkList, hasFiles, startedInThisPage, isOnTextField, hasOpenDialog });
    return hasLinkList && !hasFiles && !startedInThisPage && !isOnTextField && !hasOpenDialog;
}

/**
 * What a taken drop does. `linkCount`: the web addresses dropped. `hasEditingTarget`: a note is
 * being edited.
 */
export function decideLinkDrop(facts) {
    const { linkCount, hasEditingTarget } = facts;
    requireBooleans({ hasEditingTarget });
    if (!Number.isInteger(linkCount) || linkCount < 0) {
        throw new Error('Link drop linkCount must be a count');
    }
    if (linkCount === 0) return LINK_DROP.NOTHING;
    if (hasEditingTarget) return LINK_DROP.INTO_EDITED_NOTE;
    return LINK_DROP.NEW_NOTES;
}

/**
 * The effect to show while a link is dragged over MetaList. A browser cancels a drop whose
 * effect the drag's source does not allow, and some sources allow only "link".
 */
export function linkDropEffect(effectAllowed) {
    if (typeof effectAllowed !== 'string') {
        throw new Error('linkDropEffect requires the drag\'s allowed effects');
    }
    const allowed = effectAllowed.toLowerCase();
    if (allowed.includes('link') && !allowed.includes('copy')) return 'link';
    return 'copy';
}
