import { escapeHtml } from '../html-escape.js';
import { formatByteSize } from '../byte-sizes.js';
import { NotesAPI } from '../api-client.js';
import { isNetworkTransportError } from '../api-failure-classification-service.js';
import { ChangeAlreadyApplied } from '../expected-errors.js';
import { CommandGate } from '../mode-manager/services/command-gate-service.js';
import { choiceCardsHtml } from './choice-cards.js';
import { EXPORTED_FILE_SOURCE, exportFileChoices, FILE_KINDS } from './export-file.js';
import {
    importMetalistExport, isMetalist, metalistChoices, metalistFileChosen, metalistFinishedMessage, metalistSummaryMissing,
    metalistWhatChosen, metalistWhatHtml, metalistWhatMissing, showMetalistSummary, wireMetalistWhat,
} from './metalist-import-steps.js';
import { heldDroppedFolder, holdDroppedFolder, readChosenFolder } from '../mode-manager/services/dropped-folders.js';
import { hasNativeFolderDialog, pageDeployment } from '../deployment-profile.js';
import { FloatingMessages } from '../floating-messages.js';
import { checkBackgroundWork, setShownElsewhere } from '../mode-manager/services/background-work-cards.js';
import { workProgressText } from '../mode-manager/services/background-work-text.js';
import { importFinishedMessage } from './import-finished-message.js';
import { DROPPED_IMPORT_VIEWS, droppedImportView } from './dropped-import-view.js';
import { isVirtualFoldersShown } from '../mode-manager/services/virtual-folders-state.js';
import { COMPRESSIBLE_IMAGE_RE } from './compressible-images.js';

// The import wizard's steps (PLAN.md, phase 2), shared by the import wizard and the new
// vault wizard, which runs them after its own: the folder picked in the system's dialog,
// the choices, the server's preview of what the import will do, then the import itself.

const PERCENT = 100;
// The import's progress, asked this often while it runs (background_work.py's IMPORT_KEY).
const IMPORT_PROGRESS_POLL_MS = 300;
const IMPORT_WORK_KEY = 'import';
// Said of an import that finished while the server's answer about it was lost for good.
const FINISHED_UNSEEN = 'Your import is finished.';
// The split sample's notes: one new to the mode fades in, the others move to their place.
const SAMPLE_FADE_IN_MS = 300;
const SAMPLE_MOVE_MS = 380;
const SAMPLE_MOVE_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)';
const STEP_FIELDS = ['key', 'label', 'title', 'intro', 'nextLabel', 'isAction', 'applies', 'render', 'wire', 'onChoice', 'onNext', 'missing', 'problems'];
const NEXT = 'Next';
const ALWAYS = () => true;
const NOTHING_TO_WIRE = () => {};
export const NOTHING_MISSING = () => '';

/**
 * A step's yes or no, at its top (the maintainer, 2026-10-31: unticking it is the obvious
 * way to skip): ticked, the step's fields under it; unticked, they fold away and can't be
 * reached. The choice is choiceKey's (true or false).
 */
export function toggledSectionHtml({ choiceKey, label, isOn, bodyHtml }) {
    return `
        <label class="wizard-toggle wizard-toggle-lead">
            <input type="checkbox" data-wizard-toggle="${escapeHtml(choiceKey)}"${isOn ? ' checked' : ''} data-wizard-focus> ${escapeHtml(label)}
        </label>
        <div class="wizard-toggled${isOn ? '' : ' is-off'}"${isOn ? '' : ' inert'}><div class="wizard-toggled-inner">${bodyHtml}</div></div>`;
}

/** Ticking or unticking a step's yes or no folds its fields in or out, in place. */
export function wireToggles(screen, wizard) {
    for (const box of screen.querySelectorAll('[data-wizard-toggle]')) {
        box.onchange = () => {
            wizard.choose(box.dataset.wizardToggle, box.checked);
            const section = box.closest('.wizard-body').querySelector('.wizard-toggled');
            section.classList.toggle('is-off', !box.checked);
            section.inert = !box.checked;
        };
    }
}

/**
 * What the import will do, shown before it runs (the maintainer, 2026-10-31: the summary
 * comes before the import, which is the last step): what will come in, and what will appear
 * differently. The import's preview and the new vault's. How each kind of file comes in is
 * said outright: note data or file data, which back up differently (the maintainer, 2026-11-01).
 */
export function importPreviewHtml(preview, choices) {
    let into = '';
    if (preview.prefixFolder !== '') {
        into = `<p class="wizard-note">Everything goes into the folder <code>${escapeHtml(preview.prefixFolder)}</code>.</p>`;
    }
    const textNoteCount = preview.noteCount - preview.keptFileCount;
    let counts = [
        [preview.textFileCount, `Markdown files will become ${notesWord(textNoteCount)} (${preview.textFileCount} root ${preview.textFileCount === 1 ? 'note' : 'notes'})`],
        [preview.attachmentCount, 'images and files your notes show or link to will be stored as file data, shown where the notes show them'],
        [preview.keptFileCount, 'Canvas, Base and Excalidraw files will be stored as file data, each shown in a note of its own'],
    ];
    if (choices.source === LOGSEQ_SOURCE) {
        counts = [
            [preview.textFileCount, `pages and journal days will become ${notesWord(textNoteCount)} (${preview.textFileCount} root ${preview.textFileCount === 1 ? 'note' : 'notes'})`],
            [preview.attachmentCount, 'images and files your notes show or link to will be stored as file data, shown where the notes show them'],
        ];
    }
    if (choices.source === FILES_SOURCE) {
        const otherFileCount = preview.keptFileCount - preview.keptImageCount;
        let otherFiles = 'files';
        if (preview.keptImageCount > NONE) otherFiles = 'other files';
        counts = [
            [preview.textFileCount, `text files will become ${notesWord(textNoteCount)} (${preview.textFileCount} root ${preview.textFileCount === 1 ? 'note' : 'notes'})`],
            [preview.keptImageCount, 'images will be stored as file data, each shown as its picture in a note of its own'],
            [otherFileCount, `${otherFiles} will be stored as file data, each shown as its card in a note of its own`],
        ];
    }
    counts = [...counts, [preview.folderTagCount, 'tags will be added based on the folder structure']].filter(([count]) => count > NONE);
    let images = '';
    if (bringsInImages(choices) && choices.imagesAs === IMAGES_COMPRESSED) {
        images = `<p class="wizard-note">Images will be compressed: at most ${escapeHtml(choices.imageLongestSide)} pixels on the longest side, without location and camera data.</p>`;
    } else if (bringsInImages(choices)) {
        images = '<p class="wizard-note">Images will come in as they are.</p>';
    }
    // [count, what, the rest for one, the rest for several]
    const differences = [
        [preview.filesWithCommentsCount, 'files with comments', '(<code>%%…%%</code>) will show them as visible text.',
            '(<code>%%…%%</code>) will show them as visible text.'],
        [preview.blockIdCount, 'block IDs', '(<code>^abc123</code>) will be hidden; links to it will still lead to its note.',
            '(<code>^abc123</code>) will be hidden; links to them will still lead to their notes.'],
        [preview.calloutCount, 'callouts', 'will become a quote with its title in bold.', 'will become quotes with their title in bold.'],
        [preview.taskMarkerCount, 'canceled tasks', '(<code>CANCELED</code>) will keep its marker as text.',
            '(<code>CANCELED</code>) will keep their markers as text.'],
        [preview.queryCount, 'queries', 'will stay as text.', 'will stay as text.'],
        [preview.missingLinkCount, 'links', 'leads to a note that isn\'t in the folder; it will stay as written.',
            'lead to notes that aren\'t in the folder; they will stay as written.'],
        [preview.unreadableFileCount, 'files', 'isn\'t UTF-8 text and will be left out.', 'aren\'t UTF-8 text and will be left out.'],
        [preview.unusedAttachmentCount, 'attachments', 'isn\'t linked from any note and will be left out.',
            'aren\'t linked from any note and will be left out.'],
    ].filter(([count]) => count > 0);
    let differencesHtml = '';
    if (differences.length > 0) {
        differencesHtml = `
                <h3 class="wizard-subtitle">What will appear differently</h3>
                <ul class="wizard-list">${differences.map(([count, what, restForOne, restForSeveral]) => `
                    <li><strong>${count} of your ${what}</strong> ${count === 1 ? restForOne : restForSeveral}</li>`).join('')}
                </ul>`;
    }
    return `${into}
                <div class="wizard-stats">${counts.map(([count, label]) => `
                    <span class="wizard-stat">${count}</span><span class="wizard-stat-label">${escapeHtml(label)}</span>`).join('')}
                </div>${images}${differencesHtml}`;
}

function notesWord(count) {
    return `${count} ${count === 1 ? 'note' : 'notes'}`;
}

/** The server's preview for the choices so far, drawn into the summary (summarySelector). */
export async function fillImportPreview(screen, wizard, summarySelector) {
    if (isMetalist(wizard.choices)) {
        const metalistSummary = screen.querySelector(summarySelector);
        if (metalistSummary === null || !metalistSummary.isConnected) return;
        showMetalistSummary(screen, wizard, metalistSummary);
        screen.dispatchEvent(new Event('input'));
        return;
    }
    if (isBookmarks(wizard.choices)) {
        const preview = await NotesAPI.previewBookmarkImport(bookmarksRequest(wizard.choices));
        const bookmarksSummary = screen.querySelector(summarySelector);
        if (bookmarksSummary === null || !bookmarksSummary.isConnected) return;
        showBookmarksPreview(screen, wizard, bookmarksSummary, preview);
        return;
    }
    const preview = await NotesAPI.previewImport(importRequest(wizard.choices));
    const summary = screen.querySelector(summarySelector);
    if (summary === null || !summary.isConnected) return;
    // The folder came in before: asked first, over what the import will do with the answer.
    summary.innerHTML = `<div class="wizard-again">${importedBeforeHtml(preview.again, wizard.choices)}</div>
        <div class="wizard-preview-counts">${importPreviewHtml(preview, wizard.choices)}</div>`;
    showNothingToBringIn(screen, wizard, preview);
    wireImportedBefore(screen, wizard, summary);
}

// --- A folder that came in before (docs/ready-to-build/import-export-launch.md §5, "Importing again") -------------------

const KEEP_BOTH = 'keep';
const REPLACE = 'replace';
const REPLACE_EDITED = 'replace-edited';
const NOTHING_TO_BRING_IN = 'Every file is as it was when you imported it.';
const NO_NEW_BOOKMARKS = 'Every bookmark in this file is already there: nothing new to add.';

// What the server is asked: Replace with its box ticked also replaces the notes edited in MetaList.
function earlierNotesChoice(choices) {
    if (choices.earlierNotes === REPLACE && choices.replacesEdited) return REPLACE_EDITED;
    return choices.earlierNotes;
}

function dayText(isoMoment) {
    return new Date(isoMoment).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

// Shown only when some of these files came in before: when, how many changed since, how many
// of those were edited in MetaList, and the choice. Keep both is chosen at first: nothing is
// lost without a click (the maintainer, 2026-11-20).
function importedBeforeHtml(again, choices) {
    if (!Number.isInteger(again.fileCount) || !Number.isInteger(again.changedCount) || !Number.isInteger(again.editedCount)
        || !Array.isArray(again.edited) || typeof again.importedAt !== 'string') {
        throw new Error('Import preview answered without what came in before');
    }
    if (again.fileCount === NONE) return '';
    let changed = `${countedWord(again.changedCount, 'file', 'files')} changed since.`;
    if (again.changedCount === NONE) changed = 'No file changed since.';
    let edited = '';
    if (again.editedCount > NONE) {
        edited = ` ${again.editedCount} of them you edited in MetaList.`;
    }
    return `
        <p class="wizard-note"><strong>${escapeHtml(choices.folderName)} was imported before</strong> (${escapeHtml(dayText(again.importedAt))}).</p>
        <p class="wizard-note">${escapeHtml(changed)}${escapeHtml(edited)}</p>
        <label class="wizard-toggle"><input type="radio" name="wizard-earlier-notes" value="${KEEP_BOTH}"${choices.earlierNotes === KEEP_BOTH ? ' checked' : ''}> Keep both</label>
        <label class="wizard-toggle"><input type="radio" name="wizard-earlier-notes" value="${REPLACE}"${choices.earlierNotes === REPLACE ? ' checked' : ''}> Replace the old notes</label>
        <div class="wizard-again-edited">${replaceEditedHtml(again, choices)}</div>`;
}

// Under Replace, when some changed files' notes were edited in MetaList: whether those go too,
// with their files under the arrow.
function replaceEditedHtml(again, choices) {
    if (choices.earlierNotes !== REPLACE || again.editedCount === NONE) return '';
    const items = again.edited.map((path) => `
        <li class="wizard-kind-file"><span class="wizard-kind-file-name">${escapeHtml(path)}</span></li>`).join('');
    return `
        <label class="wizard-toggle"><input type="checkbox" data-wizard-replace-edited${choices.replacesEdited ? ' checked' : ''}> Also replace the ${again.editedCount} you edited</label>
        <details class="wizard-left-out">
            <summary><span class="wizard-kind-arrow" aria-hidden="true"></span>${escapeHtml(countedWord(again.editedCount, 'file', 'files'))}</summary>
            <ul class="wizard-kind-files">${items}</ul>
        </details>`;
}

// Replace with nothing changed brings nothing in: said in place of the counts, and Next waits.
function showNothingToBringIn(screen, wizard, preview) {
    const isNothing = preview.rootNoteCount === NONE;
    wizard.choose('nothingToBringIn', isNothing);
    if (isNothing) {
        screen.querySelector('.wizard-preview-counts').innerHTML = `<p class="wizard-note">${escapeHtml(NOTHING_TO_BRING_IN)}</p>`;
    }
    // Next follows the answer (the wizard listens for input).
    screen.dispatchEvent(new Event('input'));
}

// A choice here changes what the import will do: the counts under it are asked again and
// drawn in place, the choice itself staying where it is.
function wireImportedBefore(screen, wizard, summary) {
    const block = summary.querySelector('.wizard-again');
    block.onchange = async (event) => {
        if (!(event.target instanceof HTMLInputElement)) return;
        if (event.target.type === 'radio') {
            wizard.choose('earlierNotes', event.target.value);
        } else {
            wizard.choose('replacesEdited', event.target.checked);
        }
        const asked = earlierNotesChoice(wizard.choices);
        const preview = await NotesAPI.previewImport(importRequest(wizard.choices));
        // Chosen again meanwhile: the answer is for an older choice.
        if (!summary.isConnected || earlierNotesChoice(wizard.choices) !== asked) return;
        if (event.target.type === 'radio') {
            block.querySelector('.wizard-again-edited').innerHTML = replaceEditedHtml(preview.again, wizard.choices);
        }
        summary.querySelector('.wizard-preview-counts').innerHTML = importPreviewHtml(preview, wizard.choices);
        showNothingToBringIn(screen, wizard, preview);
    };
}

/**
 * The work's own screen, the last: its progress while run(wizard, progress) works; done, the
 * wizard closes on what it made (the maintainer, 2026-11-01: no screen saying it is done, the
 * imported notes show at once).
 */
export function runStep({ key, label, title, run }) {
    return makeStep({
        key, label, title, intro: '', nextLabel: NEXT, isAction: true, applies: ALWAYS,
        render: () => `
            <div class="wizard-import-progress is-indeterminate"><div class="wizard-progress-fill"></div></div>
            <p class="wizard-import-count"></p>`,
        wire: async (screen, wizard) => {
            const generation = wizard.openGeneration;
            await run(wizard, progressReporter(screen));
            if (wizard.isCurrentOpen(generation)) wizard.close();
        },
        onChoice: null, onNext: null, problems: null, missing: NOTHING_MISSING,
    });
}

// The run screen's progress: a moving bar and a line while the length is unknown
// (working(text)), a filling one once it is (counted(done, total, text)).
function progressReporter(screen) {
    const bar = screen.querySelector('.wizard-import-progress');
    const fill = screen.querySelector('.wizard-progress-fill');
    const label = screen.querySelector('.wizard-import-count');
    return {
        working(text) {
            bar.classList.add('is-indeterminate');
            label.textContent = text;
        },
        counted(done, total, text) {
            bar.classList.remove('is-indeterminate');
            fill.style.width = `${(done / total) * PERCENT}%`;
            label.textContent = text;
        },
    };
}

/**
 * The import with the wizard's choices, its notes then shown in a new search context; files
 * dropped on the page, in the search context they were dropped in, which stays as it is (the
 * maintainer, 2026-11-03). A floating message says what came in. Used by the import wizard and by the new vault wizard's setup.
 */
export async function runImport(wizard, progress) {
    if (isMetalist(wizard.choices)) {
        await runMetalistImport(wizard, progress);
        return;
    }
    const isBookmarkFile = isBookmarks(wizard.choices);
    progress.working(isBookmarkFile ? 'Importing your bookmarks…' : 'Importing your files…');
    let result = null;
    // No watchdog: an import takes as long as its files, its bar showing it at work, and a
    // failure rejects (0.26.0, 2026-11-05: 1,127 files passed the 15 seconds and were called stuck).
    // Waiting for a command still running: dropped, the wizard closed having imported nothing.
    await CommandGate.runWhenFree('importWizard.import', async () => {
        if (isBookmarkFile) {
            result = await whatCameIn(NotesAPI.importBookmarks(bookmarksRequest(wizard.choices)));
        } else {
            // The bar follows the files stored, as the server counts them (the maintainer,
            // 2026-11-02: "I have no idea how long it's going to take").
            setShownElsewhere(IMPORT_WORK_KEY, true);
            result = await whatCameIn(importShowingProgress(wizard.choices, progress));
            setShownElsewhere(IMPORT_WORK_KEY, false);
            // The PDFs' text is read next, beside the user's work: shown as it goes.
            void checkBackgroundWork();
        }
        if (result === null) {
            wizard.services.announceImport(FINISHED_UNSEEN);
            return;
        }
        if (!Number.isInteger(result.noteCount) || typeof result.sourceTag !== 'string'
            || typeof result.firstRootId !== 'string' || result.firstRootId === ''
            || typeof result.prefixFolder !== 'string' || typeof result.isNewFolder !== 'boolean') {
            throw new Error('The import answered without its notes');
        }
        // Bookmarks already there and left out are said too: an import never adds or skips silently.
        let skipped = 0;
        if (isBookmarkFile) {
            if (!Number.isInteger(result.skippedCount)) throw new Error('The bookmarks import answered without what it skipped');
            skipped = result.skippedCount;
        }
        wizard.services.announceImport(importFinishedMessage(result.noteCount, result.prefixFolder, skipped));
        await showFinishedImport(wizard, result, isBookmarkFile);
    }, { disableWatchdog: true });
}

// A MetaList export's import: no ⌘Z for it (metalist-html-exchange.md §2.5); what came in is
// said, then shown in a search of the import's tag.
async function runMetalistImport(wizard, progress) {
    progress.working('Importing your notes…');
    await CommandGate.runWhenFree('importWizard.importMetalist', async () => {
        const result = await whatCameIn(importMetalistExport(wizard.choices));
        if (result === null) {
            wizard.services.announceImport(FINISHED_UNSEEN);
            return;
        }
        wizard.services.announceImport(metalistFinishedMessage(result));
        await wizard.services.afterImport(result.sourceTag);
    }, { disableWatchdog: true });
}

// What an import answered; null when it finished and the server no longer knows what it answered
// (restarted before the page could ask again).
async function whatCameIn(importing) {
    const [imported] = await Promise.allSettled([importing]);
    if (imported.status === 'fulfilled') return imported.value;
    if (imported.reason instanceof ChangeAlreadyApplied) return null;
    throw imported.reason;
}

// Behind the wizard, what came in: there when it closes.
async function showFinishedImport(wizard, result, isBookmarks) {
    if (!wizard.choices.isDrop) {
        await wizard.services.afterImport(result.sourceTag);
        return;
    }
    const view = droppedImportView({
        isDroppedFiles: !isBookmarks && wizard.choices.droppedFolderId === '',
        isNewFolder: result.isNewFolder,
        isTreeShown: isVirtualFoldersShown(),
    });
    if (view === DROPPED_IMPORT_VIEWS.IN_ITS_CONTEXT) {
        await wizard.services.showDroppedImport(result.firstRootId);
    } else if (view === DROPPED_IMPORT_VIEWS.ITS_NEW_FOLDER) {
        await wizard.services.showImportedFolder(result.prefixFolder);
    } else {
        await wizard.services.afterImport(result.sourceTag);
    }
}

// The folder import, its bar filled by the files stored as the server counts them.
async function importShowingProgress(choices, progress) {
    const imported = NotesAPI.importFolder(importRequest(choices));
    let isDone = false;
    const settled = imported.finally(() => {
        isDone = true;
    });
    while (!isDone) {
        // A failed import rejects here, and its error goes on up.
        await Promise.race([settled, new Promise((resolve) => { setTimeout(resolve, IMPORT_PROGRESS_POLL_MS); })]);
        if (isDone) break;
        const [asked] = await Promise.allSettled([NotesAPI.fetchBackgroundWork()]);
        if (asked.status === 'rejected') {
            // Lost on the way: the bar waits for the next answer, and the import goes on.
            if (isNetworkTransportError(asked.reason)) continue;
            throw asked.reason;
        }
        const running = asked.value.work.find((entry) => entry.key === IMPORT_WORK_KEY);
        if (!isDone && running !== undefined && running.total > NONE) {
            progress.counted(running.done, running.total, workProgressText(running));
        }
    }
    return await imported;
}

// The wizard's choices as the import and its preview take them.
function importRequest(choices) {
    return {
        source: choices.source, folderPath: choices.folderPath,
        splitMode: turnsMarkdownIntoNotes(choices) ? choices.split : WHOLE_FILES, contentFormat: choices.content,
        prefixFolder: choices.prefixText,
        compressesImages: bringsInImages(choices) && choices.imagesAs === IMAGES_COMPRESSED,
        imageLongestSide: Number(choices.imageLongestSide),
        // A dropped folder's holding folder has the files changed since alone (scanFolder).
        folderName: choices.folderName, changedSince: choices.droppedFolderId === '' ? choices.changedSince : '',
        earlierNotes: earlierNotesChoice(choices),
        ...fileSelection(choices),
    };
}

// A folder of files' checklist as the import takes it: the kinds unticked, and the files
// ticked against their kind (left out of a ticked kind, brought in from an unticked one).
function fileSelection(choices) {
    if (choices.source !== FILES_SOURCE) {
        return { excludedGroups: [], excludedFiles: [], includedFiles: [], keepsMarkdownAsFiles: false };
    }
    // A dropped folder's holding folder has the ticked files alone: every one comes in.
    if (choices.droppedFolderId !== '') {
        return {
            excludedGroups: [], excludedFiles: [], includedFiles: [], keepsMarkdownAsFiles: choices.markdownAs === MARKDOWN_AS_FILES,
        };
    }
    const groupOfPath = new Map(choices.scan.groups.flatMap((group) => group.files.map(([path]) => [path, group.key])));
    const excludedFiles = choices.fileExceptions.filter((path) => isTicked(choices, groupOfPath.get(path)));
    const includedFiles = choices.fileExceptions.filter((path) => !isTicked(choices, groupOfPath.get(path)));
    return {
        excludedGroups: choices.excludedGroups, excludedFiles, includedFiles,
        keepsMarkdownAsFiles: choices.markdownAs === MARKDOWN_AS_FILES,
    };
}

/** A step with every field given (wizard-modal.js says what each does). */
export function makeStep(fields) {
    for (const field of STEP_FIELDS) {
        if (!Object.hasOwn(fields, field)) {
            throw new Error(`Wizard step ${fields.key} is missing ${field}`);
        }
    }
    return Object.freeze(fields);
}

export { choiceCardsHtml };

// The sources, by name alone (the maintainer, 2026-11-01): more will come. The wizard says
// nothing about a source until it is picked (the maintainer, 2026-11-01: an import may be any
// folder); then the folder step says what that source brings in (folderIntro) and counts
// what it reads (fileWord).
const LOGSEQ_SOURCE = 'logseq';
const SOURCES = [
    { value: 'obsidian', title: 'Obsidian vault', badge: '', text: '',
        folderIntro: 'Choose the vault\'s folder. Each Markdown file in it becomes a note, with its folder, its tags, its links and the files it shows.',
        fileWord: 'Markdown files' },
    { value: 'markdown', title: 'Markdown folder', badge: '', text: '',
        folderIntro: 'Choose the folder. Each Markdown file in it becomes a note, tagged with the folder it was in.',
        fileWord: 'Markdown files' },
    // A Logseq graph (import-export-launch.md §3): its pages and journal days, each block a note.
    { value: LOGSEQ_SOURCE, title: 'Logseq graph', badge: '', text: '',
        folderIntro: 'Choose the graph\'s folder. Each page and journal day becomes a note, each block a note under it, with its tags, properties, links and the files it shows.',
        fileWord: 'pages' },
    { value: 'files', title: 'Any folder', badge: '', text: '',
        folderIntro: 'Choose any folder. Each file in it becomes a note: Markdown and text files with their text, every other file as its card or picture.',
        fileWord: 'files' },
    // A file, not a folder: a MetaList export or a browser's bookmarks export, told apart by its
    // first line (metalist-html-exchange.md §2; the maintainer, 2026-12-07: "it should just be
    // something that is automatically detected"; docs/design/bookmark-import.md).
    { value: EXPORTED_FILE_SOURCE, title: 'Exported file', badge: '', text: '',
        folderIntro: 'Choose a MetaList export, or the bookmarks file your browser exported.',
        fileWord: '' },
];

function isBookmarks(choices) {
    return choices.source === EXPORTED_FILE_SOURCE && choices.fileKind === FILE_KINDS.BOOKMARKS;
}
// A folder of any files (folder-import-and-file-previews.md): its checklist, and Split and
// Write as only for the text files it brings in.
const FILES_SOURCE = 'files';
const TEXT_GROUP = 'text';
// A file as one note: what text files are when no Markdown file asks how to split.
const WHOLE_FILES = 'none';

// Images: kept as they are (chosen at first) or compressed (folder-import-and-file-previews.md,
// Images compressed; the maintainer, 2026-11-01). The endings compression shrinks:
// image_compression.py's COMPRESSIBLE_SUFFIXES.
const IMAGES_ORIGINALS = 'originals';
const IMAGES_COMPRESSED = 'compressed';
const IMAGES_AS = [
    { value: IMAGES_ORIGINALS, title: 'Keep originals', badge: '', text: 'Each image as it is.' },
    { value: IMAGES_COMPRESSED, title: 'Compress', badge: '', text: 'Smaller, without location and camera data.' },
];
// The longest side a compressed image keeps (image_compression.py's IMAGE_LONGEST_SIDES), each
// card with about what the images come to (the maintainer, 2026-11-01: pick by sharpness,
// see the size); 2560, sharp full-screen, at first.
const IMAGE_LONGEST_SIDES = ['1280', '1920', '2560', '3840'];
const FIRST_IMAGE_LONGEST_SIDE = '2560';
function sourceOf(choices) {
    const source = SOURCES.find((candidate) => candidate.value === choices.source);
    if (source === undefined) {
        throw new Error(`Unknown import source ${choices.source}`);
    }
    return source;
}

// One note of the sample as it shows while edited: Markdown's marks are there in both
// formats, hidden in rich text, so switching slides them in or out (main.css).
function mark(text) {
    return `<span class="wizard-md-mark">${escapeHtml(text)}</span>`;
}

const BULLET = '<span class="wizard-rich-bullet">•&nbsp;</span>';

// The built-in sample both Markdown choices are shown on (the maintainer, 2026-11-01: one
// screen, the sample following both): units of text with their kind, written in Markdown.
const SAMPLE = [
    { id: 'title', kind: 'heading', html: `${mark('# ')}Trip to Lisbon` },
    { id: 'p1', kind: 'paragraph', html: `Three days, mostly ${mark('*')}<span class="wizard-md-em">on foot</span>${mark('*')}.` },
    { id: 'p2', kind: 'paragraph', html: `Book the ${mark('**')}<span class="wizard-md-strong">ferry</span>${mark('**')} a day ahead.` },
    { id: 'l1', kind: 'item', html: `${BULLET}${mark('- ')}Pastéis de Belém` },
    { id: 'l2', kind: 'item', html: `${BULLET}${mark('- ')}Tram 28` },
    { id: 'h2', kind: 'heading', html: `${mark('## ')}Day 1` },
    { id: 'p3', kind: 'paragraph', html: `Ride ${mark('[')}<span class="wizard-md-link">the yellow tram</span>${mark('](https://carris.pt)')} at dawn.` },
];

// Each mode's notes: [unit ids in the note, children].
const SPLIT_TREES = {
    none: [[['title', 'p1', 'p2', 'l1', 'l2', 'h2', 'p3'], []]],
    'headings-and-lists': [[['title'], [
        [['p1', 'p2'], [[['l1'], []], [['l2'], []]]],
        [['h2'], [[['p3'], []]]],
    ]]],
    paragraphs: [[['title'], [
        [['p1'], []],
        [['p2'], [[['l1'], []], [['l2'], []]]],
        [['h2'], [[['p3'], []]]],
    ]]],
};

// The choices, short (the maintainer, 2026-11-01: both on one screen).
const SPLITS = [
    { value: 'paragraphs', title: 'Headings, lists and paragraphs', badge: 'Recommended', text: 'Every paragraph its own note.' },
    { value: 'headings-and-lists', title: 'Headings and lists', badge: '', text: 'Paragraphs stay together.' },
    { value: 'none', title: 'No splitting', badge: '', text: 'One note per file.' },
];

// A folder of files' Markdown: notes, or kept as files (the maintainer, 2026-11-01: one
// choice for all of them; READMEs and docs are often not notes).
const MARKDOWN_AS_NOTES = 'notes';
const MARKDOWN_AS_FILES = 'files';
const MARKDOWN_AS = [
    { value: MARKDOWN_AS_NOTES, title: 'Turn into notes', badge: 'Recommended', text: 'Split and written as below.' },
    { value: MARKDOWN_AS_FILES, title: 'Keep as files', badge: '', text: 'File cards, unchanged.' },
];

const CONTENTS = [
    { value: 'rich', title: 'Rich text', badge: 'Recommended', text: 'Formatting drawn as you edit.' },
    { value: 'markdown', title: 'Markdown', badge: '', text: 'As written, tagged @markdown.' },
];

function unitHtml(unit) {
    return `<span class="wizard-sample-unit is-${unit.kind}" data-unit="${unit.id}">${unit.html}</span>`;
}

// Markdown kept as files: the sample is a file's card, as the list shows it.
const FILE_CARD_SAMPLE_HTML = `
    <div class="wizard-sample" aria-label="Sample">
        <div class="wizard-sample-note wizard-sample-file"><span class="wizard-sample-badge">.MD</span><span class="wizard-sample-file-name">Trip to Lisbon.md</span></div>
    </div>`;

// Whether the text coming in is split and written as chosen: Markdown not kept as files, or a
// folder's text files alone (Keep as files is about Markdown files; there are none to keep).
function turnsMarkdownIntoNotes(choices) {
    if (bringsInTextAlone(choices)) return true;
    return bringsInMarkdown(choices) && !(choices.source === FILES_SOURCE && choices.markdownAs === MARKDOWN_AS_FILES);
}

function sampleCaption(choices) {
    if (bringsInTextAlone(choices)) return 'A text file\'s notes, while you edit them';
    if (bringsInGraph(choices)) return 'A page\'s notes, while you edit them';
    return turnsMarkdownIntoNotes(choices) ? 'A Markdown file\'s notes, while you edit them' : 'A Markdown file, as it will show';
}

// The Markdown screen's left side: a folder of files first asks notes or files; notes then
// asks how to split and write them.
function markdownChoicesHtml(choices) {
    let asWhat = '';
    if (choices.source === FILES_SOURCE && !bringsInTextAlone(choices)) {
        asWhat = `
            <h3 class="wizard-choice-group">Markdown files</h3>
            ${choiceCardsHtml('markdownAs', choices.markdownAs, MARKDOWN_AS, 'pair')}`;
    }
    if (!turnsMarkdownIntoNotes(choices)) return asWhat;
    // A graph's blocks are its notes already: only how they are written is asked.
    if (choices.source === LOGSEQ_SOURCE) {
        return `<h3 class="wizard-choice-group">Write as</h3>
        ${choiceCardsHtml('content', choices.content, CONTENTS, 'pair')}`;
    }
    return `${asWhat}
        <h3 class="wizard-choice-group">Split each file</h3>
        ${choiceCardsHtml('split', choices.split, SPLITS, 'compact')}
        <h3 class="wizard-choice-group">Write as</h3>
        ${choiceCardsHtml('content', choices.content, CONTENTS, 'pair')}`;
}

// The sample with both choices: notes as split, written as chosen; Markdown's tag under it.
function sampleHtml(choices) {
    if (!turnsMarkdownIntoNotes(choices)) return FILE_CARD_SAMPLE_HTML;
    return `
        <div class="wizard-sample wizard-write-sample is-${escapeHtml(choices.content)}" aria-label="Sample">
            <div class="wizard-sample-tree">${sampleTreeHtml(SPLIT_TREES[choices.split])}</div>
            <div class="wizard-write-tag"><span>@markdown</span></div>
        </div>`;
}

function markChosenCards(screen, key, value) {
    for (const card of screen.querySelectorAll(`.wizard-choice[data-choice-key="${CSS.escape(key)}"]`)) {
        const isChosen = card.dataset.choiceValue === value;
        card.classList.toggle('is-chosen', isChosen);
        card.setAttribute('aria-pressed', String(isChosen));
    }
}

function sampleTreeHtml(nodes) {
    return nodes.map(([unitIds, children]) => {
        const units = unitIds.map((id) => unitHtml(SAMPLE.find((unit) => unit.id === id))).join('');
        const childHtml = children.length > 0 ? `<div class="wizard-sample-children">${sampleTreeHtml(children)}</div>` : '';
        return `<div class="wizard-sample-note" data-note-key="${unitIds[0]}"><div class="wizard-sample-text">${units}</div>${childHtml}</div>`;
    }).join('');
}

// What a sample line or note is followed by across a switch: its unit, or its first unit's note.
function flipKey(element) {
    if (Object.hasOwn(element.dataset, 'unit')) {
        return element.dataset.unit;
    }
    return `note:${element.dataset.noteKey}`;
}

// Switching modes moves each note and line of the sample from where it was to where it goes
// (splitting apart or joining); the screen around it stays still.
function animateSample(preview, splitMode) {
    const before = new Map();
    for (const element of preview.querySelectorAll('[data-unit], [data-note-key]')) {
        before.set(flipKey(element), element.getBoundingClientRect());
    }
    preview.innerHTML = sampleTreeHtml(SPLIT_TREES[splitMode]);
    if (!document.body.classList.contains('pref-animated-transitions') || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return;
    }
    for (const element of preview.querySelectorAll('[data-unit], [data-note-key]')) {
        const key = flipKey(element);
        const after = element.getBoundingClientRect();
        if (!before.has(key)) {
            element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: SAMPLE_FADE_IN_MS, easing: 'ease-out' });
            continue;
        }
        const was = before.get(key);
        element.animate([
            { transform: `translate(${was.left - after.left}px, ${was.top - after.top}px)` },
            { transform: 'translate(0, 0)' },
        ], { duration: SAMPLE_MOVE_MS, easing: SAMPLE_MOVE_EASING });
    }
}

// Where a folder path's last part starts (the folder dialog gives the operating system's
// separators).
const PATH_SEPARATORS_RE = /[\\/]+/;

function folderName(folderPath) {
    const parts = folderPath.split(PATH_SEPARATORS_RE).filter((part) => part !== '');
    return parts[parts.length - 1];
}

// On a server, Choose Folder… opens the browser's own folder chooser: the server's folder dialog
// would open on nobody's screen (docs/ready-to-build/deployment-profiles.md §2).
const FOLDER_CHOOSER_HTML = '<input type="file" class="wizard-folder-chooser" webkitdirectory hidden>';
const COPYING_FOLDER_KEY = 'copyingChosenFolder';
const COPYING_FOLDER_TEXT = 'Copying your folder…';
// A vault's or a Markdown folder's hidden files and folders (.obsidian, .git): its import reads none.
const HIDDEN_PATH_RE = /(^|\/)\./;

async function chooseFolder(wizard, screen) {
    if (!hasNativeFolderDialog(pageDeployment())) {
        screen.querySelector('.wizard-folder-chooser').click();
        return;
    }
    const picked = await NotesAPI.pickImportFolder(wizard.choices.source);
    if (typeof picked.selected !== 'boolean' || typeof picked.folderPath !== 'string'
        || !Number.isInteger(picked.fileCount) || !Number.isInteger(picked.imageCount)) {
        throw new Error('Import folder pick response malformed');
    }
    if (!picked.selected) return;
    // A folder chosen here replaces one dropped on the page, and its files copied so far.
    await discardDroppedUpload(wizard);
    const name = folderName(picked.folderPath);
    // The folder the notes go into starts as the vault's name (import-prefix-folder.md §2).
    wizard.chooseMany({
        folderPath: picked.folderPath, folderName: name, fileCount: picked.fileCount, imageCount: picked.imageCount, prefixText: name,
        droppedFolderId: '',
        // A new folder is read again for the checklist.
        scan: null,
    });
    wizard.redrawScreen();
}

/** The folder chosen in the browser's folder chooser. Any folder goes as a folder dropped on the
 * page does: its checklist first, then its ticked files copied. A vault or a Markdown folder is
 * copied up at once, every file it reads, and the rest reads the copy as a folder chosen on this
 * computer. */
async function chooseFolderInBrowser(wizard, fileList) {
    const folder = readChosenFolder(fileList);
    if (folder === null) return;
    // A folder chosen here replaces one chosen or dropped before, and its files copied so far.
    await discardDroppedUpload(wizard);
    if (wizard.choices.source === FILES_SOURCE) {
        wizard.chooseMany({ ...droppedFolderChoices(holdDroppedFolder(folder), folder, ''), folderPath: '', scan: null });
        wizard.redrawScreen();
        return;
    }
    const run = wizard.openGeneration;
    const started = await NotesAPI.startImportUpload();
    if (typeof started.uploadId !== 'string' || typeof started.folderPath !== 'string') {
        throw new Error('The import upload answered malformed');
    }
    // Closed meanwhile: its holding folder is not the walkthrough's yet, so it goes here.
    if (!wizard.isCurrentOpen(run)) {
        await NotesAPI.discardImportUpload(started.uploadId);
        return;
    }
    // The walkthrough's from now on: closing it discards the holding folder (ImportWizard.onClose).
    wizard.chooseMany({ uploadId: started.uploadId, folderPath: '', droppedFolderId: '', scan: null });
    FloatingMessages.showProgress(COPYING_FOLDER_KEY, COPYING_FOLDER_TEXT);
    const read = folder.files.filter(({ path }) => !HIDDEN_PATH_RE.test(path));
    await copyChosenFiles(wizard, run, started.uploadId, read).finally(() => FloatingMessages.end(COPYING_FOLDER_KEY));
    if (!wizard.isCurrentOpen(run) || wizard.choices.uploadId !== started.uploadId) return;
    const counts = await NotesAPI.countImportUpload(started.uploadId, wizard.choices.source);
    if (!Number.isInteger(counts.fileCount) || !Number.isInteger(counts.imageCount)) {
        throw new Error('The import upload\'s counts answered malformed');
    }
    if (!wizard.isCurrentOpen(run) || wizard.choices.uploadId !== started.uploadId) return;
    // The folder the notes go into starts as the vault's name (import-prefix-folder.md §2).
    wizard.chooseMany({
        folderPath: started.folderPath, folderName: folder.name, fileCount: counts.fileCount, imageCount: counts.imageCount,
        prefixText: folder.name,
    });
    wizard.redrawScreen();
}

// One by one, until done or the walkthrough closes or moves to another folder.
async function copyChosenFiles(wizard, run, uploadId, files) {
    for (const { path, file } of files) {
        if (!wizard.isCurrentOpen(run) || wizard.choices.uploadId !== uploadId) return;
        await NotesAPI.uploadImportFile(uploadId, path, file);
    }
}

// --- A browser's bookmarks export (docs/design/bookmark-import.md) ---------------

function countedWord(count, one, several) {
    return `${count.toLocaleString()} ${count === SINGLE ? one : several}`;
}

// The File screen: the export chosen (its name, and how many bookmarks in how many folders or
// how many notes and files) or why it can't be imported; for bookmarks, the folder the notes go
// into (Bookmarks at first).
function exportFileHtml(choices) {
    let chosen = '<div class="wizard-folder-chosen is-empty" role="button" tabindex="0" title="Choose File…">No file chosen yet</div>';
    let below = '';
    let counts = '';
    if (choices.exportFileName !== '' && choices.exportFileProblem !== '') {
        chosen = `<div class="wizard-folder-chosen is-empty" role="button" tabindex="0" title="Choose File…">${escapeHtml(choices.exportFileName)}</div>`;
        below = `<p class="wizard-note is-problem">${escapeHtml(choices.exportFileProblem)}</p>`;
    } else if (isBookmarks(choices)) {
        counts = `${countedWord(choices.bookmarkCount, 'bookmark', 'bookmarks')} in ${countedWord(choices.bookmarkFolderCount, 'folder', 'folders')}`;
        below = prefixFieldHtml(choices);
    } else if (isMetalist(choices)) {
        const { noteCount, fileCount } = choices.metalist;
        counts = countedWord(noteCount, 'note', 'notes');
        if (fileCount > NONE) counts = `${counts}, ${countedWord(fileCount, 'file', 'files')}`;
    }
    if (counts !== '') {
        chosen = `<div class="wizard-folder-chosen is-chosen" role="button" tabindex="0" title="Choose File…">
            <span class="wizard-choice-check" aria-hidden="true">✓</span>
            <span class="wizard-folder-name">${escapeHtml(choices.exportFileName)}</span>
            <span class="wizard-folder-counts">${escapeHtml(counts)}</span></div>`;
    }
    return `<p class="wizard-intro">${escapeHtml(sourceOf(choices).folderIntro)}</p>
        ${chosen}<button type="button" class="secondary-btn wizard-choose-folder" data-wizard-focus>Choose File…</button>${below}`;
}

// What choosing a file sets: every choice of the file chosen before cleared, so nothing of it is
// left behind; a MetaList export with the most it offers chosen.
export function chosenFileChoices(fileChoices) {
    const cleared = {
        ...metalistChoices(), fileKind: FILE_KINDS.NONE, exportFileName: '', exportFileProblem: '',
        bookmarksText: '', bookmarkCount: 0, bookmarkFolderCount: 0, prefixCheckedFor: null,
    };
    if (fileChoices.fileKind === FILE_KINDS.METALIST) return { ...cleared, ...metalistFileChosen(fileChoices) };
    return { ...cleared, ...fileChoices };
}

// The browser's own file picker: the file is read in the browser and sent, so this works on
// every deployment (bookmark-import.md, Decided). A MetaList export chosen before is let go.
function chooseExportFile(wizard) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.html,.htm,text/html';
    input.onchange = async () => {
        if (input.files === null || input.files.length === NONE) return;
        const before = wizard.choices.metalistUploadId;
        const chosen = chosenFileChoices(await exportFileChoices(input.files[0]));
        if (before !== '' && before !== chosen.metalistUploadId) void NotesAPI.discardImportUpload(before);
        wizard.chooseMany(chosen);
        wizard.redrawScreen();
    };
    input.click();
}

function bookmarksRequest(choices) {
    return { fileText: choices.bookmarksText, prefixFolder: choices.prefixText };
}

function validateBookmarksPreview(preview) {
    if (!Number.isInteger(preview.bookmarkCount) || !Number.isInteger(preview.alreadyThereCount)
        || typeof preview.importedBefore !== 'string' || typeof preview.prefixFolder !== 'string') {
        throw new Error('Bookmarks preview answered without what is already there');
    }
    return preview;
}

// Those already in the folder from an earlier import are skipped.
function bookmarksComingIn(preview) {
    return preview.bookmarkCount - preview.alreadyThereCount;
}

// Bookmarks an earlier import put in the folder, said again on the Summary: skipped.
function bookmarksAgainHtml(preview) {
    if (preview.alreadyThereCount === NONE) return '';
    const where = preview.prefixFolder === '' ? 'MetaList' : preview.prefixFolder;
    return `<p class="wizard-note"><strong>${escapeHtml(countedWord(preview.alreadyThereCount, 'bookmark is', 'bookmarks are'))} skipped:</strong> ${preview.alreadyThereCount === SINGLE ? 'it is' : 'they are'} already in ${escapeHtml(where)} (imported ${escapeHtml(dayText(preview.importedBefore))}).</p>`;
}

// The bookmarks Summary: the File step's choice said again, then the counts; with nothing new
// to add Next waits and says why.
function showBookmarksPreview(screen, wizard, summary, preview) {
    validateBookmarksPreview(preview);
    summary.innerHTML = `<div class="wizard-again">${bookmarksAgainHtml(preview)}</div>
        <div class="wizard-preview-counts">${bookmarksPreviewHtml(preview, wizard.choices)}</div>`;
    const isNothing = bookmarksComingIn(preview) === NONE;
    wizard.choose('nothingToBringIn', isNothing);
    if (isNothing) {
        summary.querySelector('.wizard-preview-counts').innerHTML = `<p class="wizard-note">${escapeHtml(NO_NEW_BOOKMARKS)}</p>`;
    }
    // Next follows the answer (the wizard listens for input).
    screen.dispatchEvent(new Event('input'));
}

// The Summary: how many bookmarks come in, the folder tags, the folder it all goes into, and
// what is left out (not a website address), listed under an arrow.
function bookmarksPreviewHtml(preview, choices) {
    let into = '';
    if (preview.prefixFolder !== '') {
        into = `<p class="wizard-note">Everything goes into the folder <code>${escapeHtml(preview.prefixFolder)}</code>.</p>`;
    }
    const counts = [
        [bookmarksComingIn(preview), 'bookmarks will become notes, each its title linked to its page'],
        [preview.folderTagCount, 'tags will be added based on the bookmark folders'],
    ].filter(([count]) => count > NONE);
    let leftOut = '';
    if (preview.leftOut.length > NONE) {
        const items = preview.leftOut.map(([title, why]) => `
            <li class="wizard-kind-file"><span class="wizard-kind-file-name">${escapeHtml(title)}</span>
                <span class="wizard-kind-size">${escapeHtml(why)}</span></li>`).join('');
        leftOut = `
            <h3 class="wizard-subtitle">Left out</h3>
            <details class="wizard-left-out">
                <summary><span class="wizard-kind-arrow" aria-hidden="true"></span>${escapeHtml(countedWord(preview.leftOut.length, 'bookmark isn\'t', 'bookmarks aren\'t'))} a website address</summary>
                <ul class="wizard-kind-files">${items}</ul>
            </details>`;
    }
    return `${into}
        <div class="wizard-stats">${counts.map(([count, label]) => `
            <span class="wizard-stat">${count}</span><span class="wizard-stat-label">${escapeHtml(label)}</span>`).join('')}
        </div>${leftOut}`;
}

// --- The folder the notes go into (docs/design/import-prefix-folder.md) -----------

// "Changed since": only the files changed on or after a day come in ('' for all of them).
// The day starts at this computer's midnight, as the server reads it (import_again.py).
function isChangedSince(modifiedMs, changedSince) {
    if (changedSince === '') return true;
    return modifiedMs >= new Date(`${changedSince}T00:00:00`).getTime();
}

function changedSinceFieldHtml(choices) {
    return `
        <label class="wizard-field wizard-changed-since"><span>Changed since</span>
            <input type="date" class="wizard-input" data-wizard-changed-since value="${escapeHtml(choices.changedSince)}"
                title="Only the files changed on or after this day. Empty: all of them."></label>`;
}

function wireChangedSinceField(screen, wizard) {
    const input = screen.querySelector('[data-wizard-changed-since]');
    if (input === null) return;
    input.addEventListener('change', () => {
        // Other files come in: the checklist is read again, with nothing ticked against it.
        wizard.chooseMany({ changedSince: input.value, scan: null, excludedGroups: [], fileExceptions: [], uploadedSelection: '' });
    });
}

function prefixFieldHtml(choices) {
    return `
        <label class="wizard-field wizard-into-field"><span>Folder as it will appear in MetaList</span>
            <input type="text" class="wizard-input" data-wizard-prefix value="${escapeHtml(choices.prefixText)}"
                autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></label>
        <div class="wizard-prefix-status">${prefixStatusHtml(choices)}</div>`;
}

function wirePrefixField(screen, wizard) {
    const input = screen.querySelector('[data-wizard-prefix]');
    if (input === null) return;
    input.addEventListener('input', () => {
        wizard.choose('prefixText', input.value);
        void checkPrefix(screen, wizard);
    });
    if (wizard.choices.prefixCheckedFor !== wizard.choices.prefixText) void checkPrefix(screen, wizard);
}

// What the typed name makes, as the server last said: the folder (cleaned as folder names
// are), whether it exists, and what is wrong with the name; prefixCheckedFor is the text it
// was said for, so an answer for older text is dropped.
export function prefixStatusHtml(choices) {
    if (choices.prefixText.trim() === '') {
        return '<p class="wizard-note">No folder: your folders stay at the top.</p>';
    }
    if (choices.prefixCheckedFor !== choices.prefixText) return '<p class="wizard-note">&nbsp;</p>';
    if (choices.prefixProblem !== '') return `<p class="wizard-note is-problem">${escapeHtml(choices.prefixProblem)}</p>`;
    const folder = `<code>${escapeHtml(choices.prefixFolder)}</code>`;
    if (!choices.prefixExists) return `<p class="wizard-note">The notes go into ${folder}.</p>`;
    if (isBookmarks(choices)) return bookmarksIntoExistingHtml(choices, folder);
    return folderIntoExistingHtml(choices, folder);
}

// A vault or folder into a folder that exists: its notes go into it, beside what is there,
// said in words (the maintainer, 2026-11-27: a box "Add the notes to it" said nothing of
// what ticking it did). The same folder imported into it before: the Summary asks whether
// to keep both or replace the old notes (import-export-launch.md §5, "Importing again").
function folderIntoExistingHtml(choices, folder) {
    if (choices.prefixImportedBefore === '') {
        return `<p class="wizard-note">${folder} already exists: the notes go into it, beside what is there. Nothing in it is overwritten.</p>`;
    }
    return `<p class="wizard-note"><strong>${escapeHtml(choices.folderName)} was imported into ${folder} before</strong> (${escapeHtml(dayText(choices.prefixImportedBefore))}). The notes go into it again: the Summary asks whether to keep both or replace the old notes.</p>`;
}

// Bookmarks into a folder that exists: they go into it, beside what is there, and the ones an
// earlier import already put there are skipped, said here where the folder is chosen (the
// maintainer, 2026-11-27: a box "Add the notes to it" said nothing of what ticking it did, a
// choice to "add all again" only made duplicates, and nothing said what was already there).
function bookmarksIntoExistingHtml(choices, folder) {
    const already = choices.bookmarksAlreadyThere;
    if (already === NONE) {
        return `<p class="wizard-note">${folder} already exists: the bookmarks go into it, beside what is there. Nothing in it is overwritten.</p>`;
    }
    const total = choices.bookmarkCount;
    const newCount = total - already;
    const when = escapeHtml(dayText(choices.bookmarksImportedBefore));
    if (newCount === NONE) {
        return `<p class="wizard-note is-problem"><strong>All ${escapeHtml(countedWord(total, 'bookmark', 'bookmarks'))} in this file ${total === SINGLE ? 'is' : 'are'} already in ${folder}</strong> (imported ${when}): there is nothing new to import.</p>`;
    }
    return `
        <p class="wizard-note"><strong>${already} of the ${escapeHtml(countedWord(total, 'bookmark', 'bookmarks'))} in this file ${already === SINGLE ? 'is' : 'are'} already in ${folder}</strong> (imported ${when}), so ${already === SINGLE ? 'it is' : 'they are'} skipped: only the ${escapeHtml(countedWord(newCount, 'new one comes', 'new ones come'))} in. Nothing already there is overwritten.</p>`;
}

async function checkPrefix(screen, wizard) {
    const typed = wizard.choices.prefixText;
    const answer = validatePrefixAnswer(await NotesAPI.checkImportPrefixFolder(typed, wizard.choices.folderName));
    // Typed on since: the answer is for older text.
    if (wizard.choices.prefixText !== typed) return;
    let alreadyThere = { bookmarksAlreadyThere: NONE, bookmarksImportedBefore: '' };
    if (isBookmarks(wizard.choices) && answer.exists && wizard.choices.bookmarksText !== '') {
        const preview = validateBookmarksPreview(await NotesAPI.previewBookmarkImport(bookmarksRequest(wizard.choices)));
        // Typed on since: the answer is for older text.
        if (wizard.choices.prefixText !== typed) return;
        alreadyThere = { bookmarksAlreadyThere: preview.alreadyThereCount, bookmarksImportedBefore: preview.importedBefore };
    }
    wizard.chooseMany({
        prefixCheckedFor: typed, prefixFolder: answer.folder, prefixExists: answer.exists, prefixProblem: answer.problem,
        prefixImportedBefore: answer.importedBefore, ...alreadyThere,
    });
    const status = screen.querySelector('.wizard-prefix-status');
    if (status === null || !status.isConnected) return;
    status.innerHTML = prefixStatusHtml(wizard.choices);
    // Next follows the answer (the wizard listens for input).
    screen.dispatchEvent(new Event('input'));
}

function validatePrefixAnswer(answer) {
    if (typeof answer.folder !== 'string' || typeof answer.exists !== 'boolean' || typeof answer.problem !== 'string'
        || typeof answer.importedBefore !== 'string') {
        throw new Error('Import folder check answered malformed');
    }
    return answer;
}

// --- What comes in, for a folder of files (folder-import-and-file-previews.md §3) --------

async function scanFolder(wizard) {
    const run = wizard.openGeneration;
    // A dropped folder: its checklist from the browser's list of its files, nothing sent yet.
    const scan = wizard.choices.droppedFolderId === ''
        ? await NotesAPI.scanImportFolder(wizard.choices.folderPath, wizard.choices.changedSince)
        : await NotesAPI.scanImportListing(heldDroppedFolder(wizard.choices.droppedFolderId).files
            .filter(({ file }) => isChangedSince(file.lastModified, wizard.choices.changedSince))
            .map(({ path, size }) => ({ path, size })));
    if (!wizard.isCurrentOpen(run)) return;
    if (!Array.isArray(scan.groups) || !Number.isInteger(scan.freeBytes)) {
        throw new Error('Import folder scan answered malformed');
    }
    // The smart defaults: the junk kinds start unticked; the user decides.
    const excludedGroups = scan.groups.filter((group) => group.isSkippedByDefault).map((group) => group.key);
    wizard.chooseMany({ scan, excludedGroups, fileExceptions: [] });
    wizard.redrawScreen();
}

// --- A folder dropped on the page (docs/design/desktop-drops-into-folders.md) --------
// The browser lists its files for the checklist; the ticked ones are then copied, one by one,
// into a holding folder on the server, outside the vault, which the rest of the walkthrough
// reads as a folder chosen on this computer. Closing the walkthrough discards it.

function hasFolder(choices) {
    if (choices.folderPath !== '') return true;
    return choices.droppedFolderId !== '';
}

function uploadSelection(choices) {
    return JSON.stringify(tickedFiles(choices).map(([, path]) => path));
}

function isUploaded(choices) {
    return choices.uploadedSelection !== '' && choices.uploadedSelection === uploadSelection(choices);
}

/** The walkthrough's choices for a folder dropped on the page, held as droppedFolderId:
 * Any folder, the folder in, going into intoFolder ('' for the top) under its own name. */
export function droppedFolderChoices(droppedFolderId, folder, intoFolder) {
    return {
        source: FILES_SOURCE, droppedFolderId, folderName: folder.name, fileCount: folder.files.length,
        imageCount: folder.files.filter(({ path }) => COMPRESSIBLE_IMAGE_RE.test(path)).length,
        prefixText: `${intoFolder}${folder.name}`,
    };
}

/** The walkthrough's choices for files dropped on the page that it opens partway for: text files
 * with a Markdown file among them (files-shown-not-copied.md §5), or images dropped on a folder in
 * the tree. Copied to a holding folder and scanned first, so it opens at droppedFilesStartStep,
 * going into intoFolder ('' for the top, in no folder). */
export async function droppedFilesChoices(files, intoFolder) {
    if (!Array.isArray(files) || files.length === 0 || !files.every((file) => file instanceof File)) {
        throw new Error('droppedFilesChoices requires the dropped files');
    }
    const started = await NotesAPI.startImportUpload();
    if (typeof started.uploadId !== 'string' || typeof started.folderPath !== 'string') {
        throw new Error('The import upload answered malformed');
    }
    // As the server writes paths (macOS gives names decomposed).
    for (const file of files) await NotesAPI.uploadImportFile(started.uploadId, file.name.normalize('NFC'), file);
    const scan = await NotesAPI.scanImportFolder(started.folderPath, '');
    if (!Array.isArray(scan.groups) || !Number.isInteger(scan.freeBytes)) {
        throw new Error('Import folder scan answered malformed');
    }
    let prefix = { prefixCheckedFor: null, prefixFolder: '', prefixExists: false, prefixProblem: '', prefixImportedBefore: '' };
    // The Folder screen, which checks the folder's name, isn't shown: checked here.
    if (intoFolder !== '') {
        const answer = validatePrefixAnswer(await NotesAPI.checkImportPrefixFolder(intoFolder, files[0].name));
        prefix = {
            prefixCheckedFor: intoFolder, prefixFolder: answer.folder, prefixExists: answer.exists, prefixProblem: answer.problem,
            prefixImportedBefore: answer.importedBefore,
        };
    }
    return {
        source: FILES_SOURCE, folderPath: started.folderPath, uploadId: started.uploadId, folderName: files[0].name,
        fileCount: files.length, imageCount: NONE, scan, excludedGroups: [], fileExceptions: [],
        prefixText: intoFolder, ...prefix,
    };
}

export const MARKDOWN_STEP = 'markdown';
const TEXT_STEP = 'text';
const GRAPH_STEP = 'graph';
const IMAGES_STEP = 'images';

/** The screen a drop of files opens at: Markdown's when there is any, then images'. */
export function droppedFilesStartStep(files) {
    return files.some((file) => MARKDOWN_FILE_RE.test(file.name)) ? MARKDOWN_STEP : IMAGES_STEP;
}

export async function discardDroppedUpload(wizard) {
    const uploadId = wizard.choices.uploadId;
    if (uploadId === '') return;
    wizard.chooseMany({ uploadId: '', uploadedSelection: '', folderPath: '' });
    await NotesAPI.discardImportUpload(uploadId);
}

function uploadHtml(choices) {
    const count = tickedFiles(choices).length;
    if (isUploaded(choices)) {
        return `<div class="wizard-import-progress"><div class="wizard-progress-fill" style="width: ${PERCENT}%"></div></div>
            <p class="wizard-import-count">Copied ${count} ${filesWord(count)}.</p>`;
    }
    return `<div class="wizard-import-progress is-indeterminate"><div class="wizard-progress-fill"></div></div>
        <p class="wizard-import-count">Copying ${count} ${filesWord(count)}…</p>`;
}

// The ticked files, one by one; stops if the walkthrough leaves this screen (a new choice of
// files copies them again into a new holding folder).
async function uploadDroppedFiles(screen, wizard) {
    if (isUploaded(wizard.choices)) return;
    await discardDroppedUpload(wizard);
    const selection = uploadSelection(wizard.choices);
    const folder = heldDroppedFolder(wizard.choices.droppedFolderId);
    const fileOfPath = new Map(folder.files.map(({ path, file }) => [path, file]));
    const paths = tickedFiles(wizard.choices).map(([, path]) => path);
    const progress = progressReporter(screen);
    const run = wizard.openGeneration;
    const started = await NotesAPI.startImportUpload();
    if (typeof started.uploadId !== 'string' || typeof started.folderPath !== 'string') {
        throw new Error('The import upload answered malformed');
    }
    // Closed meanwhile: its holding folder is not the walkthrough's yet, so it goes here.
    if (!wizard.isCurrentOpen(run)) {
        await NotesAPI.discardImportUpload(started.uploadId);
        return;
    }
    wizard.choose('uploadId', started.uploadId);
    for (const [index, path] of paths.entries()) {
        // Closed, the walkthrough discarded its holding folder itself (ImportWizard.onClose).
        if (!wizard.isCurrentOpen(run)) return;
        if (!screen.isConnected) {
            await discardDroppedUpload(wizard);
            return;
        }
        progress.counted(index, paths.length, `Copying ${index + 1} of ${paths.length} ${filesWord(paths.length)}…`);
        await NotesAPI.uploadImportFile(started.uploadId, path, fileOfPath.get(path));
    }
    if (!wizard.isCurrentOpen(run)) return;
    wizard.chooseMany({ folderPath: started.folderPath, uploadedSelection: selection });
    if (!screen.isConnected) return;
    wizard.redrawScreen();
    wizard.next();
}

function isTicked(choices, key) {
    return !choices.excludedGroups.includes(key);
}

// A file is ticked as its kind is, unless it was ticked against it (fileExceptions); one over
// the size limit never comes in.
function isFileTicked(choices, flipped, groupKey, path) {
    return isTicked(choices, groupKey) !== flipped.has(path);
}

// The files that will come in: [group key, path, size] of each.
function tickedFiles(choices) {
    const flipped = new Set(choices.fileExceptions);
    return choices.scan.groups.flatMap((group) => group.files
        .filter(([path]) => isFileTicked(choices, flipped, group.key, path))
        .map(([path, size]) => [group.key, path, size]));
}

function tickedBytes(choices) {
    return tickedFiles(choices).reduce((total, [, , size]) => total + size, NONE);
}

// A kind some of whose files were ticked against it shows its box as a dash.
function isKindMixed(choices, group) {
    const flipped = new Set(choices.fileExceptions);
    return group.files.some(([path]) => flipped.has(path));
}

const NONE = 0;
const SINGLE = 1;

function filesWord(count) {
    return count === SINGLE ? 'file' : 'files';
}

// A bar's length, out of the largest (the bars compare kinds with each other).
function barPercent(bytes, largest) {
    if (largest === NONE) return NONE;
    return Math.max((bytes / largest) * PERCENT, MIN_BAR_PERCENT);
}

const MIN_BAR_PERCENT = 1;

function checklistHtml(choices) {
    if (choices.scan === null) return '<p class="wizard-note">Reading the folder…</p>';
    const { groups, freeBytes } = choices.scan;
    const largest = largestKindBytes(choices);
    const rows = groups.map((group) => {
        const isOpen = choices.openKinds.includes(group.key);
        const boxId = `wizard-kind-${group.key}`;
        const mixed = isKindMixed(choices, group) ? ' data-wizard-mixed' : '';
        return `
            <div class="wizard-kind-group" data-wizard-kind-group="${escapeHtml(group.key)}">
                <div class="wizard-kind">
                    <button type="button" class="wizard-kind-arrow" data-wizard-kind-open="${escapeHtml(group.key)}"
                        aria-expanded="${isOpen}" title="Show its files">${isOpen ? '▾' : '▸'}</button>
                    <input type="checkbox" id="${boxId}" data-wizard-kind="${escapeHtml(group.key)}"${isTicked(choices, group.key) ? ' checked' : ''}${mixed}>
                    <label class="wizard-kind-label" for="${boxId}">${escapeHtml(group.label)}</label>
                    <span class="wizard-kind-count">${group.fileCount.toLocaleString()} ${filesWord(group.fileCount)}</span>
                    <span class="wizard-kind-size">${escapeHtml(formatByteSize(group.bytes))}</span>
                    ${kindBarHtml(choices, group, largest)}
                </div>
                ${isOpen ? kindFilesHtml(group, choices) : ''}
            </div>`;
    }).join('');
    return `
        <div class="wizard-kinds">${rows}</div>
        <div class="wizard-total">${totalHtml(choices)}</div>`;
}

// A kind's bar, as long as its size beside the largest: green for what will be imported,
// grey for what won't (the maintainer, 2026-11-01), both when its files are mixed.
function kindBarHtml(choices, group, largest) {
    const flipped = new Set(choices.fileExceptions);
    const importedBytes = group.files
        .filter(([path]) => isFileTicked(choices, flipped, group.key, path))
        .reduce((total, [, size]) => total + size, NONE);
    const whole = barPercent(group.bytes, largest);
    let imported = NONE;
    if (group.bytes > NONE) imported = (importedBytes / group.bytes) * whole;
    return `<span class="wizard-kind-bar" data-wizard-kind-bar><span class="is-imported" style="width:${imported}%"></span><span class="is-left-out" style="width:${whole - imported}%"></span></span>`;
}

function largestKindBytes(choices) {
    return choices.scan.groups.reduce((most, group) => Math.max(most, group.bytes), NONE);
}

// What is ticked against the space left: red only when it won't fit (§3).
function totalHtml(choices) {
    const { freeBytes } = choices.scan;
    const ticked = tickedBytes(choices);
    const isOver = ticked > freeBytes;
    let width = PERCENT;
    if (freeBytes > NONE) width = Math.min((ticked / freeBytes) * PERCENT, PERCENT);
    return `
            <span class="wizard-total-text${isOver ? ' is-over' : ''}">${escapeHtml(formatByteSize(ticked))} ticked, ${escapeHtml(formatByteSize(freeBytes))} free</span>
            <span class="wizard-kind-bar${isOver ? ' is-over' : ''}"><span class="is-imported" style="width:${width}%"></span></span>`;
}

// A checkbox's dash (some of a kind's files ticked against it) is set on the element, not in HTML.
function markMixedKinds(screen) {
    for (const box of screen.querySelectorAll('[data-wizard-kind]')) {
        box.indeterminate = box.hasAttribute('data-wizard-mixed');
    }
}

// A file ticked or unticked against its kind: its box is already changed; the kind's dash,
// the total and Next follow in place, the open lists staying where they are. Split and
// Write as come or go with the text ticked, which draws the screen again.
function tickFile(screen, wizard, box) {
    const path = box.dataset.wizardFile;
    const hadText = tickedTextKind(wizard.choices);
    const exceptions = wizard.choices.fileExceptions.filter((flipped) => flipped !== path);
    const isAgainstKind = box.checked !== isTicked(wizard.choices, box.dataset.wizardFileKind);
    wizard.choose('fileExceptions', isAgainstKind ? [...exceptions, path] : exceptions);
    if (tickedTextKind(wizard.choices) !== hadText) {
        wizard.redrawScreen();
        return;
    }
    const groupElement = box.closest('[data-wizard-kind-group]');
    const group = wizard.choices.scan.groups.find((candidate) => candidate.key === box.dataset.wizardFileKind);
    groupElement.querySelector('[data-wizard-kind]').indeterminate = isKindMixed(wizard.choices, group);
    groupElement.querySelector('[data-wizard-kind-bar]').outerHTML = kindBarHtml(wizard.choices, group, largestKindBytes(wizard.choices));
    screen.querySelector('.wizard-total').innerHTML = totalHtml(wizard.choices);
}

// A kind opened to show its files (the maintainer, 2026-11-01: to see which file is left
// out, by name): each file's folder and name, its size, the largest first. Built only when
// opened: a kind can hold thousands.
function kindFilesHtml(group, choices) {
    const flipped = new Set(choices.fileExceptions);
    const items = group.files.map(([path, size]) => {
        const cut = path.lastIndexOf('/');
        const folder = cut === -1 ? '' : path.slice(0, cut + 1);
        const name = path.slice(cut + 1);
        // Each file ticked as its kind is unless ticked against it (the maintainer, 2026-11-01).
        const isChecked = isFileTicked(choices, flipped, group.key, path);
        return `
            <li class="wizard-kind-file" title="${escapeHtml(path)}">
                <label class="wizard-kind-file-path">
                    <input type="checkbox" data-wizard-file="${escapeHtml(path)}" data-wizard-file-kind="${escapeHtml(group.key)}"${isChecked ? ' checked' : ''}>
                    <span class="wizard-kind-file-name"><span class="wizard-kind-file-folder">${escapeHtml(folder)}</span>${escapeHtml(name)}</span>
                </label>
                <span class="wizard-kind-size">${escapeHtml(formatByteSize(size))}</span>
            </li>`;
    }).join('');
    return `<ul class="wizard-kind-files">${items}</ul>`;
}

// Open or close a kind's files in place: the rows around it stay where they are.
function toggleKindFiles(screen, wizard, key) {
    const groupElement = screen.querySelector(`[data-wizard-kind-group="${CSS.escape(key)}"]`);
    const arrow = groupElement.querySelector('[data-wizard-kind-open]');
    const isOpen = wizard.choices.openKinds.includes(key);
    if (isOpen) {
        wizard.choose('openKinds', wizard.choices.openKinds.filter((open) => open !== key));
        groupElement.querySelector('.wizard-kind-files').remove();
    } else {
        wizard.choose('openKinds', [...wizard.choices.openKinds, key]);
        const group = wizard.choices.scan.groups.find((candidate) => candidate.key === key);
        groupElement.insertAdjacentHTML('beforeend', kindFilesHtml(group, wizard.choices));
    }
    arrow.textContent = isOpen ? '▸' : '▾';
    arrow.setAttribute('aria-expanded', String(!isOpen));
}

function checklistProblem(choices) {
    if (choices.scan === null) return 'Reading the folder…';
    if (tickedFiles(choices).length === NONE) return 'Tick at least one file.';
    if (tickedBytes(choices) > choices.scan.freeBytes) return 'The ticked files won\'t fit in the space left. Untick some.';
    return '';
}

// Split and Write as are about Markdown: asked only when Markdown files come in (the
// maintainer, 2026-11-01). Without them, a folder of files' text files come in whole.
const MARKDOWN_FILE_RE = /\.(md|markdown)$/i;

// What text a folder of files' ticked files bring: Markdown among it, .txt files alone, or none.
const TICKED_MARKDOWN = 'markdown';
const TICKED_TEXT_ALONE = 'text';
const TICKED_NO_TEXT = 'none';

function tickedTextKind(choices) {
    if (choices.source !== FILES_SOURCE || choices.scan === null) return TICKED_NO_TEXT;
    const text = tickedFiles(choices).filter(([groupKey]) => groupKey === TEXT_GROUP);
    if (text.some(([, path]) => MARKDOWN_FILE_RE.test(path))) return TICKED_MARKDOWN;
    return text.length > NONE ? TICKED_TEXT_ALONE : TICKED_NO_TEXT;
}

function bringsInMarkdown(choices) {
    if (choices.source === EXPORTED_FILE_SOURCE) return false;
    if (choices.source !== FILES_SOURCE) return true;
    return tickedTextKind(choices) === TICKED_MARKDOWN;
}

// A Logseq graph's Markdown is its pages: asked about under its own screen and words
// (docs/design/logseq-import.md).
function bringsInGraph(choices) {
    return choices.source === LOGSEQ_SOURCE;
}

function bringsInMarkdownFiles(choices) {
    return bringsInMarkdown(choices) && !bringsInGraph(choices);
}

// A folder of files whose ticked text is .txt files alone: asked how to split and write them
// too, under the screen's own title (decided 2026-11-29; files-shown-not-copied.md, check 27).
function bringsInTextAlone(choices) {
    return tickedTextKind(choices) === TICKED_TEXT_ALONE;
}

// The Images screen shows only when images compression shrinks come in: a folder of files'
// ticked ones, a vault's or Markdown folder's (its estimate then counts the ones notes show).
function bringsInImages(choices) {
    if (choices.source !== FILES_SOURCE) return choices.imageCount > NONE;
    if (choices.scan === null) return false;
    return tickedFiles(choices).some(([, path]) => COMPRESSIBLE_IMAGE_RE.test(path));
}

// How many images and their size now, and about their size at each longest side: asked of
// the server for the choices so far, kept while they stay the same (picking a card draws the
// screen again).
function hasImageEstimate(choices) {
    return choices.imageEstimate !== null && choices.imageEstimate.request === imageEstimateRequestKey(choices);
}

function imageEstimateHtml(choices) {
    if (!hasImageEstimate(choices)) return '<p class="wizard-intro">Measuring the images…</p>';
    const { imageCount, imageBytes } = choices.imageEstimate.estimate;
    return `<p class="wizard-intro">${imageCount} ${imageCount === 1 ? 'image' : 'images'}, ${escapeHtml(formatByteSize(imageBytes))} now</p>`;
}

// Compressing: the longest side, each card with about what the images come to at it.
function imageSizesHtml(choices) {
    if (choices.imagesAs !== IMAGES_COMPRESSED) return '';
    const cards = IMAGE_LONGEST_SIDES.map((side) => ({ value: side, title: `${side} px`, badge: '', text: imageSizeText(choices, side) }));
    return `
        <h3 class="wizard-choice-group">Longest side</h3>
        ${choiceCardsHtml('imageLongestSide', choices.imageLongestSide, cards, 'quad')}`;
}

function imageSizeText(choices, side) {
    if (!hasImageEstimate(choices)) return '…';
    return `about ${formatByteSize(choices.imageEstimate.estimate.compressedBytes[side])}`;
}

// The estimate is the same whatever is chosen on this screen.
function imageEstimateRequestKey(choices) {
    return JSON.stringify({ ...importRequest(choices), compressesImages: false, imageLongestSide: Number(FIRST_IMAGE_LONGEST_SIDE) });
}

async function estimateImages(screen, wizard) {
    const request = imageEstimateRequestKey(wizard.choices);
    if (wizard.choices.imageEstimate !== null && wizard.choices.imageEstimate.request === request) return;
    const run = wizard.openGeneration;
    const estimate = await NotesAPI.estimateImportImages(JSON.parse(request));
    // A big folder's estimate can answer after the walkthrough closed (2026-11-02): dropped.
    if (!wizard.isCurrentOpen(run)) return;
    if (!Number.isInteger(estimate.imageCount) || !Number.isInteger(estimate.imageBytes)
        || IMAGE_LONGEST_SIDES.some((side) => !Number.isInteger(estimate.compressedBytes[side]))) {
        throw new Error('Import image estimate answered malformed');
    }
    // Asked twice for these choices (the screen drawn twice, Compress picked while the first ran):
    // the first answer kept, and each screen still shows it.
    if (!hasImageEstimate(wizard.choices)) wizard.choose('imageEstimate', { request, estimate });
    const line = screen.querySelector('.wizard-image-estimate');
    if (line === null || !line.isConnected) return;
    line.innerHTML = imageEstimateHtml(wizard.choices);
    // The cards on screen take their sizes in place: drawn again, they would lose their clicks.
    for (const card of screen.querySelectorAll('[data-choice-key="imageLongestSide"]')) {
        card.querySelector('.wizard-choice-text').textContent = imageSizeText(wizard.choices, card.dataset.choiceValue);
    }
}

function prefixProblem(choices) {
    if (choices.prefixText.trim() === '') return '';
    if (choices.prefixCheckedFor !== choices.prefixText) return 'Checking the folder name…';
    if (choices.prefixProblem !== '') return choices.prefixProblem;
    if (isBookmarks(choices)) {
        // Bookmarks go into a folder that exists; with every one already there there is
        // nothing to import.
        if (choices.bookmarkCount > NONE && choices.bookmarksAlreadyThere === choices.bookmarkCount) {
            return 'Every bookmark in this file is already in that folder: there is nothing new to import.';
        }
        return '';
    }
    return '';
}

// The screen that asks how text becomes notes, on a sample. Shown for Markdown, and, under its
// own title, for a folder of files whose ticked text is .txt files alone (decided 2026-11-29).
function textFilesStep(key, label, title, applies) {
    return makeStep({
            key, label, title,
            intro: 'Shown on a sample: this is exactly how the notes will look in MetaList.',
            nextLabel: NEXT, isAction: false, applies,
            render: (choices) => `
                <div class="wizard-split is-choices-wide">
                    <div>${markdownChoicesHtml(choices)}</div>
                    <div>
                        <span class="wizard-caption">${sampleCaption(choices)}</span>
                        ${sampleHtml(choices)}
                    </div>
                </div>`,
            wire: NOTHING_TO_WIRE,
            // The sample follows both choices in place: a split moves its notes, the format
            // slides Markdown's marks in or out (CSS transitions on the sample's class).
            onChoice: (screen, key, value, wizard) => {
                // Notes or files changes what the screen asks: drawn again.
                if (key === 'markdownAs') {
                    wizard.redrawScreen();
                    return;
                }
                markChosenCards(screen, key, value);
                const sample = screen.querySelector('.wizard-write-sample');
                if (key === 'split') {
                    animateSample(sample.querySelector('.wizard-sample-tree'), value);
                    return;
                }
                for (const content of CONTENTS) {
                    sample.classList.toggle(`is-${content.value}`, content.value === value);
                }
            },
            onNext: null, problems: null, missing: NOTHING_MISSING,
        });
}

/**
 * The import's steps (no AI in them: the maintainer, 2026-11-01). withSourceStep: the import
 * wizard asks where from; the new vault wizard has asked already. withSummaryAndRun: the
 * import's own preview and run end it; the new vault wizard ends with its own, for the
 * whole setup.
 */
export function importSteps({ withSourceStep, withSummaryAndRun }) {
    return [
        makeStep({
            key: 'source', label: 'Source', title: 'What are you importing?',
            intro: '',
            nextLabel: NEXT, isAction: false, applies: () => withSourceStep,
            render: (choices) => choiceCardsHtml('source', choices.source, SOURCES, 'stacked'),
            wire: NOTHING_TO_WIRE, onChoice: null, onNext: null,
            // None is chosen for you (the maintainer, 2026-11-01).
            problems: null, missing: ({ source }) => (source === '' ? 'Choose what you are importing.' : ''),
        }),
        makeStep({
            key: 'folder', label: 'Folder', title: 'Choose the folder',
            intro: '',
            nextLabel: NEXT, isAction: false, applies: (choices) => choices.source !== EXPORTED_FILE_SOURCE,
            // The folder to import and the folder it goes into in MetaList, on one screen (the
            // maintainer, 2026-11-01): the second starts as the first's name.
            render: (choices) => {
                const source = sourceOf(choices);
                // The card opens the folder dialog too, as Choose Folder… does (the maintainer, 2026-11-01).
                let chosen = '<div class="wizard-folder-chosen is-empty" role="button" tabindex="0" title="Choose Folder…">No folder chosen yet</div>';
                let into = '';
                if (hasFolder(choices)) {
                    // Chosen: drawn as a chosen card is, with its check (the maintainer, 2026-11-01).
                    // A folder copied up from the browser is known by its name, not the copy's path.
                    const where = [choices.droppedFolderId, choices.uploadId].every((id) => id === '') ? choices.folderPath : choices.folderName;
                    chosen = `<div class="wizard-folder-chosen is-chosen" role="button" tabindex="0" title="${escapeHtml(where)}">
                        <span class="wizard-choice-check" aria-hidden="true">✓</span>
                        <span class="wizard-folder-name">${escapeHtml(choices.folderName)}</span>
                        <span class="wizard-folder-counts">${choices.fileCount} ${escapeHtml(source.fileWord)}</span></div>`;
                    into = `${prefixFieldHtml(choices)}${changedSinceFieldHtml(choices)}`;
                }
                return `<p class="wizard-intro">${escapeHtml(source.folderIntro)}</p>
                    ${chosen}<button type="button" class="secondary-btn wizard-choose-folder" data-wizard-focus>Choose Folder…</button>${FOLDER_CHOOSER_HTML}${into}`;
            },
            wire: (screen, wizard) => {
                screen.querySelector('.wizard-choose-folder').onclick = async () => chooseFolder(wizard, screen);
                const chooser = screen.querySelector('.wizard-folder-chooser');
                chooser.onchange = async () => chooseFolderInBrowser(wizard, chooser.files);
                const card = screen.querySelector('.wizard-folder-chosen');
                card.onclick = async () => chooseFolder(wizard, screen);
                card.onkeydown = (event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    void chooseFolder(wizard, screen);
                };
                wirePrefixField(screen, wizard);
                wireChangedSinceField(screen, wizard);
            },
            onChoice: null, onNext: null,
            problems: null, missing: (choices) => {
                if (!hasFolder(choices)) return 'Choose the folder first.';
                if (choices.fileCount === 0) return 'That folder holds nothing this import reads. Choose another.';
                return prefixProblem(choices);
            },
        }),
        makeStep({
            key: 'exportFile', label: 'File', title: 'Choose the file',
            intro: '',
            nextLabel: NEXT, isAction: false, applies: (choices) => choices.source === EXPORTED_FILE_SOURCE,
            render: (choices) => exportFileHtml(choices),
            wire: (screen, wizard) => {
                screen.querySelector('.wizard-choose-folder').onclick = () => chooseExportFile(wizard);
                const card = screen.querySelector('.wizard-folder-chosen');
                card.onclick = () => chooseExportFile(wizard);
                card.onkeydown = (event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    chooseExportFile(wizard);
                };
                wirePrefixField(screen, wizard);
            },
            onChoice: null, onNext: null,
            problems: null, missing: (choices) => {
                if (choices.exportFileName === '') return 'Choose the file first.';
                if (choices.exportFileProblem !== '') return choices.exportFileProblem;
                if (isMetalist(choices)) return '';
                return prefixProblem(choices);
            },
        }),
        // A MetaList export: what to import, and how its tags are named (metalist-html-exchange.md §2.3).
        makeStep({
            key: 'metalistWhat', label: 'Choices', title: 'What should be imported?',
            intro: '',
            nextLabel: NEXT, isAction: false, applies: isMetalist,
            render: (choices) => metalistWhatHtml(choices),
            wire: (screen, wizard) => wireMetalistWhat(screen, wizard),
            onChoice: metalistWhatChosen, onNext: null, problems: null, missing: metalistWhatMissing,
        }),
        makeStep({
            key: 'kinds', label: 'Files', title: 'What should be imported?',
            intro: 'Everything in the folder, by kind of file, largest first. Untick what you don\'t want; nothing is copied yet.',
            nextLabel: NEXT, isAction: false, applies: (choices) => choices.source === FILES_SOURCE,
            render: (choices) => checklistHtml(choices),
            wire: (screen, wizard) => {
                if (wizard.choices.scan === null) {
                    void scanFolder(wizard);
                    return;
                }
                for (const arrow of screen.querySelectorAll('[data-wizard-kind-open]')) {
                    arrow.onclick = () => toggleKindFiles(screen, wizard, arrow.dataset.wizardKindOpen);
                }
                markMixedKinds(screen);
                for (const box of screen.querySelectorAll('[data-wizard-kind]')) {
                    // A kind's box sets all its files again: the ones ticked against it follow it.
                    box.onchange = () => {
                        const key = box.dataset.wizardKind;
                        const group = wizard.choices.scan.groups.find((candidate) => candidate.key === key);
                        const paths = new Set(group.files.map(([path]) => path));
                        const others = wizard.choices.excludedGroups.filter((excluded) => excluded !== key);
                        wizard.chooseMany({
                            excludedGroups: box.checked ? others : [...others, key],
                            fileExceptions: wizard.choices.fileExceptions.filter((path) => !paths.has(path)),
                        });
                        wizard.redrawScreen();
                    };
                }
                // The files' boxes, in lists opened later too.
                screen.querySelector('.wizard-kinds').onchange = (event) => {
                    if (event.target instanceof HTMLInputElement && event.target.hasAttribute('data-wizard-file')) {
                        tickFile(screen, wizard, event.target);
                    }
                };
            },
            onChoice: null, onNext: null, problems: null, missing: checklistProblem,
        }),
        makeStep({
            key: 'upload', label: 'Copy', title: 'Copying your files',
            intro: 'The files you ticked are copied to MetaList. Nothing is in your vault until you import.',
            nextLabel: NEXT, isAction: false, applies: (choices) => choices.droppedFolderId !== '',
            render: (choices) => uploadHtml(choices),
            wire: (screen, wizard) => {
                void uploadDroppedFiles(screen, wizard);
            },
            onChoice: null, onNext: null,
            problems: null, missing: (choices) => (isUploaded(choices) ? '' : 'Your files are still being copied.'),
        }),
        textFilesStep(MARKDOWN_STEP, 'Markdown', 'How should your Markdown files come in?', bringsInMarkdownFiles),
        textFilesStep(GRAPH_STEP, 'Pages', 'How should your pages come in?', bringsInGraph),
        textFilesStep(TEXT_STEP, 'Text', 'How should your text files come in?', bringsInTextAlone),
        makeStep({
            key: 'images', label: 'Images', title: 'Should images be compressed?',
            intro: '',
            nextLabel: NEXT, isAction: false, applies: bringsInImages,
            render: (choices) => `
                <div class="wizard-image-estimate">${imageEstimateHtml(choices)}</div>
                ${choiceCardsHtml('imagesAs', choices.imagesAs, IMAGES_AS, 'pair')}
                <div class="wizard-image-sizes">${imageSizesHtml(choices)}</div>`,
            wire: (screen, wizard) => {
                void estimateImages(screen, wizard);
            },
            // Compress or not shows or hides the sizes: drawn again.
            onChoice: (screen, key, value, wizard) => {
                if (key === 'imagesAs') {
                    wizard.redrawScreen();
                    return;
                }
                markChosenCards(screen, key, value);
            },
            onNext: null, problems: null, missing: NOTHING_MISSING,
        }),
        makeStep({
            key: 'summary', label: 'Summary', title: 'Ready to import',
            intro: 'Here is what the import will do. Nothing has changed yet.',
            nextLabel: NEXT, isAction: false, applies: () => withSummaryAndRun,
            render: () => '<div class="wizard-preview"><p class="wizard-note">Reading your files…</p></div>',
            wire: async (screen, wizard) => fillImportPreview(screen, wizard, '.wizard-preview'),
            onChoice: null, onNext: null, problems: null,
            missing: (choices) => {
                if (isMetalist(choices)) return metalistSummaryMissing(choices);
                return choices.nothingToBringIn ? NOTHING_TO_BRING_IN : '';
            },
        }),
        ...(withSummaryAndRun ? [runStep({ key: 'importing', label: 'Import', title: 'Importing…', run: runImport })] : []),
    ];
}

// A run's choices: no source yet (the person picks one), Split and Write as on the recommended.
export function importChoices() {
    return {
        source: '', folderPath: '', folderName: '', fileCount: 0, split: 'paragraphs', content: 'rich',
        // A folder of files: what the server read of it ({ groups, freeBytes }, null
        // until read) and the kinds unticked in its checklist.
        scan: null, excludedGroups: [],
        // The kinds opened to show their files, and the files ticked against their kind.
        openKinds: [], fileExceptions: [],
        // A folder of files' Markdown files: turned into notes (recommended) or kept as files.
        markdownAs: MARKDOWN_AS_NOTES,
        // Images: kept as they are unless compressed (chosen at first: the maintainer,
        // 2026-11-01); how many compression would shrink in the folder; and the server's
        // estimate ({ request, estimate }, null until asked) for the choices it was asked for.
        imagesAs: IMAGES_ORIGINALS, imageLongestSide: FIRST_IMAGE_LONGEST_SIDE, imageCount: 0, imageEstimate: null,
        // The folder the notes go into, as typed (the vault's name once a folder is chosen), and
        // what the server last said of it (prefixStatusHtml): an existing one is added to, and
        // when this folder last came into it ('' for never).
        prefixText: '', prefixCheckedFor: null, prefixFolder: '', prefixExists: false, prefixProblem: '', prefixImportedBefore: '',
        // An exported file (export-file.js): which kind it is, its name, and the sentence saying
        // it isn't an export ('' when it is); a bookmarks export's text and counts.
        fileKind: FILE_KINDS.NONE, exportFileName: '', exportFileProblem: '',
        bookmarksText: '', bookmarkCount: 0, bookmarkFolderCount: 0,
        // A MetaList export (metalist-import-steps.js).
        ...metalistChoices(),
        // How many of them an earlier import put in the folder, and when (the File step says so).
        bookmarksAlreadyThere: 0, bookmarksImportedBefore: '',
        // A folder dropped on the page (dropped-folders.js holds its files under this id; '' for
        // none), its holding folder on the server once the ticked files are copied, and which
        // files they were.
        droppedFolderId: '', uploadId: '', uploadedSelection: '',
        // Files dropped on the page: the search of the context they were dropped in ('' for
        // none), which their notes take the tags of and stay in.
        isDrop: false,
        // Importing again: only the files changed on or after this day ('' for all); what
        // happens to the notes of files that came in before (kept beside the new ones at
        // first), whether Replace takes the ones edited in MetaList too, and whether the
        // last preview found nothing to bring in.
        changedSince: '', earlierNotes: KEEP_BOTH, replacesEdited: false, nothingToBringIn: false,
    };
}
