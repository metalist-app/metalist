import assert from 'node:assert/strict';
import { runThenCleanUp } from './suite-outcome.mjs';
import { waitForAppFinished } from './browser-app-idle.mjs';

// A link to an @password or @username note works like that note's own row (docs/ui/references.md;
// agreed 2026-10-26): a click on its value (a password as dots) copies it, with no stop at the
// note on the way, and the rest of the link goes to the note. A password shows as eight dots,
// its text never in the page until its eye is clicked (2026-11-03): before, it was its text,
// blurred. The eye sits right after the dots, folded too; there is no copy button (2026-11-04:
// copy buttons were tried and dropped, clicking the value is what the maintainer wants).
const MASK = '\u2022'.repeat(8);

const PASSWORD = 'hunter2-correct-horse';
const USERNAME = 'tom@example.org';

async function idle(page) {
  await waitForAppFinished(page);
}

async function seedNotes(page) {
  return page.evaluate(async ({password, username}) => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const make = async (html, tags) => {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, html, tags);
      return note.id;
    };
    const ids = {};
    ids.password = await make(`<div>${password}</div>`, '@password');
    ids.username = await make(`<div>${username}</div>`, '@username');
    ids.holder = await make(`<div>The bank: [[${ids.username}]] and [[${ids.password}]] to sign in</div>`, '');
    // Neither is linked to: the same row, open and folded.
    ids.open = await make(`<div>${password}</div>`, '@password');
    ids.folded = await make(`<div>${password}</div>`, '@password');
    ids.foldedChild = (await NotesAPI.createChild(ids.folded, '')).id;
    await NotesAPI.collapseNote(ids.folded);
    return ids;
  }, {password: PASSWORD, username: USERNAME});
}

function linkTo(ids, target) {
  return `#notes-container .note[data-note-id="${ids.holder}"] .note-reference-link[data-ref-note-id="${target}"]`;
}

async function copiedBy(page, selector) {
  await page.evaluate(() => {
    window.__copied = [];
    navigator.clipboard.writeText = async text => { window.__copied.push(text); };
  });
  await page.click(selector);
  await waitForAppFinished(page);
  await idle(page);
  return page.evaluate(async () => {
    const {isViewingReferenceSource} = await import('/static/js/modules/mode-manager/services/reference-source-navigation-service.js');
    return {copied: window.__copied, followed: isViewingReferenceSource()};
  });
}

async function linkCases(page, ids) {
  const failures = [];
  const attempt = async (label, run) => {
    try {
      await run();
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push(`${label}: ${error.message}`);
    }
  };
  const passwordLink = linkTo(ids, ids.password);
  const ownPassword = `#notes-container .note[data-note-id="${ids.password}"] > .note-content`;
  const passwordValue = `${passwordLink} .meta-credential-password .meta-credential-value`;
  const goBack = async () => {
    await page.click('#reference-source-indicator-clear');
    await waitForAppFinished(page);
    await idle(page);
  };
  await attempt('the password in a link and in its own note is dots, never blurred', async () => {
    const shown = await page.$$eval('#notes-container .meta-credential-password .meta-credential-value',
      values => values.map(value => [value.textContent, getComputedStyle(value).filter, value.getAttribute('aria-label')]));
    assert.equal(shown.length, 4);
    for (const value of shown) assert.deepEqual(value, [MASK, 'none', 'Hidden password']);
  });
  await attempt('the password is nowhere in the page text, even selected', async () => {
    const text = await page.evaluate(() => {
      window.getSelection().selectAllChildren(document.body);
      const selected = window.getSelection().toString();
      window.getSelection().removeAllRanges();
      return [document.body.innerText, document.body.textContent, selected];
    });
    for (const shown of text) assert.ok(!shown.includes(PASSWORD));
  });
  await attempt('no value has a copy button', async () => {
    assert.equal(await page.$$eval('[data-value-action="copy"]', buttons => buttons.length), 0);
  });
  await attempt("a note's own row has its eye right after the dots, folded or not", async () => {
    const places = await page.evaluate(noteIds => noteIds.map(id => {
      const row = document.querySelector(`#notes-container .note[data-note-id="${id}"] > .note-content .meta-credential-password`);
      const value = row.querySelector('.meta-credential-value').getBoundingClientRect();
      const buttons = row.querySelector('.meta-value-buttons').getBoundingClientRect();
      return [row.closest('.note').classList.contains('collapsed'), value.right, buttons.left, buttons.top - value.top];
    }), [ids.open, ids.folded]);
    assert.deepEqual(places.map(([folded]) => folded), [false, true]);
    assert.deepEqual(places[1].slice(1), places[0].slice(1));
  });
  await attempt('clicking the dots in a link copies the password and stays', async () => {
    assert.deepEqual(await copiedBy(page, passwordValue), {copied: [PASSWORD], followed: false});
  });
  await attempt('clicking the username in a link copies it and stays', async () => {
    assert.deepEqual(await copiedBy(page, `${linkTo(ids, ids.username)} .meta-credential-value`), {copied: [USERNAME], followed: false});
  });
  await attempt('a username has no eye', async () => {
    assert.equal(await page.$$eval('#notes-container .meta-credential-username [data-value-action="show"]', eyes => eyes.length), 0);
  });
  await attempt('the eye shows the password in monospace until clicked again, and stays', async () => {
    const eye = `${passwordLink} [data-value-action="show"]`;
    assert.deepEqual(await copiedBy(page, eye), {copied: [], followed: false});
    const shown = await page.$eval(passwordValue, value => [value.textContent, getComputedStyle(value).fontFamily.includes('Mono'),
      value.nextElementSibling.querySelector('[data-value-action="show"]').getAttribute('aria-pressed')]);
    assert.deepEqual(shown, [PASSWORD, true, 'true']);
    // Only that row: the note's own row stays dots.
    assert.equal(await page.$eval(`${ownPassword} .meta-credential-value`, value => value.textContent), MASK);
    await copiedBy(page, eye);
    assert.equal(await page.$eval(passwordValue, value => value.textContent), MASK);
  });
  await attempt("clicking the note's own dots copies the password, without editing it", async () => {
    const result = await copiedBy(page, `${ownPassword} .meta-credential-value`);
    assert.deepEqual(result.copied, [PASSWORD]);
    assert.equal(await page.evaluate(() => document.querySelector('.note.editing')), null);
  });
  await attempt('clicking a shown password copies it, and the click hides it', async () => {
    await copiedBy(page, `${ownPassword} [data-value-action="show"]`);
    assert.equal(await page.$eval(`${ownPassword} .meta-credential-value`, value => value.textContent), PASSWORD);
    assert.deepEqual((await copiedBy(page, `${ownPassword} .meta-credential-value`)).copied, [PASSWORD]);
    assert.equal(await page.$eval(`${ownPassword} .meta-credential-value`, value => value.textContent), MASK);
  });
  await attempt('the reference icon goes to the note', async () => {
    assert.deepEqual(await copiedBy(page, `${passwordLink} .note-reference-link-icon`),
      {copied: [], followed: true});
    await goBack();
  });
  assert.deepEqual(failures, []);
}

// @secret (docs/ui/content-formatting.md; the maintainer, 2026-12-06): blurred in view mode, an eye
// right after it shows it until the next thing the user does, as a password's eye does.
async function seedSecrets(page) {
  return page.evaluate(async () => {
    const {NotesAPI} = await import('/static/js/modules/api-client.js');
    const make = async (html, tags) => {
      const note = await NotesAPI.createNote(null, '');
      await NotesAPI.saveNoteAtCurrentRevision(note.id, html, tags);
      return note.id;
    };
    return {
      whole: await make('<div>PIN 4821</div><div>Locker 1192</div>', '@secret'),
      regions: await make('<div>Alarm ((7731)) and gate ((0420)).</div>', '((@secret))'),
    };
  });
}

function secretState(page, noteId) {
  return page.$$eval(`#notes-container .note[data-note-id="${noteId}"] > .note-content .meta-secret`, secrets => secrets.map(secret => {
    const eye = secret.nextElementSibling.querySelector('[data-value-action="show"]');
    const box = secret.getBoundingClientRect();
    return {text: secret.textContent, blurred: getComputedStyle(secret).filter.includes('blur'),
      pressed: eye.getAttribute('aria-pressed'), label: eye.getAttribute('aria-label'), box: [box.left, box.top, box.width, box.height]};
  }));
}

async function pressEye(page, noteId, index) {
  const eyes = await page.$$(`#notes-container .note[data-note-id="${noteId}"] > .note-content .meta-secret + .meta-value-buttons [data-value-action="show"]`);
  await eyes[index].click();
  await idle(page);
}

async function secretCases(page, ids) {
  const failures = [];
  const attempt = async (label, run) => {
    try {
      await run();
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push(`${label}: ${error.message}`);
    }
  };
  await attempt('a secret note is blurred, its eye right after it', async () => {
    const [whole] = await secretState(page, ids.whole);
    assert.deepEqual([whole.text, whole.blurred, whole.pressed, whole.label], ['PIN 4821Locker 1192', true, 'false', 'Show secret']);
  });
  await attempt('the eye shows it sharp, moving nothing, until any key', async () => {
    const [before] = await secretState(page, ids.whole);
    await pressEye(page, ids.whole, 0);
    const [shown] = await secretState(page, ids.whole);
    assert.deepEqual([shown.blurred, shown.pressed, shown.label], [false, 'true', 'Hide secret']);
    assert.deepEqual(shown.box, before.box);
    await page.keyboard.press('Shift');
    await idle(page);
    assert.equal((await secretState(page, ids.whole))[0].blurred, true);
  });
  await attempt("a region's eye shows only that region, until a click elsewhere", async () => {
    await pressEye(page, ids.regions, 1);
    assert.deepEqual((await secretState(page, ids.regions)).map(region => [region.text, region.blurred]), [['7731', true], ['0420', false]]);
    await page.mouse.click(5, 5);
    await idle(page);
    assert.deepEqual((await secretState(page, ids.regions)).map(region => region.blurred), [true, true]);
  });
  await attempt('editing the note shows its text plainly, with no eye', async () => {
    await page.click(`#notes-container .note[data-note-id="${ids.whole}"] > .note-content .meta-secret`);
    await page.waitForSelector(`#notes-container .note.editing[data-note-id="${ids.whole}"]`);
    const edited = await page.$eval(`#notes-container .note[data-note-id="${ids.whole}"] > .note-content`, content =>
      [content.querySelectorAll('.meta-secret, .meta-value-buttons').length, content.innerText.includes('PIN 4821')]);
    assert.deepEqual(edited, [0, true]);
    await page.keyboard.press('Escape');
    await idle(page);
  });
  assert.deepEqual(failures, []);
}

export async function checkCredentialLinks(page) {
  const ids = await seedNotes(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  await runThenCleanUp('credential links', () => linkCases(page, ids), async () => {
    await page.reload();
    await page.waitForSelector('[data-app-ready="true"]');
    await page.evaluate(async ids => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of [ids.holder, ids.username, ids.password, ids.open, ids.foldedChild, ids.folded]) await NotesAPI.deleteNote(id);
    }, ids);
  });
  const secretIds = await seedSecrets(page);
  await page.reload();
  await page.waitForSelector('[data-app-ready="true"]');
  await idle(page);
  await runThenCleanUp('secrets', () => secretCases(page, secretIds), async () => {
    await page.reload();
    await page.waitForSelector('[data-app-ready="true"]');
    await page.evaluate(async ids => {
      const {NotesAPI} = await import('/static/js/modules/api-client.js');
      for (const id of Object.values(ids)) await NotesAPI.deleteNote(id);
    }, secretIds);
  });
}
