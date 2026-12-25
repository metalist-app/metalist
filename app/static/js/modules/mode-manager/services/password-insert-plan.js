import { unusedStyleScopes } from './add-style-service.js';
import { INSERT_KINDS, PASSWORD_KIND, globalTags, wrappedTags } from './insert-format-plan.js';
import { DEFAULT_PASSWORD_CHARSET, DEFAULT_PASSWORD_LENGTH, generateRandomPassword, normalizePasswordCharset } from '../../password-generator.js';

// Where a password goes in the note being edited (docs/ui/content-formatting.md, "A password in a
// note's text"): Insert Password makes one, and one copied from the password generator is pasted.
// The note closes right after, so the password must show as dots wherever it lands. In a note
// with nothing in it, or a password note, it is the note's text (@password). Anywhere else it is a
// region (`((…))`, with `((@password))` in the tag bar), and each way to make one is checked as
// the server will draw it before it is used. No page needed, so it is tested on its own.

const PASSWORD_TAG = INSERT_KINDS[PASSWORD_KIND].tag;
// Formats drawn as one piece: inside `[…]` of `[@LaTeX]`, a password's brackets are only text, and
// it would show (tests/unit/test_password_regions_in_formats.py keeps this the server's list).
export const DRAWN_AS_ONE_PIECE = Object.freeze(['@markdown', '@latex', '@json', '@shell', '@mermaid', '@diff', '@chess']);
const REGEXP_SPECIAL_RE = /[\\^$.*+?()[\]{}|]/g;

// Where the runs of exactly the delimiter's length are, as the server counts one (_delimiter_run_re).
function runsOf(delimiter, text) {
    const character = delimiter[0].replace(REGEXP_SPECIAL_RE, '\\$&');
    const run = new RegExp(`(?<!${character})${character}{${delimiter.length}}(?!${character})`, 'g');
    return [...text.matchAll(run)].map((match) => match.index);
}

// The regions these wrappers make in the text, in order, found as the server finds them
// (scoped_password_regions). One never closed runs to the end.
function regionsOf(text, wrappers) {
    const delimiters = wrappers.map(({ open, close }) => ({ open, close, opens: runsOf(open, text), closes: runsOf(close, text) }));
    const regions = [];
    let from = 0;
    for (;;) {
        const openings = delimiters.flatMap((wrapper) => wrapper.opens.filter((start) => start >= from).map((start) => ({ ...wrapper, start })));
        if (openings.length === 0) return regions;
        const { open, close, closes, start } = openings.reduce((first, next) => (next.start < first.start ? next : first));
        const valueStart = start + open.length;
        const closings = closes.filter((index) => index >= valueStart);
        if (closings.length === 0) {
            regions.push({ start, valueStart, valueEnd: text.length, end: text.length, value: text.slice(valueStart), isClosed: false });
            return regions;
        }
        const [valueEnd] = closings;
        from = valueEnd + close.length;
        regions.push({ start, valueStart, valueEnd, end: from, value: text.slice(valueStart, valueEnd), isClosed: true });
    }
}

function passwordWrappers(tagBarText) {
    return wrappedTags(tagBarText).filter((wrapped) => wrapped.tag === PASSWORD_TAG);
}

/** The password regions of a note with this text and these tags. */
export function passwordRegions(text, tagBarText) {
    return regionsOf(text, passwordWrappers(tagBarText));
}

function holds(region, selection) {
    return selection.start >= region.valueStart && selection.end <= region.valueEnd;
}

function isInOnePiece(text, tagBarText, selection) {
    const wrappers = wrappedTags(tagBarText).filter((wrapped) => DRAWN_AS_ONE_PIECE.includes(wrapped.tag));
    return regionsOf(text, wrappers).some((region) => holds(region, selection));
}

// Whether the note drawn after the plan has a region holding exactly `value`, where it was put.
function showsAsDots({ plan, value, valueAt, text, tagBarText }) {
    const nextText = `${text.slice(0, plan.at.start)}${plan.text}${text.slice(plan.at.end)}`;
    const nextTags = [tagBarText, ...plan.addedTags].join(' ');
    return passwordRegions(nextText, nextTags).some((region) => region.valueStart === valueAt && region.value === value);
}

// A region of its own around `value`, in place of the text from `at.start` to `at.end`: in a
// wrapper the tag bar already gives @password, else in one nothing in the note uses.
function* regionPlans({ valueWithout, text, tagBarText, at }) {
    const own = passwordWrappers(tagBarText).map(({ open, close }) => ({ open, close, addedTags: [] }));
    const unused = unusedStyleScopes(text, tagBarText).map(({ openToken, closeToken }) => ({
        open: openToken, close: closeToken, addedTags: [`${openToken}${PASSWORD_TAG}${closeToken}`],
    }));
    for (const { open, close, addedTags } of [...own, ...unused]) {
        const value = valueWithout(open, close);
        yield { plan: { text: `${open}${value}${close}`, addedTags, at }, value, valueAt: at.start + open.length };
    }
}

/**
 * What to type for a password, over which part of `contentText`, and which tags to add: { text, at,
 * addedTags }. `at` is `selection` itself unless more than it is replaced. Null when the password
 * would show wherever it is put for this selection. `passwordWithout(open, close)`: the
 * password for a region in these delimiters.
 */
function planPassword({ passwordWithout, tagBarText, contentText, isBlank, selection }) {
    if (typeof tagBarText !== 'string' || typeof contentText !== 'string' || typeof isBlank !== 'boolean') {
        throw new Error('A password plan needs the tag bar, the text and whether the note is blank');
    }
    if (!Number.isInteger(selection.start) || !Number.isInteger(selection.end) || selection.end < selection.start) {
        throw new Error('A password plan needs the selection as offsets in the text');
    }
    if (globalTags(tagBarText).has(PASSWORD_TAG)) return { text: passwordWithout('', ''), addedTags: [], at: selection };
    if (isBlank) return { text: passwordWithout('', ''), addedTags: [PASSWORD_TAG], at: selection };
    if (isInOnePiece(contentText, tagBarText, selection)) return null;

    const shown = { text: contentText, tagBarText };
    const [around] = passwordRegions(contentText, tagBarText).filter((region) => holds(region, selection));
    if (around === undefined) {
        for (const candidate of regionPlans({ valueWithout: passwordWithout, text: contentText, tagBarText, at: selection })) {
            if (showsAsDots({ ...candidate, ...shown })) return candidate.plan;
        }
        return null;
    }
    // Inside a password's brackets already: only the password is typed, if they hold it.
    const before = contentText.slice(around.valueStart, selection.start);
    const after = contentText.slice(selection.end, around.valueEnd);
    const password = passwordWithout(contentText.slice(around.start, around.valueStart), contentText.slice(around.valueEnd, around.end));
    const inside = { plan: { text: password, addedTags: [], at: selection }, value: `${before}${password}${after}`, valueAt: around.valueStart };
    if (showsAsDots({ ...inside, ...shown })) return inside.plan;
    if (!around.isClosed) return null;
    const valueWithout = (open, close) => `${before}${passwordWithout(open, close)}${after}`;
    for (const candidate of regionPlans({ valueWithout, text: contentText, tagBarText, at: { start: around.start, end: around.end } })) {
        if (showsAsDots({ ...candidate, ...shown })) return candidate.plan;
    }
    return null;
}

// Insert Password: a new password, as the password generator makes one by default. A region's
// leaves out its wrapper's characters, which would end the region early.
export function insertPasswordPlan({ tagBarText, contentText, isBlank, selection, fillRandomValues }) {
    const passwordWithout = (open, close) => {
        const wrapperCharacters = new Set([...open, ...close]);
        const charset = Array.from(normalizePasswordCharset(DEFAULT_PASSWORD_CHARSET)).filter((character) => !wrapperCharacters.has(character)).join('');
        return generateRandomPassword(DEFAULT_PASSWORD_LENGTH, charset, fillRandomValues);
    };
    return planPassword({ passwordWithout, tagBarText, contentText, isBlank, selection });
}

// A password copied from the password generator and pasted: every character of it is kept.
export function pastePasswordPlan({ password, tagBarText, contentText, isBlank, selection }) {
    if (typeof password !== 'string' || password === '') throw new Error('pastePasswordPlan needs the password');
    return planPassword({ passwordWithout: () => password, tagBarText, contentText, isBlank, selection });
}
