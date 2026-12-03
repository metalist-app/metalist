// A hosted vault's own copy (docs/future-plans/hosted-own-copy.md; app/services/own_copy.py):
// the whole vault as one archive, downloaded through the browser. The words here are the hosted
// service's: "downloaded", never "backed up", since the service keeps the vault's snapshots and
// this is a second copy on the person's own computer.

import { formatByteSize } from './byte-sizes.js';
import { MS_PER_DAY } from './time-units.js';

export const OWN_COPY_COMMAND_LABEL = 'Download Your Own Copy…';
export const OWN_COPY_REMINDER_LABEL = 'Remind Me to Keep My Own Copy';
// The reminder's explanation, shown as its tooltip (the maintainer, 2026-12-03).
export const OWN_COPY_REMINDER_TOOLTIP = 'We already keep hourly snapshots of this vault. This is a second copy on your own computer. '
    + 'It opens with your password in the free MetaList on your own computer.';
export const OWN_COPY_REMINDER_ACTION = 'Download a copy';

// What the server answers before a download: about how large it is, and the ticket its link carries.
export function readOwnCopyOffer(payload) {
    if (!payload || !Number.isInteger(payload.size_bytes) || payload.size_bytes < 0) {
        throw new Error('Own copy answer missing size_bytes');
    }
    if (typeof payload.ticket !== 'string' || payload.ticket === '') {
        throw new Error('Own copy answer missing ticket');
    }
    return Object.freeze({ sizeBytes: payload.size_bytes, ticket: payload.ticket });
}

// The dialog's one line: the size before it starts, and that only the password opens it.
export function ownCopyDescription(sizeBytes) {
    return `About ${formatByteSize(sizeBytes)}: every note and file, encrypted. It opens only with your password.`;
}

export function ownCopyDownloadAddress(downloadPath, ticket) {
    if (typeof downloadPath !== 'string' || downloadPath === '' || typeof ticket !== 'string' || ticket === '') {
        throw new Error('ownCopyDownloadAddress requires the download path and a ticket');
    }
    return `${downloadPath}?ticket=${encodeURIComponent(ticket)}`;
}

// As the browser saves any download: the archive goes straight to disk, never through the
// page's memory (it can be many gigabytes). The server names the file.
export function startOwnCopyDownload(address) {
    const anchor = document.createElement('a');
    anchor.href = address;
    anchor.download = '';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
}

function requireMoment(value, name) {
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
        throw new Error(`${name} must be a valid Date`);
    }
}

// The reminder's card. `downloadedAt` is a Date, or null before the first download.
export function ownCopyReminderMessage({ newestBackupAt: downloadedAt, now }) {
    requireMoment(now, 'now');
    if (downloadedAt === null) {
        return "You haven't downloaded your own copy of this vault yet.";
    }
    requireMoment(downloadedAt, 'downloadedAt');
    const days = Math.floor((now.getTime() - downloadedAt.getTime()) / MS_PER_DAY);
    if (days < 1) {
        return 'You last downloaded your own copy of this vault today.';
    }
    const unit = days === 1 ? 'day' : 'days';
    return `You last downloaded your own copy of this vault ${days} ${unit} ago.`;
}
