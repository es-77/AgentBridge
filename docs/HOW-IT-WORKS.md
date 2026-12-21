# How AgentBridge works

[← Back to the README](../README.md)

## How it works

![Architecture: agent sessions → agentbridge server (hub) → extension → your Chrome tab groups](images/architecture.webp)

- **Your agent** talks to the **agentbridge server** over MCP (stdio). Each agent session starts its own copy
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

![The loop: the agent picks a step → the extension acts → waits for the page to settle → a screenshot comes back](images/loop.webp)

- **The agent picks a step**, preferably by element ref (`ref_4` from `read_page` / `find`) rather than by
  guessed coordinates.
- **The extension acts**, then **waits only as long as the page needs**: until the requests the action started
  have finished, or a new page has loaded (capped at 1.5 s, or 5 s while a page loads).
- **A half-size screenshot comes back** with the result (about 400 tokens). Errors send one too, so the agent
  sees what went wrong.
- **A click takes about 0.3 s** from start to finish, screenshot included.
- **Input that never arrives is reported.** Before a click, key or scroll, every frame of the tab is armed to note
  any input it receives. If none did, Chrome's own UI (a breach warning, a sign-in prompt, a print dialog) took it,
  and the result says **Input blocked** so the agent hands the step to you instead of retrying.

**Remote access** ([REMOTE.md](REMOTE.md)) is a separate, optional background service that the hub starts when
the popup's switch is on. The hooks tell it about every Claude Code session and where its transcript is, so the
phone can read the conversation. A phone message goes in through the session's hooks, and nothing waits for the
phone: a session that is working gets it after its next tool call, as PostToolUse context (or at once when it
finishes, as the Stop hook's "keep going" reason); an idle session is woken with `claude -p --resume <id>` in its folder, with its permission prompts sent to the phone
through the `remote_permission` tool. A free
Cloudflare Quick Tunnel (or localhost.run) exposes only the service's phone side.

**Web chats** ([WEB.md](WEB.md)) use the same service and tunnel with their own switch: `/mcp` (Streamable HTTP, every
request on its own) behind a small OAuth server whose approval step is the popup.

## Files

| Path | What it is |
|---|---|
| `extension/manifest.json` | MV3 manifest: debugger, tabs, tabGroups, scripting, storage, notifications, downloads |
| `extension/background.js` | Service worker: hub connection, tab groups and their status, notifications, CDP input, screenshots, page-settle wait, tools |
| `extension/content.js` | Injected into each frame: accessibility tree and refs (incl. shadow DOM), find, form_input, page text, extract, files, frame positions, overlay, the Done banner |
| `extension/popup.*` | Status, session list, pause switch, Remote access card, activity log, the Connect web tab, and every setting behind the gear |
| `extension/panel.*` | The approval panel: permissions, file changes with Accept and Reject, Undo; a window or Chrome's sidebar |
| `extension/settings.js` | Every setting with its default and limits |
| `extension/offscreen.*`, `extension/sounds/` | A hidden page that plays the "needs you" chime (MV3 can't play audio from the service worker) |
| `extension/settings-ui.js`, `autosave.js` | Draw the settings controls and the auto-save status, for both the popup and the full page |
| `extension/options.*` | The full-page settings |
| `extension/icons/agents/` | The agents' logos, shown next to their name on the page and in the popup |
| `commands/bridge.md` | The `/bridge <task>` command for Claude Code |
| `server/src/index.js` | MCP stdio entry point; works out the agent and the session id |
| `server/src/instructions.js` | What every agent is told when it connects |
| `server/src/remote/web-chat.js`, `oauth.js`, `files.js`, `review.js`, `autostart.js` | The web connector: `/mcp` with the tools a web chat may use, its sign-in, reading shared folders, and starting at login |
| `server/src/agent.js` | Agent names and how sessions of agents other than Claude Code are identified |
| `server/src/bridge.js` | Hub/client election, hand-over, WebSocket routing, the hooks' endpoint |
| `server/src/tools.js` | Tool schemas, auto screenshots, uploads, GIF recording, batching, PDFs |
| `server/src/hook.js`, `scripts/hooks.mjs` | The hook for Claude Code, Codex, Gemini CLI and Cursor, and its installer |
| `server/src/gif.js` | GIF encoder with click and drag overlays |
| `server/src/cli.js` | The `bridge` command: `bridge run <agent>` and `bridge remote …` |
| `server/src/remote/run.js` | The `bridge run` wrapper: runs the agent in a pseudo-terminal, mirrors it locally and to the remote service |
| `server/src/remote/daemon.js` | The remote service: phone side (8766, tunnelled), admin side (8767, this computer only), pairing, waiting sessions, cloudflared |
| `server/src/remote/transcript.js`, `control.js` | Reading a Claude Code transcript into chat; starting the remote service from the hub or the CLI |
| `server/src/remote/web/` | The phone page: sessions, Chat and Terminal tabs, message box and quick keys |
| `server/test/` | End-to-end tests (`e2e.mjs`, `remote.mjs`) and live smoke test |
| `setup.sh`, `server/scripts/setup.mjs` | The one-step setup: packages, MCP registration, hooks, `/bridge`, other agents, cloudflared check |
| `server/scripts/` | Also: the hooks installer, and the builders of the extension icons and the README images (`build-remote-images.mjs` for the phone ones) |
| `docs/images/` | README images |
| `replica/` | The clean-room research: recon map and feature-by-feature comparison |

Built clean-room from public documentation and the tool interface; no code from Claude in Chrome was used.

The agent logos in `extension/icons/agents/` come from [Simple Icons](https://simpleicons.org) (CC0) and, for
Qoder, from qoder.com. They are the trademarks of their owners and are used only to show which agent a session is.
