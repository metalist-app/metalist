// Where this server runs, as the server says (app/deployment_profile.py,
// docs/ready-to-build/deployment-profiles.md): the person's own computer, their own server
// on the internet, or the hosted service. The page carries it; nothing here can change it.
// One thing the server says again at every status check, since a restart can change it: whether
// the vault takes changes (noteVaultAccess).

export const DEPLOYMENTS = Object.freeze({
    PERSONAL: 'personal',
    SELF_HOSTED: 'self-hosted',
    HOSTED: 'hosted',
});
const KNOWN_DEPLOYMENTS = Object.freeze(Object.values(DEPLOYMENTS));
const REMINDER_DEFAULTS = Object.freeze(['weekly', 'off']);
const ELEMENT_ID = 'deployment-profile';

function profileElement() {
    const element = document.getElementById(ELEMENT_ID);
    if (element === null) {
        throw new Error(`The page has no #${ELEMENT_ID}`);
    }
    return element;
}

export function pageDeployment() {
    const deployment = profileElement().dataset.deployment;
    if (!KNOWN_DEPLOYMENTS.includes(deployment)) {
        throw new Error(`Unknown deployment profile on the page: ${deployment}`);
    }
    return deployment;
}

/** The Backup Reminder's default, which the server supplies: Off on the hosted service. */
export function serverBackupReminderDefault() {
    const reminderDefault = profileElement().dataset.backupReminderDefault;
    if (!REMINDER_DEFAULTS.includes(reminderDefault)) {
        throw new Error(`Unknown Backup Reminder default on the page: ${reminderDefault}`);
    }
    return reminderDefault;
}

/** Only a server on the person's own computer can open its folder dialog for them. */
export function hasNativeFolderDialog(deployment) {
    return deployment === DEPLOYMENTS.PERSONAL;
}

/** On the hosted service a vault's password never leaves the device: the page derives the
 * vault's key and sends that (docs/future-plans/browser-derives-vault-key.md; the server's
 * derives_keys_in_the_browser decides the same, and allows the page its WebAssembly). */
export function derivesVaultKey(deployment) {
    return deployment === DEPLOYMENTS.HOSTED;
}

/** On the hosted service the server is the operator's (deployment-profiles.md §4): a vault's
 * ports and sharing, and the memory view that holds every write while it measures, are not shown.
 * Nor are the commands that open, create, rename or delete a vault: a container runs one vault. */
export function hasServersOwnControls(deployment) {
    return deployment !== DEPLOYMENTS.HOSTED;
}

/** A vault on a server always has a password (hosted: the maintainer, 2026-11-29; a person's own
 * server: 2026-12-02, where a vault without one serves nothing): Remove Password is left out
 * there, and the server refuses it (refuse_removing_the_password_on_a_server). */
export function canRemovePassword(deployment) {
    return deployment === DEPLOYMENTS.PERSONAL;
}

/** On a server a vault without a password shows only the screen that creates one (hosted: the
 * maintainer, 2026-11-29; a person's own server: 2026-12-02; the server's
 * sets_first_password_at_sign_in renders the form so). */
export function setsFirstPasswordAtSignIn(deployment) {
    return deployment !== DEPLOYMENTS.PERSONAL;
}

/** A vault on the hosted service has a limit of notes and of files, by its plan: only there is
 * there a Storage… command and its warnings (deployment-profiles.md §4). */
export function hasStorageLimits(deployment) {
    return deployment === DEPLOYMENTS.HOSTED;
}

/** The hosted service backs up to no folder (docs/future-plans/hosted-own-copy.md). */
export function hasFolderBackups(deployment) {
    return deployment !== DEPLOYMENTS.HOSTED;
}

const VAULT_ACCESSES = Object.freeze({ FULL: 'full', READ_ONLY: 'read-only' });

/** Whether the vault takes no changes: a lapsed hosted account's vault, which its owner still
 * reads, searches, exports and downloads (app/services/vault_access.py; the server refuses every
 * change itself, so this only decides what the page offers). */
export function isVaultReadOnly() {
    const access = profileElement().dataset.vaultAccess;
    if (!Object.values(VAULT_ACCESSES).includes(access)) {
        throw new Error(`Unknown vault access on the page: ${access}`);
    }
    return access === VAULT_ACCESSES.READ_ONLY;
}

// Told to whoever shows the vault's access in a fixed control (the phone's ＋).
export const VAULT_ACCESS_CHANGED_EVENT = 'metalist:vault-access-changed';

/** The vault's access as its server says it now. The page was told at its opening, and each
 * status check says it again: the hosted service restarts a vault when its account's state
 * changes (someone subscribed, or a subscription lapsed), and a page open across that restart
 * goes on without a reload (the maintainer, 2026-12-03; hosted-account-states.md §3.1). */
export function noteVaultAccess(access) {
    if (!Object.values(VAULT_ACCESSES).includes(access)) {
        throw new Error(`Unknown vault access from the server: ${access}`);
    }
    const profile = profileElement();
    if (profile.dataset.vaultAccess === access) {
        return;
    }
    profile.dataset.vaultAccess = access;
    document.dispatchEvent(new CustomEvent(VAULT_ACCESS_CHANGED_EVENT));
}

/** The hosted service's account pages, where a vault's owner subscribes. Only a hosted vault has
 * an account behind it. */
export function accountPagesAddress() {
    const address = profileElement().dataset.accountAddress;
    if (typeof address !== 'string' || !/^https?:\/\//.test(address)) {
        throw new Error(`The page has no account pages address: ${address}`);
    }
    return address;
}
