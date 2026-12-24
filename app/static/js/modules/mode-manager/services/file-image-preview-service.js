import { ApplicationState } from '../../application-state.js';
import { rethrowUnexpectedError } from '../../expected-errors.js';
import { FilesAPI } from '../../api-client.js';
import { MAX_CONCURRENT_TRANSFERS } from '../../file-transfer-slots.js';
import {
    RECENT_PICTURES_CAPACITY,
    evictOldest,
    noteObjectUrlShown,
    releaseObjectUrls,
    rememberSize,
    useNewest,
} from '../../object-url-cache.js';


const moduleState = ApplicationState.createFields('file-image-preview-service', {
    // The most recent pictures by key, oldest first (object-url-cache.js).
    previewCache: new Map(),
    pendingPreviewRequests: new Map(),
    // Natural size of each loaded image file, for this page session: when the
    // same image renders again (e.g. after its note leaves edit mode) its frame
    // is sized up front, so text below it does not move while it loads. The most
    // recent ones only, oldest first.
    previewSizes: new Map(),
    // Watches the list's waiting pictures come near (hydratePicturesAsTheyComeNear).
    nearObserver: null,
    // The waiting pictures near now, and how many are being fetched, on screen when asked for or not.
    near: new Set(),
    fetchingOnScreen: 0,
    fetchingOffScreen: 0,

    cleanupRegistered: false,
});

function ensureCleanupHandlerRegistered() {
    if (moduleState.cleanupRegistered) {
        return;
    }
    if (typeof window === 'undefined') {
        return;
    }
    window.addEventListener('beforeunload', () => {
        for (const cachedPreview of moduleState.previewCache.values()) {
            URL.revokeObjectURL(cachedPreview.objectUrl);
        }
        if (moduleState.previewCache.size > 0) moduleState.previewCache.clear();
        if (moduleState.pendingPreviewRequests.size > 0) moduleState.pendingPreviewRequests.clear();
    });
    moduleState.cleanupRegistered = true;
}

// An <img>'s loading attribute for a picture whose bytes are already fetched.
const EAGER = 'eager';
// A list picture's state until it is near: its space kept, its bytes not asked for.
const WAITING = 'waiting';
// Near: within two windows above or below what shows, so ordinary scrolling finds it loaded.
const NEAR_MARGIN = '200% 0px';
// A picture's size as the server writes it with the picture (embedded_references._picture_size_attribute)
// and as this page remembers it: width/height.
const PICTURE_SIZE_RE = /^([1-9]\d*)\/([1-9]\d*)$/;
const SPACE_HELD_CLASS = 'is-space-held';
// Places with a size of their own, whatever the picture's: a folded note's row, a file link's
// thumbnail, a gallery's tile.
const PLACE_WITH_ITS_OWN_SIZE = '.note.collapsed, .note-reference-link-thumbnail, .meta-gallery-picture';

function getImagePreviewTargets(rootNode) {
    if (!rootNode || typeof rootNode.querySelectorAll !== 'function') {
        throw new Error('getImagePreviewTargets expects root node with querySelectorAll');
    }
    return Array.from(rootNode.querySelectorAll('.note-file-image-embed[data-file-ref-id]'));
}

function setPreviewState(target, state) {
    if (!(target instanceof HTMLElement)) {
        throw new Error('setPreviewState expects HTMLElement target');
    }
    if (typeof state !== 'string' || state.length === 0) {
        throw new Error('setPreviewState expects state string');
    }
    target.dataset.previewState = state;
}

// Where the picture's words go while it does not show.
function placeholderOf(target) {
    const placeholderElement = target.querySelector('.note-file-image-preview-placeholder');
    if (!(placeholderElement instanceof HTMLElement)) {
        throw new Error('Image file preview placeholder missing');
    }
    return placeholderElement;
}

function applyPreviewObjectUrl(target, objectUrl) {
    if (!(target instanceof HTMLElement)) {
        throw new Error('applyPreviewObjectUrl expects HTMLElement target');
    }
    if (typeof objectUrl !== 'string' || objectUrl.length === 0) {
        throw new Error('applyPreviewObjectUrl expects objectUrl string');
    }

    const imageElement = target.querySelector('.note-file-image-preview');
    if (!(imageElement instanceof HTMLImageElement)) {
        throw new Error('Image file preview element missing');
    }

    const fileId = target.dataset.fileRefId;
    placeholderOf(target).textContent = '';
    const show = () => {
        releasePreviewSpace(target);
        imageElement.hidden = false;
        setPreviewState(target, 'loaded');
    };
    // The picture takes the place of the space kept for it once it can fill it: until then it
    // has no size. With no space kept there is nothing to wait for.
    const isSpaceHeld = target.classList.contains(SPACE_HELD_CLASS);
    if (isSpaceHeld) {
        imageElement.addEventListener('load', show, { once: true });
        imageElement.addEventListener('error', show, { once: true });
    }
    imageElement.addEventListener('load', () => {
        const size = `${imageElement.naturalWidth}/${imageElement.naturalHeight}`;
        if (imageElement.naturalWidth > 0 && imageElement.naturalHeight > 0) {
            rememberSize(moduleState.previewSizes, fileId, size);
        }
    }, { once: true });
    // The picture's bytes are already here: it loads now, not when the browser's lazy loading
    // gets to it. Left lazy (as the server writes the tag, before there is a picture), Firefox
    // sometimes never loaded one though its address still read: the picture stayed empty, and
    // the edit-previews suite waited on it until it timed out (GitHub, 2026-11-16 three times
    // and 2026-11-19).
    imageElement.loading = EAGER;
    imageElement.src = objectUrl;
    noteObjectUrlShown(imageElement, objectUrl);
    if (!isSpaceHeld) {
        show();
    }
}

function applyPreviewFailure(target) {
    if (!(target instanceof HTMLElement)) {
        throw new Error('applyPreviewFailure expects HTMLElement target');
    }

    releasePreviewSpace(target);
    placeholderOf(target).textContent = 'Preview unavailable';
    setPreviewState(target, 'failed');
}

// A PDF's tile in a gallery shows its first page (embedded_references._render_pdf_tile), loaded
// apart from the PDF itself.
const FIRST_PAGE_SOURCE = 'first-page';

function isFirstPage(target) {
    return target.dataset.pictureSource === FIRST_PAGE_SOURCE;
}

// The cache's key: a file's own picture, or a PDF's first page.
function pictureKey(target) {
    if (isFirstPage(target)) return `${FIRST_PAGE_SOURCE}:${target.dataset.fileRefId}`;
    return target.dataset.fileRefId;
}

const everyPicture = () => true;

async function fetchPreviewObjectUrl(fileId, key, isFirstPagePicture) {
    if (typeof fileId !== 'string' || fileId.length === 0) {
        throw new Error('fetchPreviewObjectUrl expects fileId');
    }

    if (moduleState.previewCache.has(key)) {
        return useNewest(moduleState.previewCache, key).objectUrl;
    }
    if (moduleState.pendingPreviewRequests.has(key)) {
        return await moduleState.pendingPreviewRequests.get(key);
    }

    ensureCleanupHandlerRegistered();

    const download = isFirstPagePicture ? FilesAPI.downloadFirstPage(fileId) : FilesAPI.downloadFile(fileId);
    const request = download
        .then((payload) => {
            if (!payload || typeof payload !== 'object') {
                throw new Error('Image file preview response missing payload');
            }
            if (!(payload.blob instanceof Blob)) {
                throw new Error('Image file preview response missing blob');
            }
            const mimeType = typeof payload.blob.type === 'string' ? payload.blob.type.toLowerCase() : '';
            if (!mimeType.startsWith('image/')) {
                throw new Error(`Image file preview requires image blob, received: ${mimeType}`);
            }
            if (moduleState.pendingPreviewRequests.get(key) !== request) {
                throw new DOMException('Image preview canceled by page cleanup', 'AbortError');
            }
            const objectUrl = URL.createObjectURL(payload.blob);
            moduleState.previewCache.set(key, { objectUrl });
            // The newest stays: its targets take it in this same run of promise callbacks.
            const dropped = evictOldest(moduleState.previewCache, RECENT_PICTURES_CAPACITY, everyPicture);
            releaseObjectUrls(dropped.map(([, cachedPreview]) => cachedPreview.objectUrl));
            return objectUrl;
        })
        .finally(() => {
            if (moduleState.pendingPreviewRequests.get(key) === request) {
                moduleState.pendingPreviewRequests.delete(key);
            }
        });

    moduleState.pendingPreviewRequests.set(key, request);
    return await request;
}

// The picture's own size: as it was when it last showed, else as the server read it from the
// file. '' when neither knows.
function knownPictureSize(target) {
    const fileId = target.dataset.fileRefId;
    if (moduleState.previewSizes.has(fileId)) return moduleState.previewSizes.get(fileId);
    const written = target.dataset.pictureSize;
    if (written === undefined) return '';
    if (!PICTURE_SIZE_RE.test(written)) {
        throw new Error(`A picture's size is width/height, received: ${written}`);
    }
    return written;
}

// "Loading image preview..." waits with the picture: nothing loads yet, and a selection copied
// across its note holds only the note's own words.
function putLoadingWordsAway(target) {
    const placeholderElement = placeholderOf(target);
    target.dataset.loadingWords = placeholderElement.textContent;
    placeholderElement.textContent = '';
}

function hasPlaceWithItsOwnSize(target) {
    return target.closest(PLACE_WITH_ITS_OWN_SIZE) !== null;
}

// Keeps exactly the space the picture will take (main.css, .is-space-held), so nothing moves
// when it comes.
function holdPreviewSpace(target) {
    const size = knownPictureSize(target);
    if (size === '' || hasPlaceWithItsOwnSize(target)) {
        return;
    }
    const [, width, height] = PICTURE_SIZE_RE.exec(size);
    target.style.setProperty('--picture-width', `${width}px`);
    target.style.setProperty('--picture-shape', `${width} / ${height}`);
    target.classList.add(SPACE_HELD_CLASS);
}

function releasePreviewSpace(target) {
    if (!target.classList.contains(SPACE_HELD_CLASS)) {
        return;
    }
    target.classList.remove(SPACE_HELD_CLASS);
    target.style.removeProperty('--picture-width');
    target.style.removeProperty('--picture-shape');
}

// The pictures under `rootNode` that do not show yet.
function pendingPreviewTargets(rootNode) {
    return getImagePreviewTargets(rootNode).filter((target) => {
        if (!(target instanceof HTMLElement)) {
            throw new Error('hydrateImageFilePreviews target must be HTMLElement');
        }
        if (typeof target.dataset.fileRefId !== 'string' || target.dataset.fileRefId.length === 0) {
            throw new Error('Image file preview target missing fileRefId');
        }
        return target.dataset.previewState !== 'loaded';
    });
}

// A picture of the list can wait until it is near only if nothing moves when it comes: its
// size is known, or its place has one of its own. Bytes already here, or on their way, don't wait.
function canWaitUntilNear(target) {
    if (target.dataset.previewState === 'loading' || moduleState.previewCache.has(pictureKey(target))) {
        return false;
    }
    if (hasPlaceWithItsOwnSize(target)) return true;
    return knownPictureSize(target) !== '';
}

const ON_SCREEN = 0;

function distanceFromWindow(target) {
    const { top, bottom } = target.getBoundingClientRect();
    return Math.max(ON_SCREEN, top - window.innerHeight, -bottom);
}

// A picture passed and left behind before its turn is near no longer, and waits again.
function noteWhatIsNear(entries) {
    for (const { target, isIntersecting } of entries) {
        const wasNear = moduleState.near.has(target);
        if (isIntersecting && !wasNear) moduleState.near.add(target);
        if (!isIntersecting && wasNear) moduleState.near.delete(target);
    }
    fetchNearestPictures();
}

function stopWatching(target) {
    moduleState.near.delete(target);
    moduleState.nearObserver.unobserve(target);
}

// The nearest first, chosen anew each time one is done, as the page may have scrolled on. Those
// off screen leave the whole connection to those on screen.
function fetchNearestPictures() {
    for (const target of [...moduleState.near]) {
        // Shown meanwhile, by a copy of it elsewhere on the page.
        if (target.dataset.previewState !== WAITING) stopWatching(target);
    }
    // A note just taken off the page (redrawn, or another tab shown) is nowhere.
    const nearest = [...moduleState.near]
        .filter((target) => target.isConnected)
        .map((target) => ({ target, distance: distanceFromWindow(target) }))
        .sort((a, b) => a.distance - b.distance);
    for (const { target, distance } of nearest) {
        const isOnScreen = distance === ON_SCREEN;
        if (moduleState.fetchingOnScreen + moduleState.fetchingOffScreen >= MAX_CONCURRENT_TRANSFERS) return;
        if (!isOnScreen && moduleState.fetchingOnScreen > 0) return;
        stopWatching(target);
        void fetchNearPicture(target, isOnScreen ? 'fetchingOnScreen' : 'fetchingOffScreen');
    }
}

function fetchNearPicture(target, count) {
    moduleState[count] += 1;
    return loadPreviews([target]).finally(() => {
        moduleState[count] -= 1;
        fetchNearestPictures();
    });
}

// The list's pictures: each is fetched once it is near, its exact space kept until then
// (docs/design/hosted-search-stall.md, "Pictures load as they come near": a reload showing 2
// photos fetched all 32 of the loaded notes, 39 MB). One whose size is unknown is fetched now.
export function hydratePicturesAsTheyComeNear(notesContainer) {
    const pending = pendingPreviewTargets(notesContainer);
    const waiting = pending.filter(canWaitUntilNear);
    if (waiting.length > 0 && moduleState.nearObserver === null) {
        moduleState.nearObserver = new IntersectionObserver(noteWhatIsNear, { rootMargin: NEAR_MARGIN });
    }
    for (const target of waiting) {
        if (target.dataset.previewState !== WAITING) putLoadingWordsAway(target);
        setPreviewState(target, WAITING);
        holdPreviewSpace(target);
        moduleState.nearObserver.observe(target);
    }
    return loadPreviews(pending.filter((target) => !waiting.includes(target)));
}

// Every picture under `rootNode`, fetched now: a floating window, a full-screen note, a card.
export function hydrateImageFilePreviews(rootNode) {
    return loadPreviews(pendingPreviewTargets(rootNode));
}

function loadPreviews(targets) {
    // The targets by picture: the document cannot find those in a shadow
    // root (a reference's preview card), so they are filled as well as the document's.
    const targetsByKey = new Map();
    for (const target of targets) {
        if (target.dataset.previewState === WAITING) placeholderOf(target).textContent = target.dataset.loadingWords;
        setPreviewState(target, 'loading');
        holdPreviewSpace(target);
        const key = pictureKey(target);
        if (!targetsByKey.has(key)) targetsByKey.set(key, []);
        targetsByKey.get(key).push(target);
    }

    const targetsOf = (key) => new Set([
        ...targetsByKey.get(key),
        ...[...document.querySelectorAll('.note-file-image-embed[data-file-ref-id]')].filter((target) => pictureKey(target) === key),
    ]);
    const requests = [];
    for (const [key, keyTargets] of targetsByKey) {
        const first = keyTargets[0];
        requests.push(fetchPreviewObjectUrl(first.dataset.fileRefId, key, isFirstPage(first))
            .then((objectUrl) => {
                targetsOf(key).forEach((target) => {
                    if (!(target instanceof HTMLElement)) {
                        throw new Error('Image file preview target must remain HTMLElement');
                    }
                    applyPreviewObjectUrl(target, objectUrl);
                });
            })
            .catch((error) => {
            rethrowUnexpectedError(error);
                targetsOf(key).forEach((target) => {
                    if (!(target instanceof HTMLElement)) {
                        throw new Error('Image file preview target must remain HTMLElement');
                    }
                    applyPreviewFailure(target);
                });
            }));
    }
    return Promise.all(requests);
}
