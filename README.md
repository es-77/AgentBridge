![Chrome Bridge: Claude Code drives your real Chrome, in a background tab, and asks you when it needs you](docs/images/banner.webp)

# Chrome Bridge

**Let Claude Code drive your real, signed-in Chrome.** It is your own version of Claude in Chrome: a Chrome
extension plus a small local MCP server.

- **Same tools as Claude in Chrome**: tabs, clicks, typing, screenshots, page reading, forms, uploads, console,
  network and GIF recordings.
- **Runs only on your machine.** There's no claude.ai login, no cloud relay and no account.
- **Works on its own.** Every action sends a screenshot back to Claude, which decides the next step.
- **Never takes over your screen.** Claude works in a background tab and never switches your tab or window, so
  you keep working. Switch to its tab yourself whenever you want to watch.
- **Calls you only when it needs you.** For a login, a CAPTCHA or a decision, Claude's tab-group chip blinks and
  the tab shows a **Done** button. Claude waits until you press it.
- **You can watch it.** An orange pointer moves to each click, and a label says what Claude is doing.
- **Each session keeps to its own tabs.** Every Claude session gets its own named tab group and can't touch
  your other tabs.

![Claude clicking "Search flights" in a demo page, with the orange tab group, glow, pointer and label](docs/images/in-action.webp)

## How it works

![Architecture: Claude Code sessions → chrome-bridge server (hub) → extension → your Chrome tab groups](docs/images/architecture.webp)

- **Claude Code** talks to the **chrome-bridge server** over MCP (stdio). Each Claude Code session starts its
  own copy of the server.
- **The first server becomes the hub.** It listens on `ws://127.0.0.1:8765` (your machine only). Servers
  started later connect through it. If the hub exits, another one takes over. A newer server that finds an
  older hub asks it to hand over (once it has no call running), so an update reaches every session without
  restarting the others.
- **The extension connects to the hub by itself** when Chrome starts. The hub trusts it because of its fixed
  extension ID, so there is nothing to log into.
- **The extension does the work in your tab:**
  - clicks, keys and screenshots through Chrome's debugger (CDP), so they behave like a real user;
  - page reading, finding elements and form filling through a script it injects into the page.

![The loop: Claude picks a step → the extension acts → waits for the page to settle → a screenshot comes back](docs/images/loop.webp)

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

## Several Chromes (profiles or browsers)

- You can run the extension in as many Chromes as you like, for example a work profile and a personal profile.
- **Each one gets a name** the first time it runs, such as **Jade Otter**. It's shown at the top of the popup.
  Click the pencil to rename it, e.g. "Work" or "Personal".
- **When more than one is connected, Claude asks you which one to use** before it opens any tab. It never picks
  for you.
- **Answer with the name** (*"use Work"*). Claude calls `select_browser` with it. Every tab of that session then
  opens in that Chrome. Case doesn't matter, and a unique part of the name is enough.
- If two Chromes ever have the same name, the hub adds a short id to one of them so they stay apart.
- The popup shows how many Claude sessions are using **this** Chrome, and how many are connected in all.

## When Claude needs you

![Claude's tab asking for a login: red "Claude needs you" chip, flashing tab title, and a banner with a Done button](docs/images/needs-you.webp)

- Claude never pulls you to its tab. When it reaches something only you can do (a login, a CAPTCHA, a 2FA code,
  a payment, a choice), it calls `wait_for_user` with a short message.
- **Its tab-group chip blinks red and yellow** and reads **🟠 Claude needs you**, so you spot it from whatever tab
  you're in.
- **The tab's title flashes** "🟠 Claude needs you", and the toolbar icon shows a red **!**.
- **The page shows a banner** with Claude's message, e.g. *"Log in to your account, then press Done"*, and a
  **Done, hand back to Claude** button.
- Go to the tab when it suits you, do the step, press **Done**, and go back to your own work. Claude carries on
  from there.
- The banner stays through page reloads and redirects (a login usually redirects). Only a real click counts, so
  the page itself can't press Done.
- **A desktop notification** says the same, with **Done, hand back to Claude** and **Show the tab** buttons, so
  you see it from any app (Advanced → Alerts to turn it off).
- **With the hooks installed, two more notifications**, for sessions that used this Chrome: *Claude finished: your
  turn* (with the start of its reply) when a turn ends, and *Claude is asking for permission* when Claude Code
  waits for you to allow a tool. Each clears itself once the session is working again. On macOS, Chrome's
  notifications must be allowed in System Settings → Notifications (both *Google Chrome* entries), and a Focus
  mode hides them.
- If you don't answer within the wait time (10 minutes by default, at most 30), Claude asks you in chat instead.
- **Nothing is left behind.** If Claude stops waiting (time ran out, or its session closed or crashed), the chip,
  title and banner go back to normal. If you still press **Done** on an old banner, it says *Not sent to Claude*,
  so you know to tell Claude in chat.

## What you see while it works

<img src="docs/images/popup.webp" width="300" align="right" alt="The extension popup: connected, 2 Claude sessions, pause switch and activity log">

- **A named orange tab group** in the window you're using, opened in the background:
  - the task name Claude gives, e.g. **Claude · Flight search**;
  - otherwise the site it is on, e.g. **Claude · wikipedia.org**;
  - otherwise the project folder (override with `BRIDGE_SESSION_NAME`);
  - two sessions with the same name get "… 2".
  - **One group per Claude session**, with all of that session's tabs inside it. If Claude Code restarts the
    bridge server mid-session, Claude goes back to the same group (the id comes from `CLAUDE_CODE_SESSION_ID`)
    and keeps using the Chrome you picked (saved in the git-ignored `server/.browser-choice.json` for a week).
    The group survives reloading the extension too, until Chrome quits.
- **A live status in front of each group's name**:
  - **◐** spinning while Claude is working;
  - **💤** when it is idle;
  - **🔔** when Claude Code is asking you something (a permission prompt);
  - **⏸** when you stopped that session from the popup;
  - **🟠 Claude needs you** when it is waiting for you to press **Done**.
  - **Exact with the Claude Code hooks** (`cd server && npm run hooks -- install`; `uninstall` removes them):
    they report when a turn starts and ends. Without them it is a guess: 💤 after 30 s with no browser action
    (Advanced → Look).
- **An orange glow** around the page while Claude is working in that tab.
- **An orange pointer** that glides to each click, with a ripple.
- **A label** at the bottom saying what Claude is doing, e.g. *Clicks "Search flights"*.
- **None of this gets in the way**: it never blocks clicks, never shows up in Claude's screenshots, and fades
  out 5 s after the last action.
- **The popup** (toolbar icon) shows:
  - **each Claude session using this Chrome**, with what it is doing now, a **Show** button (jumps to its tabs)
    and **Stop** (refuses every browser action from that session until you press **Resume**);
  - this Chrome's name (click the pencil to rename it);
  - the connection, and how many Claude sessions are using this Chrome;
  - a switch that **pauses every action** at once;
  - **Recent activity**: what Claude did, on which site, for which task, how long ago;
  - the ⚙️ gear, which opens **every setting right inside the popup** (see Settings).

<br clear="right">

## Settings

<img src="docs/images/popup-settings.webp" width="300" align="right" alt="Settings inside the popup: six everyday settings, the auto-save status, and Advanced folded away">

- **Click the ⚙️ gear in the popup.** The settings open right there, as one short list of the six you are likely
  to change:
  - this Chrome's name (the pencil next to the name jumps straight here);
  - the largest upload (default 10 MB);
  - when Claude gets a screenshot: after every action, only on errors, or never;
  - how long Claude waits for your **Done**;
  - the tab group colour;
  - blocked sites.
- **Everything else is folded under Advanced**, grouped (Connection, Uploads, Screenshots & speed, Alerts, Look).
  Hover the ⓘ next to any setting for what it does. One button at the bottom resets everything to the defaults.
- **Changes save themselves.** The status next to the title says *Saving…*, then *Saved*. Anything you typed is
  saved even if you close the popup straight away, and it applies to Claude's next action.
- **Want more room?** The ↗ button opens the same list as a full page (also under right-click the toolbar
  icon → **Options**).

<br clear="right">

<details>
<summary>What is under Advanced</summary>

- **Connection**: pause everything, port.
- **Uploads**: only allow uploads from certain folders; switch each file rule on or off (hidden files and
  folders, key and certificate files, `~/Library`, hard-linked files).
- **Screenshots & speed**: the size of automatic screenshots, and how long to wait for a page to settle after an
  action and after a page load.
- **Alerts**: the longest wait Claude may ask for, and whether the chip blinks, the title flashes and the icon
  shows a **!**.
- **Look**: the group label ("Claude"), the working/idle status on the group and when it turns idle, the glow, pointer and label, how fast the pointer glides, when the cues
  fade, and whether empty tabs close when a session ends.

</details>

- The server enforces the upload rules, screenshots and wait times, so the extension sends it these settings
  whenever they change. `BRIDGE_AUTO_SCREENSHOT` and `BRIDGE_AUTO_SCREENSHOT_SCALE`, if set when adding the
  server, override the two screenshot settings.
- Password field values are always hidden from Claude; that one is not a setting.

## Tools

| Tool | What it does |
|---|---|
| `wait_for_user` | Signal the tab (blinking chip, flashing title, banner with **Done**) and wait for the user to take a step |
| `tabs_context`, `tabs_create`, `tabs_close` | List, open and close tabs in the session's own group (optional `name` for the group) |
| `navigate` | Open a URL, or go back / forward; waits for the page to load |
| `computer` | `left_click`, `right_click`, `double_click`, `triple_click`, `type`, `key`, `scroll`, `scroll_to`, `left_click_drag`, `hover`, `screenshot`, `zoom`, `wait` |
| `read_page`, `find`, `get_page_text` | Accessibility tree with element refs, find elements by description, plain page text. All three look inside iframes (same- and cross-origin; refs look like `ref_12_f34`) and shadow DOM, open or closed |
| `wait_for` | Wait until text, a visible element or a URL appears (or, with `gone`, disappears), in any frame, instead of polling with screenshots |
| `extract` | A table, list or set of cards as JSON or CSV rows |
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
- Automatic screenshots are set in the settings (**Send Claude a screenshot**).

## Safety

The official extension has Anthropic's prompt-injection classifiers. This one doesn't, so it relies on hard
rules:

- **Tab isolation**: each session acts only inside its own tab group. Your tabs and other sessions' tabs are
  refused.
- **Pause switch**: one click in the popup makes every call fail until you turn it back on.
- **Blocked sites**: domains you list in the popup or the settings page (and their subdomains) can't be opened or acted on.
  `chrome://`, extension and `javascript:` URLs are always refused.
- **Activity log**: every action is listed in the popup with Claude's own one-line summary.
- **Uploads**: absolute paths only, up to a size you choose (10 MB by default). By default, hidden paths
  (`.env`, `.ssh`, …), key and certificate files, `~/Library` and hard-linked files are refused. Each rule can
  be switched off, and uploads can be limited to chosen folders, in the settings (Advanced → Uploads). Claude is told never
  to copy a refused file elsewhere to get around a rule.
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
- **Claude still asks you** before purchases, sending messages, entering personal data or passwords. Logins and
  CAPTCHAs are handed to you with `wait_for_user`; Claude never types your password.

## Test

```bash
cd server && npm test             # 72 end-to-end checks in Playwright's Chromium, with timings per tool
npm run smoke                     # a short live run against your own Chrome (opens and closes one tab)
npm run readme-images             # rebuilds the images in docs/images/ (WebP, ~40 KB each)
```

- The e2e test loads the real extension, starts two MCP servers (a hub and a client) and drives a local test
  page through every tool.
- It also checks the safety rules, the group naming, the working/idle status on the chip, that a restarted server returns to its own group, that Claude never switches the user's tab, the
  `wait_for_user` → Done round trip (also across a page reload, after Claude stopped waiting, and when a session is killed mid-wait), choosing between two Chromes by name, iframes (same- and cross-origin) and closed shadow DOM, a ref surviving a re-render, every new tool (`wait_for`, `extract`, `downloads`, `save_pdf`, `emulate`), the hooks' exact status and their your-turn / permission notifications, Stop and Resume from the popup, the desktop notification's Done button, the settings page, the settings inside the popup and each upload and screenshot setting, the hand-over to a new hub when the first session exits, and a newer server taking the hub over from an older one.
- It uses its own port, so it never touches a Chrome Bridge you have running.

## Results

**Tests:** 72 of 72 end-to-end checks pass (2026-12-08). The test drives a local page in Playwright's Chromium
through every tool, from two Claude sessions at once.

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
- These timings are for Chrome Bridge only; Claude in Chrome was not measured on the same pages.

## Compared with Claude in Chrome

Based on Anthropic's public documentation for Claude in Chrome (see [replica/recon.md](replica/recon.md)) and
the feature-by-feature list in [replica/features.csv](replica/features.csv).

| | Claude in Chrome | Chrome Bridge |
|---|---|---|
| **Setup** | | |
| Account | Signs in with your claude.ai account | None: local only, nothing to log into |
| How Claude Code connects | Native messaging and Anthropic's bridge | Local MCP server over `ws://127.0.0.1` |
| Works with several Claude Code sessions at once | Yes | Yes (first session is the hub) |
| Several browsers, pick one | Yes | Yes: each Chrome has a name you can change, and Claude asks which one |
| Driving a browser on another computer | Yes | No (local only) |
| **Tools** | | |
| Tabs, navigate, click / type / keys / scroll / drag / hover | Yes | Yes, same tool names |
| Screenshots and zoom | Yes | Yes, plus an automatic screenshot after every action |
| Page tree with refs, page text, form filling | Yes | Yes |
| `find` elements by description | Yes, a second model picks them | Instant keyword matching; when it misses, it sends a screenshot and the Claude session doing the task picks the element itself (no second model, no API key) |
| JavaScript, console and network logs | Yes | Yes |
| File and image uploads | Yes | Yes: 10 MB by default; the limit, allowed folders and file rules are settings |
| GIF recording | Yes, with text labels and watermark | Yes, with click circles and a progress bar; no labels |
| Batching several steps | Yes | Yes |
| Content inside iframes | Yes | Yes, same- and cross-origin, plus shadow DOM |
| Downloads tool | Yes | No |
| **Working alongside you** | | |
| One tab group per session | Yes | Yes, named after the task or site |
| Pointer, glow and action label on the page | Yes | Yes |
| Hands a step to you (login, CAPTCHA) | Yes | Yes: `wait_for_user` with a blinking chip and a Done button |
| **Safety** | | |
| Prompt-injection classifiers | Yes (Anthropic's models) | No: hard rules instead |
| Per-site approval (allow once / always) | Yes, in the extension | No: Claude Code's own permission prompts |
| Blocked sites | Yes, plus blocked categories | Yes, your own list |
| Pause everything | Yes | Yes, one switch in the popup |
| Activity log | Yes | Yes |
| Settings page | Yes | Yes: uploads, screenshots, speed, waits, tab group look, blocked sites |
| Hides passwords from Claude | Yes, also cards and one-time codes | Password fields only |
| **Not included** | | |
| Side-panel chat, shortcuts, scheduled tasks, workflow recording, 1Password | Yes | No: use Claude Code itself (`/loop`, `/schedule`) |

- **Choose Claude in Chrome** for Anthropic's prompt-injection protection, per-site approvals, or
  driving a browser on another machine.
- **Choose Chrome Bridge** to run everything locally with no account, change the code yourself, and keep
  working in your own tabs while Claude works in the background.

## Known gaps

- `find` uses keyword and role matching, so it needs words that appear on the page. When it finds nothing it
  returns a screenshot, and the Claude session you are already running reads the page and decides where to click.
- Iframes are read up to four levels deep; frames smaller than 20 px (ads, trackers) are skipped.
- Without the hooks, 💤 is a guess from browser silence, so Claude thinking for longer than 30 s shows 💤.
- No per-site "allow once / always" prompt inside the extension; Claude Code's permission prompts do that job.
- Local machine only. Driving a browser on another computer would need a relay.
- Chrome shows its own "started debugging this browser" bar while it controls a tab, and it can't be hidden.
  Clicking Cancel detaches; the next action re-attaches.

## Files

| Path | What it is |
|---|---|
| `extension/manifest.json` | MV3 manifest: debugger, tabs, tabGroups, scripting, storage, alarms |
| `extension/background.js` | Service worker: hub connection, tab groups, CDP input, screenshots, page-settle wait, tools |
| `extension/content.js` | Injected into each frame: accessibility tree and refs (incl. shadow DOM), find, form_input, page text, extract, files, frame positions, overlay |
| `extension/popup.*` | Status, pause switch, activity log, and every setting behind the gear |
| `extension/settings.js` | Every setting with its default and limits |
| `extension/settings-ui.js`, `autosave.js` | Draw the settings controls and the auto-save status, for both the popup and the full page |
| `extension/options.*` | The full-page settings |
| `commands/bridge.md` | The `/bridge <task>` command for Claude Code |
| `server/src/index.js` | MCP stdio entry point |
| `server/src/bridge.js` | Hub/client election and WebSocket routing |
| `server/src/tools.js` | Tool schemas, auto screenshots, uploads, GIF recording, batching, PDFs |
| `server/src/hook.js`, `scripts/hooks.mjs` | The Claude Code hook that reports working / idle / asking, and its installer |
| `server/src/gif.js` | GIF encoder with click and drag overlays |
| `server/test/` | End-to-end test and live smoke test |
| `server/scripts/` | Builds the extension icons and the README images |
| `docs/images/` | README images |
| `replica/` | The clean-room research: recon map and feature-by-feature comparison |

Built clean-room from public documentation and the tool interface; no code from Claude in Chrome was used.
