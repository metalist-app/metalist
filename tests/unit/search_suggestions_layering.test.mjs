import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const MAIN_CSS_URL = new URL('../../app/static/css/main.css', import.meta.url);

function extractRuleZIndex(cssText, selector) {
    const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rulePattern = new RegExp(`${escapedSelector}\\s*\\{[^}]*z-index:\\s*(\\d+)`, 's');
    const match = cssText.match(rulePattern);
    assert.ok(match, `Missing z-index rule for ${selector}`);
    return Number(match[1]);
}

test('visible search suggestions raise sticky controls above the tabs overlay', async () => {
    const cssText = await readFile(MAIN_CSS_URL, 'utf8');
    const tabsZIndex = extractRuleZIndex(cssText, '#search-contexts-list');
    const openSuggestionsZIndex = extractRuleZIndex(
        cssText,
        '.controls:has(.search-suggestions:not([hidden]):not(:empty))',
    );

    assert.ok(openSuggestionsZIndex > tabsZIndex);
});
