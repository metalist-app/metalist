import { ApplicationState } from '../application-state.js';
import { BaseModal } from './base-modal.js';
import { ModeContextInstance as ModeContext } from '../mode-manager/mode-context.js';
import { escapeHtml } from '../html-escape.js';
import { setFieldMessage } from './field-message.js';
import { actionRowHtml } from './action-row.js';
import { formatByteSize } from '../byte-sizes.js';

// The most earlier suggestions the server accepts (MAX_PREVIOUS_TITLES in
// app/services/agent/export_title_suggestions.py).
const MAX_PREVIOUS_TITLES = 10;

// Export and Print options (docs/ui/controls.md), one step before the file or
// the browser's print dialog. Both set their title (the heading and page title;
// an export's file name, the name Save as PDF suggests), from a smart default
// selected so typing replaces it. When what goes out includes @password or
// @username notes, the same dialog offers to include them (unchecked: hidden).
// A download offers Include MetaList Data (ticked): the notes as stored, their tags and dates, out
// of sight, for another MetaList to import; with rules about its tags, Include N Tag Rules under it
// (ticked, dimmed while the data is unticked; metalist-html-exchange.md §1). No tag shows on the
// page. An export whose notes link to notes that are not in it offers Include N Referenced Notes
// (unticked), and ticking that changes what the boxes under it count (decided 2026-12-02).
// Enter confirms; Escape or Cancel does nothing. Nothing is remembered.
//
// With an AI set up, "Suggest with AI" asks it for a title; only
// pressing it does. While it asks, the button is Stop, and typing in the
// field, Print or Cancel stop it too: the field never changes under the user.
// The answer replaces the field's text, selected, and Cmd/Ctrl+Z brings back
// what was there; asking again gets a different title. A failure floats on the
// dialog until the next action, moving nothing.
const PURPOSES = Object.freeze({
    print: Object.freeze({
        eyebrow: 'Print',
        heading: 'Title',
        action: 'Print',
        includedWarning: 'Anyone who sees this print can read them.',
    }),
    download: Object.freeze({
        eyebrow: 'Export as HTML',
        heading: 'Title',
        action: 'Export',
        includedWarning: 'Anyone who opens this file can read them. It is not encrypted.',
    }),
});

// What the dialog says under the title about the AI, by availability.
const AI_TITLE_NOTES = Object.freeze({
    partial: 'Private notes are not sent to the AI.',
    private: "These notes are private, so the AI can't suggest a title.",
});
const AI_TITLE_AVAILABILITIES = Object.freeze(['unavailable', 'nothing', 'private', 'partial', 'ready']);

// What the checkbox includes: the passwords, the usernames, or both, as shown.
function includeCredentialsLabel({ passwordCount, usernameCount }) {
    if (passwordCount > 0 && usernameCount > 0) {
        return 'Include Unredacted Usernames and Passwords';
    }
    return passwordCount > 0 ? 'Include Unredacted Passwords' : 'Include Unredacted Usernames';
}

// A download carries its files inside the page unless this is unticked (the maintainer,
// 2026-11-29: an export never leaves information out unasked); the label says how many and how
// much they add. Pictures are in the page either way.
function includeFilesLabel({ fileCount, fileBytes }) {
    return `Include ${fileCount} ${fileCount === 1 ? 'File' : 'Files'} (${formatByteSize(fileBytes)})`;
}

// A download can bring the notes its links go to that are not in it: at the end, under a rule.
function includeLinkedNotesLabel(linkedNoteCount) {
    return `Include ${linkedNoteCount} Referenced ${linkedNoteCount === 1 ? 'Note' : 'Notes'}`;
}

const LINKED_NOTES_DETAIL = 'The notes these link to, added at the end with the notes under them.';
const DATA_DETAIL = 'The notes as stored, with their tags, dates and AI-proposed tags, out of sight in the file, for importing into MetaList.';

// The rules about the exported tags: how many in the label, each of them in its tooltip.
function includeRulesLabel(rules) {
    return `Include ${rules.length} Tag ${rules.length === 1 ? 'Rule' : 'Rules'}`;
}
// The boxes, each with its id and how it starts.
const CHOICES = Object.freeze({
    linkedNotes: Object.freeze({ id: 'export-linked-notes-include', startsTicked: false }),
    data: Object.freeze({ id: 'export-data-include', startsTicked: true }),
    rules: Object.freeze({ id: 'export-rules-include', startsTicked: true }),
    files: Object.freeze({ id: 'export-files-include', startsTicked: true }),
    credentials: Object.freeze({ id: 'export-passwords-include', startsTicked: false }),
});

function tickedAttribute(isTicked) {
    return isTicked ? ' checked' : '';
}

// What goes out, by whether the linked notes go with it.
function holdingsOf(state, ticks) {
    return ticks.linkedNotes ? state.holdingsWithLinkedNotes : state.holdings;
}

// The boxes whose counts follow the Referenced Notes box, which sits above them: ticking it moves
// nothing above the pointer.
function dependentChoicesHtml(state, ticks) {
    const purpose = PURPOSES[state.purpose];
    const holdings = holdingsOf(state, ticks);
    const rulesChoice = holdings.rules.length === 0 ? '' : `
                    <label class="export-password-toggle export-rules-toggle" title="${escapeHtml(holdings.rules.join('\n'))}"><input type="checkbox" id="${CHOICES.rules.id}"${tickedAttribute(ticks.rules)}${ticks.data ? '' : ' disabled'}><span>${escapeHtml(includeRulesLabel(holdings.rules))}</span></label>`;
    const dataChoice = state.purpose !== 'download' ? '' : `
                <fieldset class="export-password-choice export-data-choice">
                    <label class="export-password-toggle" title="${escapeHtml(DATA_DETAIL)}"><input type="checkbox" id="${CHOICES.data.id}"${tickedAttribute(ticks.data)}><span>Include MetaList Data</span></label>${rulesChoice}
                </fieldset>`;
    const filesChoice = state.purpose !== 'download' || holdings.fileCount === 0 ? '' : `
                <fieldset class="export-password-choice export-files-choice">
                    <label class="export-password-toggle"><input type="checkbox" id="${CHOICES.files.id}"${tickedAttribute(ticks.files)}><span>${escapeHtml(includeFilesLabel(holdings))}</span></label>
                </fieldset>`;
    const passwordChoice = holdings.passwordCount === 0 && holdings.usernameCount === 0 ? '' : `
                <fieldset class="export-password-choice">
                    <label class="export-password-toggle"><input type="checkbox" id="${CHOICES.credentials.id}"${tickedAttribute(ticks.credentials)}><span>${includeCredentialsLabel(holdings)}</span></label>
                    <p class="export-password-warning">${escapeHtml(purpose.includedWarning)}</p>
                </fieldset>`;
    return `${dataChoice}${filesChoice}${passwordChoice}`;
}

const moduleState = ApplicationState.createFields('export-options-modal', {
    modal: null,
});

class ExportOptionsModal extends BaseModal {
    constructor() {
        super('exportOptionsModal', 'export-options-modal');
        this._pendingResolve = null;
        this._request = null;
        // The outcome of one opening: what was chosen, or nothing (cancelled).
        this._decision = null;
        // Asks the AI: (previousTitles, signal) => { title, failure }.
        this._suggestTitle = null;
        // The AI request running, if any; the titles it gave in this opening.
        this._asking = null;
        this._suggestedTitles = null;
        // Which boxes are ticked in this opening, the ones not shown included.
        this._ticks = null;

        ApplicationState.own(this, 'ExportOptionsModal', new.target === ExportOptionsModal);
    }

    getInitialModalState() {
        if (this._request === null) {
            throw new Error('ExportOptionsModal requires a request before initialization');
        }
        return { ...this._request };
    }

    validateCleanState() {
        if (ModeContext.isLoading) {
            throw new Error('Cannot open export options while the application is loading');
        }
        if (ModeContext.modalStack && ModeContext.modalStack.length > 0) {
            throw new Error(`Cannot open export options while ${ModeContext.topModal} is open`);
        }
    }

    showModalElement() {
        let modalElement = document.getElementById(this.modalElementId);
        if (!modalElement) {
            modalElement = document.createElement('div');
            modalElement.id = this.modalElementId;
            modalElement.className = 'modal';
            modalElement.style.display = 'none';
            document.body.appendChild(modalElement);
        }
        this.renderModalContent();
        modalElement.style.display = 'block';
    }

    ask(request, suggestTitle) {
        if (this.isOpen || this._pendingResolve !== null) {
            throw new Error('ExportOptionsModal is already open');
        }
        this._request = request;
        this._decision = { result: null };
        this._suggestTitle = suggestTitle;
        this._suggestedTitles = [];
        this._ticks = Object.fromEntries(Object.entries(CHOICES).map(([name, choice]) => [name, choice.startsTicked]));
        this.open();
        return new Promise((resolve) => {
            this._pendingResolve = resolve;
        });
    }

    onOpen() {
        const titleInput = document.getElementById('export-title-input');
        if (!(titleInput instanceof HTMLInputElement)) {
            throw new Error('Export options title missing');
        }
        titleInput.focus();
        titleInput.select();
    }

    onClose() {
        this._stopAsking();
        const resolve = this._pendingResolve;
        const result = this._decision.result;
        this._pendingResolve = null;
        this._request = null;
        this._decision = null;
        this._suggestTitle = null;
        this._suggestedTitles = null;
        this._ticks = null;
        if (resolve !== null) {
            resolve(result);
        }
    }

    _stopAsking() {
        if (this._asking === null) {
            return;
        }
        this._asking.abort();
        this._asking = null;
        this._showAsking(false);
        const button = document.getElementById('export-title-ai-btn');
        if (button instanceof HTMLButtonElement) {
            button.classList.remove('is-asking');
            button.setAttribute('aria-label', 'Suggest a title with AI');
        }
    }

    // A busy pointer over the dialog while the AI is asked.
    _showAsking(isAsking) {
        const content = document.querySelector(`#${this.modalElementId} .modal-content`);
        if (!(content instanceof HTMLElement)) {
            throw new Error('Export options content missing');
        }
        content.classList.toggle('is-asking-ai', isAsking);
    }

    // Why the AI gave no title floats under the field until the next action.
    _showFailure(message) {
        setFieldMessage(this._titleInput(), `The AI couldn't suggest a title: ${message}`, 'error');
    }

    _hideFailure() {
        const input = document.getElementById('export-title-input');
        if (input instanceof HTMLInputElement) {
            setFieldMessage(input, '', 'error');
        }
    }

    _titleInput() {
        const input = document.getElementById('export-title-input');
        if (!(input instanceof HTMLInputElement)) {
            throw new Error('Export title field missing');
        }
        return input;
    }

    // The AI's title replaces the field's text as an edit the field can undo.
    _applySuggestedTitle(input, title) {
        input.focus();
        input.select();
        if (!document.execCommand('insertText', false, title)) {
            throw new Error('The title field could not take the suggested title');
        }
        input.select();
        this._suggestedTitles.push(title);
    }

    async _askAiForTitle(input, button) {
        const asking = new AbortController();
        this._asking = asking;
        this._showAsking(true);
        button.classList.add('is-asking');
        button.setAttribute('aria-label', 'Stop asking the AI');
        // The titles it gave in this opening (the last ten), so it gives another.
        const { title, failure } = await this._suggestTitle(this._suggestedTitles.slice(-MAX_PREVIOUS_TITLES), asking.signal);
        if (this._asking !== asking) {
            // Stopped, or the dialog closed: the answer is not wanted.
            return;
        }
        this._stopAsking();
        if (failure !== '') {
            this._showFailure(failure);
            return;
        }
        this._applySuggestedTitle(input, title);
    }

    _renderTitleField(state) {
        const hasButton = ['ready', 'partial', 'private'].includes(state.aiTitle);
        const button = !hasButton ? '' : `
                        <button type="button" class="secondary-btn export-title-ai-btn" id="export-title-ai-btn"
                            aria-label="Suggest a title with AI"${state.aiTitle === 'private' ? ' disabled' : ''}>
                            <span class="export-title-ai-label">🤖 Suggest with AI</span>
                            <span class="export-title-ai-stop"><span class="export-title-ai-spinner" aria-hidden="true"></span>Stop</span>
                        </button>`;
        const note = Object.hasOwn(AI_TITLE_NOTES, state.aiTitle)
            ? `<p class="export-title-ai-note">${escapeHtml(AI_TITLE_NOTES[state.aiTitle])}</p>` : '';
        return `
                <div class="form-group export-title-group">
                    <div class="export-title-row">
                        <input type="text" id="export-title-input" aria-label="Title" maxlength="200" autocomplete="off" spellcheck="false">${button}
                    </div>${note}
                </div>`;
    }

    // The boxes shown say how they are ticked; one not shown keeps how it was.
    _readTicks() {
        const ticks = this._ticks;
        this._ticks = Object.fromEntries(Object.entries(CHOICES).map(([name, choice]) => {
            const box = document.getElementById(choice.id);
            return [name, box instanceof HTMLInputElement ? box.checked : ticks[name]];
        }));
    }

    // What the dialog resolves to: a box not shown has nothing to include.
    _choiceMade(name) {
        const box = document.getElementById(CHOICES[name].id);
        return box instanceof HTMLInputElement && box.checked;
    }

    renderModalContent() {
        const modalElement = document.getElementById(this.modalElementId);
        if (!(modalElement instanceof HTMLElement)) {
            throw new Error('Export options modal element missing');
        }
        const state = this.getModalState();
        const purpose = PURPOSES[state.purpose];
        // Paper has no links to follow: a print never adds the notes its links go to.
        const linkedNotesChoice = state.purpose !== 'download' || state.linkedNoteCount === 0 ? '' : `
                <fieldset class="export-password-choice export-linked-notes-choice">
                    <label class="export-password-toggle" title="${escapeHtml(LINKED_NOTES_DETAIL)}"><input type="checkbox" id="${CHOICES.linkedNotes.id}"${tickedAttribute(this._ticks.linkedNotes)}><span>${escapeHtml(includeLinkedNotesLabel(state.linkedNoteCount))}</span></label>
                </fieldset>`;
        modalElement.innerHTML = `
            <div class="modal-content alphabetize-root-notes-modal-content">
                <div class="prioritize-modal-header">
                    <p class="prioritize-modal-eyebrow">${escapeHtml(purpose.eyebrow)}</p>
                    <h3>${escapeHtml(purpose.heading)}</h3>
                </div>${this._renderTitleField(state)}${linkedNotesChoice}
                <div id="export-dependent-choices">${dependentChoicesHtml(state, this._ticks)}</div>
                ${actionRowHtml({
                    alternative: null,
                    cancel: { id: 'export-options-cancel-btn', label: 'Cancel', disabled: false, attributes: [] },
                    main: {
                        id: 'export-options-submit-btn', label: purpose.action, disabled: false, attributes: [],
                        isDestructive: false, isEnterAction: true, type: 'button',
                    },
                    rowClass: 'alphabetize-root-notes-actions',
                })}
            </div>
        `;
        // A failure shown floats until the next key or click.
        modalElement.onkeydown = () => this._hideFailure();
        modalElement.onpointerdown = () => this._hideFailure();
        const titleInput = document.getElementById('export-title-input');
        if (!(titleInput instanceof HTMLInputElement)) {
            throw new Error('Export options title missing');
        }
        // Set as a value, never as markup: the title can be any text.
        titleInput.value = state.defaultTitle;
        // Typing wins over a title still being asked for.
        titleInput.oninput = () => this._stopAsking();
        const aiButton = document.getElementById('export-title-ai-btn');
        if (aiButton instanceof HTMLButtonElement) {
            aiButton.onclick = () => {
                if (this._asking !== null) {
                    this._stopAsking();
                    return;
                }
                void this._askAiForTitle(titleInput, aiButton);
            };
        }
        const cancelButton = document.getElementById('export-options-cancel-btn');
        if (!(cancelButton instanceof HTMLButtonElement)) {
            throw new Error('Export options cancel button missing');
        }
        cancelButton.onclick = () => {
            this.close();
        };
        const submitButton = document.getElementById('export-options-submit-btn');
        if (!(submitButton instanceof HTMLButtonElement)) {
            throw new Error('Export options submit button missing');
        }
        const linkedNotesBox = document.getElementById(CHOICES.linkedNotes.id);
        if (linkedNotesBox instanceof HTMLInputElement) {
            // With the linked notes, more may go out: the boxes under this one say what.
            linkedNotesBox.onchange = () => {
                this._readTicks();
                const dependent = document.getElementById('export-dependent-choices');
                if (!(dependent instanceof HTMLElement)) {
                    throw new Error('Export options choices missing');
                }
                dependent.innerHTML = dependentChoicesHtml(state, this._ticks);
                wireDataBox();
            };
        }
        // The rules go with the data: unticking it dims their box, ticking it brings it back.
        const wireDataBox = () => {
            const dataBox = document.getElementById(CHOICES.data.id);
            if (!(dataBox instanceof HTMLInputElement)) return;
            dataBox.onchange = () => {
                const rulesBox = document.getElementById(CHOICES.rules.id);
                if (rulesBox instanceof HTMLInputElement) rulesBox.disabled = !dataBox.checked;
            };
        };
        wireDataBox();
        submitButton.onclick = () => {
            this._decision.result = {
                title: titleInput.value,
                includeCredentials: this._choiceMade('credentials'),
                // No box: nothing to carry (no files, or a print).
                includeFiles: this._choiceMade('files'),
                includeData: this._choiceMade('data'),
                // The rules go with the data, never without it.
                includeRules: this._choiceMade('data') && this._choiceMade('rules'),
                includeLinkedNotes: this._choiceMade('linkedNotes'),
            };
            this.close();
        };
    }
}

function requireHoldings(holdings) {
    if (holdings === null || typeof holdings !== 'object') {
        throw new Error('askExportOptions requires what goes out, without its linked notes and with them');
    }
    const { passwordCount, usernameCount, fileCount, fileBytes, rules } = holdings;
    if (!Number.isInteger(passwordCount) || passwordCount < 0 || !Number.isInteger(usernameCount) || usernameCount < 0) {
        throw new Error('askExportOptions requires password and username counts');
    }
    if (!Number.isInteger(fileCount) || fileCount < 0 || !Number.isInteger(fileBytes) || fileBytes < 0) {
        throw new Error('askExportOptions requires the count and size of the files a download would carry');
    }
    if (!Array.isArray(rules) || !rules.every((rule) => typeof rule === 'string')) {
        throw new Error('askExportOptions requires the tag rules about what goes out');
    }
}

// Resolves to {title, includeCredentials, includeFiles, includeData, includeRules, includeLinkedNotes},
// or null when cancelled. holdings is what goes out ({ passwordCount, usernameCount, fileCount,
// fileBytes, rules }) and holdingsWithLinkedNotes the same with the linkedNoteCount notes its links go
// to. aiTitle is { availability, suggest }: whether Suggest with AI can ask (see
// loadExportTitleAvailability), and how (prepareExportDialog).
export function askExportOptions({ purpose, defaultTitle, holdings, linkedNoteCount, holdingsWithLinkedNotes, aiTitle }) {
    if (!Object.hasOwn(PURPOSES, purpose)) {
        throw new Error(`Unknown export purpose: ${purpose}`);
    }
    if (typeof defaultTitle !== 'string') {
        throw new Error('askExportOptions requires a title string');
    }
    requireHoldings(holdings);
    requireHoldings(holdingsWithLinkedNotes);
    if (!Number.isInteger(linkedNoteCount) || linkedNoteCount < 0) {
        throw new Error('askExportOptions requires how many notes the export links to that are not in it');
    }
    if (!aiTitle || !AI_TITLE_AVAILABILITIES.includes(aiTitle.availability) || typeof aiTitle.suggest !== 'function') {
        throw new Error('askExportOptions requires the AI title availability and a way to ask');
    }
    if (moduleState.modal === null) {
        moduleState.modal = new ExportOptionsModal();
    }
    return moduleState.modal.ask(
        { purpose, defaultTitle, holdings, linkedNoteCount, holdingsWithLinkedNotes, aiTitle: aiTitle.availability },
        aiTitle.suggest,
    );
}
