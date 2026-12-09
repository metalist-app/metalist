// The two timed waits a browser suite may use (AGENTS.md, "Browser Tests Wait for a Fact, Never
// for a Time"). Everything else waits for what it checks: waitForAppFinished, an element, a text,
// an animation's end. SLEEP001 is an error for the suites (.shockharness.toml), so a fixed wait
// written anywhere else fails the check where it is written.

// How often pollUntil asks again.
const ASK_EVERY_MS = 50;

// Asks `read` until `isDone(value)` holds and returns that value. At the deadline it returns the
// last value read, so the caller's assertion says what was there instead.
export async function pollUntil(read, isDone, withinMs) {
  if (typeof read !== 'function' || typeof isDone !== 'function' || !(withinMs > 0)) {
    throw new Error('pollUntil needs a reader, a condition and a deadline in milliseconds');
  }
  const deadline = Date.now() + withinMs;
  let value = await read();
  while (!isDone(value) && Date.now() < deadline) {
    await elapse(ASK_EVERY_MS);
    value = await read();
  }
  return value;
}

// A fixed time where the time is the point: a key or a press held, a gesture timed, or a stated
// time in which nothing may happen. `why` says which, for the reader of the test.
export async function holdFor(ms, why) {
  if (!(ms > 0) || typeof why !== 'string' || why.trim() === '') {
    throw new Error('holdFor needs a time and the reason the time is the point');
  }
  await elapse(ms);
}

function elapse(ms) {
  return new Promise(resolve => setTimeout(resolve, ms)); // shockharness: ignore[SLEEP001] reason="the one timer behind pollUntil (asks again until a deadline) and holdFor (a time that is the point of the test)"
}
