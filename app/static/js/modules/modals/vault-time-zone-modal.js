import { ApplicationState } from '../application-state.js';
import { escapeHtml } from '../html-escape.js';
import { BaseModal } from './base-modal.js';
import { actionRowHtml } from './action-row.js';
import { VAULT_TIME_ZONE_TOOLTIP, browserTimeZone } from '../vault-time-zone-service.js';
import { zoneChoices } from '../vault-time-zone-decisions.js';

// Time Zone… (docs/ui/controls.md, "Vault time zone"): the zone the vault's tag rules count
// days in, chosen from the zones the browser knows. Resolves to the zone chosen, or null
// when cancelled.

const SELECT_ID = 'vault-time-zone-select';

export class VaultTimeZoneModal extends BaseModal {
    constructor() {
        super('vaultTimeZoneModal', 'vault-time-zone-modal');
        this._pendingResolve = null;
        this._result = null;
        // The zone shown as chosen when the dialog opens.
        this._openedWith = null;

        ApplicationState.own(this, 'VaultTimeZoneModal', new.target === VaultTimeZoneModal);
    }

    getInitialModalState() {
        return {};
    }

    // openOn: the zone shown as chosen (VaultTimeZone.zoneTheDialogOpensOn).
    ask(openOn) {
        if (this._pendingResolve !== null) {
            throw new Error('VaultTimeZoneModal already has a pending promise');
        }
        if (typeof openOn !== 'string' || openOn === '') {
            throw new Error('VaultTimeZoneModal.ask requires the zone to open on');
        }
        if (this._openedWith !== openOn) this._openedWith = openOn;
        this.open();
        return new Promise((resolve) => {
            this._pendingResolve = resolve;
        });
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
            throw new Error('Vault time zone modal has no element');
        }
        const choices = zoneChoices({
            knownZones: Intl.supportedValuesOf('timeZone'), browserZone: browserTimeZone(), vaultZone: this._openedWith,
        });
        const options = choices.map((zone) => {
            const selected = zone === this._openedWith ? ' selected' : '';
            return `<option value="${escapeHtml(zone)}"${selected}>${escapeHtml(zone)}</option>`;
        }).join('');
        modalElement.innerHTML = `
            <div class="modal-content vault-time-zone-modal-content">
                <h3>Time Zone</h3>
                <div class="form-group">
                    <select id="${SELECT_ID}" title="${escapeHtml(VAULT_TIME_ZONE_TOOLTIP)}" aria-label="Time zone" data-modal-initial-focus>${options}</select>
                </div>
                ${actionRowHtml({
                    alternative: null,
                    cancel: { id: 'vault-time-zone-cancel-btn', label: 'Cancel', disabled: false, attributes: [] },
                    main: {
                        id: 'vault-time-zone-save-btn', label: 'Save', disabled: false, attributes: [],
                        isDestructive: false, isEnterAction: true, type: 'button',
                    },
                    rowClass: '',
                })}
            </div>
        `;
        const { submit, cancel } = this._elements();
        submit.onclick = () => this._submit();
        cancel.onclick = () => this.close();
    }

    _elements() {
        const field = document.getElementById(SELECT_ID);
        const submit = document.getElementById('vault-time-zone-save-btn');
        const cancel = document.getElementById('vault-time-zone-cancel-btn');
        if (!(field instanceof HTMLSelectElement) || !(submit instanceof HTMLButtonElement) || !(cancel instanceof HTMLButtonElement)) {
            throw new Error('Vault time zone modal is missing its field or buttons');
        }
        return { field, submit, cancel };
    }

    onOpen() {
        this._elements().field.focus();
    }

    _submit() {
        this._result = this._elements().field.value;
        this.close();
    }

    onClose() {
        const resolve = this._pendingResolve;
        const result = this._result;
        if (resolve !== null) this._pendingResolve = null;
        if (result !== null) this._result = null;
        if (resolve !== null) resolve(result);
    }
}
