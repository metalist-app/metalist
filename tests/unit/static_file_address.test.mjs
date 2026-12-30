import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { staticFileAddress } from '../../app/static/js/modules/static-file-address.js';

// Beside the page's own scripts, so under their version: kept by the browser until it changes.
for (const path of [
    'note-html-policy.json',
    'config/command_palette_tags.json',
    'config/agent-menu-actions.json',
    'config/problem-report-spec.json',
]) {
    test(`${path} is addressed beside the page's scripts`, async () => {
        const address = staticFileAddress(path);
        assert.equal(address, new URL(`../../app/static/${path}`, import.meta.url).href);
        await access(fileURLToPath(address));
    });
}

test('an address outside the version is refused', () => {
    assert.throws(() => staticFileAddress('/static/config/x.json'), /requires a path within app\/static/);
    assert.throws(() => staticFileAddress(''), /requires a path within app\/static/);
});
