import assert from 'node:assert/strict';

// Whatever changes the notes or the tabs runs in a command (docs/ui/command-gate.md; the dialogs'
// own controls were audited 2026-11-23, and four acted after their dialog with no command).
// watchRequests notes, for each request the page sends that matches `addresses` (tested against
// its method and path, as in "GET /api2/notes/tab-state"), whether a command or
// background work had the turn as it was sent (a change shown from elsewhere re-reads the tabs in
// a background turn); assertSentInCommands reads them and stops watching.
export async function watchRequests(page, addresses) {
  await page.evaluate(async (source) => {
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    const matches = new RegExp(source);
    const send = window.fetch;
    const seen = [];
    window.__requestsWatched = {seen, stop: () => { window.fetch = send; }};
    window.fetch = (resource, options) => {
      const path = new URL(resource instanceof Request ? resource.url : String(resource), location.href).pathname;
      // MetaList's own requests give their method in the options; one without is a GET.
      const methods = [options].filter(given => given !== undefined && given.method !== undefined).map(given => given.method);
      const request = `${['GET', ...methods].pop()} ${path}`;
      if (matches.test(request)) seen.push({request, inTurn: CommandGate.isTurnTaken()});
      return send(resource, options);
    };
  }, addresses.source);
}

// `expected`: one pattern per request that must have been sent, in any order.
export async function assertSentInCommands(page, expected, what) {
  const seen = await page.evaluate(() => {
    window.__requestsWatched.stop();
    return window.__requestsWatched.seen;
  });
  for (const address of expected) {
    assert.equal(seen.some(request => address.test(request.request)), true, `${what}: ${address} was asked (${JSON.stringify(seen)})`);
  }
  assert.deepEqual(seen.filter(request => !request.inTurn), [], `${what}: every request is sent in a command or a turn`);
}
