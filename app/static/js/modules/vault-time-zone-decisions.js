// What the vault's time zone asks and offers (docs/ui/controls.md, "Vault time zone"),
// apart from the page: vault-time-zone-service.js draws the card, and
// modals/vault-time-zone-modal.js the dialog.

// As many browser zones as the server keeps (client_state_service.py); the oldest go first.
export const MAX_KEPT_AGAINST = 16;

// Whether the card asks to switch: the browser is in another zone than the vault, nobody
// chose to keep the vault's zone against that one, and the vault takes changes. A vault
// with no zone yet (vaultZone null) has nothing to switch from.
export function asksToSwitch({ vaultZone, browserZone, keptAgainst, isReadOnly }) {
    if (typeof browserZone !== 'string' || browserZone === '') {
        throw new Error('asksToSwitch requires the browser zone');
    }
    if (!Array.isArray(keptAgainst) || typeof isReadOnly !== 'boolean') {
        throw new Error('asksToSwitch requires keptAgainst and isReadOnly');
    }
    return vaultZone !== null && vaultZone !== browserZone && !isReadOnly && !keptAgainst.includes(browserZone);
}

// The zones kept against once × is pressed in a browser in browserZone: that one last.
export function keptAgainstAfterKeeping({ keptAgainst, browserZone }) {
    const kept = keptAgainst.filter((zone) => zone !== browserZone);
    kept.push(browserZone);
    return kept.slice(-MAX_KEPT_AGAINST);
}

// What the dialog offers: every zone the browser knows, with the vault's own and this
// browser's, which either may name by a spelling the list leaves out (UTC, Asia/Calcutta).
export function zoneChoices({ knownZones, browserZone, vaultZone }) {
    const zones = new Set(knownZones);
    zones.add(browserZone);
    if (vaultZone !== null) {
        zones.add(vaultZone);
    }
    return [...zones].sort((left, right) => (left < right ? -1 : Number(left > right)));
}

export function cardText(vaultZone) {
    return `This vault's time zone is ${vaultZone}.`;
}

export function switchLabel(browserZone) {
    return `Switch to ${browserZone}`;
}

export function keepLabel(vaultZone) {
    return `Keep ${vaultZone}`;
}
