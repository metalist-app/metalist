# Self-hosting MetaList

**Self-hosting is community-supported.** MetaList doesn't provide install help, an official image,
or guarantees that an update keeps your setup working. If you want MetaList run for you, use the
hosted service.

This page is a map, not a tutorial.

## What you need

- A server you keep updated, and a domain pointing at it.
- A reverse proxy that ends TLS, such as Caddy or nginx.
- MetaList installed as on your own computer:
  `uv tool install --managed-python --python 3.14 metalist`. This gives it a Python 3.14 of uv's own,
  with a current OpenSSL.
- **Post-quantum key exchange is decided by your proxy,** since the proxy ends every connection
  from a browser. MetaList can't see that handshake, so it can't warn you about it. The proxy needs
  OpenSSL 3.5 or later (or its equivalent) offering the group `X25519MLKEM768`. Recent Caddy does,
  and so does nginx built against OpenSSL 3.5.
- MetaList's own calls out, such as to an AI provider, use MetaList's Python. AI Agent Settings and
  Version Info say when that Python can't use post-quantum key exchange.

## Starting it

One vault, behind a proxy on the same machine:

```bash
METALIST_DEPLOYMENT=self-hosted \
METALIST_DATA_DIRECTORY=/srv/metalist \
METALIST_ALLOWED_HOSTS=notes.example.com \
METALIST_AUTO_GENERATE_TLS=0 \
metalist --vault notes --port 8000
```

The proxy sends `https://notes.example.com` to `http://127.0.0.1:8000`. Let it wait: a large import
can work for minutes before it answers, and nginx gives up after 60 seconds unless told otherwise
(`proxy_read_timeout 30m;`).

The vault remembers its port, so later starts need only `--vault notes`.

## Settings that matter

- `METALIST_DEPLOYMENT=self-hosted`: server rules. A vault needs a password before it shows
  anything, nothing prompts in the terminal, and `@shell` is refused.
- `METALIST_DATA_DIRECTORY`: an absolute path that holds the vaults, their files, backups and logs
  (default `~/MetaList`).
- `METALIST_ALLOWED_HOSTS`: the names your proxy passes in the `Host` header, separated by commas.
  A request for any other name is refused.
- `METALIST_FORWARDED_ALLOW_IPS`: the addresses of the proxies whose forwarded headers MetaList
  believes. The default is this computer (`127.0.0.1,::1`), so a proxy on the same machine needs
  nothing.
- `METALIST_AUTO_GENERATE_TLS=0`: the proxy ends TLS, so MetaList makes no certificate of its own.
- **Shared** (in Manage Vault Ports): leave it off behind a proxy on the same machine, so the vault
  listens on `127.0.0.1` only. In a container whose proxy is elsewhere, start with `--share` so the
  vault listens on the network, and name the proxy in `METALIST_FORWARDED_ALLOW_IPS`.

## Security

- **The first password takes a setup code.** Until a vault has a password, it shows only the screen
  that creates one. That screen asks for the code MetaList printed when it started:
  `Vault notes has no password yet. Setup code to create it: …`. The code is also in
  `<data folder>/namespaces/<vault>/setup-code.txt`. Keep the server's files and its output to
  yourself.
- `@shell` never runs on a server: `--enable-shell` stops the start.
- Sign-ins end after 24 hours without use unless you choose otherwise (Session Idle Timeout…).
- Keep the operating system, the proxy and MetaList updated.

## Backups

Use Back Up Now… to a folder on the server, then copy the backups off it. Try Restore from Backup…
once before you need it.
