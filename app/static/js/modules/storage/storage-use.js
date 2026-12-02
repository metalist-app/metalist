// What a hosted vault holds against its limits (docs/ready-to-build/deployment-profiles.md §4):
// how the Storage dialog words it, and when a warning is due. The server counts and refuses
// (app/services/storage_limits.py); this only shows.

// The shares (percent) of a limit at which the vault says so, lowest first: the maintainer's
// figures (deployment-profiles.md §4). The server keeps the same two (client_state_service.py).
const NEARING_MARK = 80;
const NEARLY_FULL_MARK = 95;
export const STORAGE_MARKS = Object.freeze([NEARING_MARK, NEARLY_FULL_MARK]);
const NO_MARK = 0;
const PERCENT = 100;
// The marks already said, kept with the vault's preferences so every device knows.
export const STORAGE_MARKS_PREFERENCE = 'pref.storage.marks_shown';
const KINDS = Object.freeze(['notes', 'files']);
const KIB = 1024;
const MIB = KIB * KIB;
const GIB = MIB * KIB;

function count(payload, key) {
    const value = payload === null || typeof payload !== 'object' ? undefined : payload[key];
    if (!Number.isInteger(value) || value < 0) {
        throw new Error(`The storage answer is missing ${key}`);
    }
    return value;
}

/** The server's answer (GET /storage), checked. */
export function readStorageUse(payload) {
    const use = {
        noteCount: count(payload, 'noteCount'), noteLimit: count(payload, 'noteLimit'),
        fileBytes: count(payload, 'fileBytes'), fileBytesLimit: count(payload, 'fileBytesLimit'),
    };
    if (use.noteLimit === 0 || use.fileBytesLimit === 0) {
        throw new Error('A storage limit is never zero');
    }
    return use;
}

/** The highest mark `used` has reached of `limit`: 0, 80 or 95. */
export function markReached(used, limit) {
    let reached = NO_MARK;
    for (const mark of STORAGE_MARKS) {
        if (used * PERCENT >= mark * limit) reached = mark;
    }
    return reached;
}

// Both sizes in the limit's unit, so they compare at a glance: "0.8 of 5.0 GB".
function sizesIn(used, limit) {
    const [unit, name] = limit >= GIB ? [GIB, 'GB'] : [MIB, 'MB'];
    return `${(used / unit).toFixed(1)} of ${(limit / unit).toFixed(1)} ${name}`;
}

/** The dialog's two lines. */
export function storageLines(use) {
    return {
        notes: `${use.noteCount.toLocaleString('en-US')} of ${use.noteLimit.toLocaleString('en-US')} notes`,
        files: `${sizesIn(use.fileBytes, use.fileBytesLimit)} of files`,
    };
}

/** The marks already said, from the preference's text ('' or null: none yet). */
export function readMarksShown(stored) {
    if (stored === null || stored === '') {
        return { notes: NO_MARK, files: NO_MARK };
    }
    const found = /^notes:(?<notes>\d+),files:(?<files>\d+)$/.exec(stored);
    if (found === null) {
        throw new Error(`The storage marks are not as this MetaList writes them: ${stored}`);
    }
    return { notes: Number(found.groups.notes), files: Number(found.groups.files) };
}

export function writeMarksShown(marks) {
    return `notes:${marks.notes},files:${marks.files}`;
}

/**
 * What to say now: a card for each kind whose mark is above the one last said, and the marks
 * to remember. A vault back under a mark forgets it, so crossing it again says it again.
 */
export function warningsDue(shown, use) {
    const lines = storageLines(use);
    const reached = {
        notes: markReached(use.noteCount, use.noteLimit),
        files: markReached(use.fileBytes, use.fileBytesLimit),
    };
    const cards = [];
    for (const kind of KINDS) {
        if (reached[kind] > shown[kind]) {
            cards.push({ kind, mark: reached[kind], text: `${reached[kind]}% of this vault's room for ${kind} is used: ${lines[kind]}.` });
        }
    }
    return { cards, marks: reached };
}
