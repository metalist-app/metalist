// A read-only vault's right-click menus (a lapsed hosted account's, docs/future-plans/
// hosted-account-states.md §3): what would change the notes, their files or the folders is
// left out, as inapplicable items always are. The server refuses each of them itself
// (app/services/vault_access.py); this only decides what is offered. Reminders and Edit Tag
// Relationships… stay: they open for reading (the maintainer, 2026-12-03).

const CHANGING_ITEM_IDS = new Set([
    // A note's text, place and tags.
    'paste-into-note', 'paste-note', 'paste-note-child', 'paste-note-at-top',
    'add-sibling-note', 'add-child-note', 'add-note-one-level-out', 'add-note-at-top',
    'move-note-to-top', 'move-note-up', 'move-note-down', 'move-note-to-bottom',
    'indent-note', 'outdent-note', 'delete-note',
    'link-to', 'embed', 'remove-formatting', 'insert-format', 'add-style', 'add-excalidraw-diagram',
    'add-selection-as-tag', 'tag-notes-in-view', 'replace-text', 'undo', 'redo',
    'suggest-tags-with-ai', 'suggest-tags-this-note', 'suggest-tags-with-children',
    'accept-all-suggested-tags', 'reject-all-suggested-tags', 'save-ai-response',
    // Files and images in a note.
    'edit-diagram', 'rename-file', 'convert-file-to-note',
    'make-image-bigger', 'make-image-smaller', 'reset-image-size',
    // Folders.
    'virtual-folder-new', 'virtual-folder-new-inside', 'virtual-folder-rename', 'virtual-folder-delete',
]);

function withoutChanging(item) {
    if (CHANGING_ITEM_IDS.has(item.id)) {
        return null;
    }
    if (!Array.isArray(item.submenu)) {
        return item;
    }
    const kept = menuItemsOfReadOnlyVault(item.submenu);
    if (kept.length === 0) {
        return null;
    }
    return { ...item, submenu: kept };
}

/** `items` without what changes the vault; a group left empty goes with them. */
export function menuItemsOfReadOnlyVault(items) {
    if (!Array.isArray(items)) {
        throw new Error('menuItemsOfReadOnlyVault requires the menu items');
    }
    return items.map(withoutChanging).filter((item) => item !== null);
}
