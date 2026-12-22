// The core browser smoke suite (and full inline smoke when BROWSER_TEST_SUITE is unset).
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

import {waitForAppFinished} from './browser-app-idle.mjs';
import {checkAiHistoryExport} from './browser-ai-history-regressions.mjs';
import {checkAiNoteTagSuggestions} from './browser-ai-note-tag-regressions.mjs';
import {checkAiSelectedNote} from './browser-ai-selected-note-regressions.mjs';
import {checkOpenAiSettings} from './browser-ai-settings-regressions.mjs';
import {checkClickCaret} from './browser-click-caret-regressions.mjs';
import {checkCollapseOutlines} from './browser-collapse-outline-regressions.mjs';
import {checkDeleteWarning} from './browser-delete-warning-regressions.mjs';
import {checkDictationPaste} from './browser-dictation-paste-regressions.mjs';
import {checkEditableEmbeds} from './browser-editable-embed-regressions.mjs';
import {checkExportAndPrint} from './browser-export-print-regressions.mjs';
import {checkFileDropPreviews} from './browser-file-drop-preview-regressions.mjs';
import {checkFloatingNotes} from './browser-floating-note-regressions.mjs';
import {checkFoldArrows} from './browser-fold-arrow-regressions.mjs';
import {checkPastedHeadingFormatting} from './browser-formatting-regressions.mjs';
import {checkListEdges} from './browser-list-edge-regressions.mjs';
import {checkMoveToBottom} from './browser-move-to-bottom-regressions.mjs';
import {checkNotePaste} from './browser-note-paste-regressions.mjs';
import {checkPasteFormats} from './browser-paste-format-regressions.mjs';
import {checkRobotProposals} from './browser-robot-proposal-regressions.mjs';
import {checkExitEditScroll} from './browser-scroll-regressions.mjs';
import {checkSearchInputRejected} from './browser-search-input-regressions.mjs';
import {setFirstPasswordAndOpenLogin} from './browser-set-password.mjs';
import {checkBackgroundSortMenu} from './browser-sort-menu-regressions.mjs';
import {checkSortedTabs} from './browser-sorted-tab-regressions.mjs';
import {checkAdditionalStateTransitions, checkEditingShortcutSequences} from './browser-state-regressions.mjs';
import {checkTagDoubleClickSelection} from './browser-tag-selection-regressions.mjs';
import {checkTagSuggestionMenu} from './browser-tag-suggestion-menu-regressions.mjs';
import {checkUnchangedSettingsSaves} from './browser-unchanged-save-regressions.mjs';
import {checkAppUpdates} from './browser-update-regressions.mjs';
import {checkUrlCleaning} from './browser-url-cleaning-regressions.mjs';
import {assertLoginLogoGeometry} from './browser-validation/login-logo-geometry.mjs';
import {holdFor, pollUntil} from './browser-waits.mjs';
import {checkWritingAssistantCorrections} from './browser-writing-assistant-regressions.mjs';

const RAPID_CLICK_GAP_MS = 25;
const PRESS_HELD_MS = 600;
const RESTORE_RESTART_WITHIN_MS = 30_000;

export async function runCoreSuite({page, browser, directory, origin, getLogs, errors, pageFailure, updateFixture, runsSuitesInline}) {
  await checkAppUpdates(page, updateFixture);
  await checkOpenAiSettings(page);
  await checkUnchangedSettingsSaves(page);
  if (runsSuitesInline) {
    await checkAiHistoryExport(page);
    await checkWritingAssistantCorrections(page);
    await checkExitEditScroll(page);
    await checkMoveToBottom(page);
    await checkListEdges(page);
    await checkTagSuggestionMenu(page);
    await checkPasteFormats(page);
    await checkAiNoteTagSuggestions(page);
    await checkRobotProposals(page);
    await checkExportAndPrint(browser, page);
    await checkUrlCleaning(page);
    await checkNotePaste(page);
    await checkFoldArrows(browser, page);
    await checkClickCaret(page);
    await checkEditableEmbeds(page);
    await checkCollapseOutlines(page);
    await checkDeleteWarning(page);
    await checkSortedTabs(page);
  }
  await waitForAppFinished(page);
  await page.mouse.move(30, 300);
  await page.mouse.move(30, 320);
  await page.mouse.move(50, 320);
  await page.mouse.move(50, 320);
  assert.deepEqual(errors, []);
  console.log('PASS initial pointer movement with unchanged coordinates');
  const noteId = await page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const created = await NotesAPI.createNote(null, '');
    await NotesAPI.saveNoteAtCurrentRevision(created.id, '<p>Browser smoke original</p><p>Collapse smoke second line</p>', '');
    await NotesAPI.saveNoteAtCurrentRevision(created.id, '<p>Browser smoke changed</p>', '');
    const undone = await NotesAPI.undo();
    if (undone.status !== 'success') throw new Error('Undo failed');
    return created.id;
  });
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await page.waitForFunction(() => document.body.textContent.includes('Browser smoke original'));
  assert(!await page.evaluate(() => document.body.textContent.includes('Browser smoke changed')));
  console.log('PASS browser initialization, create/edit/undo, and reload');

  const initiallyCollapsed = await page.$eval(`[data-note-id="${noteId}"]`, note => note.classList.contains('collapsed'));
  for (const isCollapsed of [!initiallyCollapsed, initiallyCollapsed, !initiallyCollapsed, initiallyCollapsed]) {
    await page.click(`[data-note-id="${noteId}"] > .note-collapse-toggle`);
    await page.waitForFunction(async (noteId, isCollapsed) => {
      const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
      const note = document.querySelector(`[data-note-id="${noteId}"]`);
      return !ModeContextInstance.isLoading
        && !note.classList.contains('is-collapse-transitioning')
        && note.classList.contains('collapsed') === isCollapsed;
    }, {}, noteId, isCollapsed);
    assert.deepEqual(errors, []);
  }
  console.log('PASS repeated collapse/expand button clicks without an active drag');

  const rapidButton = await page.$(`[data-note-id="${noteId}"] > .note-collapse-toggle`);
  const rapidBounds = await rapidButton.boundingBox();
  assert(rapidBounds, 'Collapse button must be visible');
  for (let count = 0; count < 8; count += 1) {
    await page.mouse.click(rapidBounds.x + rapidBounds.width / 2, rapidBounds.y + rapidBounds.height / 2);
    await holdFor(RAPID_CLICK_GAP_MS, 'rapid clicks a set time apart, landing while the collapse animates');
  }
  await page.waitForFunction(async noteId => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return !ModeContextInstance.isLoading
      && !document.querySelector(`[data-note-id="${noteId}"]`).classList.contains('is-collapse-transitioning');
  }, {}, noteId);
  assert.deepEqual(errors, []);
  console.log('PASS rapid collapse clicks during animation');

  for (const release of ['outside', 'held', 'blur', 'outside', 'held', 'blur']) {
    const before = await page.$eval(`[data-note-id="${noteId}"]`, note => note.classList.contains('collapsed'));
    const button = await page.$(`[data-note-id="${noteId}"] > .note-collapse-toggle`);
    const bounds = await button.boundingBox();
    assert(bounds, 'Collapse button must be visible');
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.waitForFunction(async (noteId, before) => {
      const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
      const note = document.querySelector(`[data-note-id="${noteId}"]`);
      return !ModeContextInstance.isLoading && !note.classList.contains('is-collapse-transitioning')
        && note.classList.contains('collapsed') !== before;
    }, {}, noteId, before);
    if (release === 'held') await holdFor(PRESS_HELD_MS, 'the press held down before its release');
    if (release !== 'held') await page.mouse.move(5, 500);
    if (release === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.mouse.up();
    await waitForAppFinished(page);
    assert.equal(await page.$eval(`[data-note-id="${noteId}"]`, note => note.classList.contains('collapsed')), !before);
    assert.deepEqual(errors, []);
  }
  console.log('PASS interrupted, held, and blurred collapse gestures without double activation');

  await page.click(`[data-note-id="${noteId}"] .note-content`);
  await page.waitForFunction(async () => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return ModeContextInstance.isEditing && !ModeContextInstance.isLoading;
  });
  await page.keyboard.type(' editor-transition-check');
  await page.waitForFunction(() => document.querySelector('.note.editing .note-content').textContent.includes('editor-transition-check'));
  const collapsedEditSession = await page.evaluate(async noteId => {
    const {collapseNote} = await import('/static/js/modules/mode-manager/actions/note-actions.js');
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    await CommandGate.runWhenFree('smoke.collapse', () => collapseNote(noteId));
    return {
      isEditing: ModeContextInstance.isEditing,
      currentNoteId: ModeContextInstance.currentNoteId,
      isCollapsed: document.querySelector(`[data-note-id="${noteId}"]`).classList.contains('collapsed'),
    };
  }, noteId);
  assert.deepEqual(collapsedEditSession, {
    isEditing: false,
    currentNoteId: null,
    isCollapsed: true,
  });
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  assert.equal(await page.$eval(`[data-note-id="${noteId}"]`, note => note.classList.contains('collapsed')), true);
  await page.click(`[data-note-id="${noteId}"] > .note-collapse-toggle`);
  await page.waitForFunction(noteId => {
    const note = document.querySelector(`[data-note-id="${noteId}"]`);
    return !note.classList.contains('collapsed')
      && note.querySelector('.note-content').textContent.includes('editor-transition-check');
  }, {}, noteId);
  console.log('PASS collapsing an edited note saves, exits editing, and persists the draft');
  await page.evaluate(async noteId => {
    const {actionSelectNote} = await import('/static/js/modules/mode-manager/actions/selection-actions.js');
    await actionSelectNote(noteId, {
      initialCaretVisibility: 'visible',
      recordEditInteraction: false,
    });
  }, noteId);
  await page.waitForFunction(async noteId => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return ModeContextInstance.isEditing
      && ModeContextInstance.currentNoteId === noteId
      && !ModeContextInstance.isLoading;
  }, {}, noteId);
  await page.keyboard.type(' post-collapse-undo-check');
  await page.waitForFunction(() => document.querySelector('.note.editing .note-content').textContent.includes('post-collapse-undo-check'));
  assert.deepEqual(errors, []);
  for (const endOffset of [4, 1]) {
    const expectedSelection = await page.evaluate(endOffset => {
      const content = document.querySelector('.note.editing .note-content');
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
      const text = walker.nextNode();
      if (!text || text.length < 4) throw new Error('Expected editor text for Tab selection regression');
      const range = document.createRange();
      range.setStart(text, 1);
      range.setEnd(text, endOffset);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    }, endOffset);
    for (let count = 0; count < 3; count += 1) {
      await page.keyboard.press('Tab');
      await page.waitForFunction(() => document.activeElement.classList.contains('note-tag-bar-input'));
      await page.keyboard.down('Shift');
      await page.keyboard.press('Tab');
      await page.keyboard.up('Shift');
      await page.waitForFunction(() => document.activeElement.classList.contains('note-content'));
      assert.deepEqual(await page.evaluate(() => {
        const selection = window.getSelection();
        return [selection.toString(), selection.getRangeAt(0).startOffset, selection.getRangeAt(0).endOffset];
      }), [expectedSelection, 1, endOffset]);
      assert.deepEqual(errors, []);
    }
  }
  console.log('PASS repeated Tab/Shift+Tab preserves editor selections and caret positions');
  await page.keyboard.press('Escape');
  await page.waitForFunction(async () => {
    const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
    return !ModeContextInstance.isEditing && !ModeContextInstance.isLoading;
  });
  await page.evaluate(async () => {
    const {actionUndo} = await import('/static/js/modules/mode-manager/actions/history-actions.js');
    await actionUndo();
  });
  await page.waitForFunction(() => {
    return document.body.textContent.includes('editor-transition-check')
      && !document.body.textContent.includes('post-collapse-undo-check');
  });
  assert.deepEqual(errors, []);
  console.log('PASS real editor input, save, deselection, and undo');

  await checkPastedHeadingFormatting(page);
  assert.deepEqual(errors, []);

  await page.evaluate(async () => {
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    await CommandPalette.open();
  });
  await page.keyboard.type('help');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  for (const [method, args] of [['openKeyboardShortcutsHelp', []], ['openVersionInfo', []], ['openVersionInfo', []], ['openOntologyEditor', []], ['openReminders', [{search: ''}]], ['openCreateNamespace', []], ['openOpenNamespace', []], ['openManageNamespacePorts', []], ['openBackupRestore', []], ['openNoteLayoutAppearance', []], ['openSearchSuggestionStatistics', []], ['openMemoryUsage', []], ['openReminders', [{search: ''}]], ['openOntologyEditor', []]]) {
    console.log(`Checking modal ${method}`);
    await page.evaluate(async ({method, args}) => {
      const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
      await CommandPalette[method](...args);
    }, {method, args});
    await waitForAppFinished(page);
    if (method === 'openVersionInfo') {
      await page.waitForSelector('#version-info-modal .version-info-table');
      const version = await page.evaluate(async () => {
        const {CONFIG} = await import('/static/js/modules/config.js');
        const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
        const response = await fetch(CONFIG.API.AUTH.STATUS, {headers:buildSessionHeaders(false)});
        if (!response.ok) throw new Error('Version smoke status request failed');
        return (await response.json()).version;
      });
      assert.equal(await page.$eval('#version-info-modal .version-info-table td', cell => cell.textContent.trim()), version);
    }
    if (method === 'openMemoryUsage') {
      await page.waitForSelector('#memory-usage-modal .memory-usage-table');
      const memoryRows = await page.$$eval('#memory-usage-modal .memory-usage-table:not(.memory-usage-breakdown):not(.memory-usage-unlock) tr',
        rows => rows.map(row => [row.querySelector('th').textContent.trim(), row.querySelector('td').textContent.trim()]));
      assert.deepEqual(memoryRows.map(([label]) => label), ['Server process memory now',
        'Server process memory at its peak', 'Measured as', 'Notes held decrypted in memory', 'Server running for']);
      assert.match(memoryRows[0][1], /^[0-9.,]+ MB$/, `memory now: ${memoryRows[0][1]}`);
      assert.match(memoryRows[2][1], /^(footprint|resident memory), as /, `measured as: ${memoryRows[2][1]}`);
      assert.match(memoryRows[3][1], /^[0-9,]+ notes, [0-9.,]+ MB of text$/, `notes held: ${memoryRows[3][1]}`);
      await page.click('#memory-usage-measure-btn');
      await page.waitForSelector('#memory-usage-modal .memory-usage-breakdown');
      const partRows = await page.$$eval('#memory-usage-modal .memory-usage-breakdown tr:not(.memory-usage-field)',
        rows => rows.map(row => [row.querySelector('th').textContent.trim(), row.querySelector('td').textContent.trim()]));
      assert.deepEqual(partRows.map(([label]) => label), ['Note text cache', 'Note store (tree, tags, references)',
        'Search index', 'Reference suggestions', 'Rendered note views', 'Open views per tab', 'Link titles', 'Attachments index', 'Undo history',
        'Everything else (Python, libraries, free space)']);
      for (const [label, value] of partRows.slice(0, -1)) {
        assert.match(value, /^[0-9.,]+ MB$/, `${label}: ${value}`);
      }
      const fieldLabels = await page.$$eval('#memory-usage-modal .memory-usage-field th', cells => cells.map(cell => cell.textContent.trim()));
      assert(fieldLabels.includes('note_map') && fieldLabels.includes('tag_notes_casefold'), `fields: ${fieldLabels}`);
      await page.evaluate(() => {
        window.memoryUsageCopies = [];
        navigator.clipboard.writeText = async text => { window.memoryUsageCopies.push(text); };
      });
      await page.click('#memory-usage-copy-btn');
      await page.waitForFunction(() => window.memoryUsageCopies.length === 1);
      const copied = (await page.evaluate(() => window.memoryUsageCopies[0])).split('\n');
      assert.equal(copied[0], 'MetaList memory usage');
      assert.match(copied[1], /^Server process memory now: [0-9.,]+ MB$/, `copied: ${copied[1]}`);
      assert(copied.some(line => /^What holds it \(measured in [0-9.,]+ s\)$/.test(line)), `copied: ${copied}`);
      assert(copied.some(line => /^Search index: [0-9.,]+ MB$/.test(line)), `copied: ${copied}`);
      assert(copied.some(line => /^    tag_notes_casefold: [0-9.,]+ MB$/.test(line)), `copied: ${copied}`);
      await page.click('#memory-usage-refresh-btn');
      await page.waitForSelector('#memory-usage-modal .memory-usage-table');
      await page.waitForFunction(() => !document.querySelector('#memory-usage-refresh-btn').disabled);
      assert.equal(await page.$('#memory-usage-modal .memory-usage-breakdown'), null, 'Refresh clears the breakdown');
      assert.notEqual(await page.$('#memory-usage-measure-btn'), null, 'Measure is offered again');
    }
    assert.deepEqual(errors, []);
    await page.keyboard.press('Escape');
    await page.waitForFunction(async () => {
      const {ModeContextInstance} = await import('/static/js/modules/mode-manager/mode-context.js');
      return ModeContextInstance.modalStack.length === 0;
    });
  }
  console.log('PASS palette navigation and modal open/close lifecycles');
  await checkAdditionalStateTransitions(page);
  await checkEditingShortcutSequences(page);
  await checkTagDoubleClickSelection(page);
  await checkBackgroundSortMenu(page);
  if (runsSuitesInline) {
    await checkSearchInputRejected(page);
    await checkDictationPaste(page);
    await checkFileDropPreviews(page);
  }
  await checkFloatingNotes(page);
  if (runsSuitesInline) await checkAiSelectedNote(page);
  assert.deepEqual(errors, []);

  await page.evaluate(async () => {
    const {ModeContextInstance: state} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {createTabOnServer, persistTabStateSnapshot} = await import('/static/js/modules/mode-manager/services/tab-state-service.js');
    const {switchToTabContext} = await import('/static/js/modules/mode-manager/events/keyboard-events.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const originalTabId = state.activeTabId;
    await CommandGate.run('smoke.tabs', async () => {
      await persistTabStateSnapshot();
      const response = await createTabOnServer(originalTabId, false, false);
      state.hydrateTabState(response);
      await switchToTabContext(response.newTabId, {animateNoteChanges: false});
      if (state.activeTabId !== response.newTabId) throw new Error('New tab was not selected');
      await switchToTabContext(originalTabId, {animateNoteChanges: false});
      if (state.activeTabId !== originalTabId) throw new Error('Original tab was not restored');
    });
  });
  await waitForAppFinished(page);
  assert.deepEqual(errors, []);
  console.log('PASS tab creation and switching with shared query and scroll values');

  const secondNoteId = await page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const second = await NotesAPI.createNote(noteId, '');
    await NotesAPI.saveNoteAtCurrentRevision(second.id, '<p>Ordering smoke sibling</p>', '');
    await NotesAPI.moveNote(noteId, second.id, 'BEFORE', null);
    await NotesAPI.deleteNote(second.id);
    const restored = await NotesAPI.undo();
    if (restored.status !== 'success') throw new Error('Delete undo failed');
    return second.id;
  }, noteId);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await page.waitForFunction(() => document.body.textContent.includes('Ordering smoke sibling'));
  const orderedIds = await page.$$eval('.note[data-note-id]', notes => notes.map(note => note.dataset.noteId));
  assert(orderedIds.includes(noteId) && orderedIds.includes(secondNoteId), 'Expected both reordered notes');
  assert(orderedIds.indexOf(noteId) < orderedIds.indexOf(secondNoteId), 'Reload changed sibling ordering');
  console.log('PASS sibling move, delete/undo, and ordering after reload');

  const vendorChecks = await page.evaluate(async () => {
    const dirty = '<img src="invalid" onerror="window.__auditXss=1"><script>window.__auditXss=1</script><p>safe</p>';
    const clean = window.DOMPurify.sanitize(dirty);
    const fragment = new DOMParser().parseFromString(clean, 'text/html').body;
    const {loadMermaidApi, buildMermaidConfig} = await import('/static/js/modules/mode-manager/services/mermaid-render-service.js');
    const mermaid = await loadMermaidApi(document);
    mermaid.initialize(buildMermaidConfig('default'));
    const rendered = await mermaid.render('audit-mermaid', 'flowchart LR\nA[Start] --> B[Finish]');
    return {
      purifier: window.DOMPurify.version,
      clean: !fragment.querySelector('script,[onerror]') && clean.includes('safe'),
      mermaid: rendered.svg.includes('<svg') && rendered.svg.includes('Finish'),
      executed: window.__auditXss === 1,
    };
  });
  assert.equal(vendorChecks.purifier, '3.5.0');
  assert(vendorChecks.clean && vendorChecks.mermaid && !vendorChecks.executed);
  console.log('PASS actual vendored sanitization and Mermaid rendering');

  const probeImage = `${origin}/static/img/sanitizer-probe.png`;
  const remoteImage = 'https://example.com/sanitizer-probe-remote.png';
  const probeRequests = [];
  const recordProbe = request => {
    if ([probeImage, remoteImage].includes(request.url())) probeRequests.push(request.url());
  };
  page.on('request', recordProbe);
  const storedProbe = await page.evaluate(async ({probeImage, remoteImage}) => {
    const {sanitizeNoteHtmlForStorage} = await import('/static/js/modules/note-html-sanitizer.js');
    return sanitizeNoteHtmlForStorage(`<p>Probe</p><img src="/static/img/favicon.ico" `
      + `data-remote-image-source-url="${remoteImage}"><img src="${probeImage}">`);
  }, {probeImage, remoteImage});
  const controlImage = `${origin}/static/img/favicon.ico?sanitizer-probe-control`;
  const controlRequested = page.waitForRequest(controlImage);
  await page.evaluate(controlImage => { new Image().src = controlImage; }, controlImage);
  await controlRequested;
  page.off('request', recordProbe);
  assert.deepEqual(probeRequests, [], 'sanitizing a note for storage made the page load its images');
  assert(storedProbe.includes(remoteImage), `the remote image keeps its original source: ${storedProbe}`);
  console.log('PASS sanitizing a note for storage loads none of its images');

  await page.evaluate(async () => {
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    const form = new FormData();
    form.append('file', new File(['browser fixture'], 'fixture.txt', {type:'text/plain'}));
    const uploaded = await fetch('/api2/files/upload', {method:'POST',headers:buildSessionHeaders(false),body:form});
    if (!uploaded.ok) throw new Error(`Upload failed: ${uploaded.status}`);
    const record = await uploaded.json();
    const downloaded = await fetch(`/api2/files/${record.file_id}/download`, {headers:buildSessionHeaders(false)});
    if (await downloaded.text() !== 'browser fixture') throw new Error('Attachment content mismatch');
  });
  console.log('PASS browser attachment round-trip');

  const password = 'Smoke-only-password!2026';
  await setFirstPasswordAndOpenLogin(page, password);
  await page.type('#login-password', password);
  await page.click('#login-form button[type="submit"]');
  await Promise.race([page.waitForSelector('[data-app-ready="true"]', {timeout:30000}), pageFailure]);
  await page.waitForFunction(() => document.body.textContent.includes('Browser smoke original'));
  const backupFilename = await page.evaluate(async () => {
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    const response = await fetch('/api2/auth/backup/create', {method:'POST',headers:buildSessionHeaders(true)});
    if (!response.ok) throw new Error(`Backup failed: ${response.status}`);
    return (await response.json()).backup.filename;
  });
  const backupPath = join(directory,'namespaces','default','backups',backupFilename);
  const backupHash = createHash('sha256').update(await readFile(backupPath)).digest('hex');
  const restoreHeaders = await page.evaluate(async noteId => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    await NotesAPI.saveNoteAtCurrentRevision(noteId, '<p>Changed after backup</p>', '');
    return buildSessionHeaders(true);
  }, noteId);
  await page.goto(`${origin}/static/css/main.css?restore-host`);
  await page.evaluate(async ({restoreHeaders, backupFilename}) => {
    const response = await fetch('/api2/auth/backup/restore', {method:'POST',headers:restoreHeaders,body:JSON.stringify({filename:backupFilename})});
    if (!response.ok) throw new Error(`Restore failed: ${response.status}`);
  }, {restoreHeaders, backupFilename});
  await pollUntil(() => getLogs().split('server stage=startup_complete').length, starts => starts >= 3, RESTORE_RESTART_WITHIN_MS);
  assert(getLogs().split('server stage=startup_complete').length >= 3, 'Restored server did not restart');
  await page.goto(origin);
  await page.waitForSelector('#login-panel[data-revealed="true"] #login-password', {visible:true});
  await page.type('#login-password', password);
  await page.click('#login-form button[type="submit"]');
  await Promise.race([page.waitForSelector('[data-app-ready="true"]', {timeout:30000}), pageFailure]);
  await page.waitForFunction(() => document.body.textContent.includes('Browser smoke original'));
  assert(!await page.evaluate(() => document.body.textContent.includes('Changed after backup')));
  assert.equal(createHash('sha256').update(await readFile(backupPath)).digest('hex'), backupHash);
  console.log('PASS encrypted backup restore, actual restart, reauthentication, and archive immutability');
  await page.evaluate(async () => { const {actionUndo} = await import('/static/js/modules/mode-manager/actions/history-actions.js'); await actionUndo(); });
  await page.waitForFunction(() => document.body.textContent.includes('No actions to undo'));
  console.log('PASS empty undo history shows an explanatory banner');
  await page.evaluate(async () => { const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js'); await CommandPalette.logOutNow({everyDevice: false}); });
  await page.waitForSelector('#login-panel[data-revealed="true"] #login-password', {visible:true});
  await assertLoginLogoGeometry(page, 'login screen after logout');
  console.log('PASS password setup, login, hydration, and logout');
  assert.deepEqual(errors, []);
  console.log('Browser smoke passed');
}
