# DESK Exposing Server Kit

[![npm version](https://badge.fury.io/js/desk-base.svg)](https://badge.fury.io/js/desk-base)
[![License](https://img.shields.io/badge/License-BSD--3--Clause-blue.svg)](LICENSE.txt)

<p align="center">
  <img src="https://www.creatis.insa-lyon.fr/~valette/public/project/desk/featured_hub9df65f39462830ba627a3faff4f1e76_507899_85c5251d48138f2badd397219e873e59.webp">
</p>


DESK is a remote desktop environment, originally developed for visualization and processing of medical images. It currently works under Linux or macOS, but patches for other platforms are welcome.

This repository contains the Node.js server component. The frontend UI source code is available at: [https://github.com/valette/desk-ui](https://github.com/valette/desk-ui)

## Features

- **Web-based IDE**: Full development environment accessible through any modern browser
- **3D Visualization**: Integration with THREE.js and qooxdoo for advanced 3D rendering
- **Command-line Tools**: Execute server-side programs through a web interface
- **Remote Terminal**: Web-based terminal access with full PTY support
- **Action Framework**: Register command-line tools as reusable actions
- **File Management**: Upload/download files and manage directories
- **Real-time Collaboration**: Live updates and communication through WebSockets

## Custom Remote Procedure Call definitions
DESK is just a server framework. Custom code execution is defined via actions definitions, which syntax should follow the desk-base module. More information here : [https://github.com/valette/desk-base](https://github.com/valette/desk-base)


## Local Versions

Two local versions are also available for running on your computer:
* [desk-electron](https://github.com/valette/desk-electron) - Desktop application using Electron
* [desk-nw](https://github.com/valette/desk-nw) - Desktop application using NW.js

## Goals

The primary goal is to enable efficient visualization tools such as THREE.js and qooxdoo on top of existing server-side command-line programs.

Each server-side program is registered as an 'action' using a JSON configuration file. See the ACVD.json file in the [ACVD repository](https://github.com/valette/ACVD) as an example.

DESK can also generate static content suitable for web deployment. An example of static content served by a classic Apache server is visible [here](http://www.creatis.insa-lyon.fr/~valette/200).

## Live Demo

A live demo is available at: [https://desk.creatis.insa-lyon.fr/demo/](https://desk.creatis.insa-lyon.fr/demo/)

More information: [http://www.creatis.insa-lyon.fr/~valette/desk.html](http://www.creatis.insa-lyon.fr/~valette/desk.html)

## License

BSD-3-Clause. See [LICENSE](LICENSE.txt). For academic use, please cite:

H. Jacinto, R. Kéchichan, M. Desvignes, R. Prost, and S. Valette, "A Web Interface for 3D Visualization and Interactive Segmentation of Medical Images", 17th International Conference on 3D Web Technology (Web 3D 2012), Los Angeles, USA, pp. 51-58, 2012

// The desk-base library doesn't have a start() method.
// It's meant to be used as a module that exports action execution functions.
// The actual server is started by the parent application.


## Action Definitions

Actions are defined through JSON configuration files. These files describe executable commands or JavaScript modules along with their parameters. Actions are loaded from:

- `lib/includes/base.json` - Base system actions
- `lib/includes/testing/testing.json` - Test actions
- User-defined files in the extensions directory

For detailed information about all base actions and their parameters, please refer to the desk-base module : [https://github.com/valette/desk-base](https://github.com/valette/desk-base)

### Example Action Configuration

For a practical example of action definitions in use, see the [ACVD.json](https://github.com/valette/ACVD/blob/master/ACVD.json) file from the ACVD project, which demonstrates how to define complex mesh processing actions.

### Action Definition Structure

Each action definition has the following fields:

```json
{
  "parameters": [
    {
      "name": "parameter_name",
      "type": "parameter_type",
      "required": true,
      "defaultValue": "default_value",
      "prefix": "--option ",
      "suffix": " postfix",
      "min": 0,
      "max": 100
    }
  ],
  "command": "command_to_execute",
  "executable": "/path/to/executable",
  "js": "module_name",
  "voidAction": true,
  "noCache": true,
  "dependencies": ["dependency1", "dependency2"],
  "permissions": 1
}
```

### Parameter Types

| Type | Description |
|------|-------------|
| `string` | Simple string parameter |
| `int` | Integer value |
| `float` | Floating-point number |
| `file` | File path parameter |
| `directory` | Directory path parameter |
| `fileArray` | Array of file paths |
| `intArray` | Array of integers |
| `floatArray` | Array of floating-point numbers |
| `stringArray` | Array of strings |
| `base64data` | Base64 encoded binary data |
| `flag` | Boolean flag parameter |

## Requirements

To install DESK on your computer:
- Git
- Node.js (version 8.0.0 or higher)

For 3D data visualization (meshes, volumes):
- VTK with headers
- CMake

## Installation

```bash
git clone https://github.com/valette/desk.git
cd desk
npm install
```

> [!NOTE]
> If you encounter an error when starting `node desk.js` stating `Failed to load native module: pty.node` (common on newer Node.js versions lacking prebuilt binaries), rebuild the native module:
> ```bash
> npm rebuild node-pty
> ```

To install binary addons for 3D data visualization (requires VTK and CMake):

```bash
npm run buildAddons
```

## Usage

```bash
node desk.js
```

Then point your browser to [http://localhost:8080](http://localhost:8080)

Default login:
- Username: your Linux username
- Password: "password"

## Configuration

DESK is configured through environment variables:

| Variable | Description | Default |
|----------|-------------|---------|
| `DESK_ROOTDIR` | Absolute path of the server **root directory** (where all data lives) | `~/desk` |
| `PORT` | HTTP port the server listens on | `8080` |
| `DESK_PREFIX` | URL path prefix (e.g. `desk` → served under `/desk/`) | `/` |
| `DESK_SINGLE` | Disable the IPC server and cron cache cleaner | unset |
| `DESK_LOCAL_ONLY` | Only allow logins from the same computer as the server (loopback only) | unset |

`DESK_LOCAL_ONLY=1` rejects HTTP requests and Socket.IO connections coming
from any machine other than the one running the server (loopback: `127.0.0.0/8`,
`::1`), before authentication. HTTP gets a `403`, Socket.IO clients are
disconnected immediately. The `X-Forwarded-For` header is only trusted when the
direct connection itself is loopback (e.g. coming through the local reverse
proxy in [`proxy/`](proxy/)), so a remote client cannot spoof it. Note that the
check gates access to the whole server, including
[`public` data dirs](#root-directory-and-exposed-directories).

### Temporary access keys

The server can also accept a short-lived, revocable **access key** in place of
the username/password pair. It is **off by default** — Basic auth is unchanged
until an owner issues one. The use case is handing a *scoped, expiring*
credential to something that shouldn't get the account password: a remote
agent, a CI job, or a plain browser tab.

- **Issuing / revoking / status** go through the desk-web client
  [`Actions.issueAccessKey(hours)`](https://github.com/valette/desk-web),
  `revokeAccessKey()` and `getAccessKeyStatus()`, or over any authenticated
  Socket.IO connection via the `accessKey` event. `hours` clamps to
  `1/60 … 720` (default `2`).
- The plaintext key is returned **once** at issue time; the server stores only
  its SHA-256 hash (`tokenHash`) in `password.json`, next to `sha256`.
- The key is accepted as `Authorization: Bearer <key>` on HTTP and on the
  Socket.IO handshake, or as a `?token=<key>` query parameter that bootstraps
  the regular session cookie (useful from an address bar). When the request
  accepts HTML the server answers with a `302` to the same URL **without the
  `token` parameter**, so the key leaves the address bar, history and access
  logs. Every response sets `Referrer-Policy: no-referrer`; the cookie is only
  marked `Secure` when the connection is actually HTTPS (`X-Forwarded-Proto` is
  honoured behind the [`proxy/`](proxy/) reverse proxy).
- Expired or revoked keys are refused (`401` on HTTP, socket handshake
  rejected) — no restart needed. Revoking invalidates the key for all future
  use, but browser sessions that already bootstrapped a `deskAuth` cookie from
  it keep working until that cookie expires.
- Action execution, the `password` event and `validatePath` dataDir rules are
  unchanged: the key grants the same account scope as Basic auth, no more
  (per-key scoping is on the roadmap — see `agent-control-plan.md`).

### Root directory and exposed directories

`DESK_ROOTDIR` (default `~/desk`) is the base directory holding all server-side
data. It is created automatically on first launch. The server only exposes a
set of **allowed sub-directories** inside it; any path requested by an action
must resolve inside one of them. The directories exposed by default are:

| Exposed name | Directory | Notes |
|--------------|-----------|-------|
| `data` | `<root>/data` | main user data directory |
| `code` | `<root>/code` | user code / scripts directory |
| `home` | `$HOME` | the machine's home directory |
| `cache` | `<root>/cache` | action result cache (hidden) |
| `actions` | `<root>/actions` | generated action output (hidden) |

File and directory paths sent to the server (via actions such as `write_string`,
`read_string`, `ls`, `mkdirp`, ...) are **relative to the root directory**, and
must start with an exposed directory name (e.g. `data/test.txt`, `code/foo.js`).
Writing to the root itself (`/`) or to arbitrary absolute paths is **not
allowed** and results in a `path ... not allowed` error.

For example, using a throwaway root for testing:

```bash
DESK_ROOTDIR=$(mktemp -d) PORT=8080 node desk.js
```

### Custom root directory example

A minimal isolation run, using a temporary root with a custom data file:

```bash
mkdir -p /tmp/my-desk/data /tmp/my-desk/code
DESK_ROOTDIR=/tmp/my-desk node desk.js
# now write/read e.g. "data/test.txt" from the web UI
```

### Test pages (desk-web)

The server can serve the small [desk-web](https://github.com/valette/desk-web)
test pages (connect and run actions, use the filesystem, stream + kill, and
issue/revoke a temporary access key) at `/web/...` — no express route or extra
dependency needed. The pages are ordinary static files served through an exposed
`dataDir`:

1. Build `desk-web`: `cd ../desk-web && npm run build` (copies `examples/*.html`
   into `dist/` alongside `desk-web.mjs`).
2. `extensions/desk-web.json` declares a `web` dataDir pointing at
   `../desk-web/dist`, which `desk.js` resolves and serves under the root as
   `/web/...` (behind the usual Basic auth).
3. Open e.g. `http://localhost:8080/web/example-01-actions.html?username=...&password=...`
   — or `example-04-access-key.html` to try the access-key flow.

The `web` dir is marked `listed:false`/`hidden:true` so it doesn't clutter the
desk-ui Files menu.

### Multi-user deployment kit (`proxy/`)

The [`proxy/`](proxy/) directory is a deployment layer for hosting many
isolated DESK instances on a single machine behind one HTTPS endpoint. It uses
[PM2](https://pm2.keymetrics.io/) to run per-user DESK servers (each under its
own Unix account via a setuid launcher) and a reverse proxy that routes
`https://<host>/<user>/` to each instance. See [`proxy/README.md`](proxy/README.md)
and [`proxy/docs/`](proxy/docs/) for setup, configuration, and architecture.

## Development

Building the debug version:

```bash
cd node_modules/desk-ui
git clone https://github.com/qooxdoo/qooxdoo
npm install
npm run build
```

The debug version will be available at: [http://localhost:8080/ui/source](http://localhost:8080/ui/source)

## Acknowledgements

This software benefits from several open-source contributions:
* [VTK](http://www.vtk.org/)
* [Node.js](http://www.nodejs.org/)
* [THREE.js](http://www.threejs.org/)
* [qooxdoo](http://www.qooxdoo.org/)
* [OpenCTM](http://openctm.sourceforge.net/)
* [ACVD](http://github.com/valette/ACVD.git)
