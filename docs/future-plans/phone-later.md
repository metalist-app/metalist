# Phone: what is left

The phone prototype is built ([docs/ui/phone.md](../ui/phone.md)); these were left for later
(agreed 2026-10-24 unless marked open). Most of this list is replaced by
[phone-same-app.md](../design/phone-same-app.md) (2026-10-27): the phone becomes the desktop
app on a smaller screen, and its §7 keeps what is still for later.

- **Not checked on a real phone yet:** back in the home-screen app (iOS may give a standalone web
  app no back swipe; if so, a small ‹ in the search bar).
- ~~**First load is slow on a phone:** before the password, the page fetches about 250 script files
  one at a time with caching off.~~ Done differently (2026-11-12): the sign-in page imports 45
  small modules, six deep (`main.js`), the workspace's ~290 load with `import()` while the
  password is typed, and every file is kept under its version (`static_files_version.py`).
  Measured on an iPhone 2026-12-03: the vault list 0.27 s after the page. A sign-in that took
  about 20 s the same evening was the Mac overloaded (each file 1.1 to 1.7 s, the vault log's
  `request.busy`), not the page.
- **The tag pill switch:** replace or narrow; one is kept and the developer switch removed.
  Superseded (2026-10-27): tapping a tag never searches; the switch goes (`phone-same-app.md`, §4).
- **Read-only is enforced in the client only;** a server rule that edit routes refuse phone
  clients comes later. Superseded (2026-10-27): the phone edits, locked per root note like any
  view; the server refuses phone clients only the trimmed routes (`phone-same-app.md`, §2).
- **Lock vs Sign Out** do the same today; Lock becomes different with Face ID or passkeys.
- **Out of scope for the prototype:** passkeys and Face ID, offline caching, a server-side phone
  client type, photos and audio, capture presets, password tap-to-reveal and clipboard clearing,
  push notifications, and the native (Capacitor) app.
