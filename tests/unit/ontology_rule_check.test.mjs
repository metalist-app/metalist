// A condition in Edit Tag Relationships is checked as it is typed (2026-12-13). The maintainer
// typed `@created >= 2017 @created <= 2018`, pressed Add rule and got the red "Something went
// wrong"; asked for: "disallow while I'm typing and give me feedback". The reason floats under
// the field, Add rule dims, and only a rule the server accepts leaves the dialog.
import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpRequestError, ServerInputRejectedError, rethrowUnexpectedError } from '../../app/static/js/modules/expected-errors.js';

const browserSessionValues = new Map();
globalThis.sessionStorage = {
    getItem(key) {
        return browserSessionValues.has(key) ? browserSessionValues.get(key) : null;
    },
    setItem(key, value) {
        browserSessionValues.set(key, String(value));
    },
};

const { OntologyModal } = await import('../../app/static/js/modules/modals/ontology-modal.js');
const { initializeSessionIdentity } = await import('../../app/static/js/modules/session-auth.js');
browserSessionValues.set('metalist_tab_id', 'test-tab');
initializeSessionIdentity();

const DATE_PROBLEM = 'Compare @created with a date (for example @created>=2026-01)';

// A condition dialog for the tag test123, with the server's answers held by the test: each
// asked rule waits until the test answers it.
function conditionDialog() {
    const modal = new OntologyModal();
    const input = { value: '' };
    const dialog = { modal, input, shown: [], closedWith: [], asked: [] };
    modal._dialogState = { mode: 'incoming', focusTag: 'test123' };
    modal._getDialogElements = () => ({ input });
    modal._showDialogRuleProblem = (problem, canSave) => { dialog.shown.push({ problem, canSave }); };
    modal._closeDialog = (text) => { dialog.closedWith.push(text); modal._dialogState = null; };
    modal._requestRuleProblem = (ruleText) => new Promise((resolve, reject) => {
        dialog.asked.push({ ruleText, resolve, reject });
    });
    dialog.type = (text) => {
        input.value = text;
        return modal._checkDialogRule();
    };
    dialog.lastShown = () => dialog.shown.at(-1);
    return dialog;
}

async function answer(request, problem) {
    request.resolve(problem);
    // The answer is applied in the request's own promise chain.
    await request.settled;
}

function typeAndHold(dialog, text) {
    const settled = dialog.type(text);
    const request = dialog.asked.at(-1);
    request.settled = settled;
    return request;
}

test('a refused condition shows why under the field, dims Add rule and stays open', async () => {
    const dialog = conditionDialog();
    const request = typeAndHold(dialog, '@created >= 2017 @created <= 2018');
    assert.equal(request.ruleText, '(@created >= 2017 @created <= 2018) => test123');
    await answer(request, DATE_PROBLEM);
    assert.deepEqual(dialog.lastShown(), { problem: DATE_PROBLEM, canSave: false });

    dialog.modal._submitDialog();
    assert.deepEqual(dialog.closedWith, []);
    assert.equal(dialog.asked.length, 1, 'a known refusal is not asked again');
});

test('an accepted condition clears the message, and Add rule saves it', async () => {
    const dialog = conditionDialog();
    await answer(typeAndHold(dialog, '@created >= 2017'), DATE_PROBLEM);
    await answer(typeAndHold(dialog, '@created>=2017 @created<=2018'), '');
    assert.deepEqual(dialog.lastShown(), { problem: '', canSave: true });

    dialog.modal._submitDialog();
    assert.deepEqual(dialog.closedWith, ['(@created>=2017 @created<=2018) => test123']);
});

test('nothing typed dims Add rule, says nothing and asks nothing', () => {
    const dialog = conditionDialog();
    dialog.type('   ');
    assert.deepEqual(dialog.lastShown(), { problem: '', canSave: false });
    dialog.modal._submitDialog();
    assert.deepEqual(dialog.asked, []);
    assert.deepEqual(dialog.closedWith, []);
});

test('what the dialog can see itself is said at once, without asking', () => {
    const dialog = conditionDialog();
    dialog.type('work OR');
    assert.deepEqual(dialog.lastShown(), { problem: 'OR needs a term after it', canSave: false });
    dialog.type('work => home');
    assert.deepEqual(dialog.lastShown(), { problem: 'Do not include operators; only enter the condition.', canSave: false });
    assert.deepEqual(dialog.asked, []);
});

test('Enter before the answer waits for it: an accepted rule then saves, a refused one stays', async () => {
    const accepted = conditionDialog();
    const first = typeAndHold(accepted, 'apartment @created>=2016');
    accepted.modal._submitDialog();
    assert.deepEqual(accepted.closedWith, [], 'nothing is saved before the server has answered');
    await answer(first, '');
    assert.deepEqual(accepted.closedWith, ['(apartment @created>=2016) => test123']);

    const refused = conditionDialog();
    const second = typeAndHold(refused, 'apartment @created>=soon');
    refused.modal._submitDialog();
    await answer(second, DATE_PROBLEM);
    assert.deepEqual(refused.closedWith, []);
    assert.deepEqual(refused.lastShown(), { problem: DATE_PROBLEM, canSave: false });
});

test('an answer for text typed over is dropped: the first answer held while more is typed', async () => {
    const dialog = conditionDialog();
    const stale = typeAndHold(dialog, '@created>=2017');
    const current = typeAndHold(dialog, '@created>=2017 @created<=');
    await answer(current, DATE_PROBLEM);
    await answer(stale, '');
    assert.deepEqual(dialog.lastShown(), { problem: DATE_PROBLEM, canSave: false });
    dialog.modal._submitDialog();
    assert.deepEqual(dialog.closedWith, []);
});

test('typing after Enter takes the Enter back', async () => {
    const dialog = conditionDialog();
    const first = typeAndHold(dialog, 'apartment');
    dialog.modal._submitDialog();
    const second = typeAndHold(dialog, 'apartment @created>=2016');
    await answer(first, '');
    await answer(second, '');
    assert.deepEqual(dialog.closedWith, [], 'the rule typed on is not saved by the earlier Enter');
    assert.deepEqual(dialog.lastShown(), { problem: '', canSave: true });
});

test('an answer arriving after the dialog closed changes nothing', async () => {
    const dialog = conditionDialog();
    const request = typeAndHold(dialog, 'apartment');
    dialog.modal._closeDialog(null);
    await answer(request, DATE_PROBLEM);
    assert.deepEqual(dialog.shown, []);
    assert.deepEqual(dialog.closedWith, [null]);
});

test('a check that cannot reach the server floats the failure and leaves the dialog as it was', async (t) => {
    const originalDocument = globalThis.document;
    globalThis.document = { getElementById: () => null };
    t.after(() => { globalThis.document = originalDocument; });
    const dialog = conditionDialog();
    const failures = [];
    dialog.modal._showRuleCheckFailure = (message) => { failures.push(message); };
    const request = typeAndHold(dialog, 'apartment');
    request.reject(new HttpRequestError('Request failed: 503 Service Unavailable'));
    await request.settled;
    assert.deepEqual(failures, ['Request failed: 503 Service Unavailable']);
    assert.deepEqual(dialog.shown, []);
    assert.deepEqual(dialog.closedWith, []);
});

function reply(status, body) {
    return {
        ok: status === 200,
        status,
        statusText: 'status text',
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => body,
    };
}

test('the check asks the server about the rule and returns its words', async (t) => {
    const sent = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        sent.push({ url, method: options.method, body: JSON.parse(options.body) });
        return reply(200, { problem: DATE_PROBLEM });
    });
    const modal = new OntologyModal();
    assert.equal(await modal._requestRuleProblem('(@created >= 2017) => test123'), DATE_PROBLEM);
    assert.equal(sent.length, 1);
    assert.match(sent[0].url, /\/ontology\/rules\/check$/);
    assert.deepEqual({ method: sent[0].method, body: sent[0].body }, { method: 'POST', body: { text: '(@created >= 2017) => test123' } });
});

test('a rule the server refuses on saving is rejected input, never an unexpected error', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => reply(400, {
        detail: `ontology_rules:new:1:2: ${DATE_PROBLEM}\n(@created >= 2017) => old\n ^`,
        inputRejected: true,
        problem: DATE_PROBLEM,
    }));
    const modal = new OntologyModal();
    modal.runBlockingCommand = async (_name, command) => command();
    await assert.rejects(modal._createRule('(@created >= 2017) => old'), (error) => {
        assert.ok(error instanceof ServerInputRejectedError);
        assert.equal(error.message, DATE_PROBLEM);
        // The editor's handlers let it through to the error dialog.
        rethrowUnexpectedError(error);
        return true;
    });
});

test('any other failed save stays an unexpected error', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => reply(500, { detail: 'Internal Server Error' }));
    const modal = new OntologyModal();
    modal.runBlockingCommand = async (_name, command) => command();
    await assert.rejects(modal._createRule('a => b'), (error) => {
        assert.equal(error.message, 'Internal Server Error');
        assert.equal(error instanceof HttpRequestError, false);
        assert.throws(() => rethrowUnexpectedError(error));
        return true;
    });
});
