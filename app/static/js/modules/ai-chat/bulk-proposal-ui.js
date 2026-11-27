import { ApplicationState } from '../application-state.js';
import { rethrowUnexpectedError } from '../expected-errors.js';
import { AiApiError } from './ai-chat-api.js';
import { createBulkElapsedClock, formatBulkElapsed } from './bulk-elapsed-clock.js';
import {
    TAG_FOCUS_CHOICES,
    describeScopeQuestion,
    scopeAnswerValue,
} from './bulk-scope-question.js';
import { CommandGate } from '../mode-manager/services/command-gate-service.js';
import { buildSessionHeaders } from '../session-auth.js';
import { CONFIG } from '../config.js';
import { ModeContextInstance as ModeContext } from '../mode-manager/mode-context.js';
import { actionRefreshAndMaybeSelect } from '../mode-manager/actions/ui-actions.js';
import { MS_PER_SECOND } from '../time-units.js';

// A summary's progress is a percentage; tagging's counts tokens.
const FULL_PERCENT = 100;

const baseUrl = CONFIG.API.AI.CHAT.replace(/\/chat$/u, '/proposals');
const moduleState = ApplicationState.createFields('bulk-proposal-ui', {
    active: null,
    headlessCompletion: null,
    // The app held for a question that changes notes (holdAppForChangeQuestion).
    changeHold: null,
});

// Everything outside the chat is frozen: no click or key reaches it, and it shows as set aside.
// The server refuses every other change while an operation that changes notes runs or waits.
function freezeAppOutside(chatHost) {
    const frozen = [];
    document.body.classList.add('ai-tagging-locked');
    for (let branch = chatHost; branch.parentElement !== null; branch = branch.parentElement) {
        for (const sibling of branch.parentElement.children) {
            if (sibling === branch || sibling.inert) continue;
            sibling.inert = true;
            if (!sibling.closest('#ai-chat-panel')) sibling.classList.add('ai-tagging-locked-region');
            frozen.push(sibling);
        }
    }
    return frozen;
}

function unfreezeApp(frozen) {
    for (const sibling of frozen) {
        sibling.inert = false;
        sibling.classList.remove('ai-tagging-locked-region');
    }
    document.body.classList.remove('ai-tagging-locked');
}

/**
 * Holds the rest of the app while a question that changes notes waits for its answer and until
 * its operation has ended (releaseChangeQuestionHold): the server refuses every other change
 * from the question to the end of the operation, and a note folded meanwhile was a fatal 409
 * (found 2026-11-26). Frozen as during tag generation, with the command gate taken so that no
 * key starts a command either. Nothing more is held while tag generation already holds the app.
 */
export function holdAppForChangeQuestion(chatHost) {
    if (!(chatHost instanceof HTMLElement)) {
        throw new Error('Holding the app for a question needs the chat panel it shows in');
    }
    if (moduleState.changeHold !== null || moduleState.active !== null) return;
    let release;
    const waiting = new Promise((resolve) => { release = resolve; });
    const gate = CommandGate.runWhenFree('aiChat.changeQuestion', async () => waiting, { disableWatchdog: true });
    moduleState.changeHold = { frozen: freezeAppOutside(chatHost), release, gate };
}

/** Ends holdAppForChangeQuestion; nothing to do when the app is not held. */
export async function releaseChangeQuestionHold() {
    if (moduleState.changeHold === null) return;
    const { frozen, release, gate } = moduleState.changeHold;
    moduleState.changeHold = null;
    unfreezeApp(frozen);
    release();
    await gate;
}


export async function proposalRequest(path, payload, signal) {
    let response;
    try {
        response = await fetch(`${baseUrl}/${path}`, {
            method: 'POST', headers: buildSessionHeaders(true), body: JSON.stringify(payload), signal,
        });
    } catch (error) {
            rethrowUnexpectedError(error);
        if (error instanceof TypeError) throw new AiApiError('Could not reach the MetaList proposal service');
        throw error;
    }
    if (!response.ok) {
        const error = await response.json();
        throw new AiApiError(typeof error.detail === 'string' ? error.detail : 'Proposal operation failed');
    }
    return response;
}

function openProgress(abortController, chatHost, initialEvent) {
    const isSummary = initialEvent.operation === 'summary';
    // The operation always runs inside the chat, in the panel the chat opened for it: it is
    // the conversation's content (docs/ui/modals.md, "Errors and status").
    if (!(chatHost instanceof HTMLElement)) {
        throw new Error('A bulk operation needs the chat panel it runs in');
    }
    const dialog = document.createElement('section');
    dialog.className = isSummary ? 'ai-chat-summary-operation' : 'ai-chat-tag-operation';
    const operationLabel = isSummary ? 'Complete scope summary' : 'Tag proposals';
    dialog.setAttribute('aria-label', operationLabel);
    dialog.innerHTML = `<div class="modal-content"><h2>${operationLabel}</h2><progress data-progress hidden aria-label="${isSummary ? 'Summary' : 'Tagging'} progress"></progress><div class="bulk-status-row"><p data-status role="status"></p><p data-elapsed title="Processing time" hidden></p></div><div data-question></div><p data-error role="alert"></p><div class="form-actions"><button type="button" data-cancel class="cancel-btn">Cancel</button><span data-submit></span></div></div>`;
    dialog.firstElementChild.className = 'ai-chat-tag-controls';
    chatHost.append(dialog);
    // Keep the active chat controls usable while freezing the surrounding app. A summary
    // changes no note and freezes nothing.
    let inertSiblings = [];
    if (!isSummary) inertSiblings = freezeAppOutside(chatHost);
    const cancel = () => {
        if (!dialog.querySelector('[data-cancel]').disabled) abortController.abort();
    };
    dialog.querySelector('[data-cancel]').addEventListener('click', cancel);
    const clock = createBulkElapsedClock(() => performance.now());
    const timer = setInterval(() => {
        dialog.querySelector('[data-elapsed]').textContent = formatBulkElapsed(clock.seconds());
    }, MS_PER_SECOND);
    let release;
    const waiting = new Promise((resolve) => { release = resolve; });
    const gate = CommandGate.run('bulkProposals', async () => waiting, { disableWatchdog: true });
    moduleState.active = {
        dialog, timer, clock, completion: null, release, gate,
        inertSiblings, operation: isSummary ? 'summary' : 'tagging',
    };
}

function createTagFocusSelect(focusDefault) {
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Tags to suggest for this pass');
    for (const [value, label] of TAG_FOCUS_CHOICES) select.add(new Option(label, value));
    select.value = focusDefault;
    return select;
}

export function handleBulkEvent(event, abortController, chatHost) {
    if (event.type === 'bulk_preferences') {
        document.dispatchEvent(new CustomEvent('metalist:bulk-preferences', { detail: event.preferences }));
        return;
    }
    if (event.type === 'bulk_complete' && moduleState.active === null) {
        moduleState.headlessCompletion = { changed: event.changed };
        if (event.changed) ModeContext.bumpUndoContextEpoch('bulkProposals.success');
        return;
    }
    if (moduleState.active === null) openProgress(abortController, chatHost, event);
    const { dialog } = moduleState.active;
    if (event.type === 'bulk_complete') {
        moduleState.active.clock.pause();
        moduleState.active.completion = { changed: event.changed };
        if (event.changed) ModeContext.bumpUndoContextEpoch('bulkProposals.success');
        return;
    }
    dialog.querySelector('[data-status]').textContent = event.label;
    dialog.querySelector('[data-status]').hidden = false;
    if (event.type === 'bulk_progress') {
        const progressBar = dialog.querySelector('[data-progress]');
        progressBar.hidden = false;
        if ('percent' in event) {
            progressBar.max = FULL_PERCENT;
            progressBar.value = event.percent;
        } else if ('completed_tokens' in event) {
            progressBar.max = event.total_tokens;
            progressBar.value = event.completed_tokens;
        }
        let cancelButton = dialog.querySelector('[data-cancel]');
        // Rewire the scope-question Cancel once: streamed previews arrive many times
        // per second, and replacing the button each time would swallow Cancel clicks.
        if (cancelButton.dataset.answersQuestion === 'true') {
            const progressCancel = cancelButton.cloneNode(true);
            delete progressCancel.dataset.answersQuestion;
            cancelButton.replaceWith(progressCancel);
            progressCancel.addEventListener('click', () => abortController.abort());
            cancelButton = progressCancel;
        }
        cancelButton.textContent = 'Cancel';
        cancelButton.classList.remove('operation-close');
        const formActions = dialog.querySelector('.form-actions');
        if (formActions.firstElementChild !== cancelButton) formActions.prepend(cancelButton);
        moduleState.active.clock.resume();
        dialog.querySelector('[data-elapsed]').hidden = false;
        dialog.querySelector('[data-question]').replaceChildren();
        dialog.querySelector('[data-submit]').replaceChildren();
        dialog.querySelector('[data-cancel]').disabled = event.committing;
        return;
    }
    if (event.type !== 'bulk_question') throw new Error(`Unknown bulk event ${event.type}`);
    const question = describeScopeQuestion(event);
    moduleState.active.clock.pause();
    dialog.querySelector('[data-progress]').hidden = true;
    dialog.querySelector('[data-elapsed]').hidden = true;
    dialog.querySelector('[data-error]').textContent = '';
    const focusSelect = question.focusDefault === null
        ? null
        : createTagFocusSelect(question.focusDefault);
    const selectedFocus = () => (focusSelect === null ? null : focusSelect.value);
    const questionArea = dialog.querySelector('[data-question]');
    if (focusSelect === null) questionArea.replaceChildren();
    else questionArea.replaceChildren(focusSelect);
    const controls = [];
    const answer = async (value) => {
        for (const control of controls) control.disabled = true;
        // lint: allow-JS001 rationale="submit an external HTTP answer; rethrow internal failures"
        try {
            await proposalRequest('answer', {
                question_id: event.question_id,
                value,
            }, abortController.signal);
        // lint: allow-JS001 rationale="user cancellation and HTTP rejection are expected; internal errors propagate"
        } catch (error) {
            rethrowUnexpectedError(error);
            if (abortController.signal.aborted) return;
            if (!(error instanceof AiApiError)) throw error;
            dialog.querySelector('[data-error]').textContent = error.message;
            for (const control of controls) control.disabled = false;
        }
    };
    const processAll = document.createElement('button');
    processAll.type = 'button';
    processAll.textContent = question.allLabel;
    processAll.addEventListener('click', () => answer(
        scopeAnswerValue(event, 'all', selectedFocus()),
    ));
    const choiceButtons = [processAll];
    if (question.prefixLabel !== null) {
        const prefix = document.createElement('button');
        prefix.type = 'button';
        prefix.className = 'secondary-btn';
        prefix.textContent = question.prefixLabel;
        prefix.addEventListener('click', () => answer(
            scopeAnswerValue(event, 'prefix', selectedFocus()),
        ));
        choiceButtons.push(prefix);
    }
    const cancel = dialog.querySelector('[data-cancel]');
    const cleanCancel = cancel.cloneNode(true);
    cancel.replaceWith(cleanCancel);
    cleanCancel.textContent = 'Cancel';
    cleanCancel.removeAttribute('aria-label');
    cleanCancel.removeAttribute('title');
    cleanCancel.classList.remove('operation-close');
    cleanCancel.classList.add('summary-cancel-btn');
    // This button answers the question; progress rewires it to abort instead.
    cleanCancel.dataset.answersQuestion = 'true';
    cleanCancel.addEventListener('click', () => answer('cancel'));
    controls.push(...choiceButtons, cleanCancel);
    if (focusSelect !== null) controls.push(focusSelect);
    dialog.querySelector('[data-submit]').replaceChildren(...choiceButtons);
    dialog.querySelector('.form-actions').append(cleanCancel);
    if (focusSelect === null) processAll.focus();
    else focusSelect.focus();
}

async function refreshAfterBulkProposalChange() {
    await actionRefreshAndMaybeSelect({
        resetViewCacheBeforeFetch: true,
        context: 'bulkProposals.success',
    });
}

/**
 * A summary's panel has nothing left to show once the operation completes, so it
 * closes before the answer streams rather than vanishing above it.
 */
export function bulkProgressEndsAtCompletion() {
    if (moduleState.active === null || moduleState.active.completion === null) return false;
    return moduleState.active.operation === 'summary';
}

export async function closeBulkProgress() {
    // The operation a question belonged to has ended: the app it held is given back first, so
    // the refresh below can run.
    await releaseChangeQuestionHold();
    if (moduleState.active === null) {
        if (moduleState.headlessCompletion === null) return;
        const completion = moduleState.headlessCompletion;
        moduleState.headlessCompletion = null;
        if (completion.changed) await refreshAfterBulkProposalChange();
        return;
    }
    const { dialog, timer, completion, release, gate, inertSiblings } = moduleState.active;
    clearInterval(timer);
    dialog.remove();
    unfreezeApp(inertSiblings);
    moduleState.active = null;
    release();
    await gate;
    if (completion !== null && completion.changed) await refreshAfterBulkProposalChange();
}

export async function runMenuProposalOperation(payload) {
    const result = await CommandGate.run('bulkProposals.manage', async () => {
        const response = await proposalRequest('manage', payload);
        const result = await response.json();
        if (result.changed) {
            ModeContext.bumpUndoContextEpoch('bulkProposals.success');
            await refreshAfterBulkProposalChange();
        }
        return result;
    });
    if (result === null) {
        throw new Error('Proposal management was blocked by another command');
    }
    return result;
}
