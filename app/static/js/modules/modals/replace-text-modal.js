// Replace Text (Global)… (the maintainer, 2026-12-07; docs/ui/command-palette.md): the text
// to replace in every note of the vault and what replaces it, and the button saying how many
// replacements it makes in how many notes. Resolves { findText, replaceWith, noteCount }, or null when cancelled. It looks
// like Add or Remove Tag's dialog (tag-in-view-modal.js), whose styles it shares.
import { ApplicationState, stateValuesEqual } from '../application-state.js';
import { BaseModal } from './base-modal.js';
import { actionRowHtml } from './action-row.js';
import { NotesAPI } from '../api-client.js';
import { escapeHtml } from '../html-escape.js';
import { showErrorDialog } from './error-dialog.js';

// No count yet: the text is still being typed, or its count is on its way.
const NO_COUNT = -1;
const SINGLE = 1;
const FIND_ID = 'replace-text-find';
const REPLACE_ID = 'replace-text-with';
const SUBMIT_ID = 'replace-text-submit-btn';
const CANCEL_ID = 'replace-text-cancel-btn';
// Counting waits for a pause in typing, as the find bar does (find-in-list-service.js), so a word
// typed letter by letter is counted once, not once per letter.
const TYPING_PAUSE_MS = 200;

// The main button: how many replacements, in how many notes, before it is pressed (the
// maintainer, 2026-12-07). With nothing to replace it says so, as the find bar does.
export function replaceTextButtonLabel(noteCount, matchCount) {
    if (noteCount === NO_COUNT) return 'Replace';
    if (noteCount === 0) return 'No Matches';
    const notes = noteCount === SINGLE ? '1 Note' : `${noteCount} Notes`;
    return `Replace ${matchCount} in ${notes}`;
}

export class ReplaceTextModal extends BaseModal {
    constructor() {
        super('replaceTextModal', 'replace-text-modal');
        this._pendingResolve = null;
        this._decision = null;
        this._countVersion = 0;
        this._initialFindText = '';
        ApplicationState.own(this, 'ReplaceTextModal', new.target === ReplaceTextModal);
    }

    // The dialog's state, changed only where it differs: the state store refuses a change that
    // changes nothing (a count answered twice the same).
    _update(updates) {
        const current = this.getModalState();
        if (Object.entries(updates).every(([key, value]) => stateValuesEqual(current[key], value))) return;
        this.updateModalState(updates);
    }

    getInitialModalState() {
        return { findText: this._initialFindText, replaceWith: '', noteCount: NO_COUNT, matchCount: NO_COUNT };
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

    // findText: what the find bar looks for, '' when it is closed.
    openForView(findText) {
        if (this.isOpen || this._pendingResolve !== null) {
            throw new Error('ReplaceTextModal is already open');
        }
        if (typeof findText !== 'string') {
            throw new Error('ReplaceTextModal starts from the find bar\'s text');
        }
        // The state store refuses a change that changes nothing.
        if (this._initialFindText !== findText) this._initialFindText = findText;
        this._decision = { result: null };
        this.open();
        return new Promise((resolve) => {
            this._pendingResolve = resolve;
        });
    }

    onOpen() {
        // With the text to replace already there, the replacement is what is typed next.
        const { find, replace } = this.getElements();
        const field = find.value.trim() === '' ? find : replace;
        field.focus();
        field.setSelectionRange(field.value.length, field.value.length);
        void this.fetchCount();
    }

    onClose() {
        const resolve = this._pendingResolve;
        const result = this._decision.result;
        this._pendingResolve = null;
        this._decision = null;
        // An answer still on its way is for a dialog no longer open.
        this._countVersion += 1;
        resolve(result);
    }

    getElements() {
        const modalElement = document.getElementById(this.modalElementId);
        const find = modalElement?.querySelector(`#${FIND_ID}`);
        const replace = modalElement?.querySelector(`#${REPLACE_ID}`);
        const submit = modalElement?.querySelector(`#${SUBMIT_ID}`);
        if (!(find instanceof HTMLInputElement) || !(replace instanceof HTMLInputElement) || !(submit instanceof HTMLButtonElement)) {
            throw new Error('Replace text modal elements missing');
        }
        return { modalElement, find, replace, submit };
    }

    renderModalContent() {
        const modalElement = document.getElementById(this.modalElementId);
        if (!(modalElement instanceof HTMLElement)) {
            throw new Error('Replace text modal element missing');
        }
        const state = this.getModalState();
        modalElement.innerHTML = `
            <div class="modal-content prioritize-modal-content replace-text-modal-content">
                <div class="prioritize-modal-header">
                    <h3>Replace Text</h3>
                </div>
                <div class="form-group prioritize-modal-input-group">
                    <input type="text" id="${FIND_ID}" class="prioritize-modal-tag-input replace-text-input"
                        autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
                        aria-label="Find" placeholder="Find" value="${escapeHtml(state.findText)}">
                </div>
                <div class="form-group prioritize-modal-input-group">
                    <input type="text" id="${REPLACE_ID}" class="prioritize-modal-tag-input replace-text-input"
                        autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
                        aria-label="Replace with" placeholder="Replace with" value="${escapeHtml(state.replaceWith)}">
                </div>
                ${actionRowHtml({
                    alternative: null,
                    cancel: { id: CANCEL_ID, label: 'Cancel', disabled: false, attributes: [] },
                    main: {
                        id: SUBMIT_ID, label: replaceTextButtonLabel(state.noteCount, state.matchCount), disabled: false, attributes: [],
                        isDestructive: false, isEnterAction: true, type: 'button',
                    },
                    rowClass: 'prioritize-modal-actions',
                })}
            </div>
        `;
        this.setupFormEventListeners();
        this.syncButton();
    }

    setupFormEventListeners() {
        const { find, replace, submit } = this.getElements();
        for (const input of [find, replace]) {
            input.oninput = () => {
                this._update({ findText: find.value, replaceWith: replace.value, noteCount: NO_COUNT, matchCount: NO_COUNT });
                this.syncButton();
                this.countAfterTypingPause();
            };
        }
        document.getElementById(CANCEL_ID).onclick = () => this.close();
        submit.onclick = () => this.submit();
    }

    syncButton() {
        const state = this.getModalState();
        const { submit } = this.getElements();
        submit.textContent = replaceTextButtonLabel(state.noteCount, state.matchCount);
        // Nothing to replace: the button dims, as the find bar's arrows do with no matches.
        submit.disabled = state.noteCount === 0;
    }

    submit() {
        const state = this.getModalState();
        if (state.findText.trim() === '') {
            void showErrorDialog([{ text: 'Enter the text to replace.', fieldId: FIND_ID }]);
            return;
        }
        if (state.noteCount === NO_COUNT) {
            // Counted as soon as it is typed; pressed sooner, the count comes first.
            void this.fetchCount().then(() => {
                if (this.isOpen && this.getModalState().noteCount !== NO_COUNT) this.submit();
            });
            return;
        }
        if (state.noteCount === 0) {
            void showErrorDialog([{ text: `No note has ${state.findText.trim()}.`, fieldId: FIND_ID }]);
            return;
        }
        this._decision.result = { findText: state.findText, replaceWith: state.replaceWith, noteCount: state.noteCount };
        this.close();
    }

    // Counts once typing has paused; a letter typed before then, or closing, starts it over.
    countAfterTypingPause() {
        const version = this._countVersion + 1;
        this._countVersion = version;
        window.setTimeout(() => {
            if (version !== this._countVersion || !this.isOpen) return;
            void this.fetchCount();
        }, TYPING_PAUSE_MS);
    }

    async fetchCount() {
        const version = this._countVersion + 1;
        this._countVersion = version;
        const state = this.getModalState();
        if (state.findText.trim() === '') return;
        const { noteCount, matchCount } = await NotesAPI.countReplaceText(state.findText, state.replaceWith);
        if (version !== this._countVersion || !this.isOpen) return;
        if (!Number.isInteger(noteCount) || !Number.isInteger(matchCount)) {
            throw new Error('Replace text count response malformed');
        }
        this._update({ noteCount, matchCount });
        this.syncButton();
    }
}
