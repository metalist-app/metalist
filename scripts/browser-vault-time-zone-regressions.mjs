import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';
import { clickAndSelectAll } from './browser-select-field.mjs';

// The vault's own time zone (docs/ui/controls.md, "Vault time zone"), one check per agreed
// case (the maintainer, 2026-12-19): the first browser gives the vault its zone; a browser
// in another zone asks once whether to switch; Time Zone… changes it at any time; and a tag
// rule's day starts at the vault's midnight.
//
// Which zone the browser is in comes from a fixture in sessionStorage (so it survives
// reloads): the page reads its zone from Intl in one place for the card and for the
// X-Metalist-Time-Zone header, and Firefox's driver cannot change a page's zone.

const FIXTURE_KEY = 'vault-time-zone-test-browser-zone';
const PALETTE = '/static/js/modules/command-palette/command-palette-controller.js';
const KEPT_AGAINST_PREFERENCE = 'pref.vault_time_zone_kept_against';
// 25 hours apart (UTC+14 and UTC-11): a moment is never the same day in both.
const KIRITIMATI = 'Pacific/Kiritimati';
const NIUE = 'Pacific/Niue';
const TAG = 'zonecase';
const RULE_TAG = 'kiri-day';

async function idle(page) {
  await waitForAppFinished(page);
}

async function reloadApp(page) {
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
}

// The page reports the fixture's zone as its own while one is set.
async function installBrowserZoneFixture(page) {
  await page.evaluateOnNewDocument(key => {
    const realOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
    Intl.DateTimeFormat.prototype.resolvedOptions = function resolvedOptions() {
      const options = realOptions.call(this);
      const zone = sessionStorage.getItem(key);
      if (zone !== null) return {...options, timeZone: zone};
      return options;
    };
  }, FIXTURE_KEY);
}

async function setBrowserZone(page, zone) {
  await page.evaluate((key, value) => {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  }, FIXTURE_KEY, zone);
}

function vaultZone(page) {
  return page.evaluate(async url => {
    const {CommandPalette} = await import(url);
    const {CONFIG} = await import('/static/js/modules/config.js');
    return CommandPalette._authRequest(CONFIG.API.VAULT_TIME_ZONE.READ, 'GET', null);
  }, PALETTE);
}

function card(page) {
  return page.evaluate(() => {
    const notice = document.getElementById('vault-time-zone-notice');
    if (!notice) return null;
    return {
      text: notice.querySelector('.vault-time-zone-text').textContent,
      switchLabel: notice.querySelector('.vault-time-zone-switch').textContent,
      keepLabel: notice.querySelector('.vault-time-zone-keep').getAttribute('aria-label'),
    };
  });
}

// The browser zones the vault's zone was kept against, as saved: a JSON list, or null
// while nobody has kept it.
function keptAgainst(page) {
  return page.evaluate(async (url, key) => {
    const {CommandPalette} = await import(url);
    return CommandPalette._preferences.getRaw(key);
  }, PALETTE, KEPT_AGAINST_PREFERENCE);
}

function modeState(page) {
  return page.evaluate(async () => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    return {editing: mode.isEditing, current: mode.currentNoteId, modals: mode.modalStack.length};
  });
}

// A note, with a moment before and a moment after the server stamped its creation.
async function createNote(page, html, tags) {
  return page.evaluate(async (html, tags) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const before = new Date().toISOString();
    const note = await NotesAPI.createNote(null, '');
    const after = new Date().toISOString();
    await NotesAPI.saveNoteAtCurrentRevision(note.id, html, tags);
    return {id: note.id, before, after};
  }, html, tags);
}

async function deleteNote(page, noteId) {
  await page.evaluate(async id => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    await NotesAPI.deleteNote(id);
  }, noteId);
}

// A note whose day of creation is known in both test zones: one made while a midnight
// passed in either zone is deleted and made again.
async function createNoteOnAKnownDay(page) {
  const note = await createNote(page, '<p>A note typed today</p>', TAG);
  const isOnOneDay = [KIRITIMATI, NIUE].every(zone => dayIn(zone, note.before) === dayIn(zone, note.after));
  if (isOnOneDay) return {id: note.id, createdAt: note.before};
  await deleteNote(page, note.id);
  return createNoteOnAKnownDay(page);
}

async function startEditingAtEnd(page, noteId) {
  const box = await (await page.$(`.note[data-note-id="${noteId}"] > .note-content`)).boundingBox();
  await page.mouse.click(box.x + box.width - 10, box.y + box.height / 2);
  await idle(page);
  const state = await modeState(page);
  assert.deepEqual([state.editing, state.current], [true, noteId], 'the note is being edited');
  await page.keyboard.press('End');
}

function noteText(page, noteId) {
  return page.$eval(`.note[data-note-id="${noteId}"] > .note-content`, node => node.textContent);
}

async function searchFor(page, query) {
  await clickAndSelectAll(page, '#search-input');
  if (query === '') await page.keyboard.press('Backspace');
  else await page.keyboard.type(query);
  await page.keyboard.press('Escape');
  await idle(page);
}

function shownNoteIds(page) {
  return page.$$eval('.note[data-note-id]', notes => notes.map(note => note.dataset.noteId));
}

async function createRule(page, text) {
  return page.evaluate(async text => {
    const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
    const response = await fetch('/api2/ontology/rules', {method: 'POST', headers: buildSessionHeaders(true), body: JSON.stringify({text})});
    if (!response.ok) throw new Error(`creating rule ${text} failed: ${response.status}`);
    return (await response.json()).id;
  }, text);
}

// The day a moment falls on in a zone, as a rule writes it: 2026-12-13.
function dayIn(zone, isoMoment) {
  return new Intl.DateTimeFormat('en-CA', {timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(isoMoment));
}

async function openTimeZoneDialog(page) {
  await page.evaluate(async url => {
    const {CommandPalette} = await import(url);
    void CommandPalette.openVaultTimeZone();
  }, PALETTE);
  await page.waitForSelector('#vault-time-zone-select', {visible: true});
}

async function closeTimeZoneDialog(page, button) {
  await page.click(button);
  await page.waitForSelector('#vault-time-zone-select', {hidden: true});
  await idle(page);
}

export async function checkVaultTimeZone(page) {
  await installBrowserZoneFixture(page);
  const realZone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.ok(![KIRITIMATI, NIUE].includes(realZone), `this computer's zone (${realZone}) is neither test zone`);
  const note = await createNoteOnAKnownDay(page);
  const ruleIds = [];
  await runThenCleanUp('vault time zone', () => checkCases(page, note, realZone, ruleIds), async () => {
    await setBrowserZone(page, null);
    await page.evaluate(async ({url, zone, key, noteId, ruleIds}) => {
      const {CommandPalette} = await import(url);
      const {CONFIG} = await import('/static/js/modules/config.js');
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      const {buildSessionHeaders} = await import('/static/js/modules/session-auth.js');
      for (const id of ruleIds) await fetch(`/api2/ontology/rules/${id}`, {method: 'DELETE', headers: buildSessionHeaders(true)});
      await NotesAPI.deleteNote(noteId);
      // The suites after this one find the vault as it was: in this computer's zone, nothing kept.
      await CommandPalette._authRequest(CONFIG.API.VAULT_TIME_ZONE.SET, 'PUT', {zone});
      if (CommandPalette._preferences.getRaw(key) !== null) await CommandPalette._preferences.remove(key);
    }, {url: PALETTE, zone: realZone, key: KEPT_AGAINST_PREFERENCE, noteId: note.id, ruleIds});
    await reloadApp(page);
  });
}

async function checkCases(page, note, realZone, ruleIds) {
  await reloadApp(page);

  // 1. The first browser to open the vault gave it its zone, without asking.
  assert.deepEqual(await vaultZone(page), {is_set: true, zone: realZone}, 'the vault took the first browser\'s zone');
  assert.equal(await card(page), null, 'the browser is in the vault\'s zone: no card');

  // 2. A browser in another zone asks whether to switch, and changes nothing by itself.
  await setBrowserZone(page, NIUE);
  await reloadApp(page);
  assert.deepEqual(await card(page), {
    text: `This vault's time zone is ${realZone}.`, switchLabel: `Switch to ${NIUE}`, keepLabel: `Keep ${realZone}`,
  }, 'another zone: the card asks');
  assert.deepEqual(await vaultZone(page), {is_set: true, zone: realZone}, 'asking changes nothing');

  // 3. × keeps the vault's zone, and a press on the card is not a press outside the note
  // being edited: the edit goes on.
  await startEditingAtEnd(page, note.id);
  await page.keyboard.type(' kept');
  await page.click('#vault-time-zone-notice .vault-time-zone-keep');
  await idle(page);
  assert.equal(await card(page), null, 'kept: the card is gone');
  assert.deepEqual(await modeState(page), {editing: true, current: note.id, modals: 0}, 'kept: still editing the note');
  assert.equal(await keptAgainst(page), JSON.stringify([NIUE]), 'kept: remembered for that browser zone');
  await page.keyboard.press('Escape');
  await idle(page);
  assert.equal(await noteText(page, note.id), 'A note typed today kept', 'what was typed is saved');

  // 4. Nobody is asked twice about the same zone.
  await reloadApp(page);
  assert.equal(await card(page), null, 'kept: no card after a reload');
  assert.deepEqual(await vaultZone(page), {is_set: true, zone: realZone}, 'kept: the vault\'s zone stays');

  // 5. Yet another zone is a new question.
  await setBrowserZone(page, KIRITIMATI);
  await reloadApp(page);
  assert.equal((await card(page)).switchLabel, `Switch to ${KIRITIMATI}`, 'a third zone: the card asks again');

  // 6. Switch, pressed while a note is being edited: the note is saved and left, the vault
  // takes this browser's zone and the card is gone.
  await startEditingAtEnd(page, note.id);
  await page.keyboard.type(' twice');
  await page.click('#vault-time-zone-notice .vault-time-zone-switch');
  await idle(page);
  assert.equal(await card(page), null, 'switched: the card is gone');
  assert.deepEqual(await vaultZone(page), {is_set: true, zone: KIRITIMATI}, 'switched: the vault is in this browser\'s zone');
  assert.equal((await modeState(page)).editing, false, 'switched: the note was left');
  assert.equal(await noteText(page, note.id), 'A note typed today kept twice', 'switched: what was typed is saved');
  assert.equal(await keptAgainst(page), JSON.stringify([]), 'switched: what was kept against the old zone is forgotten');

  // 7. A tag rule's day starts at the vault's midnight: the note typed today in Kiritimati
  // gets the tag of a rule about that day.
  const kiritimatiDay = dayIn(KIRITIMATI, note.createdAt);
  assert.notEqual(dayIn(NIUE, note.createdAt), kiritimatiDay, 'the two test zones are a day apart');
  ruleIds.push(await createRule(page, `${TAG} @created=${kiritimatiDay} => ${RULE_TAG}`));
  await searchFor(page, RULE_TAG);
  assert.deepEqual(await shownNoteIds(page), [note.id], 'in Kiritimati the note was typed that day');

  // 8. Time Zone… opens on the vault's zone, and Cancel changes nothing.
  await openTimeZoneDialog(page);
  assert.equal(await page.$eval('#vault-time-zone-select', select => select.value), KIRITIMATI, 'the dialog opens on the vault\'s zone');
  await page.select('#vault-time-zone-select', NIUE);
  await closeTimeZoneDialog(page, '#vault-time-zone-cancel-btn');
  assert.deepEqual(await vaultZone(page), {is_set: true, zone: KIRITIMATI}, 'Cancel changes nothing');
  assert.deepEqual(await shownNoteIds(page), [note.id], 'Cancel leaves the list');

  // 9. Saving another zone decides the date rules' tags again and redraws the list: in Niue
  // the note was typed a day earlier, so the search for the rule's tag is empty. The
  // browser, still in Kiritimati, asks about the new difference.
  await openTimeZoneDialog(page);
  await page.select('#vault-time-zone-select', NIUE);
  await closeTimeZoneDialog(page, '#vault-time-zone-save-btn');
  assert.deepEqual(await vaultZone(page), {is_set: true, zone: NIUE}, 'saved: the vault is in the zone chosen');
  assert.deepEqual(await shownNoteIds(page), [], 'saved: the rule\'s tag left the note, and the list shows it');
  assert.deepEqual(await card(page), {
    text: `This vault's time zone is ${NIUE}.`, switchLabel: `Switch to ${KIRITIMATI}`, keepLabel: `Keep ${NIUE}`,
  }, 'saved: the browser is in another zone again, so the card asks');

  // 10. And back: the same tags as before, nothing lost.
  await page.click('#vault-time-zone-notice .vault-time-zone-switch');
  await idle(page);
  assert.deepEqual(await shownNoteIds(page), [note.id], 'back in Kiritimati the note has the rule\'s tag again');

  // 11. A search's day is the vault's too, whichever zone the browser is in: from a browser
  // in Niue, where the note was typed a day earlier, the same words find the same note.
  const niueDay = dayIn(NIUE, note.createdAt);
  await setBrowserZone(page, NIUE);
  await reloadApp(page);
  assert.deepEqual(await vaultZone(page), {is_set: true, zone: KIRITIMATI}, 'the vault stays in Kiritimati');
  await searchFor(page, `${TAG} @created=${niueDay}`);
  assert.deepEqual(await shownNoteIds(page), [], 'a browser in Niue: the search does not count the browser\'s day');
  await searchFor(page, `${TAG} @created=${kiritimatiDay}`);
  assert.deepEqual(await shownNoteIds(page), [note.id], 'a browser in Niue: the search counts the vault\'s day');

  // 12. Switching the vault's zone answers the search on screen again: in Niue the note was
  // typed a day earlier, so the list empties without a reload.
  await page.click('#vault-time-zone-notice .vault-time-zone-switch');
  await idle(page);
  assert.deepEqual(await vaultZone(page), {is_set: true, zone: NIUE}, 'switched: the vault is in Niue');
  assert.deepEqual(await shownNoteIds(page), [], 'switched: the search on screen is answered in the new zone');
  await searchFor(page, `${TAG} @created=${niueDay}`);
  assert.deepEqual(await shownNoteIds(page), [note.id], 'in Niue the note was typed that day');
  await searchFor(page, '');
}
