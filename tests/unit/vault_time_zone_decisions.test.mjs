import assert from 'node:assert/strict';
import test from 'node:test';

import {
    MAX_KEPT_AGAINST,
    asksToSwitch,
    cardText,
    keepLabel,
    keptAgainstAfterKeeping,
    switchLabel,
    zoneChoices,
} from '../../app/static/js/modules/vault-time-zone-decisions.js';

// docs/ui/controls.md, "Vault time zone" (the maintainer, 2026-12-19).
const LOS_ANGELES = 'America/Los_Angeles';
const PARIS = 'Europe/Paris';
const TOKYO = 'Asia/Tokyo';
const asks = (overrides) => asksToSwitch({
    vaultZone: LOS_ANGELES, browserZone: PARIS, keptAgainst: [], isReadOnly: false, ...overrides,
});

test('a browser in another zone than the vault asks whether to switch', () => {
    assert.equal(asks({}), true);
});

test('a browser in the vault\'s zone asks nothing', () => {
    assert.equal(asks({ browserZone: LOS_ANGELES }), false);
});

test('a vault with no zone yet has nothing to switch from', () => {
    assert.equal(asks({ vaultZone: null }), false);
});

test('a zone the vault\'s was kept against is not asked about again, another one is', () => {
    assert.deepEqual([asks({ keptAgainst: [PARIS] }), asks({ keptAgainst: [TOKYO] })], [false, true]);
});

test('a read-only vault keeps its zone without asking', () => {
    assert.equal(asks({ isReadOnly: true }), false);
});

test('a missing browser zone or list is a programming error, not a silent no', () => {
    assert.throws(() => asks({ browserZone: '' }), /browser zone/);
    assert.throws(() => asks({ keptAgainst: null }), /keptAgainst/);
});

test('keeping adds the browser\'s zone once, last', () => {
    assert.deepEqual(keptAgainstAfterKeeping({ keptAgainst: [], browserZone: PARIS }), [PARIS]);
    assert.deepEqual(keptAgainstAfterKeeping({ keptAgainst: [PARIS, TOKYO], browserZone: PARIS }), [TOKYO, PARIS]);
});

test('only as many zones are kept as the server takes, the oldest going first', () => {
    const full = Array.from({ length: MAX_KEPT_AGAINST }, (_unused, index) => `Etc/Zone${index}`);
    const kept = keptAgainstAfterKeeping({ keptAgainst: full, browserZone: PARIS });
    assert.equal(kept.length, MAX_KEPT_AGAINST);
    assert.deepEqual([kept[0], kept.at(-1)], ['Etc/Zone1', PARIS]);
});

test('the dialog offers the browser\'s zones in order, with the vault\'s and this browser\'s own spelling', () => {
    const choices = zoneChoices({ knownZones: [PARIS, 'Asia/Kolkata', LOS_ANGELES], browserZone: 'Asia/Calcutta', vaultZone: 'UTC' });
    assert.deepEqual(choices, [LOS_ANGELES, 'Asia/Calcutta', 'Asia/Kolkata', PARIS, 'UTC']);
});

test('a vault with no zone adds none to the dialog', () => {
    assert.deepEqual(zoneChoices({ knownZones: [PARIS], browserZone: PARIS, vaultZone: null }), [PARIS]);
});

test('the card names the vault\'s zone and each button says what it does', () => {
    assert.equal(cardText(LOS_ANGELES), 'This vault\'s time zone is America/Los_Angeles.');
    assert.equal(switchLabel(PARIS), 'Switch to Europe/Paris');
    assert.equal(keepLabel(LOS_ANGELES), 'Keep America/Los_Angeles');
});
