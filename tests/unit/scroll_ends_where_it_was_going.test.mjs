import assert from 'node:assert/strict';
import test from 'node:test';

// The page gliding to a place (find's next match) while more notes are drawn: the place kept is
// where the scroll is going. GitHub's find-in-list, Firefox, 2026-12-24: the notes came just
// before the last frame of the scroll, the place half way was kept, and the match ended 2.45 px
// under the window's bottom edge.

const FRAME_MS = 16;
const LONGEST_SCROLL_MS = 160;
const NOTE_HEIGHT = 100;
const NOTE_COUNT = 100;
const WINDOW_HEIGHT = 700;

function installPage(t) {
    const names = ['window', 'document', 'performance', 'Event', 'HTMLElement', 'ResizeObserver', 'CSS'];
    const saved = new Map(names.map((name) => [name, globalThis[name]]));
    t.after(() => {
        for (const [name, value] of saved) globalThis[name] = value;
    });
    const page = { scrollY: 0, nowMs: 0, frames: new Map(), nextFrameId: 1, listeners: new Map(), resized: [], notesAbove: 0 };
    class FakeElement {}
    const notes = Array.from({ length: NOTE_COUNT }, (_unused, index) => {
        const note = new FakeElement();
        note.dataset = { noteId: `note-${index}` };
        note.classList = { contains: () => false };
        note.getBoundingClientRect = () => {
            const top = (index + page.notesAbove) * NOTE_HEIGHT - page.scrollY;
            return { top, bottom: top + NOTE_HEIGHT, height: NOTE_HEIGHT };
        };
        const content = new FakeElement();
        content.getBoundingClientRect = note.getBoundingClientRect;
        note.querySelector = () => content;
        return note;
    });
    const container = {
        querySelectorAll: () => notes,
        querySelector: (selector) => notes.find((note) => selector.includes(`"${note.dataset.noteId}"`)),
    };
    const root = { style: { overflowAnchor: '' }, get scrollHeight() { return (NOTE_COUNT + page.notesAbove) * NOTE_HEIGHT; } };
    globalThis.HTMLElement = FakeElement;
    globalThis.CSS = { escape: (text) => text };
    globalThis.performance = { now: () => page.nowMs };
    globalThis.Event = class { constructor(type) { this.type = type; } };
    globalThis.ResizeObserver = class {
        constructor(callback) { page.resized = [callback]; }
        observe() {}
        disconnect() { page.resized = []; }
    };
    globalThis.document = { documentElement: root, getElementById: () => container, querySelector: () => null };
    globalThis.window = {
        innerHeight: WINDOW_HEIGHT,
        get scrollY() { return page.scrollY; },
        scrollTo: (_x, y) => { page.scrollY = y; },
        scrollBy: (_x, y) => { page.scrollY += y; },
        requestAnimationFrame: (callback) => {
            const id = page.nextFrameId;
            page.nextFrameId += 1;
            page.frames.set(id, callback);
            return id;
        },
        cancelAnimationFrame: (id) => { page.frames.delete(id); },
        setTimeout: () => 0,
        clearTimeout: () => {},
        addEventListener: (type, listener) => page.listeners.set(type, listener),
        removeEventListener: (type) => page.listeners.delete(type),
        dispatchEvent: (event) => {
            if (page.listeners.has(event.type)) page.listeners.get(event.type)(event);
        },
    };
    // One frame as the browser runs it: what asked for the frame, then what changed size. The
    // scroll event comes with the next one.
    page.frame = () => {
        page.nowMs += FRAME_MS;
        const callbacks = [...page.frames.values()];
        page.frames.clear();
        for (const callback of callbacks) callback(page.nowMs);
        for (const callback of page.resized) callback();
    };
    page.framesUntilStill = () => {
        for (let elapsed = 0; elapsed <= LONGEST_SCROLL_MS; elapsed += FRAME_MS) page.frame();
    };
    return page;
}

async function services() {
    const scroll = await import('../../app/static/js/modules/mode-manager/services/animated-scroll-service.js');
    const hold = await import('../../app/static/js/modules/mode-manager/services/viewport-hold-service.js');
    return { ...scroll, ...hold };
}

// What keeps the place: more notes of the list, or a change made in another view.
const CAPTURES = ['captureViewportRoot', 'captureWindowTopNote'];
const MOMENTS = CAPTURES.flatMap((capture) => [1, 2, 3, 4].map((framesFirst) => ({ capture, framesFirst })));
for (const { capture, framesFirst } of MOMENTS) {
    test(`notes drawn ${framesFirst} frames into a scroll leave it where it was going (${capture})`, async (t) => {
        const page = installPage(t);
        const { scrollWindowToYFastAnimated, holdViewportRoot, ...captures } = await services();
        scrollWindowToYFastAnimated(1037);
        for (let count = 0; count < framesFirst; count += 1) page.frame();
        assert.ok(page.scrollY > 0 && page.scrollY < 1037, `still on its way: ${page.scrollY}`);
        holdViewportRoot(captures[capture]());
        page.framesUntilStill();
        assert.equal(page.scrollY, 1037);
    });
}

test('notes added above during a scroll keep the place it was going to', async (t) => {
    const page = installPage(t);
    const { scrollWindowToYFastAnimated, captureViewportRoot, holdViewportRoot } = await services();
    scrollWindowToYFastAnimated(1037);
    page.frame();
    const place = captureViewportRoot();
    page.notesAbove = 5;
    holdViewportRoot(place);
    page.framesUntilStill();
    assert.equal(page.scrollY, 1037 + 5 * NOTE_HEIGHT, 'the same notes show, now further down the page');
});

test('with no scroll running the place kept is the one on screen', async (t) => {
    const page = installPage(t);
    const { captureViewportRoot, holdViewportRoot } = await services();
    page.scrollY = 250;
    holdViewportRoot(captureViewportRoot());
    page.framesUntilStill();
    assert.equal(page.scrollY, 250);
});
