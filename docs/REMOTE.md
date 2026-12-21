# Remote access: your agents from your phone

[← Back to the README](../README.md)

Follow your Claude Code sessions from any phone browser and send them messages. These are the sessions you
already have open, in VS Code or a terminal; you don't start new ones. No Claude or other account is needed on
the phone, and there's no command to run: switch it on in the AgentBridge popup. It works in the phone's
browser; add it to the Home Screen and it becomes an app that sends you notifications. Your computer can run
macOS, Windows or Linux.

![Switch on Remote access in the popup and scan the QR, see every open session, read the reply and answer it](images/remote.webp)

| The popup | Pair | Sessions | Chat |
|---|---|---|---|
| <img src="images/remote-popup.webp" width="190" alt="The popup's Remote access card: the switch, a phone asking to pair with its code, the link and its QR"> | <img src="images/remote-pair.webp" width="190" alt="Pairing: a 4-digit code to match on the computer"> | <img src="images/remote-list.webp" width="190" alt="Session list with status: waiting for you, working, idle"> | <img src="images/remote-chat.webp" width="190" alt="Chat: your prompt and Claude's reply with a list and code"> |
| The switch, the link and its QR, and a phone asking to pair | A 4-digit code you match on the computer | Every open session, with its status | Your prompts and Claude's replies, with formatting |

## Set it up (once)

`./setup.sh` at the repo root already did this. By hand:

1. **The hooks:** `cd server && npm run hooks -- install`. They are how the phone sees a session and how your
   messages reach it. The Stop hook gets a 4-hour time limit, because it may wait for your phone. Sessions that
   are already open pick the new limit up without a restart (checked with Claude Code 2.1.334). The new
   PostToolUse hook, for messages sent while Claude works, reaches sessions started after it was installed.
2. **Optional, [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)**
   (`brew install cloudflared` on a Mac, `winget install --id Cloudflare.cloudflared` on Windows, Cloudflare's
   package for your distribution on Linux). It makes the free `https://….trycloudflare.com` address the phone
   talks to. No Cloudflare account is needed. Without cloudflared, AgentBridge falls back to
   [localhost.run](https://localhost.run) over `ssh`, which macOS, Windows 10/11 and most Linux systems already
   have (also free, no account).

## Use it

1. Open the AgentBridge popup and switch on **Remote access**. Any open agent session's AgentBridge server
   starts the remote service; nothing to run by hand.
2. Press **QR** or **Copy link** and open the link on your phone. It opens the phone app at
   `es-77.github.io/AgentBridge/app/`, and the link tells it where your computer is. (The site's root is the
   project's landing page; old links to it still open the app.)
3. The first time, the phone shows a 4-digit code. Check that the popup shows the same code, then press
   **Allow**. After that the phone reconnects by itself.

On the phone, every Claude Code session shows up once it has run a turn: its title (the same one as its tab in
VS Code, so you can tell which is which), its status and its last reply. If it works in a Chrome tab group,
the group's name shows underneath. Open one to read the conversation and send a message. Claude's replies show with their formatting (bold,
lists, code, tables, links); the phone page builds them as plain page elements, so a reply can never add script
to it.

### Notifications and the phone app

The phone page is a small web app. Add it to the Home Screen to get notifications:

- **iPhone (iOS 16.4 or later):** open the link in Safari, then Share → **Add to Home Screen**. Open the app from
  the Home Screen and press **Turn on** under Notifications. Apple sends notifications only to Home Screen apps.
- **Android:** Chrome offers **Install app**, or press **Turn on** right in the browser.

You get a notification when a session needs your OK (a permission prompt) and when Claude replies to a message
you sent from the phone; a background run that stops with an error tells you too. **Also when any session
finishes** adds every finished turn. A phone that has the app open on screen gets none, since it already shows it.

Notifications go from your computer straight to the phone's own push service (Apple, Google, Mozilla or
Microsoft), signed with a key made on your computer and encrypted for that phone. No server of ours is involved.

**A new address finds the app by itself.** When the computer gets a new tunnel address (after a restart, say), it
sends the new address inside a notification, and the app connects to it with no new link and no new pairing. That
needs notifications on. Otherwise, take the new link from the popup.

### How a message reaches a session

Nothing outside VS Code or a terminal can type into a session. What Claude Code does allow is hooks: the Stop
hook runs each time the session finishes a turn, and the PostToolUse hook after each tool Claude uses. Nothing
ever waits for the phone, so the computer is never blocked: a finished session is free to type into, as usual.
While remote access is on:

- **A session that is working** gets your message after its next tool call, the way a message typed in VS Code
  mid-task does, and takes it into account right away. If it uses no more tools, the message goes in the moment
  it finishes.
- **A session that is idle** is woken right away. This includes one that finished a moment ago, one that
  finished before remote access was on, and one that has been idle for hours. This covers a session that finished before remote access
  was on, one where Esc or *Hand back* ended the wait, and one that waited 4 hours.
  - AgentBridge runs `claude -p --resume <its session id>` in the session's folder. That is the same
    conversation, with the same id and full context, continued in the background, and Claude's reply shows on
    the phone.
  - It runs in the same permission mode as the session on the computer: a session in auto mode stays in auto mode,
    so a task from the phone isn't stopped at every step. (Bypass permissions is the one exception: a run from the
    phone falls back to asking.)
  - Whatever that mode still asks about comes to the phone, with **Allow** and **Deny**.
  - The open VS Code panel or terminal doesn't show these turns until you reopen the session there with
    `/resume`. If you type in the old panel without reopening it, it carries on from before the phone turns.
- **If a woken session is also typed into on the computer** at the same moment, two runs work on the same
  conversation. Use one place at a time.
- **Optional, `BRIDGE_REMOTE_HOLD=on`:** a session you have open on the phone waits for you when it finishes a
  turn (*Waiting for you*), so your message goes into the open VS Code session itself and shows there live. The
  cost is that VS Code shows Claude as busy and queues what you type until you press Esc, or go back to the list
  on the phone. **Hand back** on the phone ends the wait, and the wait survives a restart of the remote service.

### Limits

- With `BRIDGE_REMOTE_HOLD=on`: Claude Code stops honouring a Stop hook after it has kept the session going 8
  times in a row without a tool call in between (raise it with `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`).
- Permission prompts of a session open on the computer are answered there; the phone shows that it is asking.
  Only a session the phone woke asks on the phone.
- Waking needs the `claude` command (on PATH, in `~/.local/bin` or Homebrew; or set `BRIDGE_CLAUDE`). Turn waking
  off with `BRIDGE_REMOTE_WAKE=off`.
- With `BRIDGE_REMOTE_HOLD=on`, the wait lasts up to 4 hours per turn, and only interactive sessions wait.
- Claude Code only. Codex, Cursor and Gemini CLI aren't connected to the phone yet.

## Optional: a live terminal with `bridge run`

For an agent you want to watch keystroke by keystroke (any agent, not only Claude Code), start it inside Chrome
Bridge's own terminal:

```bash
cd server && npm link            # once; or: alias bridge="node /absolute/path/to/AgentBridge/server/src/cli.js"
bridge run claude                # or codex, gemini, any command with its arguments
```

<img src="images/remote-term.webp" width="220" alt="The live terminal on the phone, with quick keys" align="right">

It runs in your terminal exactly as before. On the phone it gets a **Terminal** tab with the real screen, quick keys
(Enter, Esc, 1 2 3 for menus, arrows, Tab, Ctrl-C), and messages typed straight into it at any time.

| Command | What it does |
|---|---|
| `bridge run <agent> [args]` | Start an agent with a live terminal on the phone |
| `bridge remote on` / `off` | The same as the popup switch; `on` prints the link and a QR code |
| `bridge remote status` / `link` | What is running; the link and QR again |
| `bridge remote approve [code]` / `deny [code]` | Answer a phone waiting to pair |
| `bridge remote devices` / `revoke <name>` | Approved phones; remove one |
| `bridge remote new-link` | A new secret: the old link stops working everywhere |
| `bridge remote stop` | Stop the remote service |

## Security

- **Off until you turn it on.** Nothing is reachable from outside until you switch it on. Switching it off closes
  every phone and releases every waiting session.
- **Two locks.** The link carries a long random secret, and every new phone must also be approved on the computer
  with a matching code. Approved phones get their own token; only its hash is stored.
- **One entry per phone.** On an iPhone the Home Screen app and a Safari tab keep separate storage, so each pairs on
  its own; the popup names them apart ("iPhone · Home Screen app", "iPhone · Safari"), marks the one that is
  connected, and shows 🔔 on the one with notifications. A phone that pairs again under the same name (the app added
  to the Home Screen again) replaces its old entry, as long as that one isn't connected.
- **Safari → Home Screen keeps the same phone.** Once a Safari tab is approved, its address carries that phone's id and
  token, so "Add to Home Screen" saves them and the Home Screen app starts as the same approved phone, with no second
  pairing. The app removes them from its own address on first start; they never leave the phone, and **Remove** in the
  popup cancels them. (A web page can't read a hardware id such as the serial number: browsers block it.)
- **Lockout.** 8 wrong links from one address lock it out for 15 minutes.
- **Only the phone side is exposed.** The tunnel reaches one port (8766) that serves the phone page and its
  WebSocket. The admin side (8767: approve, revoke, the hooks, the wrappers) answers only this computer's local
  token and the extension. It refuses anything that came through Cloudflare.
- **The secret stays out of logs.** It travels in the `#…` part of the link (`#h=<address>&k=<secret>`), which
  browsers never send to any server, so neither GitHub nor the tunnel sees it in a request. The phone app keeps
  the secret on the phone.
- **The phone app is static files.** GitHub Pages serves the same page that is in `server/src/remote/web/`, built
  by `.github/workflows/pages.yml`. It holds no data; everything goes straight between the phone and your
  computer. The computer's socket accepts only its own tunnel page and that app's site.
- **Notifications** carry the session's title and the start of the reply (up to 180 characters), end-to-end
  encrypted for the phone, as Web Push requires. Only addresses at the known push services are accepted. The
  signing key is kept in `server/.remote.json`.
- **The tunnel** carries the page and its WebSocket over HTTPS, and Cloudflare or localhost.run end the HTTPS, as
  with any tunnel. Neither needs an account. The localhost.run connection never offers your own ssh keys.
- Transcripts are read only from Claude Code's own folder (`~/.claude/projects`). State is kept in
  `server/.remote.json` (mode 600, git-ignored), with the tunnel's address so it can be reused after a restart.
  Your own `~/.cloudflared` and `~/.ssh` are never read: the tunnel programs run with an empty temporary home.

Anyone holding an approved phone can instruct your agents, so remove phones you no longer use.

## Other limits

- **Getting an address can take a minute.** Cloudflare's free service is sometimes slow; AgentBridge waits up to
  90 s, retries, and after two failures switches to localhost.run. The popup says what it is doing.
- **The address can change.** AgentBridge reuses its Cloudflare address after a restart while Cloudflare still
  accepts it; otherwise you get a new one, and localhost.run's free addresses change now and then. With
  notifications on, the app gets the new address by itself. Otherwise take the new link from the popup; the
  phone stays paired.
- Remote access stays on across restarts. The first agent session that starts brings it back.
- Both are free services with no uptime promise: fine for personal use.

## Ports and settings

| | Default | Change with |
|---|---|---|
| Phone side (tunnelled) | hub port + 1 = 8766 | `BRIDGE_REMOTE_PORT` |
| Admin side (this computer) | hub port + 2 = 8767 | `BRIDGE_REMOTE_ADMIN_PORT` |
| State file | `server/.remote.json` | `BRIDGE_REMOTE_FILE` |
| Tunnel | `auto`: Cloudflare, then localhost.run | `BRIDGE_REMOTE_TUNNEL=cloudflare`, `localhost.run` or `off` (testing only) |
| cloudflared binary | `cloudflared` on PATH or in Homebrew | `BRIDGE_CLOUDFLARED` |
| Longest wait per turn | just under 4 h | `BRIDGE_HOLD_MAX_S` (keep it below the Stop hook's limit) |
| Starting it from the hub | on | `BRIDGE_REMOTE_AUTOSTART=off` |
| Waking idle sessions | on | `BRIDGE_REMOTE_WAKE=off` |
| Waiting while the phone has a session open | off | `BRIDGE_REMOTE_HOLD=on` |
| The phone app the link opens | `https://es-77.github.io/AgentBridge/app/` | `BRIDGE_REMOTE_APP=<your Pages address>`, or `off` to serve the page from the tunnel only (no notifications on iPhone, a new link per address) |

While that address gives "not found", the link opens the page from the tunnel instead.

**Your own copy of the app (forks):** in your fork, Settings → Pages → Source: **GitHub Actions**, push to `main`,
and set `BRIDGE_REMOTE_APP` to `https://<you>.github.io/agentbridge/app/`. `cd server && npm run build-app` builds
the same site locally into `app-dist/` (landing page at the root, the phone app in `app/`).
