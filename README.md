![Chrome Bridge: your coding agent drives your real Chrome, in a background tab, and asks you when it needs you](docs/images/banner.webp)

# Chrome Bridge

**Let any coding agent drive your real, signed-in Chrome.** A Chrome extension plus a small local MCP server,
modelled on Claude in Chrome but not tied to one agent.

> 🆕 **New: your sessions on your phone.** Share the Claude Code sessions you already have open in VS Code or a
> terminal with your phone. Read Claude's replies, send messages, and answer permission prompts with **Allow** /
> **Deny**, all in the same session. Add the phone app to your Home Screen to get notifications when Claude replies
> or needs your OK. It's free, needs no Claude login on the phone, and works with a Mac, Windows or Linux computer.
> [See how it works ↓](#your-sessions-on-your-phone)

⭐ **If Chrome Bridge saves you time, [star the repo](https://github.com/shayan2772/chrome-bridge).** It helps
other people find it.

## Highlights

- 🤝 **Any MCP agent, several at once:** Claude Code, Cursor, Codex, Gemini CLI, Qoder, each in its own named tab group
- 🫥 **Never takes over your screen:** it works in a background tab while you keep working
- 🙋 **Hands you logins and CAPTCHAs:** a blinking chip and a **Done** button
- 🔔 **Tells you when it's your turn:** a notification with a chime when an agent needs you
- 📱 **Session sharing on your phone (new):** message any Claude Code session running in VS Code or a terminal and get Claude's reply on the phone, with a notification when it answers or needs your OK. No Claude login or account there, and your computer is never blocked. Works with a Mac, Windows or Linux computer ([how](docs/REMOTE.md))
- ⚡ **Fast:** about 0.3 s per click, with the screenshot included
- 🔍 **Sees iframes and shadow DOM:** element refs keep working after React re-renders
- 🧰 **25 tools:** the Claude in Chrome set, plus tables, PDFs, downloads and device emulation
- 🔒 **Local only:** no login, cloud or API key; each session can touch only its own tabs

![An agent clicking "Search flights" in a demo page, with the orange tab group, glow, pointer and label](docs/images/in-action.webp)

## Quick start

```bash
git clone https://github.com/shayan2772/chrome-bridge.git && cd chrome-bridge && ./setup.sh
```

That one step (Node 18+) puts everything in place, with no config to edit by hand:

- installs the server;
- registers it with Claude Code for all your projects;
- adds the hooks (exact status, "your turn" notifications, phone messages) and the `/bridge` command;
- offers the same for Cursor, Codex, Gemini CLI and Qoder if they are on your computer;
- checks for cloudflared, for the phone link.

Every config file it changes gets a backup first, and running it again is harmless.

The one thing Chrome makes you do yourself: in `chrome://extensions` (setup opens it), turn on **Developer mode**,
click **Load unpacked** and pick the `extension/` folder (setup copies its path). Pin the orange icon.

Then start a new Claude Code session and ask in plain words: *"use chrome-bridge to open wikipedia.org and search
for Lahore"*. On Windows, run `setup.cmd` instead of `./setup.sh`. To set things up by hand, see [docs/SETUP.md](docs/SETUP.md).

## When it needs you

![The agent's tab asking for a login: red "needs you" chip, flashing tab title, and a banner with a Done button](docs/images/needs-you.webp)

| The popup | Settings |
|---|---|
| <img src="docs/images/popup.webp" width="300" alt="The extension popup: connected, agent sessions, pause switch and activity log"> | <img src="docs/images/popup-settings.webp" width="300" alt="Settings inside the popup"> |
| Every agent session, with **Show** and **Stop**, plus a pause switch and the activity log | Six everyday settings, the rest under Advanced, saved automatically |

**Group status:** ◐ working · ⏳ waiting for the page (seconds left, what for) · 💤 your turn · 🔔 asking for permission · ⏸ stopped · 🟠 needs you

## Your sessions on your phone

![Three steps: switch on Remote access in the popup and scan the QR, see every open Claude Code session on the phone, read Claude's reply and answer it](docs/images/remote.webp)

Leave your desk and keep chatting with Claude:

- **The sessions you already have.** Every Claude Code session open in VS Code or a terminal shows up, under the
  same title as its VS Code tab. Nothing new is started, and there's no command to run.
- **Switch it on** in the popup and scan the QR. The first time, allow the phone with a 4-digit code. No Claude
  login, app or account is needed on the phone.
- **Send a message, get the reply on your phone.** Claude's replies show with their formatting: lists, code,
  tables and links.
  - A working session gets your message after its next step, as if you had typed it mid-task in VS Code.
  - An idle session is woken right away and carries on in the same conversation, with its full context. Its
    permission prompts come to the phone with **Allow** and **Deny**.
- **Nothing gets stuck.** No session waits for the phone, so you can always type on the computer too.
- **Notifications.** Add the page to your Home Screen and press **Turn on**: you hear about a permission prompt
  or a reply even with the phone locked. When the computer's address changes, the app gets the new one inside a
  notification and reconnects by itself.
- **Free and automatic.** A free Cloudflare address with no account, or localhost.run if cloudflared isn't
  installed. The phone app is a static page on GitHub Pages; your messages never pass through it.

Good to know: when the phone wakes an idle session, those turns show in its VS Code panel after you reopen it
there with `/resume`. Use one place at a time for a session.

Details and security: [docs/REMOTE.md](docs/REMOTE.md).

## How it works

![Architecture: agent sessions → chrome-bridge server (hub) → extension → your Chrome tab groups](docs/images/architecture.webp)

## Docs

| | |
|---|---|
| [Setup](docs/SETUP.md) | Copy-paste config for Claude Code, Cursor, Codex, Gemini CLI, Qoder and any other MCP client |
| [Guide](docs/GUIDE.md) | Hooks and notifications, handing steps to you, the popup, several Chromes, settings |
| [How it works](docs/HOW-IT-WORKS.md) | The hub, the action loop, and a map of the files |
| [Remote access](docs/REMOTE.md) | Follow your open sessions and send them messages from any phone browser, with no login there |
| [Tools](docs/TOOLS.md) | All 25 tools |
| [Safety](docs/SAFETY.md) | The hard rules it uses instead of AI classifiers |
| [Tests and speed](docs/TESTING.md) | 91 end-to-end checks and timings for each action |
| [vs Claude in Chrome](docs/COMPARISON.md) | Feature by feature, plus the known gaps |

## Star history

⭐ **Like it? [Star the repo](https://github.com/shayan2772/chrome-bridge)** so more people can find it.

[![Star history chart for shayan2772/chrome-bridge](https://api.star-history.com/svg?repos=shayan2772/chrome-bridge&type=Date)](https://star-history.com/#shayan2772/chrome-bridge&Date)

---

Built clean-room from public documentation; no code from Claude in Chrome. Agent logos from
[Simple Icons](https://simpleicons.org) (CC0) and qoder.com, trademarks of their owners.
