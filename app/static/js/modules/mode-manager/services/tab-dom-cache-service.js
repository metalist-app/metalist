import { buildColumnGhost } from './reference-view-transition-service.js';
import { ApplicationState } from '../../application-state.js';
import { hydratePicturesAsTheyComeNear } from './file-image-preview-service.js';

const moduleState = ApplicationState.createFields('tab-dom-cache-service', {
    tabDomCache: new Map(),
    // The outgoing nodes still on screen until a full replacement is ready.
    heldList: null,
    emptyFade: null,
});


function requireNotesContainer() {
    const notesContainer = document.getElementById('notes-container');
    if (!notesContainer) {
        throw new Error('Notes container not found');
    }
    return notesContainer;
}

function requireTabId(tabId) {
    if (typeof tabId !== 'string' || tabId.length === 0) {
        throw new Error('tabId must be a non-empty string');
    }
}

function ensureCacheContainer(tabId) {
    requireTabId(tabId);
    let container = moduleState.tabDomCache.get(tabId);
    if (!container) {
        container = document.createElement('div');
        container.dataset.tabId = tabId;
        moduleState.tabDomCache.set(tabId, container);
    }
    return container;
}

function clearContainer(container) {
    while (container.firstChild) {
        container.removeChild(container.firstChild);
    }
}

// A failed fetch leaves the last list visible but inert. A retry or another
// switch must dispose of those same nodes under their original owner.
export function holdListForReplacement(cacheUnder) {
    if (moduleState.heldList !== null) return;
    const list = requireNotesContainer();
    moduleState.heldList = { cacheUnder, list };
    list.inert = true;
}

const EMPTY_SEARCH_FADE_MS = 300;

function stopEmptyFade() {
    const active = moduleState.emptyFade;
    if (active === null) return;
    moduleState.emptyFade = null;
    active.input.removeEventListener('input', stopEmptyFade);
    document.removeEventListener('visibilitychange', stopEmptyFade);
    active.animation.cancel();
    active.copy.remove();
}

// Only the inert copy fades. The live list accepts another answer immediately,
// even if the browser suspends the animation before its first frame.
function fadeHeldResults(list) {
    if (document.hidden || !list.querySelector('.note')
        || !document.body.classList.contains('pref-animated-transitions')
        || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const input = document.getElementById('search-input');
    const copy = buildColumnGhost(list, 'empty-search-fade');
    const animation = copy.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: EMPTY_SEARCH_FADE_MS, easing: 'ease-out', fill: 'forwards',
    });
    moduleState.emptyFade = { copy, animation, input };
    animation.addEventListener('finish', () => {
        if (moduleState.emptyFade?.animation === animation) stopEmptyFade();
    }, { once: true });
    input.addEventListener('input', stopEmptyFade);
    document.addEventListener('visibilitychange', stopEmptyFade);
}

export function replaceHeldList(fadeToEmpty) {
    stopEmptyFade();
    const held = moduleState.heldList;
    if (held === null) return;
    if (fadeToEmpty) fadeHeldResults(held.list);
    moduleState.heldList = null;
    held.list.inert = false;
    if (held.cacheUnder === null) clearRows();
    else cacheNotesDomForTab(held.cacheUnder);
}

export function cacheNotesDomForTab(tabId) {
    if (moduleState.heldList !== null) {
        replaceHeldList(false);
        return { moved: 0 };
    }
    requireTabId(tabId);
    const notesContainer = requireNotesContainer();
    const cacheContainer = ensureCacheContainer(tabId);

    let moved = 0;
    while (notesContainer.firstChild) {
        cacheContainer.appendChild(notesContainer.firstChild);
        moved += 1;
    }

    return { moved };
}

// Cached rows can paint before the server replies. Measure that first
// opportunity separately from the validation request and its render.
export function measureCachedResults(start) {
    if (document.hidden) return;
    const name = 'metalist.search.restored';
    requestAnimationFrame(() => requestAnimationFrame(() => {
        if (document.hidden) return;
        performance.clearMeasures(name);
        performance.measure(name, { start, end: performance.now() });
    }));
}

export function restoreNotesDomForTab(tabId) {
    stopEmptyFade();
    requireTabId(tabId);
    const notesContainer = requireNotesContainer();
    const cacheContainer = moduleState.tabDomCache.get(tabId);
    if (!cacheContainer) {
        return { restored: false, moved: 0 };
    }

    const hadNodes = cacheContainer.childNodes.length > 0;
    let moved = 0;
    while (cacheContainer.firstChild) {
        notesContainer.appendChild(cacheContainer.firstChild);
        moved += 1;
    }

    return { restored: hadNodes, moved };
}

export function cloneNotesDomForTab(sourceTabId, targetTabId, options) {
    if (options === null || typeof options !== 'object') {
        throw new Error('cloneNotesDomForTab requires options object');
    }
    requireTabId(sourceTabId);
    requireTabId(targetTabId);
    if (sourceTabId === targetTabId) {
        throw new Error('sourceTabId and targetTabId must differ');
    }

    const cachedSource = moduleState.tabDomCache.get(sourceTabId);
    // The cache container persists even after we restore nodes back into
    // `#notes-container`, leaving it empty. Treat an empty cache container as
    // a cache miss so we can clone from the active DOM when appropriate.
    let sourceContainer = cachedSource && cachedSource.childNodes.length > 0 ? cachedSource : null;
    if (!sourceContainer) {
        const { activeTabId } = options;
        if (typeof activeTabId !== 'string' || activeTabId.length === 0) {
            throw new Error('activeTabId is required when cloning from a non-cached source tab');
        }
        if (activeTabId !== sourceTabId) {
            return { cloned: false, nodeCount: 0 };
        }
        sourceContainer = requireNotesContainer();
    }

    const targetContainer = ensureCacheContainer(targetTabId);
    clearContainer(targetContainer);

    let nodeCount = 0;
    for (const node of Array.from(sourceContainer.childNodes)) {
        targetContainer.appendChild(node.cloneNode(true));
        nodeCount += 1;
    }
    // A copy is watched by nobody: its pictures that still wait are fetched when they come near too.
    void hydratePicturesAsTheyComeNear(targetContainer);

    const collectNoteHashes = options.collectNoteHashes !== false;
    if (!collectNoteHashes) {
        return { cloned: true, nodeCount, noteHashes: null };
    }

    const noteHashes = new Map();
    const noteElements = targetContainer.querySelectorAll('.note[data-note-id]');
    for (const element of Array.from(noteElements)) {
        const noteId = element.dataset.noteId;
        const snapshotHash = element.dataset.snapshotHash;
        const contentHash = element.dataset.contentHash;
        const hash = typeof snapshotHash === 'string' && snapshotHash.length > 0
            ? snapshotHash
            : contentHash;
        if (typeof noteId === 'string' && noteId.length > 0 && typeof hash === 'string' && hash.length > 0) {
            noteHashes.set(noteId, hash);
        }
    }

    return { cloned: true, nodeCount, noteHashes };
}

export function clearCachedNotesDomForTab(tabId) {
    requireTabId(tabId);
    if (moduleState.tabDomCache.has(tabId)) moduleState.tabDomCache.delete(tabId);
}

/** The lists kept of the search contexts not shown: each is asked for again when it is shown. */
export function clearCachedNotesDomForEveryTab() {
    if (moduleState.tabDomCache.size > 0) moduleState.tabDomCache.clear();
}

export function clearActiveNotesDom() {
    stopEmptyFade();
    if (moduleState.heldList !== null) replaceHeldList(false);
    clearRows();
}

function clearRows() {
    const notesContainer = requireNotesContainer();
    if (typeof notesContainer.replaceChildren === 'function') {
        notesContainer.replaceChildren();
        return;
    }
    while (notesContainer.firstChild) {
        notesContainer.removeChild(notesContainer.firstChild);
    }
}
