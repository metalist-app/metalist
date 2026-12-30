// The optional reminder to back up this namespace (docs/ui/controls.md, "Backup reminder"). On the
// hosted service it is the reminder to keep one's own copy: the same setting and timing, its
// clock the last download and its words the hosted ones (`wording`, own-copy.js).
// It floats in the notice stack, taking no space and never taking focus. It is checked when
// the app opens, when the tab comes back, when a dialog or the menu closes, and on the
// first click or key after a while; it never polls.

import { ApplicationState } from './application-state.js';
import { appNoticeStack } from './app-notice-stack.js';
import {
    BACKUP_REMINDER_HIDDEN_UNTIL_PREFERENCE,
    BACKUP_REMINDER_HIDE_MS,
    BACKUP_REMINDER_OFF,
    BACKUP_REMINDER_PREFERENCE,
    isBackupReminderDue,
} from './backup-reminder-schedule.js';
import { ModeContextInstance as ModeContext } from './mode-manager/mode-context.js';
import { serverBackupReminderDefault } from './deployment-profile.js';

const NOTICE_ID = 'backup-reminder-notice';
const INTERACTION_CHECK_THROTTLE_MS = 30_000;

class BackupReminderService {
    constructor() {
        this._started = false;
        this._preferences = null;
        this._fetchBackupTimes = null;
        this._openBackup = null;
        // What the card says: { message({ newestBackupAt, now }), actionLabel, dismissLabel }.
        this._wording = null;
        // This namespace's backup times (ISO text), newest first; null until fetched.
        this._backupTimes = null;
        this._lastInteractionCheckAt = 0;
        // How many backups are being made (whileBackingUp): the card is away meanwhile.
        this._backupsUnderWay = 0;
        this._handleInteraction = this._handleInteraction.bind(this);
        this._handleVisibilityChange = this._handleVisibilityChange.bind(this);
        this._handleModeChange = this._handleModeChange.bind(this);
        ApplicationState.own(this, 'BackupReminderService', new.target === BackupReminderService);
    }

    // firstTimes: what fetchBackupTimes would answer, read as the page started.
    async start({ preferences, firstTimes, fetchBackupTimes, openBackup, wording }) {
        if (this._started) {
            return;
        }
        if (!preferences || typeof preferences.getRaw !== 'function' || typeof preferences.setRaw !== 'function') {
            throw new Error('BackupReminder.start requires a preferences store');
        }
        if (typeof fetchBackupTimes !== 'function' || typeof openBackup !== 'function') {
            throw new Error('BackupReminder.start requires fetchBackupTimes and openBackup');
        }
        if (!wording || typeof wording.message !== 'function' || typeof wording.actionLabel !== 'string'
            || typeof wording.dismissLabel !== 'string') {
            throw new Error('BackupReminder.start requires wording with message, actionLabel and dismissLabel');
        }
        this._wording = Object.freeze({
            message: wording.message, actionLabel: wording.actionLabel, dismissLabel: wording.dismissLabel,
        });
        this._started = true;
        this._preferences = preferences;
        this._fetchBackupTimes = fetchBackupTimes;
        this._openBackup = openBackup;
        this._backupTimes = this._checkedTimes(firstTimes);
        document.addEventListener('pointerdown', this._handleInteraction, { capture: true });
        document.addEventListener('keydown', this._handleInteraction, { capture: true });
        document.addEventListener('visibilitychange', this._handleVisibilityChange);
        ModeContext.addListener(this._handleModeChange);
        await this.check();
    }

    // The reminder setting changed: show or hide the card at once.
    async preferencesChanged() {
        if (!this._started) {
            return;
        }
        await this.check();
    }

    // A backup was made: restart the clock from it.
    async backupMade() {
        if (!this._started) {
            return;
        }
        this._forgetBackupTimes();
        await this.check();
    }

    // Run a backup, or an own-copy download, from its first click to its last dialog: the card
    // is away the whole time, since the person is already doing what it asks (the maintainer,
    // 2026-12-18: it stayed behind Backup Settings and while the backup was made). When the
    // run ends the card is decided again, so one that was cancelled or failed brings it back.
    async whileBackingUp(run) {
        if (typeof run !== 'function') {
            throw new Error('BackupReminder.whileBackingUp requires the backup to run');
        }
        this._backupsUnderWay += 1;
        this._removeNotice();
        // However it ends; a failure of the run reaches the caller as it is.
        return run().finally(() => {
            this._backupsUnderWay -= 1;
            return this.check();
        });
    }

    // A download of the vault's own copy has started (the hosted service): the card goes, as
    // the person acted on it. Whether the copy arrived whole is the server's to say, so the
    // clock is read from it again when the tab comes back; a download that failed shows the
    // card again then.
    async ownCopyDownloadStarted() {
        if (!this._started) {
            return;
        }
        this._backupTimes = [new Date().toISOString()];
        await this.check();
    }

    async check() {
        if (!this._started || document.visibilityState !== 'visible') {
            return;
        }
        if (this._isCardAway()) {
            this._removeNotice();
            return;
        }
        // Wait for dialogs and the menu to close; closing one checks again.
        if (ModeContext.modalStack.length > 0) {
            return;
        }
        if (this._backupTimes === null) {
            const backupTimes = await this._loadBackupTimes();
            // Another check may have loaded them meanwhile.
            if (this._backupTimes === null) {
                this._backupTimes = backupTimes;
            }
        }
        const now = new Date();
        const newestBackupAt = this._backupTimes.length === 0 ? null : parseMoment(this._backupTimes[0]);
        const isDue = isBackupReminderDue({
            frequency: this._frequency(),
            newestBackupAt,
            hiddenUntil: this._hiddenUntil(),
            now,
        });
        if (!isDue) {
            this._removeNotice();
            return;
        }
        this._showNotice(this._wording.message({ newestBackupAt, now }));
    }

    // No card whatever the clock says: the reminder is Off, or a backup is being made.
    _isCardAway() {
        return [this._backupsUnderWay > 0, this._frequency() === BACKUP_REMINDER_OFF].includes(true);
    }

    _frequency() {
        const stored = this._preferences.getRaw(BACKUP_REMINDER_PREFERENCE);
        return stored === null ? serverBackupReminderDefault() : stored;  // shockharness: ignore[DEF004] reason="an unset preference means the reminder's default, which the server supplies (Off on the hosted service)"
    }

    _hiddenUntil() {
        const stored = this._preferences.getRaw(BACKUP_REMINDER_HIDDEN_UNTIL_PREFERENCE);
        return stored === null ? null : parseMoment(stored);
    }

    async _loadBackupTimes() {
        return this._checkedTimes(await this._fetchBackupTimes());
    }

    _checkedTimes(payload) {
        if (!payload || !Array.isArray(payload.backup_times)) {
            throw new Error('Backup times response missing backup_times');
        }
        // Kept as text (owned state holds plain values); each must parse.
        payload.backup_times.forEach(parseMoment);
        return payload.backup_times.slice();
    }

    _handleInteraction() {
        const now = Date.now();
        if (now - this._lastInteractionCheckAt < INTERACTION_CHECK_THROTTLE_MS) {
            return;
        }
        this._lastInteractionCheckAt = now;
        void this.check();
    }

    _handleVisibilityChange() {
        if (document.visibilityState !== 'visible') {
            return;
        }
        // A backup may have been made from another tab or namespace meanwhile.
        this._forgetBackupTimes();
        void this.check();
    }

    _forgetBackupTimes() {
        if (this._backupTimes !== null) {
            this._backupTimes = null;
        }
    }

    _handleModeChange(property, value) {
        if (property !== 'modalStack' || value.length > 0) {
            return;
        }
        void this.check();
    }

    _showNotice(message) {
        const existing = document.getElementById(NOTICE_ID);
        if (existing) {
            existing.querySelector('.backup-reminder-text').textContent = message;
            return;
        }
        const notice = document.createElement('aside');
        notice.id = NOTICE_ID;
        notice.className = 'app-update-notice backup-reminder-notice reminder-surface-item';
        notice.setAttribute('role', 'status');
        const label = document.createElement('span');
        label.className = 'backup-reminder-text';
        label.textContent = message;
        const backUp = document.createElement('button');
        backUp.type = 'button';
        backUp.textContent = this._wording.actionLabel;
        backUp.addEventListener('click', async () => { await this._openBackup(); });
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.textContent = '×';
        dismiss.setAttribute('aria-label', this._wording.dismissLabel);
        dismiss.title = 'Hide for a day';
        dismiss.addEventListener('click', async () => { await this._hideForADay(); });
        notice.append(label, backUp, dismiss);
        appNoticeStack().append(notice);
    }

    async _hideForADay() {
        this._removeNotice();
        const hiddenUntil = new Date(Date.now() + BACKUP_REMINDER_HIDE_MS);
        await this._preferences.setRaw(BACKUP_REMINDER_HIDDEN_UNTIL_PREFERENCE, hiddenUntil.toISOString());
    }

    _removeNotice() {
        const notice = document.getElementById(NOTICE_ID);
        if (notice) {
            notice.remove();
        }
    }
}

function parseMoment(text) {
    if (typeof text !== 'string') {
        throw new Error('Backup reminder time must be a string');
    }
    const moment = new Date(text);
    if (Number.isNaN(moment.getTime())) {
        throw new Error(`Backup reminder time is not a date: ${text}`);
    }
    return moment;
}

export const BackupReminder = new BackupReminderService();
