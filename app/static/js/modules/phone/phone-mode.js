import { ApplicationState } from '../application-state.js';
import { CommandPalette } from '../command-palette/command-palette-controller.js';
import { escapeHtml } from '../html-escape.js';
import { ModeContextInstance as ModeContext } from '../mode-manager/mode-context.js';
import { CommandGate } from '../mode-manager/services/command-gate-service.js';
import { createNoteAtTop } from '../mode-manager/actions/note-actions.js';
import { NotesAPI } from '../api-client.js';
import { AiChatPanel } from '../ai-chat/ai-chat-panel-controller.js';
import { contextMenuIconMarkup, showContextMenu } from '../context-menu/context-menu-service.js';
import { actionChangeNotes, NO_CREDIT, NO_NOTE_SAVED, nothingMore } from '../mode-manager/actions/change-actions.js';
import { searchQueryForNewNotes } from '../mode-manager/services/reference-page-edit-guard.js';
import { actionDeselectNote } from '../mode-manager/actions/selection-actions.js';
import { actionRedo, actionUndo } from '../mode-manager/actions/history-actions.js';
import { setFoldersTreeShown } from '../mode-manager/events/keyboard-events.js';
import { isVirtualFoldersShown } from '../mode-manager/services/virtual-folders-service.js';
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
import { VAULT_ACCESS_CHANGED_EVENT, isVaultReadOnly } from '../deployment-profile.js';
import { NO_GROUP, phoneNoteMenuRows, runNoteMenuAction } from '../mode-manager/events/context-menu-events.js';

// The phone (docs/ui/phone.md; docs/design/phone-same-app.md): on a phone the body gets
// .phone-layout and the page is the desktop app on a smaller screen. A tap edits a note as a click
// does on the desktop; ☰ acts on the note being edited, with the desktop menu's own actions.

const PHONE_CLASS = 'phone-layout';
const SHEET_MODAL = 'phoneSheet';

// Each with the icon the desktop's Sort by menu gives it (context-menu-registry.js).
const SORT_ROWS = [[ROOT_SORT_MODES.NORMAL, 'Normal', 'manual_order'], [ROOT_SORT_MODES.CREATED, 'Created', 'calendar']];
const MORE_SORT_ROWS = [
    [ROOT_SORT_MODES.UPDATED, 'Updated', 'clock'],
    [ROOT_SORT_MODES.ALPHABETICAL, 'A–Z', 'alphabetical'],
    [ROOT_SORT_MODES.CONTENT_VOLUME, 'Length', 'volume'],
];
const FILE_SIZE_SORT_ROW = [ROOT_SORT_MODES.FILE_SIZE, 'File size', 'attachment'];
// A row with no icon of its own (a date range, a kind of file) keeps the icon's room, so the
// words line up.
const NO_ICON = '';

// The icon before a row's words (the desktop menu's drawing), or its empty room.
function iconHtml(icon) {
    if (icon === NO_ICON) return '<span class="phone-sheet-icon" aria-hidden="true"></span>';
    return contextMenuIconMarkup(icon, 'phone-sheet-icon');
}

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
    // The screen shown; the phone always opens on the notes (§5a).
    screen: 'notes',
    // Where a swipe began, or none.
    swipeStart: null,
    // Where a touch in something that scrolls sideways began, or none (onEdgeSwipeMove).
    edgeSwipeStart: null,
    // Where and when one finger touched the notes, while it may still be a tap; or none.
    tapStart: null,
});

function isPhone() {
    return document.body.classList.contains(PHONE_CLASS);
}

// --- A tap on a note opens it --------------------------------------------------------------

// iOS Safari sometimes takes a tap as a hover: it sends the touch, then no mouse press and no
// click, and only a second tap clicks (2026-12-04, the iPhone: about half the taps on a note did
// nothing, a double tap always worked). So a tap on a note is MetaList's from the touch itself:
// one finger, lifted where it touched, soon, the page not scrolled meanwhile. Its touchend keeps
// the browser's own mouse events and sends the same press, release and click to the same spot,
// inside the tap, so the keyboard may come (holdKeyboardForTappedNote). Not for the note being
// edited (the browser places the caret), nor for what opens nothing (a link, a button, a fold
// arrow), nor with a dialog open.
const TAP_SLOP_PX = 10;
const TAP_LONGEST_MS = 500;
const NOTE_TAPPED = '#notes-container .note';

function onTapStart(event) {
    if (!isPhone() || event.touches.length !== 1) {
        if (phoneState.tapStart !== null) phoneState.tapStart = null;
        return;
    }
    const touch = event.touches[0];
    phoneState.tapStart = Object.freeze({ x: touch.clientX, y: touch.clientY, at: performance.now(), scrollY: window.scrollY });
}

function isNoteTap(event, start) {
    if (phoneState.screen !== SCREEN.NOTES || event.touches.length !== 0 || event.changedTouches.length !== 1) return false;
    if (!(event.target instanceof Element) || ModeContext.modalStack.length > 0) return false;
    const touch = event.changedTouches[0];
    const isStill = Math.abs(touch.clientX - start.x) <= TAP_SLOP_PX && Math.abs(touch.clientY - start.y) <= TAP_SLOP_PX;
    if (!isStill || performance.now() - start.at > TAP_LONGEST_MS || window.scrollY !== start.scrollY) return false;
    const note = event.target.closest(NOTE_TAPPED);
    return note !== null && event.target.closest('.note.editing') === null && event.target.closest(TAP_OPENS_NOTHING) === null;
}

function onTapEnd(event) {
    const start = phoneState.tapStart;
    if (start === null) return;
    phoneState.tapStart = null;
    if (!isNoteTap(event, start)) return;
    event.preventDefault();
    const touch = event.changedTouches[0];
    const spot = {
        bubbles: true, cancelable: true, composed: true, view: window, detail: 1, button: 0,
        clientX: touch.clientX, clientY: touch.clientY, screenX: touch.screenX, screenY: touch.screenY,
    };
    event.target.dispatchEvent(new MouseEvent('mousedown', { ...spot, buttons: 1 }));
    event.target.dispatchEvent(new MouseEvent('mouseup', { ...spot, buttons: 0 }));
    event.target.dispatchEvent(new MouseEvent('click', { ...spot, buttons: 0 }));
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

// iPhone Safari shows the keyboard only when focus moves to something typed in during the tap
// itself. A tapped note opens for editing after the server answers (selection-actions.js), so it
// took focus too late and no keyboard came (the maintainer's iPhone, 2026-12-04). A tap that opens
// a note focuses this hidden field at once, under the finger, so the keyboard comes up; the note
// takes the focus from it once it is editable, and the keyboard stays. Keys typed meanwhile are kept
// for the note (type-ahead-service.js). If no note took it by the end of the tap's command (a tap
// that opened nothing), the field lets go and the keyboard goes.
const KEYBOARD_HOLDER_ID = 'phone-keyboard-holder';
// Taps on these do something of their own and open no note.
const TAP_OPENS_NOTHING = 'a[href], button, input, textarea, select, label, .note-collapse-toggle';

function holdKeyboardForTappedNote(event) {
    if (!isPhone() || phoneState.screen !== SCREEN.NOTES || !(event.target instanceof Element)) return;
    if (ModeContext.modalStack.length > 0 || !ModeContext.isConnected || isVaultReadOnly()) return;
    const content = event.target.closest('#notes-container .note > .note-content');
    if (content === null || content.closest('.note').classList.contains('editing')) return;
    if (event.target.closest(TAP_OPENS_NOTHING) !== null) return;
    const holder = requireElement(KEYBOARD_HOLDER_ID);
    holder.style.left = `${event.clientX}px`;
    holder.style.top = `${event.clientY}px`;
    holder.focus({ preventScroll: true });
    // After this tap's own handlers: the command its press started is still running then.
    window.setTimeout(() => { void letKeyboardGoIfUnused(holder); }, 0);
}

// A note action picked in ☰ while editing (Indent, Add Child Note): the keyboard is held from this
// tap, where the finger is on the sheet above it (so iOS scrolls nothing to show it), until the
// action puts the caret back in a note; an action that leaves edit mode (Delete Note) lets it go.
function holdKeyboardForNoteAction(event) {
    const holder = requireElement(KEYBOARD_HOLDER_ID);
    holder.style.left = `${event.clientX}px`;
    holder.style.top = `${event.clientY}px`;
    holder.focus({ preventScroll: true });
    window.setTimeout(() => { void letKeyboardGoIfUnused(holder); }, 0);
}

async function letKeyboardGoIfUnused(holder) {
    await CommandGate.whenFree();
    if (document.activeElement === holder) holder.blur();
}

// No long-press menu on the phone: ☰ is the menu (phone-same-app.md §2).
function onContextMenu(event) {
    if (!isPhone()) {
        return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
}

// --- The menu sheet --------------------------------------------------------------------

function choiceHtml(choice, label, isCurrent, icon) {
    return `<button type="button" class="phone-sheet-row" data-phone-choice="${escapeHtml(choice)}">`
        + `<span class="phone-sheet-label">${iconHtml(icon)}${escapeHtml(label)}</span>${isCurrent ? '<span class="phone-sheet-check" aria-label="current">✓</span>' : ''}</button>`;
}

function disclosureHtml(group, label, value, icon) {
    return `<button type="button" class="phone-sheet-row phone-sheet-disclosure" data-phone-group="${escapeHtml(group)}">`
        + `<span class="phone-sheet-label">${iconHtml(icon)}${escapeHtml(label)}</span><span class="phone-sheet-value">${escapeHtml(value)} ›</span></button>`;
}

// The note being edited: the desktop note menu's actions that the phone keeps (context-menu-events.js),
// in its groups: a group opens in place with ›, as Date Range does; a group of one is a row of its own.
const NOTE_ACTION_GROUPS = Object.freeze({ add: ['Add', 'add_sibling'], move: ['Move', 'arrow_up'], outline: ['Outline', 'outline'] });

function noteActionRowHtml({ action, label, icon }) {
    return `<button type="button" class="phone-sheet-row" data-phone-note-action="${escapeHtml(action)}"><span class="phone-sheet-label">${iconHtml(icon)}${escapeHtml(label)}</span></button>`;
}

function noteActionGroupHtml(group, rows) {
    if (rows.length === 1) return noteActionRowHtml(rows[0]);
    if (!Object.hasOwn(NOTE_ACTION_GROUPS, group)) throw new Error(`Unknown note action group: ${group}`);
    const [label, icon] = NOTE_ACTION_GROUPS[group];
    return `${disclosureHtml(`note-${group}`, label, '', icon)}`
        + `<div class="phone-sheet-group" data-phone-group-items="note-${group}" hidden>${rows.map(noteActionRowHtml).join('')}</div>`;
}

function noteActionsHtml() {
    if (!ModeContext.isEditing) return '';
    const parts = [];
    for (const row of phoneNoteMenuRows(ModeContext.currentNoteId)) {
        const last = parts[parts.length - 1];
        if (row.group !== NO_GROUP && last !== undefined && last.group === row.group) {
            last.rows.push(row);
        } else {
            parts.push({ group: row.group, rows: [row] });
        }
    }
    const html = parts.map(({ group, rows }) => (group === NO_GROUP ? noteActionRowHtml(rows[0]) : noteActionGroupHtml(group, rows)));
    // A photo attaches as a file does on the desktop: the phone's picker offers the camera or the
    // photo library (§3, step 7). Before Delete Note, which stays last.
    const attach = `<button type="button" class="phone-sheet-row" data-phone-attach><span class="phone-sheet-label">${iconHtml('attachment')}Attach File…</span></button>`;
    const deleteAt = parts.findIndex(({ rows }) => rows[0].action === 'delete');
    html.splice(deleteAt === -1 ? html.length : deleteAt, 0, attach);
    return `<div class="phone-sheet-note-actions">${html.join('')}</div>`;
}

// The view's options: sort order, Reverse, Date Range, Notes with Files, Untagged Notes. Only
// while no note is edited: editing, the sheet is about the note (decided 2026-12-04).
function viewOptionsHtml() {
    if (ModeContext.isEditing) return '';
    const sortMode = CommandPalette.getSortMode();
    const currentSort = baseRootSortMode(sortMode);
    const isReversed = isRootSortModeReversed(sortMode);
    const dateKind = CommandPalette.getDateRangeKind();
    const fileKind = CommandPalette.getFileFilterKind();
    const hasFiles = fileKind !== FILE_FILTER_KINDS.NONE && !isLinkFilterKind(fileKind);
    const moreRows = hasFiles ? [...MORE_SORT_ROWS, FILE_SIZE_SORT_ROW] : MORE_SORT_ROWS;
    const sortRows = [...SORT_ROWS, ...moreRows];
    // Named even when File size is not offered (its filter turned off after it was chosen).
    const named = [...SORT_ROWS, ...MORE_SORT_ROWS, FILE_SIZE_SORT_ROW].find(([mode]) => mode === currentSort);
    if (named === undefined) throw new Error(`No name for the sort order ${currentSort}`);
    const currentSortLabel = named[1];
    return `
        ${disclosureHtml('sort', 'Sort by', `${currentSortLabel}${isReversed ? ', reversed' : ''}`, 'sort')}
        <div class="phone-sheet-group" data-phone-group-items="sort" hidden>
            ${sortRows.map(([mode, label, icon]) => choiceHtml(`sort:${mode}`, label, mode === currentSort, icon)).join('')}
            ${choiceHtml('sort:reverse', 'Reverse', isReversed, 'reverse_order')}
        </div>
        ${disclosureHtml('date', 'Date Range', valueLabel(DATE_VALUE_LABELS, dateKind), 'date_range')}
        <div class="phone-sheet-group" data-phone-group-items="date" hidden>
            ${choiceHtml(`date:${DATE_RANGE_KINDS.NONE}`, 'Any Date', dateKind === DATE_RANGE_KINDS.NONE, NO_ICON)}
            ${DATE_RANGE_PRESETS.map(([kind, label]) => choiceHtml(`date:${kind}`, label, kind === dateKind, NO_ICON)).join('')}
        </div>
        ${disclosureHtml('files', 'Notes with Files', (fileKind === FILE_FILTER_KINDS.NONE ? 'All Notes' : fileFilterMenuLabel(fileKind)), 'attachment')}
        <div class="phone-sheet-group" data-phone-group-items="files" hidden>
            ${choiceHtml(`files:${FILE_FILTER_KINDS.NONE}`, 'All Notes', fileKind === FILE_FILTER_KINDS.NONE, NO_ICON)}
            ${FILE_FILTER_CHOICES.map(([kind, label]) => choiceHtml(`files:${kind}`, label, kind === fileKind, NO_ICON)).join('')}
            ${LINK_FILTER_CHOICES.map(([kind, label]) => choiceHtml(`files:${kind}`, label, kind === fileKind, NO_ICON)).join('')}
        </div>
        ${choiceHtml('untagged', 'Untagged Notes', CommandPalette.getIsUntaggedView(), 'tag')}`;
}

// Undo and Redo, as the desktop's right-click menu offers them (Cmd+Z, Shift+Cmd+Z): the saved
// changes of this search context, a deleted note too (decided 2026-12-04). On the notes, where
// what they change is in sight; never in a read-only vault, which refuses changes.
function historyHtml() {
    if (phoneState.screen !== SCREEN.NOTES || isVaultReadOnly()) return '';
    return `<div class="phone-sheet-buttons phone-sheet-history">
            <button type="button" class="secondary-btn" data-phone-choice="undo">${iconHtml('undo')}Undo</button>
            <button type="button" class="secondary-btn" data-phone-choice="redo">${iconHtml('redo')}Redo</button>
        </div>`;
}

// The note's commands and the view's options first; Undo and Redo, used less, go near the bottom
// (2026-12-05, the maintainer: they took "the valuable top"). The ⌄ at the bottom shows while
// more of the sheet is below its edge (drawSheetMore).
function sheetHtml() {
    return `
        <div class="phone-sheet-handle" aria-hidden="true"></div>
        ${noteActionsHtml()}
        ${viewOptionsHtml()}
        ${historyHtml()}
        <div class="phone-sheet-buttons">
            <button type="button" class="secondary-btn" data-phone-choice="lock">${iconHtml('lock')}Lock</button>
            <button type="button" class="secondary-btn" data-phone-choice="sign-out">${iconHtml('log_out')}Sign Out</button>
        </div>`;
}

function openSheet() {
    // The keyboard stays: the sheet opens on top of it, as the bar rides it (main.css,
    // html.phone-keyboard-up). Putting it down and bringing it back shifted the whole page twice
    // around a move (2026-12-05); nothing on the page moves now.
    const sheet = requireElement('phone-sheet');
    sheet.innerHTML = `${sheetHtml()}<div class="phone-sheet-more" aria-hidden="true">⌄</div>`;
    sheet.scrollTop = 0;
    sheet.hidden = false;
    requireElement('phone-sheet-backdrop').hidden = false;
    ModeContext.pushModal(SHEET_MODAL);
    drawSheetMore();
}

// Whether more of the sheet is below its edge: then its bottom fades and shows ⌄.
const SHEET_MORE_CLASS = 'has-more-below';
// A part of a pixel left over is the end.
const SHEET_END_SLACK_PX = 1;

function drawSheetMore() {
    const sheet = requireElement('phone-sheet');
    if (sheet.hidden) return;
    const hasMore = sheet.scrollTop + sheet.clientHeight < sheet.scrollHeight - SHEET_END_SLACK_PX;
    if (sheet.classList.contains(SHEET_MORE_CLASS) !== hasMore) sheet.classList.toggle(SHEET_MORE_CLASS, hasMore);
}

function keepFocusWhereItIs(event) {
    if (isTypingWhereTheBarRides()) event.preventDefault();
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
    if (kind === 'undo') {
        return () => actionUndo();
    }
    if (kind === 'redo') {
        return () => actionRedo();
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
    if (event.target.closest('[data-phone-attach]') !== null) {
        closeSheet();
        void CommandPalette.attachFileToCurrentNote();
        return;
    }
    const noteAction = event.target.closest('[data-phone-note-action]');
    if (noteAction !== null) {
        const noteId = ModeContext.currentNoteId;
        closeSheet();
        holdKeyboardForNoteAction(event);
        runNoteMenuAction(noteAction.dataset.phoneNoteAction, noteId);
        return;
    }
    const group = event.target.closest('[data-phone-group]');
    if (group !== null) {
        const items = requireElement('phone-sheet').querySelector(`[data-phone-group-items="${group.dataset.phoneGroup}"]`);
        items.hidden = !items.hidden;
        drawSheetMore();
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

// --- One screen at a time: folders · notes · AI (phone-same-app.md §5, §5a, §5b) ------------

const SCREEN = Object.freeze({ FOLDERS: 'folders', NOTES: 'notes', AI: 'ai' });
const SCREEN_CLASSES = Object.freeze({ [SCREEN.FOLDERS]: 'phone-screen-folders', [SCREEN.AI]: 'phone-screen-ai' });
// The desktop's own icons (its folders and chat tabs, index.html) and the reference pages'
// arrows, outlined: the way back is an arrow in the place of the button that went in, pointing the
// way the screen slides.
const FOLDERS_ICON = '<svg viewBox="0 0 40 30" aria-hidden="true"><path d="M9.5 9.5V6h8l3-3H32a2.5 2.5 0 0 1 2.5 2.5V20a2.5 2.5 0 0 1-2.5 2.5H30" /><path d="M4 9.5h9l3-3h11.5a2.5 2.5 0 0 1 2.5 2.5v14.5a2.5 2.5 0 0 1-2.5 2.5h-21A2.5 2.5 0 0 1 4 23.5z" /></svg>';
const CHAT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>';
const RIGHT_ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6v12l9-6z" /></svg>';
const LEFT_ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 6v12L7 12z" /></svg>';
const BACK_TO_NOTES = 'Back to Notes';
// A swipe: this far sideways, and mostly sideways.
const SWIPE_MIN_PX = 60;
const SWIPE_SIDEWAYS_RATIO = 2;
const NO_SWIPE = null;
const ZOOMED_CLASS = 'phone-zoomed';
// Zoomed in from here: a pinch let go at no zoom can rest a hair off 1.
const ZOOMED_FROM_SCALE = 1.01;

function drawBarButton(id, label, icon) {
    const button = requireElement(id);
    if (button.getAttribute('aria-label') === label) return;
    button.setAttribute('aria-label', label);
    button.innerHTML = icon;
}

function drawScreen() {
    for (const [screen, className] of Object.entries(SCREEN_CLASSES)) {
        const isShown = phoneState.screen === screen;
        if (document.body.classList.contains(className) !== isShown) document.body.classList.toggle(className, isShown);
    }
    const onFolders = phoneState.screen === SCREEN.FOLDERS;
    const onAi = phoneState.screen === SCREEN.AI;
    drawBarButton('phone-folders-button', onFolders ? BACK_TO_NOTES : 'Folders', onFolders ? RIGHT_ARROW : FOLDERS_ICON);
    drawBarButton('phone-ai-button', onAi ? BACK_TO_NOTES : 'AI Chat', onAi ? LEFT_ARROW : CHAT_ICON);
}

function nextFrame() {
    return new Promise((resolve) => { window.requestAnimationFrame(() => resolve()); });
}

// Leaving the notes while a note is edited saves it and leaves edit mode, as Escape does (case 8,
// agreed 2026-11-28). The folders' tree is this view's to show (it stays shown, off screen).
async function showScreen(target) {
    if (!Object.values(SCREEN).includes(target)) {
        throw new Error(`Unknown phone screen: ${target}`);
    }
    if (phoneState.screen === target) return;
    if (phoneState.screen === SCREEN.NOTES && ModeContext.isEditing) {
        await CommandGate.runWhenFree('phone.leave_note', () => actionDeselectNote());
    }
    if (target === SCREEN.FOLDERS && !isVirtualFoldersShown()) {
        await CommandGate.runWhenFree('phone.show_folders', () => setFoldersTreeShown(true));
        // Drawn off screen first, so it slides in.
        await nextFrame();
        await nextFrame();
    }
    phoneState.screen = target;
    drawScreen();
    if (target === SCREEN.AI) {
        await AiChatPanel.loadModelsForPhone();
    }
}

function onFoldersButton() {
    const target = phoneState.screen === SCREEN.FOLDERS ? SCREEN.NOTES : SCREEN.FOLDERS;
    void showScreen(target);
}

function onAiButton() {
    const target = phoneState.screen === SCREEN.AI ? SCREEN.NOTES : SCREEN.AI;
    void showScreen(target);
}

// A folder tapped slides back to the notes, showing it (the tree's own click chooses it).
function onFolderTap(event) {
    if (!isPhone() || phoneState.screen !== SCREEN.FOLDERS || !(event.target instanceof Element)) return;
    if (event.target.closest('#virtual-folders') === null || event.target.closest('[data-virtual-folder-arrow]') !== null) return;
    if (event.target.closest('[data-virtual-folder], [data-virtual-folder-root]') === null) return;
    void showScreen(SCREEN.NOTES);
}

// Whether a swipe starting here belongs to what is under the finger: typing, or something that
// scrolls sideways (a wide table), which it scrolls instead (case 11).
function swipeBelongsHere(target) {
    if (target.closest('input, textarea, [contenteditable="true"], #phone-sheet') !== null) return true;
    return sidewaysScrollerAround(target) !== NO_SCROLLER;
}

const NO_SCROLLER = null;

// The nearest element around `target` that scrolls sideways (a wide table), or NO_SCROLLER.
function sidewaysScrollerAround(target) {
    for (let element = target; element instanceof HTMLElement; element = element.parentElement) {
        const overflow = getComputedStyle(element).overflowX;
        if (['auto', 'scroll'].includes(overflow) && element.scrollWidth > element.clientWidth) return element;
    }
    return NO_SCROLLER;
}

// A swipe in something that scrolls sideways is that thing's (swipeBelongsHere). At its edge it
// has nothing left to scroll that way, and Chrome on Linux, Windows and ChromeOS then took the
// swipe as Back and left MetaList (GitHub's repeated runs, 2026-12-08; overscroll-behavior on
// the scroller did not stop it). There MetaList keeps the move from the browser: nothing could
// scroll anyway.
const EDGE_SLACK_PX = 1;

function onEdgeSwipeStart(event) {
    let start = NO_SWIPE;
    if (isPhone() && event.touches.length === 1 && event.target instanceof Element && !isZoomedIn()
        && sidewaysScrollerAround(event.target) !== NO_SCROLLER) {
        start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    }
    if (phoneState.edgeSwipeStart !== start) phoneState.edgeSwipeStart = start;
}

function onEdgeSwipeMove(event) {
    const start = phoneState.edgeSwipeStart;
    if (start === NO_SWIPE || !event.cancelable || event.touches.length !== 1 || !(event.target instanceof Element)) return;
    const scroller = sidewaysScrollerAround(event.target);
    if (scroller === NO_SCROLLER) return;
    const dx = event.touches[0].clientX - start.x;
    const dy = event.touches[0].clientY - start.y;
    if (Math.abs(dx) <= Math.abs(dy)) return;
    // A finger moving right shows what is to the left: nothing more at the left edge.
    const isAtLeftEdge = scroller.scrollLeft <= 0;
    const isAtRightEdge = scroller.scrollLeft >= scroller.scrollWidth - scroller.clientWidth - EDGE_SLACK_PX;
    if ((dx > 0 && isAtLeftEdge) || (dx < 0 && isAtRightEdge)) event.preventDefault();
}

function onEdgeSwipeEnd() {
    if (phoneState.edgeSwipeStart !== NO_SWIPE) phoneState.edgeSwipeStart = NO_SWIPE;
}

// Zoomed in, a sideways drag moves over the enlarged page: it is the browser's, not a swipe
// (main.css gives the browser sideways drags back while the page carries this class).
function isZoomedIn() {
    return window.visualViewport.scale >= ZOOMED_FROM_SCALE;
}

function drawZoom() {
    const root = document.documentElement;
    const isZoomed = isZoomedIn();
    if (root.classList.contains(ZOOMED_CLASS) !== isZoomed) root.classList.toggle(ZOOMED_CLASS, isZoomed);
}

// --- The bar on the keyboard ---------------------------------------------------------------

// While a note, its tags or the search are typed in, the bottom bar sits right on top of the
// keyboard, so ☰ and ＋ stay in reach; the line typed on is kept above it, moved the least
// distance (interaction principles 1 and 3). In the AI chat box the bar stays behind the
// keyboard, which the chat box sits on, as in Messages. Zoomed in, as before. Agreed 2026-12-04.
// iOS leaves the page's height as it is and shrinks the visual viewport over the keyboard: what
// it covers is the page's bottom below the visual viewport's.
const KEYBOARD_UP_CLASS = 'phone-keyboard-up';
const KEYBOARD_LIFT_PROPERTY = '--phone-keyboard-lift';
// Less than this between the page's bottom and what shows is the browser's own bars, not a keyboard.
const KEYBOARD_LEAST_PX = 100;
const TYPED_IN = 'input, textarea, [contenteditable="true"]';
const BAR_STAYS_BEHIND = '.ai-chat-panel';
const NO_CARET = null;

function keyboardCover() {
    const shown = window.visualViewport;
    return Math.max(0, Math.round(window.innerHeight - (shown.offsetTop + shown.height)));
}

function isTypingWhereTheBarRides() {
    const focused = document.activeElement;
    return focused instanceof Element && focused.matches(TYPED_IN) && focused.closest(BAR_STAYS_BEHIND) === null;
}

// The bottom of the line typed on: the caret's line, else (an empty line has no box) the field's.
function caretBottom() {
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement)) return NO_CARET;
    if (focused.matches('input, textarea')) return focused.getBoundingClientRect().bottom;
    const selection = window.getSelection();
    if (selection.rangeCount === 0 || !focused.contains(selection.focusNode)) return focused.getBoundingClientRect().bottom;
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(false);
    const lines = range.getClientRects();
    if (lines.length > 0) return lines[lines.length - 1].bottom;
    return emptyLineBottom(focused, selection);
}

// An empty line (just made by Enter) has no text to measure: its own element has the box. The
// whole field's bottom adds the padding below the last line, and kept the new line that much too
// far above the bar (found 2026-12-08 by GitHub's phone suite).
function emptyLineBottom(focused, selection) {
    const node = selection.focusNode;
    let line = node instanceof Element ? node : node.parentElement;
    if (line === focused) {
        const children = focused.childNodes;
        let child = null;
        if (selection.focusOffset < children.length) child = children[selection.focusOffset];
        else if (selection.focusOffset > 0) child = children[selection.focusOffset - 1];
        line = child instanceof Element ? child : null;
    }
    if (line === null || line === focused || !focused.contains(line)) return focused.getBoundingClientRect().bottom;
    // Measured as a line of text is (above), so the letter typed next lands where the line was.
    const lineBreak = line.tagName === 'BR' ? line : line.querySelector('br');
    if (lineBreak !== null) {
        const range = document.createRange();
        range.selectNode(lineBreak);
        const rects = range.getClientRects();
        if (rects.length > 0 && rects[rects.length - 1].height > 0) return rects[rects.length - 1].bottom;
    }
    return line.getBoundingClientRect().bottom;
}

function keepCaretAboveBar() {
    const bottom = caretBottom();
    if (bottom === NO_CARET) return;
    const barTop = requireElement('phone-bar').getBoundingClientRect().top;
    if (bottom > barTop) window.scrollBy(0, bottom - barTop);
}

function drawKeyboardBar() {
    if (!isPhone()) return;
    const cover = keyboardCover();
    const isUp = cover >= KEYBOARD_LEAST_PX && isTypingWhereTheBarRides() && !isZoomedIn();
    const root = document.documentElement;
    const lift = `${isUp ? cover : 0}px`;
    if (root.style.getPropertyValue(KEYBOARD_LIFT_PROPERTY) !== lift) root.style.setProperty(KEYBOARD_LIFT_PROPERTY, lift);
    if (root.classList.contains(KEYBOARD_UP_CLASS) !== isUp) root.classList.toggle(KEYBOARD_UP_CLASS, isUp);
    if (isUp) keepCaretAboveBar();
}

function keepTypedLineAboveBar() {
    if (!isPhone() || !document.documentElement.classList.contains(KEYBOARD_UP_CLASS)) return;
    keepCaretAboveBar();
}

function onSwipeStart(event) {
    if (!isPhone() || event.touches.length !== 1 || !(event.target instanceof Element)) return;
    if (ModeContext.modalStack.length > 0 || isZoomedIn() || swipeBelongsHere(event.target)) {
        if (phoneState.swipeStart !== NO_SWIPE) phoneState.swipeStart = NO_SWIPE;
        return;
    }
    const start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    const previous = phoneState.swipeStart;
    if (previous === NO_SWIPE || previous.x !== start.x || previous.y !== start.y) phoneState.swipeStart = start;
}

function onSwipeCancel() {
    if (phoneState.swipeStart !== NO_SWIPE) phoneState.swipeStart = NO_SWIPE;
}

// The screens sit folders · notes · AI: a finger moving right brings the one on the left.
function onSwipeEnd(event) {
    const start = phoneState.swipeStart;
    if (start === NO_SWIPE || event.changedTouches.length !== 1) return;
    phoneState.swipeStart = NO_SWIPE;
    const dx = event.changedTouches[0].clientX - start.x;
    const dy = event.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < SWIPE_SIDEWAYS_RATIO * Math.abs(dy)) return;
    const order = [SCREEN.FOLDERS, SCREEN.NOTES, SCREEN.AI];
    const next = order.indexOf(phoneState.screen) + (dx > 0 ? -1 : 1);
    if (next < 0 || next >= order.length) return;
    void showScreen(order[next]);
}

// --- The step between levels ------------------------------------------------------------------

// Fixed: each level sits 12px right of its parent (main.css, --phone-level-step). For a day a pinch
// on the notes changed the step and the phone kept it; the maintainer then decided it is fixed
// (2026-12-04: a pinch had flattened every level, leaving no sign which notes are children). A
// step a phone kept then is cleared, so every phone shows the fixed one.
const KEPT_STEP_KEY = 'metalist.phone.level_step';

function clearKeptStep() {
    if (window.localStorage.getItem(KEPT_STEP_KEY) !== null) window.localStorage.removeItem(KEPT_STEP_KEY);
}

// --- The AI's answers (§5): a tap opens Copy Response and Save as Note at the finger ---------

// A menu, not a dialog: nothing dims, and it closes on a tap elsewhere or on picking. A link in an
// answer opens instead.
function onChatTap(event) {
    if (!isPhone() || phoneState.screen !== SCREEN.AI || !(event.target instanceof Element)) return;
    if (event.target.closest('a[href]') !== null) return;
    const items = AiChatPanel.phoneAnswerMenuItems(event.target, (messageId) => { void saveAnswerAsNote(messageId); });
    if (items.length === 0) return;
    // On the next frame: the menu closes on a click elsewhere, and this tap's click is still going.
    const position = { x: event.clientX, y: event.clientY };
    window.requestAnimationFrame(() => showContextMenu({ items, position, onClose: null }));
}

// The answer as a new note at the top, with the current search's tags and the answer's own, as
// copying and pasting it does on the desktop; then the notes, to see it (case 3, agreed 2026-11-28).
async function saveAnswerAsNote(messageId) {
    const answer = await AiChatPanel.responseAsNote(messageId);
    await showScreen(SCREEN.NOTES);
    await CommandGate.runWhenFree('phone.save_answer', async () => {
        await actionChangeNotes({
            savedNoteId: NO_NOTE_SAVED,
            listChanges: () => [NotesAPI.newNoteWithTextChange({
                content: answer.html, tags: answer.tags, firstVisibleNoteId: '', searchQuery: searchQueryForNewNotes(),
            })],
            credit: NO_CREDIT,
            onApplied: nothingMore,
            refresh: { context: 'phoneSaveAnswer' },
        });
    });
}

// --- Adding a note ---------------------------------------------------------------------

// ＋ does what Enter does on the desktop with no note edited (phone-same-app.md §3): a blank
// note at the top, in edit mode, with the current search's tags. From a note being edited too: it
// is saved first. Refused while disconnected, as the desktop's + is.
// From the folders or the chat it slides to the notes first.
async function addNote() {
    if (!ModeContext.isConnected) {
        return;
    }
    await showScreen(SCREEN.NOTES);
    if (ModeContext.isSearching) {
        actionExitSearchMode();
    }
    await CommandGate.runWhenFree('phone.add_note', async () => {
        await createNoteAtTop();
    });
}

// --- Setup -----------------------------------------------------------------------------

function installPhoneElements() {
    // In the workspace, so the login screen (which hides it) shows no bar, menu or keyboard holder.
    requireElement('main-app').insertAdjacentHTML('beforeend', `
        <nav id="phone-bar" class="phone-bar" aria-label="Phone">
            <button type="button" id="phone-folders-button" class="phone-bar-button phone-bar-screen" aria-label="Folders">${FOLDERS_ICON}</button>
            <button type="button" id="phone-menu-button" class="phone-bar-button" aria-label="Menu">☰</button>
            <button type="button" id="phone-add-button" class="phone-bar-capture" aria-label="Add Note">+</button>
            <button type="button" id="phone-ai-button" class="phone-bar-button phone-bar-screen" aria-label="AI Chat">${CHAT_ICON}</button>
        </nav>
        <div id="phone-sheet-backdrop" class="phone-sheet-backdrop" hidden></div>
        <div id="phone-sheet" class="phone-sheet" role="menu" aria-label="View" hidden></div>
        <textarea id="${KEYBOARD_HOLDER_ID}" class="phone-keyboard-holder" tabindex="-1" aria-hidden="true"
            autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></textarea>`);
    requireElement('phone-menu-button').addEventListener('click', openSheet);
    requireElement('phone-add-button').addEventListener('click', () => { void addNote(); });
    // A read-only vault takes no new note: ＋ stays in its place, dimmed (read-only-vault.js).
    requireElement('phone-add-button').disabled = isVaultReadOnly();
    document.addEventListener(VAULT_ACCESS_CHANGED_EVENT, () => {
        requireElement('phone-add-button').disabled = isVaultReadOnly();
    });
    requireElement('phone-folders-button').addEventListener('click', onFoldersButton);
    requireElement('phone-ai-button').addEventListener('click', onAiButton);
    // Before the tree's own click, which draws the tree again (the row tapped is gone after it).
    document.addEventListener('click', onFolderTap, { capture: true });
    document.addEventListener('touchstart', onSwipeStart, { passive: true });
    document.addEventListener('touchend', onSwipeEnd, { passive: true });
    document.addEventListener('touchcancel', onSwipeCancel, { passive: true });
    document.addEventListener('touchstart', onEdgeSwipeStart, { passive: true });
    // Not passive: at a sideways scroller's edge the move is kept from the browser.
    document.addEventListener('touchmove', onEdgeSwipeMove, { passive: false });
    document.addEventListener('touchend', onEdgeSwipeEnd, { passive: true });
    document.addEventListener('touchcancel', onEdgeSwipeEnd, { passive: true });
    // A pinch changes the visual viewport's size.
    window.visualViewport.addEventListener('resize', drawZoom);
    window.visualViewport.addEventListener('resize', drawKeyboardBar);
    window.visualViewport.addEventListener('scroll', drawKeyboardBar);
    // Focus moves before the keyboard comes or goes; the line typed on moves as it is typed.
    document.addEventListener('focusin', () => { window.requestAnimationFrame(drawKeyboardBar); });
    document.addEventListener('focusout', () => { window.requestAnimationFrame(drawKeyboardBar); });
    document.addEventListener('input', () => { window.requestAnimationFrame(keepTypedLineAboveBar); });
    drawZoom();
    clearKeptStep();
    document.addEventListener('click', onChatTap);
    requireElement('phone-sheet-backdrop').addEventListener('click', closeSheet);
    requireElement('phone-sheet').addEventListener('click', onSheetTap);
    requireElement('phone-sheet').addEventListener('scroll', drawSheetMore, { passive: true });
    window.visualViewport.addEventListener('resize', drawSheetMore);
    // A press on the bar, the sheet or the dimmed list behind it leaves the focus where it is, so
    // the keyboard stays up.
    requireElement('phone-sheet').addEventListener('mousedown', keepFocusWhereItIs);
    requireElement('phone-sheet-backdrop').addEventListener('mousedown', keepFocusWhereItIs);
    requireElement('phone-bar').addEventListener('mousedown', keepFocusWhereItIs);

    window.addEventListener('contextmenu', onContextMenu, { capture: true });
    // On the tap's click, its last event: the press's own default action moves focus to the page.
    document.addEventListener('click', holdKeyboardForTappedNote, { capture: true });
    document.addEventListener('touchstart', onTapStart, { capture: true, passive: true });
    document.addEventListener('touchend', onTapEnd, { capture: true, passive: false });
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
