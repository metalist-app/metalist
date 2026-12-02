import assert from 'node:assert/strict';
import test from 'node:test';

// A Logseq graph's screen speaks about its pages (docs/design/logseq-import.md, open point 3:
// it read "How should your Markdown files come in?" and "A Markdown file's notes").
async function loadSteps(t) {
    // Its imports (the login) read the page's storage and set globals on it.
    const originalSessionStorage = globalThis.sessionStorage;
    globalThis.sessionStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
    const hadWindow = typeof globalThis.window !== 'undefined';
    if (!hadWindow) globalThis.window = {};
    t.after(() => {
        if (!hadWindow) delete globalThis.window;
        if (typeof originalSessionStorage === 'undefined') {
            delete globalThis.sessionStorage;
        } else {
            globalThis.sessionStorage = originalSessionStorage;
        }
    });
    return import('../../app/static/js/modules/wizard/import-wizard-steps.js');
}

function shownTextSteps(steps, choices) {
    return steps
        .filter((step) => ['markdown', 'text', 'graph'].includes(step.key) && step.applies(choices))
        .map((step) => [step.label, step.title]);
}

test('a Logseq graph is asked how its pages come in, on a page\'s sample', async (t) => {
    const { importSteps, importChoices } = await loadSteps(t);
    const steps = importSteps({ withSourceStep: true, withSummaryAndRun: true });
    const choices = { ...importChoices(), source: 'logseq' };

    assert.deepEqual(shownTextSteps(steps, choices), [['Pages', 'How should your pages come in?']]);

    const html = steps.find((step) => step.key === 'graph').render(choices);
    assert.match(html, /A page's notes, while you edit them/);
    assert.doesNotMatch(html, /Markdown file/);
    // Its blocks are the notes already: only how they are written is asked.
    assert.match(html, /Write as/);
    assert.doesNotMatch(html, /Split each file/);
});

test('an Obsidian vault is still asked about its Markdown files', async (t) => {
    const { importSteps, importChoices } = await loadSteps(t);
    const steps = importSteps({ withSourceStep: true, withSummaryAndRun: true });
    const choices = { ...importChoices(), source: 'obsidian' };

    assert.deepEqual(shownTextSteps(steps, choices), [['Markdown', 'How should your Markdown files come in?']]);

    const html = steps.find((step) => step.key === 'markdown').render(choices);
    assert.match(html, /A Markdown file's notes, while you edit them/);
    assert.match(html, /Split each file/);
});
