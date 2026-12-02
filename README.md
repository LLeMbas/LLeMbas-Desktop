# LLeMbas Desktop

The [LLeMbas](https://llembas.eu) agent on this computer, and the chats on your LLeMbas server, in
an app of its own.

- **The agent, built in, by default.** LLeMbas Desktop carries the
  [LLeMbas CLI](https://github.com/LLeMbas/LLeMbas-CLI) and runs it in the background as this
  computer's device. Agent chats work in your project folders here, without a terminal -- start
  them, follow them and answer them in the app.
- **Your server's chats** beside them: the same account, models and permissions as in the browser.
- **A chat app's shape**: a slim sidebar with your chats of both kinds by day, a new chat that is
  a chat page, and the chat's mode, model, effort and subagents in its header; where a new agent
  chat works -- the computer, the folder -- in a bar above the message box.
- **A workspace**: a folder's files as a tree and tabs, on this computer, on another linked
  computer or on the server, with the chat beside them and a terminal under them; a rewrite of
  the selection that you accept or reject change by change.
- **A terminal** on the computer an agent chat works on, where that computer allows it.
- **Several accounts and servers**: add another from the title bar or Settings and switch
  between them; one is the default the app opens with. A server whose certificate comes from an
  authority of its own can be given that authority's certificate as a CA file.
- **Scheduled tasks** (with a server that has them): the list, each task's history and *Run now*,
  and a new one said in your own words, with its next runs shown before you save. Two types:
  **Chat**, which runs on the server, and **Agentic**, which runs as an agent on one of your
  computers, in a folder you choose there.
- **Files**, two trees kept apart: the agent's folders on this computer, and your files on the
  server. Both are file managers: new, rename, move and copy (the folder is chosen by walking to
  it), delete, several things at once, a row dragged onto a folder, and a copy from one tree to
  the other. The server's has its trash, a file's versions, downloads to a place you choose, and
  files dropped from the computer; on this computer nothing outside the agent's folders is
  touched, a delete goes to the system's trash, and the CLI's own files are read, never changed.
- **A viewer** for what you open and for what the agent shows you: Markdown drawn, code
  highlighted, text, HTML in a sealed frame that can reach neither the app nor the network,
  pictures (an SVG only ever as a picture), sound and video, a table for CSV and TSV, a notebook
  read as text, a PDF and a 3D model in a sealed frame of their own. A text file you may write is
  edited and saved there.
- **What a model made** -- a picture, a video, music, a 3D model -- as a card in the chat, with
  Open in Files and Download; a long generation as a card that follows it and can cancel it.
- **Attachments** from the file dialog, a drop on the window or a paste; **edit** a message,
  **regenerate** a reply, rename, archive or delete a chat, and open it in the web interface.
- **A command palette** (Ctrl+K) for commands and every chat by its title.
- **The agent's real status**: what the built-in CLI says of its link -- connecting, running,
  waiting and why, refused with the server's reason -- not whether a process runs; and, when this
  computer is not linked, **Link this computer** right where you start an agent chat.
- **Notifications** when a reply or an agent's work finishes while you are elsewhere.
- **Its own window and tray**: close the window and the agent keeps running in the tray.

There are no admin pages: an administrator uses the server's web interface for that.

> **Beta (1.0).** Needs a **LLeMbas 2.0 server** or later; an older one is refused with a message
> saying so. Linux first (`.deb` and AppImage, x86-64). Windows and macOS later.

## Install

Download the `.deb` or the AppImage from the
[latest release](https://github.com/LLeMbas/LLeMbas-Desktop/releases/latest). Check it against
`SHA256SUMS` in the same release.

```sh
sudo apt install ./llembas-desktop_*_amd64.deb      # Debian, Ubuntu
chmod +x llembas-desktop_*.AppImage && ./llembas-desktop_*.AppImage
```

Installing a `.deb` of the version you already have changes nothing (apt calls it "already the
newest version"); `sudo apt reinstall ./llembas-desktop_*_amd64.deb` installs it again. If the app
does not start, the reason is in `~/.local/share/eu.llembas.desktop/logs/desktop.log`.

On GNOME the tray needs the *AppIndicator* extension; without it, the title bar's menu has
everything, and starting the app again brings a hidden window back.

## Updates

LLeMbas Desktop looks for a new release when it starts and every six hours. When there is one, an
**update** button appears in the title bar (and *Install LLeMbas x.y.z…* in its menu; *Check for
updates…* otherwise). Installing asks for your password to update the `.deb` (an AppImage updates
itself), then the app starts again. Every package is checked against the release signing key
built into the app before anything is installed. Betas are not offered as updates.

## Use

1. Start LLeMbas and enter your server's address. **Sign in**: the approval page opens in your
   browser, where you are signed in already; approve the code shown in the app. This one approval
   lets the app read and write your chats, as the web interface does, and links this computer as
   the device the agent runs on: the app hands the agent's token to its LLeMbas CLI, which keeps it
   in its own configuration. The agent starts. (A computer whose link works keeps it; on a server
   that cannot give both from one approval, **Link this computer** -- above the message box of a
   new agent chat, in the agent's panel in the title bar, or in **Settings** -- is a second one.)
2. Choose the folders the agent may work in (Settings, *Add folder…*); a new computer allows none
   until you do.
3. **New chat**, **Agent**: pick one of those folders and a mode in the bar above the message
   box, a model in the chat's header, and write.

The agent is the LLeMbas CLI's `lembas service`, using the CLI's own configuration
(`~/.config/lembas`). The app's copy of the CLI lives in its own directory
(`/usr/lib/llembas-desktop/`), not on your `PATH`. If you also installed the CLI and run
`lembas service` yourself, the app sees it and does not start a second one: they are the same
device.

### What can reach what

- The app's page is its own (`ui/`), and it is the only content with access to the app. No page
  of the server is ever loaded into the window, and the window goes nowhere else.
- The app's sign-in tokens stay in the app's Rust half (`accounts.json` in the app's config
  directory, readable by you only); the page asks for the server's `/api/v2` through it and never
  holds a token.
- The explorer reads and writes only inside the agent's folders: every path is resolved, links
  included, and checked in Rust before anything is opened or changed. The LLeMbas CLI's own
  files are read there and never written.
- A file goes to the server as an attachment only when you choose it in the file dialog, drop it
  on the window or paste it: the page cannot name a path for the app to send. The one path it
  can name is a file inside the agent's folders, which *Copy to the server…* uploads into your
  own files there.
- A picture, sound or video in the viewer comes from a scheme of the app's own
  (`llembas-media:`, `src-tauri/src/media.rs`): the page holds an address that names one file,
  never the token, and only what a webview decodes and never runs is served there. An SVG is
  drawn as an image, never as a document.
- A PDF and a 3D model are drawn by the server's own viewers (PDF.js; a small WebGL reader),
  pinned and compiled into the app (`src-tauri/viewers/`, `scripts/fetch-vendor.sh`) and run only
  in a sealed frame, which is handed the file's bytes once: a parser of somebody else's file
  never runs in the page that has the bridge, and nothing is loaded from the network.
- HTML is shown in a sealed frame on an address of its own: scripts in it run, but it has no
  access to the app, no network and no way to navigate anywhere.
- Links in a reply open in your browser, and only web and mail links.

## Build

Needs Rust (stable) and, on Linux, WebKitGTK 4.1 and an AppIndicator library:

```sh
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev
scripts/fetch-cli.sh                 # the bundled CLI, checked against its release signature
scripts/fetch-tokens.sh              # verifies ui/tokens.css against tokens.lock.json
scripts/fetch-vendor.sh              # verifies ui/vendor/ against vendor.lock.json
cargo install tauri-cli --version "^2" --locked
cargo tauri dev                      # or: cargo tauri build
```

There is no Node and no bundler: the app's page is plain HTML, CSS and JavaScript modules in
`ui/`. The version of the CLI it carries is in `lembas-cli.version`.

Three things in `ui/` are copied from the LLeMbas server and committed, each pinned:

- `ui/tokens.css`, the server's design tokens: `scripts/fetch-tokens.sh <server ref>` from a
  checkout of the server beside this repository (`../LLeMbas`, or `LEMBAS_SERVER`), pinned in
  `tokens.lock.json`.
- `ui/vendor/`, the server's vendored CodeMirror build: `scripts/fetch-vendor.sh <server ref>`
  checks every module against the server's own pin before copying it, and records both hashes in
  `vendor.lock.json`. The one change: the modules import each other by file name, since the page
  has no import map.
- `ui/i18n.js`, the page's words in the server's languages: `scripts/gen-i18n.py`, from the
  server's catalogues and the script's own table. Run it when a sentence on the page changes.

And one from the LLeMbas CLI, where the harness specification lives: `ui/js/spec.js`, the
specification's progress texts and display rules (a tool call's title, states and facts, the
cards' actions), with its conformance cases under `tests/ui/conformance/`:
`scripts/fetch-spec.sh <cli ref>` from a checkout of the CLI beside this repository
(`../LLeMbas-CLI`, or `LEMBAS_CLI`). `scripts/gen-i18n.py` reads its sentences from that file.

### The `python` tool

On the server a chat's `python` call runs in a page of that chat, in Pyodide (CPython in
WebAssembly), never on the server. The app's window is such a page for the chat on the server
it shows (`ui/js/python.js`): it announces itself on the app's door, takes the chat's calls,
and answers them. The code itself runs in a hidden frame on a scheme of its own
(`llembas-python://`, `src-tauri/src/python.rs`, the runner in `src-tauri/python/`):

- Rust reads which Pyodide release the server pins (`GET /api/v2/me`, `python`), downloads its
  files through the app's door into the app's data directory, and keeps each only when its size
  and SHA-256 are the ones the server names; the webview never fetches them from the network.
- The frame is not the app's origin, so it has no bridge: nothing in it can call the app.
- It is served under a policy of its own -- scripts, workers and requests from its own scheme
  only, plus `'wasm-unsafe-eval'` so WebAssembly may compile -- so the code has the files a call
  handed it and no network. The app's own policy gains only that scheme under `frame-src`.

`tests/ui` runs the real frame and worker against a stand-in for Pyodide; with `PYODIDE_DIR`
set to a directory holding the pinned release it runs Python itself, under the same policy.

`scripts/check-ui.sh` parses the page's scripts, refuses any that sets HTML from a string, and
refuses a sentence on the page that the generated catalogue does not have in every language;
`scripts/hygiene.sh` keeps private names out of this public repository. CI runs both, and starts
the built app under X11 and under Wayland (`scripts/ci-start.sh`).

## Licence

MIT; see [LICENSE](LICENSE). The bundled LLeMbas CLI is MIT too, with its own third-party notices.
CodeMirror and Lezer (in `ui/vendor/`) are MIT.
