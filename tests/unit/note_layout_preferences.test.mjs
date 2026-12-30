import assert from 'node:assert/strict';
import test from 'node:test';

import {
    DEFAULT_NOTE_LAYOUT_SETTINGS,
    NOTE_LAYOUT_OPTIONS,
    NOTE_LAYOUT_PREFERENCE_KEYS,
    applyNoteLayoutSettings,
    noteLayoutSettingsFromPreferences,
    validateNoteLayoutSettings,
} from '../../app/static/js/modules/command-palette/note-layout-preferences.js';


test('note layout defaults preserve the existing indentation and spacing while enlarging roots', () => {
    assert.deepEqual(DEFAULT_NOTE_LAYOUT_SETTINGS, {
        topLevelNoteSize: 'larger',
        childIndentation: 'standard',
        verticalSpacing: 'comfortable',
        noteCorners: 'round',
    });
});


test('corner presets use clear labels', () => {
    assert.deepEqual(
        NOTE_LAYOUT_OPTIONS.noteCorners.map((option) => [option.value, option.label]),
        [['subtle', 'Subtle'], ['rounded', 'Rounded'], ['round', 'Round']],
    );
});


// The tag column in the list, which Tag style styled, was removed 2026-12-05.
test('the layout has no tag style any more', () => {
    assert.equal(Object.hasOwn(NOTE_LAYOUT_OPTIONS, 'tagStyle'), false);
    assert.equal(Object.hasOwn(DEFAULT_NOTE_LAYOUT_SETTINGS, 'tagStyle'), false);
});


test('top-level size presets use clear progressive labels', () => {
    assert.deepEqual(
        NOTE_LAYOUT_OPTIONS.topLevelNoteSize.map((option) => option.label),
        ['Same as children', 'Larger', 'Even larger'],
    );
});


test('validateNoteLayoutSettings rejects unknown preset values', () => {
    assert.throws(
        () => validateNoteLayoutSettings({
            topLevelNoteSize: 'huge',
            childIndentation: 'standard',
            verticalSpacing: 'comfortable',
        }),
        /topLevelNoteSize/,
    );
});


test('applyNoteLayoutSettings exposes every preset to CSS', () => {
    const attributes = new Map();
    const body = {
        setAttribute: (name, value) => attributes.set(name, value),
    };
    const settings = {
        topLevelNoteSize: 'largest',
        childIndentation: 'wide',
        verticalSpacing: 'spacious',
        noteCorners: 'subtle',
    };

    applyNoteLayoutSettings(body, settings);

    assert.equal(attributes.get('data-top-level-note-size'), 'largest');
    assert.equal(attributes.get('data-child-indentation'), 'wide');
    assert.equal(attributes.get('data-note-vertical-spacing'), 'spacious');
    assert.equal(attributes.get('data-note-corners'), 'subtle');
});


// The saved preferences as the server sends them: text values by key, a setting never changed absent.
test('the layout read from saved preferences takes each saved setting and the default for the rest', () => {
    assert.deepEqual(noteLayoutSettingsFromPreferences({}), DEFAULT_NOTE_LAYOUT_SETTINGS);
    assert.deepEqual(
        noteLayoutSettingsFromPreferences({
            [NOTE_LAYOUT_PREFERENCE_KEYS.topLevelNoteSize]: 'same',
            [NOTE_LAYOUT_PREFERENCE_KEYS.noteCorners]: 'subtle',
            'pref.theme': 'dark',
        }),
        {topLevelNoteSize: 'same', childIndentation: 'standard', verticalSpacing: 'comfortable', noteCorners: 'subtle'},
    );
});


test('the layout read from saved preferences refuses a value no setting has, and anything but a record', () => {
    assert.throws(
        () => noteLayoutSettingsFromPreferences({[NOTE_LAYOUT_PREFERENCE_KEYS.verticalSpacing]: 'huge'}),
        /verticalSpacing/,
    );
    assert.throws(() => noteLayoutSettingsFromPreferences(null), /preferences/);
    assert.throws(() => noteLayoutSettingsFromPreferences(['same']), /preferences/);
});
