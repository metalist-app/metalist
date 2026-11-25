import assert from 'node:assert/strict';
import test from 'node:test';

import { element } from './fake_elements.mjs';
import { readAppSource, runSlice, sliceOf } from './source_slices.mjs';
import {
    MENU, MENU_TARGET, decideContextMenu,
} from '../../app/static/js/modules/mode-manager/services/context-menu-policy-service.js';

// Functions of context-menu-events.js and the command palette run with stand-ins for what they
// use: where a right-click is read as being, and what opening a dialog does first.
const contextMenuEvents = readAppSource('static/js/modules/mode-manager/events/context-menu-events.js');

// The menu a right-click on `target` opens, as the page reads it.
function menuAt(target) {
    const { readContextMenuTarget } = runSlice(
        sliceOf(contextMenuEvents, 'const NO_CONTEXT_MENU_FACTS', 'const TAG_FINDER_BY_TEXT_BOX'),
        {
            MENU_TARGET,
            ModeContext: { isLoading: false },
            resolveEventElement: (eventTarget) => eventTarget,
        },
        ['readContextMenuTarget'],
        {},
    );
    return decideContextMenu(readContextMenuTarget({ target }).facts);
}

test('a right-click inside a full-screen note opens no menu of the list\'s', () => {
    const overlay = element('div.note-fullscreen-overlay', null, {});
    const note = element('div.note', overlay, { 'data-note-id': 'n1' });
    assert.equal(menuAt(element('div.note-content', note, {})), MENU.NONE);
});

test('a right-click in the AI chat is left to the chat', () => {
    const panel = element('div#ai-chat-panel', null, {});
    assert.equal(menuAt(element('p', panel, {})), MENU.NONE);
    const answer = element('div.ai-chat-message-assistant', null, { 'data-message-id': 'm1' });
    assert.equal(menuAt(element('a', answer, {})), MENU.NONE);
});

test('a right-click in the folder tree opens the tree\'s menu', () => {
    const tree = element('div#virtual-folders', null, {});
    assert.equal(menuAt(element('span', tree, {})), MENU.FOLDER_TREE);
});

// ---- Opening the ontology from a tag's menu

function ontologyOpener({ isEditing, gateAnswers }) {
    const calls = [];
    const note = (what) => async () => { calls.push(what); };
    const { openOntologyModalWithFocus } = runSlice(
        sliceOf(contextMenuEvents, 'async function openOntologyModalWithFocus(tag) {', '\nfunction showTagContextMenu('),
        {
            ModeContext: { isLoading: false, modalStack: [], isSearching: false, isEditing },
            CommandGate: {
                run: async (name, command) => {
                    calls.push(`command ${name}`);
                    if (gateAnswers === null) {
                        return null;
                    }
                    await command();
                    return gateAnswers;
                },
            },
            actionDeselectNote: note('actionDeselectNote'),
            actionSaveAndExitEditingWithoutRefreshing: note('actionSaveAndExitEditingWithoutRefreshing'),
            actionExitSearchMode: () => { calls.push('actionExitSearchMode'); },
            ontologyModal: {
                isOpen: false,
                suppressSearchFocusOnce() {},
                suppressSearchResultsOnce() {},
                open: () => { calls.push('open'); },
                setFocusTag: async (tag) => { calls.push(`setFocusTag ${tag}`); },
            },
        },
        ['openOntologyModalWithFocus'],
        {},
    );
    return { calls, openOntologyModalWithFocus };
}

test('a tag\'s menu saves, leaves and redraws the edited note before the ontology opens', async () => {
    const h = ontologyOpener({ isEditing: true, gateAnswers: undefined });
    await h.openOntologyModalWithFocus('jogging');
    assert.deepEqual(h.calls, [
        'command contextMenu.ontology.exit_editing', 'actionDeselectNote', 'open', 'setFocusTag jogging',
    ]);
});

test('the ontology does not open over a note whose editing could not be left', async () => {
    const h = ontologyOpener({ isEditing: true, gateAnswers: null });
    await h.openOntologyModalWithFocus('jogging');
    assert.deepEqual(h.calls, ['command contextMenu.ontology.exit_editing']);
});

test('with nothing edited the ontology opens at once', async () => {
    const h = ontologyOpener({ isEditing: false, gateAnswers: undefined });
    await h.openOntologyModalWithFocus('jogging');
    assert.deepEqual(h.calls, ['open', 'setFocusTag jogging']);
});

// ---- The command palette, before any of its dialogs opens

function paletteWith({ isEditing, isSearching, isPaletteOpen, gateAnswers }) {
    const calls = [];
    const note = (what) => async () => { calls.push(what); };
    const method = sliceOf(
        readAppSource('static/js/modules/command-palette/command-palette-controller.js'),
        '    async _prepareForModalOpen(commandName) {',
        '\n    async _handleOpenRemindersRequest(',
    );
    const { palette } = runSlice(`const palette = {\n${method}\n};`, {
        ModeContext: { isEditing, isSearching, setSearching: (value) => { calls.push(`setSearching ${value}`); } },
        CommandGate: {
            run: async (name, command) => {
                calls.push(`command ${name}`);
                if (gateAnswers === null) {
                    return null;
                }
                await command();
                return gateAnswers;
            },
        },
        actionDeselectNote: note('actionDeselectNote'),
        actionSaveAndExitEditingWithoutRefreshing: note('actionSaveAndExitEditingWithoutRefreshing'),
    }, ['palette'], {});
    palette.isOpen = () => isPaletteOpen;
    palette.close = () => { calls.push('close'); };
    return { calls, palette };
}

test('a palette dialog saves, leaves and redraws the edited note first', async () => {
    const h = paletteWith({ isEditing: true, isSearching: true, isPaletteOpen: true, gateAnswers: undefined });
    assert.equal(await h.palette._prepareForModalOpen('reminders'), true);
    assert.deepEqual(h.calls, ['command reminders.exitEditing', 'actionDeselectNote', 'setSearching false', 'close']);
});

test('a palette dialog does not open when the edited note could not be left', async () => {
    const h = paletteWith({ isEditing: true, isSearching: true, isPaletteOpen: true, gateAnswers: null });
    assert.equal(await h.palette._prepareForModalOpen('reminders'), false);
    assert.deepEqual(h.calls, ['command reminders.exitEditing']);
});

test('with nothing edited a palette dialog opens at once', async () => {
    const h = paletteWith({ isEditing: false, isSearching: false, isPaletteOpen: false, gateAnswers: undefined });
    assert.equal(await h.palette._prepareForModalOpen('reminders'), true);
    assert.deepEqual(h.calls, []);
});
