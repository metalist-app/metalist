// The four requests that carry a vault's password, or what the page derived from it
// (docs/future-plans/browser-derives-vault-key.md): signing in, and setting, changing and
// removing the password. Where the server takes passwords they are as they always were. Where
// the password must not leave the device (the hosted service), each goes to its `/key` route
// with keys, and the page itself refuses a weak new password: the server never sees it.

import { CONFIG } from './config.js';
import { derivesVaultKey, pageDeployment } from './deployment-profile.js';
import { UserInputRejected } from './expected-errors.js';
import { validateNewPasswordLength } from './password-policy.js';
import { evaluatePasswordStrength, loadPasswordStrengthEstimator } from './password-strength.js';
import { fetchKeySettings, loadArgon2id, newPasswordDerived, vaultKey } from './vault-key.js';

const KEY_ROUTE = '/key';
// The server's own words for a weak password (AuthService.password_policy_error).
const TOO_PREDICTABLE = 'Password is too common or predictable. Use a longer passphrase or a less predictable password.';

/**
 * derivesKey: whether the page derives. urls: { login, create, change, remove }. The rest are
 * how the page gets what a derivation needs, each asked only when one is made: keySettings()
 * the vault's settings, argon2id() the derivation, randomBytes(count) new salts,
 * strengthEstimator() zxcvbn.
 */
export function passwordRequests({ derivesKey, urls, keySettings, argon2id, randomBytes, strengthEstimator }) {
    if (typeof derivesKey !== 'boolean') {
        throw new Error('passwordRequests needs to know whether the page derives the vault\'s key');
    }

    async function refuseWeak(newPassword) {
        const length = validateNewPasswordLength(newPassword);
        if (!length.valid) {
            throw new UserInputRejected(length.error);
        }
        if (!evaluatePasswordStrength(newPassword, await strengthEstimator()).meetsScoreThreshold) {
            throw new UserInputRejected(TOO_PREDICTABLE);
        }
    }

    async function currentKey(password, settings) {
        return vaultKey(password, settings, await argon2id());
    }

    async function derivedNew(newPassword, settings) {
        return newPasswordDerived(newPassword, settings, await argon2id(), randomBytes);
    }

    return {
        async login(password) {
            if (!derivesKey) {
                return { url: urls.login, method: 'POST', body: { password } };
            }
            return { url: `${urls.login}${KEY_ROUTE}`, method: 'POST', body: { key: await currentKey(password, await keySettings()) } };
        },

        async create(newPassword, keepsWindowLoggedIn) {
            if (typeof keepsWindowLoggedIn !== 'boolean') {
                throw new Error('Setting a password says whether this window stays logged in');
            }
            if (!derivesKey) {
                return { url: urls.create, method: 'POST', body: { password: newPassword, keeps_window_logged_in: keepsWindowLoggedIn } };
            }
            // Checked before anything is asked of the server or derived: a refusal costs nothing.
            await refuseWeak(newPassword);
            return {
                url: `${urls.create}${KEY_ROUTE}`, method: 'POST',
                body: { new_password: await derivedNew(newPassword, await keySettings()), keeps_window_logged_in: keepsWindowLoggedIn },
            };
        },

        async change(currentPassword, newPassword) {
            if (!derivesKey) {
                return { url: urls.change, method: 'PUT', body: { current_password: currentPassword, new_password: newPassword } };
            }
            await refuseWeak(newPassword);
            const settings = await keySettings();
            return {
                url: `${urls.change}${KEY_ROUTE}`, method: 'PUT',
                body: { current_key: await currentKey(currentPassword, settings), new_password: await derivedNew(newPassword, settings) },
            };
        },

        async remove(currentPassword) {
            if (!derivesKey) {
                return { url: urls.remove, method: 'DELETE', body: { current_password: currentPassword } };
            }
            return {
                url: `${urls.remove}${KEY_ROUTE}`, method: 'DELETE',
                body: { current_key: await currentKey(currentPassword, await keySettings()) },
            };
        },
    };
}

/** The requests as this page sends them: derived where its server says the password stays here. */
export function pagePasswordRequests() {
    return passwordRequests({
        derivesKey: derivesVaultKey(pageDeployment()),
        urls: {
            login: CONFIG.API.AUTH.LOGIN,
            create: CONFIG.API.AUTH.SETTINGS.PASSWORD.CREATE,
            change: CONFIG.API.AUTH.SETTINGS.PASSWORD.CHANGE,
            remove: CONFIG.API.AUTH.SETTINGS.PASSWORD.REMOVE,
        },
        keySettings: () => fetchKeySettings(CONFIG.API.AUTH.KEY_SETTINGS),
        argon2id: loadArgon2id,
        randomBytes: (count) => globalThis.crypto.getRandomValues(new Uint8Array(count)),
        strengthEstimator: loadPasswordStrengthEstimator,
    });
}
