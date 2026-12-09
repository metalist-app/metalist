// Slow-machine mode (AGENTS.md, "Browser Tests Wait for a Fact, Never for a Time"; 2026-12-08):
// BROWSER_TEST_CPU_SLOWDOWN=4 runs every page Chrome opens at a quarter of this machine's speed,
// as GitHub's shared runners can be. A test that reads the page before MetaList has finished then
// fails here, while it is being written, instead of now and then on GitHub.
//
//   BROWSER_TEST_CPU_SLOWDOWN=4 BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=skin npm run test:browser
//
// Chrome only: Firefox has no CPU throttling. The suites that time MetaList's own speed run at full
// speed: slowed down, they would measure the slowdown.
export const CPU_SLOWDOWN_VARIABLE = 'BROWSER_TEST_CPU_SLOWDOWN';
export const TIMED_SUITES = Object.freeze(['input-target', 'scale']);
const FULL_SPEED = 1;
const SLOWDOWN_RE = /^[1-9][0-9]*$/;

export function cpuSlowdownFor(environment, browserName, suite) {
  if (!(CPU_SLOWDOWN_VARIABLE in environment)) return FULL_SPEED;
  const text = environment[CPU_SLOWDOWN_VARIABLE];
  if (!SLOWDOWN_RE.test(text) || Number(text) < 2) {
    throw new Error(`${CPU_SLOWDOWN_VARIABLE} must be a whole number of at least 2 (4 is GitHub-like), got ${JSON.stringify(text)}`);
  }
  if (browserName !== 'chrome') throw new Error(`${CPU_SLOWDOWN_VARIABLE} slows Chrome only: Firefox has no CPU throttling`);
  if (TIMED_SUITES.includes(suite)) {
    console.log(`${suite} times MetaList's own speed: it runs at full speed, not slowed ${text} times`);
    return FULL_SPEED;
  }
  return Number(text);
}

// Slows the page already open and every page the browser opens after it.
export async function slowEveryPage(browser, firstPage, factor) {
  if (factor === FULL_SPEED) return;
  await firstPage.emulateCPUThrottling(factor);
  browser.on('targetcreated', async target => {
    if (target.type() !== 'page') return;
    const page = await target.page();
    if (page !== null) await page.emulateCPUThrottling(factor);
  });
  console.log(`Slow-machine mode: every page runs ${factor} times slower`);
}
