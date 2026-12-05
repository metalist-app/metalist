// Counts the page's requests from inside the page, where a request ends when its
// fetch settles, aborted or not. Every request MetaList sends is a fetch (it uses
// no XMLHttpRequest, beacon, EventSource or socket). Puppeteer's own count, which
// page.waitForNetworkIdle reads, can lose a request the page aborts as it starts
// while request interception is on (browser-smoke.mjs turns it on for the update
// fixture), and then never reaches idle again. Runs before any page script, on
// every load of the page. Times are Date.now(), so the suite's clock compares.
export async function installRequestMonitor(page) {
  inputsWaitUntilFree(page);
  answerLeaveBoxes(page);
  await page.evaluateOnNewDocument(() => {
    // lastActivityAt: when a request last started or ended, or a wait last
    // saw MetaList busy.
    // open: the paths of the requests in flight; lastSaidBusyAt: when a wait last said in
    // the console what kept MetaList busy (isAppIdle).
    // waiting: the work the page has put off and not yet done, by its timer's or frame's id: a
    // timer of at most SOON_MS and every animation frame asked for. While any waits, MetaList is
    // not idle: that is a fact, where a fixed 300 ms was a guess that late work had started by
    // then (docs/future-plans/one-writer-refactoring.md, idea 5). Longer
    // timers are not work about to happen (a message that leaves after some seconds, a watchdog);
    // work that repeats (setInterval: the status check, the infinite scroll's look) is not counted,
    // and what it starts is, as a request or a turn.
    const SOON_MS = 750;
    const requests = {inFlight: 0, lastActivityAt: Date.now(), open: [], lastSaidBusyAt: 0, waiting: new Map(), outsideTurnsAskedFor: null};
    Object.defineProperty(window, '__metalistRequests', {value: requests});
    const pageSetTimeout = window.setTimeout;
    const pageClearTimeout = window.clearTimeout;
    const pageRequestFrame = window.requestAnimationFrame;
    const pageCancelFrame = window.cancelAnimationFrame;
    const done = key => {
      if (!requests.waiting.delete(key)) return;
      requests.lastActivityAt = Date.now();
    };
    // Whether MetaList put the work off, by where the call came from: its modules are served
    // under /static/. A suite's own watcher in the page (a frame loop that samples positions) is
    // not MetaList's work. One timer is MetaList's and still not counted: the wait of a change
    // made elsewhere (live-changes-service.js, retryLater), which looks again every 250 ms for as
    // long as a dialog, a menu or the find bar is open; MetaList says itself when such a change is
    // about to be shown (isChangeAboutToBeShown, asked in isAppIdle).
    const isMetaListsOwn = () => {
      const from = new Error().stack;
      return from.includes('/static/') && !from.includes('retryLater');
    };
    window.setTimeout = (work, delay, ...rest) => {
      const delayMs = Number(delay) > 0 ? Number(delay) : 0;
      if (typeof work !== 'function' || delayMs > SOON_MS || !isMetaListsOwn()) return pageSetTimeout(work, delay, ...rest);
      const id = pageSetTimeout((...args) => {
        done(`timer ${id}`);
        work(...args);
      }, delay, ...rest);
      requests.waiting.set(`timer ${id}`, `a ${delayMs} ms timer for ${work.name === '' ? 'unnamed work' : work.name}`);
      return id;
    };
    window.clearTimeout = id => {
      done(`timer ${id}`);
      pageClearTimeout(id);
    };
    window.requestAnimationFrame = work => {
      if (!isMetaListsOwn()) return pageRequestFrame(work);
      const id = pageRequestFrame(time => {
        done(`frame ${id}`);
        work(time);
      });
      requests.waiting.set(`frame ${id}`, `a frame for ${work.name === '' ? 'unnamed work' : work.name}`);
      return id;
    };
    window.cancelAnimationFrame = id => {
      done(`frame ${id}`);
      pageCancelFrame(id);
    };
    // Resolves once the browser has drawn `frames` more frames: what a change of the window's
    // size or of a style needs before the page shows it, and no work of MetaList's (untilIdle).
    requests.drawn = frames => new Promise(resolve => {
      let left = frames;
      const next = () => {
        left -= 1;
        if (left <= 0) resolve();
        else pageRequestFrame(next);
      };
      pageRequestFrame(next);
    });
    const pageFetch = window.fetch;
    const changed = delta => {
      requests.inFlight += delta;
      requests.lastActivityAt = Date.now();
    };
    const pathOf = resource => new URL(resource instanceof Request ? resource.url : String(resource), location.href).pathname;
    // MetaList's own checks, asked every second whatever the suite does (the status check, the
    // AI chat's live state, the background work): counting them, requests were never quiet for
    // long once they came every second (GitHub, 2026-11-15). What they set off (a view
    // refresh) is counted.
    const backgroundChecks = ['/api2/auth/status', '/api2/ai/chat/live', '/api2/background-work'];
    const isBackgroundCheck = resource => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource), location.href);
      return backgroundChecks.includes(url.pathname);
    };
    // A change to the tabs sent while no command and no background work has the turn: said in
    // the console, where the suite's runner collects it (browser-smoke.mjs,
    // tabChangesOutsideTurns). Whatever changes the tabs runs in a turn
    // (docs/ui/command-gate.md); one that does not can cross a command that takes the server's
    // whole answer. The gate is the page's own module, fetched when the page first asks for its
    // tabs, which is before it can change them. Judged as the request is sent: a change kept
    // back behind an unanswered one (tab-state-service.js) is judged then, not when asked for.
    // A suite's own request, sent from no module of MetaList's, is not the page's change.
    // Every address tab-state-service.js sends a change to (config.js): the tabs', and the two
    // of the folders tab.
    const TAB_STATE = /\/tab-state(\/|$)|\/virtual-folders\/(folder-context|tree-shown)$/;
    const FRAMES_SAID = 8;
    const FRAMES_LOOKED_AT = 60;
    const SUITES_OWN = /pptr:|__puppeteer_evaluation_script__/;
    // fetch's own wrappers, MetaList's: the problem report's recorder, and the turning of a
    // restarting vault's answer into a lost connection (restarting-answer.js, 2026-12-03).
    const FETCH_WRAPPERS = /input-recorder\.js|restarting-answer\.js/;
    const PLUMBING = /input-recorder\.js|restarting-answer\.js|at (requestTabState|send|callTabStateApiAt) /;
    let gate = null;
    const noteTabChange = (resource, options) => {
      const path = pathOf(resource);
      if (!TAB_STATE.test(path)) return;
      if (gate === null) {
        gate = {module: null};
        void import('/static/js/modules/mode-manager/services/command-gate-service.js')
          .then((loaded) => { gate.module = loaded.CommandGate; });
      }
      const methods = [options].filter(given => given !== undefined && given.method !== undefined).map(given => given.method);
      const method = ['GET', ...methods].pop();
      if (method === 'GET') return;
      // The whole way here, through what awaited it: a suite that calls one of MetaList's
      // functions itself (chooseFolder, say) is seen by its own frame, and is not a control of
      // the page's. Releasing a typed search's lock changes no tab and takes no answer.
      if (path.includes('/search-lock/')) return;
      const framesKept = Error.stackTraceLimit;
      Error.stackTraceLimit = FRAMES_LOOKED_AT;
      const frames = new Error().stack.split('\n');
      Error.stackTraceLimit = framesKept;
      // Frames nearer than MetaList's own sender are fetch itself and what stands in for it (its
      // wrappers, FETCH_WRAPPERS; a suite holding an answer back): only what called the sender
      // says who asked.
      const sender = frames.findIndex(line => line.includes('/static/') && !FETCH_WRAPPERS.test(line));
      if (sender < 0) return;
      const callers = frames.slice(sender);
      if (callers.some(line => SUITES_OWN.test(line))) return;
      const from = callers.filter(line => line.includes('/static/') && !PLUMBING.test(line))
        .map(line => line.trim().replace(/https?:\/\/[^/]+\/static\/(v\/[0-9a-f]+\/)?js\/modules\//, ''));
      if (from.length === 0) return;
      if (gate.module !== null && gate.module.isTurnTaken()) return;
      const turn = gate.module === null ? 'turn unknown' : 'no turn';
      const said = `${method} ${path} (${turn}) ${from.slice(0, FRAMES_SAID).join(' < ')}`;
      // The check of this record itself asks for one on purpose (view-commands, its last case).
      if (requests.outsideTurnsAskedFor !== null) requests.outsideTurnsAskedFor.push(said);
      else console.debug(`TAB-CHANGE-OUTSIDE-TURN ${said}`);
    };
    window.fetch = (...args) => {
      noteTabChange(args[0], args[1]);
      if (isBackgroundCheck(args[0])) return pageFetch.apply(window, args);
      const path = pathOf(args[0]);
      changed(1);
      requests.open.push(path);
      return pageFetch.apply(window, args).finally(() => {
        changed(-1);
        requests.open.splice(requests.open.indexOf(path), 1);
      });
    };
  });
}

// Runs in the page. MetaList is idle: nothing is loading, no command or background work has the
// turn, no search is waiting for its typing delay, no dictation paste is being cleaned up and no
// change made elsewhere is about to be shown. With `wait` (a wait that began at
// wait.startedAt), it has also finished everything it put off: no request is in flight, no timer
// or animation frame of MetaList's own is waiting (installRequestMonitor counts them), nothing
// else is loading (images, a floating window's stylesheets, fonts) and nothing is still moving.
// That is a fact, so no time is waited on top of it: the suites once passed a guess at how long
// late work takes to start (saving the tab state 300 ms after a search, recording a view,
// loading suggestions), and it went with their fixed pauses
// (docs/future-plans/one-writer-refactoring.md, idea 5).
// MetaList loads no image lazily, so every image completes (a broken one too).
async function isAppIdle(wait) {
  const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
  const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
  const {isDebouncedSearchPending} = await import('/static/js/modules/mode-manager/services/search-debounce-service.js');
  const {isDictationCleanupInProgress} = await import('/static/js/modules/mode-manager/services/dictation-paste-service.js');
  // Here, not at the top of the file: this function runs in the page, which has only what is in it.
  const SAY_BUSY_AFTER_MS = 5000;
  const SAID_ADDRESS_LENGTH = 120;
  const MS_PER_SECOND = 1000;
  const busyWith = [];
  if (mode.isLoading) busyWith.push('a view is loading');
  if (CommandGate.isBusy()) busyWith.push('a command is running');
  else if (CommandGate.isTurnTaken()) busyWith.push('background work has the turn');
  if (isDebouncedSearchPending()) busyWith.push('a typed search waits to run');
  if (isDictationCleanupInProgress()) busyWith.push('a dictation paste is being cleaned up');
  const {isChangeAboutToBeShown} = await import('/static/js/modules/mode-manager/services/live-changes-service.js');
  if (isChangeAboutToBeShown()) busyWith.push('a change made elsewhere is about to be shown');
  if (wait === null) return busyWith.length === 0;
  const requests = window.__metalistRequests;
  if (requests === undefined) throw new Error('installRequestMonitor must run before the page loads');
  // A floating note window is the one shadow root, with its own stylesheets and images.
  const roots = [document, ...[...document.querySelectorAll('.floating-note-window')].map(host => host.shadowRoot)];
  if (requests.inFlight > 0) busyWith.push(`requests in flight: ${requests.open.join(', ')}`);
  if (requests.waiting.size > 0) busyWith.push(`work put off: ${[...new Set(requests.waiting.values())].join(', ')}`);
  if (document.fonts.status === 'loading') busyWith.push('a font is loading');
  for (const root of roots) {
    for (const image of root.querySelectorAll('img')) {
      if (!image.complete) {
        // Its parent and the file embed it may sit in say which picture this is.
        const embeds = [image.closest('[data-file-ref-id]')].filter(embed => embed !== null);
        const embedSays = `file embeds around it: ${JSON.stringify(embeds.map(embed => ({...embed.dataset})))}`;
        busyWith.push(`an image is loading: ${image.src.slice(0, SAID_ADDRESS_LENGTH)} (class "${image.className}", parent "${image.parentElement.className}"`
          + `, ${embedSays}, ${image.naturalWidth}x${image.naturalHeight}`
          + `, in the page ${image.isConnected}, shown ${image.getClientRects().length > 0})`);
      }
    }
    for (const link of root.querySelectorAll('link[rel="stylesheet"]')) {
      if (link.sheet === null) busyWith.push(`a stylesheet is loading: ${link.href}`);
    }
  }
  // Nothing is still moving: a transition or animation that runs to an end (a chip sliding into
  // place, a panel opening) has reached it. One that never ends (a spinner) is not waited for.
  // Found when the settle pauses went (2026-11-22): a chip was measured mid-slide.
  const moving = document.getAnimations().filter(animation => animation.playState === 'running'
    && animation.effect !== null && Number.isFinite(animation.effect.getComputedTiming().endTime));
  if (moving.length > 0) {
    // A CSS transition names its property, a CSS animation its keyframes; one made by script has neither.
    const what = moving.map((animation) => {
      if (animation instanceof CSSTransition) return `transition of ${animation.transitionProperty}`;
      if (animation instanceof CSSAnimation) return `animation ${animation.animationName}`;
      return 'an animation made by script';
    });
    busyWith.push(`still moving: ${[...new Set(what)].join(', ')}`);
  }
  if (busyWith.length > 0) {
    const now = Date.now();
    requests.lastActivityAt = now;
    // A wait that never ends says why in the browser's log, which a failed run keeps: the wait's
    // own failure names only its time (Firefox, CI, 2026-11-15: edit-previews was never quiet
    // for 30 s and nothing said what kept it busy).
    if (now - wait.startedAt >= SAY_BUSY_AFTER_MS && now - requests.lastSaidBusyAt >= SAY_BUSY_AFTER_MS) {
      requests.lastSaidBusyAt = now;
      // A picture that never finishes: whether its address can still be read says if the address
      // was let go under it (edit-previews, Firefox, CI, 2026-11-16: a file picture stayed 0x0).
      for (const root of roots) {
        for (const image of root.querySelectorAll('img')) {
          if (image.complete) continue;
          const embeds = [image.closest('.note-file-image-embed')].filter(embed => embed !== null);
          const states = embeds.map(embed => `${embed.dataset.previewState}`);
          const probe = new XMLHttpRequest();
          probe.open('GET', image.src);
          probe.responseType = 'blob';
          probe.onload = () => console.log(`[WAIT]: the stuck picture's address still reads: ${probe.response.size} bytes of ${probe.response.type}; its embed's state: ${states}`);
          probe.onerror = () => console.log(`[WAIT]: the stuck picture's address no longer reads; its embed's state: ${states}`);
          probe.send();
        }
      }
      console.log(`[WAIT]: not quiet ${Math.round((now - wait.startedAt) / MS_PER_SECOND)} s into a wait: ${busyWith.join('; ')}`);
    }
    return false;
  }
  return true;
}

// The one definition of idle the browser suites wait on, so a new idle condition
// is added once.
export async function waitForAppIdle(page) {
  await untilIdle(page, null, page.getDefaultTimeout());
}

// Asked from here, not by a watcher in the page: page.waitForFunction watches with the page's own
// timers and frames, which isAppIdle counts as work put off. Each question stands alone, so a
// page that loads anew between two of them is simply asked again.
const ASK_EVERY_MS = 50;
const FRAMES_DRAWN = 2;
async function untilIdle(page, wait, timeoutMs) {
  const startedAt = Date.now();
  // Idle, and still idle once the browser has drawn: a window resized or a style changed just
  // before is laid out in the next frames, and what that starts (an observer's work) is seen.
  // A page opened without installRequestMonitor counts no timers and has no frames to wait for.
  const idleAndDrawn = async () => {
    if (!(await page.evaluate(isAppIdle, wait))) return false;
    const isDrawn = await page.evaluate(async frames => {
      if (window.__metalistRequests === undefined) return false;
      await window.__metalistRequests.drawn(frames);
      return true;
    }, FRAMES_DRAWN);
    if (!isDrawn) return true;
    return page.evaluate(isAppIdle, wait);
  };
  while (!(await idleAndDrawn())) {
    if (Date.now() - startedAt > timeoutMs) {
      // What the page still holds, so the failure says what never finished.
      const held = await page.evaluate(() => {
        const requests = window.__metalistRequests;
        if (requests === undefined) return {putOff: [], requests: []};
        return {putOff: [...new Set(requests.waiting.values())], requests: [...requests.open]};
      });
      throw new Error(`MetaList was not idle within ${timeoutMs} ms: ${JSON.stringify(held)}`);
    }
    await new Promise(resolve => setTimeout(resolve, ASK_EVERY_MS));
  }
}

// MetaList has finished what it was asked (isAppIdle with everything it put off done): what a
// step waits for after a key, a click or anything else that starts work, in place of a fixed
// pause, and before it reloads, reads the server, or checks that nothing else changes.
export async function waitForAppFinished(page) {
  await untilIdle(page, {startedAt: Date.now()}, page.getDefaultTimeout());
}

// waitForAppFinished, failing after timeoutMs instead of the page's default timeout.
export async function waitForAppFinishedWithin(page, timeoutMs) {
  await untilIdle(page, {startedAt: Date.now()}, timeoutMs);
}

// The page has stopped moving: MetaList is idle, its requests are quiet, and for
// STILL_FOR_MS no command has run, no Mermaid diagram has been rendering, no image in
// view has been loading, and the scroll position, page height and every note's top
// have stayed the same. That is longer than the slowest timer MetaList starts work or
// moves anything with (a note animation's 320 ms fallback, the search that runs 300 ms
// after typing stops, the 180 ms follow-up scroll, CSS transitions of at most 200 ms),
// so late work still starts, and a late jump still lands, before this returns. It
// replaces fixed settle pauses, which waited the worst case every time.
const STILL_FOR_MS = 500;
// A page still moving after this long fails the check instead of hanging it.
const SETTLE_DEADLINE_MS = 10000;

export async function waitForPageSettled(page) {
  await waitForAppFinished(page);
  await page.evaluate(async ({stillForMs, deadlineMs}) => {
    const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
    const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
    await new Promise((resolve, reject) => {
      const inView = element => {
        const rect = element.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < window.innerHeight;
      };
      const observe = () => {
        const busyReasons = [
          mode.isLoading,
          CommandGate.isBusy() || CommandGate.isTurnTaken(),
          document.querySelector('[data-mermaid-state="rendering"]') !== null,
          [...document.images].some(image => inView(image) && !image.complete),
        ];
        return {
          layout: [window.scrollY, document.documentElement.scrollHeight,
            ...[...document.querySelectorAll('.note[data-note-id]')].map(note => Math.round(note.getBoundingClientRect().top))].join(','),
          isBusy: busyReasons.includes(true),
        };
      };
      const startedAt = performance.now();
      let last = observe();
      let stillSince = startedAt;
      const check = () => {
        const now = performance.now();
        const current = observe();
        if (current.layout !== last.layout || current.isBusy) {
          last = current;
          stillSince = now;
        } else if (now - stillSince >= stillForMs) {
          resolve();
          return;
        }
        if (now - startedAt > deadlineMs) {
          reject(new Error(`The page was still moving or rendering after ${deadlineMs} ms`));
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });
  }, {stillForMs: STILL_FOR_MS, deadlineMs: SETTLE_DEADLINE_MS});
}

// A click MetaList gets while a command or background work has the turn is ignored
// (docs/ui/command-gate.md). A suite that clicks then has clicked nothing, and fails a step later
// with no sign of why: four of the five failures GitHub found on one branch were that (2026-11-26:
// a list drawn again a second after an edit, a save still running, a dialog's closing refresh).
// So every click of a suite waits until MetaList can take it, here, once, for every suite: the
// page's click, the mouse's click and press (an element's own click goes through the mouse's).
// Keys are not held back: typing is taken while a search runs, and waiting between letters would
// run a search per letter.
// A step that clicks on purpose while MetaList is busy says so with whileBusy.
const FREE_WITHIN_MS = 10000;

// Runs in the page. Free: nothing is loading, no command or background work has the turn, and no
// change made elsewhere is about to be shown. A page that is not MetaList's workspace (the login
// page, a downloaded file) takes every click.
async function isFreeForInput() {
  if (document.querySelector('[data-app-ready="true"]') === null) return true;
  const {ModeContextInstance: mode} = await import('/static/js/modules/mode-manager/mode-context.js');
  const {CommandGate} = await import('/static/js/modules/mode-manager/services/command-gate-service.js');
  const {isChangeAboutToBeShown} = await import('/static/js/modules/mode-manager/services/live-changes-service.js');
  return !mode.isLoading && !CommandGate.isBusy() && !CommandGate.isTurnTaken() && !isChangeAboutToBeShown();
}

const pagesClickingWhileBusy = new WeakSet();

async function untilFreeForInput(page, what) {
  if (pagesClickingWhileBusy.has(page)) return;
  const startedAt = Date.now();
  while (!(await page.evaluate(isFreeForInput))) {
    if (Date.now() - startedAt > FREE_WITHIN_MS) {
      throw new Error(`${what}: MetaList stayed busy for ${FREE_WITHIN_MS} ms, so the click would be ignored. `
        + 'A step that clicks on purpose while MetaList is busy wraps the click in whileBusy(page, ...).');
    }
    await new Promise(resolve => setTimeout(resolve, ASK_EVERY_MS));
  }
}

function inputsWaitUntilFree(page) {
  // A click is the driver's own press and release, sent together: it waits once, before both,
  // and its press is not held back again (held back, the release came first and failed).
  let clicksUnderWay = 0;
  const pageClick = page.click.bind(page);
  const mouseClick = page.mouse.click.bind(page.mouse);
  const mouseDown = page.mouse.down.bind(page.mouse);
  const asOneClick = async (what, act) => {
    await untilFreeForInput(page, what);
    clicksUnderWay += 1;
    try {
      return await act();
    } finally {
      clicksUnderWay -= 1;
    }
  };
  page.click = (...given) => asOneClick('page.click', () => pageClick(...given));
  page.mouse.click = (...given) => asOneClick('mouse.click', () => mouseClick(...given));
  // A press on its own starts a drag or a held press.
  page.mouse.down = async (...given) => {
    if (clicksUnderWay === 0) await untilFreeForInput(page, 'mouse.down');
    return mouseDown(...given);
  };
}

// A page closed or reloaded with unsaved typing asks "Leave site?" first (leaving-events.js),
// and the navigation waits for the answer. A suite that reloads means to leave, so the box is
// answered Leave, and counted, so the leaving suite can say whether it appeared
// (leaveBoxesAnswered); that suite also answers one Stay (answerNextLeaveBoxStay).
const leaveBoxes = new WeakMap();

function answerLeaveBoxes(page) {
  const boxes = {answered: 0, staysNext: false};
  leaveBoxes.set(page, boxes);
  page.on('dialog', dialog => {
    if (dialog.type() !== 'beforeunload') return;
    const stays = boxes.staysNext;
    boxes.staysNext = false;
    boxes.answered += 1;
    void (stays ? dialog.dismiss() : dialog.accept());
  });
}

export function leaveBoxesAnswered(page) {
  return leaveBoxes.get(page).answered;
}

export function answerNextLeaveBoxStay(page) {
  leaveBoxes.get(page).staysNext = true;
}

// For a step that clicks on purpose while MetaList is busy (a second click during a command, a
// click while an answer is held back): its clicks are sent at once.
export async function whileBusy(page, act) {
  pagesClickingWhileBusy.add(page);
  try {
    return await act();
  } finally {
    pagesClickingWhileBusy.delete(page);
  }
}
