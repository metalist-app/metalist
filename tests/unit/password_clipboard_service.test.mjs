import assert from 'node:assert/strict';
import test from 'node:test';

import {
    isGeneratedPasswordCopy,
    rememberGeneratedPasswordCopy,
} from '../../app/static/js/modules/mode-manager/services/password-clipboard-service.js';

test('nothing is a generated password before one is copied', () => {
    assert.equal(isGeneratedPasswordCopy('A8$Zr19!'), false);
    assert.equal(isGeneratedPasswordCopy(''), false);
});

test('the password copied last from the generator is one, wherever it is pasted', () => {
    rememberGeneratedPasswordCopy('A8$Zr19!');
    rememberGeneratedPasswordCopy('A8$Zr19!');
    assert.equal(isGeneratedPasswordCopy('A8$Zr19!'), true);
    assert.equal(isGeneratedPasswordCopy('A8$Zr19! '), false);
    assert.equal(isGeneratedPasswordCopy(''), false);
});

test('pasting something else does not make it an ordinary text (a clipboard history offers it again)', () => {
    rememberGeneratedPasswordCopy('A8$Zr19!');
    assert.equal(isGeneratedPasswordCopy('my.name@example.com'), false);
    assert.equal(isGeneratedPasswordCopy('A8$Zr19!'), true);
});

test('a newer password takes the place of the one before', () => {
    rememberGeneratedPasswordCopy('first-one');
    rememberGeneratedPasswordCopy('second-one');
    assert.equal(isGeneratedPasswordCopy('second-one'), true);
    assert.equal(isGeneratedPasswordCopy('first-one'), false);
});
