import assert from 'node:assert/strict';
import test from 'node:test';

// The list's pictures are fetched as they come near (docs/design/hosted-search-stall.md,
// "Pictures load as they come near"): one whose space can be kept exactly waits until it is
// within two windows; every other is fetched at once. What is on screen comes first.

const WINDOW_HEIGHT = 800;
const PICTURE_HEIGHT = 100;
const SERVICE = '../../app/static/js/modules/mode-manager/services/file-image-preview-service.js';

function createStorage() {
    const entries = new Map([['metalist_tab_id', 'tab-123']]);
    return {
        getItem: (key) => (entries.has(key) ? entries.get(key) : null),
        setItem: (key, value) => { entries.set(key, String(value)); },
        removeItem: (key) => { entries.delete(key); },
    };
}

class FakeElement {
    constructor(...classNames) {
        this.classes = new Set(classNames);
        this.classList = {
            add: (name) => this.classes.add(name),
            remove: (name) => this.classes.delete(name),
            contains: (name) => this.classes.has(name),
        };
        this.properties = new Map();
        this.style = {
            setProperty: (name, value) => { this.properties.set(name, value); },
            removeProperty: (name) => { this.properties.delete(name); },
        };
        this.dataset = {};
        this.children = [];
        this.hidden = false;
        this.textContent = '';
        this.place = null;
        this.top = 0;
        this.isConnected = true;
    }

    getBoundingClientRect() { return { top: this.top, bottom: this.top + PICTURE_HEIGHT }; }

    append(...children) { this.children.push(...children); }

    querySelectorAll(selector) {
        const [, className] = /^\.([\w-]+)/.exec(selector);
        return this.children.flatMap((child) => {
            const under = child.querySelectorAll(selector);
            return child.classes.has(className) ? [child, ...under] : under;
        });
    }

    querySelector(selector) { return this.querySelectorAll(selector)[0]; }

    // The fixed-size place this picture is in, if the test put it in one.
    closest(selector) {
        return this.place !== null && selector.includes(this.place) ? this : null;
    }
}

class FakeImage extends FakeElement {
    constructor() {
        super('note-file-image-preview');
        this.hidden = true;
        this.src = '';
        this.listeners = [];
        this.naturalWidth = 0;
        this.naturalHeight = 0;
    }

    addEventListener(type, listener) { this.listeners.push({ type, listener }); }

    // What the browser reports once the picture's bytes are read.
    finish(type, width, height) {
        this.naturalWidth = width;
        this.naturalHeight = height;
        for (const { type: heard, listener } of this.listeners.splice(0)) {
            if (heard === type) listener();
        }
    }
}

function picture({ fileId, size, place }) {
    const target = new FakeElement('note-file-image-embed');
    target.dataset.fileRefId = fileId;
    target.dataset.previewState = 'idle';
    if (size !== '') target.dataset.pictureSize = size;
    target.place = place;
    const image = new FakeImage();
    const placeholder = new FakeElement('note-file-image-preview-placeholder');
    placeholder.textContent = 'Loading image preview...';
    target.append(image, placeholder);
    return { target, image, placeholder };
}

async function setUp(t) {
    const names = ['window', 'document', 'HTMLElement', 'HTMLImageElement', 'IntersectionObserver', 'sessionStorage', 'localStorage', 'URL'];
    const saved = new Map(names.map((name) => [name, globalThis[name]]));
    const container = new FakeElement();
    globalThis.HTMLElement = FakeElement;
    globalThis.HTMLImageElement = FakeImage;
    globalThis.IntersectionObserver = FakeIntersectionObserver;
    globalThis.window = { innerHeight: WINDOW_HEIGHT, addEventListener() {} };
    globalThis.document = { querySelectorAll: (selector) => container.querySelectorAll(selector) };
    globalThis.sessionStorage = createStorage();
    globalThis.localStorage = createStorage();
    globalThis.URL = { createObjectURL: () => `blob:${Math.random()}`, revokeObjectURL() {} };
    const { FilesAPI } = await import('../../app/static/js/modules/api-client.js');
    const service = await import(SERVICE);
    const originalDownload = FilesAPI.downloadFile;
    const downloads = [];
    FilesAPI.downloadFile = async (fileId) => {
        downloads.push(fileId);
        return { blob: new Blob([fileId], { type: 'image/jpeg' }), filename: `${fileId}.jpg` };
    };
    t.after(() => {
        FilesAPI.downloadFile = originalDownload;
        for (const [name, value] of saved) globalThis[name] = value;
    });
    return { container, downloads, ...service };
}

// The one observer the page makes, across this file's tests as across a page's life.
const observer = { options: null, watched: new Set(), report: null };
class FakeIntersectionObserver {
    constructor(callback, options) {
        observer.options = options;
        observer.report = callback;
    }

    observe(target) { observer.watched.add(target); }

    unobserve(target) { observer.watched.delete(target); }
}

// What the browser tells the page of a picture now at `top` in the window.
function at(shown, top, isIntersecting) {
    shown.target.top = top;
    return { target: shown.target, isIntersecting };
}

const everythingAsked = () => new Promise((resolve) => { setImmediate(resolve); });
async function report(entries) {
    observer.report(entries);
    await everythingAsked();
}

// Holds each download until the test lets it through, by picture.
async function holdDownloads(t) {
    const { FilesAPI } = await import('../../app/static/js/modules/api-client.js');
    const original = FilesAPI.downloadFile;
    t.after(() => { FilesAPI.downloadFile = original; });
    const letThrough = new Map();
    const asked = [];
    FilesAPI.downloadFile = (fileId) => {
        asked.push(fileId);
        return new Promise((resolve) => {
            letThrough.set(fileId, async () => {
                resolve({ blob: new Blob([fileId], { type: 'image/jpeg' }), filename: `${fileId}.jpg` });
                await everythingAsked();
            });
        });
    };
    return { asked, letThrough: (fileId) => letThrough.get(fileId)() };
}

test('a picture of known size waits, its space kept, and is fetched once near, the nearest first', async (t) => {
    const { container, downloads, hydratePicturesAsTheyComeNear } = await setUp(t);
    const above = picture({ fileId: 'above', size: '400/300', place: null });
    const onScreen = picture({ fileId: 'on-screen', size: '400/300', place: null });
    const below = picture({ fileId: 'below', size: '400/300', place: null });
    const far = picture({ fileId: 'far', size: '400/300', place: null });
    container.append(above.target, onScreen.target, below.target, far.target);

    await hydratePicturesAsTheyComeNear(container);
    assert.deepEqual(downloads, [], 'nothing is fetched before the page knows what is near');
    assert.equal(observer.watched.size, 4);
    assert.equal(observer.options.rootMargin, '200% 0px');
    assert.equal(far.target.dataset.previewState, 'waiting');
    assert.equal(far.placeholder.textContent, '', 'copied across, its note is only its own words');
    assert.equal(far.target.classes.has('is-space-held'), true);
    assert.deepEqual([...far.target.properties], [['--picture-width', '400px'], ['--picture-shape', '400 / 300']]);

    await report([
        at(above, -1500, true), at(onScreen, 300, true), at(below, 1000, true), at(far, 9000, false),
    ]);
    assert.deepEqual(downloads, ['on-screen', 'below', 'above']);
    assert.equal(far.target.dataset.previewState, 'waiting', 'a far picture is not fetched');
    assert.deepEqual([...observer.watched], [far.target], 'and is still watched');

    await report([at(far, 1200, true)]);
    assert.deepEqual(downloads, ['on-screen', 'below', 'above', 'far']);
});

test('pictures off screen leave the connection to those on screen', async (t) => {
    const { container, hydratePicturesAsTheyComeNear } = await setUp(t);
    const downloads = await holdDownloads(t);
    const [first, second, below] = ['first-shown', 'second-shown', 'just-below']
        .map((fileId) => picture({ fileId, size: '400/300', place: null }));
    container.append(first.target, second.target, below.target);
    await hydratePicturesAsTheyComeNear(container);
    await report([at(first, 0, true), at(second, 400, true), at(below, 900, true)]);
    assert.deepEqual(downloads.asked, ['first-shown', 'second-shown']);
    assert.deepEqual([first, below].map(({ placeholder }) => placeholder.textContent), ['Loading image preview...', '']);
    await downloads.letThrough('first-shown');
    assert.deepEqual(downloads.asked, ['first-shown', 'second-shown'], 'one on screen is still on its way');
    await downloads.letThrough('second-shown');
    assert.deepEqual(downloads.asked, ['first-shown', 'second-shown', 'just-below']);
    await downloads.letThrough('just-below');
});

test('after a jump the pictures landed on come next, and those passed are not fetched', async (t) => {
    const { container, hydratePicturesAsTheyComeNear } = await setUp(t);
    const downloads = await holdDownloads(t);
    const passed = Array.from({ length: 8 }, (_unused, index) => picture({ fileId: `passed-${index}`, size: '400/300', place: null }));
    const landed = picture({ fileId: 'landed-on', size: '400/300', place: null });
    container.append(...passed.map(({ target }) => target), landed.target);
    await hydratePicturesAsTheyComeNear(container);
    await report([...passed.map((shown, index) => at(shown, index * 90, true)), at(landed, 9000, false)]);
    assert.deepEqual(downloads.asked, ['passed-0', 'passed-1', 'passed-2', 'passed-3'], 'a few at a time');

    await report([...passed.map((shown, index) => at(shown, index * 90 - 9000, false)), at(landed, 100, true)]);
    await downloads.letThrough('passed-0');
    assert.equal(downloads.asked.at(-1), 'landed-on');
    for (const fileId of ['passed-1', 'passed-2', 'passed-3', 'landed-on']) await downloads.letThrough(fileId);
    assert.equal(downloads.asked.length, 5, 'the four passed before their turn were not fetched');
    assert.equal(passed[5].target.dataset.previewState, 'waiting');
    assert.equal(observer.watched.has(passed[5].target), true, 'and are fetched when they come near again');
});

test('a picture whose note was just redrawn is not fetched for the note it was in', async (t) => {
    const { container, hydratePicturesAsTheyComeNear } = await setUp(t);
    const downloads = await holdDownloads(t);
    const shown = picture({ fileId: 'still-shown', size: '400/300', place: null });
    const taken = picture({ fileId: 'taken-off', size: '400/300', place: null });
    container.append(shown.target, taken.target);
    await hydratePicturesAsTheyComeNear(container);
    await report([at(shown, 0, true), at(taken, 1500, true)]);
    // Off the page it measures as at the top of the window, until the browser says it is gone.
    taken.target.isConnected = false;
    taken.target.top = 0;
    await downloads.letThrough('still-shown');
    assert.deepEqual(downloads.asked, ['still-shown']);
    await report([at(taken, 0, false)]);
    assert.equal(taken.target.dataset.previewState, 'waiting');
});

test('a waiting picture shown by a copy of it elsewhere is fetched once and watched no more', async (t) => {
    const { container, hydratePicturesAsTheyComeNear } = await setUp(t);
    const downloads = await holdDownloads(t);
    const shown = picture({ fileId: 'twice', size: '400/300', place: null });
    const copy = picture({ fileId: 'twice', size: '400/300', place: null });
    container.append(shown.target, copy.target);
    await hydratePicturesAsTheyComeNear(container);
    await report([at(shown, 0, true), at(copy, 1500, true)]);
    await downloads.letThrough('twice');
    for (const { image } of [shown, copy]) image.finish('load', 400, 300);
    assert.deepEqual([shown, copy].map(({ target }) => target.dataset.previewState), ['loaded', 'loaded']);
    assert.deepEqual(downloads.asked, ['twice']);
});

test('a waiting picture drawn past again keeps the words it says while it loads', async (t) => {
    const { container, hydratePicturesAsTheyComeNear } = await setUp(t);
    const downloads = await holdDownloads(t);
    const shown = picture({ fileId: 'drawn-past', size: '400/300', place: null });
    const tile = picture({ fileId: 'wordless-tile', size: '', place: '.meta-gallery-picture' });
    tile.placeholder.textContent = '';
    container.append(shown.target, tile.target);
    await hydratePicturesAsTheyComeNear(container);
    await hydratePicturesAsTheyComeNear(container);
    await report([at(shown, 0, true), at(tile, 200, true)]);
    assert.deepEqual([shown, tile].map(({ placeholder }) => placeholder.textContent), ['Loading image preview...', '']);
    for (const fileId of downloads.asked) await downloads.letThrough(fileId);
});

test('the picture takes its kept space only once it can fill it', async (t) => {
    const { container, hydratePicturesAsTheyComeNear } = await setUp(t);
    const shown = picture({ fileId: 'fills', size: '400/300', place: null });
    container.append(shown.target);
    await hydratePicturesAsTheyComeNear(container);
    await report([at(shown, 0, true)]);

    assert.match(shown.image.src, /^blob:/);
    assert.equal(shown.image.hidden, true, 'its bytes are here, but it has no size on the page yet');
    assert.equal(shown.target.classes.has('is-space-held'), true);
    assert.equal(shown.placeholder.textContent, '', 'and nothing says it is loading');

    shown.image.finish('load', 400, 300);
    assert.equal(shown.image.hidden, false);
    assert.equal(shown.target.dataset.previewState, 'loaded');
    assert.equal(shown.target.classes.has('is-space-held'), false);
    assert.deepEqual([...shown.target.properties], []);
});

test('a picture the browser cannot read gives its space up', async (t) => {
    const { container, hydratePicturesAsTheyComeNear } = await setUp(t);
    const shown = picture({ fileId: 'unreadable', size: '400/300', place: null });
    container.append(shown.target);
    await hydratePicturesAsTheyComeNear(container);
    await report([at(shown, 0, true)]);
    shown.image.finish('error', 0, 0);
    assert.equal(shown.target.dataset.previewState, 'loaded');
    assert.equal(shown.target.classes.has('is-space-held'), false);
});

test('a picture whose size nobody knows is fetched at once, as moving things later is worse', async (t) => {
    const { container, downloads, hydratePicturesAsTheyComeNear } = await setUp(t);
    const unknown = picture({ fileId: 'unknown-size', size: '', place: null });
    container.append(unknown.target);
    await hydratePicturesAsTheyComeNear(container);
    assert.deepEqual(downloads, ['unknown-size']);
    assert.equal(unknown.target.dataset.previewState, 'loaded');
});

for (const place of ['.note.collapsed', '.note-reference-link-thumbnail', '.meta-gallery-picture']) {
    test(`a picture in a place of its own size (${place}) waits with no size known, and keeps the place's`, async (t) => {
        const { container, downloads, hydratePicturesAsTheyComeNear } = await setUp(t);
        const small = picture({ fileId: `in ${place}`, size: '', place });
        container.append(small.target);
        await hydratePicturesAsTheyComeNear(container);
        assert.deepEqual(downloads, []);
        assert.equal(small.target.dataset.previewState, 'waiting');
        assert.equal(small.target.classes.has('is-space-held'), false);

        // Its note unfolds, with no size known: it no longer has a place of its own size.
        small.target.place = null;
        await hydratePicturesAsTheyComeNear(container);
        assert.deepEqual(downloads, [`in ${place}`]);
    });
}

test('a picture already fetched shows at once when its note is drawn again, at the size it had', async (t) => {
    const { container, downloads, hydratePicturesAsTheyComeNear } = await setUp(t);
    const first = picture({ fileId: 'again', size: '400/300', place: null });
    container.append(first.target);
    await hydratePicturesAsTheyComeNear(container);
    await report([at(first, 0, true)]);
    // The browser shows it at another size than the file says (a turned photo it reads otherwise).
    first.image.finish('load', 300, 400);

    const second = picture({ fileId: 'again', size: '400/300', place: null });
    container.children = [second.target];
    await hydratePicturesAsTheyComeNear(container);
    assert.deepEqual(downloads, ['again'], 'fetched once');
    assert.deepEqual([...second.target.properties], [['--picture-width', '300px'], ['--picture-shape', '300 / 400']]);
    assert.match(second.image.src, /^blob:/);
});

test('a floating window fetches its pictures at once, their space kept', async (t) => {
    const { container, downloads, hydrateImageFilePreviews } = await setUp(t);
    const shown = picture({ fileId: 'in-window', size: '400/300', place: null });
    container.append(shown.target);
    await hydrateImageFilePreviews(container);
    assert.deepEqual(downloads, ['in-window']);
    assert.equal(shown.target.classes.has('is-space-held'), true);
});

test('a size that is no size is an error, not a guess', async (t) => {
    const { container, hydratePicturesAsTheyComeNear } = await setUp(t);
    const shown = picture({ fileId: 'wrong', size: '400x300', place: null });
    container.append(shown.target);
    assert.throws(() => hydratePicturesAsTheyComeNear(container), /width\/height/);
});
