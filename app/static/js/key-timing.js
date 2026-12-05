import { ApplicationState } from './modules/application-state.js';
import { loadArgon2id, fetchKeySettings } from './modules/vault-key.js';
import { reportText } from './modules/key-timing-report.js';

// The key timing page (docs/future-plans/browser-derives-vault-key.md §5): opened on a phone, it
// derives a vault key TIMING_RUNS times at the settings a new password gets on this server, with
// the same Argon2id a hosted sign-in uses, and shows how long each took. Nothing is sent and
// nothing of the vault is read: the password and salt are random, made here.

const TIMING_RUNS = 5;
const RANDOM_PASSWORD_BYTES = 16;
const RANDOM_SALT_BYTES = 16;
const KEY_SETTINGS_URL = '/api2/auth/key-settings';
const COPIED_SHOWN_MS = 1500;
// A byte as two lowercase hexadecimal digits.
const HEX_RADIX = 16;
const HEX_DIGITS_PER_BYTE = 2;

const versionText = document.getElementById('key-timing-version').textContent;
const settingsElement = document.getElementById('key-timing-settings');
const reportElement = document.getElementById('key-timing-report');
const runButton = document.getElementById('key-timing-run');
const copyButton = document.getElementById('key-timing-copy');

const state = ApplicationState.createFields('key-timing', { costs: null, runs: [], failure: '', isRunning: false });

function show() {
    if (state.costs === null) {
        return;
    }
    reportElement.textContent = reportText({
        version: versionText, costs: state.costs, runs: state.runs, failure: state.failure, device: navigator.userAgent,
    });
    runButton.disabled = state.isRunning;
    runButton.textContent = state.isRunning ? `Running ${state.runs.length + 1} of ${TIMING_RUNS}…` : 'Run Again';
    copyButton.disabled = state.isRunning;
}

function randomHex(byteCount) {
    return [...crypto.getRandomValues(new Uint8Array(byteCount))].map((byte) => byte.toString(HEX_RADIX).padStart(HEX_DIGITS_PER_BYTE, '0')).join('');
}

// Lets the page draw the run's progress before the next derivation holds the main thread.
function nextFrame() {
    return new Promise((resolve) => { requestAnimationFrame(() => resolve()); });
}

// Owned state takes a write only when it changes something, compared by value (an empty list
// over an empty one changes nothing).
function setState(changes) {
    for (const [name, value] of Object.entries(changes)) {
        if (JSON.stringify(state[name]) !== JSON.stringify(value)) {
            state[name] = value;
        }
    }
}

async function run() {
    setState({ runs: [], failure: '', isRunning: true });
    show();
    const argon2id = await loadArgon2id();
    for (let index = 0; index < TIMING_RUNS; index += 1) {
        await nextFrame();
        const salt = crypto.getRandomValues(new Uint8Array(RANDOM_SALT_BYTES));
        const started = performance.now();
        await argon2id(randomHex(RANDOM_PASSWORD_BYTES), salt, state.costs);
        setState({ runs: [...state.runs, performance.now() - started] });
        show();
    }
    setState({ isRunning: false });
    show();
}

// A phone that can't hold the memory fails a run: that is a result too, so it shows in the
// report (and still reaches the console) instead of leaving the page saying "Running".
window.addEventListener('unhandledrejection', (event) => {
    setState({ failure: event.reason instanceof Error ? event.reason.message : String(event.reason), isRunning: false });
    show();
});

runButton.addEventListener('click', () => { void run(); });

if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    copyButton.addEventListener('click', async () => {
        await navigator.clipboard.writeText(reportElement.textContent);
        copyButton.textContent = 'Copied';
        setTimeout(() => { copyButton.textContent = 'Copy Result'; }, COPIED_SHOWN_MS);
    });
} else {
    // Over plain HTTP a phone gives no clipboard: the report stays selectable instead.
    copyButton.hidden = true;
}

const settings = await fetchKeySettings(KEY_SETTINGS_URL);
const { timeCost, memoryCostKib, parallelism } = settings.newPassword;
setState({ costs: { timeCost, memoryCostKib, parallelism } });
settingsElement.hidden = true;
void run();
