// A folder chosen in the browser's own folder chooser, read as a dropped folder is
// (docs/ready-to-build/deployment-profiles.md §2: a server's MetaList opens no folder dialog).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readChosenFolder } from '../../app/static/js/modules/mode-manager/services/dropped-folders.js';

function chosen(webkitRelativePath, size) {
    return { webkitRelativePath, size };
}

test('a chosen folder\'s files keep their paths inside it, as a dropped folder\'s do', () => {
    const bread = chosen('Recipes/Breads/Bread.md', 7);
    const tea = chosen('Recipes/Tea.md', 3);
    assert.deepEqual(readChosenFolder([bread, tea]), {
        name: 'Recipes',
        files: [{ path: 'Breads/Bread.md', size: 7, file: bread }, { path: 'Tea.md', size: 3, file: tea }],
    });
});

test('a name macOS gives decomposed is written composed, as the server writes it', () => {
    const cafe = chosen('Notes/Café.md', 1);
    assert.equal(readChosenFolder([cafe]).files[0].path, 'Café.md');
});

test('nothing chosen is no folder', () => {
    assert.equal(readChosenFolder([]), null);
});

test('a file without its path in the folder fails loudly', () => {
    assert.throws(() => readChosenFolder([chosen('', 1)]), /must carry their path/);
    assert.throws(() => readChosenFolder([chosen('Recipes/Tea.md', 1), chosen('Other/Bread.md', 1)]), /outside the chosen folder/);
});
