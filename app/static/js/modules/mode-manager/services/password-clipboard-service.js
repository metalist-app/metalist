import { ApplicationState } from '../../application-state.js';

// The password copied last from the password generator (random-password-modal.js), so pasting it
// is known as pasting a password: it is never drawn as text (password-insert-service.js). Kept
// until the next one is copied or the page is loaded again: a clipboard history can offer it
// again after something else was pasted.
const moduleState = ApplicationState.createFields('password-clipboard-service', {
    rememberedGeneratedPassword: null,
});

export function rememberGeneratedPasswordCopy(passwordText) {
    if (typeof passwordText !== 'string' || passwordText.length === 0) {
        throw new Error('rememberGeneratedPasswordCopy requires non-empty passwordText');
    }
    // Copying the same generated password again confirms the existing clipboard contents.
    if (moduleState.rememberedGeneratedPassword !== passwordText) {
        moduleState.rememberedGeneratedPassword = passwordText;
    }
}

export function isGeneratedPasswordCopy(clipboardPlainText) {
    if (typeof clipboardPlainText !== 'string') {
        throw new Error('isGeneratedPasswordCopy requires clipboardPlainText string');
    }
    return moduleState.rememberedGeneratedPassword !== null
        && clipboardPlainText === moduleState.rememberedGeneratedPassword;
}
