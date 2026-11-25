import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { FakeElement, element, pressOn } from './fake_elements.mjs';
import { readAppSource, runSlice, sliceOf } from './source_slices.mjs';
import { escapeHtml } from '../../app/static/js/modules/html-escape.js';
import { tabContextActionsHtml } from '../../app/static/js/modules/mode-manager/services/tab-context-actions.js';
import { reorderTabOrderToHoveredSlot } from '../../app/static/js/modules/mode-manager/services/tab-drag-service.js';

const FAKE_MAX_TABS = 9;
const FAKE_TAB_COUNT = 2;
const MAIN_CSS_URL = new URL('../../app/static/css/main.css', import.meta.url);

test('dragging A over B moves A into the B slot', () => {
    assert.deepEqual(
        reorderTabOrderToHoveredSlot(['A', 'B', 'C'], 'A', 'B'),
        ['B', 'A', 'C'],
    );
});

test('dragging C over A after the first move moves C into the A slot', () => {
    assert.deepEqual(
        reorderTabOrderToHoveredSlot(['B', 'A', 'C'], 'C', 'A'),
        ['B', 'C', 'A'],
    );
});

test('tab drop ordering rejects unknown and same-tab targets', () => {
    assert.throws(
        () => reorderTabOrderToHoveredSlot(['A', 'B'], 'missing', 'B'),
        /missing draggedTabId/,
    );
    assert.throws(
        () => reorderTabOrderToHoveredSlot(['A', 'B'], 'A', 'missing'),
        /missing hoveredTabId/,
    );
    assert.throws(
        () => reorderTabOrderToHoveredSlot(['A', 'B'], 'A', 'A'),
        /different tabs/,
    );
});

// ---- The tab list and its drop handler, run on stand-in elements

const keyboardEvents = readAppSource('static/js/modules/mode-manager/events/keyboard-events.js');

// The rows the tab list writes for tabs A and B.
function tabListHtml() {
    let html = '';
    const list = {
        style: { setProperty() {} },
        set innerHTML(written) { html = written; },
        querySelectorAll: () => [],
    };
    const { updateSearchContextsList } = runSlice(
        sliceOf(keyboardEvents, 'export function updateSearchContextsList() {', '\n// The server records each notes.view response'),
        {
            document: { getElementById: () => list },
            ModeContext: { tabs: { A: { searchQuery: 'one' }, B: { searchQuery: 'two' } }, tabOrder: ['A', 'B'] },
            CONFIG: { TABS: { MAX_TABS: FAKE_MAX_TABS } },
            SEARCH_CONTEXT_PAGE_SEPARATOR: ' > ',
            listedSearchContextTabIds: () => ['A', 'B'],
            shownSearchContextTabId: () => 'A',
            getReferencePageLabelForContext: () => '',
            searchContextLabel: ({ search }) => search,
            buildTabFolderIconHtml: () => '',
            updateSearchContextsOverlayPlacement() {},
            updateReferenceSourceIndicator() {},
            tabContextActionsHtml, escapeHtml,
        },
        ['updateSearchContextsList'],
        {},
    );
    updateSearchContextsList();
    return html;
}

test('every tab in the list can be dragged, and none has arrows to move it', () => {
    const rows = tabListHtml().split('<div data-tab-id=').slice(1);
    assert.equal(rows.length, FAKE_TAB_COUNT);
    for (const row of rows) {
        assert.match(row, /^"[AB]" class="tab-context-item[^"]*" draggable="true">/);
        assert.doesNotMatch(row, /move-up-context|move-down-context/);
    }
});

// A drop of the dragged tab on `target`: the commands asked for, and what was done to the event.
function dropOn({ draggedTabId, target, list }) {
    const commands = [];
    const moduleState = { draggedTabId, tabDragCandidateId: draggedTabId, ignoreClickAfterTabDragUntil: null };
    const { handleTabDrop } = runSlice(
        sliceOf(keyboardEvents, 'function getTabContextItem(target) {', 'function handleTabDragClick(event) {'),
        {
            Element: FakeElement,
            document: {
                getElementById: () => list,
                querySelectorAll: () => [],
                body: { classList: { add() {}, remove() {} } },
            },
            moduleState,
            performance: { now: () => 0 },
            TAB_DRAG_CLICK_SUPPRESSION_MS: 1,
            MIN_TABS_TO_DRAG: 1,
            ModeContext: { tabOrder: ['A', 'B'], isLoading: false },
            CommandGate: {
                run: async (name, command) => {
                    commands.push(name);
                    await command();
                },
            },
            moveTabContext: async (tabId, hoveredTabId) => { commands.push(`move ${tabId} to ${hoveredTabId}`); },
        },
        ['handleTabDrop'],
        {},
    );
    const drop = pressOn(target);
    handleTabDrop(drop);
    return { commands, done: drop.done, moduleState };
}

function tabList() {
    const list = element('div#search-contexts-list', null, {});
    const rowOf = (tabId) => element('div.tab-context-item', list, { 'data-tab-id': tabId });
    return { list, rowA: rowOf('A'), rowB: rowOf('B') };
}

test('dropping tab A on tab B\'s row moves it there, as one command', async () => {
    const { list, rowB } = tabList();
    const { commands, done, moduleState } = dropOn({ draggedTabId: 'A', target: element('span', rowB, {}), list });
    await Promise.resolve();
    assert.deepEqual(commands, ['tab.drag_reorder', 'move A to B']);
    assert.deepEqual(done, ['preventDefault', 'stopPropagation']);
    assert.equal(moduleState.draggedTabId, null);
});

test('dropping a tab on its own row, or outside the list, moves nothing and ends the drag', () => {
    const { list, rowA } = tabList();
    for (const target of [rowA, element('div', null, {})]) {
        const { commands, moduleState } = dropOn({ draggedTabId: 'A', target, list });
        assert.deepEqual(commands, []);
        assert.equal(moduleState.draggedTabId, null);
    }
});

test('a drop with no tab being dragged is left alone', () => {
    const { list, rowB } = tabList();
    const { commands, done } = dropOn({ draggedTabId: null, target: rowB, list });
    assert.deepEqual(commands, []);
    assert.deepEqual(done, []);
});

test('a tab row shows no grab cursor on hover, and a grabbing one while a tab is dragged', async () => {
    const cssSource = await readFile(MAIN_CSS_URL, 'utf8');
    assert.doesNotMatch(cssSource, /\.tab-context-item\s*\{[^}]*cursor:\s*grab;/s);
    assert.match(cssSource, /body\.tab-drag-active[\s\S]*cursor:\s*grabbing\s*!important;/);
});
