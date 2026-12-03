// A read-only vault (a lapsed hosted account's; docs/future-plans/hosted-account-states.md §3,
// app/services/vault_access.py). Its owner reads, searches, exports and downloads; nothing in it
// changes. The server refuses every change itself: this is what the page shows about it.
//
// One card in the notice stack says so, with Subscribe (the account pages, in a new tab) and
// Download Your Own Copy… (the menu's command). It is there whenever the vault opens, which is
// also the one prompt to download a copy when an account lapses (hosted-own-copy.md §4). Its ×
// hides it until the page is opened again; a click that would have edited a note brings it back,
// so a click that does nothing is always answered.

import { ApplicationState } from './application-state.js';
import { appNoticeStack } from './app-notice-stack.js';
import { accountPagesAddress, isVaultReadOnly } from './deployment-profile.js';
import { OWN_COPY_COMMAND_LABEL } from './own-copy.js';

const NOTICE_ID = 'read-only-vault-notice';
export const READ_ONLY_VAULT_MESSAGE = 'This vault is read-only.';
export const SUBSCRIBE_LABEL = 'Subscribe';
const HIDE_LABEL = 'Hide';

class ReadOnlyVaultCard {
    constructor() {
        this._downloadOwnCopy = null;
        ApplicationState.own(this, 'ReadOnlyVaultCard', new.target === ReadOnlyVaultCard);
    }

    /** Shows the card when the vault is read-only; does nothing in a vault that takes changes. */
    start({ downloadOwnCopy }) {
        if (typeof downloadOwnCopy !== 'function') {
            throw new Error('ReadOnlyVault.start requires downloadOwnCopy');
        }
        if (!isVaultReadOnly()) {
            return;
        }
        this._downloadOwnCopy = downloadOwnCopy;
        this.show();
    }

    /** The card, if it is not there: when the vault opens, and when a click would have edited. */
    show() {
        if (this._downloadOwnCopy === null) {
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
        download.addEventListener('click', async () => { await this._downloadOwnCopy(); });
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
