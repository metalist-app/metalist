import assert from 'node:assert/strict';
import test from 'node:test';

import {
    OWN_COPY_COMMAND_LABEL,
    OWN_COPY_REMINDER_ACTION,
    OWN_COPY_REMINDER_LABEL,
    OWN_COPY_REMINDER_TOOLTIP,
    ownCopyDescription,
    ownCopyDownloadAddress,
    ownCopyReminderMessage,
    readOwnCopyOffer,
} from '../../app/static/js/modules/own-copy.js';
import { isBackupReminderDue } from '../../app/static/js/modules/backup-reminder-schedule.js';

// A hosted vault's own copy (docs/future-plans/hosted-own-copy.md): the words are the hosted
// service's, which keeps the vault's snapshots itself and never says "backed up".

const NOW = new Date('2026-12-03T12:00:00.000Z');
const HOSTED_WORDS = [OWN_COPY_COMMAND_LABEL, OWN_COPY_REMINDER_LABEL, OWN_COPY_REMINDER_TOOLTIP, OWN_COPY_REMINDER_ACTION];

test('the command and the reminder are named as agreed', () => {
    assert.equal(OWN_COPY_COMMAND_LABEL, 'Download Your Own Copy…');
    assert.equal(OWN_COPY_REMINDER_LABEL, 'Remind Me to Keep My Own Copy');
    assert.equal(OWN_COPY_REMINDER_ACTION, 'Download a copy');
    assert.match(OWN_COPY_REMINDER_TOOLTIP, /^We already keep hourly snapshots of this vault\./);
    assert.match(OWN_COPY_REMINDER_TOOLTIP, /opens with your password/);
});

test('the reminder says when the copy was last downloaded, or that there is none', () => {
    assert.equal(ownCopyReminderMessage({ newestBackupAt: null, now: NOW }), "You haven't downloaded your own copy of this vault yet.");
    assert.equal(
        ownCopyReminderMessage({ newestBackupAt: new Date('2026-11-23T12:00:00.000Z'), now: NOW }),
        'You last downloaded your own copy of this vault 10 days ago.',
    );
    assert.equal(
        ownCopyReminderMessage({ newestBackupAt: new Date('2026-12-02T11:00:00.000Z'), now: NOW }),
        'You last downloaded your own copy of this vault 1 day ago.',
    );
    assert.equal(
        ownCopyReminderMessage({ newestBackupAt: new Date('2026-12-03T09:00:00.000Z'), now: NOW }),
        'You last downloaded your own copy of this vault today.',
    );
    assert.throws(() => ownCopyReminderMessage({ newestBackupAt: null, now: 'noon' }), /now must be a valid Date/);
});

test('hosted wording never says the vault is backed up or lacks a backup', () => {
    const messages = [
        ownCopyReminderMessage({ newestBackupAt: null, now: NOW }),
        ownCopyReminderMessage({ newestBackupAt: new Date('2026-11-01T12:00:00.000Z'), now: NOW }),
        ownCopyDescription(5_000_000_000),
    ];
    for (const text of [...HOSTED_WORDS, ...messages]) {
        assert.doesNotMatch(text, /back ?up|backed/i, text);
    }
});

test('the reminder is due by the last download, as the Backup Reminder is by the last backup', () => {
    const lastWeek = new Date('2026-11-25T12:00:00.000Z');
    assert.equal(isBackupReminderDue({ frequency: 'off', newestBackupAt: null, hiddenUntil: null, now: NOW }), false);
    assert.equal(isBackupReminderDue({ frequency: 'weekly', newestBackupAt: null, hiddenUntil: null, now: NOW }), true);
    assert.equal(isBackupReminderDue({ frequency: 'weekly', newestBackupAt: lastWeek, hiddenUntil: null, now: NOW }), true);
    assert.equal(isBackupReminderDue({ frequency: 'monthly', newestBackupAt: lastWeek, hiddenUntil: null, now: NOW }), false);
    // A download just started counts from now (backup-reminder-service.js, ownCopyDownloadStarted).
    assert.equal(isBackupReminderDue({ frequency: 'daily', newestBackupAt: NOW, hiddenUntil: null, now: NOW }), false);
});

test('the dialog says the size before the download starts, and what opens the copy', () => {
    assert.equal(
        ownCopyDescription(3_435_973_837),
        'About 3.2 GB: every note and file, encrypted. It opens only with your password.',
    );
    assert.equal(ownCopyDescription(163_840), 'About 160.0 KB: every note and file, encrypted. It opens only with your password.');
});

test('the answer before a download holds a size and a ticket, or fails loudly', () => {
    assert.deepEqual(readOwnCopyOffer({ size_bytes: 12, ticket: 'abc' }), { sizeBytes: 12, ticket: 'abc' });
    assert.throws(() => readOwnCopyOffer(null), /missing size_bytes/);
    assert.throws(() => readOwnCopyOffer({ size_bytes: -1, ticket: 'abc' }), /missing size_bytes/);
    assert.throws(() => readOwnCopyOffer({ size_bytes: 12, ticket: '' }), /missing ticket/);
});

test("the download's link carries its ticket", () => {
    assert.equal(ownCopyDownloadAddress('/api2/own-copy/download', 'a_b-c'), '/api2/own-copy/download?ticket=a_b-c');
    assert.equal(ownCopyDownloadAddress('/api2/own-copy/download', 'a b&c'), '/api2/own-copy/download?ticket=a%20b%26c');
    assert.throws(() => ownCopyDownloadAddress('/api2/own-copy/download', ''), /requires the download path and a ticket/);
});
