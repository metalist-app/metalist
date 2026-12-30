import {
    baseRootSortMode,
    isRootReorderLocked,
    isRootSortModeReversed,
    normalizeRootSortMode,
    ROOT_SORT_MODES,
    rootSortModeWithDirection,
} from '../mode-manager/services/root-sort-service.js';
import {
    DATE_RANGE_FIELDS,
    DATE_RANGE_KINDS,
    DATE_RANGE_PRESETS,
} from '../mode-manager/services/date-range-kinds.js';
import { THEME_CHOICES } from '../theme-choices.js';
import {
    FILE_FILTER_KINDS, FILE_KINDS_ON_THEIR_WAY, LINK_FILTER_CHOICES, fileFilterMenuLabel, isFileFilterKind, isLinkFilterKind,
} from '../mode-manager/services/file-filter-kinds.js';
import { SUBMENU_ON_ITS_WAY } from './context-menu-service.js';

export const SUGGEST_TAGS_WITH_AI_ID = 'suggest-tags-with-ai';

// Menu rules (docs/ui/modals.md, "Dialog and menu conventions", rule 8): a trailing "…"
// means a dialog asks for more before anything happens; destructive items come last;
// items that cannot apply are left out; labels are in Title Case.

// The current choice in a submenu is ticked and can be picked like any other; picking it
// changes nothing (it is already in effect).
function keepCurrentChoice() {}

function choiceItem({ id, label, icon, isCurrent, onChoose, separated }) {
    const item = { id, label, checked: isCurrent, enabled: true, onSelect: isCurrent ? keepCurrentChoice : onChoose };
    if (icon !== null) {
        item.icon = icon;
    }
    if (separated) {
        item.separated = true;
    }
    return item;
}

// A menu never opens with a separator line above its first item.
function withoutLeadingSeparator(items) {
    if (items.length === 0 || items[0].separated !== true) {
        return items;
    }
    return [{ ...items[0], separated: false }, ...items.slice(1)];
}

function buildTagContextItems(context, handlers) {
    if (!context || typeof context !== 'object') {
        throw new Error('buildTagContextItems requires context object');
    }
    if (!handlers || typeof handlers !== 'object') {
        throw new Error('buildTagContextItems requires handlers object');
    }

    const tag = context.tag;
    if (typeof tag !== 'string' || tag.trim() === '') {
        throw new Error('Tag context missing tag');
    }
    const onEditTagRelationships = handlers.onEditTagRelationships;
    if (typeof onEditTagRelationships !== 'function') {
        throw new Error('Tag context missing onEditTagRelationships handler');
    }
    const explanation = context.explanation;
    if (!explanation || typeof explanation.heading !== 'string' || !Array.isArray(explanation.lines)) {
        throw new Error('Tag context missing explanation { heading, lines }');
    }

    const editTagRelationships = {
        id: 'edit-tag-relationships',
        label: 'Edit Tag Relationships…',
        icon: 'link',
        enabled: true,
        onSelect: () => onEditTagRelationships(tag),
    };
    // A suggestion says why it is suggested, an entered tag what MetaList knows about it, below its
    // actions: the explanation's length varies, so the actions stay at a fixed place under the pointer.
    if (explanation.lines.length === 0) {
        return [editTagRelationships];
    }
    return [
        editTagRelationships,
        { kind: 'explanation', id: 'tag-explanation', label: explanation.heading, lines: explanation.lines },
    ];
}

// ⌘+ and ⌘− over a picture or diagram resize it (context-menu-events.js).
function imageResizeShortcut(context, key) {
    if (typeof context.isMac !== 'boolean') {
        throw new Error('Image menu context missing isMac boolean');
    }
    return formatMenuShortcut({ isMac: context.isMac, mod: true, alt: false, shift: false, key });
}

// Right-clicking a rendered Excalidraw diagram: edit it, resize it, zoom it, or save the .excalidraw file.
function buildDiagramItems(context, imageContext, handlers) {
    for (const [name, handler] of Object.entries(handlers)) {
        if (typeof handler !== 'function') {
            throw new Error(`Diagram context missing ${name} handler`);
        }
    }
    const items = [{
        id: 'edit-diagram',
        label: 'Edit Diagram',
        icon: 'diagram',
        enabled: context.canEditDiagram === true,
        onSelect: () => handlers.onEditDiagram(imageContext),
    }];
    items.push({
        id: 'make-image-bigger',
        label: 'Make Bigger',
        icon: 'zoom_in',
        enabled: true,
        shortcut: imageResizeShortcut(context, '+'),
        onSelect: () => handlers.onMakeImageBigger(imageContext),
    }, {
        id: 'make-image-smaller',
        label: 'Make Smaller',
        icon: 'zoom_out',
        enabled: true,
        shortcut: imageResizeShortcut(context, '\u2212'),
        onSelect: () => handlers.onMakeImageSmaller(imageContext),
    }, {
        id: 'reset-image-size',
        label: 'Reset Size',
        icon: 'restart_alt',
        enabled: true,
        onSelect: () => handlers.onResetImageSize(imageContext),
    });
    items.push({
        id: 'zoom-diagram',
        label: 'Zoom Diagram',
        icon: 'zoom',
        enabled: true,
        separated: true,
        onSelect: () => handlers.onZoomImage(imageContext),
    }, {
        id: 'save-diagram',
        label: 'Save Diagram File',
        icon: 'download',
        enabled: true,
        onSelect: () => handlers.onSaveDiagram(imageContext),
    }, buildRenameFileItem(imageContext.fileId, handlers.onRenameFile));
    return items;
}

// Renaming changes the name every card of the file shows and its downloads use (docs/ui/references.md).
function buildRenameFileItem(fileId, onRenameFile) {
    if (typeof fileId !== 'string' || fileId === '') {
        throw new Error('Rename File needs the file id');
    }
    if (typeof onRenameFile !== 'function') {
        throw new Error('Note context missing onRenameFile handler');
    }
    return {
        id: 'rename-file',
        label: 'Rename File…',
        icon: 'rename',
        enabled: true,
        onSelect: () => onRenameFile(fileId),
    };
}

function buildReferenceSourceItem(referenceNoteId, onOpenReferenceSource) {
    if (typeof referenceNoteId !== 'string' || referenceNoteId.trim() === '') {
        throw new Error('Reference context requires non-empty referenceNoteId');
    }
    if (typeof onOpenReferenceSource !== 'function') {
        throw new Error('Reference context missing onOpenReferenceSource handler');
    }
    return {
        id: 'open-reference-source',
        label: 'Go to Source Note',
        icon: 'note_reference',
        enabled: true,
        onSelect: () => onOpenReferenceSource(referenceNoteId),
    };
}

function buildNoteContextItems(context, handlers) {
    if (!context || typeof context !== 'object') {
        throw new Error('buildNoteContextItems requires context object');
    }
    if (!handlers || typeof handlers !== 'object') {
        throw new Error('buildNoteContextItems requires handlers object');
    }

    const noteId = context.noteId;
    if (typeof noteId !== 'string' || noteId.trim() === '') {
        throw new Error('Note context missing noteId');
    }
    const noteTimestamps = context.noteTimestamps;
    if (!noteTimestamps || typeof noteTimestamps !== 'object' || Array.isArray(noteTimestamps)) {
        throw new Error('Note context missing noteTimestamps object');
    }
    if (typeof noteTimestamps.created !== 'string' || noteTimestamps.created.length === 0) {
        throw new Error('Note context missing created timestamp');
    }
    if (typeof noteTimestamps.updated !== 'string' || noteTimestamps.updated.length === 0) {
        throw new Error('Note context missing updated timestamp');
    }
    const onAddSiblingNote = handlers.onAddSiblingNote;
    const onAddChildNote = handlers.onAddChildNote;
    const onAddNoteAtTop = handlers.onAddNoteAtTop;
    const onDeleteNote = handlers.onDeleteNote;
    const onMoveNoteToTop = handlers.onMoveNoteToTop;
    const onCopySelection = handlers.onCopySelection;
    const onAddSelectionAsTag = handlers.onAddSelectionAsTag;
    const onAddStyle = handlers.onAddStyle;
    const onRemoveFormatting = handlers.onRemoveFormatting;
    const onCopyNote = handlers.onCopyNote;
    const onPasteNote = handlers.onPasteNote;
    const onPasteNoteChild = handlers.onPasteNoteChild;
    const onOpenReferenceSource = handlers.onOpenReferenceSource;
    const onCopyImage = handlers.onCopyImage;
    const onMakeImageBigger = handlers.onMakeImageBigger;
    const onMakeImageSmaller = handlers.onMakeImageSmaller;
    const onResetImageSize = handlers.onResetImageSize;
    const onSaveImage = handlers.onSaveImage;
    const onDownloadFile = handlers.onDownloadFile;
    if (typeof onDownloadFile !== 'function') {
        throw new Error('Note context missing onDownloadFile handler');
    }
    const onZoomImage = handlers.onZoomImage;
    const onOpenImageInNewTab = handlers.onOpenImageInNewTab;
    const onExportNoteHtml = handlers.onExportNoteHtml;
    const onExportViewHtml = handlers.onExportViewHtml;
    const onExportNoteMarkdown = handlers.onExportNoteMarkdown;
    const onExportViewMarkdown = handlers.onExportViewMarkdown;
    const onViewNoteFullscreen = handlers.onViewNoteFullscreen;
    const onFullyExpandNote = handlers.onFullyExpandNote;
    const onFullyCollapseNote = handlers.onFullyCollapseNote;
    const onAddDiagram = handlers.onAddDiagram;
    const onEditDiagram = handlers.onEditDiagram;
    const onSaveDiagram = handlers.onSaveDiagram;
    const onRenameFile = handlers.onRenameFile;
    if (typeof onAddSiblingNote !== 'function') {
        throw new Error('Note context missing onAddSiblingNote handler');
    }
    if (typeof onAddChildNote !== 'function') {
        throw new Error('Note context missing onAddChildNote handler');
    }
    if (typeof onDeleteNote !== 'function') {
        throw new Error('Note context missing onDeleteNote handler');
    }
    if (typeof onMoveNoteToTop !== 'function') {
        throw new Error('Note context missing onMoveNoteToTop handler');
    }
    if (typeof onCopySelection !== 'function') {
        throw new Error('Note context missing onCopySelection handler');
    }
    if (typeof onAddSelectionAsTag !== 'function') {
        throw new Error('Note context missing onAddSelectionAsTag handler');
    }
    if (typeof onCopyNote !== 'function') {
        throw new Error('Note context missing onCopyNote handler');
    }
    if (typeof onPasteNote !== 'function') {
        throw new Error('Note context missing onPasteNote handler');
    }
    if (typeof onPasteNoteChild !== 'function') {
        throw new Error('Note context missing onPasteNoteChild handler');
    }
    if (typeof onExportNoteHtml !== 'function') {
        throw new Error('Note context missing onExportNoteHtml handler');
    }
    if (typeof onExportViewHtml !== 'function') {
        throw new Error('Note context missing onExportViewHtml handler');
    }
    if (typeof onExportNoteMarkdown !== 'function' || typeof onExportViewMarkdown !== 'function') {
        throw new Error('Note context missing its Markdown export handlers');
    }
    if (typeof onFullyExpandNote !== 'function') {
        throw new Error('Note context missing onFullyExpandNote handler');
    }
    if (typeof onFullyCollapseNote !== 'function') {
        throw new Error('Note context missing onFullyCollapseNote handler');
    }

    const items = [];
    const referenceNoteId = context.referenceNoteId;
    if (referenceNoteId !== undefined) {
        items.push(buildReferenceSourceItem(referenceNoteId, onOpenReferenceSource));
    }
    // A file card ([[id]]) right-clicked: what was clicked comes first. A player has no
    // Download button of its own: its menu has it.
    if (context.filePlayerFileId !== null) {
        items.push({
            id: 'download-file',
            label: 'Download File',
            icon: 'download',
            enabled: true,
            onSelect: () => onDownloadFile(context.filePlayerFileId),
        }, buildRenameFileItem(context.filePlayerFileId, onRenameFile));
    }
    if (context.fileCardFileId !== null) {
        items.push(buildRenameFileItem(context.fileCardFileId, onRenameFile));
    }
    // A text or Markdown file's card: its text takes the card's place, at once
    // (docs/ready-to-build/files-shown-not-copied.md §6).
    if (context.fileCardToConvert !== null) {
        if (typeof handlers.onConvertFileToNote !== 'function') {
            throw new Error('Note context missing onConvertFileToNote handler');
        }
        items.push({
            id: 'convert-file-to-note',
            label: 'Convert to Note',
            icon: 'outline',
            enabled: true,
            onSelect: () => handlers.onConvertFileToNote(context.fileCardToConvert),
        });
    }
    const imageContext = context.imageContext;
    const isDiagram = imageContext !== null && typeof imageContext === 'object' && imageContext.fileKind === 'excalidraw';
    if (isDiagram) {
        items.push(...buildDiagramItems(context, imageContext, {
            onEditDiagram, onSaveDiagram, onZoomImage, onMakeImageBigger, onMakeImageSmaller, onResetImageSize, onRenameFile,
        }));
    }
    // An image's size changes in view and edit mode alike (in the edited note, the
    // tag bar and the braces around it update).
    if (!isDiagram && imageContext !== null && typeof imageContext === 'object') {
        if (typeof onCopyImage !== 'function') {
            throw new Error('Image note context missing onCopyImage handler');
        }
        if (typeof onSaveImage !== 'function') {
            throw new Error('Image note context missing onSaveImage handler');
        }
        if (typeof onZoomImage !== 'function') {
            throw new Error('Image note context missing onZoomImage handler');
        }
        if (typeof onOpenImageInNewTab !== 'function') {
            throw new Error('Image note context missing onOpenImageInNewTab handler');
        }
        if (typeof onMakeImageBigger !== 'function') {
            throw new Error('Image note context missing onMakeImageBigger handler');
        }
        if (typeof onMakeImageSmaller !== 'function') {
            throw new Error('Image note context missing onMakeImageSmaller handler');
        }
        if (typeof onResetImageSize !== 'function') {
            throw new Error('Image note context missing onResetImageSize handler');
        }
        items.push({
            id: 'make-image-bigger',
            label: 'Make Bigger',
            icon: 'zoom_in',
            enabled: true,
            shortcut: imageResizeShortcut(context, '+'),
            onSelect: () => onMakeImageBigger(imageContext),
        }, {
            id: 'make-image-smaller',
            label: 'Make Smaller',
            icon: 'zoom_out',
            enabled: true,
            shortcut: imageResizeShortcut(context, '\u2212'),
            onSelect: () => onMakeImageSmaller(imageContext),
        }, {
            id: 'reset-image-size',
            label: 'Reset Size',
            icon: 'restart_alt',
            enabled: true,
            onSelect: () => onResetImageSize(imageContext),
        });

        const copyImageItem = {
            id: 'copy-image',
            label: 'Copy Image',
            icon: 'image',
            enabled: true,
            separated: true,
            onSelect: () => onCopyImage(imageContext),
        };
        items.push(
            copyImageItem,
            {
                id: 'save-image',
                // A picture stored as a file downloads its original, which may be much larger than
                // what shows (files-shown-not-copied.md §3: it replaced the download line).
                label: imageContext.sourceKind === 'file' ? 'Download File' : 'Save Image',
                icon: 'download',
                enabled: true,
                onSelect: () => onSaveImage(imageContext),
            },
            // Only an attached picture is a file; a picture pasted into the text has no name.
            ...(imageContext.sourceKind === 'file' ? [buildRenameFileItem(imageContext.fileId, onRenameFile)] : []),
            {
                id: 'zoom-image',
                label: 'Zoom Image',
                icon: 'zoom',
                enabled: true,
                onSelect: () => onZoomImage(imageContext),
            },
            {
                id: 'open-image-new-tab',
                label: 'Open Image in New Tab',
                icon: 'external',
                enabled: true,
                onSelect: () => onOpenImageInNewTab(imageContext),
            },
        );
    }

    const hasSelectedText = context.hasSelectedText === true;
    const hasNoteClipboard = context.hasNoteClipboard === true;
    // A right-click in the text of the note being edited: Link to… and Embed… type there.
    const canInsertReference = context.canInsertReference === true;
    const isMac = requireNoteFlag(context, 'isMac');
    // A menu item's shortcut: the key alone, with ⌘ (Ctrl), or with ⌘⇧ (Ctrl+Shift).
    const plainKey = (key) => formatMenuShortcut({ isMac, mod: false, alt: false, shift: false, key });
    const commandKey = (key) => formatMenuShortcut({ isMac, mod: true, alt: false, shift: false, key });
    const commandShiftKey = (key) => formatMenuShortcut({ isMac, mod: true, alt: false, shift: true, key });
    const commandAltKey = (key) => formatMenuShortcut({ isMac, mod: true, alt: true, shift: false, key });

    // What you clicked: the selection or the note.
    const copyItem = {
        id: hasSelectedText ? 'copy-selection' : 'copy-note',
        label: hasSelectedText ? 'Copy' : 'Copy Note',
        icon: 'copy',
        enabled: true,
        shortcut: commandKey('C'),
        onSelect: () => {
            if (hasSelectedText) {
                onCopySelection(noteId);
                return;
            }
            onCopyNote(noteId);
        },
    };
    if (items.length > 0) {
        copyItem.separated = true;
    }
    items.push(copyItem);

    const selectedTextForTag = context.selectedTextForTag;
    if (selectedTextForTag !== undefined) {
        if (typeof selectedTextForTag !== 'string' || selectedTextForTag.length === 0) {
            throw new Error('Note context selectedTextForTag must be a non-empty string when provided');
        }
        if (!hasSelectedText) {
            throw new Error('Note context cannot add selected text as tag without selected text');
        }
        items.push({
            id: 'add-selection-as-tag',
            label: 'Add as Tag',
            icon: 'tag',
            enabled: true,
            onSelect: () => onAddSelectionAsTag(noteId, selectedTextForTag),
        });
    }

    const pasteEntries = [];
    // ⌘V onto a blank note (no text, no children) fills it rather than adding a
    // sibling (paste_sibling.py), so there the menu says so, first.
    if (hasNoteClipboard && requireNoteFlag(context, 'isBlankNote')) {
        pasteEntries.push(
            { id: 'paste-into-note', label: 'Paste Into Note', icon: 'paste', enabled: true, shortcut: commandKey('V'), onSelect: () => onPasteNote(noteId) },
            { id: 'paste-note-child', label: 'Paste Child Note', icon: 'paste_child', enabled: true, shortcut: commandShiftKey('V'), onSelect: () => onPasteNoteChild(noteId) },
        );
    } else if (hasNoteClipboard) {
        pasteEntries.push(
            { id: 'paste-note', label: 'Paste Sibling Note', icon: 'paste', enabled: true, shortcut: commandKey('V'), onSelect: () => onPasteNote(noteId) },
            { id: 'paste-note-child', label: 'Paste Child Note', icon: 'paste_child', enabled: true, shortcut: commandShiftKey('V'), onSelect: () => onPasteNoteChild(noteId) },
        );
    }
    pushGroup(items, { id: 'paste', label: 'Paste', icon: 'paste', separated: false }, pasteEntries);

    // A floating window's own note, edited there: a sibling would be outside the window
    // (context-menu-events.js isWindowsOwnNote), so neither it nor Delete Note is offered.
    const isWindowsOwnNote = context.isWindowsOwnNote === true;
    const addEntries = [];
    if (!isWindowsOwnNote) {
        addEntries.push({ id: 'add-sibling-note', label: 'Add Sibling Note', icon: 'add_sibling', enabled: true, shortcut: commandKey('Enter'), onSelect: () => onAddSiblingNote(noteId) });
    }
    addEntries.push({ id: 'add-child-note', label: 'Add Child Note', icon: 'add_child', enabled: true, shortcut: commandShiftKey('Enter'), onSelect: () => onAddChildNote(noteId) });
    // After the note's parent, one level out: a root note has no level out, so it is hidden there.
    if (requireNoteFlag(context, 'canAddNoteOneLevelOut')) {
        const onAddNoteOneLevelOut = requireNoteHandler(handlers, 'onAddNoteOneLevelOut');
        addEntries.push({ id: 'add-note-one-level-out', label: 'Add Note One Level Out', icon: 'outdent', enabled: true, shortcut: commandAltKey('Enter'), onSelect: () => onAddNoteOneLevelOut(noteId) });
    }
    if (context.canAddNoteAtTop === true) {
        if (typeof onAddNoteAtTop !== 'function') {
            throw new Error('Non-editing note context missing onAddNoteAtTop handler');
        }
        addEntries.push({ id: 'add-note-at-top', label: 'Add Note at Top', icon: 'add_top', enabled: true, shortcut: plainKey('Enter'), onSelect: () => onAddNoteAtTop() });
    }
    pushGroup(items, { id: 'add', label: 'Add', icon: 'add_sibling', separated: true }, addEntries);

    const focusEntries = [];
    if (context.canViewFullscreen === true) {
        if (typeof onViewNoteFullscreen !== 'function') {
            throw new Error('Non-editing note context missing onViewNoteFullscreen handler');
        }
        focusEntries.push({ id: 'view-note-fullscreen', label: 'Full Screen', inlineLabel: 'View Full Screen', icon: 'fullscreen', enabled: true, onSelect: () => onViewNoteFullscreen(noteId) });
    }
    if (context.canOpenFloatingNote === true) {
        if (typeof handlers.onOpenFloatingNote !== 'function') {
            throw new Error('Note context missing onOpenFloatingNote handler');
        }
        focusEntries.push({ id: 'open-floating-note', label: 'Floating Window', inlineLabel: 'Open in Floating Window', icon: 'floating_window', enabled: true, onSelect: () => handlers.onOpenFloatingNote(noteId) });
    }

    pushGroup(items, { id: 'move', label: 'Move', icon: 'arrow_up', separated: false }, buildMoveEntries(context, handlers, { commandKey, commandShiftKey }));
    pushGroup(items, { id: 'outline', label: 'Outline', icon: 'outline', separated: false }, buildOutlineEntries(context, handlers, { commandKey }));

    pushGroup(items, { id: 'focus', label: 'Focus', icon: 'fullscreen', separated: false }, focusEntries);

    items.push({
        id: 'export',
        label: 'Export',
        icon: 'download',
        enabled: true,
        submenu: [
            { id: 'export-note-html', label: 'Note as HTML…', icon: 'download', enabled: true, onSelect: () => onExportNoteHtml(noteId) },
            { id: 'export-view-html', label: 'View as HTML…', icon: 'download', enabled: true, onSelect: () => onExportViewHtml() },
            { id: 'export-note-markdown', label: 'Note as Markdown…', icon: 'download', enabled: true, onSelect: () => onExportNoteMarkdown(noteId) },
            { id: 'export-view-markdown', label: 'View as Markdown…', icon: 'download', enabled: true, onSelect: () => onExportViewMarkdown() },
        ],
    });
    // Print: the browser's print dialog (Save as PDF too), after a title step.
    if (typeof handlers.onPrintNote !== 'function' || typeof handlers.onPrintView !== 'function') {
        throw new Error('Note context missing onPrintNote or onPrintView handler');
    }
    items.push({
        id: 'print',
        label: 'Print',
        icon: 'print',
        enabled: true,
        submenu: [
            { id: 'print-note', label: 'Note…', icon: 'print', enabled: true, onSelect: () => handlers.onPrintNote(noteId) },
            { id: 'print-view', label: 'View…', icon: 'print', enabled: true, onSelect: () => handlers.onPrintView() },
        ],
    });

    // Editing the note: a reference, style, formatting, a drawing.
    const editingItems = [];
    if (canInsertReference) {
        // Each types its opener where the right-click was and opens the `[[` suggestions.
        const onLinkTo = requireNoteHandler(handlers, 'onLinkTo');
        const onEmbed = requireNoteHandler(handlers, 'onEmbed');
        editingItems.push(
            { id: 'link-to', label: 'Link to…', icon: 'link', enabled: true, onSelect: () => onLinkTo(noteId) },
            { id: 'embed', label: 'Embed…', icon: 'note_reference', enabled: true, onSelect: () => onEmbed(noteId) },
        );
    }
    if (Array.isArray(context.insertKinds) && context.insertKinds.length > 0) {
        editingItems.push(buildInsertItem(context.insertKinds, noteId, requireNoteHandler(handlers, 'onInsertFormat')));
    }
    if (context.canAddStyle === true) {
        editingItems.push(buildAddStyleItem(context, noteId, onAddStyle));
    }
    if (context.canRemoveFormatting === true) {
        if (typeof onRemoveFormatting !== 'function') {
            throw new Error('Editing note context missing onRemoveFormatting handler');
        }
        editingItems.push({ id: 'remove-formatting', label: 'Remove Formatting', icon: 'clear_formatting', enabled: true, shortcut: commandKey('U'), onSelect: () => onRemoveFormatting(noteId) });
    }
    if (context.canAddDiagram === true) {
        if (typeof onAddDiagram !== 'function') {
            throw new Error('Editing note context missing onAddDiagram handler');
        }
        editingItems.push({ id: 'add-excalidraw-diagram', label: 'Add Excalidraw Diagram', icon: 'diagram', enabled: true, onSelect: () => onAddDiagram(noteId) });
    }
    // Only when an AI is set up and may see the note (docs/ui/tag-bar.md, "Suggest Tags with AI").
    if (context.canSuggestTagsWithAi === true) {
        editingItems.push(buildSuggestTagsWithAiItem(noteId, context.hasChildren, handlers));
    }
    if (editingItems.length > 0) {
        editingItems[0].separated = true;
        items.push(...editingItems);
    }

    if (!isWindowsOwnNote) {
        items.push({
            id: 'delete-note',
            label: 'Delete Note',
            icon: 'trash',
            enabled: true,
            separated: true,
            shortcut: commandKey('Backspace'),
            onSelect: () => onDeleteNote(noteId),
        });
    }
    items.push({
        id: 'note-timestamps',
        kind: 'info',
        label: 'Note timestamps',
        rows: [
            { label: 'Created', value: noteTimestamps.created },
            { label: 'Updated', value: noteTimestamps.updated },
        ],
    });
    return items;
}

function requireNoteHandler(handlers, name) {
    const handler = handlers[name];
    if (typeof handler !== 'function') {
        throw new Error(`Note context missing ${name} handler`);
    }
    return handler;
}

function requireNoteFlag(context, name) {
    if (typeof context[name] !== 'boolean') {
        throw new Error(`Note context missing ${name} boolean`);
    }
    return context[name];
}

// A submenu of related actions; a single action is shown in place instead (with
// its inlineLabel, when its submenu label leans on the group's name), and an
// empty group not at all.
function pushGroup(items, { id, label, icon, separated }, entries) {
    if (entries.length === 0) {
        return;
    }
    const withoutInlineLabel = ({ inlineLabel, ...entry }) => entry;
    if (entries.length === 1) {
        const entry = withoutInlineLabel(entries[0]);
        if (entries[0].inlineLabel !== undefined) {
            entry.label = entries[0].inlineLabel;
        }
        items.push({ ...entry, separated });
        return;
    }
    items.push({ id, label, icon, enabled: true, separated, submenu: entries.map(withoutInlineLabel) });
}

function buildFlaggedEntries(context, handlers, specs) {
    const noteId = context.noteId;
    const entries = [];
    for (const [flag, id, label, icon, handlerName, shortcut] of specs) {
        if (!requireNoteFlag(context, flag)) {
            continue;
        }
        const handler = handlers[handlerName];
        if (typeof handler !== 'function') {
            throw new Error(`Note context missing ${handlerName} handler`);
        }
        const entry = { id, label, icon, enabled: true, onSelect: () => handler(noteId) };
        if (shortcut !== null) {
            entry.shortcut = shortcut;
        }
        entries.push(entry);
    }
    return entries;
}

// The note's place in the list. Moves that cannot happen from here are hidden
// (no siblings that way, a root while a sort order is active).
function buildMoveEntries(context, handlers, { commandKey, commandShiftKey }) {
    return buildFlaggedEntries(context, handlers, [
        ['canMoveToTop', 'move-note-to-top', 'Move to Top', 'arrow_top', 'onMoveNoteToTop', commandShiftKey('↑')],
        ['canMoveUp', 'move-note-up', 'Move Up', 'arrow_up', 'onMoveNoteUp', commandKey('↑')],
        ['canMoveDown', 'move-note-down', 'Move Down', 'arrow_down', 'onMoveNoteDown', commandKey('↓')],
        ['canMoveToBottom', 'move-note-to-bottom', 'Move to Bottom', 'arrow_bottom', 'onMoveNoteToBottom', commandShiftKey('↓')],
    ]);
}

// The note's level in the outline: expanding its subtree, indenting, outdenting.
function buildOutlineEntries(context, handlers, { commandKey }) {
    const expandEntries = buildFlaggedEntries(context, handlers, [
        ['hasChildren', 'fully-expand-note', 'Fully Expand', 'expand_all', 'onFullyExpandNote', null],
        ['hasChildren', 'fully-collapse-note', 'Fully Collapse', 'collapse_all', 'onFullyCollapseNote', null],
    ]);
    const levelEntries = buildFlaggedEntries(context, handlers, [
        ['canIndent', 'indent-note', 'Indent', 'indent', 'onIndentNote', commandKey('→')],
        ['canOutdent', 'outdent-note', 'Outdent', 'outdent', 'onOutdentNote', commandKey('←')],
    ]);
    if (expandEntries.length > 0 && levelEntries.length > 0) {
        levelEntries[0].separated = true;
    }
    return [...expandEntries, ...levelEntries];
}

// Insert ▸ LaTeX / CSV / Mermaid Diagram / Password: the region's delimiters (or a new
// password) where it was right-clicked (insert-format-service.js). Only the kinds the note is
// not already.
const INSERT_ITEM_LABELS = Object.freeze({ latex: 'LaTeX', csv: 'CSV', mermaid: 'Mermaid Diagram', password: 'Password' });
const INSERT_ITEM_ICONS = Object.freeze({ latex: 'latex', csv: 'view', mermaid: 'diagram', password: 'lock' });

function buildInsertItem(insertKinds, noteId, onInsertFormat) {
    const submenu = insertKinds.map((kind) => {
        if (!Object.hasOwn(INSERT_ITEM_LABELS, kind)) {
            throw new Error(`Not a kind to insert: ${kind}`);
        }
        return { id: `insert-${kind}`, label: INSERT_ITEM_LABELS[kind], icon: INSERT_ITEM_ICONS[kind], enabled: true, onSelect: () => onInsertFormat(noteId, kind) };
    });
    return { id: 'insert-format', label: 'Insert', icon: 'add_child', enabled: true, submenu };
}

function buildAddStyleItem(context, noteId, onAddStyle) {
    if (typeof onAddStyle !== 'function') {
        throw new Error('Editing note context missing onAddStyle handler');
    }
    const styleOptions = context.styleOptions;
    if (!Array.isArray(styleOptions) || styleOptions.length === 0) {
        throw new Error('Editing note context requires styleOptions');
    }
    const submenu = styleOptions.map((styleOption) => {
        if (!styleOption || typeof styleOption !== 'object') {
            throw new Error('Add Style option must be an object');
        }
        const { id, label, tag } = styleOption;
        if (typeof id !== 'string' || id.length === 0) {
            throw new Error('Add Style option missing id');
        }
        if (typeof label !== 'string' || label.length === 0) {
            throw new Error('Add Style option missing label');
        }
        if (typeof tag !== 'string' || !tag.startsWith('@')) {
            throw new Error('Add Style option missing meta tag');
        }
        // No icon: one picture per style would repeat the label, and the same picture on
        // every style says nothing (2026-12-06).
        return {
            id: `add-style-${id}`,
            label,
            enabled: true,
            onSelect: () => onAddStyle(noteId, tag),
        };
    });
    return { id: 'add-style', label: 'Add Style', icon: 'style', enabled: true, submenu };
}

function buildLinkContextItems(context, handlers) {
    if (!context || typeof context !== 'object') {
        throw new Error('buildLinkContextItems requires context object');
    }
    if (!handlers || typeof handlers !== 'object') {
        throw new Error('buildLinkContextItems requires handlers object');
    }

    const linkContext = context.linkContext;
    if (linkContext === null || typeof linkContext !== 'object') {
        throw new Error('Link context missing linkContext');
    }
    const href = linkContext.href;
    if (typeof href !== 'string' || href.trim() === '') {
        throw new Error('Link context missing href');
    }

    const onCopyLink = handlers.onCopyLink;
    const onOpenLinkInNewTab = handlers.onOpenLinkInNewTab;
    if (typeof onCopyLink !== 'function') {
        throw new Error('Link context missing onCopyLink handler');
    }
    if (typeof onOpenLinkInNewTab !== 'function') {
        throw new Error('Link context missing onOpenLinkInNewTab handler');
    }

    const items = [];
    if (context.referenceNoteId !== undefined) {
        items.push(buildReferenceSourceItem(
            context.referenceNoteId,
            handlers.onOpenReferenceSource,
        ));
    }
    const copyLinkItem = {
        id: 'copy-link',
        label: 'Copy Link',
        icon: 'copy',
        enabled: true,
        onSelect: () => onCopyLink(linkContext),
    };
    if (items.length > 0) {
        copyLinkItem.separated = true;
    }
    items.push(
        copyLinkItem,
        {
            id: 'open-link-new-tab',
            label: 'Open Link in New Tab',
            icon: 'external',
            enabled: true,
            onSelect: () => onOpenLinkInNewTab(linkContext),
        },
    );
    return items;
}

function buildSortModeItem(sortMode, fileFilterKind, onSetSortMode) {
    if (!isFileFilterKind(fileFilterKind)) {
        throw new Error('Sort by needs the view\'s fileFilterKind');
    }
    // An order and its direction are chosen apart: picking an order keeps Reverse Order.
    const currentMode = baseRootSortMode(normalizeRootSortMode(sortMode));
    const isReversed = isRootSortModeReversed(sortMode);
    if (typeof onSetSortMode !== 'function') {
        throw new Error('View context missing onSetSortMode handler');
    }
    const options = [
        [ROOT_SORT_MODES.NORMAL, 'Normal', 'manual_order'],
        [ROOT_SORT_MODES.CREATED, 'Datetime Created', 'calendar'],
        [ROOT_SORT_MODES.UPDATED, 'Datetime Last Updated', 'clock'],
        [ROOT_SORT_MODES.ALPHABETICAL, 'Alphabetical', 'alphabetical'],
        [ROOT_SORT_MODES.CONTENT_VOLUME, 'Content Volume', 'volume'],
    ];
    // File Size orders a view kept to files; a Notes with Links view is about none.
    if (fileFilterKind !== FILE_FILTER_KINDS.NONE && !isLinkFilterKind(fileFilterKind)) {
        options.push([ROOT_SORT_MODES.FILE_SIZE, 'File Size', 'attachment']);
    }
    return {
        id: 'sort-by',
        label: 'Sort by',
        icon: 'sort',
        enabled: true,
        submenu: [
            ...options.map(([mode, label, icon]) => choiceItem({
                id: `sort-by-${mode}`, label, icon, isCurrent: mode === currentMode, separated: false,
                onChoose: () => onSetSortMode(rootSortModeWithDirection(mode, isReversed)),
            })),
            {
                id: 'sort-by-reverse',
                label: 'Reverse Order',
                icon: 'reverse_order',
                separated: true,
                checked: isReversed,
                enabled: true,
                onSelect: () => onSetSortMode(rootSortModeWithDirection(currentMode, !isReversed)),
            },
        ],
    };
}

// Date range: which date (Created or Last updated) and its range, the current ones
// ticked (date-range-filter-service.js). Any date shows every note again.
function buildDateRangeItem(context, handlers) {
    const rangeKind = context.dateRangeKind;
    const field = context.dateRangeField;
    if (typeof rangeKind !== 'string' || !Object.values(DATE_RANGE_KINDS).includes(rangeKind)) {
        throw new Error('View context missing dateRangeKind');
    }
    if (!Object.values(DATE_RANGE_FIELDS).includes(field)) {
        throw new Error('View context missing dateRangeField');
    }
    const onSetDateRangeField = requireViewHandler(handlers, 'onSetDateRangeField');
    const onSetDateRangePreset = requireViewHandler(handlers, 'onSetDateRangePreset');
    const onOpenCustomDateRange = requireViewHandler(handlers, 'onOpenCustomDateRange');
    const fields = [[DATE_RANGE_FIELDS.UPDATED, 'Last Updated'], [DATE_RANGE_FIELDS.CREATED, 'Created']];
    const ranges = [[DATE_RANGE_KINDS.NONE, 'Any Date'], ...DATE_RANGE_PRESETS];
    return {
        id: 'date-range',
        label: 'Date Range',
        icon: 'date_range',
        enabled: true,
        submenu: [
            ...fields.map(([value, label]) => choiceItem({
                id: `date-range-field-${value}`, label, icon: null, isCurrent: value === field, separated: false,
                onChoose: () => onSetDateRangeField(value),
            })),
            ...ranges.map(([value, label], index) => choiceItem({
                id: `date-range-${value}`, label, icon: null, isCurrent: value === rangeKind, separated: index === 0,
                onChoose: () => onSetDateRangePreset(value),
            })),
            {
                id: 'date-range-custom',
                label: 'Custom Range…',
                checked: rangeKind === DATE_RANGE_KINDS.CUSTOM,
                enabled: true,
                onSelect: () => onOpenCustomDateRange(),
            },
        ],
    };
}

// Notes with files: the notes with an attached file, or one kind of file, the
// current choice ticked (file-filter-service.js). All notes shows every note again. The
// kinds are the ones the server lists when the menu opens, most files first; until it has, the
// row's submenu is on its way.
function buildFileFilterItem(context, handlers) {
    const kind = context.fileFilterKind;
    if (!isFileFilterKind(kind)) {
        throw new Error('View context missing fileFilterKind');
    }
    const kinds = context.fileFilterKinds;
    if (!Array.isArray(kinds) && kinds !== FILE_KINDS_ON_THEIR_WAY) {
        throw new Error('View context missing fileFilterKinds');
    }
    const onSetFileFilter = requireViewHandler(handlers, 'onSetFileFilter');
    const item = { id: 'file-filter', label: 'Notes with Files', icon: 'attachment', enabled: true };
    if (kinds === FILE_KINDS_ON_THEIR_WAY) {
        return { ...item, submenu: SUBMENU_ON_ITS_WAY };
    }
    const choices = [
        [FILE_FILTER_KINDS.NONE, 'All Notes'],
        ...[FILE_FILTER_KINDS.ANY, ...kinds].map((value) => [value, fileFilterMenuLabel(value)]),
    ];
    return {
        ...item,
        submenu: choices.map(([value, label], index) => choiceItem({
            id: `file-filter-${value}`, label, icon: null, isCurrent: value === kind, separated: index === 1,
            onChoose: () => onSetFileFilter(value),
        })),
    };
}

// Notes with Links: the same filter kept to the notes other notes link to, the notes that link
// to a note, or the notes with a broken link (file-filter-kinds.js); All Notes ends it.
function buildLinkFilterItem(context, handlers) {
    const kind = context.fileFilterKind;
    if (!isFileFilterKind(kind)) {
        throw new Error('View context missing fileFilterKind');
    }
    const onSetFileFilter = requireViewHandler(handlers, 'onSetFileFilter');
    const choices = [[FILE_FILTER_KINDS.NONE, 'All Notes'], ...LINK_FILTER_CHOICES];
    return {
        id: 'link-filter',
        label: 'Notes with Links',
        icon: 'link',
        enabled: true,
        submenu: choices.map(([value, label], index) => choiceItem({
            id: `link-filter-${value}`, label, icon: null, isCurrent: value === kind, separated: index === 1,
            onChoose: () => onSetFileFilter(value),
        })),
    };
}

const MAC_KEY_SYMBOLS = Object.freeze({ Enter: '↩', Backspace: '⌫' });

// A keyboard shortcut as the platform writes it: ⇧⌘Z on a Mac, Ctrl+Shift+Z elsewhere
// (Apple's modifier order ⌥⇧⌘; Ctrl+Alt+Shift elsewhere).
export function formatMenuShortcut({ isMac, mod, alt, shift, key }) {
    if (typeof isMac !== 'boolean' || typeof mod !== 'boolean' || typeof alt !== 'boolean' || typeof shift !== 'boolean') {
        throw new Error('formatMenuShortcut requires isMac, mod, alt and shift booleans');
    }
    if (typeof key !== 'string' || key.length === 0) {
        throw new Error('formatMenuShortcut requires key');
    }
    if (isMac) {
        // Keys with a Mac symbol (Enter ↩, arrows) show it; letters show themselves.
        let macKey = key;
        if (Object.hasOwn(MAC_KEY_SYMBOLS, key)) macKey = MAC_KEY_SYMBOLS[key];
        return `${alt ? '⌥' : ''}${shift ? '⇧' : ''}${mod ? '⌘' : ''}${macKey}`;
    }
    return [mod ? 'Ctrl' : '', alt ? 'Alt' : '', shift ? 'Shift' : '', key].filter((part) => part !== '').join('+');
}

function requireViewHandler(handlers, name) {
    const handler = handlers[name];
    if (typeof handler !== 'function') {
        throw new Error(`View context missing ${name} handler`);
    }
    return handler;
}

function requireViewFlag(context, name) {
    if (typeof context[name] !== 'boolean') {
        throw new Error(`View context missing ${name} boolean`);
    }
    return context[name];
}

// The menu outside any note: actions about this view and workspace
// (docs/ui/controls.md), grouped: adding, history, moving around the
// list, how the view looks, opening things, export, and logging out.
// All notes or Untagged notes, the current one ticked.
function buildViewModeItem(isUntaggedView, onSetUntaggedView) {
    if (typeof isUntaggedView !== 'boolean') {
        throw new Error('View item requires isUntaggedView boolean');
    }
    return {
        id: 'view', label: 'View', icon: 'view', enabled: true,
        submenu: [
            choiceItem({
                id: 'view-all-notes', label: 'All Notes', icon: null, isCurrent: !isUntaggedView, separated: false,
                onChoose: () => onSetUntaggedView(false),
            }),
            choiceItem({
                id: 'view-untagged-notes', label: 'Untagged Notes', icon: null, isCurrent: isUntaggedView, separated: false,
                onChoose: () => onSetUntaggedView(true),
            }),
        ],
    };
}

// Right-clicking the search box past what is typed: what the view shows and its order.
function buildSearchBarContextItems(context, handlers) {
    return [
        buildViewModeItem(requireViewFlag(context, 'isUntaggedView'), requireViewHandler(handlers, 'onSetUntaggedView')),
        buildSortModeItem(context.sortMode, context.fileFilterKind, requireViewHandler(handlers, 'onSetSortMode')),
        buildDateRangeItem(context, handlers),
        buildFileFilterItem(context, handlers),
        buildLinkFilterItem(context, handlers),
    ];
}

function buildViewContextItems(context, handlers) {
    if (!context || typeof context !== 'object') {
        throw new Error('buildViewContextItems requires context object');
    }
    if (!handlers || typeof handlers !== 'object') {
        throw new Error('buildViewContextItems requires handlers object');
    }
    const isMac = requireViewFlag(context, 'isMac');
    const isEditing = requireViewFlag(context, 'isEditing');
    const canPasteNoteAtTop = requireViewFlag(context, 'canPasteNoteAtTop');
    const canGoToTop = requireViewFlag(context, 'canGoToTop');
    const canGoToBottom = requireViewFlag(context, 'canGoToBottom');
    const isUntaggedView = requireViewFlag(context, 'isUntaggedView');
    if (!THEME_CHOICES.some(([value]) => value === context.theme)) {
        throw new Error('View context theme must be system, light or dark');
    }
    // A menu item's shortcut: the key alone, with ⌘ (Ctrl), or with ⌘⇧ (Ctrl+Shift).
    const plainKey = (key) => formatMenuShortcut({ isMac, mod: false, alt: false, shift: false, key });
    const commandKey = (key) => formatMenuShortcut({ isMac, mod: true, alt: false, shift: false, key });
    const commandShiftKey = (key) => formatMenuShortcut({ isMac, mod: true, alt: false, shift: true, key });

    // Related actions sit in submenus so the menu fits a window 800 px tall; a group with
    // one action that applies shows that action in place (pushGroup).
    const items = [];
    // A sorted tab places root notes by its order, and a new note could not match a search
    // like jogging:miles>3, so nothing is added at the top there (the keys still say why,
    // root-note-creation-service.js).
    if (typeof context.searchAllowsNewNotes !== 'boolean') {
        throw new Error('View context requires searchAllowsNewNotes boolean');
    }
    const canAddAtTop = !isRootReorderLocked(context.sortMode) && context.searchAllowsNewNotes;
    if (!isEditing) {
        const addEntries = [];
        if (canAddAtTop) {
            const onAddNoteAtTop = requireViewHandler(handlers, 'onAddNoteAtTop');
            addEntries.push({
                id: 'add-note-at-top', label: 'Add Note at Top', icon: 'add_top', enabled: true,
                shortcut: plainKey('Enter'), onSelect: () => onAddNoteAtTop(),
            });
        }
        if (canPasteNoteAtTop && canAddAtTop) {
            const onPasteNoteAtTop = requireViewHandler(handlers, 'onPasteNoteAtTop');
            addEntries.push({
                id: 'paste-note-at-top', label: 'Paste Note at Top', icon: 'paste', enabled: true,
                shortcut: commandKey('V'), onSelect: () => onPasteNoteAtTop(),
            });
        }
        pushGroup(items, { id: 'add', label: 'Add', icon: 'add_top', separated: false }, addEntries);
        // While a note is edited, its own editor undoes typing (⌘Z).
        const onUndo = requireViewHandler(handlers, 'onUndo');
        const onRedo = requireViewHandler(handlers, 'onRedo');
        items.push(
            {
                id: 'undo', label: 'Undo', icon: 'undo', enabled: true, separated: true,
                shortcut: commandKey('Z'), onSelect: () => onUndo(),
            },
            {
                id: 'redo', label: 'Redo', icon: 'redo', enabled: true,
                shortcut: commandShiftKey('Z'), onSelect: () => onRedo(),
            },
        );
    }
    const goToEntries = [];
    if (canGoToTop) {
        const onGoToTop = requireViewHandler(handlers, 'onGoToTop');
        goToEntries.push({ id: 'go-to-top', label: 'Top', inlineLabel: 'Go to Top', icon: 'arrow_top', enabled: true, onSelect: () => onGoToTop() });
    }
    if (canGoToBottom) {
        const onGoToBottom = requireViewHandler(handlers, 'onGoToBottom');
        goToEntries.push({ id: 'go-to-bottom', label: 'Bottom', inlineLabel: 'Go to Bottom', icon: 'arrow_bottom', enabled: true, onSelect: () => onGoToBottom() });
    }
    pushGroup(items, { id: 'go-to', label: 'Go to', icon: 'arrow_top', separated: true }, goToEntries);
    const onExpandAll = requireViewHandler(handlers, 'onExpandAll');
    const onCollapseAll = requireViewHandler(handlers, 'onCollapseAll');
    const onFullyExpandAll = requireViewHandler(handlers, 'onFullyExpandAll');
    const onFullyCollapseAll = requireViewHandler(handlers, 'onFullyCollapseAll');
    // The root notes alone (the notes inside keep theirs), then every level.
    pushGroup(items, { id: 'outline', label: 'Outline', icon: 'outline', separated: goToEntries.length === 0 }, [
        { id: 'expand-all', label: 'Expand All Root Notes', icon: 'expand_all', enabled: true, onSelect: () => onExpandAll() },
        { id: 'collapse-all', label: 'Collapse All Root Notes', icon: 'collapse_all', enabled: true, onSelect: () => onCollapseAll() },
        { id: 'fully-expand-all', label: 'Fully Expand All', icon: 'expand_all', enabled: true, separated: true, onSelect: () => onFullyExpandAll() },
        { id: 'fully-collapse-all', label: 'Fully Collapse All', icon: 'collapse_all', enabled: true, onSelect: () => onFullyCollapseAll() },
    ]);
    // The notes the view shows, as the palette's Add or Remove Tag (Current View)… (command-palette.md);
    // this menu is the view's own, so its label leaves the view out and fits the menu. Replace
    // Text (Global)… is the one beside it that reaches past the view, and its label says so.
    const onTagNotesInView = requireViewHandler(handlers, 'onTagNotesInView');
    const onReplaceText = requireViewHandler(handlers, 'onReplaceText');
    items.push({
        id: 'tag-notes-in-view', label: 'Add or Remove Tag…', icon: 'tag', enabled: true,
        onSelect: () => onTagNotesInView(),
    }, {
        id: 'replace-text', label: 'Replace Text Everywhere…', icon: 'replace', enabled: true,
        onSelect: () => onReplaceText(),
    });

    const onSetUntaggedView = requireViewHandler(handlers, 'onSetUntaggedView');
    const onSetTheme = requireViewHandler(handlers, 'onSetTheme');
    items.push(
        { ...buildViewModeItem(isUntaggedView, onSetUntaggedView), separated: true },
        buildSortModeItem(context.sortMode, context.fileFilterKind, handlers.onSetSortMode),
        buildDateRangeItem(context, handlers),
        buildFileFilterItem(context, handlers),
        buildLinkFilterItem(context, handlers),
        // Themes alone (the maintainer, 2026-11-02: Show's other switches have buttons always on
        // screen, the chat's and the virtual folders' tabs; Tags in List stays in the palette).
        {
            id: 'themes', label: 'Themes', icon: 'theme', enabled: true,
            submenu: THEME_CHOICES.map(([value, label]) => choiceItem({
                id: `theme-${value}`, label, icon: null, isCurrent: context.theme === value, separated: false,
                onChoose: () => onSetTheme(value),
            })),
        },
    );

    const onNewTab = requireViewHandler(handlers, 'onNewTab');
    const onOpenNamespace = requireViewHandler(handlers, 'onOpenNamespace');
    const onOpenReminders = requireViewHandler(handlers, 'onOpenReminders');
    const onExportViewHtml = requireViewHandler(handlers, 'onExportViewHtml');
    const onExportViewMarkdown = requireViewHandler(handlers, 'onExportViewMarkdown');
    const onPrintView = requireViewHandler(handlers, 'onPrintView');
    const onLogOut = requireViewHandler(handlers, 'onLogOut');
    items.push(
        {
            id: 'open', label: 'Open', icon: 'external', enabled: true, separated: true,
            submenu: [
                { id: 'new-tab', label: 'New Search Context', icon: 'tabs', enabled: true, onSelect: () => onNewTab() },
                { id: 'open-namespace', label: 'Vault…', icon: 'namespace', enabled: true, onSelect: () => onOpenNamespace() },
                { id: 'reminders', label: 'Reminders', icon: 'reminder', enabled: true, onSelect: () => onOpenReminders() },
            ],
        },
        {
            id: 'export-print', label: 'Export & Print', icon: 'download', enabled: true,
            submenu: [
                { id: 'export-view-html', label: 'View as HTML…', icon: 'download', enabled: true, onSelect: () => onExportViewHtml() },
                { id: 'export-view-markdown', label: 'View as Markdown…', icon: 'download', enabled: true, onSelect: () => onExportViewMarkdown() },
                { id: 'print-view', label: 'Print View…', icon: 'print', enabled: true, onSelect: () => onPrintView() },
            ],
        },
        { id: 'log-out', label: 'Log Out…', icon: 'log_out', enabled: true, separated: true, onSelect: () => onLogOut() },
    );
    return items;
}

// Which tags Suggest Tags with AI asks for, as the bulk card's choices (bulk-scope-question.js),
// in the same order (the maintainer, 2026-12-07: it asks, as the bulk card does).
const SUGGEST_TAG_FOCUSES = Object.freeze([
    Object.freeze({ focus: 'existing', id: 'suggest-existing-tags', label: 'Existing Tags Only' }),
    Object.freeze({ focus: 'new', id: 'suggest-new-tags', label: 'New Tags Only' }),
    Object.freeze({ focus: 'both', id: 'suggest-existing-and-new-tags', label: 'Existing and New Tags' }),
]);

// Suggest Tags with AI: a submenu choosing which tags for this note; for a note with children,
// then the same three for the note and its children, after a separator (menus go one submenu
// deep; the maintainer chose one submenu in two groups, 2026-12-07).
function buildSuggestTagsWithAiItem(noteId, hasChildren, handlers) {
    if (typeof handlers.onSuggestTagsWithAi !== 'function') {
        throw new Error('Suggest Tags with AI missing onSuggestTagsWithAi handler');
    }
    if (typeof hasChildren !== 'boolean') {
        throw new Error('Suggest Tags with AI requires hasChildren boolean');
    }
    const choices = SUGGEST_TAG_FOCUSES.map(({ focus, id, label }) => (
        { id, label, enabled: true, onSelect: () => handlers.onSuggestTagsWithAi(noteId, false, focus) }
    ));
    if (hasChildren) {
        choices.push(...SUGGEST_TAG_FOCUSES.map(({ focus, id, label }, index) => ({
            id: `${id}-with-children`, label: `${label}, with Children`, enabled: true, separated: index === 0,
            onSelect: () => handlers.onSuggestTagsWithAi(noteId, true, focus),
        })));
    }
    return { id: SUGGEST_TAGS_WITH_AI_ID, label: 'Suggest Tags with AI', icon: 'robot', enabled: true, submenu: choices };
}

// Right-click past the tags in the edited note's tag bar (docs/ui/tag-bar.md):
// only shown when the AI may be used, so it always has the one item.
function buildTagBarContextItems(context, handlers) {
    if (typeof context.noteId !== 'string' || context.noteId === '') {
        throw new Error('Tag bar context requires noteId');
    }
    return [buildSuggestTagsWithAiItem(context.noteId, context.hasChildren, handlers)];
}

// Right-click a note's robot count (🤖 N): all the proposals it counts at once.
function buildTagProposalsContextItems(context, handlers) {
    if (typeof context.noteId !== 'string' || context.noteId === '') {
        throw new Error('Tag proposals context requires noteId');
    }
    if (typeof handlers.onResolveAllTagProposals !== 'function') {
        throw new Error('Tag proposals context missing onResolveAllTagProposals handler');
    }
    return [
        { id: 'accept-all-suggested-tags', label: 'Accept All Suggested Tags', icon: 'robot', enabled: true,
            onSelect: () => handlers.onResolveAllTagProposals(context.noteId, 'accept') },
        { id: 'reject-all-suggested-tags', label: 'Reject All Suggested Tags', icon: 'robot', enabled: true,
            onSelect: () => handlers.onResolveAllTagProposals(context.noteId, 'reject') },
    ];
}

function buildMenuForKind(context, handlers) {
    if (!context || typeof context !== 'object') {
        throw new Error('buildContextMenuItems requires context object');
    }
    const kind = context.kind;
    if (typeof kind !== 'string' || kind.trim() === '') {
        throw new Error('buildContextMenuItems requires context.kind string');
    }

    if (kind === 'tag') {
        return buildTagContextItems(context, handlers);
    }
    if (kind === 'tag-bar') {
        return buildTagBarContextItems(context, handlers);
    }
    if (kind === 'tag-proposals') {
        return buildTagProposalsContextItems(context, handlers);
    }
    if (kind === 'note') {
        return buildNoteContextItems(context, handlers);
    }
    if (kind === 'link') {
        return buildLinkContextItems(context, handlers);
    }
    if (kind === 'view') {
        return buildViewContextItems(context, handlers);
    }
    if (kind === 'search-bar') {
        return buildSearchBarContextItems(context, handlers);
    }

    return [];
}

export function buildContextMenuItems(context, handlers) {
    return withoutLeadingSeparator(buildMenuForKind(context, handlers));
}
