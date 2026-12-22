<p align="center">
  <img src="docs/images/banner.webp" alt="AgentBridge: your coding agent drives your real Chrome, in the background, and taps you when it needs a hand">
</p>

<p align="center">
  <b>Let any coding agent drive your real, signed-in Chrome.</b><br>
  Claude Code, Cursor, Codex, Gemini CLI or Qoder, and Claude.ai, ChatGPT or Gemini on the web.<br>
  Free, on your own computer, no extra login.
</p>

<p align="center">
  <a href="https://github.com/es-77/AgentBridge/actions/workflows/test.yml"><img src="https://github.com/es-77/AgentBridge/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <img src="https://img.shields.io/badge/macOS%20·%20Windows%20·%20Linux-f97316" alt="macOS, Windows and Linux">
  <a href="https://github.com/es-77/AgentBridge/stargazers"><img src="https://img.shields.io/github/stars/es-77/AgentBridge?style=flat&color=f97316" alt="Stars"></a>
</p>

<p align="center">
  <a href="https://es-77.github.io/AgentBridge/">Website</a> ·
  <a href="#set-up">Set up</a> ·
  <a href="docs/REMOTE.md">On your phone</a> ·
  <a href="docs/WEB.md">Web chats</a> ·
  <a href="docs/TOOLS.md">Tools</a> ·
  <a href="docs/GUIDE.md">Guide</a>
</p>

![What it does: any agent, several at once; never takes your screen; hands you logins and CAPTCHAs; your sessions on your phone (new); fast and sees everything; local only](docs/images/features.webp)

![Your open Claude Code sessions on your phone: switch it on and scan the QR, see every session, read Claude's reply and answer it](docs/images/remote.webp)

<p align="center">
  Switch on <b>Remote access</b> in the popup and scan the QR. Add the page to your Home Screen to get notifications.
  <a href="docs/REMOTE.md">How it works →</a>
</p>

![Works in a background tab, with a glow, pointer and label for every action; taps you with a blinking chip and a Done button when it needs a login, CAPTCHA or payment](docs/images/in-use.webp)

![One popup and a status on every tab group: sessions, pause, activity log, settings; working, checking the page, your turn, asking, needs you, stopped](docs/images/popup-tour.webp)

<a name="set-up"></a>

![Set up in a minute: run setup, load the extension, ask in plain words](docs/images/setup-steps.webp)

```bash
git clone https://github.com/es-77/AgentBridge.git && cd AgentBridge && ./setup.sh
```

Windows: run `setup.cmd` instead. Then in `chrome://extensions` turn on **Developer mode**, click **Load unpacked** and pick the `extension/` folder.

Then start your agent and ask: *"use agentbridge to open wikipedia.org and search for Lahore"*.

<details>
<summary>What setup does</summary>

- Installs the server and registers it with Claude Code for all your projects.
- Adds the hooks (exact status, "your turn" notifications, phone messages) and the `/bridge` command.
- Offers the same for Cursor, Codex, Gemini CLI and Qoder if they are on your computer.
- Checks for cloudflared, for the phone link.
- Backs up every config file it changes; running it again is harmless.

By hand, or for any other MCP client: [docs/SETUP.md](docs/SETUP.md).
</details>

## Use it from Claude.ai, ChatGPT or Gemini

No coding agent needed in the chat: the web apps connect to your Chrome as a custom MCP connector.

1. Open the AgentBridge popup, go to **Connect web** and switch on **Web chats**.
2. When the address says **Ready to use**, pick your app. The popup shows what to fill in and opens its settings.
3. The app shows a 4-digit code. Press **Allow** in the popup if it is the same.

| | Default | You can switch on |
|---|---|---|
| Browser tools | 20: open pages, read, click, type, screenshots | **Full control:** all 25, with JavaScript, uploads and downloads |
| Files on your computer | None | **Shared folders:** reading, and changes you accept one by one, review later or accept by themselves; never hidden or key files |

What a web chat sees goes to that chat's company. Your computer and Chrome must be on, and which plans allow custom
connectors is up to each app. [Full guide →](docs/WEB.md)

## Coming from Chrome Bridge?

AgentBridge is the new name. Run `./setup.sh` again to move your agents to it; the old entries keep working until then.

## How it works

![How AgentBridge is wired: agent sessions, the local server, the extension, your Chrome](docs/images/architecture.webp)

| | |
|---|---|
| [Setup](docs/SETUP.md) · [Guide](docs/GUIDE.md) · [Tools](docs/TOOLS.md) | Config for every agent, everyday use, all 25 tools |
| [On your phone](docs/REMOTE.md) · [Web chats](docs/WEB.md) · [Safety](docs/SAFETY.md) | Remote access and notifications; Claude.ai, ChatGPT and Gemini; the hard rules it follows |
| [How it works](docs/HOW-IT-WORKS.md) · [Tests](docs/TESTING.md) · [vs Claude in Chrome](docs/COMPARISON.md) | The hub and file map; checks and timings; feature by feature |

<p align="center">
  ⭐ <b>If AgentBridge saves you time, <a href="https://github.com/es-77/AgentBridge">star the repo</a></b> so more people find it.
</p>

<p align="center">
  <a href="https://star-history.com/#es-77/AgentBridge&Date">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=es-77/AgentBridge&type=Date&theme=dark">
      <img width="600" alt="Star history chart for es-77/AgentBridge" src="https://api.star-history.com/svg?repos=es-77/AgentBridge&type=Date">
    </picture>
  </a>
</p>

<sub>Built clean-room from public documentation; no code from Claude in Chrome. Agent logos from
[Simple Icons](https://simpleicons.org) (CC0) and qoder.com, trademarks of their owners.</sub>

<p align="center">
  Made by <a href="https://github.com/es-77"><b>Emmanuel Saleem</b></a>
</p>
