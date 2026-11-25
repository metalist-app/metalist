import assert from 'node:assert/strict';
import test from 'node:test';

import { FakeElement, element } from './fake_elements.mjs';
import { readAppSource, runSlice, sliceOf } from './source_slices.mjs';

// A view indicator pill (Untagged notes, sorted notes, Reference source) is
// dismissed with its × while a note may be edited. Pressing the mouse on it
// must not end the edit first: that counts as the press's action and the click
// that dismisses the view is then ignored, so the × needs a second click
// (reported on Windows Chrome for Untagged notes). Every pill is therefore a
// place where a press does not end editing.
const template = readAppSource('templates/index.html');

function viewIndicatorIds() {
    const start = template.indexOf('class="search-input-chips"');
    assert.notEqual(start, -1, 'search input chips container missing');
    const section = template.slice(start, template.indexOf('id="reference-source-indicator"', start));
    return [...section.matchAll(/<div id="([a-z-]+-indicator)" class="[a-z- ]*indicator[a-z- ]*"/g)].map((match) => match[1]);
}

// isMouseDownOutsideEditExclusion itself, run on stand-in elements.
function pressKeepsEditing(target) {
    const { isMouseDownOutsideEditExclusion } = runSlice(
        sliceOf(
            readAppSource('static/js/modules/mode-manager/events/mouse-events.js'),
            'function isMouseDownOutsideEditExclusion(',
            'function handleSearchFieldMouseDown(',
        ),
        {
            Element: FakeElement,
            isContextMenuInteractionTarget: () => false,
            EMBED_COLLAPSE_TOGGLE_SELECTOR: '.stand-in-embed-toggle',
            COLLAPSED_CHILDREN_INDICATOR_SELECTOR: '.stand-in-children-dots',
            CREDENTIAL_VALUE_SELECTOR: '.stand-in-credential',
            VALUE_BUTTONS_SELECTOR: '.stand-in-value-buttons',
            EMAIL_VALUE_SELECTOR: '.stand-in-email',
            COPYABLE_SELECTOR: '.stand-in-copyable',
            SHELL_SELECTOR: '.stand-in-shell',
            SHELL_CLOSE_SELECTOR: '.stand-in-shell-close',
        },
        ['isMouseDownOutsideEditExclusion'],
        {},
    );
    return isMouseDownOutsideEditExclusion(target);
}

test('every view indicator pill is pressed without ending the edit', () => {
    const ids = viewIndicatorIds();
    assert.deepEqual(ids, [
        'untagged-view-indicator', 'date-range-indicator', 'file-filter-indicator', 'root-sort-indicator',
    ]);
    // A reference view's chip, centered in the search bar.
    assert.match(template, /<div id="reference-source-indicator" class="reference-view-chip"/);
    for (const id of [...ids, 'reference-source-indicator']) {
        const pill = element(`div#${id}`, null, {});
        assert.equal(pressKeepsEditing(pill), true, `a press on #${id} must not end editing`);
        // Its ×, or its label: anything inside the pill.
        assert.equal(pressKeepsEditing(element('button', pill, {})), true, `a press inside #${id} must not end editing`);
    }
});

test('a press on an AI answer\'s "open all references" does not end the edit', () => {
    assert.equal(pressKeepsEditing(element('a.ai-chat-open-all-references', null, {})), true);
});

test('a press on the page beside the notes does end the edit', () => {
    const page = element('div#notes-container', null, {});
    assert.equal(pressKeepsEditing(element('div.somewhere-else', page, {})), false);
});
