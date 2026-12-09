![Chrome Bridge: your coding agent drives your real Chrome, in a background tab, and asks you when it needs you](docs/images/banner.webp)

# Chrome Bridge

**Let any coding agent drive your real, signed-in Chrome.** A Chrome extension plus a small local MCP server,
modelled on Claude in Chrome but not tied to one agent.

⭐ **If Chrome Bridge saves you time, [star the repo](https://github.com/shayan2772/chrome-bridge).** It helps
other people find it.

## Highlights

- 🤝 **Any MCP agent, several at once:** Claude Code, Cursor, Codex, Gemini CLI, Qoder, each in its own named tab group
- 🫥 **Never takes over your screen:** it works in a background tab while you keep working
- 🙋 **Hands you logins and CAPTCHAs:** a blinking chip and a **Done** button
- 🔔 **Tells you when it's your turn:** a notification with a chime when an agent needs you
- 📱 **Your sessions on your phone:** switch on Remote access, open the link, approve the phone. No Claude login there ([how](docs/REMOTE.md))
- ⚡ **Fast:** about 0.3 s per click, with the screenshot included
- 🔍 **Sees iframes and shadow DOM:** element refs keep working after React re-renders
- 🧰 **25 tools:** the Claude in Chrome set, plus tables, PDFs, downloads and device emulation
- 🔒 **Local only:** no login, cloud or API key; each session can touch only its own tabs

![An agent clicking "Search flights" in a demo page, with the orange tab group, glow, pointer and label](docs/images/in-action.webp)

## Quick start

1. `cd server && npm install` (Node 18+)
2. In `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `extension/` folder
3. Add the server to your agent:

```bash
claude mcp add chrome-bridge -s user -- node /absolute/path/to/chrome-bridge/server/src/index.js
```

For **Cursor, Codex, Gemini CLI, Qoder** and other agents, see [docs/SETUP.md](docs/SETUP.md).
Then ask in plain words: *"use chrome-bridge to open wikipedia.org and search for Lahore"*.

**Optional:** `cd server && npm run hooks -- install` gives exact status and the "your turn" notifications.
Add `--agent cursor`, `codex` or `gemini` for those agents.

## When it needs you

![The agent's tab asking for a login: red "needs you" chip, flashing tab title, and a banner with a Done button](docs/images/needs-you.webp)

| The popup | Settings |
|---|---|
| <img src="docs/images/popup.webp" width="300" alt="The extension popup: connected, agent sessions, pause switch and activity log"> | <img src="docs/images/popup-settings.webp" width="300" alt="Settings inside the popup"> |
| Every agent session, with **Show** and **Stop**, plus a pause switch and the activity log | Six everyday settings, the rest under Advanced, saved automatically |

**Group status:** ◐ working · 💤 your turn · 🔔 asking for permission · ⏸ stopped · 🟠 needs you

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
| [Tests and speed](docs/TESTING.md) | 87 end-to-end checks and timings for each action |
| [vs Claude in Chrome](docs/COMPARISON.md) | Feature by feature, plus the known gaps |

## Star history

⭐ **Like it? [Star the repo](https://github.com/shayan2772/chrome-bridge)** so more people can find it.

[![Star history chart for shayan2772/chrome-bridge](https://api.star-history.com/svg?repos=shayan2772/chrome-bridge&type=Date)](https://star-history.com/#shayan2772/chrome-bridge&Date)

---

Built clean-room from public documentation; no code from Claude in Chrome. Agent logos from
[Simple Icons](https://simpleicons.org) (CC0) and qoder.com, trademarks of their owners.
