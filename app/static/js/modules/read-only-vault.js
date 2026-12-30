// A read-only vault (a lapsed hosted account's; docs/future-plans/hosted-account-states.md §3,
// app/services/vault_access.py). Its owner reads, searches, exports and downloads; nothing in it
// changes. The server refuses every change itself: this is what the page shows about it.
//
// One card in the notice stack says so, with Subscribe (the account pages, in a new tab) and
// Download Your Own Copy… (the menu's command). It is there whenever the vault opens, which is
// also the one prompt to download a copy when an account lapses (hosted-own-copy.md §4). Its ×
// hides it until the page is opened again; a click that would have edited a note brings it back,
// so a click that does nothing is always answered.
//
// The vault's access can change under an open page: the hosted service restarts the vault when
// its account's state changes (someone subscribed, a subscription lapsed), and the page hears the
// new access at its status check (deployment-profile.js, noteVaultAccess). followVaultAccess
// then sets the page up for it, without a reload (the maintainer, 2026-12-03): the card goes or
// comes, and the reminders start or rest (one that came due would change the vault).

import { ApplicationState } from './application-state.js';
import { appNoticeStack } from './app-notice-stack.js';
import { VAULT_ACCESS_CHANGED_EVENT, accountPagesAddress, isVaultReadOnly } from './deployment-profile.js';
import { OWN_COPY_COMMAND_LABEL } from './own-copy.js';

const NOTICE_ID = 'read-only-vault-notice';
export const READ_ONLY_VAULT_MESSAGE = 'This vault is read-only.';
export const SUBSCRIBE_LABEL = 'Subscribe';
const HIDE_LABEL = 'Hide';

const NOT_SET_UP = null;
const ACTION_NAMES = Object.freeze(['downloadOwnCopy', 'startReminders', 'stopReminders', 'leaveEditing']);

class ReadOnlyVaultCard {
    constructor() {
        this._actions = null;
        // Whether the page was last set up for a read-only vault; NOT_SET_UP before start.
        this._isSetUpReadOnly = NOT_SET_UP;
        ApplicationState.own(this, 'ReadOnlyVaultCard', new.target === ReadOnlyVaultCard);
    }

    /**
     * Sets the page up for the vault's access, and for each later change of it. `actions`:
     * downloadOwnCopy (the card's button), startReminders({ isOpening }) and stopReminders (they
     * rest in a read-only vault; isOpening as the vault opens, not when its access changes later),
     * leaveEditing (a note edited when the vault becomes read-only).
     */
    async start(actions) {
        for (const name of ACTION_NAMES) {
            if (typeof actions[name] !== 'function') {
                throw new Error(`ReadOnlyVault.start requires ${name}`);
            }
        }
        this._actions = actions;
        // The card goes the moment the server says the vault takes changes again, also under the
        // login screen a restart brings (the rest waits for the sign-in, followVaultAccess): a
        // person who has just subscribed is not told the vault is read-only.
        document.addEventListener(VAULT_ACCESS_CHANGED_EVENT, () => {
            if (!isVaultReadOnly()) this._removeCard();
        });
        await this.followVaultAccess();
    }

    _removeCard() {
        const card = document.getElementById(NOTICE_ID);
        if (card !== null) {
            card.remove();
        }
    }

    /** The page as the vault's access asks, when that is not how it was last set up. Before
     * start there is nothing to set up yet: start does it. */
    async followVaultAccess() {
        if (this._actions === null) {
            return;
        }
        const isReadOnly = isVaultReadOnly();
        if (this._isSetUpReadOnly === isReadOnly) {
            return;
        }
        const isOpening = this._isSetUpReadOnly === NOT_SET_UP;
        this._isSetUpReadOnly = isReadOnly;
        if (isReadOnly) {
            this._actions.stopReminders();
            this._actions.leaveEditing();
            this.show();
            return;
        }
        this._removeCard();
        await this._actions.startReminders({ isOpening });
    }

    /** The card, if it is not there: when the vault opens, and when a click would have edited. */
    show() {
        if (this._actions === null) {
            throw new Error('ReadOnlyVault.show needs ReadOnlyVault.start first');
        }
        if (document.getElementById(NOTICE_ID) !== null) {
            return;
        }
        const notice = document.createElement('aside');
        notice.id = NOTICE_ID;
        notice.className = 'app-update-notice read-only-vault-notice reminder-surface-item';
        notice.setAttribute('role', 'status');
        const label = document.createElement('span');
        label.className = 'read-only-vault-text';
        label.textContent = READ_ONLY_VAULT_MESSAGE;
        const subscribe = document.createElement('button');
        subscribe.type = 'button';
        subscribe.textContent = SUBSCRIBE_LABEL;
        subscribe.addEventListener('click', () => {
            window.open(accountPagesAddress(), '_blank', 'noopener,noreferrer');
        });
        const download = document.createElement('button');
        download.type = 'button';
        download.textContent = OWN_COPY_COMMAND_LABEL;
        download.addEventListener('click', async () => { await this._actions.downloadOwnCopy(); });
        const hide = document.createElement('button');
        hide.type = 'button';
        hide.textContent = '×';
        hide.setAttribute('aria-label', HIDE_LABEL);
        hide.title = HIDE_LABEL;
        hide.addEventListener('click', () => { notice.remove(); });
        notice.append(label, subscribe, download, hide);
        appNoticeStack().append(notice);
    }
}

export const ReadOnlyVault = new ReadOnlyVaultCard();
