import { ApplicationState } from './application-state.js';

// "Fit most sites' rules", the password generator's checkbox: on unless turned off, and remembered
// in the vault's settings (the maintainer, 2026-12-25). Insert Password and the Password Audit's
// Replace… follow it.
export const PASSWORD_SITE_RULES_PREFERENCE = 'pref.password_generator.fit_site_rules';
export const PASSWORDS_FIT_SITE_RULES_USUALLY = true;

const state = ApplicationState.createFields('password-site-rules', { isOn: PASSWORDS_FIT_SITE_RULES_USUALLY });

// The saved choice, each time the settings are applied (command-palette-controller.js).
export function receivePasswordSiteRules(isOn) {
    if (typeof isOn !== 'boolean') throw new TypeError('receivePasswordSiteRules requires a boolean');
    if (state.isOn !== isOn) state.isOn = isOn;
}

export function passwordsFitSiteRules() {
    return state.isOn;
}
