# Login screen

The login and loading screens are one dark screen with the MetaList logo (the
teaser's block **M** over two bars as wide as the M, static; `brand/README.md`). The
logo sits at a fixed distance from the top and never moves; everything else happens in
the panel under it.

## Logo

The stage is `min(300px, 62vw)` wide. The M is 279/340 of that width, starting 30/340
in, and the logo is 223/340 of it tall: the place and size it had when the bars spanned
the whole stage (until 2026-10-24), so trimming the bars moved nothing. Everything under
the logo lines up with the M's edges, like the bars: the vault picker, password field, OK,
the notes under them, the progress bar, Session locked and its button, and the
"Starting…" line (`--login-mark-width` and `--login-mark-inset` on `.login-stage`).
`scripts/browser-validation/login-logo-geometry.mjs` checks this on the login screen (core
smoke and the installed-package check), the Session locked page and the tab that opens
another vault (`BROWSER_TEST_SUITE=login-logo`), in a wide and a narrow window.

## Panel under the logo
- At first only the logo shows. Once the namespace list has loaded, the panel
  fades in as a whole (about 250 ms): the namespace dropdown (when there is more
  than one namespace), the password field, then **OK**, 10 px apart and 72 px below
  the logo. If the list fails to load, the panel appears anyway with the error.
- With only one vault to show, its name stands where the dropdown would be, centred
  and alone (no box, no arrow, nothing after it), so the device still says which vault
  it is opening (2026-11-13). The `default` vault goes unnamed, as in the page title.
  On a server (`self-hosted` and `hosted`) the screen always names the one vault whose
  address was opened, and opens no other (2026-12-02): vault names are for someone signed in.
  Another computer is shown only the vault it is on and the shared ones
  (`docs/security/README.md`, "Sharing on the Network"), so on a phone this is often
  the one name.
- The panel is transparent rather than hidden while it waits, so a browser can
  fill a saved password before it fades in; a filled field keeps the dark look
  (no yellow or blue autofill background).

## Logging in
| Moment | Screen |
|---|---|
| Press Log In (or Enter) | Nothing moves. The button reads "Checking…" and is disabled |
| An upgrade is due (`/auth/status` `database_upgrade_pending`) | While checking, a grey italic note under OK: "Backing up and upgrading this vault…" |
| Wrong password, too many attempts, or the request fails | The reason appears under OK; the field is emptied and focused. Nothing moved |
| Password accepted | The form slides out to the left while the loading view slides in from the right (350 ms, within the M's width) |
| Loading | A progress bar as wide as the logo's bars, like a third bar, that never moves backwards; under it, in grey italics, the current step at the left edge and the seconds elapsed at the right edge ("Decrypting notes…" and "4s"), on one line |
| Loading done | The notes show underneath at once; once the progress bar has visibly filled, the screen fades out over them (300 ms), from black to the page's colour. The fade begins on a frame, so a busy page can't use up its 300 ms before any of it shows (2026-11-08). Until it has gone it covers everything, floating buttons and cards too, so they all appear together. The logo and the notes stand still, and a click during the fade reaches the notes (`auth.js` `_fadeOutLoginPage`, agreed 2026-10-27) |
| Loading fails | The error replaces the step line in red, with the elapsed time frozen; the app does not open |

Search is ready when the notes appear. The chat panel sets up its controls and saved width
before the reveal. If chat is hidden, its first live update loads the conversation in the
background. The user can open chat or edit a note while it loads. An already visible chat
loads its conversation before the reveal. The debug dialog requests its trace when opened.
`scripts/browser-unlock-chat-regressions.mjs` holds chat responses across the reveal, typing,
opening the panel and retiring the old workspace.

With the system's reduce-motion setting the fades and the slide become instant; with `Animated transitions` off, the fade after loading does too.

The login-style screens (login, Session locked, the tab opening a namespace)
reserve no scrollbar strip, since nothing on them scrolls: with always-visible
scrollbars the strip showed white at the right edge and shifted the logo when
the panel appeared. The app keeps its strip, so the notes do not shift when the
list starts to scroll (`main.css`, `html:has(> body > .login-page…)`). The strip
comes back as soon as the notes are under the screen (while the progress bar
finishes, before the fade), so they lay out at their final width before they show;
the login screen is as wide as the whole window, so its logo stays put. (Until
2026-10-28 it came back only when the fade started, and the release startup check,
which reads it the moment the app is ready, found it off.)

## No white page in between
A password namespace's page opens straight on the login screen when a login is
certain: the browser has no session the server still knows (no cookie, as on a
first visit or after logging out, or a cookie from a session that has ended: the
server restarted, the password changed) or the URL asks for one
(`force_reauth=1`). A reload with a live session waits for the session check
instead, so a logged-in reload goes straight to the app
(`app/presentation/login_page.py`).

## Switching namespace
Picking another namespace in the dropdown loads it in this tab, so switching
back and forth keeps one tab (Back returns to the previous namespace). At the
moment of the pick everything under the logo disappears (no fade-out; the logo
stays put), so the old name is never seen coming back; when the wait passes a
second (the namespace is starting) a grey italic "Starting *name*…" fades in
under the logo. That namespace's login screen then arrives with the logo in
place and its panel fading in. The address asks for the login screen (`force_reauth=1`),
since this tab never owns a session there, so no white page shows while it
checks a cookie from another tab's session. A refused switch fades the panel back
in, with the reason under the dropdown and this namespace selected again.

In the app, Open/Switch Vault… offers Open in This Tab (the same as here) and Open in
New Tab. A new tab shows this screen's logo, exactly where the namespace's login screen puts
it, until the namespace answers
(`app/static/js/modules/modals/namespace-loading-page.js`, which copies this
screen's own styles from the page).

## Session locked
`/locked` uses the same look: the logo, "Session locked" and one button (Go to
Login, or Take Over Session for a namespace without a password). The button
fades the heading and button out (200 ms) before opening the login page, where
the panel then fades in under the same logo.

## After a server restart
A restart (an update, a crash) ends every sign-in with the old process. A page that
was signed in finds itself signed out under a new server run (`server_run_id` in
`/auth/status`) and signs back in where it stands: without a password at once; with
one, this login screen comes over the page, which stays as it was underneath, the note
being edited and its unsent text included. As the form opens, the workspace's
"Not saved, reconnecting…" card and its timer or dialog go away. A late request
cannot bring them back during password entry or a retry. A refused password still
shows its reason on the form. While it shows, the page's own keys and
clicks stand aside (`unlessDiagramEditorOpen`, as for the diagram editor). Once the
password is accepted and the notes are loaded, the screen goes, the scroll position,
focus and caret are put back, and the text is sent (`auth.js`, `signBackInAfterRestart`;
`docs/ui/state-handling.md`, "A lost connection or a server restart"). Signed out under
the same run (a Lock, a timeout, a restore, which keeps its run), the page goes to
Session locked as before.

## Password changes
Adding, changing or removing the password ends every session on the server.
Background requests answered "not logged in" while the change runs (the
session check, reminders) do not send the page to Session locked; the Password
dialog then reloads the page into the new state (`Auth.runPasswordChange`). After
a failed change, a lost session locks the page as usual.

## Saved passwords
The form holds the vault's name as a username field nobody sees (`#login-username`,
`autocomplete="username"`, read-only), so a phone's password manager, which saves a password only
with a username, keeps one password per vault (`docs/ui/phone.md`).

## Code
- Markup: `app/templates/index.html`, `app/templates/locked.html`, shared logo
  `app/templates/_logo_mark.html` (from `brand/metalist-mark-white.svg`). The favicon,
  touch and manifest icons are generated from `brand/` (`brand/README.md`).
- Behaviour: `app/static/js/modules/auth.js` (form, busy state, slide, progress,
  elapsed time), `app/static/js/locked.js`.
- Styles: the login section at the top of `app/static/css/main.css`.

## Creating the password on a server

On a server a vault without a password opens on this screen with the form that creates one
(hosted: decided 2026-11-29, built 2026-11-30; a person's own server, `self-hosted`: decided and
built 2026-12-02): a line of text ("Create your vault's password. Write it down:
MetaList can't recover a forgotten password."), `New password`, `Confirm password` and
`Create Password`. Nothing of the vault shows behind it. Two different passwords or a weak one
are refused under the button; a good one opens the vault, signed in, and the form is the sign-in
form from then on. Only that page carries the note and the second field. Details:
`docs/future-plans/browser-derives-vault-key.md` §7.

On a person's own server the form has a third field, `Setup code`, under `Confirm password`:
anyone who reaches the server sees this screen, so creating the password also takes the code
MetaList printed when it started (also `setup-code.txt` in the vault's folder on the server; the
field's tooltip says so). It is typed with or without its dashes, in any case. A missing code is
refused under the button with "Enter the setup code", a wrong one with "That setup code doesn't
match. It is in setup-code.txt in the vault's folder on the server." Once the password exists
the field is gone and the code with it. The hosted service asks for no code.
`docs/ready-to-build/deployment-profiles.md` §3 items 1 to 3.
