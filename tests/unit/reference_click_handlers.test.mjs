import assert from 'node:assert/strict';
import test from 'node:test';

import { element, pressOn } from './fake_elements.mjs';
import { readAppSource, runSlice, sliceOf } from './source_slices.mjs';
import {
    VIEW_CHIP_CLICK, VIEW_CHIP_PART, decideViewChipClick,
} from '../../app/static/js/modules/mode-manager/services/control-click-policy-service.js';
import {
    REFERENCE_CLICK, REFERENCE_LINK, decideReferenceClick,
} from '../../app/static/js/modules/mode-manager/services/reference-click-policy-service.js';

// The handlers in mouse-events.js for clicks on a reference view's chip, on a reference link,
// and on an AI answer's "open all references", run on stand-in elements: which navigation each
// click starts, as which command.
const mouseEvents = readAppSource('static/js/modules/mode-manager/events/mouse-events.js');

function handlersWith({ isEditing, isConnected }) {
    const calls = [];
    const finished = [];
    const note = (what) => async (...details) => { calls.push([what, ...details].join(' ')); };
    const code = [
        sliceOf(mouseEvents, 'function handleAiChatOpenAllReferencesClick(', 'function decideViewLink('),
        sliceOf(mouseEvents, 'function handleReferenceLinkClick(', '// The picture a gallery tile shows'),
        sliceOf(mouseEvents, 'function handleReferenceSourceIndicatorClick(', 'function isLockedOrHiddenBySearch('),
    ].join('\n');
    const handlers = runSlice(code, {
        ModeContext: { isEditing, isConnected },
        Logger: { logNoop: (message) => { calls.push(`noop: ${message}`); } },
        CommandGate: {
            run: (name, command) => {
                calls.push(`command ${name}`);
                finished.push(command());
            },
        },
        VIEW_CHIP_CLICK, VIEW_CHIP_PART, decideViewChipClick,
        REFERENCE_CLICK, REFERENCE_LINK, decideReferenceClick,
        leaveEditing: note('leaveEditing'),
        navigateToReferenceOrigin: note('navigateToReferenceOrigin'),
        navigateBackFromReferenceContext: note('navigateBackFromReferenceContext'),
        navigateForwardReference: note('navigateForwardReference'),
        openReferenceQueryInNewTab: note('openReferenceQueryInNewTab'),
        openReferenceInNewTab: note('openReferenceInNewTab'),
        showLinkedText: note('showLinkedText'),
    }, [
        'handleAiChatOpenAllReferencesClick', 'handleReferenceLinkClick', 'handleReferenceSourceIndicatorClick',
    ], {});
    return { ...handlers, calls, settled: () => Promise.all(finished) };
}

const VIEWING = { isEditing: false, isConnected: true };

function chip() {
    return element('div#reference-source-indicator.reference-view-chip', null, {});
}

const CHIP_CASES = [
    ['⏮ goes back to the search', '#reference-source-indicator-clear',
        ['command mouse.reference_source_close', 'navigateToReferenceOrigin']],
    ['◀ goes back a page', '#reference-view-chip-back',
        ['command mouse.reference_view_back', 'navigateBackFromReferenceContext']],
    ['▶ goes forward a page', '#reference-view-chip-forward',
        ['command mouse.reference_view_forward', 'navigateForwardReference']],
];

for (const [what, buttonSelector, expected] of CHIP_CASES) {
    test(`reference chip: ${what}`, async () => {
        const h = handlersWith(VIEWING);
        const press = pressOn(element(`button${buttonSelector}`, chip(), {}));
        assert.equal(h.handleReferenceSourceIndicatorClick(press), true);
        await h.settled();
        assert.deepEqual(h.calls, expected);
        assert.deepEqual(press.done, ['preventDefault', 'stopPropagation']);
    });
}

test('reference chip: a click on the chip itself is taken and goes nowhere', async () => {
    const h = handlersWith(VIEWING);
    const press = pressOn(element('span.reference-view-chip-label', chip(), {}));
    assert.equal(h.handleReferenceSourceIndicatorClick(press), true);
    await h.settled();
    assert.deepEqual(h.calls, []);
    assert.deepEqual(press.done, ['preventDefault', 'stopPropagation']);
});

test('reference chip: an arrow with nowhere to go does nothing', async () => {
    const h = handlersWith(VIEWING);
    const press = pressOn(element('button#reference-view-chip-forward.is-unavailable', chip(), {}));
    assert.equal(h.handleReferenceSourceIndicatorClick(press), true);
    await h.settled();
    assert.deepEqual(h.calls, []);
});

test('reference chip: a click elsewhere is not the chip\'s', () => {
    const h = handlersWith(VIEWING);
    const press = pressOn(element('div.note-content', null, {}));
    assert.equal(h.handleReferenceSourceIndicatorClick(press), false);
    assert.deepEqual(press.done, []);
});

test('an AI answer\'s "open all references" opens them as one labeled view', async () => {
    const h = handlersWith(VIEWING);
    const link = element('a.ai-chat-open-all-references', null, { 'data-ref-query': 'id:a or id:b' });
    assert.equal(h.handleAiChatOpenAllReferencesClick(pressOn(link)), true);
    await h.settled();
    assert.deepEqual(h.calls, [
        'command mouse.open_reference_collection_in_new_tab',
        'leaveEditing false',
        'openReferenceQueryInNewTab id:a or id:b references',
    ]);
});

test('an AI reference link opens its exact evidence query, not the note it shows', async () => {
    const h = handlersWith(VIEWING);
    const evidence = element('span', null, { 'data-ref-query': 'id:a "the evidence"' });
    const block = element('span.note-reference-block', evidence, { 'data-ref-note-id': 'root-note' });
    const link = element('a.note-reference-link', block, {});
    assert.equal(h.handleReferenceLinkClick(pressOn(link)), true);
    await h.settled();
    assert.deepEqual(h.calls, [
        'command mouse.open_ai_reference_in_new_tab',
        'leaveEditing false',
        'openReferenceQueryInNewTab id:a "the evidence" reference',
    ]);
});

test('an ordinary note reference opens its note', async () => {
    const h = handlersWith(VIEWING);
    const block = element('span.note-reference-block', null, { 'data-ref-note-id': 'note-7' });
    const link = element('a.note-reference-link', block, {});
    assert.equal(h.handleReferenceLinkClick(pressOn(link)), true);
    await h.settled();
    assert.deepEqual(h.calls, [
        'command mouse.open_reference_in_new_tab',
        'leaveEditing false',
        'openReferenceInNewTab note-7',
    ]);
});

test('a reference to a place in a note opens the note and shows those words', async () => {
    const h = handlersWith(VIEWING);
    const block = element('span.note-reference-block', null, { 'data-ref-note-id': 'note-7', 'data-ref-section': 'the words' });
    const link = element('a.note-reference-link', block, {});
    assert.equal(h.handleReferenceLinkClick(pressOn(link)), true);
    await h.settled();
    assert.deepEqual(h.calls.slice(-2), ['openReferenceInNewTab note-7', 'showLinkedText the words']);
});
