// What a hosted vault holds against its limits, as the page words it, and when it warns
// (docs/ready-to-build/deployment-profiles.md §4).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    markReached, readMarksShown, readStorageUse, storageLines, warningsDue, writeMarksShown,
} from '../../app/static/js/modules/storage/storage-use.js';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const use = (noteCount, fileBytes) => ({ noteCount, noteLimit: 50000, fileBytes, fileBytesLimit: 5 * GIB });

test('the server\'s answer is checked before it is shown', () => {
    assert.deepEqual(readStorageUse({ noteCount: 1240, noteLimit: 50000, fileBytes: 0, fileBytesLimit: 5 * GIB }), use(1240, 0));
    for (const wrong of [null, {}, { ...use(1, 1), noteCount: -1 }, { ...use(1, 1), fileBytes: 1.5 }, { ...use(1, 1), noteLimit: 0 }]) {
        assert.throws(() => readStorageUse(wrong), /storage/i, JSON.stringify(wrong));
    }
});

test('the dialog says notes as counts and files in the limit\'s unit', () => {
    assert.deepEqual(storageLines(use(1240, 800 * MIB)), { notes: '1,240 of 50,000 notes', files: '0.8 of 5.0 GB of files' });
    assert.equal(storageLines({ noteCount: 3, noteLimit: 10, fileBytes: 12 * MIB, fileBytesLimit: 500 * MIB }).files, '12.0 of 500.0 MB of files');
});

test('a mark is reached at exactly its share and not a note before', () => {
    assert.deepEqual([39999, 40000, 47499, 47500, 50000, 60000].map((count) => markReached(count, 50000)), [0, 80, 80, 95, 95, 95]);
    assert.equal(markReached(0, 50000), 0);
});

test('a warning shows once each time the vault crosses a mark', () => {
    const none = readMarksShown(null);
    assert.deepEqual(none, { notes: 0, files: 0 });
    // Under every mark: nothing to say.
    assert.deepEqual(warningsDue(none, use(1240, 0)), { cards: [], marks: { notes: 0, files: 0 } });
    // Crossing 80% of notes says so, once.
    const at80 = warningsDue(none, use(40112, 0));
    assert.deepEqual(at80.cards, [{ kind: 'notes', mark: 80, text: "80% of this vault's room for notes is used: 40,112 of 50,000 notes." }]);
    assert.deepEqual(warningsDue(at80.marks, use(41000, 0)).cards, []);
    // Then 95%, and files by themselves.
    const at95 = warningsDue(at80.marks, use(47600, 4.1 * GIB));
    assert.deepEqual(at95.cards.map((card) => [card.kind, card.mark]), [['notes', 95], ['files', 80]]);
    assert.equal(at95.cards[1].text, "80% of this vault's room for files is used: 4.1 of 5.0 GB of files.");
    // Back under a mark, then over it again: said again.
    const under = warningsDue(at95.marks, use(39000, 4.1 * GIB));
    assert.deepEqual([under.cards, under.marks], [[], { notes: 0, files: 80 }]);
    assert.deepEqual(warningsDue(under.marks, use(40000, 4.1 * GIB)).cards.map((card) => [card.kind, card.mark]), [['notes', 80]]);
    // Straight past both marks: one card, for the higher.
    assert.deepEqual(warningsDue(none, use(49000, 0)).cards.map((card) => card.mark), [95]);
});

test('the marks said are remembered as text and read back', () => {
    assert.equal(writeMarksShown({ notes: 95, files: 80 }), 'notes:95,files:80');
    assert.deepEqual(readMarksShown('notes:95,files:80'), { notes: 95, files: 80 });
    assert.deepEqual(readMarksShown(''), { notes: 0, files: 0 });
    assert.throws(() => readMarksShown('95'), /storage marks/);
});
