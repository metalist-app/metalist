import { ApplicationState } from '../application-state.js';
import { FloatingMessages } from '../floating-messages.js';
import { STORAGE_MARKS_PREFERENCE, readMarksShown, readStorageUse, warningsDue, writeMarksShown } from './storage-use.js';

// The hosted vault says when it has used 80% and 95% of a limit
// (docs/ready-to-build/deployment-profiles.md §4): a floating card, once each time the vault
// crosses a mark, with a button that opens the Storage dialog. Checked when the page starts and
// each time it is shown again. The marks said are kept with the vault's preferences, so another
// device doesn't say them again.

const CARD_KEYS = Object.freeze({ notes: 'storage-warning-notes', files: 'storage-warning-files' });

class StorageWarningsService {
    constructor() {
        this._started = false;
        this._preferences = null;
        this._fetchStorage = null;
        this._openStorage = null;
        this._handleVisibilityChange = this._handleVisibilityChange.bind(this);
        ApplicationState.own(this, 'StorageWarningsService', new.target === StorageWarningsService);
    }

    // firstStorage: what fetchStorage would answer, read as the page started.
    async start({ preferences, firstStorage, fetchStorage, openStorage }) {
        if (this._started) {
            return;
        }
        if (!preferences || typeof preferences.getRaw !== 'function' || typeof preferences.setRaw !== 'function') {
            throw new Error('StorageWarnings.start requires a preferences store');
        }
        if (typeof fetchStorage !== 'function' || typeof openStorage !== 'function') {
            throw new Error('StorageWarnings.start requires fetchStorage and openStorage');
        }
        this._started = true;
        this._preferences = preferences;
        this._fetchStorage = fetchStorage;
        this._openStorage = openStorage;
        document.addEventListener('visibilitychange', this._handleVisibilityChange);
        await this._sayWhatIsDue(readStorageUse(firstStorage));
    }

    _handleVisibilityChange() {
        if (document.visibilityState === 'visible') {
            void this.check();
        }
    }

    /** Say what is newly past a mark, and remember what was said. */
    async check() {
        if (!this._started) {
            return;
        }
        await this._sayWhatIsDue(readStorageUse(await this._fetchStorage()));
    }

    async _sayWhatIsDue(use) {
        const stored = this._preferences.getRaw(STORAGE_MARKS_PREFERENCE);
        const shown = readMarksShown(stored);
        const due = warningsDue(shown, use);
        for (const card of due.cards) {
            FloatingMessages.show({
                text: card.text, type: 'info', detail: '', isClosable: true, isLasting: true, key: CARD_KEYS[card.kind],
                action: { label: 'Storage…', onSelect: () => { void this._openStorage(); } },
            });
        }
        const remembered = writeMarksShown(due.marks);
        if (remembered !== writeMarksShown(shown)) {
            await this._preferences.setRaw(STORAGE_MARKS_PREFERENCE, remembered);
        }
    }
}

export const StorageWarnings = new StorageWarningsService();
