import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// The module reads MetaList's mode state, which keeps its client id in browser storage.
function memoryStorage() {
    const entries = new Map();
    return {
        getItem: (key) => (entries.has(key) ? entries.get(key) : null),
        setItem: (key, value) => entries.set(key, String(value)),
        removeItem: (key) => entries.delete(key),
        clear: () => entries.clear(),
    };
}
globalThis.sessionStorage = memoryStorage();
globalThis.localStorage = memoryStorage();
const {
    insertPasswordPlan, pastePasswordPlan, passwordRegions,
} = await import('../../app/static/js/modules/mode-manager/services/password-insert-plan.js');

// Where a password goes in a note being edited, and its tag (docs/ui/content-formatting.md, "A
// password in a note's text"). The note closes right after it, so whatever these plans give must
// show as dots: each case checks the note as it ends up, not only what is typed.

const PASSWORD_LENGTH = 16;

// The note after a plan: its text, its tag bar, and what each of its password regions holds.
function after(plan, { text, tags }) {
    const nextText = `${text.slice(0, plan.at.start)}${plan.text}${text.slice(plan.at.end)}`;
    const nextTags = [tags, ...plan.addedTags].join(' ').trim();
    return { text: nextText, tags: nextTags, passwords: passwordRegions(nextText, nextTags).map(region => region.value) };
}

function assertPlan(plan, text, addedTags) {
    assert.deepEqual({ text: plan.text, addedTags: plan.addedTags }, { text, addedTags });
}

// `|` marks the caret, `<…>` the selection.
function note(marked, tags) {
    const caret = marked.indexOf('|');
    if (caret !== -1) return { text: marked.replace('|', ''), tags, start: caret, end: caret };
    const start = marked.indexOf('<');
    const end = marked.indexOf('>') - 1;
    if (start === -1 || end < start) throw new Error(`No caret or selection in: ${marked}`);
    return { text: marked.replace('<', '').replace('>', ''), tags, start, end };
}

function paste(password, where) {
    return pastePasswordPlan({ password, tagBarText: where.tags, contentText: where.text, isBlank: where.text.trim() === '', selection: { start: where.start, end: where.end } });
}

function insert(where, fitsSiteRules) {
    return insertPasswordPlan({ tagBarText: where.tags, contentText: where.text, isBlank: where.text.trim() === '', selection: { start: where.start, end: where.end }, fitsSiteRules, fillRandomValues: null });
}

test('in an empty note the password is the note, tagged @password', () => {
    const empty = note('|', 'bank');
    assertPlan(paste('hunter2', empty), 'hunter2', ['@password']);
    const made = insert(empty, true);
    assert.equal(made.text.length, PASSWORD_LENGTH);
    assert.deepEqual(made.addedTags, ['@password']);
});

test('in a password note it is plain text: the whole note shows as dots', () => {
    assertPlan(paste('hunter2', note('<old>', '@password')), 'hunter2', []);
    assertPlan(paste('hunter2', note('|', 'bank @password')), 'hunter2', []);
});

test('in a note with text it is a region of its own, its wrapper\'s tag added', () => {
    const login = note('Login: |', 'bank');
    const plan = paste('hunter2', login);
    assertPlan(plan, '{hunter2}', ['{@password}']);
    assert.deepEqual(after(plan, login), { text: 'Login: {hunter2}', tags: 'bank {@password}', passwords: ['hunter2'] });
});

test('a pasted password keeps every character: its wrapper is one that holds it whole', () => {
    const where = note('Login: | ok', '');
    // It would end a {…} early.
    assert.equal(paste('a}b', where).text, '[a}b]');
    for (const password of ['a}b', 'a{b', '}[(', 'x{{y[z(', 'ends)', '{starts', 'ends}', '<b>&amp;"\'']) {
        assert.deepEqual(after(paste(password, where), where).passwords, [password]);
    }
});

test('the page finds a note\'s password regions as the server draws them', () => {
    const cases = JSON.parse(readFileSync(new URL('../fixtures/password_regions.json', import.meta.url), 'utf8'));
    for (const { text, tags, passwords } of cases) {
        assert.deepEqual(passwordRegions(text, tags).map(region => region.value), passwords, text);
    }
});

test('a wrapper the note already gives @password is used again when it holds the password', () => {
    const where = note('PIN ((1234)) and |', '((@password))');
    assertPlan(paste('hunter2', where), '((hunter2))', []);
    // It would end the ((…)) early: another wrapper, beside the first.
    const plan = paste('a))b', where);
    assert.deepEqual(plan.addedTags, ['{@password}']);
    assert.deepEqual(after(plan, where).passwords, ['1234', 'a))b']);
});

test('over an old password inside its brackets, only the password changes', () => {
    const where = note('Login ((<old>)) ok', '((@password))');
    const plan = paste('hunter2', where);
    assertPlan(plan, 'hunter2', []);
    assert.equal(after(plan, where).text, 'Login ((hunter2)) ok');
    const made = insert(where, true);
    assert.equal(made.text.length, PASSWORD_LENGTH);
    assert.deepEqual(after(made, where).passwords, [made.text]);
});

test('a password its old brackets cannot hold gets brackets that can, the rest of the note as it was', () => {
    const where = note('Login {<old>} ok {pin}', '{@password}');
    const plan = paste('a}b', where);
    const { text, passwords } = after(plan, where);
    assert.equal(text, 'Login [a}b] ok {pin}');
    assert.deepEqual(plan.addedTags, ['[@password]']);
    assert.deepEqual(passwords, ['a}b', 'pin']);
});

test('nothing is typed where the password would show', () => {
    // Half of a region selected: what is left of its brackets would not hold the new one.
    assert.equal(paste('hunter2', note('Login ((o<ld)) ok>', '((@password))')), null);
    // Inside a format drawn as one piece, brackets are only text.
    for (const tag of ['@markdown', '@LaTeX', '@json', '@shell', '@mermaid', '@diff', '@chess']) {
        assert.equal(paste('hunter2', note('x [a | b] y', `[${tag}]`)), null, tag);
        assert.equal(insert(note('x [a | b] y', `[${tag}]`), true), null, tag);
        assert.notEqual(paste('hunter2', note('x [a b] | y', `[${tag}]`)), null, `after ${tag}`);
    }
    // A style around it hides it as anywhere.
    assert.equal(paste('hunter2', note('x [a | b] y', '[@red]')).text, '{hunter2}');
    // Every wrapper is taken.
    assert.equal(paste('hunter2', note('{ [ ( {{ [[ (( {{{ [[[ ((( |', '')), null);
});

test('a password in brackets never closed is hidden to the end, and typed plainly there', () => {
    const where = note('Login ((|', '((@password))');
    assertPlan(paste('hunter2', where), 'hunter2', []);
});

test('an inserted password follows the generator\'s Fit most sites\' rules', () => {
    const fits = /^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[!@#$])[A-Za-z0-9!@#$]{16}$/;
    const made = (fitsSiteRules) => Array.from({ length: 200 }, () => insert(note('|', ''), fitsSiteRules).text);
    assert.ok(made(true).every((password) => fits.test(password)));
    assert.ok(made(false).some((password) => !fits.test(password)));
});

test('an inserted password never holds its wrapper\'s characters', () => {
    for (let draw = 0; draw < 100; draw += 1) {
        const where = note('x |', '{@red} [@blue]');
        const plan = insert(where, draw % 2 === 0);
        assert.deepEqual(plan.addedTags, ['(@password)']);
        assert.deepEqual(after(plan, where).passwords, [plan.text.slice(1, -1)]);
        assert.ok(!/[()]/.test(plan.text.slice(1, -1)), plan.text);
    }
});

test('whatever brackets a password is made of, it ends up whole in one region or is refused', () => {
    // A fixed sequence, so a failure is the same every run.
    let seed = 7;
    const next = (count) => { seed = (seed * 48271) % 2147483647; return seed % count; };
    const alphabet = 'ab{}[]()';
    const places = [['Login | ok', ''], ['PIN ((12)) |', '((@password))'], ['Login {<old>} ok', '{@password}'], ['a [b] | (c)', '[@red]']];
    let refused = 0;
    for (let round = 0; round < 2000; round += 1) {
        const password = Array.from({ length: 1 + next(12) }, () => alphabet[next(alphabet.length)]).join('');
        const [marked, tags] = places[next(places.length)];
        const where = note(marked, tags);
        const plan = paste(password, where);
        if (plan === null) { refused += 1; continue; }
        assert.ok(after(plan, where).passwords.includes(password), `${password} in ${JSON.stringify(plan)}`);
    }
    assert.ok(refused < 200, `${refused} of 2000 refused`);
});
