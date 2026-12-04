// What the key timing page reports (docs/future-plans/browser-derives-vault-key.md §5): how long
// this device takes to derive one vault key at the settings a new password gets, so the settings
// for phones can be chosen from a measurement. Pure: the page does the deriving.

// Halving finds the middle; two middle runs are averaged.
const HALVES = 2;

/** The middle time of the runs (the mean of the two middle ones for an even count), in ms. */
export function medianMilliseconds(runs) {
    if (!Array.isArray(runs) || runs.length === 0 || !runs.every((run) => Number.isFinite(run) && run >= 0)) {
        throw new Error('medianMilliseconds requires one or more times');
    }
    const sorted = [...runs].sort((first, second) => first - second);
    const middle = Math.floor(sorted.length / HALVES);
    if (sorted.length % HALVES === 1) {
        return sorted[middle];
    }
    return (sorted[middle - 1] + sorted[middle]) / HALVES;
}

/** The settings as one line: what each run derived with. */
export function settingsLine(costs) {
    if (!costs || !Number.isInteger(costs.memoryCostKib) || !Number.isInteger(costs.timeCost) || !Number.isInteger(costs.parallelism)) {
        throw new Error('settingsLine requires the memory, passes and parallelism');
    }
    return `Argon2id, ${costs.memoryCostKib} KiB, ${costs.timeCost} passes, parallelism ${costs.parallelism}`;
}

/** The whole report as text, to copy and send. A run that failed ends it with why. */
export function reportText({ version, costs, runs, failure, device }) {
    if (typeof version !== 'string' || typeof device !== 'string' || typeof failure !== 'string' || !Array.isArray(runs)) {
        throw new Error('reportText requires the version, runs, failure and device');
    }
    const lines = [`MetaList ${version} key timing`, settingsLine(costs)];
    if (runs.length > 0) {
        lines.push(`Runs (ms): ${runs.map((run) => Math.round(run)).join(', ')}`);
        lines.push(`Median: ${Math.round(medianMilliseconds(runs))} ms`);
    }
    if (failure !== '') {
        lines.push(`Failed: ${failure}`);
    }
    lines.push(`Device: ${device}`);
    return lines.join('\n');
}
