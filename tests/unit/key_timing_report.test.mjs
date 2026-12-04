import assert from 'node:assert/strict';
import test from 'node:test';

import { medianMilliseconds, reportText, settingsLine } from '../../app/static/js/modules/key-timing-report.js';

const COSTS = { memoryCostKib: 65536, timeCost: 3, parallelism: 4 };
const DEVICE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)';

test('the median is the middle run, or the mean of the two middle ones', () => {
    assert.equal(medianMilliseconds([900, 150, 300]), 300);
    assert.equal(medianMilliseconds([100, 400, 200, 300]), 250);
    assert.throws(() => medianMilliseconds([]), /one or more times/);
});

test('the report names the settings, each run, the median and the device', () => {
    assert.equal(settingsLine(COSTS), 'Argon2id, 65536 KiB, 3 passes, parallelism 4');
    assert.equal(reportText({ version: '0.35.0', costs: COSTS, runs: [812.4, 790.6, 801.2], failure: '', device: DEVICE }), [
        'MetaList 0.35.0 key timing',
        'Argon2id, 65536 KiB, 3 passes, parallelism 4',
        'Runs (ms): 812, 791, 801',
        'Median: 801 ms',
        `Device: ${DEVICE}`,
    ].join('\n'));
});

test('a run that failed is a result too, with what came before it', () => {
    assert.deepEqual(reportText({ version: '0.35.0', costs: COSTS, runs: [1200], failure: 'Out of memory', device: DEVICE }).split('\n').slice(2), [
        'Runs (ms): 1200', 'Median: 1200 ms', 'Failed: Out of memory', `Device: ${DEVICE}`,
    ]);
    assert.ok(!reportText({ version: '0.35.0', costs: COSTS, runs: [], failure: 'Out of memory', device: DEVICE }).includes('Median'));
});
