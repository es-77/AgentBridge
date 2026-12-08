![Chrome Bridge: your coding agent drives your real Chrome, in a background tab, and asks you when it needs you](docs/images/banner.webp)

# Chrome Bridge

**Let your coding agent drive your real, signed-in Chrome.** Claude Code, Cursor, Codex, Gemini CLI, Qoder, or
any other agent that speaks MCP. It is a Chrome extension plus a small local MCP server, modelled on Claude in
Chrome, but not tied to one agent.

- **Works with any MCP agent.** Each agent's sessions get their own tab groups, labelled with the agent's name
  (**Claude · Flight search**, **Codex · github.com**, **Cursor · wikipedia.org**). Several agents can share one Chrome at the same time.
- **Same tools as Claude in Chrome**: tabs, clicks, typing, screenshots, page reading, forms, uploads, console,
  network and GIF recordings, plus waiting, table extraction, downloads, PDFs and device emulation.
- **Runs only on your machine.** No login, no cloud relay, no account, no API key.
- **Works on its own.** Every action sends a screenshot back to the agent, which decides the next step.
- **Never takes over your screen.** The agent works in a background tab and never switches your tab or window,
  so you keep working. Switch to its tab yourself whenever you want to watch.
- **Tells you when it needs you.** For a login, a CAPTCHA or a decision, the agent's tab-group chip blinks and
  the tab shows a **Done** button. With the hooks, you also get a desktop notification when the agent finishes
  and waits for your reply, or asks for permission.
- **You can watch it.** An orange pointer moves to each click, and a label says what the agent is doing.
- **Each session keeps to its own tabs.** Every agent session gets its own named tab group and can't touch your
  other tabs.

![An agent clicking "Search flights" in a demo page, with the orange tab group, glow, pointer and label](docs/images/in-action.webp)

## How it works

![Architecture: agent sessions → chrome-bridge server (hub) → extension → your Chrome tab groups](docs/images/architecture.webp)

- **Your agent** talks to the **chrome-bridge server** over MCP (stdio). Each agent session starts its own copy
  of the server.
- **The first server becomes the hub.** It listens on `ws://127.0.0.1:8765` (your machine only). Servers
  started later, from any agent, connect through it. If the hub exits, another one takes over. A newer server
  that finds an older hub asks it to hand over (once it has no call running), so an update reaches every
  session without restarting the others.
- **The extension connects to the hub by itself** when Chrome starts. The hub trusts it because of its fixed
  extension ID, so there is nothing to log into.
- **The extension does the work in your tab:**
  - clicks, keys and screenshots through Chrome's debugger (CDP), so they behave like a real user;
  - page reading, finding elements and form filling through a script it injects into every frame.

![The loop: the agent picks a step → the extension acts → waits for the page to settle → a screenshot comes back](docs/images/loop.webp)

- **The agent picks a step**, preferably by element ref (`ref_4` from `read_page` / `find`) rather than by
  guessed coordinates.
- **The extension acts**, then **waits only as long as the page needs**: until the requests the action started
  have finished, or a new page has loaded (capped at 1.5 s, or 5 s while a page loads).
- **A half-size screenshot comes back** with the result (about 400 tokens). Errors send one too, so the agent
  sees what went wrong.
- **A click takes about 0.3 s** from start to finish, screenshot included.

## Set up (once)

1. **Install the server** (Node 18+):
   ```bash
   cd server && npm install
   ```
2. **Load the extension**: open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and
   pick the `extension/` folder. Pin the orange icon.
3. **Add the server to your agent** (below). Use the absolute path to `server/src/index.js` on your machine.
   `BRIDGE_AGENT` tells Chrome Bridge which agent it is, for the tab group label and the notifications.
4. **Optional, the hooks**, so the status on each tab group is exact and you get the "your turn" and
   "permission" notifications. See [Hooks](#hooks-exact-status-and-notifications).

Within a few seconds of an agent session starting, the popup turns green and shows **Connected**.

<details open>
<summary><b>Claude Code</b></summary>

```bash
claude mcp add chrome-bridge -s user -- node /absolute/path/to/chrome-bridge/server/src/index.js
```

- Claude Code passes its session id to the server, so `BRIDGE_AGENT` isn't needed.
- **The `/bridge` command** (optional): `mkdir -p ~/.claude/commands && cp commands/bridge.md ~/.claude/commands/`,
  then `/bridge open wikipedia.org and search for Lahore`.
- **If the official Claude in Chrome is also installed**, start Claude Code with `claude --no-chrome` (or run
  `/chrome`) so only one set of browser tools is loaded. An alias helps: `alias claude-bridge="claude --no-chrome"`.
- **No permission prompts** (your choice): add `"mcp__chrome-bridge"` to `permissions.allow` in
  `~/.claude/settings.json`, or use `/permissions`.

</details>

<details>
<summary><b>Cursor</b></summary>

Add to `~/.cursor/mcp.json` (every project) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "chrome-bridge": {
      "command": "node",
      "args": ["/absolute/path/to/chrome-bridge/server/src/index.js"],
      "env": { "BRIDGE_AGENT": "cursor", "BRIDGE_WORKSPACE": "${workspaceFolder}" }
    }
  }
}
```

- Then open **Cursor Settings → MCP** and check that `chrome-bridge` is on, with its tools listed.
- `BRIDGE_WORKSPACE` ties the server to the project, so the hooks reach the right tab group. If Cursor leaves
  it unexpanded, Chrome Bridge falls back to matching by agent name.

</details>

<details>
<summary><b>Codex (OpenAI)</b></summary>

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.chrome-bridge]
command = "node"
args = ["/absolute/path/to/chrome-bridge/server/src/index.js"]
env = { BRIDGE_AGENT = "codex" }
tool_timeout_sec = 1900   # wait_for_user can wait for you for up to 30 minutes; Codex's default is 60 s
```

Or in one line: `codex mcp add chrome-bridge --env BRIDGE_AGENT=codex -- node /absolute/path/to/chrome-bridge/server/src/index.js`
(then add `tool_timeout_sec` to the table it creates).

</details>

<details>
<summary><b>Gemini CLI</b></summary>

Add to `~/.gemini/settings.json` (every project) or `.gemini/settings.json` (one project):

```json
{
  "mcpServers": {
    "chrome-bridge": {
      "command": "node",
      "args": ["/absolute/path/to/chrome-bridge/server/src/index.js"],
      "env": { "BRIDGE_AGENT": "gemini" },
      "timeout": 1900000
    }
  }
}
```

- `timeout` is in milliseconds. Gemini's default (10 minutes) cuts off a long `wait_for_user`.
- `"trust": true` skips Gemini's confirmation for every tool call (your choice).

</details>

<details>
<summary><b>Qoder</b></summary>

- **Qoder IDE**: **Qoder Settings → MCP → My Servers → Add**, then paste:
  ```json
  {
    "mcpServers": {
      "chrome-bridge": {
        "command": "node",
        "args": ["/absolute/path/to/chrome-bridge/server/src/index.js"],
        "env": { "BRIDGE_AGENT": "qoder" }
      }
    }
  }
  ```
- **Qoder CLI**: the same `mcpServers` block in `~/.qoder/settings.json`.
- Qoder has no hooks here yet, so its tab group status is a guess from browser activity (see Hooks).

</details>

<details>
<summary><b>Any other MCP client</b> (Windsurf, Cline, Copilot, OpenCode, Kiro, ...)</summary>

Add a **stdio** server with command `node`, argument `/absolute/path/to/chrome-bridge/server/src/index.js` and
environment `BRIDGE_AGENT=<the agent's name>`. Without `BRIDGE_AGENT`, the name comes from what the client calls
itself when it connects. Allow long tool calls if your client has a timeout: `wait_for_user` waits up to 30
minutes for you.

</details>

## Using it

- **Ask in plain words**: *"use chrome-bridge to open wikipedia.org and search for Lahore"*. The server tells
  every agent how to use it: open its own tab group, name it after the task, ask before anything risky, hand
  logins and CAPTCHAs to you, and close its tabs when done.
- **Several agents at once is fine.** A Cursor session and a Claude Code session each get their own group, and
  each can only act in its own.
- **Optional settings**: `BRIDGE_SESSION_NAME` (fallback group name, default: the project folder),
  `BRIDGE_WORKSPACE` (the project folder, if the agent starts the server somewhere else), `BRIDGE_PORT`
  (default 8765).

## Hooks: exact status and notifications

Without hooks, Chrome Bridge guesses from browser activity: ◐ while the agent acts, 💤 after 30 s of silence. A
hook tells it exactly when a turn starts, when the agent finishes and waits for you, and when it asks for
permission. That makes the chip exact and turns on the **"Claude finished: your turn"** and **"Codex is asking
for permission"** desktop notifications.

```bash
cd server
npm run hooks -- install                  # Claude Code
npm run hooks -- install --agent cursor   # or codex, gemini
npm run hooks -- status                   # what is installed, for every agent
npm run hooks -- uninstall --agent cursor
```

| Agent | File it edits | Events | Notes |
|---|---|---|---|
| Claude Code | `~/.claude/settings.json` | UserPromptSubmit, Stop, Notification | Permission prompts show 🔔 |
| Codex | `~/.codex/hooks.json` | UserPromptSubmit, Stop, PermissionRequest | Codex runs a new hook only after you trust it: open `/hooks` in Codex and trust the three |
| Gemini CLI | `~/.gemini/settings.json` | BeforeAgent, AfterAgent, Notification | Needs Gemini CLI 0.26 or later |
| Cursor | `~/.cursor/hooks.json` | beforeSubmitPrompt, afterAgentResponse, stop | Cursor has no permission event, so no 🔔. Restart Cursor after installing |
| Qoder, others | none yet | | Status is guessed from browser activity |

- A backup is written next to the file first (`*.bak-chrome-bridge`), and only Chrome Bridge's own entries are
  added or removed. Your other hooks stay as they are.
- **How a hook finds the right tab group**: Claude Code gives the hook and the server the same session id. The
  other agents don't, so a session there is identified by the agent's name plus the project folder, which both
  the server and the hook know.

## Several Chromes (profiles or browsers)

- You can run the extension in as many Chromes as you like, for example a work profile and a personal profile.
- **Each one gets a name** the first time it runs, such as **Jade Otter**. It's shown at the top of the popup.
  Click the pencil to rename it, e.g. "Work" or "Personal".
- **When more than one is connected, the agent asks you which one to use** before it opens any tab. It never
  picks for you.
- **Answer with the name** (*"use Work"*). The agent calls `select_browser` with it. Every tab of that session
  then opens in that Chrome. Case doesn't matter, and a unique part of the name is enough.
- If two Chromes ever have the same name, the hub adds a short id to one of them so they stay apart.

## When the agent needs you

![The agent's tab asking for a login: red "needs you" chip, flashing tab title, and a banner with a Done button](docs/images/needs-you.webp)

- **In the browser** (a login, a CAPTCHA, a 2FA code, a payment, a choice), the agent calls `wait_for_user` with
  a short message, and:
  - its tab-group chip blinks red and yellow and reads **🟠 Claude needs you** (with your agent's name);
  - the tab's title flashes, and the toolbar icon shows a red **!**;
  - the page shows a banner with the agent's message and a **Done, hand back to Claude** button;
  - a desktop notification says the same, with **Done** and **Show the tab** buttons.
- Go to the tab when it suits you, do the step, press **Done**, and go back to your own work. The agent carries
  on from there. The banner stays through reloads and redirects, and only a real click counts.
- **In the agent itself** (with the hooks): a desktop notification when a session that used this Chrome finishes
  its turn (*"Gemini finished: your turn"*, with the start of its reply) or asks for permission. It clears itself
  when the session starts working again.
- If you don't answer within the wait time (10 minutes by default, at most 30), the agent asks you in chat instead.
- **Nothing is left behind.** If the agent stops waiting (time ran out, or its session closed or crashed), the
  chip, title and banner go back to normal. If you still press **Done** on an old banner, it says *Not sent to
  Claude*, so you know to tell it in chat.
- **No notifications on a Mac?** Allow them in **System Settings → Notifications** for both *Google Chrome*
  entries (one of them is Chrome's helper for alerts), and check that no Focus mode is hiding them.

## What you see while it works

<img src="docs/images/popup.webp" width="300" align="right" alt="The extension popup: connected, agent sessions, pause switch and activity log">

- **A named orange tab group** in the window you're using, opened in the background:
  - the agent's name, then the task name it gives, e.g. **Claude · Flight search**;
  - otherwise the site it is on, e.g. **Codex · wikipedia.org**;
  - otherwise the project folder;
  - two sessions with the same name get "… 2".
  - **One group per agent session**, with all of that session's tabs inside it. If the agent restarts the
    server mid-session, it goes back to the same group and keeps using the Chrome you picked (saved in the
    git-ignored `server/.browser-choice.json` for a week).
- **A live status in front of each group's name**:
  - **◐** spinning while the agent is working;
  - **💤** when it has finished and is waiting for you (or is idle);
  - **🔔** when it is asking you for permission;
  - **⏸** when you stopped that session from the popup;
  - **🟠 … needs you** when it is waiting for you to press **Done**.
- **An orange glow** around the page while the agent works in that tab, **an orange pointer** that glides to each
  click, and **a label** saying what it is doing, e.g. *Clicks "Search flights"*. None of this blocks clicks or
  shows up in the agent's screenshots, and it fades out 5 s after the last action.
- **The popup** (toolbar icon) shows:
  - **each agent session using this Chrome**, those that need you first: the agent and task, what it is doing
    now, **Show** (jumps to its tabs) and **Stop** (refuses every browser action from that session until you
    press **Resume**);
  - this Chrome's name (click the pencil to rename it) and the connection;
  - a switch that **pauses every action** at once;
  - **Recent activity**: what the agent did, on which site, for which task, how long ago;
  - the ⚙️ gear, which opens **every setting right inside the popup**.

<br clear="right">

## Settings

<img src="docs/images/popup-settings.webp" width="300" align="right" alt="Settings inside the popup: six everyday settings, the auto-save status, and Advanced folded away">

- **Click the ⚙️ gear in the popup.** The six settings you are likely to change come first:
  - this Chrome's name;
  - the largest upload (default 10 MB);
  - when the agent gets a screenshot: after every action, only on errors, or never;
  - how long the agent waits for your **Done**;
  - the tab group colour;
  - blocked sites.
- **Everything else is under Advanced**, grouped (Connection, Uploads, Screenshots & speed, Alerts, Look). Hover
  the ⓘ next to any setting for what it does. One button resets everything to the defaults.
- **Changes save themselves** (*Saving…*, then *Saved*) and apply to the agent's next action. The ↗ button opens
  the same list as a full page.

<br clear="right">

<details>
<summary>What is under Advanced</summary>

- **Connection**: pause everything, port.
- **Uploads**: only allow uploads from certain folders; switch each file rule on or off (hidden files and
  folders, key and certificate files, `~/Library`, hard-linked files).
- **Screenshots & speed**: the size of automatic screenshots, and how long to wait for a page to settle.
- **Alerts**: desktop notifications (when the agent needs you in the browser, finishes its turn, or asks for
  permission), the longest wait the agent may ask for, and whether the chip blinks, the title flashes and the icon
  shows a **!**.
- **Look**: the group label (blank means the agent's name), the status on the group and when it turns idle, the
  glow, pointer and label, how fast the pointer glides, when the cues fade, and whether empty tabs close when a
  session ends.

</details>

- The server enforces the upload rules, screenshots and wait times, so the extension sends it these settings
  whenever they change. `BRIDGE_AUTO_SCREENSHOT` and `BRIDGE_AUTO_SCREENSHOT_SCALE`, if set in the server's
  environment, override the two screenshot settings.
- Password field values are always hidden from the agent; that one is not a setting.

## Tools

| Tool | What it does |
|---|---|
| `wait_for_user` | Signal the tab (blinking chip, flashing title, banner with **Done**) and wait for the user to take a step |
| `tabs_context`, `tabs_create`, `tabs_close` | List, open and close tabs in the session's own group (optional `name` for the group) |
| `navigate` | Open a URL, or go back / forward; waits for the page to load |
| `computer` | `left_click`, `right_click`, `double_click`, `triple_click`, `type`, `key`, `scroll`, `scroll_to`, `left_click_drag`, `hover`, `screenshot`, `zoom`, `wait` |
| `read_page`, `find`, `get_page_text` | Accessibility tree with element refs, find elements by description, plain page text. All three look inside iframes (same- and cross-origin; refs look like `ref_12_f34`) and shadow DOM, open or closed |
| `wait_for` | Wait until text, a visible element or a URL appears (or, with `gone`, disappears), in any frame, instead of polling with screenshots |
| `extract` | A table, list or set of cards as JSON or CSV rows (multi-row table headers are joined) |
| `downloads` | Files downloaded during the session, with their paths on disk (can wait for downloads in progress) |
| `save_pdf` | Save the page as a PDF under `pdfs/` |
| `emulate` | Phone or tablet screen (iPhone, Android, iPad, or any size), dark or light mode, a GPS location, a slow or offline network; `reset` undoes it |
| `form_input` | Set a field, select or checkbox by ref (works with React forms) |
| `file_upload`, `upload_image` | Attach a local file to a file input, or drop an image/screenshot onto the page |
| `javascript_tool` | Run JavaScript in the page (top-level `await` works) |
| `read_console_messages`, `read_network_requests` | Console output and network requests since the tab was attached (secret-looking URL params redacted) |
| `gif_creator` | Record the session's actions and export a GIF with click circles |
| `browser_batch` | Run several steps in one call |
| `list_connected_browsers`, `select_browser` | The connected Chromes by name, and choosing one by the name the user gives |
| `resize_window` | Resize the window that holds the tab |

- Screenshots saved with `save_to_disk` go to `screenshots/`, GIFs to `recordings/` and PDFs to `pdfs/`
  (all git-ignored).
- **Refs survive re-renders.** On sites that replace their elements (React and similar), a ref whose element is
  gone is found again by its role and name, as long as exactly one element matches.

## Safety

Claude in Chrome has Anthropic's prompt-injection classifiers. Chrome Bridge doesn't, so it relies on hard rules,
the same for every agent:

- **Tab isolation**: each session acts only inside its own tab group. Your tabs and other sessions' tabs are
  refused.
- **Pause switch**: one click in the popup makes every call fail until you turn it back on. **Stop** in the
  session list does the same for one session.
- **Blocked sites**: domains you list (and their subdomains) can't be opened or acted on. `chrome://`, extension
  and `javascript:` URLs are always refused.
- **Activity log**: every action is listed in the popup with the agent's own one-line summary.
- **Uploads**: absolute paths only, up to a size you choose (10 MB by default). By default, hidden paths
  (`.env`, `.ssh`, …), key and certificate files, `~/Library` and hard-linked files are refused. Each rule can
  be switched off, and uploads can be limited to chosen folders (Advanced → Uploads). The agent is told never
  to copy a refused file elsewhere to get around a rule.
- **Passwords**: `read_page` never shows password values. `javascript_tool` can still read the page, so keep
  your agent's approval prompt on for that tool on sensitive sites.
- **Connection**:
  - the hub listens on `127.0.0.1` only;
  - it accepts the extension only from its fixed ID (`dmehgchfmkfakmcdiadkakfifmmjojjc`, set by the `key` in
    `manifest.json`);
  - it accepts other agent sessions, and the hooks, only with a local token file (`server/.bridge-token`,
    created automatically and git-ignored);
  - web pages and other extensions are refused.
- **JS dialogs** are closed automatically so they can't freeze a session (alerts get OK; confirms and prompts
  are cancelled).
- **The agent is told to ask you** before purchases, sending messages, entering personal data or passwords.
  Logins and CAPTCHAs are handed to you with `wait_for_user`.

## Test

```bash
cd server && npm test             # 73 end-to-end checks in Playwright's Chromium, with timings per tool
npm run smoke                     # a short live run against your own Chrome (opens and closes one tab)
npm run readme-images             # rebuilds the images in docs/images/ (WebP, ~40 KB each)
```

- The e2e test loads the real extension, starts several MCP servers (a hub and clients) and drives a local test
  page through every tool.
- It also checks the safety rules, the group naming, the status on the chip, that a restarted server returns to
  its own group, that the agent never switches the user's tab, the `wait_for_user` → Done round trip (also across
  a page reload, after the agent stopped waiting, and when a session is killed mid-wait), choosing between two
  Chromes by name, iframes and closed shadow DOM, a ref surviving a re-render, every tool, the hooks' status and
  notifications, **a Cursor session with its own name on the chip and Cursor-style hook input**, Stop and Resume
  from the popup, the settings, and the hub hand-overs.
- It uses its own port, so it never touches a Chrome Bridge you have running.

## Results

**Tests:** 73 of 73 end-to-end checks pass (2026-12-08). Used day to day with Claude Code. The Cursor, Codex and
Gemini CLI setups and hooks follow each agent's documentation as of December 2026; the e2e test covers a Cursor
session and Cursor's hook input.

**Speed** (median time per call, including the screenshot that comes back after each action; local test page,
background tab):

| Action | v0.3 | Now | |
|---|---|---|---|
| Click | 663 ms | 165 ms | 4.0× faster |
| Hover | 676 ms | 167 ms | 4.0× faster |
| Scroll | 1050 ms | 304 ms | 3.5× faster |
| Fill a form field | 355 ms | 45 ms | 7.9× faster |
| Several steps in one `browser_batch` | 668 ms | 160 ms | 4.2× faster |
| Type text | 180 ms | 155 ms | |
| Press a key | 172 ms | 139 ms | |
| Open a page (`navigate`) | 68 ms | 62 ms | |
| Screenshot | 38 ms | 41 ms | |
| Read the page / find / page text | 1–5 ms | 1–3 ms | |

- Most of the gain came from waiting for the page to settle instead of fixed pauses, and from not animating
  the pointer in a tab nobody is watching.
- On real sites, a page load adds the site's own load time (a Wikipedia search and article load took about 2 s).

## Compared with Claude in Chrome

Based on Anthropic's public documentation for Claude in Chrome (see [replica/recon.md](replica/recon.md)) and
the feature-by-feature list in [replica/features.csv](replica/features.csv).

| | Claude in Chrome | Chrome Bridge |
|---|---|---|
| **Setup** | | |
| Agents | Claude (Claude Code, Claude apps) | Any MCP agent: Claude Code, Cursor, Codex, Gemini CLI, Qoder, ... |
| Account | Signs in with your claude.ai account | None: local only, nothing to log into |
| How the agent connects | Native messaging and Anthropic's bridge | Local MCP server over `ws://127.0.0.1` |
| Several sessions at once | Yes | Yes, from different agents too (first session is the hub) |
| Several browsers, pick one | Yes | Yes: each Chrome has a name you can change, and the agent asks which one |
| Driving a browser on another computer | Yes | No (local only) |
| **Tools** | | |
| Tabs, navigate, click / type / keys / scroll / drag / hover | Yes | Yes, same tool names |
| Screenshots and zoom | Yes | Yes, plus an automatic screenshot after every action |
| Page tree with refs, page text, form filling | Yes | Yes |
| `find` elements by description | Yes, a second model picks them | Instant keyword matching; when it misses, it sends a screenshot and the agent doing the task picks the element itself (no second model, no API key) |
| JavaScript, console and network logs | Yes | Yes |
| File and image uploads | Yes | Yes: 10 MB by default; the limit, allowed folders and file rules are settings |
| GIF recording | Yes, with text labels and watermark | Yes, with click circles and a progress bar; no labels |
| Content inside iframes | Yes | Yes, same- and cross-origin, plus shadow DOM |
| Waiting, table extraction, downloads, PDF, device emulation | Partly | Yes |
| **Working alongside you** | | |
| One tab group per session | Yes | Yes, named after the agent and the task or site |
| Pointer, glow and action label on the page | Yes | Yes |
| Hands a step to you (login, CAPTCHA) | Yes | Yes: `wait_for_user` with a blinking chip, a Done button and a desktop notification |
| Notifies you when the agent finishes or asks for permission | No | Yes, with the hooks |
| **Safety** | | |
| Prompt-injection classifiers | Yes (Anthropic's models) | No: hard rules instead |
| Per-site approval (allow once / always) | Yes, in the extension | No: your agent's own approval prompts |
| Blocked sites | Yes, plus blocked categories | Yes, your own list |
| Pause everything, activity log, settings page | Yes | Yes |
| Hides passwords from the agent | Yes, also cards and one-time codes | Password fields only |

- **Choose Claude in Chrome** for Anthropic's prompt-injection protection, per-site approvals, or driving a
  browser on another machine.
- **Choose Chrome Bridge** to use any coding agent, run everything locally with no account, change the code
  yourself, and keep working in your own tabs while the agent works in the background.

## Known gaps

- `find` uses keyword and role matching, so it needs words that appear on the page. When it finds nothing it
  returns a screenshot, and the agent reads the page and decides where to click.
- Iframes are read up to four levels deep; frames smaller than 20 px (ads, trackers) are skipped.
- Without the hooks, 💤 is a guess from browser silence, so an agent thinking for longer than 30 s shows 💤.
- Agents other than Claude Code are told apart by agent and project folder, so two sessions of the same agent
  in the same folder share one tab group.
- No per-site "allow once / always" prompt inside the extension; your agent's approval prompts do that job.
- Local machine only. Driving a browser on another computer would need a relay.
- Chrome shows its own "started debugging this browser" bar while it controls a tab, and it can't be hidden.
  Clicking Cancel detaches; the next action re-attaches.

## Files

| Path | What it is |
|---|---|
| `extension/manifest.json` | MV3 manifest: debugger, tabs, tabGroups, scripting, storage, notifications, downloads |
| `extension/background.js` | Service worker: hub connection, tab groups and their status, notifications, CDP input, screenshots, page-settle wait, tools |
| `extension/content.js` | Injected into each frame: accessibility tree and refs (incl. shadow DOM), find, form_input, page text, extract, files, frame positions, overlay, the Done banner |
| `extension/popup.*` | Status, session list, pause switch, activity log, and every setting behind the gear |
| `extension/settings.js` | Every setting with its default and limits |
| `extension/settings-ui.js`, `autosave.js` | Draw the settings controls and the auto-save status, for both the popup and the full page |
| `extension/options.*` | The full-page settings |
| `extension/icons/agents/` | The agents' logos, shown next to their name on the page and in the popup |
| `commands/bridge.md` | The `/bridge <task>` command for Claude Code |
| `server/src/index.js` | MCP stdio entry point; works out the agent and the session id |
| `server/src/agent.js` | Agent names and how sessions of agents other than Claude Code are identified |
| `server/src/bridge.js` | Hub/client election, hand-over, WebSocket routing, the hooks' endpoint |
| `server/src/tools.js` | Tool schemas, auto screenshots, uploads, GIF recording, batching, PDFs |
| `server/src/hook.js`, `scripts/hooks.mjs` | The hook for Claude Code, Codex, Gemini CLI and Cursor, and its installer |
| `server/src/gif.js` | GIF encoder with click and drag overlays |
| `server/test/` | End-to-end test and live smoke test |
| `server/scripts/` | Builds the extension icons and the README images |
| `docs/images/` | README images |
| `replica/` | The clean-room research: recon map and feature-by-feature comparison |

Built clean-room from public documentation and the tool interface; no code from Claude in Chrome was used.

The agent logos in `extension/icons/agents/` come from [Simple Icons](https://simpleicons.org) (CC0) and, for
Qoder, from qoder.com. They are the trademarks of their owners and are used only to show which agent a session is.
