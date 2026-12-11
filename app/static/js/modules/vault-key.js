import { AppTransport } from './app-transport.js';
// The vault's key, derived in the page (docs/future-plans/browser-derives-vault-key.md). Where
// a vault's password must not leave the device, the page derives from it what the server would
// have: the key that wraps the vault's data key, and, for a new password, the verifier too.
// Argon2id with the vault's public settings, which the server serves before unlock; the same
// bytes as the server's own derivation (tests/unit/vault_key.test.mjs holds its answers).

import { ApplicationState } from './application-state.js';

const ARGON2_SCRIPT_ELEMENT_ID = 'metalist-argon2-script';
const ARGON2_SCRIPT_URL = '/static/js/vendor/hash-wasm-argon2-4.13.0.min.js';
const ALGORITHM = 'ARGON2ID';
// AES-256: the key that wraps the data key.
const KEY_BYTES = 32;
// A salt shorter than this makes no vault's derivation its own (the server's are 32 bytes).
const MIN_SALT_BYTES = 16;
const HEX_RADIX = 16;
const HEX_CHARACTERS_PER_BYTE = 2;
const HEX_BYTES_RE = /^(?:[0-9a-f]{2})+$/;

const moduleState = ApplicationState.createFields('vault-key', {
    argon2LoadPromise: null,
});

function bytesToHex(bytes) {
    return Array.from(bytes, (byte) => byte.toString(HEX_RADIX).padStart(HEX_CHARACTERS_PER_BYTE, '0')).join('');
}

function hexToBytes(hex) {
    return Uint8Array.from(hex.match(/../g), (pair) => Number.parseInt(pair, HEX_RADIX));
}

function isCount(value) {
    return Number.isInteger(value) && value > 0;
}

/**
 * The library's Argon2id as this page calls it: (password, salt bytes, costs) => hex. The
 * password goes in as its UTF-8 bytes, exactly as typed: the server derives from the same bytes,
 * and given text the library would normalize it first.
 */
export function argon2idFrom(library) {
    if (!library || typeof library.argon2id !== 'function') {
        throw new Error('The Argon2id library did not load');
    }
    return (password, salt, costs) => library.argon2id({
        password: new TextEncoder().encode(password), salt, iterations: costs.timeCost,
        memorySize: costs.memoryCostKib, parallelism: costs.parallelism, hashLength: KEY_BYTES, outputType: 'hex',
    });
}

/** Loads the vendored Argon2id once (its WebAssembly is inside the one file). */
export function loadArgon2id() {
    if (moduleState.argon2LoadPromise !== null) {
        return moduleState.argon2LoadPromise;
    }
    if (document.getElementById(ARGON2_SCRIPT_ELEMENT_ID) !== null) {
        throw new Error('The Argon2id script exists without a usable library');
    }
    moduleState.argon2LoadPromise = new Promise((resolve, reject) => {
        const scriptElement = document.createElement('script');
        scriptElement.id = ARGON2_SCRIPT_ELEMENT_ID;
        scriptElement.src = ARGON2_SCRIPT_URL;
        scriptElement.async = true;
        scriptElement.onload = () => {
            resolve(argon2idFrom(globalThis.hashwasm));
        };
        scriptElement.onerror = () => {
            reject(new Error('Failed to load the local Argon2id library'));
        };
        document.head.appendChild(scriptElement);
    });
    return moduleState.argon2LoadPromise;
}

function readCosts(timeCost, memoryCostKib, parallelism) {
    if (!isCount(timeCost) || !isCount(memoryCostKib) || !isCount(parallelism)) {
        throw new Error('The vault\'s key settings name costs that are not whole numbers above zero');
    }
    return { timeCost, memoryCostKib, parallelism };
}

function readNewPasswordSettings(fresh) {
    if (!Number.isInteger(fresh.salt_bytes) || fresh.salt_bytes < MIN_SALT_BYTES) {
        throw new Error('The vault\'s key settings ask for a salt too short for a new password');
    }
    return { ...readCosts(fresh.time_cost, fresh.memory_cost_kib, fresh.parallelism), saltBytes: fresh.salt_bytes };
}

function readVaultSalt(keySalt) {
    if (typeof keySalt !== 'string' || !HEX_BYTES_RE.test(keySalt) || keySalt.length < MIN_SALT_BYTES * HEX_CHARACTERS_PER_BYTE) {
        throw new Error('The vault\'s key settings hold no usable salt');
    }
    return hexToBytes(keySalt);
}

/** The vault's public key settings as the server serves them (GET /auth/key-settings), checked. */
export function readKeySettings(payload) {
    if (!payload || typeof payload !== 'object' || typeof payload.has_password !== 'boolean'
        || !payload.new_password || typeof payload.new_password !== 'object') {
        throw new Error('The vault\'s key settings are malformed');
    }
    if (payload.algorithm !== ALGORITHM || payload.key_bytes !== KEY_BYTES) {
        throw new Error(`The vault's key settings name ${payload.algorithm} with ${payload.key_bytes}-byte keys, which this page cannot derive`);
    }
    const newPassword = readNewPasswordSettings(payload.new_password);
    if (payload.has_password) {
        return {
            hasPassword: true, keySalt: readVaultSalt(payload.key_salt),
            keyCosts: readCosts(payload.key_time_cost, payload.memory_cost_kib, payload.parallelism), newPassword,
        };
    }
    if (payload.key_salt !== null || payload.key_time_cost !== null) {
        throw new Error('The vault\'s key settings give a salt for a vault without a password');
    }
    return { hasPassword: false, keySalt: null, keyCosts: null, newPassword };
}

export async function fetchKeySettings(url) {
    const response = await AppTransport.fetch(url, { method: 'GET', cache: 'no-store' });
    if (!response.ok) {
        throw new Error(`The vault's key settings could not be read: HTTP ${response.status}`);
    }
    return readKeySettings(await response.json());
}

/** The key that unlocks the vault, as lowercase hexadecimal: what a sign-in sends. */
export async function vaultKey(password, settings, argon2id) {
    if (typeof password !== 'string' || password === '') {
        throw new Error('A key is derived from a password');
    }
    if (!settings.hasPassword) {
        throw new Error('This vault has no password to derive a key from');
    }
    return argon2id(password, settings.keySalt, settings.keyCosts);
}

/**
 * What a new password comes to: its verifier and its key, each with a salt made here, and the
 * settings they were derived with. One after the other: each derivation holds the settings'
 * memory while it runs.
 */
export async function newPasswordDerived(password, settings, argon2id, randomBytes) {
    if (typeof password !== 'string' || password === '') {
        throw new Error('A new password is derived from a password');
    }
    const costs = settings.newPassword;
    const authSalt = randomBytes(costs.saltBytes);
    const keySalt = randomBytes(costs.saltBytes);
    if (bytesToHex(authSalt) === bytesToHex(keySalt)) {
        throw new Error('A new password\'s two salts must differ');
    }
    const authVerifier = await argon2id(password, authSalt, costs);
    const key = await argon2id(password, keySalt, costs);
    return {
        auth_verifier: authVerifier, auth_salt: bytesToHex(authSalt), key, key_salt: bytesToHex(keySalt),
        time_cost: costs.timeCost, memory_cost_kib: costs.memoryCostKib, parallelism: costs.parallelism,
    };
}
