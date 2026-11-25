import assert from 'node:assert/strict';
import test from 'node:test';

import {
    CONTROL_CLICK, VIEW_CHIP_CLICK, VIEW_CHIP_PART,
    decideEmbedArrowPress, decideGallerySwitchClick, decideShellRunClick, decideViewChipClick,
} from '../../app/static/js/modules/mode-manager/services/control-click-policy-service.js';

const { PASS, NOTHING, ACT } = CONTROL_CLICK;

test('a gallery switch acts when reading and does nothing while a note is edited', () => {
    assert.equal(decideGallerySwitchClick({ isEditing: false }), ACT);
    assert.equal(decideGallerySwitchClick({ isEditing: true }), NOTHING);
});

const chip = { part: VIEW_CHIP_PART.CHIP, isUnavailable: false, isConnected: true };
// Every case: [what it is, the click, what it does].
const VIEW_CHIP_CASES = [
    ['the chip outside its buttons', chip, VIEW_CHIP_CLICK.NOTHING],
    ['the chip while disconnected', { ...chip, isConnected: false }, VIEW_CHIP_CLICK.NOTHING],
    ['close', { ...chip, part: VIEW_CHIP_PART.CLOSE }, VIEW_CHIP_CLICK.CLOSE],
    ['back', { ...chip, part: VIEW_CHIP_PART.BACK }, VIEW_CHIP_CLICK.BACK],
    ['forward', { ...chip, part: VIEW_CHIP_PART.FORWARD }, VIEW_CHIP_CLICK.FORWARD],
    ['back with nowhere to go', { ...chip, part: VIEW_CHIP_PART.BACK, isUnavailable: true }, VIEW_CHIP_CLICK.NOTHING],
    ['forward with nowhere to go', { ...chip, part: VIEW_CHIP_PART.FORWARD, isUnavailable: true }, VIEW_CHIP_CLICK.NOTHING],
    ['close while disconnected', { ...chip, part: VIEW_CHIP_PART.CLOSE, isConnected: false }, VIEW_CHIP_CLICK.REFUSE],
    ['back while disconnected', { ...chip, part: VIEW_CHIP_PART.BACK, isConnected: false }, VIEW_CHIP_CLICK.REFUSE],
    // Nowhere to go comes first: nothing is noted for a hidden arrow.
    ['forward with nowhere to go, disconnected',
        { part: VIEW_CHIP_PART.FORWARD, isUnavailable: true, isConnected: false }, VIEW_CHIP_CLICK.NOTHING],
];

for (const [what, click, action] of VIEW_CHIP_CASES) {
    test(`a click on the view chip, ${what}: ${action}`, () => {
        assert.equal(decideViewChipClick(click), action);
    });
}

// Every case: [what it is, the press, what it does].
const EMBED_ARROW_CASES = [
    ['in an open note', { isConnected: true, isHostLockedOrHidden: false }, ACT],
    ['in a locked or hidden note', { isConnected: true, isHostLockedOrHidden: true }, PASS],
    ['while disconnected', { isConnected: false, isHostLockedOrHidden: false }, PASS],
];

for (const [what, press, action] of EMBED_ARROW_CASES) {
    test(`a press on an embedded note's arrow, ${what}: ${action}`, () => {
        assert.equal(decideEmbedArrowPress(press), action);
    });
}

const script = { isEditing: false, isConnected: true, isRunning: false, isNoteLockedOrHidden: false };
// Every case: [what it is, the click, what it does].
const SHELL_CASES = [
    ['reading', script, ACT],
    ['already running', { ...script, isRunning: true }, NOTHING],
    ['in a locked or hidden note', { ...script, isNoteLockedOrHidden: true }, PASS],
    // A running script takes the click even there.
    ['already running in a locked note', { ...script, isRunning: true, isNoteLockedOrHidden: true }, NOTHING],
    ['while a note is edited', { ...script, isEditing: true }, PASS],
    ['while a note is edited, already running', { ...script, isEditing: true, isRunning: true }, PASS],
    ['while disconnected', { ...script, isConnected: false }, PASS],
    ['while disconnected, already running', { ...script, isConnected: false, isRunning: true }, PASS],
];

for (const [what, click, action] of SHELL_CASES) {
    test(`a click on a shell script, ${what}: ${action}`, () => {
        assert.equal(decideShellRunClick(click), action);
    });
}

test('a fact that is missing or unknown is refused', () => {
    assert.throws(() => decideGallerySwitchClick({ isEditing: undefined }), /isEditing must be a boolean/);
    assert.throws(() => decideViewChipClick({ ...chip, part: 'elsewhere' }), /Unknown view chip part/);
    assert.throws(() => decideViewChipClick({ ...chip, isConnected: null }), /isConnected must be a boolean/);
    assert.throws(() => decideEmbedArrowPress({ isConnected: true }), /isHostLockedOrHidden must be a boolean/);
    assert.throws(() => decideShellRunClick({ ...script, isRunning: 0 }), /isRunning must be a boolean/);
});
