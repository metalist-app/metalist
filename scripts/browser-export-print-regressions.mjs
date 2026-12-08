import assert from 'node:assert/strict';
import { waitForAppFinished } from './browser-app-idle.mjs';


// Export and Print (docs/ui/controls.md): an exported file starts collapsed
// and expanded as MetaList shows its notes, embeds too, and its arrows collapse
// a note to its first line, hiding its children, as in MetaList; printing
// shows every note, without arrows. Print opens a title step
// (a smart default, selected), then the browser's print dialog on the same
// document, light and without arrows, carrying the title. Passwords are
// hidden unless the user includes them in that dialog (an export asks only
// when it has some), and a downloaded file copies on click like MetaList. The
// browser's own
// print dialog is not shown here: the test stands in for it (headless Firefox
// would stop running the page's scripts after print()).

async function idle(page) {
  await waitForAppFinished(page);
}

async function reloadApp(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
}

// A trip with two days, a password and a username; collapsed in MetaList, as
// an exported file starts.
async function createTrip(page) {
  return page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const trip = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(trip.id, '<p>Kyoto trip</p><p>Second line of the plan</p>', 'travel');
    const day1 = await NotesAPI.createChild(trip.id, '');
    await NotesAPI.saveNoteAtCurrentRevision(day1.id, '<p>Day one temples</p>', '');
    const day2 = await NotesAPI.createSibling(day1.id, '');
    await NotesAPI.saveNoteAtCurrentRevision(day2.id, '<p>Day two ramen</p>', '');
    const wifi = await NotesAPI.createSibling(day2.id, '');
    await NotesAPI.saveNoteAtCurrentRevision(wifi.id, '<p>hunter22</p>', '@password');
    const guest = await NotesAPI.createSibling(wifi.id, '');
    await NotesAPI.saveNoteAtCurrentRevision(guest.id, '<p>kyoto-guest</p>', '@username');
    await NotesAPI.setCollapsedSubtree(trip.id, true);
    return {trip: trip.id, day1: day1.id, day2: day2.id, wifi: wifi.id, guest: guest.id};
  });
}

async function exportedFileCase(browser, page, ids) {
  const htmlText = await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const {blob} = await NotesAPI.exportCurrentViewAsHtml('light', {noteId: id, includeCredentials: false, includeFiles: false, includeData: false, includeRules: false, includeLinkedNotes: false, title: ''});
    return blob.text();
  }, ids.trip);
  const file = await browser.newPage();
  try {
    await file.setContent(htmlText, {waitUntil: 'load'});
    const state = () => file.evaluate(ids => {
      const shown = id => {
        const note = document.getElementById(`note-${id}`);
        return note !== null && note.getBoundingClientRect().height > 0;
      };
      const trip = document.getElementById(`note-${ids.trip}`);
      const toggle = trip.querySelector(':scope > .note-collapse-toggle');
      const visibleText = [...trip.querySelectorAll(':scope > .note-content')]
        .filter(content => getComputedStyle(content).display !== 'none').map(content => content.textContent.trim());
      return {
        day1: shown(ids.day1), day2: shown(ids.day2), text: visibleText,
        expanded: toggle.getAttribute('aria-expanded'),
        toggleShown: getComputedStyle(toggle).display !== 'none',
        leafHasToggle: document.querySelector(`#note-${ids.day1} > .note-collapse-toggle`) !== null,
      };
    }, ids);

    const start = await state();
    assert.deepEqual({...start, text: start.text.length}, {
      day1: false, day2: false, text: 1, expanded: 'false', toggleShown: true, leafHasToggle: false,
    }, 'starts collapsed, as in MetaList; a short note without children has no arrow');
    assert(start.text[0].includes('Kyoto trip') && !start.text[0].includes('Second line'), `only the first line: ${start.text[0]}`);

    await file.click(`#note-${ids.trip} > .note-collapse-toggle`);
    const expanded = await state();
    assert.deepEqual([expanded.expanded, expanded.day1, expanded.day2], ['true', true, true], 'clicking expands it');
    assert.equal(expanded.text.length, 1);
    assert(expanded.text[0].includes('Second line'), 'the whole text shows');

    await file.click(`#note-${ids.trip} > .note-collapse-toggle`);
    const collapsed = await state();
    assert.deepEqual([collapsed.expanded, collapsed.day1, collapsed.day2], ['false', false, false], 'clicking again collapses it');
    await file.click(`#note-${ids.trip} > .note-collapse-toggle`);

    // Collapsing or expanding moves nothing sideways, though the page stops or
    // starts scrolling (the scrollbar's place is kept, as in MetaList). Only
    // Firefox draws scrollbars headless (Chrome under Puppeteer hides them), so
    // only it shows the shift; both check the place is kept.
    await file.setViewport({width: 900, height: 220});
    const place = () => file.evaluate(id => ({
      left: document.getElementById(`note-${id}`).getBoundingClientRect().left,
      scrolls: document.documentElement.scrollHeight > window.innerHeight,
      gutter: getComputedStyle(document.documentElement).scrollbarGutter,
    }), ids.trip);
    const open = await place();
    await file.click(`#note-${ids.trip} > .note-collapse-toggle`);
    const shut = await place();
    await file.click(`#note-${ids.trip} > .note-collapse-toggle`);
    const reopened = await place();
    assert.deepEqual([open.scrolls, shut.scrolls], [true, false], 'the page scrolls only while expanded');
    assert.deepEqual([shut.left, reopened.left], [open.left, open.left], 'nothing moves sideways');
    assert.equal(open.gutter, 'stable', "the scrollbar's place is kept");

    // Paper's rules, applied to the screen too (Firefox has no media emulation).
    await file.evaluate(() => {
      for (const sheet of document.styleSheets) {
        for (const rule of sheet.cssRules) {
          if (rule instanceof CSSMediaRule && rule.media.mediaText.includes('print')) rule.media.appendMedium('screen');
        }
      }
    });
    assert.equal((await state()).toggleShown, false, 'no arrows on paper');
  } finally {
    await file.close();
  }
}

function optionsState(page) {
  return page.evaluate(() => {
    const frame = document.querySelector('iframe.print-frame');
    const dialog = document.getElementById('export-options-modal');
    const input = document.getElementById('export-title-input');
    const include = document.getElementById('export-passwords-include');
    // The passwords' own box: other boxes (tags, linked notes, files) may sit above it.
    const choice = include === null ? null : include.closest('.export-password-toggle');
    const warning = document.querySelector('#export-options-modal .export-password-warning');
    const content = document.querySelector('#export-options-modal .modal-content');
    return {
      dialogOpen: dialog !== null && dialog.style.display !== 'none',
      title: input === null ? null : input.value,
      selected: input === null ? null : [input.selectionStart, input.selectionEnd],
      passwords: choice === null ? null : choice.textContent,
      included: include === null ? null : include.checked,
      // The box, and how far its words sit from it: beside it, not stretched apart.
      toggle: include === null ? null : (({width}, words) => ({width, gap: Math.round(words.left - include.getBoundingClientRect().right)}))(
        include.getBoundingClientRect(), include.nextElementSibling.getBoundingClientRect()),
      focused: document.activeElement === null ? null : document.activeElement.id,
      warningShown: warning === null ? null : getComputedStyle(warning).visibility === 'visible',
      box: content === null ? null : (({top, height}) => ({top, height}))(content.getBoundingClientRect()),
      aiButton: (button => button === null ? null : {
        disabled: button.disabled, asking: button.classList.contains('is-asking'), width: button.getBoundingClientRect().width,
      })(document.getElementById('export-title-ai-btn')),
      aiNote: (note => note === null ? null : note.textContent)(document.querySelector('#export-options-modal .export-title-ai-note')),
      aiFailure: (card => card === null ? null : card.textContent)(document.getElementById('export-title-input-message')),
      submit: document.getElementById('export-options-submit-btn') === null ? null : document.getElementById('export-options-submit-btn').textContent,
      frame: frame === null ? null : frame.srcdoc,
      documentTitle: document.title,
    };
  });
}

async function openNoteMenu(page, noteId) {
  // Closing a dialog redraws the list as a command, and a click during a command is ignored
  // (docs/ui/command-gate.md): the menu is asked for once the app has finished.
  await waitForAppFinished(page);
  await page.evaluate(id => document.querySelector(`.note[data-note-id="${id}"]`).scrollIntoView({block: 'center'}), noteId);
  const box = await (await page.$(`.note[data-note-id="${noteId}"] > .note-content`)).boundingBox();
  await page.mouse.click(box.x + 10, box.y + box.height / 2, {button: 'right'});
  await waitForAppFinished(page);
}

// Downloads are caught, not saved: the files an export hands the browser, and their names.
async function catchDownloads(page) {
  await page.evaluate(() => {
    window.caughtDownloads = [];
    window.caughtNames = [];
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      window.caughtDownloads.push(blob);
      return createObjectURL(blob);
    };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download === '') click.call(this);
      else window.caughtNames.push(this.download);
    };
  });
}

function caughtDownloads(page) {
  return page.evaluate(() => Promise.all(window.caughtDownloads.map(blob => blob.text())));
}

const MASK = '\u2022'.repeat(8);

const caughtNames = page => page.evaluate(() => window.caughtNames);

async function exportPasswordsCase(browser, page, ids) {
  await catchDownloads(page);
  // Without passwords: the title only, the note's first line, named after it.
  await page.evaluate(async id => {
    const {exportNotes} = await import('/static/js/modules/mode-manager/services/export-service.js');
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    window.exporting = exportNotes(id, CommandPalette.getAiSettings());
  }, ids.day1);
  await waitForAppFinished(page);
  const plain = await optionsState(page);
  assert.deepEqual([plain.dialogOpen, plain.title, plain.selected, plain.focused, plain.passwords, plain.submit],
    [true, 'Day one temples', [0, 'Day one temples'.length], 'export-title-input', null, 'Export'], 'a title, selected; nothing about passwords');
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.exporting);
  await idle(page);
  let files = await caughtDownloads(page);
  assert.equal(files.length, 1);
  assert(files[0].includes('<title>Day one temples</title>'), 'it names the tab');
  assert(!files[0].includes('class="html-export-title"'), 'no heading repeating the note');
  assert.deepEqual(await caughtNames(page), ['Day one temples.html'], 'named after its title');

  // With one, the dialog asks too; Include Unredacted Passwords is unchecked, and Enter keeps them hidden.
  await openNoteMenu(page, ids.trip);
  await chooseFromMenu(page, ['Export', 'Note as HTML…']);
  const asked = await optionsState(page);
  assert.deepEqual({...asked, box: null}, {
    dialogOpen: true, title: 'Kyoto trip', selected: [0, 'Kyoto trip'.length], passwords: 'Include Unredacted Usernames and Passwords', included: false,
    toggle: {width: 18, gap: 8}, focused: 'export-title-input', warningShown: false, box: null, aiButton: null, aiNote: null, aiFailure: null,
    submit: 'Export', frame: null, documentTitle: asked.documentTitle,
  }, 'the title, and Include Unredacted Usernames and Passwords unchecked, its box beside its words; no AI is set up here');
  await page.keyboard.press('Enter');
  await waitForAppFinished(page);
  await idle(page);
  files = await caughtDownloads(page);
  assert.equal(files.length, 2);
  assert(!files[1].includes('hunter22') && files[1].includes(`data-redacted="true" data-copy-value="${MASK}">${MASK}<`), 'hidden, its length too');
  assert(!files[1].includes('kyoto-guest'), 'the username too');

  // The checkbox says what it includes: usernames or passwords alone, or both (above).
  for (const [id, label] of [[ids.guest, 'Include Unredacted Usernames'], [ids.wifi, 'Include Unredacted Passwords']]) {
    await page.evaluate(async id => {
      const {exportNotes} = await import('/static/js/modules/mode-manager/services/export-service.js');
      const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
      window.exporting = exportNotes(id, CommandPalette.getAiSettings());
    }, id);
    await waitForAppFinished(page);
    assert.equal((await optionsState(page)).passwords, label);
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.exporting);
  }

  // Escape exports nothing.
  await openNoteMenu(page, ids.trip);
  await chooseFromMenu(page, ['Export', 'Note as HTML…']);
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  assert.equal((await caughtDownloads(page)).length, 2, 'cancelled');

  // Include: the warning shows in the place kept for it, and nothing moves.
  await openNoteMenu(page, ids.trip);
  await chooseFromMenu(page, ['Export', 'Note as HTML…']);
  const before = await optionsState(page);
  await page.click('#export-passwords-include');
  const including = await optionsState(page);
  assert.deepEqual([including.included, including.warningShown], [true, true]);
  assert.deepEqual(including.box, before.box, 'the dialog does not move or grow');
  await page.click('#export-options-submit-btn');
  await waitForAppFinished(page);
  await idle(page);
  files = await caughtDownloads(page);
  assert.equal(files.length, 3);
  assert(files[2].includes('data-copy-value="hunter22">hunter22<'), 'included');
  await copyCase(browser, files[2], files[1]);
}

// In a downloaded file, a click copies a username or an included password, as
// in MetaList; a hidden one copies nothing.
async function copyCase(browser, includedFile, hiddenFile) {
  const file = await browser.newPage();
  try {
    const copies = async (htmlText, selector) => {
      await file.setContent(htmlText, {waitUntil: 'load'});
      await file.evaluate(() => {
        window.copied = [];
        // Counts the clicks the file has handled: at the window, after the file's own handler on
        // the document (one property, so a file set again over this page counts once).
        window.clicksHandled = 0;
        window.onclick = () => { window.clicksHandled += 1; };
        Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {
          writeText: text => { window.copied.push(text); return Promise.resolve(); },
        }});
      });
      // The trip starts collapsed, as in MetaList: open it to reach its credentials.
      await file.click('#notes-container > .note > .note-collapse-toggle');
      await file.click(selector);
      // Both clicks handled: the copy (and its flash) has happened by then, or never will.
      await file.waitForFunction(() => window.clicksHandled === 2);
      return file.evaluate(selector => ({
        copied: window.copied,
        flashed: document.querySelector(selector).classList.contains('meta-credential-copied'),
        blurred: getComputedStyle(document.querySelector(selector)).filter !== 'none',
      }), selector);
    };
    const password = '.meta-credential-password .meta-credential-value';
    const username = '.meta-credential-username .meta-credential-value';
    assert.deepEqual(await copies(includedFile, password), {copied: ['hunter22'], flashed: true, blurred: false}, 'readable, and copied');
    assert.deepEqual((await copies(includedFile, username)).copied, ['kyoto-guest']);
    assert.deepEqual((await copies(hiddenFile, password)).copied, [], 'a hidden password is not there to copy');
    assert.deepEqual((await copies(hiddenFile, username)).copied, [], 'nor a hidden username');
  } finally {
    await file.close();
  }
}

async function chooseFromMenu(page, path) {
  for (const label of path) {
    const items = await page.$$('.context-menu.is-visible .context-menu-item');
    let found = null;
    for (const item of items) {
      if (await item.$eval('.context-menu-item-label', node => node.textContent) === label) found = item;
    }
    assert(found !== null, `${label} is not in the menu`);
    await found.click();
    await waitForAppFinished(page);
  }
  await idle(page);
}

async function printNoteCase(page, ids) {
  const appTitle = await page.title();
  await openNoteMenu(page, ids.trip);
  await chooseFromMenu(page, ['Print', 'Note…']);
  const asked = await optionsState(page);
  assert.equal(asked.dialogOpen, true, 'a title step first');
  assert.equal(asked.title, 'Kyoto trip', "the default is the note's first line");
  assert.deepEqual(asked.selected, [0, 'Kyoto trip'.length], 'selected, so typing replaces it');
  assert.deepEqual([asked.passwords, asked.included], ['Include Unredacted Usernames and Passwords', false], 'the credentials choice, in the same step');
  assert.deepEqual([asked.aiButton, asked.aiNote], [null, null], 'no AI is set up here: no button, nothing said');
  assert.equal(asked.frame, null, 'nothing prints yet');

  await page.keyboard.type('Spring in Kyoto');
  await page.keyboard.press('Enter');
  await waitForAppFinished(page);
  await idle(page);
  const printing = await optionsState(page);
  assert.equal(printing.dialogOpen, false);
  assert(printing.frame !== null, 'the document is printed from a frame');
  // Nothing in the printed document can run: no allow-scripts. The page still reaches
  // the frame (to print it) and Chrome only prints a sandboxed frame with allow-modals.
  assert.equal(await page.evaluate(() => document.querySelector('iframe.print-frame').getAttribute('sandbox')),
    'allow-same-origin allow-modals', 'the print frame is sandboxed');
  assert(printing.frame.includes('<h1 class="html-export-title">Spring in Kyoto</h1>'), 'the title heads the page');
  assert(printing.frame.includes('<title>Spring in Kyoto</title>'));
  assert(printing.frame.includes('data-theme="light"'), 'always light on paper');
  assert(!printing.frame.includes('class="note-collapse-toggle"') && !printing.frame.includes('<script>'), 'no arrows, no script');
  assert(printing.frame.includes('Day two ramen'), 'with its children, expanded');
  assert(!printing.frame.includes('hunter22') && printing.frame.includes(MASK), 'passwords hidden');
  assert.equal(printing.documentTitle, 'Spring in Kyoto', 'browsers name the PDF after the title');
  assert.deepEqual(await page.evaluate(() => window.printDialogs), ['Spring in Kyoto'], "the browser's print dialog opens once, on the document");
  assert.equal(await page.evaluate(async () => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    return CommandGate.isBusy();
  }), false, 'MetaList is not busy while the dialog is open');

  // The browser's dialog closes.
  await page.evaluate(() => document.querySelector('iframe.print-frame').contentWindow.dispatchEvent(new Event('afterprint')));
  const done = await optionsState(page);
  assert.equal(done.frame, null, 'the frame goes');
  assert.equal(done.documentTitle, appTitle, "MetaList's title comes back");
}

// Stands in for the AI: Suggest with AI's two requests answer as the test says,
// when it says, and see Stop.
async function standInForTheAi(page, availability) {
  await page.evaluate(availability => {
    if (window.realFetch === undefined) window.realFetch = window.fetch;
    window.aiTitle = {availability, requests: []};
    window.fetch = (input, init) => {
      const url = String(input);
      if (url.endsWith('/export-title/availability')) {
        return Promise.resolve(new Response(JSON.stringify({availability: window.aiTitle.availability}), {
          status: 200, headers: {'content-type': 'application/json'},
        }));
      }
      if (url.endsWith('/export-title')) {
        const request = {body: JSON.parse(init.body), stopped: false};
        window.aiTitle.requests.push(request);
        return new Promise((resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            request.stopped = true;
            reject(new DOMException('Stopped', 'AbortError'));
          });
          request.answer = line => resolve(new Response(JSON.stringify(line) + '\n', {
            status: 200, headers: {'content-type': 'application/x-ndjson'},
          }));
        });
      }
      return window.realFetch(input, init);
    };
  }, availability);
}

const aiRequests = page => page.evaluate(() => window.aiTitle.requests.map(({body, stopped}) => ({previous: body.previous_titles, exported: body.exported, stopped})));

// What the notes and privacy settings were when a title was made (ai.py _export_titles_made_from):
// the dialog sends it back with the earlier titles.
const STAND_IN_MADE_FROM = 'stand-in-notes:1';

async function answerAi(page, line) {
  await page.evaluate(line => window.aiTitle.requests.at(-1).answer(line), line);
  await waitForAppFinished(page);
}

async function openPrintDialog(page, ids) {
  await openNoteMenu(page, ids.trip);
  await chooseFromMenu(page, ['Print', 'Note…']);
}

async function aiTitleCase(page, ids) {
  // Only pressing the button asks; it says what it cannot send.
  await standInForTheAi(page, 'partial');
  await openPrintDialog(page, ids);
  const opened = await optionsState(page);
  assert.deepEqual([opened.title, opened.aiButton.disabled, opened.aiButton.asking, opened.aiNote],
    ['Kyoto trip', false, false, 'Private notes are not sent to the AI.'], "MetaList's default, and a button");
  assert.deepEqual(await aiRequests(page), [], 'nothing asked yet');

  // While it asks, the button is Stop, as wide as before; typing stops it and wins.
  await page.click('#export-title-ai-btn');
  const asking = await optionsState(page);
  assert.deepEqual([asking.aiButton.asking, asking.aiButton.width, asking.title, asking.box], [true, opened.aiButton.width, 'Kyoto trip', opened.box]);
  assert.deepEqual(await aiRequests(page), [{previous: [], exported: 'note', stopped: false}]);
  await page.click('#export-title-input');
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  assert.deepEqual([(await optionsState(page)).aiButton.asking, (await aiRequests(page))[0].stopped], [false, true], 'typing stops it');
  assert.equal((await optionsState(page)).title, 'Kyoto trip!');

  // Stop does too.
  await page.click('#export-title-ai-btn');
  await page.click('#export-title-ai-btn');
  assert.deepEqual([(await optionsState(page)).aiButton.asking, (await aiRequests(page))[1].stopped], [false, true], 'Stop stops it');

  // An answer replaces the text, selected; undo brings back what was there.
  await page.click('#export-title-ai-btn');
  await answerAi(page, {type: 'title', title: 'Spring in Kyoto', from: STAND_IN_MADE_FROM});
  const answered = await optionsState(page);
  assert.deepEqual([answered.title, answered.selected, answered.focused, answered.aiButton.asking],
    ['Spring in Kyoto', [0, 'Spring in Kyoto'.length], 'export-title-input', false]);
  assert.equal(await page.evaluate(() => {
    document.execCommand('undo');
    return document.getElementById('export-title-input').value;
  }), 'Kyoto trip!', 'Cmd/Ctrl+Z brings back the title before');
  await page.evaluate(() => document.execCommand('redo'));

  // Asking again names what it already gave; a failure floats, moving nothing, until the next action.
  await page.click('#export-title-ai-btn');
  assert.deepEqual((await aiRequests(page)).at(-1).previous, ['Spring in Kyoto']);
  await answerAi(page, {type: 'failed', message: 'OpenAI API request failed: connection reset'});
  const failed = await optionsState(page);
  assert.deepEqual([failed.aiFailure, failed.title, failed.box],
    ["The AI couldn't suggest a title: OpenAI API request failed: connection reset", 'Spring in Kyoto', opened.box]);
  await page.keyboard.press('Shift');
  assert.equal((await optionsState(page)).aiFailure, null, 'gone at the next action');

  // Escape while it asks: nothing prints, and the request stops.
  await page.click('#export-title-ai-btn');
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  assert.deepEqual([(await optionsState(page)).dialogOpen, (await aiRequests(page)).at(-1).stopped], [false, true]);

  // Export asks the same way, and its file is named after the title.
  await openNoteMenu(page, ids.trip);
  await chooseFromMenu(page, ['Export', 'Note as HTML…']);
  assert.equal((await optionsState(page)).aiButton.disabled, false);
  await page.click('#export-title-ai-btn');
  assert.equal((await aiRequests(page)).at(-1).exported, 'note');
  await answerAi(page, {type: 'title', title: 'Spring in Kyoto', from: STAND_IN_MADE_FROM});
  await page.keyboard.press('Enter');
  await waitForAppFinished(page);
  await idle(page);
  assert.equal((await caughtNames(page)).at(-1), 'Spring in Kyoto.html');

  // All private: the button is dimmed and says why; nothing can be asked.
  await standInForTheAi(page, 'private');
  await openPrintDialog(page, ids);
  const hidden = await optionsState(page);
  assert.deepEqual([hidden.aiButton.disabled, hidden.aiNote], [true, "These notes are private, so the AI can't suggest a title."]);
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  await page.evaluate(() => { window.fetch = window.realFetch; });
}

async function printViewCase(page) {
  // The background menu prints the view; Escape at the title step prints nothing.
  await page.mouse.click(5, 300, {button: 'right'});
  await waitForAppFinished(page);
  await chooseFromMenu(page, ['Export & Print', 'Print View…']);
  const asked = await optionsState(page);
  assert.equal(asked.dialogOpen, true);
  assert.equal(asked.title, 'MetaList', 'a view without a search');
  await page.keyboard.press('Escape');
  await waitForAppFinished(page);
  const cancelled = await optionsState(page);
  assert.equal(cancelled.dialogOpen, false);
  assert.equal(cancelled.frame, null, 'nothing prints');

  // Included passwords print readable, not blurred.
  await page.mouse.click(5, 300, {button: 'right'});
  await waitForAppFinished(page);
  await chooseFromMenu(page, ['Export & Print', 'Print View…']);
  await page.click('#export-passwords-include');
  await page.click('#export-options-submit-btn');
  await waitForAppFinished(page);
  await idle(page);
  const printed = await page.evaluate(() => {
    const printedDocument = document.querySelector('iframe.print-frame').contentDocument;
    const values = [...printedDocument.querySelectorAll('.meta-credential-password .meta-credential-value')];
    const wifi = values.find(value => value.textContent === 'hunter22');
    return {found: wifi !== undefined, filter: wifi === undefined ? null : getComputedStyle(wifi).filter};
  });
  assert.deepEqual(printed, {found: true, filter: 'none'});
  await page.evaluate(() => document.querySelector('iframe.print-frame').contentWindow.dispatchEvent(new Event('afterprint')));
}

// Long unbroken text (a token, a hash, a URL) wraps inside its note, in
// MetaList and in an exported file, whatever the note's format: it never runs
// out of the note's box.
const TOKEN = 'pypi-' + 'AgEIcHlwaS5vcmcCJDBj'.repeat(10);
// [name, tags, content]; EMBED stands for embedding the first (plain) note.
const EMBED = 'EMBED';
const WRAP_FORMATS = [
  ['plain', '', `<p>${TOKEN}</p>`],
  ['in a sentence', '', `<p>The token is ${TOKEN} for uploads</p>`],
  ['monospace', '@monospace', `<p>${TOKEN}</p>`],
  ['copyable', '@copyable', `<p>${TOKEN}</p>`],
  ['copyable monospace', '@copyable @monospace', `<p>${TOKEN}</p>`],
  ['username', '@username', `<p>${TOKEN}</p>`],
  ['password', '@password', `<p>${TOKEN}</p>`],
  ['code', '@code=python', `<div>token = "${TOKEN}"</div>`],
  ['json', '@json', `<div>{"token": "${TOKEN}"}</div>`],
  ['diff', '@diff', `<div>+${TOKEN}</div>`],
  ['csv', '@csv', `<div>name,token</div><div>upload,${TOKEN}</div>`],
  ['markdown', '@markdown', `<p>${TOKEN}</p>`],
  ['markdown code', '@markdown', `<div>\`\`\`</div><div>${TOKEN}</div><div>\`\`\`</div>`],
  ['embedded', '', EMBED],
];

function textOverflow(contents) {
  // How far each note's text reaches past the right of its box, in pixels. Text inside a
  // table that scrolls sideways is seen through that table, which must itself stay in the box
  // (docs/ui/content-formatting.md: a table too wide for its words scrolls inside its note).
  const visibleRight = (content, node, rect) => {
    const scroller = node.parentElement.closest('.meta-markdown-table-wrap, .meta-csv-table-wrap');
    if (scroller === null || !content.contains(scroller)) return rect.right;
    if (!['auto', 'scroll'].includes(getComputedStyle(scroller).overflowX)) return rect.right;
    return Math.min(rect.right, scroller.getBoundingClientRect().right);
  };
  return contents.map(content => {
    const box = content.getBoundingClientRect();
    let right = box.right;
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) right = Math.max(right, visibleRight(content, node, rect));
    }
    return Math.round(right - box.right);
  });
}

async function wrappingCase(browser, page) {
  const created = await page.evaluate(async ({formats, embed}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const root = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(root.id, '<p>Wrapping</p>', '');
    const ids = [];
    let previous = null;
    for (const [, tags, content] of formats) {
      let note;
      if (previous === null) note = await NotesAPI.createChild(root.id, '');
      else note = await NotesAPI.createSibling(previous, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, content === embed ? `<p>![[${ids[0]}]]</p>` : content, tags);
      ids.push(note.id);
      previous = note.id;
    }
    return {root: root.id, ids};
  }, {formats: WRAP_FORMATS, embed: EMBED});
  await reloadApp(page);
  const names = WRAP_FORMATS.map(([name]) => name);
  const inMetaList = await page.evaluate((ids, measure) => {
    const textOverflow = new Function(`return (${measure})`)();
    return textOverflow(ids.map(id => document.querySelector(`.note[data-note-id="${id}"] > .note-content`)));
  }, created.ids, textOverflow.toString());
  // The CSV token is too long for the note: its table scrolls sideways rather than breaking it.
  const csv = created.ids[WRAP_FORMATS.findIndex(([name]) => name === 'csv')];
  assert.equal(await page.evaluate(id => {
    const wrap = document.querySelector(`.note[data-note-id="${id}"] .meta-csv-table-wrap`);
    return wrap.scrollWidth > wrap.clientWidth;
  }, csv), true, 'the CSV table with a long token scrolls sideways');
  // A credential row is its icon, which names it on hover, then the value:
  // no label, and a long value wraps beside the icon, not below it.
  const username = created.ids[WRAP_FORMATS.findIndex(([name]) => name === 'username')];
  const row = await page.evaluate(id => {
    const icon = document.querySelector(`.note[data-note-id="${id}"] .meta-credential-icon`);
    const value = document.querySelector(`.note[data-note-id="${id}"] .meta-credential-value`);
    const [iconBox, valueBox] = [icon.getBoundingClientRect(), value.getBoundingClientRect()];
    return {
      text: icon.parentElement.textContent, title: icon.getAttribute('title'), label: icon.getAttribute('aria-label'),
      gap: Math.round(valueBox.left - iconBox.right), lines: Math.round(valueBox.height / parseFloat(getComputedStyle(value).lineHeight)) > 1,
    };
  }, username);
  assert.deepEqual(row, {text: TOKEN, title: 'Username', label: 'Username', gap: 6, lines: true});

  const htmlText = await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const {blob} = await NotesAPI.exportCurrentViewAsHtml('light', {noteId: id, includeCredentials: true, includeFiles: false, includeData: false, includeRules: false, includeLinkedNotes: false, title: ''});
    return blob.text();
  }, created.root);
  const file = await browser.newPage();
  let inExport = null;
  try {
    await file.setViewport({width: 900, height: 800});
    await file.setContent(htmlText, {waitUntil: 'load'});
    inExport = await file.evaluate((ids, measure) => {
      const textOverflow = new Function(`return (${measure})`)();
      return textOverflow(ids.map(id => document.querySelector(`#note-${id} > .note-content`)));
    }, created.ids, textOverflow.toString());
    assert.equal(await file.evaluate(id => document.querySelector(`#note-${id} .meta-credential`).textContent, username), TOKEN, 'the same in a file');
  } finally {
    await file.close();
  }
  await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(id);
  }, created.root);
  const table = Object.fromEntries(names.map((name, index) => [name, [inMetaList[index], inExport[index]]]));
  const none = Object.fromEntries(names.map(name => [name, [0, 0]]));
  assert.deepEqual(table, none, 'text overflow past the note box (in MetaList, in the export)');
}

// An image never runs out of the box it sits in: in a note, an embedded note,
// an embed inside an embed or an embedded note's child, at any @size, in
// MetaList and in an exported file. Each maps to how far past its box it
// reaches (MetaList, export), in pixels.
const IMAGE_PLACES = ['plain', 'sized up', 'embedded', 'embedded child', 'embed in an embed'];

function imageOverflow(images) {
  return images.map(image => {
    const box = image.closest('.note-embed-content, .note-content').getBoundingClientRect();
    return Math.max(0, Math.round(image.getBoundingClientRect().right - box.right));
  });
}

async function imageBoundsCase(browser, page) {
  const created = await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 120;
    const context = canvas.getContext('2d');
    context.fillStyle = '#88aadd';
    context.fillRect(0, 0, 1600, 120);
    const image = `<img src="${canvas.toDataURL('image/png')}">`;
    canvas.width = 200;
    context.fillRect(0, 0, 200, 120);
    const smallImage = `<img src="${canvas.toDataURL('image/png')}">`;
    const make = async (parent, previous, html, tags) => {
      let note;
      if (parent === null) note = await NotesAPI.createNote(null, '');
      else if (previous === null) note = await NotesAPI.createChild(parent, '');
      else note = await NotesAPI.createSibling(previous, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, html, tags);
      return note.id;
    };
    const root = await make(null, null, '<p>Images</p>', '');
    const plain = await make(root, null, `<p>Plain</p><p>${image}</p>`, '');
    const sized = await make(root, plain, `<p>Sized up</p><p>${image}</p>`, '@size=2.0');
    const source = await make(root, sized, `<p>Source</p><p>${image}</p>`, '');
    const sourceChild = await make(source, null, `<p>Child</p><p>${image}</p>`, '');
    const embedding = await make(root, source, `<p>![[${source}]]</p>`, '');
    const outer = await make(root, embedding, `<p>![[${embedding}]]</p>`, '');
    const small = await make(root, outer, `<p>Small</p><p>${smallImage}</p>`, '');
    const smallSized = await make(root, small, `<p>Small, sized up</p><p>${smallImage}</p>`, '@size=2.0');
    return {root, plain, sized, source, sourceChild, embedding, outer, small, smallSized};
  });
  await reloadApp(page);
  const measure = ids => {
    const inside = (host, id) => [...document.querySelectorAll(`${host} [data-embed-note-id="${id}"] > .note-embed-body > .note-embed-content img`)][0];
    const own = host => document.querySelector(`${host} > .note-content img`);
    return [
      own(ids.plainHost), own(ids.sizedHost), inside(ids.embeddingHost, ids.source),
      document.querySelector(`${ids.embeddingHost} [data-embed-note-id="${ids.sourceChild}"] > .note-embed-body > .note-embed-content img`),
      inside(ids.outerHost, ids.source),
    ];
  };
  const hosts = (selector) => ({
    plainHost: selector(created.plain), sizedHost: selector(created.sized), embeddingHost: selector(created.embedding),
    outerHost: selector(created.outer), source: created.source, sourceChild: created.sourceChild,
  });
  const inMetaList = await page.evaluate((ids, measureSource, overflowSource) => {
    const measure = new Function(`return (${measureSource})`)();
    const imageOverflow = new Function(`return (${overflowSource})`)();
    return imageOverflow(measure(ids));
  }, hosts(id => `.note[data-note-id="${id}"]`), measure.toString(), imageOverflow.toString());
  // @size still scales an image up while there is room.
  const smallWidths = await page.evaluate(ids => ids.map(id => Math.round(
    document.querySelector(`.note[data-note-id="${id}"] > .note-content img`).getBoundingClientRect().width)), [created.small, created.smallSized]);
  assert.deepEqual(smallWidths, [200, 400], 'a 200px image, and the same at @size=2.0');

  const htmlText = await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const {blob} = await NotesAPI.exportCurrentViewAsHtml('light', {noteId: id, includeCredentials: false, includeFiles: false, includeData: false, includeRules: false, includeLinkedNotes: false, title: ''});
    return blob.text();
  }, created.root);
  const file = await browser.newPage();
  let inExport = null;
  try {
    await file.setViewport({width: 900, height: 800});
    await file.setContent(htmlText, {waitUntil: 'load'});
    inExport = await file.evaluate((ids, measureSource, overflowSource) => {
      const measure = new Function(`return (${measureSource})`)();
      const imageOverflow = new Function(`return (${overflowSource})`)();
      return imageOverflow(measure(ids));
    }, hosts(id => `#note-${id}`), measure.toString(), imageOverflow.toString());
  } finally {
    await file.close();
  }
  await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(id);
  }, created.root);
  const table = Object.fromEntries(IMAGE_PLACES.map((name, index) => [name, [inMetaList[index], inExport[index]]]));
  assert.deepEqual(table, Object.fromEntries(IMAGE_PLACES.map(name => [name, [0, 0]])), 'image overflow past its box (in MetaList, in the export)');
}

// A holder showing a source whose collapsed child has a child of its own: in
// the file, the embedded child starts collapsed and its arrow folds it.
// A link to a note that is in the exported page goes to it: the notes it sits in open, and it
// comes into sight; a link to a note outside the page stays text (import-export-launch.md §6.7).
const FILLER_NOTES = 40;

async function linksInThePageCase(browser, page) {
  const ids = await page.evaluate(async fillers => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const written = async (note, html) => { await NotesAPI.saveNoteAtCurrentRevision(note.id, html, ''); return note.id; };
    const outside = await written(await NotesAPI.createNote(null, ''), '<p>Outside the export</p>');
    const root = await written(await NotesAPI.createNote(null, ''), '<p>Linked page</p>');
    const linker = await NotesAPI.createChild(root, '');
    for (let index = 0; index < fillers; index += 1) await written(await NotesAPI.createChild(root, ''), `<p>Filler ${index}</p>`);
    const parent = await written(await NotesAPI.createChild(root, ''), '<p>Folded parent</p>');
    const target = await written(await NotesAPI.createChild(parent, ''), '<p>The target note</p>');
    await written(linker, `<p>To the target: [[${target}]]</p><p>And away: [[${outside}]]</p>`);
    await NotesAPI.setCollapsedBulk([parent], true);
    return {outside, root, linker: linker.id, parent, target};
  }, FILLER_NOTES);
  await reloadApp(page);
  const htmlText = await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const {blob} = await NotesAPI.exportCurrentViewAsHtml('light', {noteId: id, includeCredentials: false, includeFiles: false, includeData: false, includeRules: false, includeLinkedNotes: false, title: ''});
    return blob.text();
  }, ids.root);
  const file = await browser.newPage();
  try {
    await file.setContent(htmlText, {waitUntil: 'load'});
    const state = () => file.evaluate(ids => {
      const links = [...document.querySelectorAll(`#note-${ids.linker} > .note-content:not(.note-content-collapsed) .note-reference-link-static`)];
      const target = document.getElementById(`note-${ids.target}`).getBoundingClientRect();
      return {
        links: links.map(link => ({text: link.textContent.trim(), goes: link.classList.contains('note-reference-link-in-page'),
          role: link.getAttribute('role'), cursor: getComputedStyle(link).cursor})),
        parentFolded: document.getElementById(`note-${ids.parent}`).classList.contains('collapsed'),
        targetInSight: target.height > 0 && target.top >= 0 && target.bottom <= window.innerHeight,
        scrollY: window.scrollY,
      };
    }, ids);
    const before = await state();
    assert.deepEqual(before.links, [
      {text: 'The target note', goes: true, role: 'link', cursor: 'pointer'},
      {text: 'Outside the export', goes: false, role: null, cursor: 'default'},
    ], 'a link to a note in the page goes there; one to a note outside it is text');
    assert.deepEqual([before.parentFolded, before.targetInSight], [true, false], 'the target starts folded away, far down the page');
    await file.click(`#note-${ids.linker} > .note-content:not(.note-content-collapsed) .note-reference-link-in-page`);
    const after = await state();
    assert.deepEqual([after.parentFolded, after.targetInSight], [false, true], 'pressing the link opens the note it is in and brings it into sight');
    // Already in sight: pressing again moves nothing.
    const linkAgain = await file.evaluate(ids => {
      const again = document.createElement('p');
      again.innerHTML = document.querySelector(`#note-${ids.linker} [data-ref-note-id="${ids.target}"]`).outerHTML;
      document.querySelector(`#note-${ids.target} > .note-content`).appendChild(again);
      return true;
    }, ids);
    assert.ok(linkAgain);
    await file.click(`#note-${ids.target} > .note-content .note-reference-link-static`);
    assert.equal((await state()).scrollY, after.scrollY, 'a note already in sight stays where it is');
  } finally {
    await file.close();
  }
  await page.evaluate(async ids => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    for (const id of ids) await NotesAPI.deleteNote(id);
  }, [ids.root, ids.outside]);
  await reloadApp(page);
}

// Include MetaList Data and Include N Referenced Notes (docs/ui/controls.md; metalist-html-exchange.md
// §1, 2026-12-07): no tag shows on the page; with the data ticked, the notes as stored, tags and all,
// are in the file out of sight; the notes the page's links go to follow it under a rule only when
// ticked, and the link then goes there.

async function tagsAndLinkedNotesCase(browser, page) {
  const ids = await page.evaluate(async fillers => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const written = async (note, html, tags) => { await NotesAPI.saveNoteAtCurrentRevision(note.id, html, tags); return note.id; };
    const bank = await written(await NotesAPI.createNote(null, ''), '<p>Bank</p>', '');
    const hotel = await written(await NotesAPI.createNote(null, ''), `<p>Hotel Granvia</p><p>Paid from [[${bank}]]</p>`, 'lodging');
    const room = await written(await NotesAPI.createChild(hotel, ''), '<p>Room 12</p>', '');
    const root = await written(await NotesAPI.createNote(null, ''), `<p>Tagged trip</p><p>Staying at [[${hotel}]]</p>`,
      'travel jogging:miles=3 @serif');
    for (let index = 0; index < fillers; index += 1) await written(await NotesAPI.createChild(root, ''), `<p>Filler ${index}</p>`, '');
    return {bank, hotel, room, root};
  }, FILLER_NOTES);
  await reloadApp(page);
  await catchDownloads(page);
  const boxes = () => page.evaluate(() => [...document.querySelectorAll('#export-options-modal .export-password-toggle')].map(
    label => ({id: label.querySelector('input').id, label: label.textContent, checked: label.querySelector('input').checked})));
  const DATA_BOX = {id: 'export-data-include', label: 'Include MetaList Data', checked: true};
  // The tags MetaList data carries for a note, read from the file's hidden block.
  const carriedTags = (html, noteId) => {
    const match = html.match(/<script type="application\/json" id="metalist-data">(.*?)<\/script>/s);
    if (match === null) return null;
    const note = JSON.parse(match[1]).notes.find(entry => entry.id === noteId);
    return note === undefined ? undefined : note.tags;
  };
  const exportWith = async ticks => {
    await page.evaluate(async id => {
      const {exportNotes} = await import('/static/js/modules/mode-manager/services/export-service.js');
      const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
      window.exporting = exportNotes(id, CommandPalette.getAiSettings());
    }, ids.root);
    await waitForAppFinished(page);
    const asked = await boxes();
    for (const id of ticks) await page.click(`#${id}`);
    await page.keyboard.press('Enter');
    await page.evaluate(() => window.exporting);
    await idle(page);
    return {asked, html: (await caughtDownloads(page)).at(-1)};
  };
  const opened = async html => {
    const file = await browser.newPage();
    await file.setContent(html, {waitUntil: 'load'});
    return file;
  };
  const read = file => file.evaluate(ids => {
    const firstLine = document.querySelector(`#note-${ids.root} > .note-content:not(.note-content-collapsed) p`);
    const link = document.querySelector(`#note-${ids.root} > .note-content:not(.note-content-collapsed) .note-reference-link-static`);
    const rule = document.querySelector('.html-export-linked-rule');
    const heading = document.querySelector('.html-export-linked-heading');
    const hotel = document.getElementById(`note-${ids.hotel}`);
    return {
      firstLine: firstLine.textContent,
      hasTagsShown: document.querySelector('.note-own-tags') !== null,
      linkGoes: link.classList.contains('note-reference-link-in-page'),
      // The linked notes sit under the rule: Hotel after it, Room inside Hotel.
      linked: rule === null ? null : {
        heading: heading === null ? null : heading.textContent,
        headingUnderRule: heading !== null && rule.nextElementSibling === heading,
        hotelUnderRule: hotel !== null && (rule.compareDocumentPosition(hotel) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        roomUnderHotel: hotel !== null && hotel.querySelector(`:scope > .note-children > #note-${ids.room}`) !== null,
        hotelLinkGoes: hotel !== null && hotel.querySelector(':scope > .note-content .note-reference-link-static').classList.contains('note-reference-link-in-page'),
        hotelInSight: hotel !== null && (box => box.height > 0 && box.top >= 0 && box.top < window.innerHeight)(hotel.getBoundingClientRect()),
      },
      hasBank: document.getElementById(`note-${ids.bank}`) !== null,
    };
  }, ids);

  // As the dialog opens: the data ticked, linked notes not.
  const asOffered = await exportWith([]);
  assert.deepEqual(asOffered.asked, [{id: 'export-linked-notes-include', label: 'Include 1 Referenced Note', checked: false}, DATA_BOX],
    'the linked notes are offered unticked, above the data, which is ticked');
  assert.equal(asOffered.html.split('\n', 1)[0], '<!-- MetaList export, format 1 -->', 'the file says what it is first');
  assert.equal(carriedTags(asOffered.html, ids.root), 'travel jogging:miles=3 @serif', 'the tags travel as written, out of sight');
  let file = await opened(asOffered.html);
  try {
    assert.deepEqual(await read(file), {
      firstLine: 'Tagged trip', hasTagsShown: false, linkGoes: false, linked: null, hasBank: false,
    }, 'no tag shows on the page; the link out of the page is text');
  } finally {
    await file.close();
  }

  // The data unticked, linked notes ticked.
  const chosen = await exportWith(['export-data-include', 'export-linked-notes-include']);
  assert.equal(carriedTags(chosen.html, ids.root), null, 'unticked: no MetaList data in the file');
  file = await opened(chosen.html);
  try {
    const before = await read(file);
    assert.deepEqual([before.firstLine, before.hasTagsShown], ['Tagged trip', false], 'no tags in the page either way');
    assert.deepEqual([before.linkGoes, before.linked, before.hasBank], [true, {
      heading: 'Referenced Notes:', headingUnderRule: true, hotelUnderRule: true, roomUnderHotel: true, hotelLinkGoes: false, hotelInSight: false,
    }, false], 'the linked note follows the page under a rule with the note under it; its own link to yet another note stays text');
    await file.click(`#note-${ids.root} > .note-content:not(.note-content-collapsed) .note-reference-link-in-page`);
    assert.equal((await read(file)).linked.hotelInSight, true, 'pressing the link brings the linked note into sight');
  } finally {
    await file.close();
  }

  // A print offers neither: paper has no links to follow and is read, not imported.
  await page.evaluate(async id => {
    const {printNotes} = await import('/static/js/modules/mode-manager/services/print-service.js');
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    window.printing = printNotes(id, CommandPalette.getAiSettings());
  }, ids.root);
  await waitForAppFinished(page);
  assert.deepEqual(await boxes(), [], 'a print offers no data and no linked notes');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.printing);
  await idle(page);
  await page.evaluate(async ids => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    for (const id of ids) await NotesAPI.deleteNote(id);
  }, [ids.root, ids.hotel, ids.bank]);
  await reloadApp(page);
}

async function exportedEmbedCase(browser, page) {
  const ids = await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const source = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(source.id, '<p>Packing list</p>', '');
    const kid = await NotesAPI.createChild(source.id, '');
    await NotesAPI.saveNoteAtCurrentRevision(kid.id, '<p>Clothes</p>', '');
    const grandkid = await NotesAPI.createChild(kid.id, '');
    await NotesAPI.saveNoteAtCurrentRevision(grandkid.id, '<p>Rain jacket</p>', '');
    await NotesAPI.setCollapsedBulk([kid.id], true);
    const holder = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(holder.id, `<p>![[${source.id}]]</p>`, '');
    return {source: source.id, kid: kid.id, grandkid: grandkid.id, holder: holder.id};
  });
  await reloadApp(page);
  const htmlText = await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const {blob} = await NotesAPI.exportCurrentViewAsHtml('light', {noteId: id, includeCredentials: false, includeFiles: false, includeData: false, includeRules: false, includeLinkedNotes: false, title: ''});
    return blob.text();
  }, ids.holder);
  const file = await browser.newPage();
  try {
    await file.setContent(htmlText, {waitUntil: 'load'});
    // Drawn as in MetaList: the holder takes the embed tint, and its embed has no panel of its own.
    const colours = await file.evaluate(id => {
      const tint = document.createElement('div');
      tint.style.background = 'var(--embed-tint-1)';
      document.body.appendChild(tint);
      const expected = getComputedStyle(tint).backgroundColor;
      tint.remove();
      const holder = document.getElementById(`note-${id}`);
      const block = holder.querySelector(':scope > .note-content .note-reference-block');
      const style = getComputedStyle(holder);
      return {
        holder: style.backgroundColor === expected, panel: getComputedStyle(block).backgroundColor,
        // Paper keeps them: browsers drop backgrounds when printing unless asked not to.
        onPaper: [style.printColorAdjust, style.webkitPrintColorAdjust].includes('exact'),
      };
    }, ids.holder);
    assert.deepEqual(colours, {holder: true, panel: 'rgba(0, 0, 0, 0)', onPaper: true},
      'the holder is tinted, its embed has no panel, and paper keeps the tint');
    const state = () => file.evaluate(ids => {
      const kid = document.querySelector(`#note-${ids.holder} [data-embed-note-id="${ids.kid}"]`);
      const toggle = kid.querySelector(':scope > .note-embed-body > .note-embed-collapse-toggle');
      const shownText = [...document.querySelectorAll(`#note-${ids.holder} .note-embed-content`)]
        .filter(content => content.getBoundingClientRect().height > 0).map(content => content.textContent.trim());
      return {
        expanded: toggle.getAttribute('aria-expanded'),
        arrowShown: toggle.getBoundingClientRect().width > 0,
        clothes: shownText.filter(text => text === 'Clothes').length,
        rainJacket: shownText.includes('Rain jacket'),
      };
    }, ids);
    assert.deepEqual(await state(), {expanded: 'false', arrowShown: true, clothes: 1, rainJacket: false},
      'the embedded note starts collapsed, as in MetaList: its first line, no children');
    await file.click(`#note-${ids.holder} [data-embed-note-id="${ids.kid}"] > .note-embed-body > .note-embed-collapse-toggle`);
    assert.deepEqual(await state(), {expanded: 'true', arrowShown: true, clothes: 1, rainJacket: true}, 'its arrow expands it');
    await file.click(`#note-${ids.holder} [data-embed-note-id="${ids.kid}"] > .note-embed-body > .note-embed-collapse-toggle`);
    assert.deepEqual(await state(), {expanded: 'false', arrowShown: true, clothes: 1, rainJacket: false}, 'and collapses it again');
  } finally {
    await file.close();
  }
  await page.evaluate(async ids => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(ids.holder);
    await NotesAPI.deleteNote(ids.source);
  }, ids);
}

// A download carries its files inside the page unless the dialog's box is unticked (decided
// 2026-11-29; docs/ui/controls.md, "Files in an HTML export"): pressing a file's card in the
// exported page saves the file, byte for byte; a print is asked nothing about files.
const CARRIED_NAME = 'lease terms.bin';
const CARRIED_BYTE_VALUES = 256;
const CARRIED_REPEATS = 300;

async function carriedFilesCase(browser, page) {
  const noteId = await page.evaluate(async ({name, values, repeats}) => {
    const {NotesAPI, FilesAPI} = await import('/static/js/modules/api-client.js');
    const bytes = new Uint8Array(values * repeats).map((_, index) => index % values);
    const fileId = (await FilesAPI.uploadFile(new File([bytes], name, {type: 'application/octet-stream'}))).file_id;
    const note = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(note.id, `<p>The lease</p><p>![[${fileId}]]</p>`, '');
    return note.id;
  }, {name: CARRIED_NAME, values: CARRIED_BYTE_VALUES, repeats: CARRIED_REPEATS});
  await reloadApp(page);
  await catchDownloads(page);
  const filesBox = () => page.evaluate(() => {
    const box = document.getElementById('export-files-include');
    return box === null ? null : {checked: box.checked, label: box.closest('label').textContent};
  });
  const exportWith = async tick => {
    await page.evaluate(async id => {
      const {exportNotes} = await import('/static/js/modules/mode-manager/services/export-service.js');
      const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
      window.exporting = exportNotes(id, CommandPalette.getAiSettings());
    }, noteId);
    await waitForAppFinished(page);
    const asked = await filesBox();
    if (!tick) await page.click('#export-files-include');
    await page.keyboard.press('Enter');
    await page.evaluate(() => window.exporting);
    await idle(page);
    return {asked, html: (await caughtDownloads(page)).at(-1)};
  };

  const carried = await exportWith(true);
  assert.deepEqual(carried.asked, {checked: true, label: 'Include 1 File (75.0 KB)'}, 'the files are included unless unticked, their size said');
  const file = await browser.newPage();
  try {
    await file.setContent(carried.html, {waitUntil: 'load'});
    const saved = await file.evaluate(async () => {
      const caught = [];
      const createObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = blob => { caught.push({blob}); return createObjectURL(blob); };
      HTMLAnchorElement.prototype.click = function () { caught.at(-1).name = this.download; };
      const card = document.querySelector('.note-file-reference-link-static[data-export-file]');
      card.click();
      const bytes = new Uint8Array(await caught[0].blob.arrayBuffer());
      return {
        name: caught[0].name, length: bytes.length, type: caught[0].blob.type,
        isSame: bytes.every((value, index) => value === index % 256),
        cursor: getComputedStyle(card).cursor, saves: caught.length,
      };
    });
    assert.deepEqual(saved, {name: CARRIED_NAME, length: CARRIED_BYTE_VALUES * CARRIED_REPEATS, type: 'application/octet-stream',
      isSame: true, cursor: 'pointer', saves: 1}, 'pressing the card in the exported page saves the file as it was');
  } finally {
    await file.close();
  }

  const leftOut = await exportWith(false);
  assert.ok(!leftOut.html.includes(' data-export-file="file-') && !leftOut.html.includes('<script type="application/octet-stream"'),
    'unticked: the page carries no file');
  assert.ok(leftOut.html.includes(CARRIED_NAME), 'unticked: the card still names the file');

  // A print is asked nothing about files.
  await openNoteMenu(page, noteId);
  await chooseFromMenu(page, ['Print', 'Note…']);
  assert.equal(await filesBox(), null, 'a print has no box for files');
  await page.keyboard.press('Escape');
  await idle(page);
  await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(id);
  }, noteId);
  await reloadApp(page);
}

// MetaList to MetaList (docs/design/metalist-html-exchange.md): a note exported with its data,
// deleted, and the file dropped back on MetaList comes back as it was, by the import walkthrough:
// the drop asks first, the walkthrough opens on its choices, and the import ends on a search of it.
async function importedBackCase(page) {
  const ids = await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const root = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(root.id, '<p>Round trip</p><p>Second line</p>', 'kyoto @serif');
    const child = await NotesAPI.createChild(root.id, '');
    await NotesAPI.saveNoteAtCurrentRevision(child.id, '<p>Day one</p>', '');
    await NotesAPI.setCollapsedSubtree(root.id, true);
    return {root: root.id, child: child.id};
  });
  await reloadApp(page);
  await catchDownloads(page);
  await page.evaluate(async id => {
    const {exportNotes} = await import('/static/js/modules/mode-manager/services/export-service.js');
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    window.exporting = exportNotes(id, CommandPalette.getAiSettings());
  }, ids.root);
  await waitForAppFinished(page);
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.exporting);
  await idle(page);
  const exported = (await caughtDownloads(page)).at(-1);
  await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(id);
  }, ids.root);
  await reloadApp(page);
  assert.equal(await page.$(`.note[data-note-id="${ids.root}"]`), null, 'the note is gone before the import');

  // Dropped on the list, as from the desktop.
  await page.evaluate(html => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([html], 'Round trip.html', {type: 'text/html'}));
    const list = document.querySelector('.note');
    for (const type of ['dragenter', 'dragover', 'drop']) {
      list.dispatchEvent(new DragEvent(type, {bubbles: true, cancelable: true, dataTransfer: transfer, clientX: 300, clientY: 200}));
    }
  }, exported);
  await page.waitForSelector('#bookmarks-drop-choice-import', {visible: true});
  assert.equal(await page.$eval('#bookmarks-drop-choice-modal h2', title => title.textContent), 'MetaList export');
  assert.equal(await page.$eval('#bookmarks-drop-choice-import', button => button.textContent.trim()), 'Import Notes');
  await page.click('#bookmarks-drop-choice-import');
  await page.waitForFunction(() => document.querySelector('#import-wizard .wizard-screen-title')?.textContent === 'What should be imported?');
  assert.deepEqual(await page.$$eval('#import-wizard [data-choice-key="metalistLevel"]', cards => cards.map(card => [
    card.querySelector('.wizard-choice-title').textContent, card.getAttribute('aria-pressed')])),
  [['Notes only', 'false'], ['Notes and tags', 'true']], 'what the file carries is offered, the most of it chosen');
  await page.click('#import-wizard .wizard-next');
  await page.waitForFunction(() => document.querySelector('#import-wizard .wizard-screen-title')?.textContent === 'Ready to import');
  await page.waitForFunction(() => document.querySelector('#import-wizard .wizard-stat') !== null);
  assert.deepEqual(await page.$$eval('#import-wizard .wizard-stat', stats => stats.map(stat => [
    stat.textContent, stat.nextElementSibling.textContent])), [['2', 'notes will come in']]);
  await page.click('#import-wizard .wizard-next');
  await page.waitForFunction(() => getComputedStyle(document.getElementById('import-wizard')).display === 'none');
  await idle(page);

  const back = await page.evaluate(ids => {
    const root = document.querySelector(`.note[data-note-id="${ids.root}"]`);
    return {
      search: document.querySelector('input[aria-label="Search notes"]').value,
      text: root === null ? null : root.querySelector(':scope > .note-content').textContent,
      tags: root === null ? null : root.dataset.noteTags,
      collapsed: root === null ? null : root.dataset.isCollapsed,
    };
  }, ids);
  assert.match(back.search, /^imported:source=metalist:at=\S+$/, 'it ends on a search of the import');
  assert.equal(back.text, 'Round trip', 'the note is back, under its own id, folded to its first line');
  assert.equal(back.collapsed, 'true');
  assert.match(back.tags, /^kyoto @serif imported:source=metalist:at=\S+:from="Round trip"$/, 'its tags as written, and the import\'s');
  await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(id);
  }, ids.root);
  await reloadApp(page);
}

export async function checkExportAndPrint(browser, page) {
  await reloadApp(page);
  const ids = await createTrip(page);
  await reloadApp(page);
  await exportedFileCase(browser, page, ids);
  await exportedEmbedCase(browser, page);
  await linksInThePageCase(browser, page);
  await exportPasswordsCase(browser, page, ids);
  // Stands in for the browser's print dialog, in the print frame only.
  const printDialog = await page.evaluateOnNewDocument(() => {
    if (window.frameElement !== null && window.frameElement.classList.contains('print-frame')) {
      window.print = () => { window.parent.printDialogs.push(document.title); };
    }
  });
  await page.evaluate(() => { window.printDialogs = []; });
  await printNoteCase(page, ids);
  await aiTitleCase(page, ids);
  await printViewCase(page);
  assert.equal(await page.evaluate(() => window.printDialogs.length), 2, 'cancelling opens no dialog');
  await page.removeScriptToEvaluateOnNewDocument(printDialog.identifier);
  await wrappingCase(browser, page);
  await imageBoundsCase(browser, page);
  // Last: they reload the page, and with it what the cases above set up on the page to catch downloads.
  await tagsAndLinkedNotesCase(browser, page);
  await carriedFilesCase(browser, page);
  await importedBackCase(page);
  await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(id);
  }, ids.trip);
  await reloadApp(page);
}
