import { ApplicationState, stateValuesEqual } from '../application-state.js';
import { NotesAPI } from '../api-client.js';
import { WizardModal } from './wizard-modal.js';
import { importChoices, importSteps } from './import-wizard-steps.js';
import { forgetTypedSecrets, newVaultChoices, newVaultSteps } from './new-vault-steps.js';
import { markdownExportChoices } from './markdown-export-choices.js';
import { markdownExportSteps } from './markdown-export-steps.js';

// The two wizards (PLAN.md, phase 2): Import, and Create Vault with the new vault's setup.

export class ImportWizard extends WizardModal {
    constructor(services) {
        super('importWizard', 'import-wizard', {
            title: 'Import',
            steps: importSteps({ withSourceStep: true, withSummaryAndRun: true }),
            commitLabel: 'Import', services,
        });
        // Choices already made when it opens (a dropped bookmarks file: Browser bookmarks chosen,
        // its File step filled in; bookmark-import.md §5), or null for none.
        this._presetChoices = null;
        // The step it opens on: null for the first; dropped text files open at the Markdown
        // screen, the steps before it done when they were dropped (files-shown-not-copied.md §5).
        this._startStep = null;
        // Whether closing keeps the MetaList export held on the server: Back Up First closes the
        // walkthrough for Back Up Now and opens it again where it was, with the same file.
        this._keepsHeldExport = false;
        ApplicationState.own(this, 'ImportWizard', new.target === ImportWizard);
    }

    setStartStep(stepKey) {
        if (stepKey !== null && (typeof stepKey !== 'string' || stepKey === '')) {
            throw new Error('ImportWizard.setStartStep requires a step key or null');
        }
        if (this._startStep !== stepKey) {
            this._startStep = stepKey;
        }
    }

    startStepKey() {
        if (this._startStep === null) return super.startStepKey();
        return this._startStep;
    }

    setPresetChoices(presetChoices) {
        if (presetChoices !== null && typeof presetChoices !== 'object') {
            throw new Error('ImportWizard.setPresetChoices requires choices or null');
        }
        // Owned state refuses a change to the value it has, by value: the same bookmarks file
        // dropped twice brings equal choices in a new object (2026-11-27, a fatal error).
        if (!stateValuesEqual(this._presetChoices, presetChoices)) {
            this._presetChoices = presetChoices;
        }
    }

    initialChoices() {
        if (this._presetChoices === null) return importChoices();
        return { ...importChoices(), ...this._presetChoices };
    }

    // A dropped folder's files copied to the server's holding folder go with the walkthrough,
    // cancelled or imported (docs/design/desktop-drops-into-folders.md).
    onClose() {
        super.onClose();
        const uploadId = this.choices.uploadId;
        if (uploadId !== '') void NotesAPI.discardImportUpload(uploadId);
        const exportId = this.choices.metalistUploadId;
        if (exportId !== '' && !this._keepsHeldExport) void NotesAPI.discardImportUpload(exportId);
        if (this._keepsHeldExport) this._keepsHeldExport = false;
    }

    /** Closed for Back Up First: the MetaList export stays held for when it opens again. */
    closeKeepingHeldExport() {
        if (this.choices.metalistUploadId === '') {
            throw new Error('closeKeepingHeldExport requires a held MetaList export');
        }
        this._keepsHeldExport = true;
        this.close();
    }
}

// Create Vault, in the vault it is opened from, is the Vault step alone; the new vault opens
// straight into the rest, from Password on, Vault ticked (PLAN.md, phase 2).
export class NewVaultWizard extends WizardModal {
    constructor(services) {
        super('newVaultWizard', 'new-vault-wizard', {
            title: 'Create Vault', steps: newVaultSteps(), commitLabel: 'Set Up Vault', services,
        });
        // Whether this window goes on with a new vault's setup (from Password) or creates one.
        this._continuesSetup = false;
        ApplicationState.own(this, 'NewVaultWizard', new.target === NewVaultWizard);
    }

    setContinuesSetup(continuesSetup) {
        if (typeof continuesSetup !== 'boolean') {
            throw new Error('NewVaultWizard.setContinuesSetup requires a boolean');
        }
        // Owned state refuses a change to the value it has.
        if (this._continuesSetup !== continuesSetup) {
            this._continuesSetup = continuesSetup;
        }
    }

    startStepKey() {
        if (this._continuesSetup) return 'password';
        return 'vault';
    }

    // Create Vault's button is green too: it creates the vault.
    isCommitStep(step, index, actionIndex) {
        if (step.key === 'vault') return true;
        return super.isCommitStep(step, index, actionIndex);
    }

    initialChoices() {
        return newVaultChoices(importChoices());
    }

    onClose() {
        super.onClose();
        forgetTypedSecrets();
    }
}

// Export as Markdown (docs/design/markdown-export.md, "The walkthrough"): of a note with its
// children, or of the view, whichever it was opened for.
export class MarkdownExportWizard extends WizardModal {
    constructor(services) {
        super('markdownExportWizard', 'markdown-export-wizard', {
            title: 'Export as Markdown', steps: markdownExportSteps(), commitLabel: 'Export', services,
        });
        // What this opening exports, with every question at its default; null until it is set.
        this._startChoices = null;
        ApplicationState.own(this, 'MarkdownExportWizard', new.target === MarkdownExportWizard);
    }

    /** What the next opening exports: noteId (null: the view) and what it holds (facts). */
    setExport(noteId, facts) {
        const choices = markdownExportChoices(noteId, facts);
        // The same export opened again has equal choices, which owned state refuses to set.
        if (!stateValuesEqual(this._startChoices, choices)) {
            this._startChoices = choices;
        }
    }

    initialChoices() {
        if (this._startChoices === null) {
            throw new Error('MarkdownExportWizard.setExport comes before it opens');
        }
        return this._startChoices;
    }
}
