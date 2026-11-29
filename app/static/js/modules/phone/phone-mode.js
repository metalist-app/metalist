import { ApplicationState } from '../application-state.js';
import { CommandPalette } from '../command-palette/command-palette-controller.js';
import { escapeHtml } from '../html-escape.js';
import { ModeContextInstance as ModeContext } from '../mode-manager/mode-context.js';
import { CommandGate } from '../mode-manager/services/command-gate-service.js';
import { createNoteAtTop } from '../mode-manager/actions/note-actions.js';
import { actionExitSearchMode } from '../mode-manager/actions/search-actions.js';
import {
    ROOT_SORT_MODES,
    baseRootSortMode,
    isRootSortModeReversed,
    rootSortModeWithDirection,
} from '../mode-manager/services/root-sort-service.js';
import { DATE_RANGE_KINDS, DATE_RANGE_PRESETS } from '../mode-manager/services/date-range-kinds.js';
import {
    FILE_FILTER_CHOICES, FILE_FILTER_KINDS, LINK_FILTER_CHOICES, fileFilterMenuLabel, isLinkFilterKind,
} from '../mode-manager/services/file-filter-kinds.js';
import { NO_TERM, termBoundsAt } from './phone-search-terms.js';
import { hideSearchContextsOverlay } from '../mode-manager/services/search-contexts-overlay-service.js';
import { PHONE_MEDIA_QUERY } from '../phone-screen.js';
import { declarePhoneLayout } from '../session-auth.js';
import { phoneNoteMenuRows, runNoteMenuAction } from '../mode-manager/events/context-menu-events.js';

// The phone (docs/ui/phone.md; docs/ready-to-build/phone-same-app.md): on a phone the body gets
// .phone-layout and the page is the desktop app on a smaller screen. A tap edits a note as a click
// does on the desktop; ☰ acts on the note being edited, with the desktop menu's own actions.

const PHONE_CLASS = 'phone-layout';
const SHEET_MODAL = 'phoneSheet';

const SORT_ROWS = [[ROOT_SORT_MODES.NORMAL, 'Normal'], [ROOT_SORT_MODES.CREATED, 'Created']];
const MORE_SORT_ROWS = [
    [ROOT_SORT_MODES.UPDATED, 'Updated'],
    [ROOT_SORT_MODES.ALPHABETICAL, 'A–Z'],
    [ROOT_SORT_MODES.CONTENT_VOLUME, 'Length'],
];
const FILE_SIZE_SORT_ROW = [ROOT_SORT_MODES.FILE_SIZE, 'File size'];

// Under the date and file menus: what each current choice is called.
const DATE_VALUE_LABELS = new Map([
    [DATE_RANGE_KINDS.NONE, 'All Dates'],
    [DATE_RANGE_KINDS.CUSTOM, 'Custom'],
    ...DATE_RANGE_PRESETS,
]);

function valueLabel(labels, value) {
    if (!labels.has(value)) {
        throw new Error(`No label for menu value ${value}`);
    }
    return labels.get(value);
}

const phoneState = ApplicationState.createFields('phone-mode', {
    isInstalled: false,
});

function isPhone() {
    return document.body.classList.contains(PHONE_CLASS);
}

function requireElement(id) {
    const element = document.getElementById(id);
    if (!(element instanceof HTMLElement)) {
        throw new Error(`Phone layout element missing: ${id}`);
    }
    return element;
}

// --- Searching -------------------------------------------------------------------------

// A tap on a tag, in the search bar or a note's tag bar, selects the whole tag: delete removes it,
// typing replaces it (phone-same-app.md §4). After the click, so the tap has placed the caret.
function selectTappedTerm(event) {
    if (!isPhone() || !(event.target instanceof HTMLInputElement)) {
        return;
    }
    const field = event.target;
    if (!field.matches('#search-input, .note-tag-bar-input') || field.selectionStart !== field.selectionEnd) {
        return;
    }
    const bounds = termBoundsAt(field.value, field.selectionStart);
    if (bounds === NO_TERM) {
        return;
    }
    field.setSelectionRange(bounds.start, bounds.end);
}

// The search-contexts list opens with a tap on its icon, as the desktop's hover does (a tap sends
// the same pointer events); a tap anywhere else closes it.
function closeSearchContextsOnTapElsewhere(event) {
    if (!isPhone() || !(event.target instanceof Element)) {
        return;
    }
    if (event.target.closest('#tab-hover-zone, #search-contexts-list') !== null) {
        return;
    }
    hideSearchContextsOverlay();
}

// --- Tapping notes ---------------------------------------------------------------------

// No long-press menu on the phone: ☰ is the menu (phone-same-app.md §2).
function onContextMenu(event) {
    if (!isPhone()) {
        return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
}

// --- The menu sheet --------------------------------------------------------------------

function choiceHtml(choice, label, isCurrent) {
    return `<button type="button" class="phone-sheet-row" data-phone-choice="${escapeHtml(choice)}">`
        + `<span>${escapeHtml(label)}</span>${isCurrent ? '<span class="phone-sheet-check" aria-label="current">✓</span>' : ''}</button>`;
}

function disclosureHtml(group, label, value) {
    return `<button type="button" class="phone-sheet-row phone-sheet-disclosure" data-phone-group="${escapeHtml(group)}">`
        + `<span>${escapeHtml(label)}</span><span class="phone-sheet-value">${escapeHtml(value)} ›</span></button>`;
}

// The note being edited: the desktop note menu's actions that the phone keeps (context-menu-events.js).
function noteActionsHtml() {
    if (!ModeContext.isEditing) return '';
    const rows = phoneNoteMenuRows(ModeContext.currentNoteId).map(({ action, label }) =>
        `<button type="button" class="phone-sheet-row" data-phone-note-action="${escapeHtml(action)}"><span>${escapeHtml(label)}</span></button>`);
    return `<div class="phone-sheet-note-actions">${rows.join('')}</div>`;
}

function sheetHtml() {
    const sortMode = CommandPalette.getSortMode();
    const currentSort = baseRootSortMode(sortMode);
    const isReversed = isRootSortModeReversed(sortMode);
    const dateKind = CommandPalette.getDateRangeKind();
    const fileKind = CommandPalette.getFileFilterKind();
    const hasFiles = fileKind !== FILE_FILTER_KINDS.NONE && !isLinkFilterKind(fileKind);
    const moreRows = hasFiles ? [...MORE_SORT_ROWS, FILE_SIZE_SORT_ROW] : MORE_SORT_ROWS;
    const moreLabels = moreRows.map(([, label]) => label).join(' · ');
    return `
        <div class="phone-sheet-handle" aria-hidden="true"></div>
        ${noteActionsHtml()}
        <p class="phone-sheet-heading">Sort order</p>
        ${SORT_ROWS.map(([mode, label]) => choiceHtml(`sort:${mode}`, label, mode === currentSort)).join('')}
        ${disclosureHtml('sort-more', moreLabels, '')}
        <div class="phone-sheet-group" data-phone-group-items="sort-more" hidden>
            ${moreRows.map(([mode, label]) => choiceHtml(`sort:${mode}`, label, mode === currentSort)).join('')}
        </div>
        ${choiceHtml('sort:reverse', 'Reverse', isReversed)}
        ${disclosureHtml('date', 'Date Range', valueLabel(DATE_VALUE_LABELS, dateKind))}
        <div class="phone-sheet-group" data-phone-group-items="date" hidden>
            ${choiceHtml(`date:${DATE_RANGE_KINDS.NONE}`, 'Any Date', dateKind === DATE_RANGE_KINDS.NONE)}
            ${DATE_RANGE_PRESETS.map(([kind, label]) => choiceHtml(`date:${kind}`, label, kind === dateKind)).join('')}
        </div>
        ${disclosureHtml('files', 'Notes with Files', (fileKind === FILE_FILTER_KINDS.NONE ? 'All Notes' : fileFilterMenuLabel(fileKind)))}
        <div class="phone-sheet-group" data-phone-group-items="files" hidden>
            ${choiceHtml(`files:${FILE_FILTER_KINDS.NONE}`, 'All Notes', fileKind === FILE_FILTER_KINDS.NONE)}
            ${FILE_FILTER_CHOICES.map(([kind, label]) => choiceHtml(`files:${kind}`, label, kind === fileKind)).join('')}
            ${LINK_FILTER_CHOICES.map(([kind, label]) => choiceHtml(`files:${kind}`, label, kind === fileKind)).join('')}
        </div>
        ${choiceHtml('untagged', 'Untagged Notes', CommandPalette.getIsUntaggedView())}
        <div class="phone-sheet-buttons">
            <button type="button" class="secondary-btn" data-phone-choice="lock">Lock</button>
            <button type="button" class="secondary-btn" data-phone-choice="sign-out">Sign Out</button>
        </div>`;
}

function openSheet() {
    const sheet = requireElement('phone-sheet');
    sheet.innerHTML = sheetHtml();
    sheet.hidden = false;
    requireElement('phone-sheet-backdrop').hidden = false;
    ModeContext.pushModal(SHEET_MODAL);
}

function closeSheet() {
    requireElement('phone-sheet').hidden = true;
    requireElement('phone-sheet-backdrop').hidden = true;
    ModeContext.removeModal(SHEET_MODAL);
}

function applyChoice(choice) {
    const sortMode = CommandPalette.getSortMode();
    const [kind, value] = choice.split(':');
    if (kind === 'sort' && value === 'reverse') {
        return () => CommandPalette.setSortMode(rootSortModeWithDirection(baseRootSortMode(sortMode), !isRootSortModeReversed(sortMode)));
    }
    if (kind === 'sort') {
        return () => CommandPalette.setSortMode(rootSortModeWithDirection(value, isRootSortModeReversed(sortMode)));
    }
    if (kind === 'date') {
        return () => CommandPalette.setDateRangePreset(value);
    }
    if (kind === 'files') {
        return () => CommandPalette.setFileFilter(value);
    }
    if (kind === 'untagged') {
        return () => CommandPalette.setIsUntaggedView(!CommandPalette.getIsUntaggedView());
    }
    // Lock signs out every device (locking a vault with a password); Sign Out this one (multi-view
    // editing, 2026-11-14). Each vault has its own address, so the vault stays picked.
    if (kind === 'lock') {
        return () => CommandPalette.logOutNow({ everyDevice: true });
    }
    if (kind === 'sign-out') {
        return () => CommandPalette.logOutNow({ everyDevice: false });
    }
    throw new Error(`Unknown phone menu choice: ${choice}`);
}

function onSheetTap(event) {
    const noteAction = event.target.closest('[data-phone-note-action]');
    if (noteAction !== null) {
        const noteId = ModeContext.currentNoteId;
        closeSheet();
        runNoteMenuAction(noteAction.dataset.phoneNoteAction, noteId);
        return;
    }
    const group = event.target.closest('[data-phone-group]');
    if (group !== null) {
        const items = requireElement('phone-sheet').querySelector(`[data-phone-group-items="${group.dataset.phoneGroup}"]`);
        items.hidden = !items.hidden;
        return;
    }
    const choiceButton = event.target.closest('[data-phone-choice]');
    if (choiceButton === null) {
        return;
    }
    const choice = choiceButton.dataset.phoneChoice;
    const run = applyChoice(choice);
    closeSheet();
    // Logging out runs its own command (one at a time): inside another it would be dropped.
    if (choice === 'lock' || choice === 'sign-out') {
        void run();
        return;
    }
    void CommandGate.run('phone.menu_choice', async () => {
        await run();
    });
}

// --- Adding a note ---------------------------------------------------------------------

// ＋ does what Enter does on the desktop with no note edited (phone-same-app.md §3): a blank
// note at the top, in edit mode, with the current search's tags. From a note being edited too: it
// is saved first. Refused while disconnected, as the desktop's + is.
function addNote() {
    if (!ModeContext.isConnected) {
        return;
    }
    if (ModeContext.isSearching) {
        actionExitSearchMode();
    }
    void CommandGate.run('phone.add_note', async () => {
        await createNoteAtTop();
    });
}

// --- Setup -----------------------------------------------------------------------------

function installPhoneElements() {
    document.body.insertAdjacentHTML('beforeend', `
        <nav id="phone-bar" class="phone-bar" aria-label="Phone">
            <button type="button" id="phone-menu-button" class="phone-bar-button" aria-label="Menu">☰</button>
            <button type="button" id="phone-add-button" class="phone-bar-capture" aria-label="Add Note">+</button>
        </nav>
        <div id="phone-sheet-backdrop" class="phone-sheet-backdrop" hidden></div>
        <div id="phone-sheet" class="phone-sheet" role="menu" aria-label="View" hidden></div>`);
    requireElement('phone-menu-button').addEventListener('click', openSheet);
    requireElement('phone-add-button').addEventListener('click', addNote);
    requireElement('phone-sheet-backdrop').addEventListener('click', closeSheet);
    requireElement('phone-sheet').addEventListener('click', onSheetTap);

    window.addEventListener('contextmenu', onContextMenu, { capture: true });
    document.addEventListener('click', selectTappedTerm);
    document.addEventListener('pointerdown', closeSearchContextsOnTapElsewhere, { capture: true });
    phoneState.isInstalled = true;
}

function applyPhoneLayout(isPhoneWidth) {
    if (document.body.classList.contains(PHONE_CLASS) !== isPhoneWidth) {
        document.body.classList.toggle(PHONE_CLASS, isPhoneWidth);
    }
    declarePhoneLayout(isPhoneWidth);
}

// Started by both ways the workspace starts: opening the page logged in (main.js) and
// logging in (auth.js).
export const PhoneMode = {
    init() {
        const media = window.matchMedia(PHONE_MEDIA_QUERY);
        if (!phoneState.isInstalled) {
            installPhoneElements();
        }
        applyPhoneLayout(media.matches);
        media.addEventListener('change', (event) => applyPhoneLayout(event.matches));
    },
};
