import assert from 'node:assert/strict';
import {rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {holdFor, pollUntil} from './browser-waits.mjs';

// The phone (docs/ui/phone.md; docs/design/phone-same-app.md): under 640 px with touch,
// the search contexts and the search bar on top (tags as text, view options as pills), rows below
// without tag chips, a bottom bar with
// the menu sheet and ＋; a tap edits a note, ☰ acts on it, and ＋ adds one as Enter does.

const PHONE = {width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 3};
const FRAMES_TO_SETTLE = 3;
const EDGE_PX = 1;
// A tap this far above the bottom bar lands below the notes, outside them.
const OUTSIDE_TAP_ABOVE_BAR_PX = 40;
const FORBIDDEN = 403;
// A 1×1 PNG: a photo for the picker.
const ONE_PIXEL_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
// A slide's time (250 ms) and more: a swipe that switches nothing has shown it by then.
const SLIDE_SETTLE_MS = 400;
// A swipe across most of the screen, in a few moves.
const SWIPE_FROM = 0.15;
const SWIPE_TO = 0.85;
const SWIPE_STEPS = [0.25, 0.5, 0.75, 1];
// Escape presses and a reload that clear whatever a failed case left behind.
const ESCAPES_AFTER_A_FAILURE = 2;

async function settle(page) {
  await page.evaluate(frames => new Promise(resolve => {
    const step = left => (left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
    step(frames);
  }), FRAMES_TO_SETTLE);
}

// Nothing is still moving: every transition and animation that runs to an end has reached it
// (one that never ends, a spinner, is not waited for).
async function waitForMotionEnded(page) {
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'
    || animation.effect === null || !Number.isFinite(animation.effect.getComputedTiming().endTime)));
}

// A typed or cleared search runs after a short pause and draws the list again: until it has, a
// note found now can be gone by the time it is tapped.
async function waitQuiet(page) {
  await page.waitForFunction(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const {isDebouncedSearchPending} = await import('/static/js/modules/mode-manager/services/search-debounce-service.js');
    // The tag bar of a note just left holds the gap between two rows until it is gone: a note
    // measured before that moves up 2px (GitHub, 2026-12-24).
    const isTagBarClosing = document.querySelector('.note-tag-bar.is-exiting') !== null;
    return !isDebouncedSearchPending() && !state.isLoading && !CommandGate.isBusy() && !isTagBarClosing;
  });
  await settle(page);
}

async function searchQuery(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    return state.searchQuery;
  });
}

async function search(page, query) {
  await page.evaluate(async text => {
    const {syncSearchInputValue} = await import('/static/js/modules/mode-manager/services/search-input-service.js');
    // As typing does: the field gets focus, the text changes, then the field is left.
    const input = document.getElementById('search-input');
    input.focus();
    syncSearchInputValue(input, text);
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.blur();
  }, query);
  // A typed search runs after a short pause: wait until it has run, not only been typed.
  await page.waitForFunction(async text => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {isDebouncedSearchPending} = await import('/static/js/modules/mode-manager/services/search-debounce-service.js');
    return state.searchQuery === text && !isDebouncedSearchPending() && !state.isLoading;
  }, {}, query);
  await waitQuiet(page);
}

function box(page, selector) {
  return page.$eval(selector, element => {
    const rect = element.getBoundingClientRect();
    return {left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width,
      shown: element.getClientRects().length > 0};
  });
}

// The list may still be drawing, or the note's photo still say it is loading.
async function noteSelector(page, text) {
  const readIds = () => page.evaluate(wanted => [...document.querySelectorAll('.note')]
    .filter(element => element.querySelector(':scope > .note-content')?.textContent.trim() === wanted)
    .map(element => element.dataset.noteId), text);
  const ids = await pollUntil(readIds, found => found.length === 1, page.getDefaultTimeout());
  assert.equal(ids.length, 1, `note "${text}" must be in the list once`);
  return `.note[data-note-id="${ids[0]}"]`;
}

async function tapNote(page, text) {
  const selector = await noteSelector(page, text);
  await page.tap(`${selector} > .note-content`);
  await waitQuiet(page);
  return selector;
}


async function seedNotes(page) {
  await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const add = async (text, tags) => {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>${text}</p>`, tags);
      return note.id;
    };
    await add('Phone noodle machine', 'phonetest kitchen');
    await add('Phone folder note', 'phonefolder/');
    await add('phone-secret-42', 'phonepassword @password');
    const parent = await add('Phone ramen experiments', 'phonetest recipes japanese');
    const child = await NotesAPI.createChild(parent, '');
    await NotesAPI.saveNoteAtCurrentRevision(child.id, '<p>Phone tare ratio</p>', '');
    await NotesAPI.collapseNote(parent);
  });
}

async function layoutCase(page) {
  const viewport = page.viewport();
  const bar = await box(page, '#phone-bar');
  assert.equal(bar.shown, true, 'the bottom bar must show');
  assert(Math.abs(bar.bottom - viewport.height) <= EDGE_PX, 'the bottom bar must sit at the bottom');
  assert(Math.abs(bar.width - viewport.width) <= EDGE_PX, 'the bottom bar must span the screen');
  const menu = await box(page, '#phone-menu-button');
  const add = await box(page, '#phone-add-button');
  assert(menu.right < viewport.width / 2, 'the menu button must sit at the left');
  assert(add.left > viewport.width / 2, 'the ＋ button must sit at the right');
  for (const hidden of ['.global-controls']) {
    assert.equal((await box(page, hidden)).shown, false, `${hidden} must be hidden on the phone`);
  }
  const row = await box(page, '.search-input-row');
  assert(row.left >= 0 && row.right <= viewport.width, 'the search bar must fit the screen');
  const toggle = await box(page, `${await noteSelector(page, 'Phone ramen experiments')} > .note-collapse-toggle`);
  assert(toggle.left >= 0, 'the expand arrow must be on screen');
  const lastNoteBottom = await page.evaluate(() => {
    const notes = [...document.querySelectorAll('#notes-container .note')];
    const container = document.getElementById('notes-container').getBoundingClientRect();
    return {containerBottom: container.bottom, scrollHeight: document.scrollingElement.scrollHeight, notes: notes.length};
  });
  assert(lastNoteBottom.notes > 0, 'the list must show notes');
}

// Safari on an iPhone zooms in on a field under 16px when it is tapped, and stays zoomed, cutting
// off the page's right (2026-12-03): every field is at least 16px. The search text starts the row's
// 8px in from the white field's left edge, as far as it ends from the right, and the suggestions
// span the field with their text starting exactly where the typed text does. Desktop rules written
// more specifically had won over the phone's, so each is measured here, not read from the CSS.
const PHONE_FIELD_MIN_FONT_PX = 16;
const SEARCH_TEXT_INSET_PX = 8;

async function smallFields(page) {
  return page.evaluate(minimum => [...document.querySelectorAll(
    'input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]):not([type=range]):not([type=color]), textarea, select',
  )].filter(field => parseFloat(getComputedStyle(field).fontSize) < minimum)
    .map(field => `${field.id || field.className} ${getComputedStyle(field).fontSize}`), PHONE_FIELD_MIN_FONT_PX);
}

async function fieldsAndSearchBarCase(page) {
  assert.deepEqual(await smallFields(page), [], 'every field on the phone must be at least 16px');
  await page.evaluate(() => {
    const input = document.getElementById('search-input');
    input.focus();
    input.value = 'phonet';
    input.dispatchEvent(new Event('input', {bubbles: true}));
  });
  await page.waitForSelector('.controls .search-suggestions .search-suggestion');
  const geometry = await page.evaluate(() => {
    const input = document.getElementById('search-input');
    const list = document.querySelector('.controls .search-suggestions');
    const first = list.querySelector('.search-suggestion');
    const words = [...first.querySelectorAll('*')].map(element => element.firstChild)
      .find(node => node !== null && node.nodeType === Node.TEXT_NODE && node.textContent.trim() !== '');
    const range = document.createRange();
    range.selectNodeContents(words);
    const row = input.parentElement.getBoundingClientRect();
    const field = input.getBoundingClientRect();
    const result = {
      rowLeft: row.left, rowRight: row.right, typedLeft: field.left + parseFloat(getComputedStyle(input).paddingLeft),
      listLeft: list.getBoundingClientRect().left, listRight: list.getBoundingClientRect().right,
      suggestionLeft: range.getBoundingClientRect().left, pageWidth: document.documentElement.scrollWidth,
    };
    input.value = '';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.blur();
    return result;
  });
  assert.equal(geometry.typedLeft - geometry.rowLeft, SEARCH_TEXT_INSET_PX, 'the search text must start 8px in from the field');
  assert.equal(geometry.listLeft, geometry.rowLeft, 'the suggestions must start at the field\'s left edge');
  assert.equal(geometry.listRight, geometry.rowRight, 'the suggestions must be as wide as the field');
  assert.equal(geometry.suggestionLeft, geometry.typedLeft, 'a suggestion\'s text must start where the typed text does');
  assert.equal(geometry.pageWidth, page.viewport().width, 'the page must be no wider than the screen');
  await waitQuiet(page);
  await tapNote(page, 'Phone noodle machine');
  assert.deepEqual(await smallFields(page), [], 'the tag bar of a note being edited must be at least 16px');
  await page.keyboard.press('Escape');
  await waitQuiet(page);
}

// WCAG 2.2 (1.4.3 and 1.4.11): text needs this contrast with what is behind it, a control this one.
const TEXT_CONTRAST_MIN = 4.5;
const CONTROL_CONTRAST_MIN = 3;
const INVALID_RED = '244, 67, 54';

// Each element's color against what is painted behind it, as a contrast ratio.
async function contrasts(page, selectors) {
  return page.evaluate(wanted => {
    // Painted, so any way of writing a color (color-mix's too) reads the same.
    const brush = Object.assign(document.createElement('canvas'), {width: 1, height: 1}).getContext('2d', {willReadFrequently: true});
    const parse = color => {
      brush.clearRect(0, 0, 1, 1);
      brush.fillStyle = color;
      brush.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = brush.getImageData(0, 0, 1, 1).data;
      return {channels: [red, green, blue], alpha: alpha / 255};
    };
    const over = (top, bottom) => top.channels.map((channel, index) => channel * top.alpha + bottom[index] * (1 - top.alpha));
    const behind = element => {
      if (element === null) return [255, 255, 255];
      const style = getComputedStyle(element);
      const own = parse(style.backgroundColor);
      // A skin may paint the header as a picture; the color it names for the header stands for it.
      if (element.matches('.controls') && own.alpha === 0) return parse(style.getPropertyValue('--search-shell-surface')).channels;
      return own.alpha === 1 ? own.channels : over(own, behind(element.parentElement));
    };
    const luminance = channels => {
      const [red, green, blue] = channels.map(channel => channel / 255)
        .map(value => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    return Object.fromEntries(wanted.map(selector => {
      const element = document.querySelector(selector);
      const ground = behind(element);
      const ink = over(parse(getComputedStyle(element).color), ground);
      const [dark, light] = [luminance(ground), luminance(ink)].sort((left, right) => left - right);
      return [selector, (light + 0.05) / (dark + 0.05)];
    }));
  }, selectors);
}

// The search field is one field in every theme and skin, in the theme's color (2026-12-29: in dark,
// a dark box sat inside a white field). What is in it can be read, a search that can't run has its
// red outline, and a reference page's arrows can be seen.
async function searchBarColorsCase(page) {
  const savedLook = await page.evaluate(() => ['data-theme', 'data-skin'].map(name => [name, document.documentElement.getAttribute(name)]));
  const wear = look => page.evaluate(marks => {
    for (const [name, value] of marks) {
      if (value === null) document.documentElement.removeAttribute(name);
      else document.documentElement.setAttribute(name, value);
    }
  }, look);
  const linked = await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const target = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(target.id, '<p>Phone color target</p>', 'phonecolor');
    const holder = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(holder.id, `<p>See [[${target.id}]]</p>`, 'phonecolor');
    return {target: target.id, holder: holder.id};
  });
  // Each look's name in a failure, the theme it is drawn over and its skin.
  const looks = [
    ['light', 'light', null], ['dark', 'dark', null], ['fathom', 'dark', 'fathom'], ['phosphor', 'dark', 'phosphor'],
    ['vellum', 'light', 'vellum'], ['illuminated', 'light', 'illuminated'],
  ];
  for (const [theme, baseTheme, skin] of looks) {
    await wear([['data-theme', baseTheme], ['data-skin', skin]]);
    await search(page, 'phonecolor');
    await waitForMotionEnded(page);
    const field = await page.evaluate(() => {
      const painted = selector => getComputedStyle(document.querySelector(selector)).backgroundColor;
      return {row: painted('.controls .search-input-row'), box: painted('#search-input')};
    });
    assert.equal(field.box, 'rgba(0, 0, 0, 0)', `${theme}: the typing box has no color of its own inside the field`);
    const [red, green, blue] = field.row.match(/\d+/g).map(Number);
    assert.equal(Math.max(red, green, blue) < 128, baseTheme === 'dark', `${theme}: the field follows the theme, not ${field.row}`);
    const read = await contrasts(page, ['#search-input', '.controls .search-results-count']);
    for (const [selector, ratio] of Object.entries(read)) {
      assert(ratio >= TEXT_CONTRAST_MIN, `${theme}: ${selector} can be read (contrast ${ratio.toFixed(2)})`);
    }

    await page.focus('#search-input');
    await page.keyboard.press('End');
    await page.keyboard.type(' ""');
    await page.waitForSelector('#search-input.search-invalid');
    await waitForMotionEnded(page);
    const outline = () => page.$eval('#search-input', input => getComputedStyle(input).boxShadow);
    assert((await outline()).includes(INVALID_RED), `${theme}: a search that can't run has a red outline, not ${await outline()}`);
    await page.$eval('#search-input', input => input.blur());
    await waitForMotionEnded(page);
    assert((await outline()).includes(INVALID_RED), `${theme}: the red outline stays once the field is left`);

    await search(page, 'phonecolor');
    await page.tap(`.note[data-note-id="${linked.holder}"] .note-reference-link[data-ref-note-id="${linked.target}"]`);
    await page.waitForSelector('#reference-source-indicator.is-shown');
    await waitQuiet(page);
    await waitForMotionEnded(page);
    const arrows = await contrasts(page, ['#reference-view-chip-back']);
    assert(arrows['#reference-view-chip-back'] >= CONTROL_CONTRAST_MIN,
      `${theme}: a reference page's arrows can be seen (contrast ${arrows['#reference-view-chip-back'].toFixed(2)})`);
    await page.tap('#reference-view-chip-back');
    await page.waitForSelector('#reference-source-indicator:not(.is-shown)');
    await waitQuiet(page);
  }
  await wear(savedLook);
  await search(page, '');
}

// Places the caret in a field at index, as a tap there does, and lets the tap's click follow.
async function tapFieldAt(page, selector, index) {
  await page.$eval(selector, (field, at) => {
    field.focus();
    field.setSelectionRange(at, at);
    field.dispatchEvent(new MouseEvent('click', {bubbles: true}));
  }, index);
}

function fieldSelection(page, selector) {
  return page.$eval(selector, field => field.value.slice(field.selectionStart, field.selectionEnd));
}

// Step 3 (phone-same-app.md §4): tags in the search bar are plain text, not pills; a tap on one
// selects it whole, so delete removes it.
async function searchTextCase(page) {
  await search(page, 'phonetest -journal');
  assert.equal((await box(page, '#search-input')).shown, true, 'the search shows as text');
  assert.equal(await page.$('.phone-search-pill'), null, 'no pills for the terms');
  await tapFieldAt(page, '#search-input', 'phonetest -jo'.length);
  assert.equal(await fieldSelection(page, '#search-input'), '-journal', 'a tap on a term selects it whole');
  await tapFieldAt(page, '#search-input', 'phone'.length);
  assert.equal(await fieldSelection(page, '#search-input'), 'phonetest', 'a tap on another term selects that one');
  await page.$eval('#search-input', input => input.blur());
  await search(page, '');
}

// The tag bar of the note being edited: a tap on a tag selects it whole too.
async function tagBarTextCase(page) {
  await search(page, 'phonetest');
  const noodle = await noteSelector(page, 'Phone noodle machine');
  await tapNote(page, 'Phone noodle machine');
  const tagBar = `${noodle} .note-tag-bar-input`;
  await tapFieldAt(page, tagBar, 'phonetest ki'.length);
  assert.equal(await fieldSelection(page, tagBar), 'kitchen', "a tap on a note's tag selects it whole");
  await page.keyboard.press('Escape');
  await waitQuiet(page);
}

// The search-contexts icon sits left of the search field and lists the search contexts; a tap
// elsewhere closes the list.
async function searchContextsCase(page) {
  const icon = await box(page, '#tab-hover-zone');
  const field = await box(page, '.search-input-row');
  assert.equal(icon.shown, true, 'the search-contexts icon shows');
  assert.equal(icon.right, field.left, 'the icon sits just left of the search field');
  assert(field.right <= page.viewport().width, 'the search field fits the screen');
  await page.tap('#tab-hover-zone');
  await settle(page);
  assert.equal((await box(page, '#search-contexts-list')).shown, true, 'a tap on the icon lists the search contexts');
  const bar = await box(page, '#phone-bar');
  await page.touchscreen.tap(page.viewport().width / 2, bar.top - OUTSIDE_TAP_ABOVE_BAR_PX);
  await waitQuiet(page);
  assert.equal((await box(page, '#search-contexts-list')).shown, false, 'a tap elsewhere closes the list');
}

async function editedNoteId(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    return state.isEditing ? state.currentNoteId : null;
  });
}

function idOf(selector) {
  return selector.match(/data-note-id="([^"]+)"/)[1];
}

// Step 1 (phone-same-app.md §2, cases agreed 2026-11-28): a tap edits the note, with its tags
// showing, and nothing moves; a tap on another note switches to it; a tap outside the notes leaves.
// iPhone Safari shows the keyboard only when focus moves to something typed in during the tap
// itself; a note opens for editing after the server answers, so the tapped note took focus too late
// and no keyboard came (the maintainer's iPhone, 2026-12-04). Watches where focus is when the tap's
// last event (its click) has gone through the page, then where it is once the note is open.
async function watchFocusAtTapEnd(page) {
  await page.evaluate(() => {
    window.__focusAtTapEnd = 'not tapped';
    window.addEventListener('click', () => {
      const focused = document.activeElement;
      window.__focusAtTapEnd = focused.matches('input, textarea, [contenteditable="true"]') ? 'typed in' : focused.tagName;
    }, {once: true});
  });
}

async function assertKeyboardCame(page, selector, label) {
  assert.equal(await page.evaluate(() => window.__focusAtTapEnd), 'typed in', `${label}: focus is in something typed in before the tap ends, so an iPhone shows the keyboard`);
  assert.equal(await page.evaluate(wanted => document.activeElement === document.querySelector(wanted), `${selector} > .note-content`), true,
    `${label}: once open, the note has the focus`);
}

// iOS Safari sometimes takes a tap as a hover: it sends the touch, then no mouse press and no
// click, and only a second tap clicks (2026-12-04, the iPhone: about half the taps did nothing,
// a double tap always worked). A tap on a note opens it from the touch itself. Sent here as iOS
// sends such a tap: touchstart and touchend, nothing after.
async function hoverOnlyTapCase(page) {
  await search(page, 'phonetest');
  const noodle = await noteSelector(page, 'Phone noodle machine');
  assert.equal(await editedNoteId(page), null, 'no note is edited before the tap');
  const opened = await page.evaluate(selector => {
    const content = document.querySelector(`${selector} > .note-content`);
    const box = content.getBoundingClientRect();
    const spot = {x: box.left + box.width / 2, y: box.top + Math.min(10, box.height / 2)};
    const target = document.elementFromPoint(spot.x, spot.y);
    const touch = new Touch({identifier: 7, target, clientX: spot.x, clientY: spot.y});
    target.dispatchEvent(new TouchEvent('touchstart', {bubbles: true, cancelable: true, touches: [touch], targetTouches: [touch], changedTouches: [touch]}));
    const end = new TouchEvent('touchend', {bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [touch]});
    target.dispatchEvent(end);
    return end.defaultPrevented;
  }, noodle);
  await waitQuiet(page);
  assert.equal(await editedNoteId(page), idOf(noodle), 'a tap that brings no click still edits the note');
  assert.equal(opened, true, 'the tap is MetaList\'s: the browser sends no click after it');
  await page.keyboard.press('Escape');
  await waitQuiet(page);

  // A finger that moves (a scroll) opens nothing.
  const dragOpened = await page.evaluate(selector => {
    const content = document.querySelector(`${selector} > .note-content`);
    const box = content.getBoundingClientRect();
    const from = {x: box.left + box.width / 2, y: box.top + Math.min(10, box.height / 2)};
    const target = document.elementFromPoint(from.x, from.y);
    const down = new Touch({identifier: 8, target, clientX: from.x, clientY: from.y});
    const up = new Touch({identifier: 8, target, clientX: from.x, clientY: from.y + 40});
    target.dispatchEvent(new TouchEvent('touchstart', {bubbles: true, cancelable: true, touches: [down], targetTouches: [down], changedTouches: [down]}));
    const end = new TouchEvent('touchend', {bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [up]});
    target.dispatchEvent(end);
    return end.defaultPrevented;
  }, noodle);
  await waitQuiet(page);
  assert.equal(dragOpened, false, 'a finger that moved is no tap');
  assert.equal(await editedNoteId(page), null, 'a finger that moved opens no note');
}

async function tapEditsCase(page) {
  await search(page, 'phonetest');
  const noodle = await noteSelector(page, 'Phone noodle machine');
  const before = (await box(page, noodle)).top;
  await watchFocusAtTapEnd(page);
  await tapNote(page, 'Phone noodle machine');
  assert.equal(await editedNoteId(page), idOf(noodle), 'a tap edits the note');
  await assertKeyboardCame(page, noodle, 'a tap');
  assert.equal((await box(page, noodle)).top, before, 'the tapped note stays where it was');
  const tags = await page.$eval(`${noodle} .note-tag-bar-input`, input => input.value);
  assert.equal(tags.trim(), 'phonetest kitchen', "the note's tags show while it is edited");
  const ramen = await noteSelector(page, 'Phone ramen experiments');
  await watchFocusAtTapEnd(page);
  await tapNote(page, 'Phone ramen experiments');
  assert.equal(await editedNoteId(page), idOf(ramen), 'a tap on another note edits that one');
  await assertKeyboardCame(page, ramen, 'a tap on another note');
  const viewport = page.viewport();
  const bar = await box(page, '#phone-bar');
  await page.touchscreen.tap(viewport.width / 2, bar.top - OUTSIDE_TAP_ABOVE_BAR_PX);
  await waitQuiet(page);
  assert.equal(await editedNoteId(page), null, 'a tap outside the notes leaves edit mode');
}

// Every command in ☰ has its icon beside it (2026-12-05: "a little bit easier than reading
// everything"); a choice inside a group keeps the icon's room, so the words line up.
async function assertSheetIcons(page) {
  const missing = await page.$$eval('#phone-sheet .phone-sheet-row, #phone-sheet .phone-sheet-buttons button', rows => rows
    .filter(row => row.closest('.phone-sheet-group') === null && row.querySelector('svg.phone-sheet-icon path') === null)
    .map(row => row.textContent.trim()));
  assert.deepEqual(missing, [], 'every command in ☰ has its icon');
}

// A row in ☰, opening its group first when it is in one (Move ›, Outline ›, Sort by ›).
async function tapSheetRow(page, selector) {
  const group = await page.$eval(`#phone-sheet ${selector}`, row => {
    const holder = row.closest('.phone-sheet-group');
    return holder !== null && holder.hidden ? holder.dataset.phoneGroupItems : null;
  });
  if (group !== null) await page.tap(`#phone-sheet [data-phone-group="${group}"]`);
  await page.tap(`#phone-sheet ${selector}`);
}

async function sheetActions(page) {
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  await assertSheetIcons(page);
  return page.$$eval('#phone-sheet [data-phone-note-action]', rows => rows.map(row => row.textContent.trim()));
}

// ☰ acts on the note being edited, with the desktop note menu's actions and no view options;
// with no note edited it offers the view options alone.
async function sheetNoteActionsCase(page) {
  await search(page, 'phonetest');
  const noodle = await noteSelector(page, 'Phone noodle machine');
  await tapNote(page, 'Phone noodle machine');
  const actions = await sheetActions(page);
  for (const label of ['Add Sibling Note', 'Add Child Note', 'Copy Note', 'Delete Note']) {
    assert.ok(actions.includes(label), `☰ offers ${label} for the edited note`);
  }
  const viewOptions = () => page.$$eval('#phone-sheet [data-phone-choice^="sort:"], #phone-sheet [data-phone-choice^="date:"], #phone-sheet [data-phone-choice^="files:"], #phone-sheet [data-phone-choice="untagged"], #phone-sheet .phone-sheet-heading', rows => rows.length);
  assert.equal(await viewOptions(), 0, 'editing, ☰ offers no sort order, Reverse, Date Range, Notes with Files or Untagged Notes');
  assert.equal(await page.$$eval('#phone-sheet [data-phone-choice="lock"], #phone-sheet [data-phone-choice="sign-out"]', rows => rows.length), 2, 'editing, ☰ still offers Lock and Sign Out');
  assert.equal(await editedNoteId(page), idOf(noodle), 'opening ☰ keeps the note edited');
  await tapSheetRow(page, '[data-phone-note-action="add-child"]');
  await waitQuiet(page);
  // The new child is drawn once its refresh has run.
  await page.waitForFunction(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    return state.isEditing && document.querySelector(`.note[data-note-id="${state.currentNoteId}"]`) !== null;
  });
  const child = await page.evaluate(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    return document.querySelector(`.note[data-note-id="${state.currentNoteId}"]`).dataset.parentId;
  });
  assert.equal(child, idOf(noodle), 'Add Child Note edits a new note under it');
  await page.keyboard.press('Escape');
  await waitQuiet(page);
  assert.deepEqual(await sheetActions(page), [], 'with no note edited, ☰ offers no note actions');
  assert(await viewOptions() > 0, 'with no note edited, ☰ offers the view options');
  await page.tap('#phone-sheet-backdrop');
  await waitQuiet(page);
}

// ☰'s Undo and Redo step through the saved changes, as Cmd+Z and Shift+Cmd+Z do: a deleted note
// comes back, and goes again. Offered on the notes only.
async function undoRedoCase(page) {
  await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const note = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(note.id, '<p>Phone undo target</p>', 'phoneundo');
  });
  await search(page, 'phoneundo');
  const shown = () => page.$$eval('#notes-container .note > .note-content', notes => notes.some(note => note.textContent.includes('Phone undo target')));
  assert.equal(await shown(), true, 'the note to delete is shown');
  await tapNote(page, 'Phone undo target');
  await sheetActions(page);
  await tapSheetRow(page, '[data-phone-note-action="delete"]');
  await waitQuiet(page);
  await page.waitForFunction(() => ![...document.querySelectorAll('#notes-container .note > .note-content')].some(note => note.textContent.includes('Phone undo target')));
  for (const [choice, isShown] of [['undo', true], ['redo', false], ['undo', true]]) {
    await page.tap('#phone-menu-button');
    await page.waitForSelector('#phone-sheet', {visible: true});
    await tapSheetRow(page, `[data-phone-choice="${choice}"]`);
    await waitQuiet(page);
    await page.waitForFunction(expected => [...document.querySelectorAll('#notes-container .note > .note-content')]
      .some(note => note.textContent.includes('Phone undo target')) === expected, {}, isShown);
    assert.equal(await shown(), isShown, `☰ ${choice}: the deleted note is ${isShown ? 'back' : 'gone again'}`);
  }
  await page.tap('#phone-folders-button');
  await waitForScreen(page, 'folders');
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  assert.equal(await page.$('#phone-sheet [data-phone-choice="undo"]'), null, 'off the notes, ☰ offers no Undo');
  await page.tap('#phone-sheet-backdrop');
  await page.tap('#phone-folders-button');
  await waitForScreen(page, 'notes');
}

// With a note edited, ☰ puts the keyboard away so the whole menu shows, and offers Indent and
// Outdent (the phone has no Cmd+arrows); picking one moves the note, keeps it edited and brings
// the keyboard back (2026-12-04, the maintainer: the keyboard covered the menu, and indenting
// needed it).
async function indentFromSheetCase(page) {
  await search(page, 'phonetest');
  const pair = await page.evaluate(() => {
    const note = [...document.querySelectorAll('#notes-container > .note')].find(element => element.previousElementSibling?.matches('.note'));
    return {id: note.dataset.noteId, text: note.querySelector(':scope > .note-content').textContent.trim(), above: note.previousElementSibling.dataset.noteId};
  });
  const selector = `.note[data-note-id="${pair.id}"]`;
  await tapNote(page, pair.text);
  assert.equal(await editedNoteId(page), pair.id, 'the tapped note is edited');
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  assert.equal(await page.evaluate(() => document.activeElement.closest('#notes-container') !== null), true, '☰ leaves the keyboard up: the focus stays in the note');
  assert.equal(await editedNoteId(page), pair.id, 'the note stays edited while ☰ is open');
  const parentOf = () => page.$eval(selector, note => note.dataset.parentId);
  for (const [action, label, parent] of [['indent', 'Indent', pair.above], ['outdent', 'Outdent', '']]) {
    if (action === 'outdent') {
      await page.tap('#phone-menu-button');
      await page.waitForSelector('#phone-sheet', {visible: true});
    }
    assert.ok((await page.$$eval('#phone-sheet [data-phone-note-action]', rows => rows.map(row => row.textContent.trim()))).includes(label), `☰ offers ${label}`);
    await watchFocusAtTapEnd(page);
    await tapSheetRow(page, `[data-phone-note-action="${action}"]`);
    await waitQuiet(page);
    await page.waitForFunction((wanted, under) => document.querySelector(wanted)?.dataset.parentId === under, {}, selector, parent);
    assert.equal(await editedNoteId(page), pair.id, `${label}: the note stays edited`);
    await assertKeyboardCame(page, selector, `${label} from ☰`);
  }
  await page.keyboard.press('Escape');
  await waitQuiet(page);
}

// The bar on the keyboard (agreed 2026-12-04). Chrome shows no iPhone keyboard, so one is made as
// iOS makes it: the page keeps its height, the visual viewport shrinks by the keyboard's height and
// says so with a resize.
const KEYBOARD_PX = 300;
// How often a size is looked at again to see that it holds still.
const STILL_LOOK_MS = 300;
// Less than a line: an indented note's box takes its new parent's inner spacing.
const NESTING_SHIFT_UNDER_PX = 10;

function showKeyboard(page, height) {
  return page.evaluate(covered => {
    const shown = window.visualViewport;
    if (covered === 0) {
      delete shown.height;
    } else {
      Object.defineProperty(shown, 'height', {configurable: true, get: () => window.innerHeight - covered});
    }
    shown.dispatchEvent(new Event('resize'));
  }, height);
}

// The bottom of the caret's line, measured as the browser draws it.
function caretLineBottom(page) {
  return page.evaluate(() => {
    const range = window.getSelection().getRangeAt(0).cloneRange();
    range.collapse(false);
    const lines = range.getClientRects();
    return Math.round(lines[lines.length - 1].bottom);
  });
}

async function barOnKeyboardCase(page) {
  await search(page, 'phonedepth');
  const height = await page.evaluate(() => window.innerHeight);
  const barBottom = async () => Math.round((await box(page, '#phone-bar')).bottom);
  const barTop = async () => Math.round((await box(page, '#phone-bar')).top);

  // A note high on the screen: the bar comes up onto the keyboard; the note stays where it is.
  await page.evaluate(() => window.scrollTo(0, 0));
  await settle(page);
  const high = await noteSelector(page, (await page.$$eval('#notes-container .note > .note-content', notes => notes.map(note => note.textContent.trim())))[0]);
  await page.tap(`${high} > .note-content`);
  await waitQuiet(page);
  const highTop = (await box(page, high)).top;
  const scrolledBefore = await page.evaluate(() => window.scrollY);
  await showKeyboard(page, KEYBOARD_PX);
  await settle(page);
  assert.equal(await barBottom(), height - KEYBOARD_PX, 'typing in a note, the bar sits right on top of the keyboard');
  assert.equal((await box(page, high)).top, highTop, 'a note high on the screen stays where it is');
  assert.equal(await page.evaluate(() => window.scrollY), scrolledBefore, 'nothing scrolls for a note already above the bar');

  // The keyboard goes: the bar goes back to the bottom; nothing else moves.
  await showKeyboard(page, 0);
  await settle(page);
  assert.equal(await barBottom(), height, 'the keyboard gone, the bar is back at the bottom');
  assert.equal((await box(page, high)).top, highTop, 'the keyboard gone, the note stays where it is');
  await page.keyboard.press('Escape');
  await waitQuiet(page);

  // A note low on the screen: its tapped line is kept just above the bar, no further.
  const low = await page.evaluate(level => {
    const note = [...document.querySelectorAll('#notes-container .note')]
      .find(element => element.querySelector(':scope > .note-content').textContent.trim().startsWith(`Depth ${level} `));
    const content = note.querySelector(':scope > .note-content');
    window.scrollBy(0, content.getBoundingClientRect().bottom - (window.innerHeight - 120));
    return note.dataset.noteId;
  }, DEPTH_LEVELS);
  await settle(page);
  const lowSelector = `.note[data-note-id="${low}"]`;
  const lowContent = await box(page, `${lowSelector} > .note-content`);
  await page.touchscreen.tap(lowContent.left + 40, lowContent.bottom - 8);
  await waitQuiet(page);
  assert.equal(await editedNoteId(page), low, 'the low note is edited');
  await showKeyboard(page, KEYBOARD_PX);
  await settle(page);
  const lowState = await page.evaluate(() => ({up: document.documentElement.classList.contains('phone-keyboard-up'), lift: document.documentElement.style.getPropertyValue('--phone-keyboard-lift'),
    scrollY: window.scrollY, focus: document.activeElement.className, vv: window.visualViewport.height, inner: window.innerHeight}));
  assert.equal(await caretLineBottom(page), await barTop(), `the line tapped low on the screen sits right above the bar (${JSON.stringify(lowState)})`);

  // Enter at the end: the new line is kept above the bar too, moved the least distance. Where
  // it lands depends on the line height (the fonts differ by system): behind the bar, the page
  // scrolls to put it exactly on the bar; above it, nothing scrolls.
  const scrolledBeforeNewLine = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  // A person pauses after Enter: the empty new line is drawn, and kept above the bar, before the
  // next letter (on a slow machine it was, and it went one line too far: GitHub, 2026-12-08).
  await settle(page);
  await page.keyboard.type('x');
  await settle(page);
  if (await page.evaluate(() => window.scrollY) !== scrolledBeforeNewLine) {
    assert.equal(await caretLineBottom(page), await barTop(), 'a new line typed behind the bar is brought right above it');
  } else {
    assert.ok(await caretLineBottom(page) <= await barTop(), 'a new line typed above the bar stays where it is, above the bar');
  }
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await showKeyboard(page, 0);
  await page.keyboard.press('Escape');
  await waitQuiet(page);

  // The search field: the bar rides the keyboard too.
  await page.focus('#search-input');
  await showKeyboard(page, KEYBOARD_PX);
  await settle(page);
  assert.equal(await barBottom(), height - KEYBOARD_PX, 'typing in the search, the bar sits on the keyboard');
  await showKeyboard(page, 0);
  await page.evaluate(() => document.activeElement.blur());
  await settle(page);

  // The AI chat box: the bar stays behind the keyboard, which the box sits on.
  await page.tap('#phone-ai-button');
  await waitForScreen(page, 'ai');
  await page.focus('#ai-chat-input');
  await showKeyboard(page, KEYBOARD_PX);
  await settle(page);
  assert.equal(await barBottom(), height, 'typing to the AI, the bar stays behind the keyboard');
  await showKeyboard(page, 0);
  await page.evaluate(() => document.activeElement.blur());
  await page.tap('#phone-ai-button');
  await waitForScreen(page, 'notes');
}

// ☰ with the keyboard up (agreed 2026-12-05): the keyboard stays and the menu opens on top of it;
// nothing on the page moves when it opens or closes; Move Up and Move Down swap the note with its
// neighbour and every other note stays exactly where it was; Indent leaves the note at its height.
// Before, the keyboard went down for ☰ and came back after, and the page shifted each time.
async function movesWithKeyboardCase(page) {
  // Three short notes of their own: the middle one moves past the last and back.
  await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    for (const text of ['Moves third', 'Moves second', 'Moves first']) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>${text}</p>`, 'phonemoves');
    }
  });
  await search(page, 'phonemoves');
  await page.evaluate(() => window.scrollTo(0, 0));
  await settle(page);
  const pair = await page.evaluate(() => {
    const notes = [...document.querySelectorAll('#notes-container > .note')];
    const second = notes.find(note => note.querySelector(':scope > .note-content').textContent.trim() === 'Moves second');
    return {id: second.dataset.noteId, next: second.nextElementSibling.dataset.noteId, above: second.previousElementSibling.dataset.noteId, text: 'Moves second'};
  });
  await settle(page);
  const tops = () => page.$$eval('#notes-container > .note', notes => Object.fromEntries(notes.map(note => [note.dataset.noteId, Math.round(note.getBoundingClientRect().top)])));
  const focusInNote = () => page.evaluate(() => document.activeElement.closest('#notes-container') !== null);
  await tapNote(page, pair.text);
  await showKeyboard(page, KEYBOARD_PX);
  await settle(page);
  // The opened note's tag bar settles in over a moment: measured once it holds still.
  const editedHeight = () => page.$eval(`.note[data-note-id="${pair.id}"]`, note => note.getBoundingClientRect().height);
  for (let last = -1, now = await editedHeight(); now !== last; last = now, now = await editedHeight()) {
    await holdFor(STILL_LOOK_MS, 'a stated time in which the height must hold still');
  }
  const before = await tops();
  const scrolled = await page.evaluate(() => window.scrollY);

  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  await settle(page);
  assert.equal(await focusInNote(), true, '☰ leaves the keyboard up');
  assert.equal(Math.round((await box(page, '#phone-sheet')).bottom), await page.evaluate(() => window.innerHeight) - KEYBOARD_PX, '☰ opens right on top of the keyboard');
  assert.deepEqual(await tops(), before, 'opening ☰ moves nothing on the page');
  await page.touchscreen.tap(page.viewport().width / 2, 10);
  await settle(page);
  assert.deepEqual(await tops(), before, 'closing ☰ moves nothing on the page');
  assert.equal(await focusInNote(), true, 'closing ☰ leaves the keyboard up');

  for (const [action, label] of [['move-down', 'Move Down'], ['move-up', 'Move Up']]) {
    const was = await tops();
    await page.tap('#phone-menu-button');
    await page.waitForSelector('#phone-sheet', {visible: true});
    await tapSheetRow(page, `[data-phone-note-action="${action}"]`);
    await waitQuiet(page);
    await settle(page);
    const now = await tops();
    const upper = action === 'move-down' ? pair.next : pair.id;
    const lower = action === 'move-down' ? pair.id : pair.next;
    const others = id => id !== pair.id && id !== pair.next;
    assert.deepEqual(Object.entries(now).filter(([id]) => others(id)), Object.entries(was).filter(([id]) => others(id)), `${label}: every other note stays exactly where it was`);
    assert.equal(now[upper], Math.min(was[pair.id], was[pair.next]), `${label}: the pair swaps, the upper one where the pair began`);
    assert.ok(now[lower] > now[upper], `${label}: the moved note is on the other side of its neighbour`);
    assert.equal(await page.evaluate(() => window.scrollY), scrolled, `${label}: the page does not scroll`);
    assert.equal(await editedNoteId(page), pair.id, `${label}: the note stays edited`);
    assert.equal(await focusInNote(), true, `${label}: the keyboard stays up`);
  }

  const textTop = () => page.$eval(`.note[data-note-id="${pair.id}"] > .note-content`, content => Math.round(content.getBoundingClientRect().top));
  const textAtIndent = await textTop();
  const aboveAtIndent = (await tops())[pair.above];
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  await tapSheetRow(page, '[data-phone-note-action="indent"]');
  await waitQuiet(page);
  await settle(page);
  // Indent nests the note in the one above: its box takes that note's inner spacing, a few pixels
  // (3 here), as on the desktop. Nothing scrolls and nothing above it moves.
  assert.ok(Math.abs(await textTop() - textAtIndent) < NESTING_SHIFT_UNDER_PX, `Indent: the note's text stays within the nesting's few pixels (${textAtIndent} → ${await textTop()})`);
  assert.equal(await page.evaluate(() => window.scrollY), scrolled, 'Indent: the page does not scroll');
  assert.equal((await tops())[pair.above], aboveAtIndent, 'Indent: the note above stays where it was');
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  await tapSheetRow(page, '[data-phone-note-action="outdent"]');
  await waitQuiet(page);
  await showKeyboard(page, 0);
  await page.keyboard.press('Escape');
  await waitQuiet(page);
}

// ☰'s order and its cue (2026-12-05, the maintainer, with the keyboard up and a short sheet: Undo
// and Redo "are taking up the valuable top", and "it's not immediately obvious ... that there are
// more options" below): the note's commands come first, Undo and Redo just above Lock and Sign
// Out; while more of the sheet is below its edge, a ⌄ shows there, gone at the end.
async function sheetOrderAndMoreCase(page) {
  await search(page, 'phonemoves');
  await tapNote(page, 'Moves second');
  await showKeyboard(page, KEYBOARD_PX);
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  await settle(page);
  const order = await page.evaluate(() => {
    const sheet = document.getElementById('phone-sheet');
    const tops = [...sheet.querySelectorAll('.phone-sheet-row, .phone-sheet-buttons')].filter(row => row.closest('.phone-sheet-group') === null);
    return tops.map(row => row.matches('.phone-sheet-buttons') ? [...row.querySelectorAll('[data-phone-choice]')].map(button => button.dataset.phoneChoice).join('+') : 'row');
  });
  assert.equal(order[0], 'row', '☰ starts with the note\'s commands');
  assert.deepEqual(order.slice(-2), ['undo+redo', 'lock+sign-out'], 'Undo and Redo sit just above Lock and Sign Out');
  const more = () => page.$eval('#phone-sheet', sheet => ({cue: getComputedStyle(sheet.querySelector('.phone-sheet-more')).display !== 'none',
    overflows: sheet.scrollHeight > sheet.clientHeight}));
  assert.deepEqual(await more(), {cue: true, overflows: true}, 'with more below the edge, ⌄ shows');
  await page.$eval('#phone-sheet', sheet => { sheet.scrollTop = sheet.scrollHeight; });
  await settle(page);
  assert.equal((await more()).cue, false, 'scrolled to the end, ⌄ goes');
  await page.touchscreen.tap(page.viewport().width / 2, 10);
  await settle(page);
  await showKeyboard(page, 0);
  await page.keyboard.press('Escape');
  await waitQuiet(page);

  // With nothing below the edge, no ⌄.
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  await settle(page);
  assert.deepEqual(await more(), {cue: false, overflows: false}, 'all of ☰ in view: no ⌄');
  await page.touchscreen.tap(page.viewport().width / 2, 10);
  await settle(page);
}

// What the phone is not offered, the server refuses it (phone_client.py).
async function refusedRoutesCase(page) {
  const status = await page.evaluate(async () => {
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    const response = await fetch('/api2/reminders', {method: 'POST', headers: buildSessionHeaders(true), body: '{}'});
    return response.status;
  });
  assert.equal(status, FORBIDDEN, 'a phone creating a reminder is refused');
}

// The sort order chosen in the sheet is the one shown, and its command has ended. When it never
// comes, the failure says what the page was doing: this wait timed out once in a whole-suite run
// (2026-11-22, turns just built) and passed in every run alone, so the next time must explain itself.
async function waitForSortMode(page, sortMode) {
  const doing = () => page.evaluate(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const turns = await import('/static/js/modules/mode-manager/services/turns.js');
    const sheet = document.getElementById('phone-sheet');
    return {
      sortMode: state.activeTabSortMode, isLoading: state.isLoading, isEditing: state.isEditing,
      modals: [...state.modalStack], commandBusy: CommandGate.isBusy(), turnTaken: turns.isTurnTaken(),
      turnRunning: turns.turnRunning(), sheetShown: sheet !== null && !sheet.hidden,
    };
  });
  const now = await pollUntil(doing, state => state.sortMode === sortMode && !state.isLoading, page.getDefaultTimeout());
  if (now.sortMode !== sortMode || now.isLoading) {
    throw new Error(`the sort order never became ${sortMode}: ${JSON.stringify(now)}`);
  }
}

async function sheetCase(page) {
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  const labels = await page.$$eval('#phone-sheet [data-phone-choice]', elements => elements.map(element => element.textContent.trim()));
  for (const label of ['Normal', 'Created', 'Reverse', 'Untagged Notes', 'Lock', 'Sign Out']) {
    assert(labels.some(text => text.startsWith(label)), `the sheet must offer ${label}`);
  }
  await tapSheetRow(page, '[data-phone-choice="sort:created"]');
  await waitForSortMode(page, 'created');
  await waitQuiet(page);
  assert.equal((await box(page, '#phone-sheet')).shown, false, 'picking an option closes the sheet');
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  await tapSheetRow(page, '[data-phone-choice="sort:normal"]');
  await waitForSortMode(page, 'normal');
  await waitQuiet(page);
  await fileSizeRowCase(page);
}

// File size is offered only while Notes with Files is on, and the text order reads Length.
async function fileSizeRowCase(page) {
  const offered = async () => {
    await page.tap('#phone-menu-button');
    await page.waitForSelector('#phone-sheet', {visible: true});
    const labels = await page.$$eval('#phone-sheet [data-phone-choice]', nodes => nodes.map(node => node.dataset.phoneChoice));
    const texts = await page.$$eval('#phone-sheet [data-phone-group-items="sort"] [data-phone-choice]', nodes => nodes.map(node => node.textContent.trim()));
    await page.tap('#phone-sheet-backdrop');
    await page.waitForSelector('#phone-sheet', {hidden: true});
    return {hasFileSize: labels.includes('sort:file-size'), texts};
  };
  const setFilter = kind => page.evaluate(async kind => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.setFileFilter(kind);
  }, kind);
  assert.deepEqual(await offered(), {hasFileSize: false, texts: ['Normal✓', 'Created', 'Updated', 'A–Z', 'Length', 'Reverse']});
  await setFilter('any');
  await waitQuiet(page);
  assert.deepEqual(await offered(), {hasFileSize: true, texts: ['Normal✓', 'Created', 'Updated', 'A–Z', 'Length', 'File size', 'Reverse']});
  await setFilter('none');
  await waitQuiet(page);
}

// Step 2 (phone-same-app.md §3): ＋ does what Enter does on the desktop with no note edited: a
// blank note at the top, in edit mode, with the search's tags; from a note being edited too, which
// is saved first.
async function addNoteCase(page) {
  await search(page, 'phonetest');
  await page.tap('#phone-add-button');
  await waitQuiet(page);
  const added = await page.evaluate(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    const first = document.querySelector('#notes-container .note');
    return {edited: state.isEditing ? state.currentNoteId : null, first: first.dataset.noteId,
      tags: first.querySelector('.note-tag-bar-input').value.trim()};
  });
  assert.equal(added.edited, added.first, '＋ edits a new note at the top');
  assert.equal(added.tags, 'phonetest', "the new note has the search's tags");
  await page.keyboard.type('Phone added thought');
  await page.tap('#phone-add-button');
  await waitQuiet(page);
  const saved = await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const answer = await NotesAPI.getFloatingNote(id, '');
    return answer.notes[id].content;
  }, added.edited);
  assert.ok(saved.includes('Phone added thought'), '＋ saves the note being edited first');
  const second = await page.evaluate(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    const first = document.querySelector('#notes-container .note');
    return {edited: state.currentNoteId, first: first.dataset.noteId, text: first.querySelector('.note-content').textContent.trim()};
  });
  assert.deepEqual(second, {edited: second.first, first: second.first, text: ''}, '＋ from an edited note edits a blank one at the top');
  await page.keyboard.press('Escape');
  await waitQuiet(page);
  await search(page, '');
}

// --- Step 4: one screen at a time, folders · notes · AI (phone-same-app.md §5, §5a, §5b; cases
// agreed 2026-11-28) -----------------------------------------------------------------------------

async function screenShown(page) {
  return page.evaluate(() => {
    for (const screen of ['folders', 'ai']) {
      if (document.body.classList.contains(`phone-screen-${screen}`)) return screen;
    }
    return 'notes';
  });
}

// How long the page gets to describe itself after a screen never showed.
const PAGE_REPORT_MS = 5000;

// What the page says of itself when a screen never showed (GitHub, Chrome, 2026-11-29: after
// the first swipe the page asked the server nothing for the whole wait, and nothing said why).
async function pageReport(page) {
  const asked = page.evaluate(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const middle = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
    return JSON.stringify({
      body: document.body.className, visibility: document.visibilityState, modals: state.modalStack.length,
      editing: state.currentNoteId, gateBusy: CommandGate.isBusy(),
      atMiddle: middle === null ? null : `${middle.tagName}#${middle.id}.${middle.className}`,
      scrollsSideways: [...document.querySelectorAll('*')].filter(element => element.contains(middle)
        && ['auto', 'scroll'].includes(getComputedStyle(element).overflowX) && element.scrollWidth > element.clientWidth)
        .map(element => `${element.tagName}#${element.id} ${element.scrollWidth}>${element.clientWidth}`),
    });
  });
  const silent = holdFor(PAGE_REPORT_MS, 'the time the page gets to describe itself').then(() => 'the page did not answer at all');
  return Promise.race([asked, silent]);
}

// Before the wait for a screen gives up (30 s), the page's report goes to the log.
const SCREEN_REPORT_AFTER_MS = 20000;

async function logPageReport(page, screen) {
  // The address first: a page that is no longer MetaList cannot give the report.
  console.log(`The ${screen} screen has not shown after ${SCREEN_REPORT_AFTER_MS} ms. The page is at ${page.url()}`);
  if (!page.url().startsWith('http')) return;
  console.log(`The page: ${await pageReport(page)}`);
}

async function waitForScreen(page, screen) {
  const report = setTimeout(() => { void logPageReport(page, screen); }, SCREEN_REPORT_AFTER_MS);
  try {
    await page.waitForFunction(wanted => {
      const others = ['folders', 'ai'].filter(name => name !== wanted);
      const isOtherShown = others.some(name => document.body.classList.contains(`phone-screen-${name}`));
      return !isOtherShown && (wanted === 'notes' || document.body.classList.contains(`phone-screen-${wanted}`));
    }, {}, screen);
  } finally {
    clearTimeout(report);
  }
  await waitQuiet(page);
  // The slide's end (250 ms, or at once with Reduce Motion).
  await waitForMotionEnded(page);
}

function barLabels(page) {
  return page.$$eval('#phone-bar button', buttons => buttons.map(button => button.getAttribute('aria-label')));
}

// The screen fills the page above the bar, edge to edge: its edges, and the ones it should have.
async function edgesAboveBar(page, selector) {
  const screen = await box(page, selector);
  const bar = await box(page, '#phone-bar');
  const width = page.viewport().width;
  return {actual: [screen.left, screen.right, screen.top, screen.bottom].map(Math.round), expected: [0, width, 0, Math.round(bar.top)]};
}

async function swipe(page, fromX, toX) {
  const y = page.viewport().height / 2;
  await page.touchscreen.touchStart(fromX, y);
  for (const step of SWIPE_STEPS) await page.touchscreen.touchMove(fromX + (toX - fromX) * step, y);
  await page.touchscreen.touchEnd();
}

async function barAndScreensCase(page) {
  await search(page, 'phonetest');
  assert.deepEqual(await barLabels(page), ['Folders', 'Menu', 'Add Note', 'AI Chat'], 'the bar on the notes: folders · ☰ · ＋ · AI');
  const scrollBefore = await page.evaluate(() => window.scrollY);
  await page.tap('#phone-folders-button');
  await waitForScreen(page, 'folders');
  const folders = await edgesAboveBar(page, '#virtual-folders');
  assert.deepEqual(folders.actual, folders.expected, 'the folders fill the screen above the bar');
  assert.deepEqual(await barLabels(page), ['Back to Notes', 'Menu', 'Add Note', 'AI Chat'], 'on the folders the folders button is the arrow back');
  await page.tap('#phone-folders-button');
  await waitForScreen(page, 'notes');
  assert.equal(await page.evaluate(() => window.scrollY), scrollBefore, 'back on the notes, they are where they were');
  await page.tap('#phone-ai-button');
  await waitForScreen(page, 'ai');
  const chat = await edgesAboveBar(page, '.ai-chat-panel');
  assert.deepEqual(chat.actual, chat.expected, 'the chat fills the screen above the bar');
  assert.deepEqual(await barLabels(page), ['Folders', 'Menu', 'Add Note', 'Back to Notes'], 'on the chat the AI button is the arrow back');
  const chatButtons = await page.$$eval('.ai-chat-panel button[id^="ai-chat-"]', buttons => buttons
    .filter(button => ['ai-chat-diagnostics-toggle', 'ai-chat-spend-toggle', 'ai-chat-export-history', 'ai-chat-debug', 'ai-chat-clear', 'ai-chat-settings', 'ai-chat-close'].includes(button.id))
    .filter(button => button.getClientRects().length > 0).map(button => button.id));
  assert.deepEqual(chatButtons, ['ai-chat-clear'], 'the chat on the phone keeps Clear Chat alone of its header buttons');
  await page.tap('#phone-folders-button');
  await waitForScreen(page, 'folders');
  await page.tap('#phone-ai-button');
  await waitForScreen(page, 'ai');
  await page.tap('#phone-ai-button');
  await waitForScreen(page, 'notes');
}

// A folder tapped slides back to the notes, showing it.
async function folderPickCase(page) {
  await search(page, '');
  await page.tap('#phone-folders-button');
  await waitForScreen(page, 'folders');
  await page.tap('#virtual-folders [data-virtual-folder="phonefolder/"] .virtual-folder-name');
  await waitForScreen(page, 'notes');
  assert.equal(await searchQuery(page), 'phonefolder/', 'the folder tapped is the search');
  await search(page, '');
}

// ＋ from the folders or the chat lands on the notes with a new note at the top, edited.
async function addFromScreensCase(page) {
  await search(page, 'phonetest');
  await page.tap('#phone-ai-button');
  await waitForScreen(page, 'ai');
  await page.tap('#phone-add-button');
  await waitForScreen(page, 'notes');
  const added = await page.evaluate(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    return {edited: state.currentNoteId, first: document.querySelector('#notes-container .note').dataset.noteId};
  });
  assert.equal(added.edited, added.first, '＋ from the chat edits a new note at the top of the notes');
  await page.keyboard.press('Escape');
  await waitQuiet(page);
}

// Leaving the notes while editing saves the note and leaves edit mode, as Escape does; ☰ off the
// notes offers the view options alone.
async function leaveWhileEditingCase(page) {
  await search(page, 'phonetest');
  await tapNote(page, 'Phone noodle machine');
  await page.tap('#phone-folders-button');
  await waitForScreen(page, 'folders');
  assert.equal(await editedNoteId(page), null, 'leaving the notes leaves edit mode');
  assert.deepEqual(await sheetActions(page), [], '☰ on the folders offers no note actions');
  await page.tap('#phone-sheet-backdrop');
  await page.tap('#phone-folders-button');
  await waitForScreen(page, 'notes');
}

// What the page lets the browser do with a sideways drag: whether one that scrolls nothing may
// go on to the browser (Back), on <html> and <body>, and which drags are the browser's at all.
function sidewaysDragRules(page) {
  return page.evaluate(() => ({
    overscroll: [document.documentElement, document.body].map(element => getComputedStyle(element).overscrollBehaviorX),
    browserDrags: getComputedStyle(document.documentElement).touchAction,
  }));
}

const ZOOMED_IN = 2;
const NOT_ZOOMED = 1;

// Zooms the page as a pinch does, and waits for MetaList to notice.
async function zoomTo(page, scale) {
  const browserSession = await page.createCDPSession();
  await browserSession.send('Emulation.setPageScaleFactor', {pageScaleFactor: scale});
  await browserSession.detach();
  await page.waitForFunction(isZoomed => document.documentElement.classList.contains('phone-zoomed') === isZoomed, {}, scale > NOT_ZOOMED);
}

// A swipe's start and end, given to the page itself and not through the browser. For the zoomed
// page only: there the browser takes a real drag to move over the page, and Chrome on Linux then
// keeps a touch point that never lifts (seen 2026-11-29: every later swipe counted two fingers).
async function sendSwipeToPage(page, fromX, toX) {
  await page.evaluate((startX, endX, y) => {
    const root = document.documentElement;
    const touchAt = x => new Touch({identifier: 1, target: root, clientX: x, clientY: y});
    root.dispatchEvent(new TouchEvent('touchstart', {bubbles: true, touches: [touchAt(startX)], changedTouches: [touchAt(startX)]}));
    root.dispatchEvent(new TouchEvent('touchend', {bubbles: true, touches: [], changedTouches: [touchAt(endX)]}));
  }, fromX, toX, page.viewport().height / 2);
}

// Zoomed in, a sideways drag is the browser's, to move over the enlarged page, and switches
// nothing; the swipes are back once the zoom is.
async function zoomedSwipeCase(page) {
  const width = page.viewport().width;
  await zoomTo(page, ZOOMED_IN);
  assert.equal((await sidewaysDragRules(page)).browserDrags, 'auto', 'zoomed in, every drag is the browser\'s');
  await sendSwipeToPage(page, width * SWIPE_TO, width * SWIPE_FROM);
  await holdFor(SLIDE_SETTLE_MS, 'a slide\'s time, in which no screen may switch');
  assert.equal(await screenShown(page), 'notes', 'zoomed in, a sideways drag switches nothing');
  await zoomTo(page, NOT_ZOOMED);
  assert.equal((await sidewaysDragRules(page)).browserDrags, 'pan-y pinch-zoom', 'the zoom gone, sideways drags are MetaList\'s again');
  // The same swipe, the zoom gone, does switch: it is one MetaList takes.
  await sendSwipeToPage(page, width * SWIPE_TO, width * SWIPE_FROM);
  await waitForScreen(page, 'ai');
  await swipe(page, width * SWIPE_FROM, width * SWIPE_TO);
  await waitForScreen(page, 'notes');
}

// Swipes go the way the screens sit; one inside something that scrolls sideways scrolls it. A
// swipe is never the browser's Back: Chrome on Linux, Windows and ChromeOS turns a sideways swipe
// that the page has not claimed into Back (GitHub, 2026-11-29: the first swipe left MetaList for
// the tab's blank first page).
async function swipeCase(page) {
  const width = page.viewport().width;
  const address = page.url();
  assert.deepEqual(await sidewaysDragRules(page), {overscroll: ['none', 'none'], browserDrags: 'pan-y pinch-zoom'},
    "a sideways drag is MetaList's swipe: the browser neither scrolls with it nor takes it as Back");
  await swipe(page, width * SWIPE_FROM, width * SWIPE_TO);
  await waitForScreen(page, 'folders');
  await swipe(page, width * SWIPE_TO, width * SWIPE_FROM);
  await waitForScreen(page, 'notes');
  await swipe(page, width * SWIPE_TO, width * SWIPE_FROM);
  await waitForScreen(page, 'ai');
  await swipe(page, width * SWIPE_FROM, width * SWIPE_TO);
  await waitForScreen(page, 'notes');
  await page.evaluate(() => {
    const wide = document.createElement('div');
    wide.id = 'phone-wide-test';
    wide.style.cssText = 'position:fixed;left:0;right:0;top:40%;height:20%;overflow-x:auto;z-index:5;background:#eee';
    wide.innerHTML = '<div style="width:300vw;height:10px"></div>';
    document.body.appendChild(wide);
  });
  await swipe(page, width * SWIPE_TO, width * SWIPE_FROM);
  await holdFor(SLIDE_SETTLE_MS, 'a slide\'s time, in which no screen may switch');
  assert.equal(await screenShown(page), 'notes', 'a swipe in something that scrolls sideways switches nothing');
  // Back to its left edge, and on past it: the swipe has nothing left to scroll.
  await swipe(page, width * SWIPE_FROM, width * SWIPE_TO);
  await swipe(page, width * SWIPE_FROM, width * SWIPE_TO);
  await holdFor(SLIDE_SETTLE_MS, 'a slide\'s time, in which no screen may switch and the page may not be left');
  assert.equal(page.url(), address, 'no swipe leaves MetaList');
  assert.equal(await screenShown(page), 'notes', 'a swipe past the edge of something that scrolls sideways switches nothing');
  await page.evaluate(() => document.getElementById('phone-wide-test').remove());
  await zoomedSwipeCase(page);
}

// The step between levels: on the phone each level of a note moves its text 12px right, not the
// desktop's 55px. Fixed (2026-12-04): for a day a pinch on the notes changed it and the phone kept
// it, until a pinch had flattened every level; a pinch is the browser's zoom again, and a step a
// phone kept then is cleared.
const PHONE_STEP_PX = 12;
const DEPTH_LEVELS = 6;
const PHONE_NOTE_RIGHT_EDGE_PX = 5;
const DEPTH_FILLER_NOTES = 8;
const KEPT_STEP_KEY = 'metalist.phone.level_step';
const FINGERS_NEAR_PX = 60;
const FINGERS_FAR_PX = 340;

async function seedDepthNotes(page) {
  await page.evaluate(async (levels, fillers) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const words = 'with enough words in it that its line wraps on a phone, and wraps again when the step changes';
    let parent = (await NotesAPI.createNote(null, '')).id;
    await NotesAPI.saveNoteAtCurrentRevision(parent, `<p>Depth 0 ${words}</p>`, 'phonedepth');
    for (let level = 1; level <= levels; level++) {
      const child = await NotesAPI.createChild(parent, '');
      await NotesAPI.saveNoteAtCurrentRevision(child.id, `<p>Depth ${level} ${words}</p>`, '');
      parent = child.id;
    }
    // Above the deep note (a new note goes on top), so the page can scroll both ways around it.
    for (let filler = 0; filler < fillers; filler++) {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>Depth filler ${filler} ${words}</p>`, 'phonedepth');
    }
  }, DEPTH_LEVELS, DEPTH_FILLER_NOTES);
}

// Where each level's box and text start, from Depth 0 down, and where the boxes end.
function depthLevels(page) {
  return page.evaluate(levels => {
    const found = [];
    for (let level = 0; level <= levels; level++) {
      const note = [...document.querySelectorAll('#notes-container .note')]
        .find(element => element.querySelector(':scope > .note-content').textContent.trim().startsWith(`Depth ${level} `));
      const content = note.querySelector(':scope > .note-content');
      const noteBox = note.getBoundingClientRect();
      found.push({left: noteBox.left, right: noteBox.right,
        text: content.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(content).paddingLeft)});
    }
    return found;
  }, DEPTH_LEVELS);
}

// To a hundredth of a pixel: layout sums lengths in floating point.
const HUNDREDTHS = 100;

function hundredths(length) {
  return Math.round(length * HUNDREDTHS) / HUNDREDTHS;
}

function stepsBetween(levels) {
  return levels.slice(1).map((level, index) => hundredths(level.text - levels[index].text));
}


async function assertStep(page, step, label) {
  const levels = await depthLevels(page);
  assert.deepEqual(stepsBetween(levels), Array(DEPTH_LEVELS).fill(step), `${label}: each level's text ${step}px right of its parent's`);
  assert.deepEqual(levels.slice(1).map((level, index) => hundredths(level.left - levels[index].left)), Array(DEPTH_LEVELS).fill(step),
    `${label}: each level's box ${step}px right of its parent's`);
  // Each level ends where its parent's text area does: the parent's 4px right padding and 1px
  // border in from its right edge, whatever the step.
  assert.deepEqual(levels.slice(1).map((level, index) => hundredths(levels[index].right - level.right)), Array(DEPTH_LEVELS).fill(PHONE_NOTE_RIGHT_EDGE_PX),
    `${label}: each level ends ${PHONE_NOTE_RIGHT_EDGE_PX}px in from its parent's right edge`);
}

// Two fingers given to the page itself (a real pinch would zoom the browser): they change nothing.
function twoFingersOnDepthNote(page, fromGap, toGap) {
  return page.evaluate((anchorLevel, from, to) => {
    const note = [...document.querySelectorAll('#notes-container .note')]
      .find(element => element.querySelector(':scope > .note-content').textContent.trim().startsWith(`Depth ${anchorLevel} `));
    const target = note.querySelector(':scope > .note-content');
    const rect = target.getBoundingClientRect();
    const fingers = gap => [1, 2].map(identifier => new Touch({identifier, target,
      clientX: rect.left + rect.width / 2 + (identifier === 1 ? -gap / 2 : gap / 2), clientY: rect.top + rect.height / 2}));
    const send = (type, touches) => target.dispatchEvent(new TouchEvent(type, {bubbles: true, cancelable: true, touches, changedTouches: touches}));
    send('touchstart', fingers(from));
    send('touchmove', fingers(to));
    send('touchend', []);
  }, DEPTH_LEVELS / 2, fromGap, toGap);
}

async function levelStepCase(page) {
  // A phone that kept a step from the day a pinch set it: 0, every level flush left.
  await page.evaluate(key => window.localStorage.setItem(key, '0'), KEPT_STEP_KEY);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitQuiet(page);
  await seedDepthNotes(page);
  await search(page, 'phonedepth');
  await assertStep(page, PHONE_STEP_PX, 'a step kept from a pinch');
  assert.equal(await page.evaluate(key => window.localStorage.getItem(key), KEPT_STEP_KEY), null, 'the kept step is cleared');
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('notes-container')).touchAction), 'auto',
    'a pinch on the notes is the browser\'s zoom');
  for (const [label, fromGap, toGap] of [['pinched in', FINGERS_FAR_PX, FINGERS_NEAR_PX], ['spread out', FINGERS_NEAR_PX, FINGERS_FAR_PX]]) {
    await twoFingersOnDepthNote(page, fromGap, toGap);
    await settle(page);
    await assertStep(page, PHONE_STEP_PX, `two fingers ${label} on the notes`);
  }
  await search(page, '');
}

// A finger has no hover: touches in the chat show no privacy preview (the notes it would send,
// lit up while the mouse is over the chat), and Safari's way of sending them stops nothing. On an
// iPhone (2026-12-04) a second tap in the chat sent "pointerenter" again with no "pointerleave"
// between, and the second "hovered" stopped MetaList with a redundant state change.
//
// The chat offers its models on the phone, whatever the desktop's Show Chat says: the phone shows
// the chat either way, and with Show Chat off it had never asked for them ("No models", Send dim;
// the same iPhone, 2026-12-04).
const MODELS_WAIT_MS = 5000;

async function chatTouchCase(page) {
  await search(page, 'phonetest');
  assert.equal(await page.$eval('body', body => body.classList.contains('pref-show-ai-chat')), false,
    'the desktop\'s Show Chat is off here, as by default');
  await page.tap('#phone-ai-button');
  await waitForScreen(page, 'ai');
  const models = await page.evaluate(waitMs => new Promise(resolve => {
    const startedAt = performance.now();
    const look = () => {
      const offered = [...document.getElementById('ai-chat-model').options].map(option => option.textContent);
      if (!offered.includes('No models') || performance.now() - startedAt > waitMs) {
        resolve(offered);
        return;
      }
      requestAnimationFrame(look);
    };
    look();
  }), MODELS_WAIT_MS);
  assert(models.length > 0 && !models.includes('No models'), `the chat on the phone offers its models, not ${JSON.stringify(models)}`);
  const errors = [];
  const collect = error => errors.push(error.message);
  page.on('pageerror', collect);
  try {
    await page.evaluate(() => {
      const panel = document.querySelector('.ai-chat-panel');
      const send = type => panel.dispatchEvent(new PointerEvent(type, {pointerType: 'touch', isPrimary: true}));
      send('pointerenter');
      send('pointerenter');
      send('pointerleave');
      send('pointerleave');
    });
    await settle(page);
  } finally {
    page.off('pageerror', collect);
  }
  assert.deepEqual(errors, [], 'touches in the chat, as Safari sends them, stop nothing');
  assert.equal(await page.$$eval('.note.cloud-ai-private-preview', notes => notes.length), 0, 'a touch lights up no notes');
  await page.tap('#phone-ai-button');
  await waitForScreen(page, 'notes');
}

// Safari's Share button runs Safari's own script in the page, and an error there reaches the page
// muted ("Script error.", nothing else): it showed the red fatal bar on an iPhone (2026-12-04).
// The search bar floats at the top of the screen however far the notes are scrolled.
async function searchBarPinnedCase(page) {
  await search(page, 'phonedepth');
  const barTop = () => page.$eval('.controls', element => element.getBoundingClientRect().top);
  const pinnedTop = await page.$eval('.controls', element => Number.parseFloat(getComputedStyle(element).top));
  for (const [label, where] of [['scrolled a little', 'one screen'], ['scrolled to the bottom', 'bottom']]) {
    await page.evaluate(to => window.scrollTo(0, to === 'bottom' ? document.documentElement.scrollHeight : window.innerHeight), where);
    await settle(page);
    assert(await page.evaluate(() => window.scrollY) > pinnedTop, `${label}: the notes scrolled`);
    assert.equal(await barTop(), pinnedTop, `${label}: the search bar stays at the top of the screen`);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await settle(page);
}

async function shareSheetErrorCase(page) {
  await page.evaluate(() => window.dispatchEvent(new ErrorEvent('error', {message: 'Script error.', filename: '', lineno: 0, colno: 0, error: null})));
  await settle(page);
  assert.equal(await page.$('#fatal-error-overlay'), null, 'an error in a script not the page\'s own shows no fatal error');
}

// Reduce Motion: every switch is instant. The phone always opens on the notes.
async function reduceMotionAndStartCase(page) {
  await page.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
  const duration = await page.$eval('#app', element => getComputedStyle(element).transitionDuration);
  assert.equal(duration, '0s', 'with Reduce Motion the screens switch at once');
  await page.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'no-preference'}]);
  await page.tap('#phone-folders-button');
  await waitForScreen(page, 'folders');
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await waitQuiet(page);
  assert.equal(await screenShown(page), 'notes', 'the phone opens on the notes');
}

// Step 5 (§5): a tap on an answer opens Copy Response and Save as Note at the finger; Save as
// Note makes the answer a note at the top, with the search's tags and the answer's, and shows it.
async function answerMenuCase(page) {
  await search(page, 'phonetest');
  await page.tap('#phone-ai-button');
  await waitForScreen(page, 'ai');
  await page.waitForFunction(async () => {
    const {AiChatPanel} = await import('/static/js/modules/ai-chat/ai-chat-panel-controller.js');
    return AiChatPanel._liveMark !== '';
  });
  await waitQuiet(page);
  await page.evaluate(async () => {
    const {AiChatPanel} = await import('/static/js/modules/ai-chat/ai-chat-panel-controller.js');
    AiChatPanel._messages.push({
      id: 'phone-answer-fixture', role: 'assistant', status: 'complete',
      content: 'An answer to save.', rendered_content: '<p>An answer to save.</p><p><a href="https://example.com">Example link</a></p>',
      thinking: '', rendered_thinking: '', error: '', provider: 'openai', model: 'gpt-5.6-luna', visibility: 'sent', activities: [],
    });
    AiChatPanel._render({shouldScrollToBottom: true});
    // The server's copy of an answer planted here: what Copy Response would get.
    AiChatPanel.responseAsNote = async () => ({html: '<p>An answer to save.</p>', tags: '@ai'});
  });
  await page.tap('[data-message-id="phone-answer-fixture"] p');
  await page.waitForSelector('.context-menu.is-visible button', {visible: true});
  const labels = await page.$$eval('.context-menu.is-visible button', buttons => buttons
    .filter(button => button.getClientRects().length).map(button => button.textContent.trim()));
  assert.deepEqual(labels, ['Copy Response', 'Save as Note'], 'a tap on an answer offers Copy Response and Save as Note');
  const saved = await page.$$eval('.context-menu.is-visible button', buttons => buttons.find(button => button.textContent.trim() === 'Save as Note').getBoundingClientRect().toJSON());
  await page.touchscreen.tap(saved.x + saved.width / 2, saved.y + saved.height / 2);
  await waitForScreen(page, 'notes');
  await page.waitForFunction(() => document.querySelector('#notes-container .note > .note-content')?.textContent.trim() === 'An answer to save.');
  const top = await page.$eval('#notes-container .note', note => note.dataset.noteTags);
  assert.equal(top, 'phonetest @ai', "the saved answer has the search's tags and the answer's");
  assert.equal(await editedNoteId(page), null, 'the saved answer is shown, not opened for editing');
  await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(document.querySelector('#notes-container .note').dataset.noteId);
  });
  await search(page, '');
}

// Step 6 (§6): a password is the desktop's row: eight dots and a faint eye after them; a tap on the
// dots copies it and the dots stay; the eye shows it until the next tap.
async function passwordCase(page) {
  await search(page, 'phonepassword');
  const value = '#notes-container .meta-credential-password .meta-credential-value';
  await page.waitForSelector(`${value} + .meta-value-buttons [data-value-action="show"]`);
  assert.equal(await page.$eval(value, element => element.textContent.trim()), '••••••••', 'a password shows as eight dots');
  const eyeOpacity = await page.$eval(`${value} + .meta-value-buttons [data-value-action="show"]`, eye => Number(getComputedStyle(eye).opacity));
  assert(eyeOpacity > 0, 'the eye is always there, faint, with no hover needed');
  await page.tap(value);
  await waitQuiet(page);
  assert.equal(await page.$eval(value, element => element.classList.contains('meta-credential-copied')), true, 'a tap on the dots copies the password');
  assert.equal(await editedNoteId(page), null, 'copying does not open the note');
  assert.equal(await page.$eval(value, element => element.textContent.trim()), '••••••••', 'the dots stay after copying');
  await page.tap(`${value} + .meta-value-buttons [data-value-action="show"]`);
  await waitQuiet(page);
  assert.equal(await page.$eval(value, element => element.textContent.trim()), 'phone-secret-42', 'the eye shows the password');
  const bar = await box(page, '#phone-bar');
  await page.touchscreen.tap(page.viewport().width / 2, bar.top - OUTSIDE_TAP_ABOVE_BAR_PX);
  await waitQuiet(page);
  assert.equal(await page.$eval(value, element => element.textContent.trim()), '••••••••', 'the next tap hides it again');
  await search(page, '');
}

// Step 7 (§3): while a note is edited, ☰ offers Attach File…; the file picked (a photo, from the
// camera or the library on a phone) attaches to the note as on the desktop.
async function attachFileCase(page) {
  await search(page, 'phonetest');
  const noodle = await noteSelector(page, 'Phone noodle machine');
  await tapNote(page, 'Phone noodle machine');
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet [data-phone-attach]', {visible: true});
  const [chooser] = await Promise.all([page.waitForFileChooser(), page.tap('#phone-sheet [data-phone-attach]')]);
  const photo = join(tmpdir(), `phone-photo-${process.pid}.png`);
  writeFileSync(photo, Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64'));
  await chooser.accept([photo]);
  await page.waitForFunction(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    return !state.isLoading && !state.isDirty && state.currentContent.includes('![[');
  });
  rmSync(photo);
  await page.keyboard.press('Escape');
  await waitQuiet(page);
  await page.waitForFunction(selector => document.querySelector(`${selector} > .note-content img`) !== null, {}, noodle);
  await search(page, '');
}

async function noMenuCase(page) {
  const selector = await noteSelector(page, 'Phone noodle machine');
  await page.$eval(`${selector} > .note-content`, element => {
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: rect.left + 4, clientY: rect.top + 4}));
  });
  await settle(page);
  const hasMenu = await page.evaluate(() => [...document.querySelectorAll('.context-menu')].some(element => element.getClientRects().length > 0));
  assert.equal(hasMenu, false, 'a long press opens no menu on the phone');
}

// The phone layout comes from CSS alone, so the first paint, before any script runs, already
// hides the desktop's controls (a phone once showed them until the app had started).
async function firstPaintCase(browser, origin) {
  const bare = await browser.newPage();
  try {
    await bare.setViewport(PHONE);
    // No script runs: every script is refused, which the page's only scripts (no inline
    // ones) are. Not setJavaScriptEnabled, which Puppeteer has only for Chrome.
    await bare.setRequestInterception(true);
    bare.on('request', request => {
      if (new URL(request.url()).pathname.endsWith('.js')) void request.abort();
      else void request.continue();
    });
    await bare.goto(origin, {waitUntil: 'load'});
    for (const hidden of ['.global-controls']) {
      assert.equal(await bare.$eval(hidden, element => element.getClientRects().length), 0,
        `${hidden} must be hidden from the first paint`);
    }
  } finally {
    await bare.close();
  }
}

// A narrow window on a computer is not a phone: with a mouse, the desktop layout stays, however
// narrow the window (a narrow window once lost its controls and its editing).
async function narrowDesktopCase(browser, origin) {
  const desktop = await browser.newPage();
  try {
    await desktop.setViewport({width: PHONE.width, height: PHONE.height});
    await desktop.goto(origin);
    await desktop.waitForSelector('[data-app-ready="true"]');
    await waitQuiet(desktop);
    assert.equal(await desktop.$eval('body', body => body.classList.contains('phone-layout')), false,
      'a narrow window with a mouse must keep the desktop layout');
    assert.equal((await box(desktop, '#phone-bar')).shown, false, 'a narrow window with a mouse shows no phone bar');
    assert.equal((await box(desktop, '.global-controls')).shown, true, 'a narrow window with a mouse keeps its controls');
  } finally {
    await desktop.close();
  }
}

// Lock and Sign Out log out (each vault has its own address, so the vault stays picked).
// The login screen is the login screen alone: no bottom bar under it (2026-12-04, an iPhone after
// a restart showed folders · ☰ · ＋ · AI below the password field).
async function loginScreenCase(page) {
  const barShown = () => page.$eval('#phone-bar', bar => bar.getClientRects().length > 0);
  assert.equal(await barShown(), true, 'signed in, the bottom bar shows');
  await page.evaluate(() => window.Auth._showLoginScreen());
  await page.waitForFunction(() => getComputedStyle(document.getElementById('login-page')).display !== 'none');
  assert.equal(await barShown(), false, 'the login screen shows no bottom bar');
  await page.evaluate(() => window.Auth.revealMainApp());
  await page.waitForFunction(() => getComputedStyle(document.getElementById('login-page')).display === 'none');
  assert.equal(await barShown(), true, 'signed in again, the bottom bar is back');
  await waitQuiet(page);
}

// Lock and Sign Out send their logout within this.
const LOGOUT_SENT_WITHIN_MS = 5000;

async function signOutCase(page) {
  for (const choice of ['lock', 'sign-out']) {
    let isLogoutSent = false;
    const watch = request => {
      if (request.url().endsWith('/auth/logout') && request.method() === 'POST') {
        page.off('request', watch);
        isLogoutSent = true;
      }
    };
    page.on('request', watch);
    await page.tap('#phone-menu-button');
    await page.waitForSelector('#phone-sheet', {visible: true});
    // Logging out reloads the page.
    const reloaded = page.waitForNavigation({waitUntil: 'load'});
    await tapSheetRow(page, `[data-phone-choice="${choice}"]`);
    const sent = await pollUntil(() => isLogoutSent, isSent => isSent, LOGOUT_SENT_WITHIN_MS);
    assert.equal(sent, true, `${choice} must log out`);
    await reloaded;
    await page.waitForSelector('[data-app-ready="true"]');
    await waitQuiet(page);
  }
}

export async function checkPhone(browser, page, origin) {
  await seedNotes(page);
  const phone = await browser.newPage();
  const failures = [];
  try {
    try {
      await firstPaintCase(browser, origin);
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push(`first paint: ${error.message}`);
      console.log(`FAIL first paint: ${error.message}`);
    }
    try {
      await narrowDesktopCase(browser, origin);
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push(`narrow desktop window: ${error.message}`);
      console.log(`FAIL narrow desktop window: ${error.message}`);
    }
    await phone.setViewport(PHONE);
    await phone.goto(origin);
    await phone.waitForSelector('[data-app-ready="true"]');
    await waitQuiet(phone);
    const cases = [
      ['layout', layoutCase], ['fields and the search bar', fieldsAndSearchBarCase], ['the search bar in every theme', searchBarColorsCase], ['search as text', searchTextCase], ['tag bar as text', tagBarTextCase],
      ['search contexts', searchContextsCase], ['tapping edits', tapEditsCase], ['a tap iOS takes as a hover', hoverOnlyTapCase],
      ['☰ acts on the note', sheetNoteActionsCase], ['indent from ☰', indentFromSheetCase], ['moves with the keyboard up', movesWithKeyboardCase], ['☰ order and more below', sheetOrderAndMoreCase], ['undo and redo', undoRedoCase], ['refused routes', refusedRoutesCase],
      ['menu sheet', sheetCase], ['＋ adds a note', addNoteCase],
      ['bar and screens', barAndScreensCase], ['a folder tapped', folderPickCase], ['＋ from the screens', addFromScreensCase],
      ['leaving the notes while editing', leaveWhileEditingCase], ['swipes', swipeCase], ['the step between levels', levelStepCase], ['the search bar stays at the top', searchBarPinnedCase], ['the bar on the keyboard', barOnKeyboardCase], ['touches in the chat', chatTouchCase], ['an error in the share sheet', shareSheetErrorCase], ['answer menu', answerMenuCase], ['passwords', passwordCase], ['attach a photo', attachFileCase], ['Reduce Motion and start', reduceMotionAndStartCase],
      ['no long-press menu', noMenuCase],
      ['the login screen', loginScreenCase],
      // Last: it reloads the page.
      ['lock and sign out', signOutCase],
    ];
    for (const [label, run] of cases) {
      try {
        await run(phone);
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failures.push(`${label}: ${error.message}`);
        console.log(`FAIL ${label}: ${error.message}`);
        for (let press = 0; press < ESCAPES_AFTER_A_FAILURE; press++) await phone.keyboard.press('Escape');
        await phone.reload();
        await phone.waitForSelector('[data-app-ready="true"]');
        await waitQuiet(phone);
      }
    }
  } finally {
    await phone.close();
  }
  if (failures.length > 0) throw new assert.AssertionError({message: failures.join('\n')});
}
