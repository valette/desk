# Remote Agent UI Authoring Plan (`desk` + `desk-ui`)

## Goal

Point any coding agent at a running `desk-ui` instance via a single URL and token (`<homeURL>agent?token=<key>` or `Authorization: Bearer <key>`) so it can discover the instance's APIs and runtime conventions, write client-side UI code (`<dataDir>/<path>.js`), preview it in the browser, and iterate — **with no server work and no Socket.IO SDK or MCP server required**.

---

## Design Principles

1. **Additive & off by default.** Existing username/password auth and legacy single access keys continue to work unchanged.
2. **Hashes only at rest.** Only `sha256(key)` is stored in `password.json` and `agent-keys.json` (`chmod 0600`); plaintext keys are returned once at issue time.
3. **`desk-base` stays auth-agnostic.** `desk-base/lib/cl-rpc.js` is untouched. Scoped key storage and action enforcement live in `desk/lib/agent-keys.js` and `desk/desk.js`; denied socket actions emit `{ handle, status: 'ERROR', error }` only to the requesting socket.
4. **HTTP-first `/agent/*` API.** Coding agents work directly via `curl`/`fetch` through `desk/lib/agent.js`. Server-side API summaries replace dumping 186 kB raw `apidata` class JSONs.
5. **Accurate runtime `?script=` semantics (any readable `dataDir`).** `?script=<dataDir>/<path>.js` works from *any* readable `dataDir` (e.g. `code/app.js`, `data/my-app/app.js`, or a custom extension `dataDir`); `code/` is only a default convention (`code/init.js` and `code/init/*.js` are special auto-run paths in `desk-ui`). `desk-web`'s `readURL` already appends `nocache=`, so edited scripts never run stale regardless of directory. The script executes inside `(function (__dirname) { ... })("<dir>/")` — no top-level `await` (wrap async code in `(async () => { ... })()`), `__dirname` is provided automatically, `desk.Actions` is already initialized (no `desk.Actions.initAsync()` needed), append `&noauto=1` only if `code/init.js` exists, and modern ES2020+ JS works directly (use `qx.Class.define(...)` when subclassing Qooxdoo classes/widgets).

---

## Implemented & Verified

### 1. Auth, Startup Toggle & Token Hardening (`desk/desk.js`)
- **Enabled by default, deactivated with `DESK_NO_AGENT=1`**: when set, `desk/agent/agent.json` is not included (so `apidata`, `desk-ui-docs`, `agent-ui`, and `init: ["agent-ui/init.js"]` never appear in `settings`), `/agent/*` returns `404`, and all token/Bearer/`?token=`/`accessKey` auth is disabled (pure username/password only).
- Token-bound cookies (`token:<keyId>.<hmac>`) signed over the live key hash and expiry.
- Immediate per-key revocation invalidates existing cookies and disconnects active token sockets across `/`, `/xterm`, and `/xterm<name>`.
- HTML requests carrying `?token=` redirect `302` with the token stripped (on both first and repeat visits).
- `Referrer-Policy: no-referrer` on all responses; cookies marked `Secure` only when `req.secure`.
- Root secret files (`password.json`, `agent-keys.json`, `agent-keys.log`) blocked over HTTP (`403`) even for authenticated owners.
- Token-authenticated sockets are blocked from `password` changes, `checkPassword` (returns `false`), and `accessKey` mutations (read-only `status` is allowed).

### 2. Scoped Multi-Key Store & Path-Prefix Scoping (`desk/lib/agent-keys.js`, `desk/test/agent_keys.test.js`)
- Lazy `<rootDir>/agent-keys.json` (`chmod 0600`, hashes only).
- Built-in presets (`ui-dev`, `read-only`, `full`) plus custom scope overrides (`actions`, `dataDirs`, `writableDirs`, `manage`, `terminal`, `readOnly`). `ui-dev` and `read-only` include read-only `agent-ui` so `?script=` boots cleanly.
- Path-prefix scoping (`dataDirs` / `writableDirs` accept entries like `data/my-app`); `isPrefixAncestor` allows listing parent dirs in `/agent/ls` without exposing siblings; `search_files` requires exact top-level `dataDir` membership.
- `accessKey` socket operations: `{ issue, label, preset, scope, multi }` (returns `agentURL`), `{ list: true }`, `{ revoke: true, keyId }`, `{ revokeAll: true }`, `{ status: true }`.
- Enforced across HTTP `dataDirs`, `POST <homeURL>upload`, `/xterm` namespaces, and `socket.on('action')` (per-socket error reply on denial).

### 3. Key-Management UI Extension (`desk/agent/agent.json`, `desk/agent/ui/init.js`)
- Lives outside `desk/extensions/` so `DESK_NO_AGENT=1` hides it completely from `desk-ui` — **zero changes to `desk-ui`**.
- `desk/agent/agent.json` declares hidden `apidata`, `desk-ui-docs`, and `agent-ui` dataDirs plus `"init": ["agent-ui/init.js"]`.
- `desk/agent/ui/init.js` guards `typeof qx !== 'undefined' && typeof desk !== 'undefined'`, probes `accessKey { list: true }` so only owner sessions see the menu entry, and adds **"Agent access keys..."** under Settings with preset/label/duration/writable-path controls, one-time URL/prompt copy, and live key list/revoke.

### 4. HTTP-First Agent API (`desk/lib/agent.js`)
Mounted at `<homeURL>agent` behind auth when `DESK_NO_AGENT` is unset (`.js` files served from `deskDir` set `Cache-Control: no-cache`):

| Endpoint | Purpose |
|---|---|
| `GET <homeURL>agent` | Runtime `?script=` guide, live `desk-ui` / `@qooxdoo/framework` / `three` / `qx-rs` versions, scoped `dataDirs`, endpoint index (JSON or `?format=md` / `Accept: text/markdown`). |
| `GET <homeURL>agent/guide/:name` | Allowlisted prose guides (`AGENTS.md`, `CLAUDE.md`, `LLM_GUIDE.md`). |
| `GET <homeURL>agent/api?q=<term>&limit=30` | Ranked search over `apiviewer.json` (JSON or Markdown). |
| `GET <homeURL>agent/api/:className?inherited=1` | Compact class summary with optional `superClass` + `mixins` resolution (JSON or Markdown; e.g. `desk.FileBrowser2` is 7.1 kB JSON / 5.2 kB MD vs 186 kB raw). |
| `GET <homeURL>agent/ls[/<dataDir>[/<path>]]` | Scoped directory listing. |
| `GET`/`PUT <homeURL>agent/files/<dataDir>/<path>` | Direct file read (`no-cache`) and write (symlink/traversal checks; cookie-only `PUT` blocked unless `Authorization` or `X-Desk-Agent` header is present). |
| `GET <homeURL>agent/search?q=<term>&roots=...` | Scoped HTTP wrapper around `search_files`. |

### 5. `desk-base` Additions
- `search_files` action (`lib/includes/search_files.js`, `test/search_files.test.js`): pure-Node text search confined to configured `dataDirs`, returning dataDir-prefixed paths.
- Concise `"description"` metadata added to all 22 actions and their parameters in `lib/includes/base.json`.

### 6. `desk-web` Client Helpers (`src/actions.js`, rebuilt `dist/`)
- `Actions.issueAccessKey(hoursOrOptions)` (supports legacy hours number or multi-key options object).
- `Actions.listAccessKeys()`
- `Actions.revokeAccessKey(keyId)`

---

## Remaining / Future Work

1. **Optional UI dev helpers**
   - `?script=` runtime error/console bridge and lightweight live-reload on file changes (inside `desk/agent/ui/`).
2. **Deferred server hardening**
   - Allowlist-only static `dataDirs` instead of serving raw `deskDir` (`review.md` M2).
   - Per-socket `io.emit` isolation (`review.md` M8).
   - `file_name` path-traversal validation inside `desk-base/lib/includes/write_string.js` and `write_binary.js`.
   - Shell-safe parameter execution in `desk-base/lib/cl-rpc.js` (`desk-base/issues.md` #1).
3. **Optional audit log**
   - Append-only `agent-keys.log` (JSONL, `chmod 0600`) recording `ts`, `keyId`, surface, target, and status (never token material).

---

## Verification Commands

```bash
node --test --test-force-exit desk/test/agent_keys.test.js desk-base/test/search_files.test.js
npm --prefix desk-web test
node desk-web/scripts/test-integration.cjs
```
