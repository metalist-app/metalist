import { escapeHtml } from '../html-escape.js';
import { NotesAPI } from '../api-client.js';
import { NOTHING_MISSING, choiceCardsHtml, makeStep } from './import-wizard-steps.js';
import {
    CONFIRMED, EMBEDS_AS_COPIES, EMBEDS_AS_LINKS, FILES_INCLUDED, FILES_LEFT_OUT, FILE_PER_NOTE, LAYOUT_OUTLINE,
    METADATA_NONE, NOT_CONFIRMED, ONE_DOCUMENT, PASSWORDS_HIDDEN, PASSWORDS_INCLUDED, TAGS_LEFT_OUT, TAGS_SHOWN,
    counted, exportOptionParams, filesSentence, offersFilePerNote, questionApplies, summaryLines, validateExportSummary,
} from './markdown-export-choices.js';

// The Markdown export's walkthrough (docs/design/markdown-export.md, "The walkthrough"):
// one question to a screen, each with a default and, beside it, a few of the export's own
// notes as the file would have them. A question the export has nothing for is not asked. Then
// the name and the warning that the file is not encrypted, the export, and what it left out.

const NEXT = 'Next';
const NOTHING_TO_WIRE = () => {};
const PREVIEW_LOADING = '…';
const NOTHING_TO_SHOW = 'Nothing in this export shows this choice.';
const PLAINTEXT_WARNING = 'This export is not encrypted. Anyone with the file can read it.';
const PASSWORDS_WARNING = 'This export is not encrypted. Anyone with the file can read it, including your passwords.';
const UNCONFIRMED_PASSWORDS = 'Confirm that your passwords go into the file as plain text, or leave them hidden.';

const LAYOUTS = [
    { value: LAYOUT_OUTLINE, title: 'Outline', badge: 'Recommended', text: 'Every note a list item, nested as in MetaList. Keeps any depth and reads the same in every app.' },
    { value: 'document', title: 'Document', badge: '', text: 'A note with notes under it becomes a heading, the others paragraphs. Below six levels it goes on as a list.' },
    { value: 'paragraphs', title: 'Plain paragraphs', badge: '', text: 'One note after another. The nesting is not shown.' },
];
const TAGS = [
    { value: TAGS_SHOWN, title: 'Tags after each note', badge: '', text: 'As #tags on the note\'s first line, without their values. Each note has only its own.' },
    { value: TAGS_LEFT_OUT, title: 'No tags', badge: '', text: '' },
];
const HIDDEN = [
    { value: METADATA_NONE, title: 'Nothing extra', badge: '', text: 'The file holds only what you see.' },
    { value: 'dates', title: 'Dates', badge: '', text: 'When each note was made and last changed.' },
    { value: 'dates_and_tags', title: 'Dates and tags', badge: '', text: 'Also every tag with its values, as MetaList writes them.' },
];
const EMBEDS = [
    { value: EMBEDS_AS_LINKS, title: 'A link', badge: 'Recommended', text: 'A link to the note where it was embedded. Standard Markdown cannot show one note inside another.' },
    { value: EMBEDS_AS_COPIES, title: 'A copy', badge: '', text: 'The embedded note written out in each place: a note embedded in seven places is written seven times.' },
];
const FILES = [
    { value: FILES_INCLUDED, title: 'With the files', badge: '', text: 'A .zip: the document, and the files in a folder beside it.' },
    { value: FILES_LEFT_OUT, title: 'Notes only', badge: '', text: 'One text file. Where a file was, its name stays.' },
];
const PASSWORDS = [
    { value: PASSWORDS_HIDDEN, title: 'Hidden', badge: 'Recommended', text: 'Written as dots, as MetaList shows them.' },
    { value: PASSWORDS_INCLUDED, title: 'Included', badge: '', text: 'Written out as plain text.' },
];
const DOCUMENTS = [
    { value: ONE_DOCUMENT, title: 'One document', badge: 'Recommended', text: 'Every note in one file, in your order.' },
    { value: FILE_PER_NOTE, title: 'A file for each note at the top', badge: '', text: 'Each named from its note\'s first line. Files sort by name, so your order is not kept: good for a journal whose entries start with their date.' },
];

function previewHtml() {
    return `<div class="wizard-sample wizard-export-sample">
        <div class="wizard-caption">In the file</div>
        <pre class="wizard-export-preview" data-export-preview>${PREVIEW_LOADING}</pre>
    </div>`;
}

// The preview beside a choice: a few of the export's own notes as the choices so far would
// write them. An answer that arrives after the screen moved on is dropped.
async function loadPreview(screen, wizard, focus) {
    const preview = screen.querySelector('[data-export-preview]');
    const generation = wizard.openGeneration;
    const choices = wizard.choices;
    const markdown = await NotesAPI.fetchMarkdownExportPreview(choices.noteId, exportOptionParams(choices), focus);
    if (!wizard.isCurrentOpen(generation) || !preview.isConnected) return;
    preview.textContent = markdown === '' ? NOTHING_TO_SHOW : markdown;
}

function questionStep({ key, label, title, intro, focus, body }) {
    return makeStep({
        key, label, title, intro, nextLabel: NEXT, isAction: false,
        applies: (choices) => questionApplies(key, choices.facts),
        render: (choices) => `<div class="wizard-split is-choices-wide"><div>${body(choices)}</div>${previewHtml()}</div>`,
        wire: (screen, wizard) => { void loadPreview(screen, wizard, focus); },
        onChoice: null, onNext: null, problems: null, missing: NOTHING_MISSING,
    });
}

function passwordsBody(choices) {
    let confirm = '';
    if (choices.passwords === PASSWORDS_INCLUDED) {
        confirm = `<p class="wizard-warning">${escapeHtml(PASSWORDS_WARNING)}</p>
            ${choiceCardsHtml('passwordsConfirmed', choices.passwordsConfirmed, [
        { value: CONFIRMED, title: 'Yes, write my passwords into the file', badge: '', text: '' },
        { value: NOT_CONFIRMED, title: 'Not yet', badge: '', text: '' },
    ], 'pair')}`;
    }
    return `<p class="wizard-note">${escapeHtml(counted(choices.facts.password_count, 'note holds a password', 'notes hold a password'))}.</p>
        ${choiceCardsHtml('passwords', choices.passwords, PASSWORDS, 'stacked')}${confirm}`;
}

function saveBody(choices) {
    let documents = '';
    if (offersFilePerNote(choices.facts)) {
        documents = choiceCardsHtml('documents', choices.documents, DOCUMENTS, 'stacked');
    }
    let warning = PLAINTEXT_WARNING;
    if (exportOptionParams(choices).includes_passwords === 'true') warning = PASSWORDS_WARNING;
    return `
        <label class="wizard-field"><span>Title</span>
            <input type="text" class="wizard-input" data-wizard-focus data-export-title value="${escapeHtml(choices.title)}" autocomplete="off"></label>
        ${documents}
        <p class="wizard-warning">${escapeHtml(warning)}</p>`;
}

function summaryHtml(choices) {
    const { saved, differently } = summaryLines(validateExportSummary(choices.summary), choices.savedAs);
    let list = '<p class="wizard-note">Nothing was left out.</p>';
    if (differently.length > 0) {
        list = `<p class="wizard-note">Written differently, or left out:</p>
            <ul class="wizard-export-left-out">${differently.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`;
    }
    return `<p class="wizard-export-saved">${escapeHtml(saved)}</p>${list}`;
}

function saveFile(blob, filename) {
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

// The export itself: asked for, saved as a file, and its summary kept for the last screen.
async function runExport(wizard) {
    const generation = wizard.openGeneration;
    const choices = wizard.choices;
    const exported = await NotesAPI.fetchMarkdownExport(choices.noteId, exportOptionParams(choices), choices.title);
    if (!wizard.isCurrentOpen(generation)) return;
    saveFile(exported.blob, exported.filename);
    wizard.chooseMany({ summary: validateExportSummary(exported.summary), savedAs: exported.filename });
    wizard.next();
}

export function markdownExportSteps() {
    return [
        questionStep({
            key: 'layout', label: 'Layout', title: 'How should your notes be laid out?',
            intro: 'Markdown shows nesting only with lists and headings.',
            focus: 'children', body: (choices) => choiceCardsHtml('layout', choices.layout, LAYOUTS, 'stacked'),
        }),
        questionStep({
            key: 'tags', label: 'Tags', title: 'What about tags and dates?',
            intro: 'What is stored out of sight goes in comments: a Markdown app does not show them, a plain text editor does.',
            focus: 'tags',
            body: (choices) => `${choiceCardsHtml('tags', choices.tags, TAGS, 'pair')}
                <div class="wizard-caption">Also store, out of sight in the file</div>
                ${choiceCardsHtml('hiddenMetadata', choices.hiddenMetadata, HIDDEN, 'compact')}`,
        }),
        questionStep({
            key: 'embeds', label: 'Embeds', title: 'What becomes of an embedded note?',
            intro: '', focus: 'embeds',
            body: (choices) => `<p class="wizard-note">${escapeHtml(counted(choices.facts.embed_count, 'note is embedded in another', 'notes are embedded in others'))}.</p>
                ${choiceCardsHtml('embeds', choices.embeds, EMBEDS, 'stacked')}`,
        }),
        questionStep({
            key: 'files', label: 'Files', title: 'Should the files come along?',
            intro: '', focus: 'files',
            body: (choices) => `<p class="wizard-note">${escapeHtml(filesSentence(choices.facts))}</p>
                ${choiceCardsHtml('files', choices.files, FILES, 'stacked')}`,
        }),
        makeStep({
            key: 'passwords', label: 'Passwords', title: 'What about your passwords?', intro: '', nextLabel: NEXT,
            isAction: false, applies: (choices) => questionApplies('passwords', choices.facts),
            render: (choices) => `<div class="wizard-split is-choices-wide"><div>${passwordsBody(choices)}</div>${previewHtml()}</div>`,
            wire: (screen, wizard) => { void loadPreview(screen, wizard, 'passwords'); },
            onChoice: (screen, key, value, wizard) => {
                // Hidden again, or included anew: the confirmation starts over.
                if (key === 'passwords') wizard.choose('passwordsConfirmed', NOT_CONFIRMED);
                wizard.redrawScreen();
            },
            onNext: null, problems: null,
            missing: (choices) => {
                if (choices.passwords === PASSWORDS_INCLUDED && choices.passwordsConfirmed !== CONFIRMED) return UNCONFIRMED_PASSWORDS;
                return '';
            },
        }),
        makeStep({
            key: 'save', label: 'Save', title: 'Name it and save', intro: '', nextLabel: NEXT, isAction: false,
            applies: (choices) => questionApplies('save', choices.facts),
            render: (choices) => saveBody(choices),
            wire: (screen, wizard) => {
                const title = screen.querySelector('[data-export-title]');
                title.oninput = () => wizard.choose('title', title.value);
            },
            onChoice: null, onNext: null, problems: null, missing: NOTHING_MISSING,
        }),
        makeStep({
            key: 'run', label: 'Export', title: 'Exporting', intro: '', nextLabel: NEXT, isAction: true,
            applies: () => true,
            render: () => '<div class="wizard-import-progress is-indeterminate"><div class="wizard-progress-fill"></div></div>',
            wire: (screen, wizard) => { void runExport(wizard); },
            onChoice: null, onNext: null, problems: null, missing: NOTHING_MISSING,
        }),
        makeStep({
            key: 'done', label: 'Done', title: 'Exported', intro: '', nextLabel: 'Done', isAction: false,
            applies: () => true,
            render: (choices) => summaryHtml(choices),
            wire: NOTHING_TO_WIRE, onChoice: null, onNext: null, problems: null, missing: NOTHING_MISSING,
        }),
    ];
}
