import assert from 'node:assert/strict';

// The phone (docs/ui/phone.md; docs/ready-to-build/phone-same-app.md): under 640 px with touch,
// the search bar on top with term and view pills, rows below without tag chips, a bottom bar with
// the menu sheet and capture; a tap edits a note and ☰ acts on it.

const PHONE = {width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 3};
const FRAMES_TO_SETTLE = 3;
const EDGE_PX = 1;
// A tap this far above the bottom bar lands below the notes, outside them.
const OUTSIDE_TAP_ABOVE_BAR_PX = 40;
const FORBIDDEN = 403;
// Escape presses and a reload that clear whatever a failed case left behind.
const ESCAPES_AFTER_A_FAILURE = 2;

async function settle(page) {
  await page.evaluate(frames => new Promise(resolve => {
    const step = left => (left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
    step(frames);
  }), FRAMES_TO_SETTLE);
}

async function waitQuiet(page) {
  await page.waitForFunction(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    return !state.isLoading && !CommandGate.isBusy();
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

async function noteSelector(page, text) {
  const ids = await page.evaluate(wanted => [...document.querySelectorAll('.note')]
    .filter(element => element.querySelector(':scope > .note-content')?.textContent.trim() === wanted)
    .map(element => element.dataset.noteId), text);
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
  const capture = await box(page, '#phone-capture-button');
  assert(menu.right < viewport.width / 2, 'the menu button must sit at the left');
  assert(capture.left > viewport.width / 2, 'the capture button must sit at the right');
  for (const hidden of ['#tab-hover-zone', '.global-controls']) {
    assert.equal((await box(page, hidden)).shown, false, `${hidden} must be hidden on the phone`);
  }
  const row = await box(page, '.search-input-row');
  assert(row.left >= 0 && row.right <= viewport.width, 'the search bar must fit the screen');
  const hasRowChips = await page.$$eval('.note-tags', elements => elements.some(element => element.getClientRects().length > 0));
  assert.equal(hasRowChips, false, 'rows must show no tag chips');
  const toggle = await box(page, `${await noteSelector(page, 'Phone ramen experiments')} > .note-collapse-toggle`);
  assert(toggle.left >= 0, 'the expand arrow must be on screen');
  const lastNoteBottom = await page.evaluate(() => {
    const notes = [...document.querySelectorAll('#notes-container .note')];
    const container = document.getElementById('notes-container').getBoundingClientRect();
    return {containerBottom: container.bottom, scrollHeight: document.scrollingElement.scrollHeight, notes: notes.length};
  });
  assert(lastNoteBottom.notes > 0, 'the list must show notes');
}

async function searchPillsCase(page) {
  await search(page, 'phonetest -journal');
  const pills = await page.$$eval('.phone-search-pills .phone-search-pill',
    elements => elements.map(element => [element.dataset.term, element.classList.contains('is-exclusion')]));
  assert.deepEqual(pills, [['phonetest', false], ['-journal', true]], 'each term must show as a pill');
  assert.equal((await box(page, '#search-input')).shown, false, 'the typed text hides behind its pills');
  await page.tap('.phone-search-pill[data-term="-journal"] .phone-search-pill-remove');
  await page.waitForFunction(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    return state.searchQuery === 'phonetest' && !state.isLoading;
  });
  await waitQuiet(page);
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
async function tapEditsCase(page) {
  await search(page, 'phonetest');
  const noodle = await noteSelector(page, 'Phone noodle machine');
  const before = (await box(page, noodle)).top;
  await tapNote(page, 'Phone noodle machine');
  assert.equal(await editedNoteId(page), idOf(noodle), 'a tap edits the note');
  assert.equal((await box(page, noodle)).top, before, 'the tapped note stays where it was');
  const tags = await page.$eval(`${noodle} .note-tag-bar-input`, input => input.value);
  assert.equal(tags.trim(), 'phonetest kitchen', "the note's tags show while it is edited");
  const ramen = await noteSelector(page, 'Phone ramen experiments');
  await tapNote(page, 'Phone ramen experiments');
  assert.equal(await editedNoteId(page), idOf(ramen), 'a tap on another note edits that one');
  const viewport = page.viewport();
  const bar = await box(page, '#phone-bar');
  await page.touchscreen.tap(viewport.width / 2, bar.top - OUTSIDE_TAP_ABOVE_BAR_PX);
  await waitQuiet(page);
  assert.equal(await editedNoteId(page), null, 'a tap outside the notes leaves edit mode');
}

async function sheetActions(page) {
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  return page.$$eval('#phone-sheet [data-phone-note-action]', rows => rows.map(row => row.textContent.trim()));
}

// ☰ acts on the note being edited, with the desktop note menu's actions, then the view options;
// with no note edited it offers the view options alone.
async function sheetNoteActionsCase(page) {
  await search(page, 'phonetest');
  const noodle = await noteSelector(page, 'Phone noodle machine');
  await tapNote(page, 'Phone noodle machine');
  const actions = await sheetActions(page);
  for (const label of ['Add Sibling Note', 'Add Child Note', 'Copy Note', 'Delete Note']) {
    assert.ok(actions.includes(label), `☰ offers ${label} for the edited note`);
  }
  assert.equal(await page.$eval('#phone-sheet', sheet => sheet.textContent.includes('Sort order')), true, '☰ still offers the view options');
  assert.equal(await editedNoteId(page), idOf(noodle), 'opening ☰ keeps the note edited');
  await page.tap('#phone-sheet [data-phone-note-action="add-child"]');
  await waitQuiet(page);
  const child = await page.evaluate(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    return document.querySelector(`.note[data-note-id="${state.currentNoteId}"]`).dataset.parentId;
  });
  assert.equal(child, idOf(noodle), 'Add Child Note edits a new note under it');
  await page.keyboard.press('Escape');
  await waitQuiet(page);
  assert.deepEqual(await sheetActions(page), [], 'with no note edited, ☰ offers no note actions');
  await page.tap('#phone-sheet-backdrop');
  await waitQuiet(page);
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

const LOOK_AGAIN_MS = 50;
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
  const startedAt = Date.now();
  for (;;) {
    const now = await doing();
    if (now.sortMode === sortMode && !now.isLoading) return;
    if (Date.now() - startedAt > page.getDefaultTimeout()) {
      throw new Error(`the sort order never became ${sortMode}: ${JSON.stringify(now)}`);
    }
    await new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS));
  }
}

async function sheetCase(page) {
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  const labels = await page.$$eval('#phone-sheet [data-phone-choice]', elements => elements.map(element => element.textContent.trim()));
  for (const label of ['Normal', 'Created', 'Reverse', 'Untagged Notes', 'Lock', 'Sign Out']) {
    assert(labels.some(text => text.startsWith(label)), `the sheet must offer ${label}`);
  }
  await page.tap('#phone-sheet [data-phone-choice="sort:created"]');
  await waitForSortMode(page, 'created');
  await waitQuiet(page);
  assert.equal((await box(page, '#phone-sheet')).shown, false, 'picking an option closes the sheet');
  await page.tap('#phone-menu-button');
  await page.waitForSelector('#phone-sheet', {visible: true});
  await page.tap('#phone-sheet [data-phone-choice="sort:normal"]');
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
    const texts = await page.$$eval('#phone-sheet [data-phone-group-items="sort-more"] [data-phone-choice]', nodes => nodes.map(node => node.textContent.trim()));
    await page.tap('#phone-sheet-backdrop');
    await page.waitForSelector('#phone-sheet', {hidden: true});
    return {hasFileSize: labels.includes('sort:file-size'), texts};
  };
  const setFilter = kind => page.evaluate(async kind => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.setFileFilter(kind);
  }, kind);
  assert.deepEqual(await offered(), {hasFileSize: false, texts: ['Updated', 'A–Z', 'Length']});
  await setFilter('any');
  await waitQuiet(page);
  assert.deepEqual(await offered(), {hasFileSize: true, texts: ['Updated', 'A–Z', 'Length', 'File size']});
  await setFilter('none');
  await waitQuiet(page);
}

async function saveButtonState(page) {
  return page.$eval('#phone-capture-save', button => ({disabled: button.disabled, title: button.title}));
}

// Cancel and Save side by side at the lower right of the sheet, as in the mock, with the
// shared dialog row's markup (action-row.js): exact edges, no tolerance.
async function captureRowCase(page) {
  const row = await page.$eval('#phone-capture .dialog-actions', element => {
    const content = element.closest('.phone-capture-content');
    const contentBox = content.getBoundingClientRect();
    const contentStyle = getComputedStyle(content);
    const [cancel, save] = [...element.querySelectorAll('button')].map(button => button.getBoundingClientRect());
    return {
      innerRight: contentBox.right - parseFloat(contentStyle.paddingRight) - parseFloat(contentStyle.borderRightWidth),
      gap: parseFloat(getComputedStyle(element).columnGap),
      cancel: {left: cancel.left, right: cancel.right, top: cancel.top},
      save: {left: save.left, right: save.right, top: save.top},
      saveIsMain: element.querySelector('#phone-capture-save').classList.contains('primary-btn'),
      cancelIsSafe: element.querySelector('#phone-capture-cancel').hasAttribute('data-modal-safe-focus'),
    };
  });
  assert.equal(row.save.right, row.innerRight, 'Save ends at the sheet\'s right edge');
  assert.equal(row.cancel.top, row.save.top, 'Cancel and Save side by side');
  assert.equal(row.cancel.right + row.gap, row.save.left, 'Cancel just left of Save');
  assert.equal(row.saveIsMain, true, 'Save is the main action');
  assert.equal(row.cancelIsSafe, true, 'the row is the shared dialog row (Cancel is its safe focus)');
}

async function captureCase(page) {
  await search(page, '');
  for (const [text, typedTags, savedTags] of [['Phone captured thought', '', '@inbox'], ['Phone tagged thought', 'reading', 'reading']]) {
    await page.tap('#phone-capture-button');
    await page.waitForSelector('#phone-capture', {visible: true});
    assert.equal(await page.evaluate(() => document.activeElement.id), 'phone-capture-text', 'capture starts in its text box');
    const buttons = await page.$$eval('#phone-capture .dialog-actions button', elements => elements.map(element => element.textContent.trim()));
    assert.deepEqual(buttons, ['Cancel', 'Save'], 'Cancel, then Save at the lower right');
    await captureRowCase(page);
    assert.deepEqual(await saveButtonState(page), {disabled: true, title: 'Write the note first.'},
      'Save is dimmed, and says why, while the note is empty');
    await page.type('#phone-capture-text', text);
    assert.deepEqual(await saveButtonState(page), {disabled: false, title: ''}, 'Save is ready once the note has text');
    if (typedTags !== '') {
      await page.type('#phone-capture-tags', `${typedTags} `);
    }
    await page.tap('#phone-capture-save');
    await page.waitForFunction(() => document.querySelector('#phone-capture')?.getClientRects().length === 0);
    // The sheet closes at once; the saved note then appears at the top of the list.
    await page.waitForFunction(wanted => [...document.querySelectorAll('.note > .note-content')]
      .some(element => element.textContent.trim() === wanted), {}, text);
    await waitQuiet(page);
    const selector = await noteSelector(page, text);
    assert.equal(await page.$eval(selector, element => element.dataset.noteTags), savedTags, `"${text}" must be tagged ${savedTags}`);
  }
  // The reserved tag finds what was captured without tags, and only that.
  await search(page, '@inbox');
  const found = await page.$$eval('#notes-container .note > .note-content', elements => elements.map(element => element.textContent.trim()));
  assert.deepEqual(found, ['Phone captured thought'], 'searching @inbox finds the untagged capture');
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
    for (const hidden of ['#tab-hover-zone', '.global-controls']) {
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
async function signOutCase(page) {
  for (const choice of ['lock', 'sign-out']) {
    const loggedOut = new Promise(resolve => {
      const watch = request => {
        if (request.url().endsWith('/auth/logout') && request.method() === 'POST') {
          page.off('request', watch);
          resolve(true);
        }
      };
      page.on('request', watch);
    });
    await page.tap('#phone-menu-button');
    await page.waitForSelector('#phone-sheet', {visible: true});
    // Logging out reloads the page.
    const reloaded = page.waitForNavigation({waitUntil: 'load'});
    await page.tap(`#phone-sheet [data-phone-choice="${choice}"]`);
    const sent = await Promise.race([loggedOut, new Promise(resolve => setTimeout(() => resolve(false), 5000))]);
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
      ['layout', layoutCase], ['search pills', searchPillsCase], ['tapping edits', tapEditsCase],
      ['☰ acts on the note', sheetNoteActionsCase], ['refused routes', refusedRoutesCase],
      ['menu sheet', sheetCase], ['capture', captureCase],
      ['no long-press menu', noMenuCase],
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
