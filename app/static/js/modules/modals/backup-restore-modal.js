import { AppTransport } from '../app-transport.js';
import { PORT_RANGE_TEXT, isTcpPort } from '../tcp-ports.js';
import { parseDecimalInteger } from '../decimal-integer.js';
import { isAnsweredStatus } from '../http-status.js';
import { ApplicationState } from '../application-state.js';
import { FieldInputRejected, HttpRequestError, rethrowUnexpectedError } from '../expected-errors.js';
import { BaseModal } from './base-modal.js';
import { CONFIG } from '../config.js';
import { ModeContextInstance as ModeContext } from '../mode-manager/mode-context.js';
import { buildSessionHeaders } from '../session-auth.js';
import { settleResult } from '../async-result.js';
import { escapeHtml } from '../html-escape.js';
import {
    MISSING_FILES_DETAIL, SOURCE_CHOSEN_FILE, backupGroups, backupRow, backupsWithChosenFile, missingFilesNotice,
} from './backup-list-row.js';
import { actionRowHtml } from './action-row.js';
import { failureFieldId, showErrorDialogFor } from './error-dialog.js';
import { FloatingMessages } from '../floating-messages.js';
import { setRestoringOpenVault } from '../restore-session-end.js';
import { hasNativeFolderDialog, pageDeployment } from '../deployment-profile.js';

const PROGRESS_CARD_KEY = 'backup-restore-progress';


const RESTORE_TRANSITION_SUPPRESS_MS = 30_000;
const RESTORE_TRANSITION_UNTIL_KEY = 'metalist_restore_transition_until_ms';
const SERVER_REACHABILITY_POLL_INTERVAL_MS = 300;
const SERVER_REACHABILITY_REQUEST_TIMEOUT_MS = 1000;
const RESTORE_RECONNECT_CURSOR_CLASS = 'restore-reconnect-loading';
// TCP port numbers are 16-bit.
// The backup list grows with its entries up to this many rows, then scrolls.


function parseResponseError(responseBody, statusCode) {
    if (responseBody && typeof responseBody === 'object') {
        // Refused input (InputRejected) is written for the user: shown as it is.
        if (responseBody.inputRejected === true && typeof responseBody.detail === 'string' && responseBody.detail.length > 0) {
            return responseBody.detail;
        }
        if (typeof responseBody.detail === 'string' && responseBody.detail.length > 0) {
            return `Request failed (${statusCode}): ${responseBody.detail}`;
        }
        if (typeof responseBody.message === 'string' && responseBody.message.length > 0) {
            return `Request failed (${statusCode}): ${responseBody.message}`;
        }
    }
    return `Request failed (${statusCode})`;
}


function stringifyPort(portValue) {
    if (portValue === null) {
        return '';
    }
    if (!Number.isInteger(portValue)) {
        throw new Error('stringifyPort requires integer or null');
    }
    return String(portValue);
}


function parsePort(rawValue, label) {
    if (typeof rawValue !== 'string') {
        throw new Error(`${label} is required`);
    }
    const trimmed = rawValue.trim();
    if (trimmed.length === 0) {
        throw new Error(`${label} is required`);
    }
    if (!/^[0-9]+$/.test(trimmed)) {
        throw new Error(`${label} must be numeric`);
    }
    const port = parseDecimalInteger(trimmed);
    if (!isTcpPort(port)) {
        throw new Error(`${label} must be ${PORT_RANGE_TEXT}`);
    }
    return port;
}


function validatePortsDoNotOverlap(profile) {
    const pairs = [
        ['HTTP', profile.port],
        ['HTTPS', profile.https_port],
    ];
    const seen = new Map();
    for (const [service, port] of pairs) {
        if (port === null) {
            continue;
        }
        if (seen.has(port)) {
            throw new Error(`${service} port ${port} conflicts with ${seen.get(port)} port`);
        }
        seen.set(port, service);
    }
}


export class BackupRestoreModal extends BaseModal {
    constructor() {
        super('backupRestoreModal', 'backup-restore-modal');
        this.apiEndpoints = {
            list: CONFIG.API.BACKUP.LIST,
            restore: CONFIG.API.BACKUP.RESTORE,
            restorePreflight: CONFIG.API.BACKUP.RESTORE_PREFLIGHT,
            restoreImport: CONFIG.API.BACKUP.RESTORE_IMPORT,
        };

        ApplicationState.own(this, 'BackupRestoreModal', new.target === BackupRestoreModal);
    }

    getInitialModalState() {
        return {
            loading: false,
            choosingFolder: false,
            choosingFile: false,
            canChooseFile: false,
            openVault: '',
            chosenFilePath: '',
            restoring: false,
            confirming: false,
            restored: false,
            waitingForServer: false,
            restoredFilename: '',
            restoredTargetNamespace: '',
            activeNamespaceRestarted: false,
            openNamespaceSuggested: false,
            backups: [],
            selectedBackupId: '',
            targetNamespaceText: '',
            preflight: null,
            importLaunchProfile: null,
            overwriteConfirmText: '',
            targetPassword: '',
        };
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

    async onOpen() {
        await this.loadBackups();
    }

    onClose() {
        this._endProgress();
        // BaseModal disposes the state scope; clear retained form DOM as well.
        document.getElementById(this.modalElementId).replaceChildren();
        this._setReconnectCursor(false);
    }

    requestClose() {
        const state = this.getModalState();
        if (state.restored === true && state.activeNamespaceRestarted === true) {
            this._beginPostRestoreReconnectAndReload();
            return;
        }
        super.requestClose();
    }

    // What the dialog is doing shows as a card in the corner (floating-messages.js).
    _showProgress(text) {
        FloatingMessages.showProgress(PROGRESS_CARD_KEY, text);
    }

    _endProgress() {
        FloatingMessages.end(PROGRESS_CARD_KEY);
    }

    // While a backup is restored or a folder chosen the dialog stays open.
    canRequestClose() {
        const state = this.getModalState();
        return ![state.restoring, state.choosingFolder, state.choosingFile].includes(true);
    }

    handleClickOutside(event) {
        const modalContent = event.currentTarget.querySelector('.modal-content');
        if (!modalContent || modalContent.contains(event.target)) {
            return;
        }
        this.requestClose();
    }

    onKeyDown(event) {
        if (!(event instanceof KeyboardEvent)) {
            throw new Error('BackupRestoreModal.onKeyDown requires KeyboardEvent');
        }
        if (event.key !== 'Enter') {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const state = this.getModalState();
        if (state && state.restored && Boolean(state.activeNamespaceRestarted)) {
            this._beginPostRestoreReconnectAndReload();
            return;
        }
        void this.handleRestore();
    }

    renderModalContent() {
        const modalElement = document.getElementById(this.modalElementId);
        if (!modalElement) {
            throw new Error(`Modal element missing: ${this.modalElementId}`);
        }

        const state = this.getModalState();
        const backups = Array.isArray(state.backups) ? state.backups : [];
        const selectedBackupId = typeof state.selectedBackupId === 'string' ? state.selectedBackupId : '';
        const targetNamespaceText = typeof state.targetNamespaceText === 'string' ? state.targetNamespaceText : '';
        const overwriteConfirmText = typeof state.overwriteConfirmText === 'string' ? state.overwriteConfirmText : '';
        const targetPassword = typeof state.targetPassword === 'string' ? state.targetPassword : '';
        const preflight = state.preflight && typeof state.preflight === 'object' ? state.preflight : null;
        const loading = Boolean(state.loading);
        const choosingFolder = Boolean(state.choosingFolder);
        const choosingFile = state.choosingFile === true;
        const restoring = Boolean(state.restoring);
        const confirming = Boolean(state.confirming);
        const restored = Boolean(state.restored);
        const waitingForServer = Boolean(state.waitingForServer);
        const restoredFilename = typeof state.restoredFilename === 'string' ? state.restoredFilename : '';
        const restoredTargetNamespace = typeof state.restoredTargetNamespace === 'string' ? state.restoredTargetNamespace : '';
        const activeNamespaceRestarted = Boolean(state.activeNamespaceRestarted);
        const openNamespaceSuggested = Boolean(state.openNamespaceSuggested);

        if (restored) {
            if (restoredFilename.length === 0 || restoredTargetNamespace.length === 0) {
                throw new Error('Backup restore success state missing restored values');
            }
            if (activeNamespaceRestarted) {
                if (waitingForServer) {
                    modalElement.innerHTML = `
                        <div class="modal-content backup-restore-modal-content">
                            <h3>Restore Complete</h3>
                            <p>Backup restored successfully: <span class="backup-filename">${escapeHtml(restoredFilename)}</span></p>
                            <p>Reconnecting to restarted server. You will be redirected automatically.</p>
                        </div>
                    `;
                    return;
                }
                modalElement.innerHTML = `
                    <div class="modal-content backup-restore-modal-content">
                        <h3>Restore Complete</h3>
                        <p>Backup restored successfully: <span class="backup-filename">${escapeHtml(restoredFilename)}</span></p>
                        <p>Close this modal to reload the app.</p>
                    </div>
                `;
                return;
            }

            modalElement.innerHTML = `
                <div class="modal-content backup-restore-modal-content">
                    <h3>Restore Complete</h3>
                    <p>Backup restored successfully: <span class="backup-filename">${escapeHtml(restoredFilename)}</span></p>
                    <p>Restored into vault <strong>${escapeHtml(restoredTargetNamespace)}</strong>.</p>
                    <p>${openNamespaceSuggested ? 'Use the namespace switcher to open it.' : 'You can continue using it now.'}</p>
                </div>
            `;
            return;
        }

        let selectedBackup = backups.find((backup) => backup.backup_id === selectedBackupId);
        if (typeof selectedBackup === 'undefined') {
            selectedBackup = null;
        }
        // Each backup is a row: its vault, when it was made, its size, where it is kept
        // (backup-list-row.js). One is chosen with a click or the arrow keys.
        const reader = { locale: navigator.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
        const isListDisabled = [loading, restoring, confirming].includes(true);
        const rowHtml = (backup) => {
            const row = backupRow(backup, reader);
            // A chosen file's tooltip says where it is; a listed backup's, its file name.
            const tooltip = backup.source === SOURCE_CHOSEN_FILE ? state.chosenFilePath : row.fileName;
            return `
                <label class="backup-restore-row" title="${escapeHtml(tooltip)}">
                    <input type="radio" name="backup-choice" value="${escapeHtml(row.id)}" ${row.id === selectedBackupId ? 'checked' : ''} ${isListDisabled ? 'disabled' : ''}>
                    <span class="backup-restore-when">${escapeHtml(row.when)}</span>
                    <span class="backup-restore-size">${escapeHtml(row.size)}</span>
                    <span class="backup-restore-source">${escapeHtml(row.source)}</span>
                </label>`;
        };
        // A group per vault, its name as the heading (backupGroups).
        const optionsHtml = backupGroups(backups, state.openVault).map((group) => `
                <div class="backup-restore-group" data-backup-group="${escapeHtml(group.title)}">${escapeHtml(group.title)}</div>
                ${group.backups.map(rowHtml).join('')}`).join('');

        const selectedNamespace = selectedBackup && typeof selectedBackup.namespace === 'string' ? selectedBackup.namespace : '';
        const isImport = Boolean(preflight && preflight.same_namespace === false);
        const targetExists = Boolean(preflight && preflight.target_exists === true);
        const targetRequiresPassword = Boolean(preflight && preflight.target_requires_password === true);
        const overwriteWarningHtml = confirming && isImport && targetExists ? `
            <div class="namespace-delete-warning backup-restore-danger-warning">
                <p><strong>BIG WARNING:</strong> this will overwrite existing vault <span class="namespace-delete-namespace">${escapeHtml(targetNamespaceText.trim())}</span> with backup data from <span class="namespace-delete-namespace">${escapeHtml(selectedNamespace)}</span>.</p>
                <p>This is not the normal same-name restore path. Type <strong>${escapeHtml(targetNamespaceText.trim())}</strong> to enable the import.</p>
                <input type="text" id="backup-overwrite-confirmation" data-modal-initial-focus value="${escapeHtml(overwriteConfirmText)}" placeholder="Type target vault">
                ${targetRequiresPassword ? `
                    <label class="backup-restore-target-password-label" for="backup-target-password">Target namespace password</label>
                    <input type="password" id="backup-target-password" value="${escapeHtml(targetPassword)}" autocomplete="current-password" placeholder="Password for ${escapeHtml(targetNamespaceText.trim())}">
                ` : ''}
            </div>
        ` : '';
        // The first step only moves on to the confirmation, which names what happens.
        let restoreButtonLabel = 'Continue';
        if (confirming && isImport && targetExists) {
            restoreButtonLabel = 'Import And Overwrite Vault';
        } else if (confirming && isImport) {
            restoreButtonLabel = 'Import Backup';
        } else if (confirming) {
            restoreButtonLabel = 'Restore Backup';
        }
        // Overwriting another vault is destructive: it is red, Enter never does it, and its
        // view starts in the field where the vault's name is typed (BaseModal).
        const overwritesVault = confirming && isImport && targetExists;
        // Choose File…: only on the computer MetaList runs on, where the file dialog opens.
        const chooseFileButtonHtml = state.canChooseFile === true
            ? `<button type="button" class="secondary-btn backup-restore-choose-file" id="backup-restore-choose-file-btn" title="Restore a backup kept anywhere on this computer" ${[loading, restoring, choosingFile].includes(true) ? 'disabled' : ''}>Choose File…</button>`
            : '';
        // On a server (self-hosted) the folder dialog would open on nobody's screen: the folder is
        // the one typed in Back Up Now… (docs/ready-to-build/deployment-profiles.md §2).
        const picksFolder = hasNativeFolderDialog(pageDeployment());
        const emptyChoicesHtml = !picksFolder ? '<p>Type the backup folder\'s path in Back Up Now… first.</p>' : `
                <p>Choose the folder containing your MetaList backup archives${state.canChooseFile === true ? ', or one backup file' : ''}.</p>
                <div class="backup-restore-empty-choices">
                    <button type="button" class="secondary-btn" id="backup-restore-choose-folder-btn" ${choosingFolder ? 'disabled' : ''}>${choosingFolder ? 'Choosing...' : 'Choose Backup Folder...'}</button>
                    ${chooseFileButtonHtml}
                </div>`;
        const emptyBackupsHtml = !loading && backups.length === 0 ? `
            <div class="backup-restore-empty-state">
                <p>No backups are available from this vault's configured backup folder.</p>
                ${emptyChoicesHtml}
            </div>
        ` : '';
        // With no backups there is no list to show: the empty state holds both choices.
        const backupListHtml = backups.length === 0 ? '' : `
                <div class="form-group">
                    <span class="backup-restore-list-label" id="backup-list-label">Available backups</span>
                    <div id="backup-select" class="backup-restore-list" role="radiogroup" aria-labelledby="backup-list-label" tabindex="-1">
                        ${optionsHtml}
                    </div>
                    ${chooseFileButtonHtml}
                </div>`;

        if (confirming) {
            if (selectedBackup === null) {
                throw new Error('Confirming restore without selected backup');
            }
            let confirmationSummaryHtml = '';
            if (isImport) {
                const targetStatus = targetExists ? 'existing vault' : 'new vault';
                confirmationSummaryHtml = `
                    <p>Import backup <span class="backup-filename">${escapeHtml(selectedBackup.filename)}</span></p>
                    <p>From vault <strong>${escapeHtml(selectedNamespace)}</strong> into ${targetStatus} <strong>${escapeHtml(targetNamespaceText.trim())}</strong>.</p>
                `;
            } else {
                confirmationSummaryHtml = `
                    <p>Restore backup <span class="backup-filename">${escapeHtml(selectedBackup.filename)}</span></p>
                    <p>This will overwrite vault <strong>${escapeHtml(targetNamespaceText.trim())}</strong>.</p>
                `;
            }
            const sameNamespaceWarningHtml = !isImport ? `
                <div class="namespace-delete-warning backup-restore-danger-warning">
                    <p><strong>Warning:</strong> this restore overwrites the target vault.</p>
                </div>
            ` : '';
            // A copy that lacks files says so before it is restored (hosted-own-copy.md).
            const missingFilesHtml = preflight.missing_file_count > 0 ? `
                <div class="namespace-delete-warning backup-restore-danger-warning" id="backup-missing-files-notice"
                    title="${escapeHtml(MISSING_FILES_DETAIL)}">
                    <p>${escapeHtml(missingFilesNotice(preflight.missing_file_count))}</p>
                </div>
            ` : '';
            modalElement.innerHTML = `
                <div class="modal-content backup-restore-modal-content">
                    <h3>${isImport ? 'Import Backup' : 'Restore From Backup'}</h3>
                    ${confirmationSummaryHtml}
                    ${missingFilesHtml}
                    ${sameNamespaceWarningHtml}
                    ${overwriteWarningHtml}

                    ${actionRowHtml({
                        alternative: null,
                        cancel: { id: 'close-backup-modal-btn', label: 'Back', disabled: restoring, attributes: [] },
                        main: {
                            id: 'restore-backup-btn', label: restoreButtonLabel,
                            disabled: [restoring, backups.length === 0].includes(true), attributes: [],
                            isDestructive: overwritesVault, isEnterAction: false, type: 'button',
                        },
                        rowClass: '',
                    })}

                </div>
            `;
            this.setupFormEventListeners();
            return;
        }

        modalElement.innerHTML = `
            <div class="modal-content backup-restore-modal-content">
                <h3>Restore From Backup</h3>
                <p>Select a backup snapshot and restore the workspace data.</p>
                <p>Same-name restores overwrite that vault. Different-name imports create a vault unless the target already exists.</p>
                ${emptyBackupsHtml}

${backupListHtml}

                <div class="form-group">
                    <label for="backup-target-namespace">Target vault</label>
                    <input type="text" id="backup-target-namespace" value="${escapeHtml(targetNamespaceText)}" ${loading || restoring || confirming || backups.length === 0 ? 'disabled' : ''}>
                </div>

                <p>${selectedNamespace ? `Backup vault: ${escapeHtml(selectedNamespace)}` : ''}</p>

                ${actionRowHtml({
                    alternative: null,
                    cancel: { id: 'close-backup-modal-btn', label: 'Cancel', disabled: restoring, attributes: [] },
                    main: {
                        id: 'restore-backup-btn', label: restoreButtonLabel,
                        disabled: [loading, restoring, backups.length === 0].includes(true), attributes: [],
                        isDestructive: false, isEnterAction: false, type: 'button',
                    },
                    rowClass: '',
                })}

                <p id="backup-modal-status">${loading ? 'Loading backups...' : ''}</p>
            </div>
        `;

        this.setupFormEventListeners();
    }

    setupFormEventListeners() {
        const closeButton = document.getElementById('close-backup-modal-btn');
        if (closeButton instanceof HTMLButtonElement) {
            closeButton.onclick = () => {
                const state = this.getModalState();
                if (state.confirming) {
                    this.updateModalState({
                        confirming: false,
                        preflight: null,
                        importLaunchProfile: null,
                        overwriteConfirmText: '',
                        targetPassword: '',
                    });
                    this.renderModalContent();
                    return;
                }
                this.close();
            };
        }

        const restoreButton = document.getElementById('restore-backup-btn');
        if (restoreButton instanceof HTMLButtonElement) {
            restoreButton.onclick = async () => {
                await this.handleRestore();
            };
        }

        const chooseFileButton = document.getElementById('backup-restore-choose-file-btn');
        if (chooseFileButton instanceof HTMLButtonElement) {
            chooseFileButton.onclick = async () => {
                await this.chooseBackupFile();
            };
        }

        const chooseFolderButton = document.getElementById('backup-restore-choose-folder-btn');
        if (chooseFolderButton instanceof HTMLButtonElement) {
            chooseFolderButton.onclick = async () => {
                await this.chooseBackupFolder();
            };
        }

        const select = document.getElementById('backup-select');
        if (select instanceof HTMLElement) {
            select.onchange = (event) => {
                if (!(event.target instanceof HTMLInputElement) || event.target.name !== 'backup-choice') return;
                const chosenId = event.target.value;
                const backups = this.getModalState().backups;
                let selectedBackup = null;
                if (Array.isArray(backups)) {
                    const found = backups.find((backup) => backup.backup_id === chosenId);
                    if (found !== undefined) selectedBackup = found;
                }
                const nextNamespace = selectedBackup && typeof selectedBackup.namespace === 'string'
                    ? selectedBackup.namespace
                    : '';
                this.updateModalState({
                    selectedBackupId: chosenId,
                    targetNamespaceText: nextNamespace,
                    confirming: false,
                    preflight: null,
                    importLaunchProfile: null,
                    overwriteConfirmText: '',
                    targetPassword: '',
                });
// Drawn again with the row chosen: the list keeps its scroll, and the keyboard its row.
                const scrolledTo = select.scrollTop;
                this.renderModalContent();
                const list = document.getElementById('backup-select');
                if (!(list instanceof HTMLElement)) throw new Error('The backup list is gone after it was drawn again');
                list.scrollTop = scrolledTo;
                const chosen = list.querySelector('input[name="backup-choice"]:checked');
                if (chosen instanceof HTMLInputElement) chosen.focus();
            };
        }

        const targetNamespaceInput = document.getElementById('backup-target-namespace');
        if (targetNamespaceInput instanceof HTMLInputElement) {
            targetNamespaceInput.oninput = () => {
                this.updateModalState({
                    targetNamespaceText: targetNamespaceInput.value,
                    confirming: false,
                    preflight: null,
                    importLaunchProfile: null,
                    overwriteConfirmText: '',
                    targetPassword: '',
                });
            };
        }

        const overwriteInput = document.getElementById('backup-overwrite-confirmation');
        if (overwriteInput instanceof HTMLInputElement) {
            overwriteInput.oninput = () => {
                this.updateModalState({
                    overwriteConfirmText: overwriteInput.value,
                });
            };
        }

        const targetPasswordInput = document.getElementById('backup-target-password');
        if (targetPasswordInput instanceof HTMLInputElement) {
            targetPasswordInput.oninput = () => {
                this.updateModalState({
                    targetPassword: targetPasswordInput.value,
                });
            };
        }

    }

    _buildAuthHeaders(includeContentType) {
        return buildSessionHeaders(includeContentType);
    }

    async _authRequest(url, method, bodyObject) {
        if (typeof url !== 'string' || url.length === 0) {
            throw new Error('_authRequest requires url');
        }
        if (typeof method !== 'string' || method.length === 0) {
            throw new Error('_authRequest requires method');
        }
        if (bodyObject !== null && typeof bodyObject !== 'object') {
            throw new Error('_authRequest bodyObject must be object or null');
        }

        const hasBody = bodyObject !== null;
        const response = await AppTransport.fetch(url, {
            method,
            headers: this._buildAuthHeaders(hasBody),
            body: hasBody ? JSON.stringify(bodyObject) : undefined,
        });

        let payload = null;
        const contentType = response.headers.get('content-type');
        if (typeof contentType === 'string' && contentType.includes('application/json')) {
            payload = await response.json();
        }
        if (!response.ok) {
            throw new HttpRequestError(parseResponseError(payload, response.status));
        }
        if (payload === null) {
            throw new Error('Response payload missing');
        }
        return payload;
    }

    async loadBackups() {
        const generation = this._openGeneration;
        this.updateModalState({
            loading: true,
            choosingFolder: false,
            choosingFile: false,
            canChooseFile: false,
            openVault: '',
            chosenFilePath: '',
            restoring: false,
            confirming: false,
            restored: false,
            waitingForServer: false,
            restoredFilename: '',
            restoredTargetNamespace: '',
            activeNamespaceRestarted: false,
            openNamespaceSuggested: false,
            backups: [],
            selectedBackupId: '',
            targetNamespaceText: '',
            preflight: null,
            importLaunchProfile: null,
            overwriteConfirmText: '',
            targetPassword: '',
        });
        this.renderModalContent();

        const payload = await this._authRequest(this.apiEndpoints.list, 'GET', null);
        if (!this.isCurrentOpen(generation)) return;
        if (!payload || typeof payload !== 'object') {
            throw new Error('Backup list response missing body');
        }
        if (!Array.isArray(payload.backups)) {
            throw new Error('Backup list response missing backups array');
        }

        if (typeof payload.can_choose_file !== 'boolean') {
            throw new Error('Backup list response missing can_choose_file');
        }
        if (typeof payload.current_namespace !== 'string' || payload.current_namespace.length === 0) {
            throw new Error('Backup list response missing current_namespace');
        }

        const backups = payload.backups;
        // The backup chosen to start with is the first one shown: the open vault's newest.
        const groups = backupGroups(backups, payload.current_namespace);
        const firstBackup = groups.length > 0 ? groups[0].backups[0] : null;
        const selectedBackupId = firstBackup && typeof firstBackup.backup_id === 'string' ? firstBackup.backup_id : '';
        const targetNamespaceText = firstBackup && typeof firstBackup.namespace === 'string' ? firstBackup.namespace : '';
        this.updateModalState({
            loading: false,
            canChooseFile: payload.can_choose_file,
            openVault: payload.current_namespace,
            backups,
            selectedBackupId,
            targetNamespaceText,
            preflight: null,
            importLaunchProfile: null,
            overwriteConfirmText: '',
            targetPassword: '',
        });
        this.renderModalContent();
    }

    _parseBackupSettingsForFolderChoice(payload) {
        if (!payload || typeof payload !== 'object') {
            throw new Error('Backup settings response missing body');
        }
        if (!Array.isArray(payload.selected_namespaces) || payload.selected_namespaces.length === 0) {
            throw new Error('Backup settings response missing selected_namespaces');
        }
        for (const namespace of payload.selected_namespaces) {
            if (typeof namespace !== 'string' || namespace.length === 0) {
                throw new Error('Backup settings selected_namespaces entries must be non-empty strings');
            }
        }
        if (!Number.isInteger(payload.retention_count) || payload.retention_count <= 0) {
            throw new Error('Backup settings response missing retention_count');
        }
        return {
            selectedNamespaces: payload.selected_namespaces,
            retentionCount: payload.retention_count,
        };
    }

    _parseBackupFolderPick(payload) {
        if (!payload || typeof payload !== 'object') {
            throw new Error('Folder picker response missing body');
        }
        if (payload.selected === false) {
            return null;
        }
        if (payload.selected !== true) {
            throw new Error('Folder picker response missing selected state');
        }
        if (typeof payload.folder_path !== 'string' || payload.folder_path.length === 0) {
            throw new Error('Folder picker response missing folder path');
        }
        return payload.folder_path;
    }

    async _pickAndPersistBackupFolder() {
        const settingsPayload = await this._authRequest(CONFIG.API.BACKUP.SETTINGS, 'GET', null);
        const settings = this._parseBackupSettingsForFolderChoice(settingsPayload);
        const pickPayload = await this._authRequest(CONFIG.API.BACKUP.FOLDER_PICK, 'POST', {});
        const folderPath = this._parseBackupFolderPick(pickPayload);
        if (folderPath === null) {
            return false;
        }
        await this._authRequest(CONFIG.API.BACKUP.SETTINGS, 'PUT', {
            folder_path: folderPath,
            selected_namespaces: settings.selectedNamespaces,
            retention_count: settings.retentionCount,
            plaintext_sync_acknowledged: [],
        });
        return true;
    }

    async chooseBackupFolder() {
        this.updateModalState({
            choosingFolder: true,
        });
        this.renderModalContent();
        // No progress card: the system's folder picker is on screen until it answers.
        const choiceResult = await settleResult(() => this._pickAndPersistBackupFolder());
        if (!choiceResult.ok) {
            this.updateModalState({ choosingFolder: false });
            this.renderModalContent();
            await showErrorDialogFor(choiceResult.error, null);
            return;
        }
        if (!choiceResult.value) {
            this.updateModalState({ choosingFolder: false });
            this.renderModalContent();
            return;
        }
        await this.loadBackups();
    }

    // Choose File…: a backup kept anywhere on this computer, picked in the system's file dialog.
    // It joins the list on top, chosen; the backup folder stays as it is.
    async chooseBackupFile() {
        this.updateModalState({ choosingFile: true });
        this.renderModalContent();
        // No progress card: the system's file dialog is on screen until it answers.
        const pickResult = await settleResult(() => this._authRequest(CONFIG.API.BACKUP.RESTORE_FILE_PICK, 'POST', {}));
        this.updateModalState({ choosingFile: false });
        if (!pickResult.ok) {
            this.renderModalContent();
            await showErrorDialogFor(pickResult.error, null);
            return;
        }
        const picked = pickResult.value;
        if (!picked || typeof picked.selected !== 'boolean' || !Array.isArray(picked.backups) || typeof picked.file_path !== 'string') {
            throw new Error('File picker response missing its fields');
        }
        if (!picked.selected) {
            this.renderModalContent();
            return;
        }
        const chosen = picked.backups[0];
        this.updateModalState({
            backups: backupsWithChosenFile(this.getModalState().backups, chosen),
            chosenFilePath: picked.file_path,
            selectedBackupId: chosen.backup_id,
            targetNamespaceText: chosen.namespace,
            confirming: false,
            preflight: null,
            importLaunchProfile: null,
            overwriteConfirmText: '',
            targetPassword: '',
        });
        this.renderModalContent();
    }

    _buildRestoreBasePayload(selectedBackup, targetNamespace) {
        if (!selectedBackup || typeof selectedBackup !== 'object') {
            throw new Error('Selected backup is missing');
        }
        return {
            backup_id: selectedBackup.backup_id,
            source: selectedBackup.source,
            backup_filename: selectedBackup.filename,
            backup_namespace: selectedBackup.namespace,
            target_namespace: targetNamespace,
        };
    }

    _buildImportLaunchProfile() {
        const state = this.getModalState();
        const importLaunchProfile = state.importLaunchProfile && typeof state.importLaunchProfile === 'object'
            ? state.importLaunchProfile
            : null;
        if (importLaunchProfile === null) {
            throw new Error('Restore preflight did not assign launch ports for the imported namespace');
        }
        const profile = {
            port: parsePort(importLaunchProfile.port, 'HTTP port'),
            https_port: importLaunchProfile.httpsPort === null
                ? null
                : parsePort(importLaunchProfile.httpsPort, 'HTTPS port'),
        };
        validatePortsDoNotOverlap(profile);
        return profile;
    }

    _importLaunchProfileFromResponse(profile) {
        if (!profile || typeof profile !== 'object') {
            throw new Error('Restore preflight missing suggested launch profile');
        }
        if (!Number.isInteger(profile.port)) {
            throw new Error('Restore preflight suggested profile missing HTTP port');
        }
        if (profile.https_port !== null && !Number.isInteger(profile.https_port)) {
            throw new Error('Restore preflight suggested profile missing HTTPS port');
        }
        return {
            port: stringifyPort(profile.port),
            httpsPort: profile.https_port === null ? null : stringifyPort(profile.https_port),
        };
    }

    _findSelectedBackup(state) {
        const backups = Array.isArray(state.backups) ? state.backups : [];
        let selectedBackup = backups.find((backup) => backup.backup_id === state.selectedBackupId);
        if (typeof selectedBackup === 'undefined') {
            selectedBackup = null;
        }
        return selectedBackup;
    }

    _validateRestoreSelection(state) {
        if (typeof state.selectedBackupId !== 'string' || state.selectedBackupId.length === 0) {
            throw new FieldInputRejected('Choose a backup first.', 'backup-select');
        }
        const selectedBackup = this._findSelectedBackup(state);
        if (selectedBackup === null) {
            throw new Error('Selected backup is missing.');
        }
        if (typeof state.targetNamespaceText !== 'string' || state.targetNamespaceText.trim().length === 0) {
            throw new FieldInputRejected('Enter the target vault.', 'backup-target-namespace');
        }
        return {
            selectedBackup,
            targetNamespace: state.targetNamespaceText.trim(),
        };
    }

    async _prepareRestoreConfirmation() {
        const state = this.getModalState();
        const selection = this._validateRestoreSelection(state);
        const preflight = await this._authRequest(
            this.apiEndpoints.restorePreflight,
            'POST',
            this._buildRestoreBasePayload(selection.selectedBackup, selection.targetNamespace),
        );
        if (!preflight || typeof preflight !== 'object') {
            throw new Error('Restore preflight response missing body');
        }
        if (!Number.isInteger(preflight.missing_file_count)) {
            throw new Error('Restore preflight missing missing_file_count');
        }
        const sameNamespace = preflight.same_namespace === true;
        let importLaunchProfile = null;
        if (!sameNamespace) {
            const suggestedProfile = preflight.suggested_profile;
            importLaunchProfile = this._importLaunchProfileFromResponse(suggestedProfile);
        }
        this.updateModalState({
            confirming: true,
            preflight,
            importLaunchProfile,
            overwriteConfirmText: '',
            targetPassword: '',
        });
        this.renderModalContent();
    }

    async _submitConfirmedRestore() {
        const state = this.getModalState();
        const selection = this._validateRestoreSelection(state);
        const preflight = state.preflight && typeof state.preflight === 'object' ? state.preflight : null;
        if (preflight === null) {
            throw new Error('Restore preflight is required before restore');
        }
        const sameNamespace = preflight.same_namespace === true;
        if (typeof preflight.target_is_active !== 'boolean') {
            throw new Error('Restore preflight missing target_is_active');
        }
        if (!Number.isInteger(preflight.missing_file_count)) {
            throw new Error('Restore preflight missing missing_file_count');
        }
        const targetIsActive = preflight.target_is_active;
        const targetExists = preflight.target_exists === true;
        if (!sameNamespace && targetExists) {
            const confirmation = typeof state.overwriteConfirmText === 'string'
                ? state.overwriteConfirmText.trim()
                : '';
            if (confirmation !== selection.targetNamespace) {
                throw new FieldInputRejected(`Type ${selection.targetNamespace} to confirm overwriting that vault.`, 'backup-overwrite-confirmation');
            }
            if (preflight.target_requires_password === true) {
                const targetPassword = typeof state.targetPassword === 'string' ? state.targetPassword : '';
                if (targetPassword.length === 0) {
                    throw new FieldInputRejected(`Enter the password for ${selection.targetNamespace}.`, 'backup-target-password');
                }
            }
        }
        this.updateModalState({
            restoring: true,
        });
        this.renderModalContent();
        this._showProgress('Restoring backup…');

        const basePayload = {
            ...this._buildRestoreBasePayload(selection.selectedBackup, selection.targetNamespace),
            // The confirmation said how many files the copy lacks; the server refuses one without this.
            accepts_missing_files: preflight.missing_file_count > 0,
        };
        if (targetIsActive) {
            this._markRestoreTransitionActive();
        }
        let restoreRequestResult = null;
        if (sameNamespace) {
            restoreRequestResult = await settleResult(
                () => this._authRequest(this.apiEndpoints.restore, 'POST', basePayload),
            );
        } else {
            restoreRequestResult = await settleResult(
                () => this._authRequest(this.apiEndpoints.restoreImport, 'POST', {
                    ...basePayload,
                    overwrite_existing_target: targetExists,
                    target_password: typeof state.targetPassword === 'string' ? state.targetPassword : '',
                    launch_profile: this._buildImportLaunchProfile(),
                }),
            );
        }
        if (!restoreRequestResult.ok) {
            if (targetIsActive) {
                this._clearRestoreTransitionActive();
            }
            throw restoreRequestResult.error;
        }
        const payload = restoreRequestResult.value;
        if (!payload || typeof payload !== 'object') {
            if (targetIsActive) {
                this._clearRestoreTransitionActive();
            }
            throw new Error('Restore response missing body');
        }

        const activeNamespaceRestarted = payload.active_namespace_restarted === true;
        if (activeNamespaceRestarted) {
            this._markRestoreTransitionActive();
        } else if (targetIsActive) {
            this._clearRestoreTransitionActive();
        }
        this.updateModalState({
            loading: false,
            restoring: false,
            confirming: false,
            preflight: null,
            importLaunchProfile: null,
            overwriteConfirmText: '',
            targetPassword: '',
            restored: true,
            waitingForServer: false,
            restoredFilename: payload.backup_filename,
            restoredTargetNamespace: payload.target_namespace,
            activeNamespaceRestarted,
            openNamespaceSuggested: payload.open_namespace_suggested === true,
        });
        this.renderModalContent();
    }

    async handleRestore() {
        const restoreResult = await settleResult(async () => {
            const state = this.getModalState();
            if (!state.confirming) {
                await this._prepareRestoreConfirmation();
                return;
            }
            await this._submitConfirmedRestore();
        });
        this._endProgress();
        if (!restoreResult.ok) {
            const restoreState = this.getModalState();
            if (restoreState.restoring) {
                this.updateModalState({ restoring: false });
            }
            this.renderModalContent();
            await showErrorDialogFor(restoreResult.error, failureFieldId(restoreResult.error));
        }
    }

    // Restoring the open vault restarts the server and ends the session: lost
    // connections and "not logged in" answers meanwhile are expected.
    _markRestoreTransitionActive() {
        const transitionUntil = Date.now() + RESTORE_TRANSITION_SUPPRESS_MS;
        sessionStorage.setItem(RESTORE_TRANSITION_UNTIL_KEY, String(transitionUntil));
        setRestoringOpenVault(true);
    }

    _clearRestoreTransitionActive() {
        sessionStorage.removeItem(RESTORE_TRANSITION_UNTIL_KEY);
        setRestoringOpenVault(false);
    }

    _beginPostRestoreReconnectAndReload() {
        const state = this.getModalState();
        if (!state || !state.restored || !state.activeNamespaceRestarted) {
            throw new Error('Cannot begin post-restore reconnect before active-namespace restore success');
        }
        if (state.waitingForServer) {
            return;
        }
        this._setReconnectCursor(true);
        this.updateModalState({
            waitingForServer: true,
        });
        this.renderModalContent();
        void this._waitForServerReachabilityThenReload();
    }

    async _waitForServerReachabilityThenReload() {
        while (true) {
            const reachable = await this._checkServerReachability();
            if (reachable) {
                this._setReconnectCursor(false);
                window.location.reload();
                return;
            }
            await this._sleep(SERVER_REACHABILITY_POLL_INTERVAL_MS);
        }
    }

    // Any reply, whatever its status, means the server is back; a refused or
    // timed-out request means it is not yet.
    async _checkServerReachability() {
        const abortController = new AbortController();
        const timeoutId = setTimeout(() => abortController.abort(), SERVER_REACHABILITY_REQUEST_TIMEOUT_MS);
        const [outcome] = await Promise.allSettled([AppTransport.fetch('/maintenance', {
            method: 'GET',
            cache: 'no-store',
            signal: abortController.signal,
        })]);
        clearTimeout(timeoutId);
        if (outcome.status === 'rejected') {
            rethrowUnexpectedError(outcome.reason);
            return false;
        }
        return isAnsweredStatus(outcome.value.status);
    }

    _sleep(delayMs) {
        if (!Number.isInteger(delayMs) || delayMs < 0) {
            throw new Error(`delayMs must be a non-negative integer, got ${delayMs}`);
        }
        return new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    _setReconnectCursor(active) {
        if (typeof active !== 'boolean') {
            throw new Error(`active must be a boolean, got ${typeof active}`);
        }
        if (!document.body) {
            throw new Error('document.body is required for reconnect cursor toggling');
        }
        if (active) {
            document.body.classList.add(RESTORE_RECONNECT_CURSOR_CLASS);
            return;
        }
        document.body.classList.remove(RESTORE_RECONNECT_CURSOR_CLASS);
    }
}
