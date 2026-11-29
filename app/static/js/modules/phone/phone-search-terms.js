// On the phone a tap on a tag, in the search bar or in a note's tag bar, selects the whole tag:
// one press of delete removes it, and typing replaces it (phone-same-app.md §4; tags stay plain
// text, not pills). A term is a run of non-space text (a quoted value kept whole:
// author="Le Guin"), or a quoted phrase kept whole; a leading minus belongs to it.

import { tokenEnd } from '../quoted-values.js';

const EXCLUSION_PREFIX = '-';
const QUOTES = new Set(['"', "'"]);
// A tap between terms, or on an empty field: no term to select.
export const NO_TERM = null;

function termEnd(text, start) {
    let index = start;
    if (text[index] === EXCLUSION_PREFIX) {
        index += 1;
    }
    if (QUOTES.has(text[index])) {
        const closing = text.indexOf(text[index], index + 1);
        if (closing !== -1) {
            return closing + 1;
        }
    }
    return tokenEnd(text, index);
}

// The term the caret is in or touches (a tap at a term's end is on it), as {start, end}.
export function termBoundsAt(text, caret) {
    if (typeof text !== 'string') {
        throw new Error('A field holds text');
    }
    if (!Number.isInteger(caret) || caret < 0 || caret > text.length) {
        throw new Error(`The caret ${caret} is not in the text`);
    }
    let index = 0;
    while (index < text.length) {
        if (/\s/u.test(text[index])) {
            index += 1;
            continue;
        }
        const end = termEnd(text, index);
        if (caret >= index && caret <= end) {
            return { start: index, end };
        }
        index = end;
    }
    return NO_TERM;
}
