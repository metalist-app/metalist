// The one-time setup code a person's own server asks for with a vault's first password
// (app/security/setup_code.py; docs/ready-to-build/deployment-profiles.md §3 item 1). The server
// prints it where it starts and keeps it in the vault's folder; the page sends what was typed
// beside the new password.

export const SETUP_CODE_HEADER = 'X-Metalist-Setup-Code';
// The field is in the page only when the server asks for the code (index.html).
export const SETUP_CODE_FIELD_ID = 'login-setup-code';

const NOT_LETTER_OR_DIGIT = /[^A-Za-z0-9]/g;

/** A typed code as it is sent: its letters and digits, in capitals. The server compares it the
 * same way, so dashes, spaces and case never matter; and a header takes nothing else. */
export function setupCodeAsSent(typed) {
    if (typeof typed !== 'string') {
        throw new TypeError('setupCodeAsSent requires the typed text');
    }
    return typed.replace(NOT_LETTER_OR_DIGIT, '').toUpperCase();
}
