import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const TEMPLATE_URL = new URL('../../app/templates/index.html', import.meta.url);
const CSS_URL = new URL('../../app/static/css/main.css', import.meta.url);

test('a reference page shows in the search bar: ⏮ back to the search, ◀ back, ▶ forward (what each does: reference_click_handlers.test.mjs)', async () => {
    const [template, css] = await Promise.all([
        readFile(TEMPLATE_URL, 'utf8'),
        readFile(CSS_URL, 'utf8'),
    ]);

    const row = template.slice(
        template.indexOf('class="search-input-row"'),
        template.indexOf('id="search-validation-message"'),
    );
    assert.match(row, /id="reference-source-indicator" class="reference-view-chip"/);
    // A reference page in the bar (reference-cards.md): ⏮ back to the search, ◀ back, ▶ forward.
    assert.match(row, /id="reference-view-chip-back"[^>]*title="Back"/);
    assert.match(row, /id="reference-view-chip-forward"[^>]*title="Forward"/);
    assert.match(row, /id="reference-source-indicator-clear"[^>]*title="Back to your search"/);
    // The chip's magnifier, which brought the search box back over a reference view, is gone:
    // a page has nothing to type (reference-cards.md §2 rule 8).
    assert.doesNotMatch(row, /reference-view-new-search/);
    assert.doesNotMatch(row, /reference-view-chip-icon/);
    assert.match(css, /\.controls \.reference-view-chip\.is-shown/);
});
