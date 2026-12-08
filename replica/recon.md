# Recon map: Claude in Chrome (Chrome desktop extension + Claude Code integration)

Scope: the core loop only. Claude Code drives the user's real, signed-in Chrome through browser tools
(tabs, navigation, mouse/keyboard, screenshots, page reading, forms, uploads, console/network, GIFs).
Out of slice: the side-panel chat, Cowork sessions, shortcuts, scheduled tasks, workflow recording.
For: Shayan's own use, as a self-hosted bridge he owns and can change (no claude.ai login, no cloud relay).
Date: 2026-12-08

Clean-room rules followed: public docs, the Chrome Web Store listing, and the tool definitions Claude Code
exposes to the model (the public interface). No extension bundle was opened, decompiled or copied, and no
network traffic was logged. A third-party gist that analyses the extension's source was deliberately not read.

## Sources

| # | source | URL | notes |
| --- | --- | --- | --- |
| 1 | Claude Code docs: Use Claude Code with Chrome | https://code.claude.com/docs/en/chrome | architecture (native messaging host, bridge), tab group lifecycle, uploads rules, troubleshooting |
| 2 | Help: Get started with Claude in Chrome | https://support.claude.com/en/articles/12012173 | Chrome permissions list and why each is needed, feature list |
| 3 | Help: Claude in Chrome permissions guide | https://support.claude.com/en/articles/12902446 | permission modes, per-site approval, protected and prohibited actions |
| 4 | Help: Use Claude in Chrome safely | https://support.claude.com/en/articles/12902428 | classifiers, blocked site categories, sensitive-input masking |
| 5 | Chrome Web Store listing | https://chromewebstore.google.com/detail/claude/fcoeoabgfenejglbffodgkkbkcdhcgfn | install surface |
| 6 | Observed tool definitions (MCP `claude-in-chrome`) | in-session, `/mcp` → View tools | exact tool names, parameters and behaviour notes |
| 7 | The user's own use | this machine, Browser 1 (macOS) | tab group, debugger banner, multi-browser picker |

## Core loop

Claude Code calls a browser tool → the extension performs it in a tab inside Claude's own tab group in the
user's real Chrome → the result (text, accessibility tree, screenshot) goes back to the model → next action.

## Architecture (as documented)

```
Claude Code ──MCP (claude-in-chrome)──▶ native messaging host / bridge.claudeusercontent.com relay
                                              │  (auth = same claude.ai account + org)
                                              ▼
                                   Chrome extension (MV3 service worker)
                                     chrome.debugger (CDP)  → input, screenshots, console, network, JS
                                     chrome.scripting       → read page text / DOM
                                     chrome.tabs/tabGroups  → one coloured tab group per session
```

Our clone (decided here, detailed in `../README.md`):

```
Claude Code ──stdio MCP──▶ chrome-bridge server (Node) ──ws://127.0.0.1:8765 + token──▶ extension (MV3)
            (2nd session) ─▶ server in client mode ───────┘ first server process is the hub
```

## Screens (UI surfaces)

| ID | screen | route / how to reach | purpose | key components | states seen |
| --- | --- | --- | --- | --- | --- |
| S01 | Toolbar popup / side panel | click extension icon | status, chat (original) | status line, chat | connected, not connected, signed out |
| S02 | Permission prompt | Claude Code dialog "Claude in Chrome wants to…" | approve action on a site | Allow once / allow site for session / Deny | pending, approved, denied |
| S03 | Extension settings: Permissions | popup → ⋯ → Extension settings | approved sites, revoke, history | site list, revoke button, history log | empty, filled |
| S04 | Claude tab group | created on first browser action | separates Claude's tabs from personal ones | coloured named tab group | empty tab, pages open, closed by user |
| S05 | Debugger infobar | any tab Claude controls | Chrome's own "is debugging this browser" bar | Chrome infobar + Cancel | shown, cancelled (detaches) |
| S06 | `/chrome` menu | in Claude Code | status, reconnect, enable by default, choose browser | menu | connected, not connected, not detected |
| S07 | Browser picker | when >1 browser connected | choose which Chrome to drive | option list + "confirm in every browser" | one, many |
| S08 | Connect / reconnect page | opens in Chrome after install or reconnect | link extension to Claude Code | page + button | first install, reconnect |

## Flows

```
F01 Claude opens a site and reads it
    S04 tabs_context(createIfEmpty) -> navigate -> read_page / get_page_text / screenshot
    happy path tool calls: 3
    edge: no tab yet ("No tab available"), page needs login or CAPTCHA (hand back to user), JS dialog blocks page

F02 Claude fills and submits a form
    read_page(filter=interactive) -> form_input / computer.left_click(ref) + type -> computer.key Enter -> screenshot
    happy path tool calls: 4-6
    edge: React-controlled inputs, sensitive field (asks user), submit is irreversible (asks user)

F03 Debug a local web app
    navigate localhost -> read_console_messages(pattern) -> read_network_requests(urlPattern) -> javascript_tool
    happy path tool calls: 3-4

F04 Upload a file
    find("file input") -> file_upload(paths, ref)     | screenshot -> upload_image(imageId, ref|coordinate)
    edge: >10 MB total, credential-looking file (.env, .pem, .key, .ssh) refused, hard-linked file refused

F05 Record a GIF
    gif_creator start -> screenshot -> actions... -> screenshot -> stop -> export
    edge: frames contain logged-in data, so review before sharing

F06 Choose a browser
    first browser call with >1 browser -> S07 picker -> select_browser / switch_browser
    edge: chosen browser disconnects

F07 Session ends
    /clear -> close the tab group;  exit or /resume -> close the group only if it holds empty tabs
```

## Components (tool surface: the real "UI" for the model)

| tool | parameters | notes |
| --- | --- | --- |
| tabs_context_mcp | createIfEmpty | lists tabs in this session's group; creates window + group when empty |
| tabs_create_mcp | — | new empty tab in the group |
| tabs_close_mcp | tabId | only tabs in the session's group |
| navigate | url ("back"/"forward"), tabId? | defaults to https://; standalone call may omit tabId |
| computer | action, tabId, coordinate, text, ref, region, scroll_direction/amount, start_coordinate, duration, modifiers, repeat, scale, save_to_disk, action_summary | 13 actions: left/right/double/triple click, type, key, screenshot, zoom, wait, scroll, scroll_to, left_click_drag, hover; page-zoom shortcuts rejected |
| read_page | tabId, filter (interactive/all), depth (15), ref_id, max_chars (50000) | accessibility tree with `ref_N` handles |
| find | tabId, query | natural-language element search, up to 20 refs |
| form_input | tabId, ref, value | checkbox bool, select by value/text |
| get_page_text | tabId | article-first plain text |
| javascript_tool | tabId, action=javascript_exec, text | REPL semantics, top-level await |
| read_console_messages | tabId, pattern, onlyErrors, limit, clear | current domain only |
| read_network_requests | tabId, urlPattern, limit, clear | auth values redacted; cleared on cross-domain navigation |
| resize_window | tabId, width, height | |
| file_upload | tabId, ref, paths | ≤10 MB per call |
| upload_image | tabId, imageId, ref or coordinate, filename | screenshot ids expire after a few minutes |
| gif_creator | tabId, action (start/stop/export/clear), download, filename, options | overlays: click circles, drag arrows, labels, progress bar, watermark |
| browser_batch | actions[{name,input}] | sequential, stops on first error |
| list_connected_browsers / select_browser / switch_browser | deviceId | multi-browser |

## Inferred data model

```
Browser      deviceId, name, osPlatform, connectedAt, isLocal
             evidence: list_connected_browsers output   confidence: high
Session      sessionId, browserId (selected), tabGroupId
             evidence: docs "tab group tied to your session"   confidence: high
TabGroup     groupId, windowId, title, colour, tabIds[]
             evidence: tabGroups permission, docs   confidence: high
ElementRef   ref ("ref_N"), tabId, element (live DOM handle), valid until navigation
             evidence: read_page / find / scroll_to tool docs   confidence: medium
Screenshot   imageId, tabId, data, width, height, takenAt (expires in minutes)
             evidence: upload_image docs   confidence: high
ConsoleEntry tabId, level, text, url, ts   (filtered to current domain)
NetworkEntry tabId, url (auth redacted), method, type, status, ts   (cleared on cross-domain nav)
GifRecording groupId, frames[{image, action}], state (recording|stopped)
SitePermission host, mode (ask|always|blocked), grantedAt   + PermissionHistory
             evidence: permissions guide   confidence: high
```

Relationships: Browser 1-n Session, Session 1-1 TabGroup, TabGroup 1-n Tab, Tab 1-n ElementRef /
ConsoleEntry / NetworkEntry, Session 0-1 GifRecording.

## Feature matrix

See `features.csv`. Must: 24, should: 9, could: 5, skip: 9.

## Out of scope (cannot or should not be cloned)

- Anthropic's safety classifiers (prompt-injection screening of content and actions). We replace them with
  hard rules: blocked sites, scheme blocks, upload path rules, tab-group isolation, kill switch, activity log,
  plus Claude Code's own permission prompts on our MCP tools.
- The claude.ai account link, organisation checks and the bridge.claudeusercontent.com cloud relay.
  Ours is local-only; a remote browser (e.g. the Linux Browser 2) would need a relay added later.
- Side-panel chat, Cowork sessions, shortcuts, scheduled tasks, workflow recording, 1Password integration,
  "built-in knowledge" of popular sites (that is the model, not the extension).
- Branding, icons and the name "Claude in Chrome".

## Size

UI surfaces 8 (ours needs 3: popup, tab group, debugger bar), flows 7, entities 9, tools 19.
Hard parts: (1) MV3 service worker staying alive (WebSocket keepalive + alarm reconnect),
(2) correct coordinates across devicePixelRatio and scrolling for screenshots and clicks,
(3) several Claude Code sessions sharing one extension (hub/client election on one port),
(4) a usable accessibility tree with stable refs, (5) keyboard shortcuts on macOS (CDP editing commands).
Size: M (a few focused days for parity on the core loop; we build v0.1 now).
