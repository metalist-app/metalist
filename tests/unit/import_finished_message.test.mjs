import assert from 'node:assert/strict';
import test from 'node:test';

import { importFinishedMessage } from '../../app/static/js/modules/wizard/import-finished-message.js';


test('an import says how many notes came in and the folder they went into', () => {
    assert.equal(importFinishedMessage(340, 'My-Vault/', 0), 'Imported 340 notes into My-Vault/.');
    assert.equal(importFinishedMessage(1, 'My-Vault/', 0), 'Imported 1 note into My-Vault/.');
});


test('an import with no folder of its own says only how many notes came in', () => {
    assert.equal(importFinishedMessage(340, '', 0), 'Imported 340 notes.');
    assert.equal(importFinishedMessage(1, '', 0), 'Imported 1 note.');
});

// Reported 2026-11-27: a second bookmarks import added every bookmark again without a word.
// Bookmarks left out because they were already there are said.
test('bookmarks already there are named in the message', () => {
    assert.equal(importFinishedMessage(4, 'Bookmarks/', 312), 'Imported 4 notes into Bookmarks/; 312 bookmarks were already there.');
    assert.equal(importFinishedMessage(1, '', 1), 'Imported 1 note; 1 bookmark was already there.');
    assert.throws(() => importFinishedMessage(4, 'Bookmarks/'));
});
