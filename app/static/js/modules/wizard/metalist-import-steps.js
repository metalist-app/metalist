import { escapeHtml } from '../html-escape.js';
import { NotesAPI } from '../api-client.js';
import { choiceCardsHtml } from './choice-cards.js';
import { FILE_KINDS } from './export-file.js';

// Importing a MetaList export (docs/design/metalist-html-exchange.md §2): what to import,
// how its tags are named, and what happens to the notes the vault already has. Every count here
// is the server's (import_metalist_export.summarize); the import itself does exactly what the
// Summary says (import_metalist_export._plan).

const NONE = 0;
const SINGLE = 1;
// The overlap is asked again once typing pauses this long (as Replace Text's count is).
const NAMING_CHECK_PAUSE_MS = 200;
const NAMING_TEXT_RE = /^[^\s"]+$/;

// import_metalist_export.py's LEVELS, NAMINGS and AGAIN_CHOICES.
export const LEVELS = Object.freeze({ NOTES: 'notes', TAGS: 'tags', RULES: 'rules' });
export const NAMINGS = Object.freeze({ AS_IS: 'as-is', PREFIX: 'prefix', SUFFIX: 'suffix' });
export const AGAIN = Object.freeze({ KEEP: 'keep', REPLACE: 'replace', REPLACE_EDITED: 'replace-edited' });
const FOLDER_END = '/';

function countedWord(count, one, several) {
    return `${count.toLocaleString()} ${count === SINGLE ? one : several}`;
}

/** The import's MetaList choices, before a file is chosen. */
export function metalistChoices() {
    return {
        // What the server read of the export (summarize), null until one is chosen, and the
        // holding folder it waits in.
        metalist: null, metalistUploadId: '',
        // What to import: the most the file carries, at first (the maintainer: "I want 100% of
        // every detail of everything to be preserved").
        metalistLevel: LEVELS.TAGS,
        metalistNaming: NAMINGS.AS_IS, metalistNamingText: '',
        // The overlap for the naming last asked about ({ naming, namingText, overlappingTags,
        // overlappingTagCount }), null for the file's own (as they are).
        metalistOverlap: null,
        // Notes already here: kept beside the incoming ones at first (nothing is lost without a click).
        metalistAgain: AGAIN.KEEP, metalistReplacesEdited: false,
    };
}

export function isMetalist(choices) {
    return choices.fileKind === FILE_KINDS.METALIST && choices.metalist !== null;
}

/** A chosen export's choices: what the file offers, the most of it chosen. */
export function metalistFileChosen(fileChoices) {
    const summary = fileChoices.metalist;
    if (summary === null || !Array.isArray(summary.levels) || summary.levels.length === NONE) {
        throw new Error('A MetaList export answered without what it offers');
    }
    return { ...metalistChoices(), ...fileChoices, metalistLevel: summary.levels[summary.levels.length - 1] };
}

// --- What to import, and the tags' names ---------------------------------------------------

function levelCards(summary) {
    const cards = {
        [LEVELS.NOTES]: { title: 'Notes only', text: 'With their @ tags.' },
        [LEVELS.TAGS]: { title: 'Notes and tags', text: countedWord(summary.tagCount, 'tag', 'tags') },
        [LEVELS.RULES]: { title: 'Notes, tags and rules', text: countedWord(summary.ruleCount, 'tag rule', 'tag rules') },
    };
    return summary.levels.map((level) => ({ value: level, title: cards[level].title, badge: '', text: cards[level].text }));
}

const NAMING_CARDS = [
    { value: NAMINGS.AS_IS, title: 'As they are', badge: '', text: '' },
    { value: NAMINGS.PREFIX, title: 'With a prefix', badge: '', text: '' },
    { value: NAMINGS.SUFFIX, title: 'With a suffix', badge: '', text: '' },
];

function bringsTags(choices) {
    return choices.metalistLevel !== LEVELS.NOTES;
}

function namingTextProblem(choices) {
    if (choices.metalistNaming === NAMINGS.AS_IS) return '';
    const word = choices.metalistNaming === NAMINGS.PREFIX ? 'prefix' : 'suffix';
    if (choices.metalistNamingText === '') return `Type the ${word}.`;
    if (!NAMING_TEXT_RE.test(choices.metalistNamingText)) return `Type a ${word} without spaces or quotes.`;
    return '';
}

/** A tag as it comes in (import_metalist_export.Naming.renamed): a folder keeps its last slash at its end. */
export function renamedTag(tag, naming, text) {
    if (naming === NAMINGS.AS_IS) return tag;
    if (naming === NAMINGS.PREFIX) return `${text}${tag}`;
    if (tag.endsWith(FOLDER_END)) return `${tag.slice(0, -FOLDER_END.length)}${text}${FOLDER_END}`;
    return `${tag}${text}`;
}

function exampleHtml(choices) {
    const example = choices.metalist.exampleTag;
    if (example === '' || choices.metalistNaming === NAMINGS.AS_IS || namingTextProblem(choices) !== '') {
        return '';
    }
    const renamed = renamedTag(example, choices.metalistNaming, choices.metalistNamingText);
    return `<code>${escapeHtml(example)}</code> → <code>${escapeHtml(renamed)}</code>`;
}

// The overlap for the naming chosen: the file's own until a prefix or suffix is asked about.
function overlapFor(choices) {
    const overlap = choices.metalistOverlap;
    if (overlap !== null && overlap.naming === choices.metalistNaming && overlap.namingText === choices.metalistNamingText) {
        return overlap;
    }
    if (choices.metalistNaming === NAMINGS.AS_IS) return choices.metalist;
    return null;
}

function overlapHtml(choices) {
    if (namingTextProblem(choices) !== '') return '';
    const overlap = overlapFor(choices);
    if (overlap === null) return '&nbsp;';
    if (overlap.overlappingTagCount === NONE) return 'None of these tags are in your vault yet.';
    const listed = overlap.overlappingTags.map((tag) => `<code>${escapeHtml(tag)}</code>`).join(', ');
    const more = overlap.overlappingTagCount > overlap.overlappingTags.length ? ', …' : '';
    const verb = overlap.overlappingTagCount === SINGLE ? 'is' : 'are';
    return `<strong>${escapeHtml(countedWord(overlap.overlappingTagCount, 'of these tags', 'of these tags'))} ${verb} already in your vault:</strong> ${listed}${more}`;
}

function namingFieldHtml(choices) {
    if (choices.metalistNaming === NAMINGS.AS_IS) return '';
    const label = choices.metalistNaming === NAMINGS.PREFIX ? 'Prefix' : 'Suffix';
    return `
        <label class="wizard-field wizard-naming-field"><span>${label}</span>
            <input type="text" class="wizard-input" data-metalist-naming-text value="${escapeHtml(choices.metalistNamingText)}"
                autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></label>
        <p class="wizard-note" data-metalist-example>${exampleHtml(choices)}</p>`;
}

/** The What screen: what to import, then, when tags come in, how they are named. */
export function metalistWhatHtml(choices) {
    let naming = '';
    if (bringsTags(choices)) {
        naming = `
            <h3 class="wizard-subtitle">Incoming tags</h3>
            ${choiceCardsHtml('metalistNaming', choices.metalistNaming, NAMING_CARDS, 'compact')}
            ${namingFieldHtml(choices)}
            <p class="wizard-note" data-metalist-overlap>${overlapHtml(choices)}</p>`;
    }
    return `${choiceCardsHtml('metalistLevel', choices.metalistLevel, levelCards(choices.metalist), 'compact')}${naming}`;
}

export function metalistWhatMissing(choices) {
    if (!bringsTags(choices)) return '';
    return namingTextProblem(choices);
}

// The overlap asked again for what is typed, once typing pauses; an answer for older text is dropped.
async function askOverlap(screen, wizard) {
    const asked = { naming: wizard.choices.metalistNaming, namingText: wizard.choices.metalistNamingText };
    const answer = await NotesAPI.metalistImportNaming({ uploadId: wizard.choices.metalistUploadId, ...asked });
    if (!Number.isInteger(answer.overlappingTagCount) || !Array.isArray(answer.overlappingTags)) {
        throw new Error('The tag naming answered without the overlap');
    }
    if (wizard.choices.metalistNaming !== asked.naming || wizard.choices.metalistNamingText !== asked.namingText) return;
    wizard.choose('metalistOverlap', { ...asked, ...answer });
    const overlap = screen.querySelector('[data-metalist-overlap]');
    if (overlap !== null && overlap.isConnected) overlap.innerHTML = overlapHtml(wizard.choices);
}

/** The What screen at work: the example and the overlap follow what is typed, in place. */
export function wireMetalistWhat(screen, wizard) {
    let pause = null;
    const checkOverlapSoon = () => {
        clearTimeout(pause);
        if (wizard.choices.metalistNaming === NAMINGS.AS_IS || namingTextProblem(wizard.choices) !== '') return;
        pause = setTimeout(() => { void askOverlap(screen, wizard); }, NAMING_CHECK_PAUSE_MS);
    };
    const input = screen.querySelector('[data-metalist-naming-text]');
    if (input !== null) {
        input.addEventListener('input', () => {
            wizard.choose('metalistNamingText', input.value);
            screen.querySelector('[data-metalist-example]').innerHTML = exampleHtml(wizard.choices);
            screen.querySelector('[data-metalist-overlap]').innerHTML = overlapHtml(wizard.choices);
            checkOverlapSoon();
        });
    }
    if (overlapFor(wizard.choices) === null) checkOverlapSoon();
}

/** A card chosen on the What screen: drawn again; with a prefix or suffix chosen, what comes next is typing it. */
export function metalistWhatChosen(screen, key, _value, wizard) {
    wizard.redrawScreen();
    const input = screen.querySelector('[data-metalist-naming-text]');
    if (key === 'metalistNaming' && input instanceof HTMLInputElement) input.focus({ preventScroll: true });
}

// --- The Summary: notes already here, and what comes in ------------------------------------

/** What the import will do with these choices: as import_metalist_export._plan decides. */
export function metalistPlan(choices) {
    const summary = choices.metalist;
    const here = summary.alreadyHere;
    const changed = summary.changedHere;
    const edited = summary.editedHere;
    if (choices.metalistAgain === AGAIN.KEEP) {
        return { comingIn: summary.noteCount, replaced: NONE, left: NONE };
    }
    const unchanged = here - changed;
    if (againChoice(choices) === AGAIN.REPLACE_EDITED) {
        return { comingIn: summary.noteCount - here, replaced: changed, left: unchanged };
    }
    return { comingIn: summary.noteCount - here + edited, replaced: changed - edited, left: unchanged };
}

/** What the server is asked: Replace with its box ticked also replaces the notes edited here. */
export function againChoice(choices) {
    if (choices.metalistAgain === AGAIN.REPLACE && choices.metalistReplacesEdited) return AGAIN.REPLACE_EDITED;
    return choices.metalistAgain;
}

// Under Replace, when some of the notes changed since were edited here: whether those go too.
function replaceEditedHtml(choices) {
    const edited = choices.metalist.editedHere;
    if (choices.metalistAgain !== AGAIN.REPLACE || edited === NONE) return '';
    return `<label class="wizard-toggle"><input type="checkbox" data-metalist-replace-edited${choices.metalistReplacesEdited ? ' checked' : ''}> Also replace the ${edited} that may have been edited here</label>`;
}

// Said only when notes will be replaced: with nothing to replace there is nothing to undo.
function backUpHtml(choices) {
    if (metalistPlan(choices).replaced === NONE) return '';
    return '<p class="wizard-note is-problem">Replacing can\'t be undone. <button type="button" class="secondary-btn wizard-back-up-first" data-metalist-back-up>Back Up First</button></p>';
}

// Shown only when some of the file's notes are already here: how many, how many the file has
// otherwise, how many of those may have been edited here, and the choice. Keep both is chosen at
// first. "May have been": a note never imported from a MetaList export (one made here and sent
// back changed, say) can't tell which side changed it, so it is kept unless asked
// (import_metalist_export.notes_already_here).
function againHtml(choices) {
    const summary = choices.metalist;
    if (summary.alreadyHere === NONE) return '';
    let changed = `${countedWord(summary.changedHere, 'of them is', 'of them are')} different in the file.`;
    if (summary.changedHere === NONE) changed = 'The file has them as they are.';
    let edited = '';
    if (summary.editedHere > NONE) {
        edited = ` ${countedWord(summary.editedHere, 'of those may have been', 'of those may have been')} edited here.`;
    }
    return `
        <p class="wizard-note"><strong>${escapeHtml(countedWord(summary.alreadyHere, 'of these notes is', 'of these notes are'))} already in your vault.</strong> ${escapeHtml(changed)}${escapeHtml(edited)}</p>
        <label class="wizard-toggle"><input type="radio" name="wizard-metalist-again" value="${AGAIN.KEEP}"${choices.metalistAgain === AGAIN.KEEP ? ' checked' : ''}> Keep both</label>
        <label class="wizard-toggle"><input type="radio" name="wizard-metalist-again" value="${AGAIN.REPLACE}"${choices.metalistAgain === AGAIN.REPLACE ? ' checked' : ''}> Replace the old notes</label>
        <div data-metalist-replace-edited-box>${replaceEditedHtml(choices)}</div>
        <div data-metalist-back-up-line>${backUpHtml(choices)}</div>`;
}

function countsHtml(choices) {
    const summary = choices.metalist;
    const plan = metalistPlan(choices);
    // [count, for one, for several]
    const counts = [
        [plan.comingIn, 'note will come in', 'notes will come in'],
        [plan.replaced, 'note will replace the one in your vault', 'notes will replace the ones in your vault'],
        [summary.fileCount, 'file will be stored as file data, shown where the notes show it',
            'files will be stored as file data, shown where the notes show them'],
        [choices.metalistLevel === LEVELS.RULES ? summary.ruleCount : NONE, 'tag rule will be added, unless you have it',
            'tag rules will be added, unless you have them'],
    ].filter(([count]) => count > NONE);
    const notes = [
        [plan.left, 'notes are in your vault as they are, and stay.', 'note is in your vault as it is, and stays.'],
        [summary.filesLeftOut, 'files were left out of the export.', 'file was left out of the export.'],
        [summary.secretsLeftOut, 'notes had their passwords hidden in the export: they come in hidden.',
            'note had its password hidden in the export: it comes in hidden.'],
    ].filter(([count]) => count > NONE).map(([count, several, one]) => `<p class="wizard-note"><strong>${count.toLocaleString()}</strong> ${escapeHtml(count === SINGLE ? one : several)}</p>`);
    return `
        <div class="wizard-stats">${counts.map(([count, one, several]) => `
            <span class="wizard-stat">${count.toLocaleString()}</span><span class="wizard-stat-label">${escapeHtml(count === SINGLE ? one : several)}</span>`).join('')}
        </div>${notes.join('')}`;
}

const NOTHING_NEW = 'Every note in this file is in your vault as it is: nothing to import.';

function nothingComesIn(choices) {
    const plan = metalistPlan(choices);
    return plan.comingIn === NONE && plan.replaced === NONE;
}

export function metalistSummaryMissing(choices) {
    return nothingComesIn(choices) ? NOTHING_NEW : '';
}

function drawCounts(summary, wizard) {
    const counts = summary.querySelector('.wizard-preview-counts');
    counts.innerHTML = nothingComesIn(wizard.choices) ? `<p class="wizard-note">${escapeHtml(NOTHING_NEW)}</p>` : countsHtml(wizard.choices);
}

/** The Summary for a MetaList export: the notes already here asked about, over the counts. */
export function showMetalistSummary(screen, wizard, summary) {
    summary.innerHTML = `<div class="wizard-again">${againHtml(wizard.choices)}</div><div class="wizard-preview-counts"></div>`;
    drawCounts(summary, wizard);
    const again = summary.querySelector('.wizard-again');
    // A choice here changes the counts under it, drawn in place; the choice stays where it is.
    again.onchange = (event) => {
        if (!(event.target instanceof HTMLInputElement)) return;
        if (event.target.type === 'radio') {
            wizard.choose('metalistAgain', event.target.value);
            again.querySelector('[data-metalist-replace-edited-box]').innerHTML = replaceEditedHtml(wizard.choices);
        } else {
            wizard.choose('metalistReplacesEdited', event.target.checked);
        }
        // Back Up First comes and goes with what will be replaced; what was pressed stays as it is.
        again.querySelector('[data-metalist-back-up-line]').innerHTML = backUpHtml(wizard.choices);
        drawCounts(summary, wizard);
        // Next follows the answer (the wizard listens for input).
        screen.dispatchEvent(new Event('input'));
    };
    again.onclick = (event) => {
        if (!(event.target instanceof Element) || event.target.closest('[data-metalist-back-up]') === null) return;
        void wizard.services.backUpFirst(wizard);
    };
}

/** The import with the wizard's choices; what came in is said, then shown in a search of it. */
export async function importMetalistExport(choices) {
    const result = await NotesAPI.importMetalistExport({
        uploadId: choices.metalistUploadId, level: choices.metalistLevel,
        naming: bringsTags(choices) ? choices.metalistNaming : NAMINGS.AS_IS,
        namingText: bringsTags(choices) ? choices.metalistNamingText : '', again: againChoice(choices),
    });
    for (const key of ['importedNotes', 'replacedNotes', 'unchangedNotes', 'files', 'rules']) {
        if (!Number.isInteger(result[key])) throw new Error(`The MetaList import answered without ${key}`);
    }
    if (typeof result.sourceTag !== 'string' || result.sourceTag === '') {
        throw new Error('The MetaList import answered without its tag');
    }
    return result;
}

/** The floating message when it is done: what came in and what was replaced. */
export function metalistFinishedMessage(result) {
    const parts = [];
    if (result.importedNotes > NONE) parts.push(`imported ${countedWord(result.importedNotes, 'note', 'notes')}`);
    if (result.replacedNotes > NONE) parts.push(`replaced ${countedWord(result.replacedNotes, 'note', 'notes')}`);
    if (result.rules > NONE) parts.push(`added ${countedWord(result.rules, 'tag rule', 'tag rules')}`);
    if (parts.length === NONE) return 'Nothing to import: every note is here as it is.';
    const text = parts.join(', ');
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}
