import assert from 'node:assert/strict';
import test from 'node:test';

import { FakeElement, element } from './fake_elements.mjs';
import { readAppSource, runSlice, sliceOf } from './source_slices.mjs';
import { buildContextMenuItems, formatMenuShortcut } from '../../app/static/js/modules/context-menu/context-menu-registry.js';
import { isContextMenuIconSupported, SUBMENU_ON_ITS_WAY } from '../../app/static/js/modules/context-menu/context-menu-service.js';
import { FILE_KINDS_ON_THEIR_WAY } from '../../app/static/js/modules/mode-manager/services/file-filter-kinds.js';

const contextMenuEvents = readAppSource('static/js/modules/mode-manager/events/context-menu-events.js');

function buildNoteHandlers(calls) {
    return {
        onCopySelection: (noteId) => calls.push(['copySelection', noteId]),
        onAddSelectionAsTag: (noteId, selectedText) => calls.push(['addSelectionAsTag', noteId, selectedText]),
        onAddStyle: (noteId, styleTag) => calls.push(['addStyle', noteId, styleTag]),
        onRemoveFormatting: (noteId) => calls.push(['removeFormatting', noteId]),
        onCopyNote: (noteId) => calls.push(['copyNote', noteId]),
        onPasteNote: (noteId) => calls.push(['pasteNote', noteId]),
        onPasteNoteChild: (noteId) => calls.push(['pasteNoteChild', noteId]),
        onLinkTo: (noteId) => calls.push(['linkTo', noteId]),
        onEmbed: (noteId) => calls.push(['embed', noteId]),
        onOpenReferenceSource: (referenceNoteId) => calls.push(['openReferenceSource', referenceNoteId]),
        onMakeImageBigger: (context) => calls.push(['makeImageBigger', context]),
        onMakeImageSmaller: (context) => calls.push(['makeImageSmaller', context]),
        onResetImageSize: (context) => calls.push(['resetImageSize', context]),
        onExportNoteHtml: (noteId) => calls.push(['exportNoteHtml', noteId]),
        onExportViewHtml: () => calls.push(['exportViewHtml']),
        onExportNoteMarkdown: (noteId) => calls.push(['exportNoteMarkdown', noteId]),
        onExportViewMarkdown: () => calls.push(['exportViewMarkdown']),
        onPrintNote: (noteId) => calls.push(['printNote', noteId]),
        onPrintView: () => calls.push(['printView']),
        onViewNoteFullscreen: (noteId) => calls.push(['viewNoteFullscreen', noteId]),
        onFullyExpandNote: (noteId) => calls.push(['fullyExpandNote', noteId]),
        onFullyCollapseNote: (noteId) => calls.push(['fullyCollapseNote', noteId]),
        onAddNoteAtTop: () => calls.push(['addNoteAtTop']),
        onAddSiblingNote: (noteId) => calls.push(['addSibling', noteId]),
        onAddChildNote: (noteId) => calls.push(['addChild', noteId]),
        onAddNoteOneLevelOut: (noteId) => calls.push(['addOneLevelOut', noteId]),
        onDeleteNote: (noteId) => calls.push(['delete', noteId]),
        onMoveNoteToTop: (noteId) => calls.push(['moveToTop', noteId]),
        onMoveNoteToBottom: (noteId) => calls.push(['moveToBottom', noteId]),
        onMoveNoteUp: (noteId) => calls.push(['moveUp', noteId]),
        onMoveNoteDown: (noteId) => calls.push(['moveDown', noteId]),
        onIndentNote: (noteId) => calls.push(['indent', noteId]),
        onOutdentNote: (noteId) => calls.push(['outdent', noteId]),
        onRenameFile: (fileId) => calls.push(['renameFile', fileId]),
        onDownloadFile: (fileId) => calls.push(['downloadFile', fileId]),
    };
}

function buildNoteContext(overrides = {}) {
    return {
        kind: 'note',
        noteId: 'note-123',
        noteTimestamps: {
            created: 'Aug 17, 2026, 11:00 AM',
            updated: 'Aug 17, 2026, 12:45 PM',
        },
        isMac: true,
        hasChildren: true,
        canMoveToTop: true,
        canMoveToBottom: true,
        canMoveUp: true,
        canMoveDown: true,
        canIndent: true,
        canOutdent: true,
        canAddNoteOneLevelOut: true,
        isBlankNote: false,
        fileCardFileId: null,
        fileCardToConvert: null,
        filePlayerFileId: null,
        ...overrides,
    };
}

test('buildContextMenuItems prepends source action for a reference context', () => {
    const calls = [];
    const items = buildContextMenuItems(
        buildNoteContext({
            noteId: 'host-note-123',
            referenceNoteId: 'source-note-456',
        }),
        buildNoteHandlers(calls),
    );

    assert.deepEqual(
        {
            id: items[0].id,
            label: items[0].label,
            icon: items[0].icon,
            enabled: items[0].enabled,
        },
        {
            id: 'open-reference-source',
            label: 'Go to Source Note',
            icon: 'note_reference',
            enabled: true,
        },
    );
    assert.equal(items[1].separated, true);

    items[0].onSelect();
    assert.deepEqual(calls, [['openReferenceSource', 'source-note-456']]);
});

// The menu as text: "— " marks a separator, submenus are listed in brackets.
function menuOutline(items) {
    return items.filter((item) => item.kind !== 'info').map((item) => {
        const text = `${item.separated === true ? '— ' : ''}${item.label}${item.shortcut === undefined ? '' : ` ${item.shortcut}`}`;
        return item.submenu === undefined ? text : [text, menuOutline(item.submenu)];
    });
}

function findMenuItem(items, id) {
    for (const item of items) {
        if (item.id === id) return item;
        if (item.submenu !== undefined) {
            const found = findMenuItem(item.submenu, id);
            if (found !== null) return found;
        }
    }
    return null;
}

test('the note menu groups copy, add, move, outline, focus, export, and delete last', () => {
    const calls = [];
    const items = buildContextMenuItems(buildNoteContext({ canOpenFloatingNote: true, canViewFullscreen: true }), { ...buildNoteHandlers(calls), onOpenFloatingNote: (noteId) => calls.push(['floating', noteId]) });
    assert.deepEqual(menuOutline(items), [
        'Copy Note ⌘C',
        ['— Add', ['Add Sibling Note ⌘↩', 'Add Child Note ⇧⌘↩', 'Add Note One Level Out ⌥⌘↩']],
        ['Move', ['Move to Top ⇧⌘↑', 'Move Up ⌘↑', 'Move Down ⌘↓', 'Move to Bottom ⇧⌘↓']],
        ['Outline', ['Fully Expand', 'Fully Collapse', '— Indent ⌘→', 'Outdent ⌘←']],
        ['Focus', ['Full Screen', 'Floating Window']],
        // A note always comes with its children.
        ['Export', ['Note as HTML…', 'View as HTML…', 'Note as Markdown…', 'View as Markdown…']],
        ['Print', ['Note…', 'View…']],
        '— Delete Note ⌘⌫',
    ]);
    assert.equal(items[items.length - 1].kind, 'info');
});

test('note menu actions call their handlers with the clicked note', () => {
    const calls = [];
    const items = buildContextMenuItems(buildNoteContext({}), buildNoteHandlers(calls));
    const leaves = items.filter((item) => item.kind !== 'info').flatMap((item) => (item.submenu === undefined ? [item] : item.submenu));
    for (const item of leaves) item.onSelect();
    assert.deepEqual(calls, [
        ['copyNote', 'note-123'],
        ['addSibling', 'note-123'],
        ['addChild', 'note-123'],
        ['addOneLevelOut', 'note-123'],
        ['moveToTop', 'note-123'],
        ['moveUp', 'note-123'],
        ['moveDown', 'note-123'],
        ['moveToBottom', 'note-123'],
        ['fullyExpandNote', 'note-123'],
        ['fullyCollapseNote', 'note-123'],
        ['indent', 'note-123'],
        ['outdent', 'note-123'],
        ['exportNoteHtml', 'note-123'],
        ['exportViewHtml'],
        ['exportNoteMarkdown', 'note-123'],
        ['exportViewMarkdown'],
        ['printNote', 'note-123'],
        ['printView'],
        ['delete', 'note-123'],
    ]);
});

// The labels a group shows: its submenu, a single action in place, or null.
function groupLabels(items, groupId, memberIds) {
    const item = items.find((entry) => entry.id === groupId || memberIds.includes(entry.id));
    if (item === undefined) return null;
    return item.submenu === undefined ? [item.label] : item.submenu.map((entry) => entry.label);
}

const MOVE_IDS = ['move-note-to-top', 'move-note-up', 'move-note-down', 'move-note-to-bottom'];
const OUTLINE_IDS = ['fully-expand-note', 'fully-collapse-note', 'indent-note', 'outdent-note'];

test('a Focus group with one action shows it in place with its full name', () => {
    const items = buildContextMenuItems(buildNoteContext({ canOpenFloatingNote: true, canViewFullscreen: false }), { ...buildNoteHandlers([]), onOpenFloatingNote: () => {} });
    const floating = items.find((item) => item.id === 'open-floating-note');
    assert.equal(floating.label, 'Open in Floating Window');
    assert.equal(floating.inlineLabel, undefined);
    assert.equal(items.find((item) => item.id === 'focus'), undefined);
    const both = buildContextMenuItems(buildNoteContext({ canOpenFloatingNote: true, canViewFullscreen: true }), { ...buildNoteHandlers([]), onOpenFloatingNote: () => {} });
    assert.ok(both.find((item) => item.id === 'focus').submenu.every((item) => item.inlineLabel === undefined));
});

test('Move and Outline hide what cannot happen from this note', () => {
    const menu = (overrides) => buildContextMenuItems(buildNoteContext(overrides), buildNoteHandlers([]));
    const move = (overrides) => groupLabels(menu(overrides), 'move', MOVE_IDS);
    const outline = (overrides) => groupLabels(menu(overrides), 'outline', OUTLINE_IDS);

    // First of its siblings: nothing upward.
    assert.deepEqual(move({ canMoveToTop: false, canMoveUp: false }), ['Move Down', 'Move to Bottom']);
    // Last of its siblings: nothing downward.
    assert.deepEqual(move({ canMoveDown: false, canMoveToBottom: false }), ['Move to Top', 'Move Up']);
    // A root while a sort order is active: no Move group at all.
    assert.equal(move({ canMoveToTop: false, canMoveUp: false, canMoveDown: false, canMoveToBottom: false }), null);

    // No children: nothing to expand or collapse, and no separator before Indent.
    assert.deepEqual(outline({ hasChildren: false }), ['Indent', 'Outdent']);
    assert.equal(menu({ hasChildren: false }).find((item) => item.id === 'outline').submenu[0].separated, undefined);
    // First of its siblings and a root: only Fully Expand/Collapse.
    assert.deepEqual(outline({ canIndent: false, canOutdent: false }), ['Fully Expand', 'Fully Collapse']);
    // A single possible action is shown in place, not as a one-item submenu.
    assert.deepEqual(outline({ hasChildren: false, canIndent: false }), ['Outdent']);
    assert.equal(menu({ hasChildren: false, canIndent: false }).find((item) => item.id === 'outdent-note').shortcut, '⌘←');
    assert.equal(outline({ hasChildren: false, canIndent: false, canOutdent: false }), null);
});

test('the note menu fails loudly on missing outline state', () => {
    const context = buildNoteContext({});
    delete context.canMoveDown;
    assert.throws(() => buildContextMenuItems(context, buildNoteHandlers([])), /canMoveDown/);
    const handlers = buildNoteHandlers([]);
    delete handlers.onIndentNote;
    assert.throws(() => buildContextMenuItems(buildNoteContext({}), handlers), /onIndentNote/);
});

test('note shortcuts are written the Windows and Linux way off a Mac', () => {
    const items = buildContextMenuItems(buildNoteContext({ isMac: false, hasNoteClipboard: true, hasReferenceClipboard: true }), buildNoteHandlers([]));
    const shortcutOf = (id) => findMenuItem(items, id).shortcut;
    assert.equal(shortcutOf('paste-note-child'), 'Ctrl+Shift+V');
    assert.equal(shortcutOf('add-sibling-note'), 'Ctrl+Enter');
    assert.equal(shortcutOf('move-note-to-top'), 'Ctrl+Shift+↑');
    assert.equal(shortcutOf('move-note-to-bottom'), 'Ctrl+Shift+↓');
    assert.equal(shortcutOf('delete-note'), 'Ctrl+Backspace');
});

test('the note menu offers no made-up tag proposals, even while editing', () => {
    const editingItems = buildContextMenuItems(buildNoteContext({}), buildNoteHandlers([]));
    assert.equal(editingItems.some((item) => item.id === 'make-pseudo-suggestions'), false);
});

test('buildContextMenuItems appends created and updated timestamps to note menus', () => {
    const items = buildContextMenuItems(
        buildNoteContext({
            noteTimestamps: {
                created: 'Aug 17, 2026, 11:00 AM',
                updated: 'Aug 17, 2026, 12:45 PM',
            },
        }),
        buildNoteHandlers([]),
    );

    assert.deepEqual(items.at(-1), {
        id: 'note-timestamps',
        kind: 'info',
        label: 'Note timestamps',
        rows: [
            { label: 'Created', value: 'Aug 17, 2026, 11:00 AM' },
            { label: 'Updated', value: 'Aug 17, 2026, 12:45 PM' },
        ],
    });
});

test('buildContextMenuItems keeps Updated when it equals Created', () => {
    const items = buildContextMenuItems(
        buildNoteContext({
            noteTimestamps: {
                created: 'Aug 17, 2026, 11:00 AM',
                updated: 'Aug 17, 2026, 11:00 AM',
            },
        }),
        buildNoteHandlers([]),
    );

    assert.deepEqual(items.at(-1).rows, [
        { label: 'Created', value: 'Aug 17, 2026, 11:00 AM' },
        { label: 'Updated', value: 'Aug 17, 2026, 11:00 AM' },
    ]);
});

// The context a right-click on note n1 hands the menu builder, with `dates` on the note's element.
function noteMenuContext(dates) {
    const contexts = [];
    const note = element('div.note', null, { 'data-note-id': 'n1', 'data-has-children': 'false', ...dates });
    const { showNoteContextMenu } = runSlice(
        sliceOf(contextMenuEvents, 'function showNoteContextMenu(', '\nfunction showLinkContextMenu('),
        {
            HTMLElement: FakeElement,
            Range: class Range {},
            ADD_STYLE_OPTIONS: [],
            ModeContext: { clipboardMode: null, isEditing: false, searchQuery: '', isEditingNote: () => false },
            DOMUtils: { getNoteContent: () => ({ textContent: 'Text' }) },
            findNoteElement: () => note,
            referenceInsertRange: () => null,
            describeOutlinePosition: () => ({}),
            isEditedWindowsOwnNote: () => false,
            isMacPlatform: () => true,
            fileCardAt: () => null,
            fileCardFileIdAt: () => null,
            fileCardToConvertAt: () => null,
            filePlayerFileIdAt: () => null,
            insertKindsAt: () => [],
            findUnfillableSearchTerm: () => null,
            isEditingNote: () => false,
            buildContextMenuItems: (context) => {
                contexts.push(context);
                return [{ id: 'copy-note' }];
            },
            showContextMenu: () => 1,
        },
        ['showNoteContextMenu'],
        {},
    );
    showNoteContextMenu({ target: note, clientX: 0, clientY: 0, preventDefault() {}, stopPropagation() {} }, 'n1', null, null, null);
    return contexts;
}

test('the note menu is given the dates written on the note', () => {
    const [context] = noteMenuContext({
        'data-note-created-display': '2026-02-27 14:03', 'data-note-updated-display': '2026-02-28 09:15',
    });
    assert.deepEqual(context.noteTimestamps, { created: '2026-02-27 14:03', updated: '2026-02-28 09:15' });
});

test('a note missing a date fails loudly before any menu is built', () => {
    assert.throws(
        () => noteMenuContext({ 'data-note-updated-display': '2026-02-28 09:15' }),
        /missing created timestamp: n1/,
    );
    assert.throws(
        () => noteMenuContext({ 'data-note-created-display': '2026-02-27 14:03' }),
        /missing updated timestamp: n1/,
    );
});

test('note context requires complete rendered timestamps', () => {
    assert.throws(
        () => buildContextMenuItems(
            { kind: 'note', noteId: 'note-123' },
            buildNoteHandlers([]),
        ),
        /noteTimestamps/,
    );
    assert.throws(
        () => buildContextMenuItems(
            buildNoteContext({ noteTimestamps: { created: 'Created value' } }),
            buildNoteHandlers([]),
        ),
        /updated timestamp/,
    );
});

test('buildContextMenuItems exposes full screen only for an eligible view-mode note', () => {
    const calls = [];
    const items = buildContextMenuItems(
        buildNoteContext({ canViewFullscreen: true }),
        buildNoteHandlers(calls),
    );

    const fullscreenItem = items.find((item) => item.id === 'view-note-fullscreen');
    assert.ok(fullscreenItem);
    assert.equal(fullscreenItem.label, 'View Full Screen');
    assert.equal(isContextMenuIconSupported(fullscreenItem.icon), true);
    fullscreenItem.onSelect();
    assert.deepEqual(calls, [['viewNoteFullscreen', 'note-123']]);

    const editingItems = buildContextMenuItems(
        buildNoteContext({ canViewFullscreen: false }),
        buildNoteHandlers([]),
    );
    assert.equal(editingItems.some((item) => item.id === 'view-note-fullscreen'), false);
});

test('buildContextMenuItems prepends image actions for note image context', () => {
    const calls = [];
    const imageContext = {
        sourceKind: 'inline',
        fileId: null,
        hostNoteId: 'note-123',
        occurrenceIndex: 0,
        src: 'data:image/png;base64,AAAA',
        alt: 'Diagram',
        filename: null,
    };
    const items = buildContextMenuItems(
        buildNoteContext({ imageContext }),
        {
            ...buildNoteHandlers(calls),
            onCopyImage: (context) => calls.push(['copyImage', context]),
            onSaveImage: (context) => calls.push(['saveImage', context]),
            onZoomImage: (context) => calls.push(['zoomImage', context]),
            onOpenImageInNewTab: (context) => calls.push(['openImage', context]),
        },
    );

    assert.deepEqual(menuOutline(items).slice(0, 8), [
        'Make Bigger ⌘+',
        'Make Smaller ⌘−',
        'Reset Size',
        '— Copy Image',
        'Save Image',
        'Zoom Image',
        'Open Image in New Tab',
        '— Copy Note ⌘C',
    ]);

    const checkIcons = (entries) => {
        for (const item of entries) {
            if (typeof item.icon === 'string') {
                assert.equal(isContextMenuIconSupported(item.icon), true, `unsupported icon: ${item.icon}`);
            }
            if (item.submenu !== undefined) checkIcons(item.submenu);
        }
    };
    checkIcons(items.filter((item) => item.kind !== 'info'));

    for (const item of items.slice(0, 7)) item.onSelect();
    assert.deepEqual(calls, [
        ['makeImageBigger', imageContext],
        ['makeImageSmaller', imageContext],
        ['resetImageSize', imageContext],
        ['copyImage', imageContext],
        ['saveImage', imageContext],
        ['zoomImage', imageContext],
        ['openImage', imageContext],
    ]);
});

test('buildContextMenuItems shows text copy when selected text is present', () => {
    const calls = [];
    const items = buildContextMenuItems(
        buildNoteContext({ hasSelectedText: true }),
        buildNoteHandlers(calls),
    );

    assert.equal(items[0].id, 'copy-selection');
    assert.equal(items[0].label, 'Copy');
    items[0].onSelect();
    assert.deepEqual(calls, [['copySelection', 'note-123']]);
});

test('buildContextMenuItems shows add-as-tag for an eligible text selection', () => {
    const calls = [];
    const items = buildContextMenuItems(
        buildNoteContext({
            hasSelectedText: true,
            selectedTextForTag: 'Neural Networks',
        }),
        buildNoteHandlers(calls),
    );

    assert.deepEqual(
        items.slice(0, 2).map((item) => ({ id: item.id, label: item.label })),
        [
            { id: 'copy-selection', label: 'Copy' },
            { id: 'add-selection-as-tag', label: 'Add as Tag' },
        ],
    );
    items[1].onSelect();
    assert.deepEqual(calls, [['addSelectionAsTag', 'note-123', 'Neural Networks']]);
});

test('while editing, Add Style, Remove Formatting and Add Excalidraw Diagram follow Export', () => {
    const calls = [];
    const items = buildContextMenuItems(
        buildNoteContext({
            canAddStyle: true,
            canRemoveFormatting: true,
            canAddDiagram: true,
            styleOptions: [
                { id: 'red', label: 'Red', tag: '@red' },
                { id: 'markdown', label: 'Markdown', tag: '@markdown' },
            ],
        }),
        { ...buildNoteHandlers(calls), onAddDiagram: (noteId) => calls.push(['addDiagram', noteId]) },
    );
    const ids = items.map((item) => item.id);
    // Print follows Export; the editing items follow Print.
    assert.equal(ids.indexOf('print'), ids.indexOf('export') + 1);
    const exportIndex = ids.indexOf('print');
    assert.deepEqual(ids.slice(exportIndex, exportIndex + 5), ['print', 'add-style', 'remove-formatting', 'add-excalidraw-diagram', 'delete-note']);
    const addStyle = items[exportIndex + 1];
    assert.equal(addStyle.separated, true);
    assert.equal(addStyle.onSelect, undefined);
    assert.deepEqual(addStyle.submenu.map((item) => [item.id, item.label]), [['add-style-red', 'Red'], ['add-style-markdown', 'Markdown']]);
    // A paintbrush on Add Style; no icon on its styles, where one shared picture said nothing.
    assert.equal(addStyle.icon, 'style');
    assert.deepEqual(addStyle.submenu.map((item) => item.icon), [undefined, undefined]);
    assert.equal(items[exportIndex + 2].shortcut, '⌘U');
    addStyle.submenu[0].onSelect();
    items[exportIndex + 2].onSelect();
    items[exportIndex + 3].onSelect();
    assert.deepEqual(calls, [['addStyle', 'note-123', '@red'], ['removeFormatting', 'note-123'], ['addDiagram', 'note-123']]);

    const viewItems = buildContextMenuItems(buildNoteContext(), buildNoteHandlers([]));
    assert.equal(viewItems.some((item) => item.id === 'add-style'), false);
});

test('Paste groups the sibling and child pastes once a note is copied, and pastes no reference', () => {
    const calls = [];
    const items = buildContextMenuItems(
        buildNoteContext({ hasNoteClipboard: true }),
        buildNoteHandlers(calls),
    );
    assert.deepEqual(menuOutline(items).slice(0, 2), [
        'Copy Note ⌘C',
        ['Paste', ['Paste Sibling Note ⌘V', 'Paste Child Note ⇧⌘V']],
    ]);
    for (const item of items[1].submenu) item.onSelect();
    assert.deepEqual(calls, [
        ['pasteNote', 'note-123'],
        ['pasteNoteChild', 'note-123'],
    ]);
    const nothingCopied = buildContextMenuItems(buildNoteContext({}), buildNoteHandlers([]));
    assert.equal(findMenuItem(nothingCopied, 'paste'), null);
    assert.equal(findMenuItem(nothingCopied, 'paste-note'), null);
});

// A paste onto a blank note fills it (paste_sibling.py): Paste Into Note comes first, and
// Paste Sibling Note, which cannot happen there, is hidden.
test('a blank note offers Paste Into Note first, then Paste Child Note', () => {
    const calls = [];
    const items = buildContextMenuItems(
        buildNoteContext({ hasNoteClipboard: true, isBlankNote: true }),
        buildNoteHandlers(calls),
    );
    assert.deepEqual(menuOutline(items).slice(0, 2), [
        'Copy Note ⌘C',
        ['Paste', ['Paste Into Note ⌘V', 'Paste Child Note ⇧⌘V']],
    ]);
    for (const item of items[1].submenu) item.onSelect();
    assert.deepEqual(calls, [
        ['pasteNote', 'note-123'],
        ['pasteNoteChild', 'note-123'],
    ]);
    const nothingCopied = buildContextMenuItems(buildNoteContext({ isBlankNote: true }), buildNoteHandlers([]));
    assert.equal(findMenuItem(nothingCopied, 'paste-into-note'), null);
});

test('Link to… and Embed… lead the editing items for a right-click in the edited text', () => {
    const calls = [];
    const items = buildContextMenuItems(
        buildNoteContext({ canInsertReference: true, canRemoveFormatting: true }),
        buildNoteHandlers(calls),
    );
    const ids = items.map((item) => item.id);
    assert.ok(ids.indexOf('link-to') + 1 === ids.indexOf('embed') && ids.indexOf('embed') < ids.indexOf('remove-formatting'));
    assert.equal(items[ids.indexOf('link-to')].separated, true);
    findMenuItem(items, 'link-to').onSelect();
    findMenuItem(items, 'embed').onSelect();
    assert.deepEqual(calls, [['linkTo', 'note-123'], ['embed', 'note-123']]);
    const elsewhere = buildContextMenuItems(buildNoteContext({ canRemoveFormatting: true }), buildNoteHandlers([]));
    assert.equal(findMenuItem(elsewhere, 'link-to'), null);
    assert.equal(findMenuItem(elsewhere, 'embed'), null);
});

// A root note has no level out: the item is hidden there, never greyed.
test('Add Note One Level Out shows on a child note and is hidden on a root note', () => {
    const addIds = (context) => buildContextMenuItems(buildNoteContext(context), buildNoteHandlers([]))
        .find((item) => item.id === 'add').submenu.map((item) => item.id);
    assert.deepEqual(addIds({ canAddNoteOneLevelOut: true }), ['add-sibling-note', 'add-child-note', 'add-note-one-level-out']);
    assert.deepEqual(addIds({ canAddNoteOneLevelOut: false }), ['add-sibling-note', 'add-child-note']);
    const windowsItem = buildContextMenuItems(buildNoteContext({ isMac: false }), buildNoteHandlers([]))
        .find((item) => item.id === 'add').submenu.find((item) => item.id === 'add-note-one-level-out');
    assert.equal(windowsItem.shortcut, 'Ctrl+Alt+Enter');
});

test('buildContextMenuItems adds a top note action to non-editing note context', () => {
    const calls = [];
    const items = buildContextMenuItems(
        buildNoteContext({ canAddNoteAtTop: true, canAddNoteOneLevelOut: false }),
        buildNoteHandlers(calls),
    );
    const add = items.find((item) => item.id === 'add');
    assert.deepEqual(add.submenu.map((item) => item.id), ['add-sibling-note', 'add-child-note', 'add-note-at-top']);
    const addNoteAtTop = add.submenu[2];
    assert.equal(addNoteAtTop.label, 'Add Note at Top');
    assert.equal(addNoteAtTop.icon, 'add_top');
    assert.equal(addNoteAtTop.shortcut, '↩');
    addNoteAtTop.onSelect();
    assert.deepEqual(calls, [['addNoteAtTop']]);
});

function buildViewContext(overrides) {
    return {
        kind: 'view', searchAllowsNewNotes: true, isMac: true, isEditing: false, canPasteNoteAtTop: false, canGoToTop: false, canGoToBottom: false,
        isUntaggedView: false, theme: 'system', sortMode: 'normal', dateRangeKind: 'none', dateRangeField: 'updated',
        fileFilterKind: 'none', fileFilterKinds: ['image', 'pdf', 'markdown'],
        ...overrides,
    };
}

const VIEW_HANDLER_NAMES = [
    'onAddNoteAtTop', 'onPasteNoteAtTop', 'onUndo', 'onRedo', 'onGoToTop', 'onGoToBottom', 'onExpandAll', 'onCollapseAll', 'onFullyExpandAll',
    'onFullyCollapseAll', 'onSetUntaggedView', 'onSetSortMode', 'onSetDateRangeField', 'onSetDateRangePreset',
    'onOpenCustomDateRange', 'onSetFileFilter', 'onSetTheme', 'onNewTab', 'onOpenNamespace', 'onOpenReminders',
    'onExportViewHtml', 'onExportViewMarkdown', 'onPrintView', 'onLogOut', 'onTagNotesInView', 'onReplaceText',
];

function buildViewHandlers(calls) {
    return Object.fromEntries(VIEW_HANDLER_NAMES.map((name) => [name, (...args) => calls.push([name, ...args])]));
}

function describeMenu(items) {
    return items.map((item) => [item.separated === true ? '— ' : '', item.label, item.shortcut === undefined ? '' : ` ${item.shortcut}`].join(''));
}

// Every item, a group's own and then those in its submenu, so a group's actions are found
// wherever they sit.
function withSubmenus(items) {
    return items.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? item.submenu : [])]);
}

// The background menu fits a window 800 px tall (agreed 2026-10-25): related actions sit in
// submenus, as Move does in the note menu, and a group with one action that applies shows
// that action in place.
test('the background menu groups adding, going, the outline, the view, opening and exporting', () => {
    const items = buildContextMenuItems(buildViewContext({ canPasteNoteAtTop: true, canGoToTop: true, canGoToBottom: true }), buildViewHandlers([]));
    assert.deepEqual(describeMenu(items), [
        'Add',
        '— Undo ⌘Z',
        'Redo ⇧⌘Z',
        '— Go to',
        'Outline',
        'Add or Remove Tag…',
        'Replace Text Everywhere…',
        '— View',
        'Sort by',
        'Date Range',
        'Notes with Files',
        'Notes with Links',
        'Themes',
        '— Open',
        'Export & Print',
        '— Log Out…',
    ]);
    const submenu = (id) => describeMenu(items.find((item) => item.id === id).submenu);
    assert.deepEqual(submenu('add'), ['Add Note at Top ↩', 'Paste Note at Top ⌘V']);
    assert.deepEqual(submenu('go-to'), ['Top', 'Bottom']);
    assert.deepEqual(submenu('outline'), ['Expand All Root Notes', 'Collapse All Root Notes', '— Fully Expand All', 'Fully Collapse All']);
    // Themes alone (the maintainer, 2026-11-02: the chat and the folders have their tabs on screen).
    assert.deepEqual(submenu('themes'), ['System', 'Light', 'Dark', 'Fathom', 'Phosphor', 'Vellum', 'Ye Olde Scrypte']);
    assert.deepEqual(submenu('open'), ['New Search Context', 'Vault…', 'Reminders']);
    assert.deepEqual(submenu('export-print'), ['View as HTML…', 'View as Markdown…', 'Print View…']);
});

test('background items that do not apply are hidden, not greyed', () => {
    const atTop = buildContextMenuItems(buildViewContext({}), buildViewHandlers([]));
    const ids = withSubmenus(atTop).map((item) => item.id);
    assert.ok(!ids.includes('paste-note-at-top'));
    assert.ok(!ids.includes('go-to-top'));
    assert.ok(!ids.includes('go-to-bottom'));
    // With nothing copied, Add Note at Top is alone, so it shows in place.
    assert.equal(atTop[0].id, 'add-note-at-top');
    assert.equal(atTop[0].label, 'Add Note at Top');
    assert.equal(atTop.find((item) => item.id === 'outline').separated, true);
    assert.ok(withSubmenus(atTop).every((item) => item.enabled));

    // While a note is edited, Enter, ⌘V and ⌘Z belong to the editor.
    const editing = buildContextMenuItems(buildViewContext({ isEditing: true, canPasteNoteAtTop: true }), buildViewHandlers([]));
    const editingIds = withSubmenus(editing).map((item) => item.id);
    for (const id of ['add', 'add-note-at-top', 'paste-note-at-top', 'undo', 'redo']) {
        assert.ok(!editingIds.includes(id), id);
    }
    assert.equal(editing[0].id, 'outline');
});

test('at the bottom only Go to Top is offered, and at the top only Go to Bottom, in place', () => {
    const menu = (overrides) => buildContextMenuItems(buildViewContext(overrides), buildViewHandlers([]));
    const goTo = (overrides) => withSubmenus(menu(overrides)).filter((item) => item.id.startsWith('go-to'))
        .map((item) => [item.id, item.label]);
    assert.deepEqual(goTo({ canGoToTop: true }), [['go-to-top', 'Go to Top']]);
    assert.deepEqual(goTo({ canGoToBottom: true }), [['go-to-bottom', 'Go to Bottom']]);
    assert.deepEqual(goTo({ canGoToTop: true, canGoToBottom: true }), [['go-to', 'Go to'], ['go-to-top', 'Top'], ['go-to-bottom', 'Bottom']]);
    assert.equal(menu({ canGoToBottom: true }).find((item) => item.id === 'go-to-bottom').separated, true);
});

test('background shortcuts are written the Windows and Linux way off a Mac', () => {
    const items = buildContextMenuItems(buildViewContext({ isMac: false, canPasteNoteAtTop: true }), buildViewHandlers([]));
    const shortcuts = Object.fromEntries(withSubmenus(items).filter((item) => item.shortcut !== undefined).map((item) => [item.id, item.shortcut]));
    assert.deepEqual(shortcuts, {
        'add-note-at-top': 'Enter',
        'paste-note-at-top': 'Ctrl+V',
        undo: 'Ctrl+Z',
        redo: 'Ctrl+Shift+Z',
    });
});

test('formatMenuShortcut writes modifiers in platform order', () => {
    assert.equal(formatMenuShortcut({ isMac: true, mod: true, alt: false, shift: true, key: 'Z' }), '⇧⌘Z');
    assert.equal(formatMenuShortcut({ isMac: true, mod: false, alt: false, shift: false, key: 'Enter' }), '↩');
    assert.equal(formatMenuShortcut({ isMac: false, mod: true, alt: false, shift: true, key: 'Z' }), 'Ctrl+Shift+Z');
    assert.equal(formatMenuShortcut({ isMac: true, mod: true, alt: true, shift: false, key: 'Enter' }), '⌥⌘↩');
    assert.equal(formatMenuShortcut({ isMac: false, mod: true, alt: true, shift: false, key: 'Enter' }), 'Ctrl+Alt+Enter');
    assert.throws(() => formatMenuShortcut({ isMac: true, mod: true, alt: false, shift: false, key: '' }));
    assert.throws(() => formatMenuShortcut({ isMac: true, mod: true, shift: false, key: 'Z' }));
});

test('background actions call their handlers', () => {
    const calls = [];
    const items = buildContextMenuItems(buildViewContext({ canPasteNoteAtTop: true, canGoToTop: true, canGoToBottom: true }), buildViewHandlers(calls));
    const groups = ['add', 'go-to', 'outline', 'open', 'export-print'];
    const actions = items.flatMap((item) => (groups.includes(item.id) ? item.submenu : [item]));
    for (const item of actions.filter((item) => item.submenu === undefined)) {
        item.onSelect();
    }
    assert.deepEqual(calls.map((call) => call[0]), [
        'onAddNoteAtTop', 'onPasteNoteAtTop', 'onUndo', 'onRedo', 'onGoToTop', 'onGoToBottom',
        'onExpandAll', 'onCollapseAll', 'onFullyExpandAll', 'onFullyCollapseAll', 'onTagNotesInView', 'onReplaceText', 'onNewTab', 'onOpenNamespace', 'onOpenReminders', 'onExportViewHtml', 'onExportViewMarkdown', 'onPrintView', 'onLogOut',
    ]);
});

test('View and Themes tick the current state', () => {
    const calls = [];
    const items = buildContextMenuItems(buildViewContext({ isUntaggedView: true, theme: 'dark' }), buildViewHandlers(calls));
    const submenu = (id) => items.find((item) => item.id === id).submenu;
    const ticks = (id) => submenu(id).map((item) => [item.label, item.checked, item.enabled]);

    // The current choice is ticked but not greyed: picking it changes nothing.
    assert.deepEqual(ticks('view'), [['All Notes', false, true], ['Untagged Notes', true, true]]);
    assert.deepEqual(ticks('themes'), [['System', false, true], ['Light', false, true], ['Dark', true, true], ['Fathom', false, true], ['Phosphor', false, true], ['Vellum', false, true], ['Ye Olde Scrypte', false, true]]);

    submenu('view')[0].onSelect();
    submenu('themes')[1].onSelect();
    assert.deepEqual(calls, [['onSetUntaggedView', false], ['onSetTheme', 'light']]);
});

test('the background menu fails loudly on missing state', () => {
    const context = buildViewContext({});
    delete context.isEditing;
    assert.throws(() => buildContextMenuItems(context, buildViewHandlers([])), /isEditing/);
    assert.throws(() => buildContextMenuItems(buildViewContext({ theme: 'sepia' }), buildViewHandlers([])), /theme/);
});

// What a right-click on the background hands the menu builder: the state and the handlers.
function viewMenuRequest() {
    const requests = [];
    const arrow = () => {
        const button = new FakeElement({ tag: 'button', id: '', classes: [], attributes: {}, parent: null });
        button.disabled = false;
        return button;
    };
    const { showViewContextMenu } = runSlice(
        sliceOf(contextMenuEvents, 'function showViewContextMenu(event) {', '\nfunction handleContextMenu(event) {'),
        {
            HTMLButtonElement: FakeElement,
            document: { getElementById: arrow, documentElement: {} },
            ModeContext: { isEditing: false, clipboardMode: null, isUntaggedView: false, activeTabSortMode: 'manual', searchQuery: '' },
            filterMenuContext: () => ({}),
            openMenuWithFileKinds: (_position, buildItems) => { buildItems([]); },
            isMacPlatform: () => true,
            currentThemeChoice: () => 'light',
            findUnfillableSearchTerm: () => null,
            buildViewAndOrderHandlers: () => ({}),
            buildContextMenuItems: (context, handlers) => {
                requests.push({ context, handlers });
                return [];
            },
        },
        ['showViewContextMenu'],
        {},
    );
    showViewContextMenu({ clientX: 0, clientY: 0, preventDefault() {}, stopPropagation() {} });
    return requests;
}

test('the background menu is given no setting for showing note dates', () => {
    const [{ context, handlers }] = viewMenuRequest();
    assert.equal(context.kind, 'view');
    assert.deepEqual(Object.keys(context).filter((name) => /timestamp/i.test(name)), []);
    assert.deepEqual(Object.keys(handlers).filter((name) => /timestamp/i.test(name)), []);
});

test('background sorting offers File Size only while a Files filter is on', () => {
    const sortIds = (context) => buildContextMenuItems(buildViewContext(context), buildViewHandlers([]))
        .find((item) => item.id === 'sort-by').submenu.map((item) => item.id);
    assert.equal(sortIds({ fileFilterKind: 'none', fileFilterKinds: ['image', 'pdf', 'markdown'] }).includes('sort-by-file-size'), false);
    for (const fileFilterKind of ['any', 'image', 'pdf', 'markdown']) {
        const ids = sortIds({ fileFilterKind });
        assert.equal(ids[ids.indexOf('sort-by-content-volume') + 1], 'sort-by-file-size');
    }
});

test('picking File Size keeps Reverse Order and ticks it', () => {
    const calls = [];
    const submenu = buildContextMenuItems(
        buildViewContext({ fileFilterKind: 'any', sortMode: 'alphabetical-reversed' }),
        buildViewHandlers(calls),
    ).find((item) => item.id === 'sort-by').submenu;
    submenu.find((item) => item.id === 'sort-by-file-size').onSelect();
    assert.deepEqual(calls.map((call) => call[1]), ['file-size-reversed']);
    const inFileSize = buildContextMenuItems(
        buildViewContext({ fileFilterKind: 'any', sortMode: 'file-size' }),
        buildViewHandlers([]),
    ).find((item) => item.id === 'sort-by').submenu;
    assert.deepEqual(inFileSize.filter((item) => item.checked).map((item) => item.id), ['sort-by-file-size']);
});

test('background sorting offers all modes and ticks only the current mode', () => {
    const modes = ['normal', 'created', 'updated', 'alphabetical', 'content-volume'];
    for (const isReversed of [false, true]) {
        const direction = isReversed ? '-reversed' : '';
        for (const currentMode of modes) {
            const calls = [];
            const items = buildContextMenuItems(
                buildViewContext({ sortMode: `${currentMode}${direction}` }),
                buildViewHandlers(calls),
            );
            const submenu = items.find((item) => item.id === 'sort-by').submenu;
            assert.deepEqual(
                submenu.map((item) => item.id),
                [...modes.map((mode) => `sort-by-${mode}`), 'sort-by-reverse'],
            );
            const checked = [`sort-by-${currentMode}`, ...(isReversed ? ['sort-by-reverse'] : [])];
            assert.deepEqual(submenu.filter((item) => item.checked).map((item) => item.id), checked);
            // Nothing is greyed; picking the current order changes nothing.
            assert.deepEqual(submenu.filter((item) => !item.enabled).map((item) => item.id), []);
            assert.ok(submenu.every((item) => !item.label.includes('(current)')));
            for (const item of submenu.filter((item) => item.enabled)) item.onSelect();
            // Picking another order keeps the direction; Reverse Order flips it.
            const flipped = isReversed ? currentMode : `${currentMode}-reversed`;
            assert.deepEqual(
                calls.map((call) => call[1]),
                [...modes.filter((mode) => mode !== currentMode).map((mode) => `${mode}${direction}`), flipped],
            );
        }
    }
});

test('buildContextMenuItems returns only link actions for link context', () => {
    const calls = [];
    const linkContext = { href: 'https://example.com/docs' };
    const items = buildContextMenuItems(
        { kind: 'link', linkContext },
        {
            onCopyLink: (context) => calls.push(['copyLink', context]),
            onOpenLinkInNewTab: (context) => calls.push(['openLink', context]),
        },
    );

    assert.deepEqual(
        items.map((item) => ({ id: item.id, label: item.label, enabled: item.enabled })),
        [
            { id: 'copy-link', label: 'Copy Link', enabled: true },
            { id: 'open-link-new-tab', label: 'Open Link in New Tab', enabled: true },
        ],
    );

    items[0].onSelect();
    items[1].onSelect();
    assert.deepEqual(calls, [
        ['copyLink', linkContext],
        ['openLink', linkContext],
    ]);
});

test('buildContextMenuItems includes source action for a link inside a reference', () => {
    const calls = [];
    const linkContext = { href: 'https://example.com/docs' };
    const items = buildContextMenuItems(
        {
            kind: 'link',
            linkContext,
            referenceNoteId: 'source-note-456',
        },
        {
            onOpenReferenceSource: (referenceNoteId) => calls.push(['source', referenceNoteId]),
            onCopyLink: (context) => calls.push(['copyLink', context]),
            onOpenLinkInNewTab: (context) => calls.push(['openLink', context]),
        },
    );

    assert.deepEqual(items.map((item) => item.id), [
        'open-reference-source',
        'copy-link',
        'open-link-new-tab',
    ]);
    assert.equal(items[1].separated, true);
    items[0].onSelect();
    assert.deepEqual(calls, [['source', 'source-note-456']]);
});

test('buildContextMenuItems preserves tag menu behavior', () => {
    const calls = [];
    const items = buildContextMenuItems(
        { kind: 'tag', tag: 'project-alpha', source: 'tag-bar', explanation: { heading: 'About this tag', lines: [] } },
        {
            onEditTagRelationships: (tag) => calls.push(tag),
        },
    );

    assert.equal(items.length, 1);
    assert.equal(items[0].label, 'Edit Tag Relationships…');

    items[0].onSelect();
    assert.deepEqual(calls, ['project-alpha']);
});

test('a tag menu says why a suggestion is suggested, or about an entered tag, below its actions', () => {
    for (const heading of ['Why suggested', 'About this tag']) {
        const calls = [];
        const lines = ['Named in this note: "project alpha"', "You've tagged 12 notes with it"];
        const items = buildContextMenuItems(
            { kind: 'tag', tag: 'project-alpha', source: 'tag-bar', explanation: { heading, lines } },
            { onEditTagRelationships: (tag) => calls.push(tag) },
        );

        // The action first, at a fixed place under the pointer; the explanation's length varies.
        assert.equal(items[0].label, 'Edit Tag Relationships…');
        assert.deepEqual(items[1], { kind: 'explanation', id: 'tag-explanation', label: heading, lines });
        items[0].onSelect();
        assert.deepEqual(calls, ['project-alpha']);
    }
});

test('buildContextMenuItems gives a rendered diagram edit, size, zoom, and save actions', () => {
    const calls = [];
    const diagramContext = {
        sourceKind: 'file',
        fileId: 'file-1',
        fileKind: 'excalidraw',
        hostNoteId: 'note-123',
        occurrenceIndex: 0,
        src: 'blob:light-preview',
        alt: 'Diagram',
        filename: 'Diagram.excalidraw',
    };
    const handlers = {
        ...buildNoteHandlers(calls),
        onEditDiagram: (context) => calls.push(['editDiagram', context]),
        onSaveDiagram: (context) => calls.push(['saveDiagram', context]),
        onZoomImage: (context) => calls.push(['zoomImage', context]),
    };
    const items = buildContextMenuItems(
        buildNoteContext({ imageContext: diagramContext, canEditDiagram: true }),
        handlers,
    );

    assert.deepEqual(items.slice(0, 6).map((item) => ({ id: item.id, label: item.label, enabled: item.enabled })), [
        { id: 'edit-diagram', label: 'Edit Diagram', enabled: true },
        { id: 'make-image-bigger', label: 'Make Bigger', enabled: true },
        { id: 'make-image-smaller', label: 'Make Smaller', enabled: true },
        { id: 'reset-image-size', label: 'Reset Size', enabled: true },
        { id: 'zoom-diagram', label: 'Zoom Diagram', enabled: true },
        { id: 'save-diagram', label: 'Save Diagram File', enabled: true },
    ]);
    assert.equal(items.some((item) => item.id === 'copy-image' || item.id === 'open-image-new-tab'), false);
    assert.equal(items[4].separated, true);
    for (const item of items.slice(0, 6)) {
        assert.equal(isContextMenuIconSupported(item.icon), true, `unsupported icon: ${item.icon}`);
    }
    for (const item of items.slice(0, 6)) {
        item.onSelect();
    }
    assert.deepEqual(calls.map(([name]) => name), [
        'editDiagram', 'makeImageBigger', 'makeImageSmaller', 'resetImageSize', 'zoomImage', 'saveDiagram',
    ]);
    assert.ok(calls.every(([, context]) => context === diagramContext));

    // A diagram that cannot be edited here still resizes, zooms and saves.
    const notEditable = buildContextMenuItems(
        buildNoteContext({ imageContext: diagramContext, canEditDiagram: false }),
        handlers,
    );
    assert.deepEqual(notEditable.slice(0, 6).map((item) => ({ id: item.id, enabled: item.enabled })), [
        { id: 'edit-diagram', enabled: false },
        { id: 'make-image-bigger', enabled: true },
        { id: 'make-image-smaller', enabled: true },
        { id: 'reset-image-size', enabled: true },
        { id: 'zoom-diagram', enabled: true },
        { id: 'save-diagram', enabled: true },
    ]);
    assert.equal(notEditable[4].separated, true);
});

test('buildContextMenuItems offers Add Excalidraw Diagram only to the editing note', () => {
    const calls = [];
    const handlers = { ...buildNoteHandlers(calls), onAddDiagram: (noteId) => calls.push(['addDiagram', noteId]) };
    const items = buildContextMenuItems(buildNoteContext({ canAddDiagram: true }), handlers);
    const addDiagram = items.find((item) => item.id === 'add-excalidraw-diagram');
    assert.ok(addDiagram);
    assert.equal(addDiagram.label, 'Add Excalidraw Diagram');
    assert.equal(isContextMenuIconSupported(addDiagram.icon), true);
    addDiagram.onSelect();
    assert.deepEqual(calls, [['addDiagram', 'note-123']]);

    const viewItems = buildContextMenuItems(buildNoteContext(), buildNoteHandlers([]));
    assert.equal(viewItems.some((item) => item.id === 'add-excalidraw-diagram'), false);
    assert.throws(
        () => buildContextMenuItems(buildNoteContext({ canAddDiagram: true }), buildNoteHandlers([])),
        /onAddDiagram/,
    );
});

test('the right-click menu closes once the pointer is 28px outside it and any open submenu', async () => {
    const { isPointerNearMenu } = await import('../../app/static/js/modules/context-menu/context-menu-service.js');
    const menu = { left: 100, right: 300, top: 100, bottom: 400 };
    const submenu = { left: 300, right: 480, top: 250, bottom: 350 };
    assert.equal(isPointerNearMenu([menu], 200, 200), true);
    // Small movements just past the edge keep it open.
    assert.equal(isPointerNearMenu([menu], 328, 200), true);
    assert.equal(isPointerNearMenu([menu], 72, 428), true);
    assert.equal(isPointerNearMenu([menu], 329, 200), false);
    assert.equal(isPointerNearMenu([menu], 200, 429), false);
    // Over an open submenu (beyond the main menu's buffer) it stays open.
    assert.equal(isPointerNearMenu([menu, submenu], 470, 300), true);
    assert.equal(isPointerNearMenu([menu, submenu], 509, 300), false);
    assert.throws(() => isPointerNearMenu([], 0, 0));
});

test('Suggest Tags with AI follows Add Excalidraw Diagram, with the robot icon, only when the AI may be used', () => {
    const calls = [];
    const handlers = {
        ...buildNoteHandlers(calls),
        onAddDiagram: (noteId) => calls.push(['addDiagram', noteId]),
        onSuggestTagsWithAi: (noteId, includeChildren, focus) => calls.push(['suggestTagsWithAi', noteId, includeChildren, focus]),
    };
    // Which tags, as the bulk card asks (the maintainer, 2026-12-07); with children, the same three
    // for the note and its children after a separator, in the one submenu.
    const items = buildContextMenuItems(buildNoteContext({ canAddDiagram: true, canSuggestTagsWithAi: true, hasChildren: true }), handlers);
    const ids = items.map((item) => item.id);
    assert.equal(ids.indexOf('suggest-tags-with-ai'), ids.indexOf('add-excalidraw-diagram') + 1);
    const suggest = items.find((item) => item.id === 'suggest-tags-with-ai');
    assert.equal(suggest.label, 'Suggest Tags with AI');
    assert.equal(suggest.icon, 'robot');
    assert.equal(isContextMenuIconSupported('robot'), true);
    assert.deepEqual(suggest.submenu.map((entry) => entry.label), [
        'Existing Tags Only', 'New Tags Only', 'Existing and New Tags',
        'Existing Tags Only, with Children', 'New Tags Only, with Children', 'Existing and New Tags, with Children',
    ]);
    assert.deepEqual(suggest.submenu.map((entry) => entry.separated === true), [false, false, false, true, false, false]);
    for (const choice of suggest.submenu) choice.onSelect();
    assert.deepEqual(calls, [
        ['suggestTagsWithAi', 'note-123', false, 'existing'], ['suggestTagsWithAi', 'note-123', false, 'new'],
        ['suggestTagsWithAi', 'note-123', false, 'both'], ['suggestTagsWithAi', 'note-123', true, 'existing'],
        ['suggestTagsWithAi', 'note-123', true, 'new'], ['suggestTagsWithAi', 'note-123', true, 'both'],
    ]);

    // Without children: the three for this note.
    const alone = buildContextMenuItems(buildNoteContext({ canSuggestTagsWithAi: true, hasChildren: false }), handlers)
        .find((item) => item.id === 'suggest-tags-with-ai');
    assert.deepEqual(alone.submenu.map((entry) => entry.id), ['suggest-existing-tags', 'suggest-new-tags', 'suggest-existing-and-new-tags']);
    alone.submenu[1].onSelect();
    assert.deepEqual(calls.at(-1), ['suggestTagsWithAi', 'note-123', false, 'new']);

    // The tag bar's menu offers the same.
    const tagBar = buildContextMenuItems({ kind: 'tag-bar', noteId: 'note-123', hasChildren: true }, handlers);
    assert.deepEqual(tagBar[0].submenu.map((entry) => entry.id), suggest.submenu.map((entry) => entry.id));

    for (const canSuggestTagsWithAi of [false, undefined]) {
        const without = buildContextMenuItems(buildNoteContext({ canAddDiagram: true, canSuggestTagsWithAi }), handlers);
        assert.equal(without.some((item) => item.id === 'suggest-tags-with-ai'), false);
    }
});

// Notes with files: All notes, then the kinds; the current one ticked and not offered again.
test('the Notes with Files menu ticks its kind and calls its handler', () => {
    const calls = [];
    const items = buildContextMenuItems(buildViewContext({ fileFilterKind: 'pdf' }), buildViewHandlers(calls));
    const files = items.find((item) => item.id === 'file-filter');
    assert.equal(files.icon, 'attachment');
    assert.deepEqual(files.submenu.map((item) => [item.label, item.checked, item.enabled]), [
        ['All Notes', false, true],
        ['Any File', false, true],
        ['Images', false, true],
        ['PDFs', true, true],
        ['Markdown Files', false, true],
    ]);
    assert.equal(files.submenu.find((item) => item.id === 'file-filter-any').separated, true);
    files.submenu.find((item) => item.id === 'file-filter-image').onSelect();
    files.submenu.find((item) => item.id === 'file-filter-none').onSelect();
    assert.deepEqual(calls, [['onSetFileFilter', 'image'], ['onSetFileFilter', 'none']]);
});

test('the Notes with Files menu lists the kinds it is given, in their order', () => {
    const calls = [];
    const items = buildContextMenuItems(
        buildViewContext({ fileFilterKind: '.zip', fileFilterKinds: ['.js', '.zip', 'image', 'no-extension', 'pdf', 'markdown'] }),
        buildViewHandlers(calls),
    );
    const files = items.find((item) => item.id === 'file-filter');
    assert.deepEqual(files.submenu.map((item) => [item.label, item.checked]), [
        ['All Notes', false],
        ['Any File', false],
        ['JS Files', false],
        ['ZIP Files', true],
        ['Images', false],
        ['No Extension', false],
        ['PDFs', false],
        ['Markdown Files', false],
    ]);
    files.submenu.find((item) => item.label === 'JS Files').onSelect();
    assert.deepEqual(calls, [['onSetFileFilter', '.js']]);
});

test('until the server has named the kinds, Notes with Files shows with its submenu on its way', () => {
    const waiting = buildContextMenuItems(buildViewContext({ fileFilterKinds: FILE_KINDS_ON_THEIR_WAY }), buildViewHandlers([]));
    const complete = buildContextMenuItems(buildViewContext({ fileFilterKinds: ['image'] }), buildViewHandlers([]));
    assert.equal(waiting.find((item) => item.id === 'file-filter').submenu, SUBMENU_ON_ITS_WAY);
    assert.deepEqual(waiting.map((item) => [item.id, item.label]), complete.map((item) => [item.id, item.label]), 'the same rows');
});

test('the Notes with Files menu fails loudly without its kinds', () => {
    assert.throws(
        () => buildContextMenuItems(buildViewContext({ fileFilterKinds: undefined }), buildViewHandlers([])),
        /fileFilterKinds/,
    );
});

// Date range: which date, then its range; the current ones ticked (picking them changes nothing).
test('the date range menu ticks its date and range and calls their handlers', () => {
    const calls = [];
    const items = buildContextMenuItems(
        buildViewContext({ dateRangeKind: 'last-7-days', dateRangeField: 'created' }), buildViewHandlers(calls),
    );
    const dateRange = items.find((item) => item.id === 'date-range');
    assert.equal(dateRange.icon, 'date_range');
    assert.deepEqual(dateRange.submenu.map((item) => [item.label, item.checked, item.enabled]), [
        ['Last Updated', false, true],
        ['Created', true, true],
        ['Any Date', false, true],
        ['Today', false, true],
        ['Last 7 Days', true, true],
        ['Last 30 Days', false, true],
        ['This Year', false, true],
        ['Custom Range…', false, true],
    ]);
    assert.equal(dateRange.submenu.find((item) => item.id === 'date-range-none').separated, true);
    dateRange.submenu.find((item) => item.id === 'date-range-field-updated').onSelect();
    dateRange.submenu.find((item) => item.id === 'date-range-none').onSelect();
    dateRange.submenu.find((item) => item.id === 'date-range-this-year').onSelect();
    dateRange.submenu.find((item) => item.id === 'date-range-custom').onSelect();
    assert.deepEqual(calls, [
        ['onSetDateRangeField', 'updated'],
        ['onSetDateRangePreset', 'none'],
        ['onSetDateRangePreset', 'this-year'],
        ['onOpenCustomDateRange'],
    ]);
    // A custom range stays offered: Custom Range… changes its dates.
    const custom = buildContextMenuItems(buildViewContext({ dateRangeKind: 'custom' }), buildViewHandlers([]))
        .find((item) => item.id === 'date-range').submenu.find((item) => item.id === 'date-range-custom');
    assert.equal(custom.checked, true);
    assert.equal(custom.enabled, true);
});

test('Rename File… leads a file card menu and follows Save Image or Save Diagram File', () => {
    const calls = [];
    const handlers = {
        ...buildNoteHandlers(calls),
        onCopyImage: () => {},
        onSaveImage: () => {},
        onDownloadFile: () => {},
        onZoomImage: () => {},
        onOpenImageInNewTab: () => {},
        onEditDiagram: () => {},
        onSaveDiagram: () => {},
    };
    const ids = (items) => items.map((item) => item.id);

    const card = buildContextMenuItems(buildNoteContext({ fileCardFileId: 'file-card' }), handlers);
    assert.deepEqual(
        { id: card[0].id, label: card[0].label, icon: card[0].icon, enabled: card[0].enabled },
        { id: 'rename-file', label: 'Rename File…', icon: 'rename', enabled: true },
    );
    assert.equal(isContextMenuIconSupported('rename'), true);
    card[0].onSelect();
    assert.deepEqual(ids(card).filter((id) => id === 'convert-file-to-note'), [], 'a card of any other file has no Convert to Note');

    // A text or Markdown file's card: Convert to Note follows Rename File…, and acts at once (no …).
    const converted = [];
    const toConvert = { fileId: 'file-card', place: { noteId: 'note-123', occurrenceIndex: 1 } };
    const textCard = buildContextMenuItems(
        buildNoteContext({ fileCardFileId: 'file-card', fileCardToConvert: toConvert }),
        { ...handlers, onConvertFileToNote: (which) => converted.push(which) },
    );
    assert.deepEqual(ids(textCard).slice(0, 2), ['rename-file', 'convert-file-to-note']);
    assert.deepEqual(
        { label: textCard[1].label, icon: textCard[1].icon, enabled: textCard[1].enabled },
        { label: 'Convert to Note', icon: 'outline', enabled: true },
    );
    assert.equal(isContextMenuIconSupported('outline'), true);
    textCard[1].onSelect();
    assert.deepEqual(converted, [toConvert]);

    const picture = buildContextMenuItems(buildNoteContext({
        imageContext: {
            sourceKind: 'file', fileId: 'file-picture', fileKind: 'image', hostNoteId: 'note-123',
            occurrenceIndex: 0, src: 'blob:picture', alt: 'Kyoto', filename: 'Kyoto.png',
        },
    }), handlers);
    assert.equal(ids(picture).indexOf('rename-file'), ids(picture).indexOf('save-image') + 1);
    picture.find((item) => item.id === 'rename-file').onSelect();

    const diagram = buildContextMenuItems(buildNoteContext({
        imageContext: {
            sourceKind: 'file', fileId: 'file-diagram', fileKind: 'excalidraw', hostNoteId: 'note-123',
            occurrenceIndex: 0, src: 'blob:diagram', alt: 'Diagram', filename: 'Diagram.excalidraw',
        },
        canEditDiagram: true,
    }), handlers);
    assert.equal(ids(diagram).indexOf('rename-file'), ids(diagram).indexOf('save-diagram') + 1);
    diagram.find((item) => item.id === 'rename-file').onSelect();

    assert.deepEqual(calls, [['renameFile', 'file-card'], ['renameFile', 'file-picture'], ['renameFile', 'file-diagram']]);

    // A picture pasted into the text is no file: nothing to rename.
    const inline = buildContextMenuItems(buildNoteContext({
        imageContext: {
            sourceKind: 'inline', fileId: null, hostNoteId: 'note-123', occurrenceIndex: 0,
            src: 'data:image/png;base64,AAAA', alt: 'Inline', filename: null,
        },
    }), handlers);
    assert.equal(ids(inline).includes('rename-file'), false);
    assert.equal(ids(buildContextMenuItems(buildNoteContext(), handlers)).includes('rename-file'), false);
});

// Notes with Links (the maintainer, 2026-11-21): the same filter kept to the notes other notes
// link to, the notes that link to a note, or the notes with a broken link.
test('Notes with Links lists its three kinds in the order the maintainer set', async () => {
    const { FILE_FILTER_KINDS, LINK_FILTER_CHOICES, isFileFilterKind, isLinkFilterKind } = await import(
        '../../app/static/js/modules/mode-manager/services/file-filter-kinds.js'
    );
    assert.deepEqual(LINK_FILTER_CHOICES.map(([kind, label]) => `${kind}: ${label}`), [
        'links: Containing Links', 'linked: Linked from Other Notes', 'broken-links: With Broken Links',
    ]);
    for (const [kind] of LINK_FILTER_CHOICES) {
        assert.equal(isFileFilterKind(kind) && isLinkFilterKind(kind), true, kind);
    }
    // A kind of file is no link kind: only those views are ordered by File Size.
    assert.equal(isLinkFilterKind(FILE_FILTER_KINDS.IMAGE) || isLinkFilterKind(FILE_FILTER_KINDS.NONE), false);
});
