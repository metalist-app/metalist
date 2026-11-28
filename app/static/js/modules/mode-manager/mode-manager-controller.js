console.log('+++ ModeManager: Module loaded');

import { ModeContextInstance as ModeContext } from './mode-context.js';
import { CommandGate } from './services/command-gate-service.js';
import * as Logger from './mode-logger.js';

import { initKeyboardEvents } from './events/keyboard-events.js';
import { initMouseEvents } from './events/mouse-events.js';
import { startValueButtons } from './services/value-buttons-service.js';
import { initContextMenuEvents } from './events/context-menu-events.js';
import { initInputEvents } from './events/input-events.js';
import { initFocusEvents } from './events/focus-events.js';
import { initContentAutoSave } from './events/inactivity-events.js';
import { initLeavingEvents } from './events/leaving-events.js';
import { initEditingImageSizes } from './services/editing-image-size-service.js';
import { initializeSearchEvents } from './events/search-events.js';
import { startPolling } from './services/polling-service.js';
import { hasRootsBelowLoadedWindow, startInfiniteScrollMonitor, resetInfiniteScrollState } from './services/infinite-scroll-service.js';
import { initializeScrollToBottomButton, initializeScrollToTopButton } from './services/scroll-to-top-service.js';
import { initEditorToolbar, setToolbarVisible } from '../editor-toolbar.js';

const DEFAULT_CONFIG = {};

const ModeManager = {
	    
	    async init(config) {
	        if (config === null || typeof config !== 'object') {
	            throw new Error('ModeManager.init requires config object');
	        }
	                
	        console.log('+++ ModeManager: init() called');
                
        Logger.logInit('Controller');

            const mergedConfig = {
                ...DEFAULT_CONFIG,
                ...config
            };

        await this._registerEventListeners(mergedConfig);
        initEditorToolbar();

            ModeContext.addListener(this._handleModeChange.bind(this));

        document.addEventListener('visibilitychange', this._handleVisibilityChange.bind(this));

        console.log('+++ ModeManager: init completed successfully');
        return this;
    },

    async _registerEventListeners(config) {
        initKeyboardEvents();
        initMouseEvents();
        // Copy and show buttons on every copyable value drawn in the page.
        startValueButtons();
        initContextMenuEvents();
        initInputEvents();
        initFocusEvents();
        initContentAutoSave();
        initLeavingEvents();
        initEditingImageSizes();
        await initializeSearchEvents();
        startPolling();
        startInfiniteScrollMonitor();
        // The arrows leave edit mode first, as Escape does: jumping away should
        // not leave an edit going on out of sight.
        const leaveEditMode = async () => {
            // The press on the arrow may already be leaving edit mode as a command of its own (a
            // click outside any note), still saving when the arrow's click arrives. A command
            // asked for meanwhile is dropped, and the arrow then scrolled before the save had
            // landed and was held back at its old place: it waits for that command instead.
            await CommandGate.whenFree();
            if (ModeContext.isEditing) {
                await CommandGate.runWhenFree('listEdge.leave_edit', async () => {
                    const { actionDeselectNote } = await import('./actions/selection-actions.js');
                    await actionDeselectNote();
                });
            }
            // A view refresh still in flight would hold the old place once it
            // lands, against the scroll to the end; let it land first.
            const { waitForViewRequestIdle } = await import('./actions/ui-actions.js');
            await waitForViewRequestIdle();
        };
        initializeScrollToTopButton({
            hasRootsAboveWindow: () => ModeContext.hasRootsAboveWindow(),
            jumpToListTop: () => CommandGate.run('scrollToTop.list', async () => {
                const { actionJumpToListTop } = await import('./actions/ui-actions.js');
                await actionJumpToListTop('scrollToTop');
            }),
            leaveEditMode,
        });
        initializeScrollToBottomButton({
            // Before the first view there is nothing loaded, and nothing known below.
            hasRootsBelowWindow: () => ModeContext.isActiveTabRootCountKnown() && hasRootsBelowLoadedWindow(),
            jumpToListBottom: () => CommandGate.run('scrollToBottom.list', async () => {
                const { actionJumpToListBottom } = await import('./actions/ui-actions.js');
                await actionJumpToListBottom('scrollToBottom');
            }),
            leaveEditMode,
        });
                    
        Logger.logDebug('Event handlers registered', { config });
    },

    _handleVisibilityChange(event) {
        Logger.logDebug('Page visibility: ' + (document.hidden ? 'hidden' : 'visible'));
    },

    _handleModeChange(property, newValue) {
        Logger.logDebug(`Mode change: ${property}`, { [property]: newValue });
        if (property === 'searchQuery') {
            resetInfiniteScrollState();
        }
        if (property === 'editing') {
            setToolbarVisible(Boolean(newValue));
        }
    },

    get isEditing() { return ModeContext.isEditing; },
    get isSearching() { return ModeContext.isSearching; },
    get isActive() { return ModeContext.isActive; }
};

console.log('+++ ModeManager: Exporting ModeManager object');

export { ModeManager };
