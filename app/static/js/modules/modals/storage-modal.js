import { ApplicationState } from '../application-state.js';
import { BaseModal } from './base-modal.js';
import { actionRowHtml } from './action-row.js';
import { escapeHtml } from '../html-escape.js';
import { storageLines } from '../storage/storage-use.js';

// Storage… on the hosted service (docs/ready-to-build/deployment-profiles.md §4): what the
// vault holds against its plan's two limits, and one sentence on why there is a limit. It
// only shows: the server counts and refuses.

const WHY_A_LIMIT = 'Each vault runs on its own server, which holds its notes in memory, so a vault has a size limit.';

export class StorageModal extends BaseModal {
    constructor() {
        super('storageModal', 'storage-modal');
        this._use = null;

        ApplicationState.own(this, 'StorageModal', new.target === StorageModal);
    }

    getInitialModalState() {
        return {};
    }

    /** Open on what the vault holds now (storage-use.js, readStorageUse). */
    openWith(use) {
        if (use === null || typeof use !== 'object') {
            throw new Error('StorageModal.openWith requires what the vault holds');
        }
        this._use = use;
        this.open();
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

    renderModalContent() {
        const modalElement = document.getElementById(this.modalElementId);
        if (!(modalElement instanceof HTMLElement)) {
            throw new Error('Storage modal element missing');
        }
        if (this._use === null) {
            throw new Error('Storage modal has nothing to show');
        }
        const lines = storageLines(this._use);
        modalElement.innerHTML = `
            <div class="modal-content storage-modal-content">
                <h3>Storage</h3>
                <p class="storage-modal-line" id="storage-notes-line">${escapeHtml(lines.notes)}</p>
                <p class="storage-modal-line" id="storage-files-line">${escapeHtml(lines.files)}</p>
                <p class="storage-modal-why">${escapeHtml(WHY_A_LIMIT)}</p>
                ${actionRowHtml({
                    alternative: null,
                    cancel: null,
                    main: {
                        id: 'storage-done-btn', label: 'Done', disabled: false, attributes: [],
                        isDestructive: false, isEnterAction: true, type: 'button',
                    },
                    rowClass: '',
                })}
            </div>
        `;
        const done = document.getElementById('storage-done-btn');
        if (!(done instanceof HTMLButtonElement)) {
            throw new Error('Storage modal is missing its button');
        }
        done.onclick = () => this.close();
    }

    onClose() {
        if (this._use !== null) this._use = null;
    }
}
