import test from 'node:test';
import assert from 'node:assert/strict';

import { SETUP_CODE_FIELD_ID, SETUP_CODE_HEADER, setupCodeAsSent } from '../../app/static/js/modules/setup-code.js';

test('a typed setup code is sent as its letters and digits in capitals', () => {
    assert.equal(setupCodeAsSent('abcde-fghjk-mnpqr-stvwx'), 'ABCDEFGHJKMNPQRSTVWX');
    assert.equal(setupCodeAsSent('  AbCdE fGhJk\tMNPQR–STVWX\n'), 'ABCDEFGHJKMNPQRSTVWX');
});

test('nothing a header cannot carry is sent', () => {
    assert.equal(setupCodeAsSent('é字🙂\u0000'), '');
    assert.equal(setupCodeAsSent(''), '');
    assert.throws(() => setupCodeAsSent(null), /requires the typed text/);
});

test('the page and the server name the header and the field alike', () => {
    assert.equal(SETUP_CODE_HEADER, 'X-Metalist-Setup-Code');
    assert.equal(SETUP_CODE_FIELD_ID, 'login-setup-code');
});
