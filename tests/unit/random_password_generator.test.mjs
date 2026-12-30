import assert from 'node:assert/strict';
import test from 'node:test';

import {
    DEFAULT_PASSWORD_CHARSET,
    DEFAULT_PASSWORD_LENGTH,
    charsetForSites,
    charsetWithAllSymbols,
    defaultCharset,
    generatePasswordForSites,
    generateRandomPassword,
    newPassword,
    normalizePasswordCharset,
} from '../../app/static/js/modules/password-generator.js';

test('normalizePasswordCharset strips newline separators', () => {
    const normalized = normalizePasswordCharset('abc\nXYZ\r\n123');
    assert.equal(normalized, 'abcXYZ123');
});

test('normalizePasswordCharset removes duplicate code points in first-seen order', () => {
    assert.equal(normalizePasswordCharset('a😀a\nb😀\r\nb'), 'a😀b');
});

test('generation gives duplicate alphabet entries no extra weight', () => {
    const password = generateRandomPassword(6, 'aaabbc', (buffer) => {
        buffer.forEach((_value, index) => { buffer[index] = index; });
    });
    assert.equal(password, 'abcabc');
});

for (const charset of ['😀', 'a😀😎']) {
    for (const length of [1, 3, 4, 5]) {
        test(`generation counts Unicode code points: ${JSON.stringify(charset)}, length ${length}`, () => {
            const password = generateRandomPassword(length, charset, (buffer) => {
                buffer.forEach((_value, index) => { buffer[index] = index; });
            });
            const characters = Array.from(password);
            assert.equal(characters.length, length);
            assert.ok(characters.every(character => Array.from(charset).includes(character)));
        });
    }
}

test('rejection sampling skips the biased tail before selecting characters', () => {
    const password = generateRandomPassword(3, 'abc', (buffer) => {
        buffer.fill(0xffffffff);
        buffer.set([0xffffffff, 0, 1, 2]);
    });
    assert.equal(password, 'abc');
});

test('generateRandomPassword uses provided random source deterministically', () => {
    const deterministicRandom = (buffer) => {
        for (let index = 0; index < buffer.length; index += 1) {
            buffer[index] = index;
        }
        return buffer;
    };

    const password = generateRandomPassword(6, 'abc', deterministicRandom);
    assert.equal(password, 'abcabc');
});

// "Fit most sites' rules": what sites ask of a password (the maintainer's bank, 2026-12-25): a letter, a number, one of a few
// symbols, and no three characters the same or in sequence.
const MANY = 3000;
const SITE_CHARSET = charsetForSites(DEFAULT_PASSWORD_CHARSET);

function isInARow(password) {
    const codes = Array.from(password.toLowerCase()).map((character) => character.codePointAt(0));
    return codes.some((code, index) => index >= 2 && code - codes[index - 1] === codes[index - 1] - codes[index - 2]
        && Math.abs(code - codes[index - 1]) <= 1);
}

test('every password has a character from each line of its set', () => {
    const lines = SITE_CHARSET.split('\n');
    assert.equal(lines.length, 4);
    for (const length of [4, DEFAULT_PASSWORD_LENGTH]) {
        for (let made = 0; made < MANY; made += 1) {
            const password = generatePasswordForSites(length, SITE_CHARSET, null);
            assert.equal(password.length, length);
            assert.ok(lines.every((line) => [...password].some((character) => line.includes(character))), `${password} misses a line`);
        }
    }
});

test('the character each line is sure of can be anywhere in the password', () => {
    const starts = new Set();
    for (let made = 0; made < MANY; made += 1) {
        starts.add([...generatePasswordForSites(DEFAULT_PASSWORD_LENGTH, 'aeimquy\n!', null)].indexOf('!'));
    }
    assert.equal(starts.size, DEFAULT_PASSWORD_LENGTH);
});

test('no three characters in a row are the same or in sequence, up or down, in either case', () => {
    assert.ok(['x111y', 'xaaay', 'x123y', 'xabcy', 'x321y', 'xaBCy'].every(isInARow));
    for (const charset of [SITE_CHARSET, '0123456789', 'abcABC']) {
        for (let made = 0; made < MANY; made += 1) {
            const password = generatePasswordForSites(DEFAULT_PASSWORD_LENGTH, charset, null);
            assert.ok(!isInARow(password), password);
        }
    }
});

test('a line deleted from the set leaves its characters out', () => {
    for (let made = 0; made < MANY; made += 1) {
        const password = generatePasswordForSites(DEFAULT_PASSWORD_LENGTH, 'abcdefghijkl\n0123456789', null);
        assert.match(password, /^(?=.*[a-l])(?=.*[0-9])[a-l0-9]{16}$/);
    }
});

test('a password shorter than its set has lines draws from the whole set', () => {
    const drawn = new Set();
    for (let made = 0; made < MANY; made += 1) drawn.add(generatePasswordForSites(1, 'a\nb\r\n\nc', null));
    assert.deepEqual([...drawn].sort(), ['a', 'b', 'c']);
});

test('fitting sites changes the default symbols for the ones most sites take, and back', () => {
    const lines = DEFAULT_PASSWORD_CHARSET.split('\n');
    assert.deepEqual(SITE_CHARSET.split('\n'), [...lines.slice(0, 3), '!@#$']);
    assert.equal(charsetWithAllSymbols(SITE_CHARSET), DEFAULT_PASSWORD_CHARSET);
});

test('fitting sites leaves a set the user typed as it is', () => {
    for (const typed of ['abc\n-_', DEFAULT_PASSWORD_CHARSET.split('\n').slice(0, 3).join('\n'), '']) {
        assert.equal(charsetForSites(typed), typed);
        assert.equal(charsetWithAllSymbols(typed), typed);
    }
});

test('without it a password is drawn from the whole set with no rule', () => {
    const passwords = Array.from({ length: MANY }, () => generateRandomPassword(DEFAULT_PASSWORD_LENGTH, DEFAULT_PASSWORD_CHARSET, null));
    assert.ok(passwords.some((password) => !/[0-9]/.test(password)), 'some have no digit');
    assert.ok(passwords.some(isInARow), 'some have three in a row');
    assert.equal(new Set(passwords.join('')).size, normalizePasswordCharset(DEFAULT_PASSWORD_CHARSET).length);
});

// Insert Password and the audit's Replace…, which follow the generator's remembered checkbox.
test('a new password fits site rules when they are on, and is completely random when they are off', () => {
    assert.equal(defaultCharset(true), SITE_CHARSET);
    assert.equal(defaultCharset(false), DEFAULT_PASSWORD_CHARSET);
    const make = (fitsSiteRules) => Array.from({ length: MANY }, () => newPassword({ fitsSiteRules, leftOut: new Set(), fillRandomValues: null }));
    assert.ok(make(true).every((password) => /^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[!@#$])[A-Za-z0-9!@#$]{16}$/.test(password) && !isInARow(password)));
    const random = make(false);
    assert.ok(random.every((password) => password.length === DEFAULT_PASSWORD_LENGTH));
    assert.equal(new Set(random.join('')).size, normalizePasswordCharset(DEFAULT_PASSWORD_CHARSET).length);
});

test('a new password leaves out the characters it is told to, with site rules or without', () => {
    for (const fitsSiteRules of [true, false]) {
        const made = Array.from({ length: MANY }, () => newPassword({ fitsSiteRules, leftOut: new Set(['(', ')', '$', '7']), fillRandomValues: null }));
        assert.ok(made.every((password) => password.length === DEFAULT_PASSWORD_LENGTH && !/[()$7]/.test(password)));
    }
});

test('generateRandomPassword rejects invalid length', () => {
    assert.throws(
        () => generateRandomPassword(0, 'abc', () => new Uint32Array(0)),
        /length must be a positive integer/,
    );
});

test('generateRandomPassword rejects empty charset', () => {
    assert.throws(
        () => generateRandomPassword(8, '', () => new Uint32Array(0)),
        /charset must be a non-empty string/,
    );
});
