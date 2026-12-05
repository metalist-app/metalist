import assert from 'node:assert/strict';
import test from 'node:test';

const originalSessionStorage = globalThis.sessionStorage;
globalThis.sessionStorage = {
    getItem() {
        return null;
    },
    setItem() {},
};

const { formatBackupSize, lostFilesNotice } = await import('../../app/static/js/modules/modals/backup-result-modal.js');

if (typeof originalSessionStorage === 'undefined') {
    delete globalThis.sessionStorage;
} else {
    globalThis.sessionStorage = originalSessionStorage;
}

test('formatBackupSize formats bytes across common archive sizes', () => {
    assert.equal(formatBackupSize(512), '512 B');
    assert.equal(formatBackupSize(1536), '1.5 KB');
    assert.equal(formatBackupSize(3 * 1024 * 1024), '3.0 MB');
});

test('formatBackupSize rejects negative sizes', () => {
    assert.throws(
        () => formatBackupSize(-1),
        /sizeBytes must be a non-negative integer/,
    );
});

test('a vault that lost files is named with how many its backup lacks', () => {
    assert.equal(lostFilesNotice('dana', 1), 'dana is missing 1 file. This backup was made without it.');
    assert.equal(lostFilesNotice('dana', 3), 'dana is missing 3 files. This backup was made without them.');
    assert.throws(() => lostFilesNotice('dana', 0), /a count of at least one/);
});
