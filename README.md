# Chrome Bridge

**Let Claude Code drive your real, signed-in Chrome.** It is your own version of Claude in Chrome: a Chrome
extension plus a small local MCP server.

- **Same tools as Claude in Chrome**: tabs, clicks, typing, screenshots, page reading, forms, uploads, console,
  network and GIF recordings.
- **Runs only on your machine.** There's no claude.ai login, no cloud relay and no account.
- **Works on its own.** Every action sends a screenshot back to Claude, which decides the next step.
- **You can watch it.** An orange pointer moves to each click, and a label says what Claude is doing.
- **Each session keeps to its own tabs.** Every Claude session gets its own named tab group and can't touch
  your other tabs.

![Claude clicking "Search flights" in a demo page, with the orange tab group, glow, pointer and label](docs/images/in-action.png)

## How it works

![Architecture: Claude Code sessions → chrome-bridge server (hub) → extension → your Chrome tab groups](docs/images/architecture.png)

- **Claude Code** talks to the **chrome-bridge server** over MCP (stdio). Each Claude Code session starts its
  own copy of the server.
- **The first server becomes the hub.** It listens on `ws://127.0.0.1:8765` (your machine only). Servers
  started later connect through it. If the hub exits, another one takes over.
- **The extension connects to the hub by itself** when Chrome starts. The hub trusts it because of its fixed
  extension ID, so there is nothing to log into.
- **The extension does the work in your tab:**
  - clicks, keys and screenshots through Chrome's debugger (CDP), so they behave like a real user;
  - page reading, finding elements and form filling through a script it injects into the page.

![The loop: Claude picks a step → the extension acts → waits for the page to settle → a screenshot comes back](docs/images/loop.png)

- **Claude picks a step**, preferably by element ref (`ref_4` from `read_page` / `find`) rather than by guessed
  coordinates.
- **The extension acts**, then **waits only as long as the page needs.** It waits until the requests the
  action started have finished, or until a new page has loaded. The wait is capped at 1.5 s, or 5 s while a
  page loads.
- **A half-size screenshot comes back** with the result (about 400 tokens). Errors send one too, so Claude
  sees what went wrong.
- **A click takes about 0.3 s** from start to finish, screenshot included.

## Set up (once)

1. **Install the server** (Node 18+):
   ```bash
   cd server && npm install
   ```
2. **Load the extension**: open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and
   pick the `extension/` folder. Pin the orange icon.
3. **Add it to Claude Code** (all projects):
   ```bash
   claude mcp add chrome-bridge -s user -- node /absolute/path/to/chrome-bridge/server/src/index.js
   ```
4. **Optional, the `/bridge` command**:
   ```bash
   mkdir -p ~/.claude/commands && cp commands/bridge.md ~/.claude/commands/
   ```

Within a few seconds of a Claude Code session starting, the popup turns green and shows **Connected**.

## Using it

- **Type `/bridge` and the task** in any Claude Code session:
  ```
  /bridge open wikipedia.org and search for Lahore
  ```
  It tells Claude to use only these tools, name its tab group after the task, ask before anything risky, and
  close its tabs when done.
- **Or just ask** in plain words: *"use chrome-bridge to …"*.
- **Avoid duplicate browser tools**: if the official Claude in Chrome is also installed, start Claude Code with
  `claude --no-chrome` (or run `/chrome` in a session) so only this extension is used. An alias makes it
  easy: `alias claude-bridge="claude --no-chrome"`.
- **Skip the permission prompts** (your choice): add `"mcp__chrome-bridge"` to `permissions.allow` in
  `~/.claude/settings.json`, or use `/permissions`.

## What you see while it works

<img src="docs/images/popup.png" width="300" align="right" alt="The extension popup: connected, 2 Claude sessions, pause switch and activity log">

- **A named orange tab group** in the window you're using:
  - the task name Claude gives, e.g. **Claude · Flight search**;
  - otherwise the site it is on, e.g. **Claude · wikipedia.org**;
  - otherwise the project folder (override with `BRIDGE_SESSION_NAME`);
  - two sessions with the same name get "… 2".
- **An orange glow** around the page while Claude is working in that tab.
- **An orange pointer** that glides to each click, with a ripple.
- **A label** at the bottom saying what Claude is doing, e.g. *Clicks "Search flights"*.
- **None of this gets in the way**: it never blocks clicks, never shows up in Claude's screenshots, and fades
  out 5 s after the last action.
- **The popup** (toolbar icon) shows:
  - the connection and how many Claude sessions are attached;
  - a switch that **pauses every action** at once;
  - **Activity**: what Claude did, on which site, for which task, how long ago;
  - **Settings**: browser name, port, blocked sites.

<br clear="right">

## Tools

| Tool | What it does |
|---|---|
| `tabs_context`, `tabs_create`, `tabs_close` | List, open and close tabs in the session's own group (optional `name` for the group) |
| `navigate` | Open a URL, or go back / forward; waits for the page to load |
| `computer` | `left_click`, `right_click`, `double_click`, `triple_click`, `type`, `key`, `scroll`, `scroll_to`, `left_click_drag`, `hover`, `screenshot`, `zoom`, `wait` |
| `read_page`, `find`, `get_page_text` | Accessibility tree with element refs, find elements by description, plain page text |
| `form_input` | Set a field, select or checkbox by ref (works with React forms) |
| `file_upload`, `upload_image` | Attach a local file to a file input, or drop an image/screenshot onto the page |
| `javascript_tool` | Run JavaScript in the page (top-level `await` works) |
| `read_console_messages`, `read_network_requests` | Console output and network requests since the tab was attached (secret-looking URL params redacted) |
| `gif_creator` | Record the session's actions and export a GIF with click circles |
| `browser_batch` | Run several steps in one call |
| `resize_window`, `list_connected_browsers`, `select_browser` | Window size, and picking a browser when several are connected |

- Screenshots saved with `save_to_disk` go to `screenshots/`, and GIFs go to `recordings/` (both git-ignored).
- Auto screenshots can be tuned when adding the server with `-e`:
  - `BRIDGE_AUTO_SCREENSHOT=on` (default), `errors` or `off`;
  - `BRIDGE_AUTO_SCREENSHOT_SCALE=0.5` (0.2–1).

## Safety

The official extension has Anthropic's prompt-injection classifiers. This one doesn't, so it relies on hard
rules:

- **Tab isolation**: each session acts only inside its own tab group. Your tabs and other sessions' tabs are
  refused.
- **Pause switch**: one click in the popup makes every call fail until you turn it back on.
- **Blocked sites**: domains you list in the popup (and their subdomains) can't be opened or acted on.
  `chrome://`, extension and `javascript:` URLs are always refused.
- **Activity log**: every action is listed in the popup with Claude's own one-line summary.
- **Uploads**: 10 MB cap, absolute paths only. Hidden paths (`.env`, `.ssh`, …), key and certificate files,
  `~/Library` and hard-linked files are refused.
- **Passwords**: `read_page` never shows password values. `javascript_tool` can still read the page, so keep
  Claude Code's permission prompt on for that tool on sensitive sites.
- **Connection**:
  - the hub listens on `127.0.0.1` only;
  - it accepts the extension only from its fixed ID (`dmehgchfmkfakmcdiadkakfifmmjojjc`, set by the `key` in
    `manifest.json`);
  - it accepts extra Claude sessions only with a local token file (`server/.bridge-token`, created
    automatically and git-ignored);
  - web pages and other extensions are refused.
- **JS dialogs** are closed automatically so they can't freeze a session (alerts get OK; confirms and prompts
  are cancelled).
- **Claude still asks you** before purchases, sending messages, entering personal data or passwords, and on
  logins and CAPTCHAs.

## Test

```bash
cd server && npm test             # 44 end-to-end checks in Playwright's Chromium, with timings per tool
npm run smoke                     # a short live run against your own Chrome (opens and closes one tab)
npm run readme-images             # rebuilds the PNGs in docs/images/
```

- The e2e test loads the real extension, starts two MCP servers (a hub and a client) and drives a local test
  page through every tool.
- It also checks the safety rules, the group naming, and the hand-over to a new hub when the first session exits.
- It uses its own port, so it never touches a Chrome Bridge you have running.

## Known gaps

- `find` uses keyword and role matching, not a model, so use words that appear on the page.
- Only the top frame is read: content inside iframes isn't visible to `read_page` or `find`.
- No per-site "allow once / always" prompt inside the extension; Claude Code's permission prompts do that job.
- Local machine only. Driving a browser on another computer would need a relay.
- Chrome shows its own "started debugging this browser" bar while it controls a tab, and it can't be hidden.
  Clicking Cancel detaches; the next action re-attaches.

## Files

| Path | What it is |
|---|---|
| `extension/manifest.json` | MV3 manifest: debugger, tabs, tabGroups, scripting, storage, alarms |
| `extension/background.js` | Service worker: hub connection, tab groups, CDP input, screenshots, page-settle wait, tools |
| `extension/content.js` | Injected into pages: accessibility tree and refs, find, form_input, page text, files, overlay |
| `extension/popup.*` | Status, pause switch, activity log, settings |
| `commands/bridge.md` | The `/bridge <task>` command for Claude Code |
| `server/src/index.js` | MCP stdio entry point |
| `server/src/bridge.js` | Hub/client election and WebSocket routing |
| `server/src/tools.js` | Tool schemas, auto screenshots, uploads, GIF recording, batching |
| `server/src/gif.js` | GIF encoder with click and drag overlays |
| `server/test/` | End-to-end test and live smoke test |
| `server/scripts/` | Builds the extension icons and the README images |
| `docs/images/` | README images |
| `replica/` | The clean-room research: recon map and feature-by-feature comparison |

Built clean-room from public documentation and the tool interface; no code from Claude in Chrome was used.
