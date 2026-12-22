# AGENTS.md

Guidance for AI coding agents (and human contributors) working in this
repository. Read this before editing.

## What this repo is

`desk` is the **Node.js server component** of the DESK remote desktop
environment. It is a thin HTTP + Socket.IO server built on top of the
`desk-base` action engine and serves the `desk-ui` web frontend. It does **not**
implement actions itself — action execution lives in `desk-base`
(`lib/cl-rpc.js`, `lib/config.js`, `lib/includes/*`).

- Language: JavaScript (CommonJS, Node).
- Entry point: `desk.js`.
- License: BSD-3-Clause.
- Frontend source: [valette/desk-ui](https://github.com/valette/desk-ui)
- Engine library: [valette/desk-base](https://github.com/valette/desk-base)

## Key invariants (do not break these)

1. **Root directory**: `deskDir` is `desk-base`'s `getRootDir()`, resolved in
   `desk-base/lib/index.js` as `process.env.DESK_ROOTDIR || ~/desk` (trailing
   slash normalized). Everything the server reads/writes lives under this root.
2. **Exposed directories**: only sub-directories declared in the action
   `dataDirs` (default: `data`, `code`, `home`, plus hidden `cache`, `actions`)
   may be accessed. Any `output_directory`/file path must resolve inside one of
   them — root (`/`) or arbitrary absolute paths are rejected by
   `validatePath` ("path ... not allowed"). Test/demo paths should use `data/...`
   or `code/...`.
3. **Authentication**: HTTP Basic auth, with an optional revocable **temporary
   access key** as an alternative credential (off by default — Basic auth is
   untouched until a key exists). `id` is read from `<rootDir>/password.json`
   (chmod 0600): `sha256` holds the password hash, `tokenHash` the SHA-256 of
   the access key — **never the plaintext key**. If the file is absent, the
   default `{ username: process.env.USER, password: "password" }` is converted
   and written on first launch. The key is accepted as
   `Authorization: Bearer <key>` (HTTP and the Socket.IO handshake alike) or as
   a `?token=<key>` query parameter that bootstraps a **token-bound** `deskAuth`
   cookie (`token:<keyId>.<hmac>`, signed over the live key hash and expiry so
   revocation/expiry immediately invalidates bootstrapped cookie sessions and
   disconnects active token sockets; a valid `?token=` in the URL always
   overrides any existing `deskAuth` cookie, and HTML requests then get a `302`
   to the same URL with the token stripped so it leaves the address bar and
   history). Full-capability multi-keys live in `<rootDir>/agent-keys.json`
   (chmod 0600, hashes only) with `list`, `revoke` by `keyId`, and `revokeAll`
   support via `accessKey`. Token-authenticated sockets cannot change passwords
   or issue/revoke access keys (read-only `status` is allowed), and secret files
   (`password.json`, `agent-keys.json`, `agent-keys.log`) are never served over
   HTTP. Agent support can be toggled live via `"agent": true | false` in any
   action config JSON file (e.g. `<rootDir>/extensions/*.json`), or disabled
   permanently at startup via `DESK_NO_AGENT=1`.
   Every response sets `Referrer-Policy: no-referrer`; cookies are marked
   `Secure` only when `req.secure` (direct TLS or a trusted reverse proxy). See
   `agent-control-plan.md` for the agent-facing roadmap built on this.
4. **Socket protocol** (client → server): `action`, `setEmitLog`, `newTerminal`,
   `accessKey` (issue/revoke/status), `password`, ... Server → client:
   `actions updated` (settings on connect), `action started`, `action finished`,
   `actionEvent` (stdout/stderr/output), `log`.
5. **Serving**: `homeURL` (`/` or `/DESK_PREFIX/`) serves `desk-ui`'s
   `compiled/dist` (from `node_modules`) as static, then `deskDir` (with
   dotfiles allowed), then a directory listing. Socket.IO path is
   `<homeURL>socket.io`. Authenticated HTTP-first agent endpoints are mounted via
   `lib/agent.js` at `<homeURL>agent`:
   - `GET <homeURL>agent` (JSON or Markdown via `?format=md` / `Accept: text/markdown`) — runtime `?script=` guide, versions, scoped `dataDirs`, endpoints
   - `GET <homeURL>agent/guide/<name>` (`AGENTS.md`, `CLAUDE.md`, `LLM_GUIDE.md`)
   - `GET <homeURL>agent/api?q=<term>&limit=30` — compact API search over `apiviewer.json`
   - `GET <homeURL>agent/api/<ClassName>?inherited=1` — compact class reference (JSON or Markdown)
   - `GET <homeURL>agent/ls[/<dataDir>[/<path>]]` — directory listing (scoped)
   - `GET`/`PUT <homeURL>agent/files/<dataDir>/<path>` — direct file read/write (`PUT` requires `Authorization` or `X-Desk-Agent` header for CSRF protection)
   - `GET <homeURL>agent/search?q=<term>&roots=...` — `search_files` HTTP wrapper (scoped)
   Scoped key storage and enforcement live in `lib/agent-keys.js` (keeping
   `desk-base/lib/cl-rpc.js` auth-agnostic). `agent/agent.json` (loaded only
   when agent support is enabled — toggled live by `"agent": true | false` in
   action config JSON files, or forced off at startup via `DESK_NO_AGENT=1`)
   exposes hidden `apidata`, `desk-ui-docs`, and `agent-ui` dataDirs plus
   `init: ["agent-ui/init.js"]`. `.js` files served from `deskDir` set
   `Cache-Control: no-cache` for fast `?script=` iteration.

## Environment variables

| Variable | Meaning |
|----------|---------|
| `DESK_ROOTDIR` | Absolute root directory of the server (see above). Use this to isolate/test with a custom root. |
| `PORT` | HTTP port (default `8080`). |
| `DESK_PREFIX` | URL path prefix, e.g. `desk` → served under `/desk/`. |
| `DESK_SINGLE` | Disables the IPC server and cron cache cleaner (used in tests). |
| `DESK_LOCAL_ONLY` | Only accept logins from the same machine as the server (loopback). |
| `DESK_NO_AGENT` | Disables all agent functionality at startup (`agent/agent.json`, `apidata`/`desk-ui-docs`/`agent-ui`, `/agent/*`, `agent-keys.json`, and all token/Bearer/`?token=`/`accessKey` auth), overriding `"agent": true` in action config files. |
| `USER` | Default username when `password.json` is absent. |

## Testing

For an isolated test run (no touch of the real `~/desk`), launch with a custom
root on a free port:

```bash
DESK_ROOTDIR=$(mktemp -d) DESK_SINGLE=1 PORT=8080 node desk.js
```

The desk-web library integration test does exactly this — see
`desk-web/scripts/test-integration.cjs`.

## Test pages (`desk-web`)

The server also serves the `desk-web` test pages at `/web/...`. `extensions/`
JSON files are auto-included via `actions.include(__dirname + '/extensions')`
in `desk.js`; `extensions/desk-web.json` declares a `web` dataDir pointing at
`../desk-web/dist` (relative to `desk/extensions/`). So the pages + bundle are
served as ordinary exposed static files behind Basic auth. `dataDir` object
fields used: `listed`/`hidden` (desk-ui visibility) and `public` (serve without
auth). After changing `desk-web/src/`, rebuild `desk-web` (`npm run build`) so
`dist/` (the served dir) has the updated bundle and example pages.

## Conventions

- CommonJS `require`/`module.exports`; keep `desk.js` thin — push logic into
  `desk-base`.
- Do not hardcode the root directory; always go through
  `desk-base`'s `getRootDir()` so `DESK_ROOTDIR` keeps working.
