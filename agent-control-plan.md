# Remote Agent UI Authoring Plan (`desk` + `desk-ui`)

## Goal

Point any coding agent at a running `desk-ui` instance via a single URL and token (`<homeURL>agent?token=<key>` or `Authorization: Bearer <key>`) so it can discover the instance's APIs and runtime conventions, write client-side UI code (`<dataDir>/<path>.js`), preview it in the browser, and iterate — **with no server work and no Socket.IO SDK or MCP server required**.

---

## Design Principles

1. **Simple full-capability agent keys.** Agent keys grant full DESK action access (so mesh Draco/CTM conversion, MPR slicing, `manage: 'list'`, `cpuLoad`, and terminals work without friction) — no roles, presets, or permission scopes. Token sockets still cannot change passwords or manage keys.
2. **Easy on/off toggle.** Enabled by default; toggle live via `"agent": true | false` in any action config JSON file (e.g. `<rootDir>/extensions/*.json`), or force off at startup with `DESK_NO_AGENT=1`.
3. **Hashes only at rest.** Only `sha256(key)` is stored in `password.json` and `agent-keys.json` (`chmod 0600`); plaintext keys are returned once at issue time.
4. **`desk-base` stays auth-agnostic.** `desk-base/lib/cl-rpc.js` is untouched; key management lives in `desk/lib/agent-keys.js` and `desk/desk.js`.
5. **HTTP-first `/agent/*` API.** Coding agents work directly via `curl`/`fetch` through `desk/lib/agent.js`. Server-side API summaries replace dumping 186 kB raw `apidata` class JSONs.
6. **Accurate runtime `?script=` semantics.** `?script=<dataDir>/<path>.js` works from any readable `dataDir`. It runs inside `(function (__dirname) { ... })("<dir>/")` — no top-level `await` (wrap async code in `(async () => { ... })()`), `__dirname` is provided automatically, `desk.Actions` is already initialized (no `desk.Actions.initAsync()` needed), only append `&noauto=1` if `code/init.js` exists, and modern ES2020+ JS works directly (use `qx.Class.define(...)` when subclassing Qooxdoo classes/widgets).

---

## Implemented & Verified

### 1. Auth, Live Toggle & Token Hardening (`desk/desk.js`, `desk-base/lib/config.js`)
- **Enabled by default; live config toggle**: `"agent": true | false` in any action config JSON file (watched by `desk-base/lib/config.js`) enables or disables agent support live without restarting `desk.js`. Disabling excludes `desk/agent/agent.json`, disconnects live token sockets, returns `404` on `/agent/*`, rejects tokens, and disables `accessKey`.
- **Startup override**: `DESK_NO_AGENT=1` always forces agent support off (overrides `"agent": true`).
- **`?token=` always overrides stale cookies**: checked before `checkAuthCookie`, overwriting `deskAuth` with the new token's cookie and `302`-stripping `?token=` on HTML requests.
- Token-bound cookies (`token:<keyId>.<hmac>`) signed over the live key hash and expiry; per-key revocation invalidates cookies and disconnects live token sockets across `/`, `/xterm`, and `/xterm<name>`.
- `Referrer-Policy: no-referrer` on all responses; cookies marked `Secure` only when `req.secure`.
- Root secret files (`password.json`, `agent-keys.json`, `agent-keys.log`) blocked over HTTP (`403`) even for authenticated owners.
- Token-authenticated sockets are blocked from `password` changes, `checkPassword` (`false`), and `accessKey` mutations (`status` allowed).

### 2. Simplified Multi-Key Store (`desk/lib/agent-keys.js`, `desk/test/agent_keys.test.js`)
- Lazy `<rootDir>/agent-keys.json` (`chmod 0600`, hashes only).
- `accessKey` socket operations: `{ issue, label, multi }` (returns `agentURL`), `{ list: true }`, `{ revoke: true, keyId }`, `{ revokeAll: true }`, `{ status: true }`.
- Also keeps `normalizeRelPath` / `extractTopDir` helpers for safe path checks in `desk/lib/agent.js`.

### 3. Key-Management UI Extension (`desk/agent/agent.json`, `desk/agent/ui/init.js`)
- Lives outside `desk/extensions/` so disabling agent support hides it completely from `desk-ui` — **zero changes to `desk-ui`**.
- `desk/agent/agent.json` declares hidden `apidata`, `desk-ui-docs`, and `agent-ui` dataDirs plus `"init": ["agent-ui/init.js"]`.
- `desk/agent/ui/init.js` adds **"Agent access keys..."** under Settings for owner sessions only (guarded with `window.__deskAgentUiInstalled`), with Label, Duration (hours), **Issue Key**, **Agent URL** / **Agent Prompt** display + Copy buttons with tooltips, and active key list with **Revoke**.

### 4. HTTP-First Agent API (`desk/lib/agent.js`)
Mounted at `<homeURL>agent` behind auth when enabled (`.js` files served from `deskDir` set `Cache-Control: no-cache`):

| Endpoint | Purpose |
|---|---|
| `GET <homeURL>agent` | Runtime `?script=` guide (incl. `&token=<key>` browser preview & API lookup reminder), live versions, `dataDirs`, endpoint index (JSON or Markdown). |
| `GET <homeURL>agent/guide/:name` | Allowlisted prose guides (`AGENTS.md`, `CLAUDE.md`, `LLM_GUIDE.md`). |
| `GET <homeURL>agent/api?q=<term>&limit=30` | Ranked search over `apiviewer.json` (JSON or Markdown). |
| `GET <homeURL>agent/api/:className?inherited=1` | Compact class summary with optional `superClass` + `mixins` resolution (JSON or Markdown). |
| `GET <homeURL>agent/ls[/<dataDir>[/<path>]]` | Directory listing. |
| `GET`/`PUT <homeURL>agent/files/<dataDir>/<path>` | Direct file read (`no-cache`) and write (symlink/traversal checks; cookie-only `PUT` blocked unless `Authorization` or `X-Desk-Agent` header is present). |
| `GET <homeURL>agent/search?q=<term>&roots=...` | HTTP wrapper around `search_files`. |

### 5. `desk-base` & `desk-web`
- `desk-base`: `search_files` action, `"description"` metadata on all 22 actions in `lib/includes/base.json`, `"agent"` boolean toggle + `exclude()` in `lib/config.js`.
- `desk-web`: `Actions.issueAccessKey(hoursOrOptions)`, `Actions.listAccessKeys()`, `Actions.revokeAccessKey(keyId)`, and `settings.init` loading delegated solely to `desk-ui`.

---

## Remaining / Future Work

1. **Optional UI dev helpers**: `?script=` runtime error/console bridge and lightweight live-reload on file changes (inside `desk/agent/ui/`).
2. **Deferred server hardening**: allowlist-only static `dataDirs` (`review.md` M2), per-socket `io.emit` isolation (`review.md` M8), `file_name` validation in `write_string.js`/`write_binary.js`, shell-safe parameter execution in `cl-rpc.js` (`desk-base/issues.md` #1).
3. **Optional audit log**: append-only `agent-keys.log` (JSONL, `chmod 0600`).

---

## Verification Commands

```bash
node --test --test-force-exit desk/test/agent_keys.test.js desk-base/test/search_files.test.js
npm --prefix desk-web test
node desk-web/scripts/test-integration.cjs
```
