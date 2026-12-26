export const DEFAULT_PASSWORD_LENGTH = 16;
export const DEFAULT_PASSWORD_CHARSET = `abcdefghijklmnopqrstuvwxyz
ABCDEFGHIJKLMNOPQRSTUVWXYZ
0123456789
@%+\\/\'!#$^?:,.(){}[]~`;
// The symbols sites' published rules accept most often, for "Fit most sites' rules".
const SITE_SYMBOLS = '!@#$';
const CHARACTERS_BEFORE_THIRD = 2;
// Random values drawn per missing character, so rejected (biased) samples rarely need another round.
const RANDOM_SAMPLES_PER_CHARACTER = 2;
// Distinct values one Uint32Array sample can take (2**32).
const UINT32_VALUE_COUNT = 0x100000000;

function resolveRandomValuesFunction(fillRandomValues) {
    if (typeof fillRandomValues === 'function') {
        return fillRandomValues;
    }
    const cryptoObject = globalThis.crypto;
    if (!cryptoObject || typeof cryptoObject.getRandomValues !== 'function') {
        throw new Error('Secure random source unavailable');
    }
    return (buffer) => cryptoObject.getRandomValues(buffer);
}

export function normalizePasswordCharset(rawCharsetInput) {
    if (typeof rawCharsetInput !== 'string') {
        throw new Error('normalizePasswordCharset requires string input');
    }

    const withoutCarriageReturns = rawCharsetInput.replace(/\r/g, '');
    let normalized = '';
    for (const character of withoutCarriageReturns) {
        if (character === '\n') {
            continue;
        }
        normalized += character;
    }

    if (normalized.length === 0) {
        throw new Error('Character set must not be empty');
    }
    return Array.from(new Set(normalized)).join('');
}

// `count` indexes below `size`, each equally likely: samples past the largest multiple of
// `size` are dropped, so no index is favoured (no modulo bias).
export function pickRandomIndexes(count, size, fillRandomValues) {
    if (!Number.isInteger(count) || count <= 0) {
        throw new Error('count must be a positive integer');
    }
    if (!Number.isInteger(size) || size <= 0 || size > UINT32_VALUE_COUNT) {
        throw new Error('size must be a positive integer no larger than 2**32');
    }
    const randomValues = resolveRandomValuesFunction(fillRandomValues);
    const unbiasedUpperBound = Math.floor(UINT32_VALUE_COUNT / size) * size;
    const indexes = [];
    while (indexes.length < count) {
        const randomBuffer = new Uint32Array((count - indexes.length) * RANDOM_SAMPLES_PER_CHARACTER);
        randomValues(randomBuffer);
        for (const value of randomBuffer) {
            if (value >= unbiasedUpperBound) {
                continue;
            }
            indexes.push(value % size);
            if (indexes.length === count) {
                return indexes;
            }
        }
    }
    return indexes;
}

export function generateRandomPassword(length, charset, fillRandomValues) {
    if (!Number.isInteger(length) || length <= 0) {
        throw new Error('length must be a positive integer');
    }
    if (typeof charset !== 'string' || charset.length === 0) {
        throw new Error('charset must be a non-empty string');
    }

    const characters = Array.from(normalizePasswordCharset(charset));
    if (characters.length === 0) {
        throw new Error('charset must contain at least one character');
    }

    return pickRandomIndexes(length, characters.length, fillRandomValues).map((index) => characters[index]).join('');
}

function pickOne(options, fillRandomValues) {
    const [index] = pickRandomIndexes(1, options.length, fillRandomValues);
    return options[index];
}

function shuffled(items, fillRandomValues) {
    const remaining = [...items];
    return items.map(() => {
        const [index] = pickRandomIndexes(1, remaining.length, fillRandomValues);
        const [taken] = remaining.splice(index, 1);
        return taken;
    });
}

function charsetLines(charset) {
    return charset.replace(/\r/g, '').split('\n').filter((line) => line !== '').map((line) => Array.from(new Set(line)));
}

// Whether `next` would be the third in a row the same (111, aAa) or in sequence (123, cba).
function isThirdInARow(password, next) {
    const before = password.slice(-CHARACTERS_BEFORE_THIRD);
    if (before.length < CHARACTERS_BEFORE_THIRD) return false;
    const [first, second, third] = [...before, next].map((character) => character.toLowerCase().codePointAt(0));
    return Math.abs(second - first) <= 1 && third - second === second - first;
}

/**
 * A password most sites take: at least one character from each line of `charset`, the rest from
 * all of it, in random order, and no three in a row the same or in sequence. The length comes
 * first: with more lines than characters none is sure of one, and a set with nothing else to
 * give (`a`) repeats.
 */
export function generatePasswordForSites(length, charset, fillRandomValues) {
    if (!Number.isInteger(length) || length <= 0) {
        throw new Error('length must be a positive integer');
    }

    const wholeSet = Array.from(normalizePasswordCharset(charset));
    const lines = charsetLines(charset);
    const sources = Array.from({ length }, () => wholeSet);
    if (lines.length <= length) sources.splice(0, lines.length, ...lines);

    const password = [];
    for (const source of shuffled(sources, fillRandomValues)) {
        const varied = source.filter((character) => !isThirdInARow(password, character));
        password.push(pickOne(varied.length === 0 ? source : varied, fillRandomValues));
    }
    return password.join('');
}

function withLine(charset, line, replacement) {
    return charset.split('\n').map((each) => (each === line ? replacement : each)).join('\n');
}

// The set with the default's symbols changed for the ones most sites take, and back. Any other
// line is the user's own and stays.
export function charsetForSites(charset) {
    return withLine(charset, DEFAULT_PASSWORD_CHARSET.split('\n').at(-1), SITE_SYMBOLS);
}

export function charsetWithAllSymbols(charset) {
    return withLine(charset, SITE_SYMBOLS, DEFAULT_PASSWORD_CHARSET.split('\n').at(-1));
}

/** The set the generator starts with, with "Fit most sites' rules" on or off. */
export function defaultCharset(fitsSiteRules) {
    return fitsSiteRules ? charsetForSites(DEFAULT_PASSWORD_CHARSET) : DEFAULT_PASSWORD_CHARSET;
}

/**
 * A password as the generator makes one by default, without the characters in `leftOut` (a
 * region's brackets, which would end it early).
 */
export function newPassword({ fitsSiteRules, leftOut, fillRandomValues }) {
    const generate = fitsSiteRules ? generatePasswordForSites : generateRandomPassword;
    const charset = Array.from(defaultCharset(fitsSiteRules)).filter((character) => !leftOut.has(character)).join('');
    return generate(DEFAULT_PASSWORD_LENGTH, charset, fillRandomValues);
}
