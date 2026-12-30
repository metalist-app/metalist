// The vault's own time zone (docs/ui/controls.md, "Vault time zone"; app/services/
// vault_time_zone.py): the zone its tag rules and its searches count days in.
// - The first browser to open the vault gives it its zone, without asking.
// - A browser in another zone asks once whether to switch: a card in the notice stack,
//   taking no space and never taking focus. Keeping the vault's zone is remembered for that
//   browser zone, in the vault, so nobody travelling is asked twice.
// - Time Zone… in the menu changes it at any time (modals/vault-time-zone-modal.js).
// What a person sees (Today, the Date range, the dates on notes) follows the browser either way.

import { ApplicationState } from './application-state.js';
import { appNoticeStack } from './app-notice-stack.js';
import { isVaultReadOnly } from './deployment-profile.js';
import { asksToSwitch, cardText, keepLabel, keptAgainstAfterKeeping, switchLabel } from './vault-time-zone-decisions.js';

export const VAULT_TIME_ZONE_KEPT_AGAINST_PREFERENCE = 'pref.vault_time_zone_kept_against';
const NOTICE_ID = 'vault-time-zone-notice';
export const VAULT_TIME_ZONE_TOOLTIP = 'Searches and tag rules with @created or @updated count days in the vault\'s time zone.';

export function browserTimeZone() {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

class VaultTimeZoneService {
    constructor() {
        this._started = false;
        this._preferences = null;
        this._setZone = null;
        this._switchZone = null;
        this._afterChange = null;
        // The vault's zone by its IANA name; null until read, and in a vault that has none.
        this._zone = null;
        this._handleVisibilityChange = this._handleVisibilityChange.bind(this);
        ApplicationState.own(this, 'VaultTimeZoneService', new.target === VaultTimeZoneService);
    }

    // firstZone, read as the page started, is { is_set, zone }; takeFirstBrowsersZone and
    // setZone(zone) each resolve to one;
    // switchZone(zone) is the card's Switch, run as a command that ends in change(zone);
    // afterChange redraws the list once the tags of the date rules are decided again (a search
    // with @created or @updated is answered again too).
    async start({ preferences, firstZone, takeFirstBrowsersZone, setZone, switchZone, afterChange }) {
        if (this._started) {
            return;
        }
        if (!preferences || typeof preferences.getRaw !== 'function' || typeof preferences.setRaw !== 'function') {
            throw new Error('VaultTimeZone.start requires a preferences store');
        }
        if ([takeFirstBrowsersZone, setZone, switchZone, afterChange].some((callback) => typeof callback !== 'function')) {
            throw new Error('VaultTimeZone.start requires takeFirstBrowsersZone, setZone, switchZone and afterChange');
        }
        this._started = true;
        this._preferences = preferences;
        this._setZone = setZone;
        this._switchZone = switchZone;
        this._afterChange = afterChange;
        let answer = checkedAnswer(firstZone);
        // A read-only vault changes nothing, its zone included: its rules keep the server's clock.
        if (!answer.is_set && !isVaultReadOnly()) {
            answer = checkedAnswer(await takeFirstBrowsersZone());
        }
        if (answer.is_set) {
            this._zone = answer.zone;
        }
        document.addEventListener('visibilitychange', this._handleVisibilityChange);
        this._decideNotice();
    }

    // The vault's zone by its IANA name, or null for a vault that has none yet.
    zone() {
        return this._zone;
    }

    // What Time Zone… shows as chosen. A vault whose zone is not read yet, in the moment
    // after the page opens, is offered this browser's: the one the first browser gives it.
    zoneTheDialogOpensOn() {
        if (this._zone !== null) {
            return this._zone;
        }
        return browserTimeZone();
    }

    // Time Zone… or the card's Switch, inside its command: the vault counts its days in
    // `zone` from now on.
    async change(zone) {
        if (!this._started) {
            throw new Error('VaultTimeZone.change before start');
        }
        if (typeof zone !== 'string' || zone === '') {
            throw new Error('VaultTimeZone.change requires a zone name');
        }
        if (zone === this._zone) {
            return;
        }
        const answer = checkedAnswer(await this._setZone(zone));
        if (!answer.is_set || answer.zone !== zone) {
            throw new Error('The vault did not take the time zone it was given');
        }
        this._zone = zone;
        // A new zone is a new question: what was kept against the old one no longer says anything.
        if (this._keptAgainst().length > 0) {
            await this._preferences.setRaw(VAULT_TIME_ZONE_KEPT_AGAINST_PREFERENCE, JSON.stringify([]));
        }
        this._decideNotice();
        await this._afterChange();
    }

    _decideNotice() {
        const browserZone = browserTimeZone();
        const isAsking = asksToSwitch({
            vaultZone: this._zone, browserZone, keptAgainst: this._keptAgainst(), isReadOnly: isVaultReadOnly(),
        });
        if (!isAsking) {
            this._removeNotice();
            return;
        }
        this._showNotice(browserZone);
    }

    _keptAgainst() {
        const stored = this._preferences.getRaw(VAULT_TIME_ZONE_KEPT_AGAINST_PREFERENCE);
        if (stored === null) {
            return [];
        }
        const zones = JSON.parse(stored);
        if (!Array.isArray(zones) || zones.some((zone) => typeof zone !== 'string')) {
            throw new Error('The zones kept against must be a list of zone names');
        }
        return zones;
    }

    _handleVisibilityChange() {
        // The computer may have changed zone while the tab was away.
        if (document.visibilityState === 'visible') {
            this._decideNotice();
        }
    }

    _showNotice(browserZone) {
        this._removeNotice();
        const notice = document.createElement('aside');
        notice.id = NOTICE_ID;
        notice.className = 'app-update-notice vault-time-zone-notice reminder-surface-item';
        notice.setAttribute('role', 'status');
        notice.title = VAULT_TIME_ZONE_TOOLTIP;
        const label = document.createElement('span');
        label.className = 'vault-time-zone-text';
        label.textContent = cardText(this._zone);
        const switchZone = document.createElement('button');
        switchZone.type = 'button';
        switchZone.className = 'vault-time-zone-switch';
        switchZone.textContent = switchLabel(browserZone);
        switchZone.addEventListener('click', async () => { await this._switchZone(browserZone); });
        const keep = document.createElement('button');
        keep.type = 'button';
        keep.className = 'vault-time-zone-keep';
        keep.textContent = '×';
        keep.setAttribute('aria-label', keepLabel(this._zone));
        keep.title = keepLabel(this._zone);
        keep.addEventListener('click', async () => { await this._keep(browserZone); });
        // The two buttons stay side by side where the card is narrow (a phone): its words go
        // above them, and a long zone name wraps inside its button.
        const actions = document.createElement('span');
        actions.className = 'vault-time-zone-actions';
        actions.append(switchZone, keep);
        notice.append(label, actions);
        appNoticeStack().append(notice);
    }

    async _keep(browserZone) {
        this._removeNotice();
        const kept = keptAgainstAfterKeeping({ keptAgainst: this._keptAgainst(), browserZone });
        await this._preferences.setRaw(VAULT_TIME_ZONE_KEPT_AGAINST_PREFERENCE, JSON.stringify(kept));
    }

    _removeNotice() {
        const notice = document.getElementById(NOTICE_ID);
        if (notice) {
            notice.remove();
        }
    }
}

function checkedAnswer(answer) {
    if (!answer || typeof answer.is_set !== 'boolean' || typeof answer.zone !== 'string') {
        throw new Error('Vault time zone response missing is_set or zone');
    }
    if (answer.is_set && answer.zone === '') {
        throw new Error('A vault with a time zone names it');
    }
    return answer;
}

export const VaultTimeZone = new VaultTimeZoneService();
