import assert from 'node:assert/strict';
import test from 'node:test';

import { PERSON_ACTIVE_SECONDS, createPersonActivity } from '../../app/static/js/modules/person-activity.js';

const MS_PER_SECOND = 1000;

function activity({visible}) {
    const clock = {ms: 0, visible};
    const tracker = createPersonActivity({now: () => clock.ms, isVisible: () => clock.visible});
    return {clock, tracker};
}

test('a page nobody has touched says nothing, however its polls run', () => {
    const {clock, tracker} = activity({visible: true});
    assert.equal(tracker.wasJustActive(), false);
    clock.ms = 10 * MS_PER_SECOND;
    assert.equal(tracker.wasJustActive(), false);
});

test('the person counts for the window after their input, and not after it', () => {
    const {clock, tracker} = activity({visible: true});
    clock.ms = 5 * MS_PER_SECOND;
    tracker.noteInput();
    clock.ms += PERSON_ACTIVE_SECONDS * MS_PER_SECOND;
    assert.equal(tracker.wasJustActive(), true);
    clock.ms += 1;
    assert.equal(tracker.wasJustActive(), false);
});

test('a resize counts only while the page is visible', () => {
    const {clock, tracker} = activity({visible: false});
    tracker.noteResize();
    assert.equal(tracker.wasJustActive(), false);
    clock.visible = true;
    tracker.noteResize();
    assert.equal(tracker.wasJustActive(), true);
});

test('presses, keys, wheels and touches are heard before the page handles them, without blocking scrolling', () => {
    const {tracker} = activity({visible: true});
    const added = [];
    tracker.watch({addEventListener: (name, _handler, options) => added.push([name, options])});
    assert.deepEqual(added, [
        ['pointerdown', {capture: true, passive: true}],
        ['keydown', {capture: true, passive: true}],
        ['wheel', {capture: true, passive: true}],
        ['touchstart', {capture: true, passive: true}],
        ['resize', {passive: true}],
    ]);
});
