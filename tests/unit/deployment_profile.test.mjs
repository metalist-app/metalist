// Where the server runs, as the page says (docs/ready-to-build/deployment-profiles.md §2).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    DEPLOYMENTS,
    hasFolderBackups,
    hasNativeFolderDialog,
    hasServersOwnControls,
    canRemovePassword,
    setsFirstPasswordAtSignIn,
    hasStorageLimits,
    pageDeployment,
    serverBackupReminderDefault,
} from '../../app/static/js/modules/deployment-profile.js';

function withPage(dataset, check) {
    const saved = globalThis.document;
    globalThis.document = { getElementById: (id) => (id === 'deployment-profile' ? { dataset } : null) };
    try {
        check();
    } finally {
        globalThis.document = saved;
    }
}

test('the page names the profile and the Backup Reminder default the server chose', () => {
    withPage({ deployment: 'hosted', backupReminderDefault: 'off' }, () => {
        assert.equal(pageDeployment(), DEPLOYMENTS.HOSTED);
        assert.equal(serverBackupReminderDefault(), 'off');
    });
    withPage({ deployment: 'personal', backupReminderDefault: 'weekly' }, () => {
        assert.equal(pageDeployment(), DEPLOYMENTS.PERSONAL);
        assert.equal(serverBackupReminderDefault(), 'weekly');
    });
});

test('an unknown profile or default on the page fails loudly', () => {
    withPage({ deployment: 'cloud', backupReminderDefault: 'weekly' }, () => {
        assert.throws(() => pageDeployment(), /Unknown deployment profile on the page: cloud/);
    });
    withPage({ deployment: 'personal', backupReminderDefault: 'sometimes' }, () => {
        assert.throws(() => serverBackupReminderDefault(), /Unknown Backup Reminder default/);
    });
});

test('only the person\'s own computer opens a folder dialog; only the hosted service has no folder backups', () => {
    assert.equal(hasNativeFolderDialog(DEPLOYMENTS.PERSONAL), true);
    assert.equal(hasNativeFolderDialog(DEPLOYMENTS.SELF_HOSTED), false);
    assert.equal(hasNativeFolderDialog(DEPLOYMENTS.HOSTED), false);
    assert.equal(hasFolderBackups(DEPLOYMENTS.PERSONAL), true);
    assert.equal(hasFolderBackups(DEPLOYMENTS.SELF_HOSTED), true);
    assert.equal(hasFolderBackups(DEPLOYMENTS.HOSTED), false);
});

test('only the hosted service opens a vault without a password on the form that creates one', () => {
    assert.equal(setsFirstPasswordAtSignIn(DEPLOYMENTS.PERSONAL), false);
    assert.equal(setsFirstPasswordAtSignIn(DEPLOYMENTS.SELF_HOSTED), false);
    assert.equal(setsFirstPasswordAtSignIn(DEPLOYMENTS.HOSTED), true);
});

test('only a vault on the hosted service has storage limits', () => {
    assert.equal(hasStorageLimits(DEPLOYMENTS.PERSONAL), false);
    assert.equal(hasStorageLimits(DEPLOYMENTS.SELF_HOSTED), false);
    assert.equal(hasStorageLimits(DEPLOYMENTS.HOSTED), true);
});

test('a vault on the hosted service keeps its password', () => {
    assert.equal(canRemovePassword(DEPLOYMENTS.PERSONAL), true);
    assert.equal(canRemovePassword(DEPLOYMENTS.SELF_HOSTED), true);
    assert.equal(canRemovePassword(DEPLOYMENTS.HOSTED), false);
});

test('the server is the operator\'s on the hosted service: no vault ports or memory view there', () => {
    assert.equal(hasServersOwnControls(DEPLOYMENTS.PERSONAL), true);
    assert.equal(hasServersOwnControls(DEPLOYMENTS.SELF_HOSTED), true);
    assert.equal(hasServersOwnControls(DEPLOYMENTS.HOSTED), false);
});
