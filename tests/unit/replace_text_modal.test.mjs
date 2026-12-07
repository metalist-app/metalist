import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeSessionIdentity } from '../../app/static/js/modules/session-auth.js';

const storage = new Map([['metalist_tab_id', 'replace-test-tab']]);
globalThis.sessionStorage = {
    getItem: key => storage.has(key) ? storage.get(key) : null,
    setItem: (key, value) => storage.set(key, value),
};
initializeSessionIdentity();
// Its imports (the login) set globals on the page.
globalThis.window = {};
const { ReplaceTextModal, replaceTextButtonLabel } = await import('../../app/static/js/modules/modals/replace-text-modal.js');

// Replace Text (Global)… (docs/ui/command-palette.md) opens again and again from the same
// find bar text, or with none: opening once crashed the second time ("Redundant state change").
test('the dialog opens again with the same starting text', async () => {
    const modal = new ReplaceTextModal();
    modal.open = () => {};
    for (const findText of ['', '', 'cappucino', 'cappucino', '']) {
        const choice = modal.openForView(findText);
        modal.onClose();
        assert.equal(await choice, null);
    }
});

test('the button says how many replacements in how many notes, before it is pressed', () => {
    assert.equal(replaceTextButtonLabel(-1, -1), 'Replace');
    assert.equal(replaceTextButtonLabel(0, 0), 'No Matches');
    assert.equal(replaceTextButtonLabel(1, 1), 'Replace 1 in 1 Note');
    assert.equal(replaceTextButtonLabel(1, 3), 'Replace 3 in 1 Note');
    assert.equal(replaceTextButtonLabel(9, 14), 'Replace 14 in 9 Notes');
});
