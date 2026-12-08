# Chrome Bridge

Your own version of Claude in Chrome. A Chrome extension plus a local MCP server let Claude Code drive your
real, signed-in Chrome: tabs, clicks, typing, screenshots, page reading, forms, uploads, console, network and
GIF recordings. It uses the same tool names and behaviour as Claude in Chrome, but runs entirely on this
machine. There is no claude.ai login and no cloud relay.

It was built clean-room from public docs and the tool interface. See [replica/recon.md](replica/recon.md)
for the research and [replica/features.csv](replica/features.csv) for the feature-by-feature comparison.

```
Claude Code ──stdio MCP──▶ server/ (Node, hub) ──ws://127.0.0.1:8765──▶ extension/ (MV3)
2nd session ──stdio MCP──▶ server/ (client) ──┘ the first server process is the hub; others relay through it
```

## Set up (once)

1. **Install the server dependencies** (Node 18+): `cd server && npm install`
2. **Load the extension**: in Chrome, open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked** and pick the `extension/` folder. Pin it. There is no login and no token.
3. **Add the MCP server to Claude Code** (user scope, every project):
   ```bash
   claude mcp add chrome-bridge -s user -- node /absolute/path/to/chrome-bridge/server/src/index.js
   ```
4. **Optional, the `/bridge` command**: `mkdir -p ~/.claude/commands && cp commands/bridge.md ~/.claude/commands/`

That's it. When a Claude Code session starts, its chrome-bridge server starts too, and the extension connects
by itself within a few seconds. The popup dot turns green and shows the number of sessions. The tools appear
as `mcp__chrome-bridge__*`. To avoid duplicate tools, turn off the official extension's MCP in the same
sessions (`claude --no-chrome`, or `/chrome`).

**Why no login is safe enough:** the extension's ID is fixed by the `key` in `manifest.json`
(`dmehgchfmkfakmcdiadkakfifmmjojjc`), and the hub only accepts an extension connection from that exact origin.
Web pages and other extensions are refused. Additional Claude sessions authenticate to the hub with a
token in `server/.bridge-token` (git-ignored), which they create and read themselves; you never handle it.
Anything else running on the Mac can already act as you, so the local port is not the weak point.

## Using it

- `/bridge <task>` in any Claude Code session, e.g. `/bridge open wikipedia.org and search for Lahore`. The command
  is `commands/bridge.md`, copied to `~/.claude/commands/` (user level, every project) and tells Claude to use only the chrome-bridge
  tools, name its tab group after the task and close its tabs when done.
- `claude --no-chrome` (alias it, e.g. `alias claude-bridge="claude --no-chrome"`) starts Claude Code with the
  official Claude in Chrome tools turned off, so only this extension is available.

## Watching it work

Each session opens its tab group as a new tab in the Chrome window you are using, and brings that window to the front.
The orange group chip is named for the work: the task name Claude gives (`tabs_context` / `tabs_create` take an
optional `name`, e.g. "Claude · Flight search"), otherwise the site it is on ("Claude · wikipedia.org"), otherwise
the project folder Claude Code was started in (override with `BRIDGE_SESSION_NAME`). Two sessions on the same site
get "… 2". While Claude works, the page shows the
same cues as Claude in Chrome: a pulsing orange border, an orange mouse pointer that glides to each click (with a
ripple), and a label at the bottom saying what it is doing (`action_summary`, or e.g. "Typing …"). The overlay
sits in a closed shadow root with `pointer-events: none`, so it never blocks or restyles the page. It is hidden
while screenshots are taken, so Claude never sees it, and it fades out 5 s after the last action.

The popup (toolbar icon) shows the connection, how many Claude sessions are attached, a switch that pauses every
action, and two tabs: Activity (what Claude did, where, and how long ago) and Settings (browser name, port,
blocked sites). The icon's master is `extension/icons/icon.svg`; `npm run icons` renders the PNGs Chrome needs.

## Speed

After an action, the extension waits only as long as the page needs instead of a fixed pause: until requests the
action started have finished and the network has been quiet for 100 ms, or until a navigation it caused has loaded
(capped at 1.5 s, or 5 s while a page loads). `navigate` returns when the page loads, or 1.5 s after
DOMContentLoaded if ads and images keep it loading. The content script is injected once per page, the overlay is
hidden for screenshots with a single CDP call, settings and tab groups are cached in memory, and the activity log
is written in the background. `npm test` prints the median time per tool.

## How it runs on its own

Claude Code is the brain and the extension is the hands. After every action that changes the page (click,
type, key, scroll, drag, hover, navigate, form_input, uploads, and a whole browser_batch), the result comes
back with a half-size screenshot of the page. When an action fails, Claude gets a screenshot of the page at the
time of the error. So Claude can always see what happened and choose the next step without asking. It takes a
full-size screenshot or a zoom only when the small one is unclear.

- `BRIDGE_AUTO_SCREENSHOT=on` (default) | `errors` | `off`
- `BRIDGE_AUTO_SCREENSHOT_SCALE=0.5` (0.2–1; 0.5 costs about 400 image tokens per action at 1280-wide)

Set them with `claude mcp add ... -e BRIDGE_AUTO_SCREENSHOT=errors -- node ...`.

**Permission prompts:** in Claude Code's auto mode, the browser tools run without asking. To never be asked in
other modes either, add `mcp__chrome-bridge` to your allow list: run `/permissions` → Allow → add
`mcp__chrome-bridge`, or put `"mcp__chrome-bridge"` in `permissions.allow` in `~/.claude/settings.json`. That
choice is yours to make, so Claude doesn't change it for you.

## Tools

`tabs_context`, `tabs_create`, `tabs_close`, `navigate`, `computer` (13 actions: click variants, type, key,
screenshot, zoom, scroll, scroll_to, drag, hover, wait), `read_page`, `find`, `form_input`, `get_page_text`,
`javascript_tool`, `read_console_messages`, `read_network_requests`, `resize_window`, `file_upload`,
`upload_image`, `gif_creator`, `browser_batch`, `list_connected_browsers`, `select_browser`.

Screenshots saved with `save_to_disk` go to `screenshots/`, and GIFs go to `recordings/` (both git-ignored).

## Safety model

The official extension has Anthropic's prompt-injection classifiers. This one does not, so it relies on hard
rules instead:

- **Tab isolation**: each Claude session works only in its own orange tab group. Tabs outside the group are
  refused, and so are other sessions' tabs.
- **Kill switch**: **Pause all actions** in the popup makes every call fail until you resume.
- **Blocked sites**: domains listed in the popup (and their subdomains) can't be opened or acted on.
  `chrome://`, extension and `javascript:` URLs are always refused.
- **Activity log**: the popup lists recent actions, using the `action_summary` Claude gives.
- **Uploads**: a 10 MB cap, absolute paths only. Hidden paths (`.env`, `.ssh`, ...), key and certificate
  files, `~/Library` and hard-linked files are refused.
- **Passwords**: `read_page` never shows the values of password fields. `javascript_tool` can still read the
  page, so keep using Claude Code's permission prompts for that tool on sensitive sites.
- **Connection**: the hub binds to 127.0.0.1 only. It accepts the extension only from its fixed ID and accepts
  other Claude sessions only with the local token file. Web pages and other extensions are refused.
- **JS dialogs**: they are closed automatically so they can't freeze the session. Alerts get OK; confirms and
  prompts are cancelled.

The usual rules still apply: no purchases, no messages sent and no credentials typed without your explicit OK.
Claude Code's own permission prompts on the `mcp__chrome-bridge__*` tools are your per-action approval.

## Test

```bash
cd server && npm test
```

The test launches Playwright's Chromium with the extension loaded, starts two MCP server processes (a hub and
a client) and drives a local test page through every tool. It also checks the safety rules and the hub
hand-over when the first session exits. 44 checks; all passed on 2026-12-08. The test also loads the extension with no token at all.

## Known gaps

- `find` uses keyword and role matching, not a model, so use words that appear on the page.
- Only the top frame is read: content inside iframes isn't visible to `read_page` or `find`.
- There is no per-site "allow once / always" prompt inside the extension. Claude Code's MCP permission prompts
  do that job.
- Local machine only. Driving a browser on another computer would need a relay.
- GIFs have click circles, drag lines and a progress bar, but no text labels.
- Chrome shows its own "Chrome Bridge started debugging this browser" bar while it controls a tab. That can't
  be hidden. Clicking Cancel detaches; the next action re-attaches.

## Files

| Path | What it is |
|---|---|
| `extension/manifest.json` | MV3 manifest: debugger, tabs, tabGroups, scripting, storage, alarms |
| `extension/background.js` | Service worker: hub connection, tab groups, CDP input, screenshots, console and network buffers, tools |
| `extension/content.js` | Injected on demand: accessibility tree + refs, find, form_input, page text, file set/drop |
| `extension/popup.*` | Status, pause switch, activity log, settings (name, port, blocked sites) |
| `commands/bridge.md` | The `/bridge <task>` slash command for Claude Code |
| `server/src/index.js` | MCP stdio entry point |
| `server/src/bridge.js` | Hub/client election and WebSocket routing |
| `server/src/tools.js` | Tool schemas; screenshot ids, uploads, GIF recording, batching |
| `server/src/gif.js` | GIF encoder with overlays (gifenc + pngjs) |
| `server/test/e2e.mjs` | End-to-end test |
| `replica/` | Recon map and feature matrix |
