// The Markdown export's choices (docs/design/markdown-export.md, "The walkthrough"): every
// question's default, which questions an export has (no embeds, no question about embeds),
// what the server is asked for, and what the last screen says was left out. No DOM here.

import { formatByteSize } from '../byte-sizes.js';

export const LAYOUT_OUTLINE = 'outline';
export const TAGS_SHOWN = 'shown';
export const TAGS_LEFT_OUT = 'left-out';
export const METADATA_NONE = 'none';
export const EMBEDS_AS_LINKS = 'links';
export const EMBEDS_AS_COPIES = 'copies';
export const FILES_INCLUDED = 'included';
export const FILES_LEFT_OUT = 'left-out';
export const PASSWORDS_HIDDEN = 'hidden';
export const PASSWORDS_INCLUDED = 'included';
export const NOT_CONFIRMED = 'no';
export const CONFIRMED = 'yes';
export const ONE_DOCUMENT = 'one';
export const FILE_PER_NOTE = 'each';

const FACT_FIELDS = [
    'root_count', 'note_count', 'notes_with_children', 'tagged_notes', 'embed_count', 'password_count',
    'file_count', 'file_bytes', 'inline_image_count',
];

export function validateExportFacts(facts) {
    if (!facts || typeof facts !== 'object' || typeof facts.title !== 'string') {
        throw new Error('Markdown export facts must be an object with the export\'s title');
    }
    for (const field of FACT_FIELDS) {
        if (!Number.isInteger(facts[field]) || facts[field] < 0) {
            throw new Error(`Markdown export facts ${field} must be a count`);
        }
    }
    return facts;
}

/** Every question's default, for an export of noteId (null: the view) that holds facts. */
export function markdownExportChoices(noteId, facts) {
    validateExportFacts(facts);
    if (noteId !== null && (typeof noteId !== 'string' || noteId === '')) {
        throw new Error('A Markdown export is of a note or, with null, of the view');
    }
    return {
        noteId, facts, title: facts.title,
        layout: LAYOUT_OUTLINE, tags: TAGS_SHOWN, hiddenMetadata: METADATA_NONE, embeds: EMBEDS_AS_LINKS,
        files: FILES_INCLUDED, passwords: PASSWORDS_HIDDEN, passwordsConfirmed: NOT_CONFIRMED,
        documents: ONE_DOCUMENT, savedAs: '', summary: null,
    };
}

/** Which questions this export has: one that would change nothing is not asked. */
export function questionApplies(question, facts) {
    const applies = {
        layout: true,
        tags: facts.note_count > 0,
        embeds: facts.embed_count > 0,
        files: facts.file_count + facts.inline_image_count > 0,
        passwords: facts.password_count > 0,
        save: true,
    };
    if (!Object.hasOwn(applies, question)) {
        throw new Error(`Unknown Markdown export question: ${question}`);
    }
    return applies[question];
}

/** Whether one file per note at the top can be chosen: with one such note it is one file anyway. */
export function offersFilePerNote(facts) {
    return facts.root_count > 1;
}

function flag(isOn) {
    return isOn ? 'true' : 'false';
}

/** The choices as the server's query parameters. */
export function exportOptionParams(choices) {
    return {
        layout: choices.layout,
        shows_tags: flag(choices.tags === TAGS_SHOWN),
        hidden_metadata: choices.hiddenMetadata,
        copies_embeds: flag(choices.embeds === EMBEDS_AS_COPIES),
        one_file_per_root: flag(choices.documents === FILE_PER_NOTE && offersFilePerNote(choices.facts)),
        includes_files: flag(choices.files === FILES_INCLUDED),
        includes_passwords: flag(choices.passwords === PASSWORDS_INCLUDED && choices.passwordsConfirmed === CONFIRMED),
    };
}

export function counted(count, one, several) {
    if (count === 1) return `1 ${one}`;
    return `${count.toLocaleString('en-US')} ${several}`;
}

/** What the Files question says the export's files come to. */
export function filesSentence(facts) {
    const parts = [];
    if (facts.file_count > 0) parts.push(`${counted(facts.file_count, 'file', 'files')} (${formatByteSize(facts.file_bytes)})`);
    if (facts.inline_image_count > 0) parts.push(counted(facts.inline_image_count, 'picture held in a note', 'pictures held in notes'));
    return `This export has ${parts.join(' and ')}.`;
}

// What was left out, in the order the summary lists it: [kind, one, several].
const LEFT_OUT = [
    ['color', 'colour, written as plain text', 'colours, written as plain text'],
    ['font', 'font, written as plain text', 'fonts, written as plain text'],
    ['size', 'size (of text or a picture), written at its usual size', 'sizes (of text or pictures), written at their usual size'],
    ['link_outside', 'link to a note that is not in this export, written as its text', 'links to notes that are not in this export, written as their text'],
    ['missing_note', 'link to a note that no longer exists', 'links to notes that no longer exist'],
    ['image_left_out', 'picture left out', 'pictures left out'],
    ['file_left_out', 'file left out (its name stays)', 'files left out (their names stay)'],
    ['not_converted', 'thing Markdown cannot draw (a chess board), described in words', 'things Markdown cannot draw (chess boards), described in words'],
];

export function validateExportSummary(summary) {
    if (!summary || typeof summary !== 'object' || !summary.left_out || typeof summary.left_out !== 'object'
        || !Array.isArray(summary.tags_not_standard)) {
        throw new Error('A Markdown export\'s summary says what was left out and which tags are not standard');
    }
    for (const field of ['note_count', 'document_count', 'file_count', 'file_bytes', 'rule_count']) {
        if (!Number.isInteger(summary[field]) || summary[field] < 0) {
            throw new Error(`A Markdown export's summary ${field} must be a count`);
        }
    }
    return summary;
}

/** The last screen: what was saved, then each thing left out or written differently. */
export function summaryLines(summary, savedAs) {
    validateExportSummary(summary);
    let saved = `${counted(summary.note_count, 'note', 'notes')} saved as ${savedAs}`;
    if (summary.document_count > 1) saved += `, in ${counted(summary.document_count, 'file', 'files')}`;
    if (summary.file_count > 0) saved += `, with ${counted(summary.file_count, 'file', 'files')} beside them (${formatByteSize(summary.file_bytes)})`;
    // The rules about the export's own tags, written after the notes or as a file beside them.
    if (summary.rule_count > 0) saved += `, and ${counted(summary.rule_count, 'tag rule', 'tag rules')}`;
    const differently = [];
    for (const [kind, one, several] of LEFT_OUT) {
        if (Object.hasOwn(summary.left_out, kind)) differently.push(counted(summary.left_out[kind], one, several));
    }
    if (summary.tags_not_standard.length > 0) {
        const tags = summary.tags_not_standard.map((tag) => `#${tag}`).join(', ');
        differently.push(`${counted(summary.tags_not_standard.length, 'tag', 'tags')} other apps may not read as a tag: ${tags}`);
    }
    return { saved: `${saved}.`, differently };
}
