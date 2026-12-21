# Set up AgentBridge

[← Back to the README](../README.md)

**The quick way:** `./setup.sh` at the repo root (`setup.cmd` on Windows) does
steps 1, 3 and 4 below for Claude Code, and offers them for Cursor, Codex, Gemini CLI and Qoder when it finds
them. It backs up each file it changes, and running it again is harmless. Step 2 is the only one left to you.

**Used it as Chrome Bridge before?** The project is now called AgentBridge. Run `./setup.sh` again: it moves your agents'
`chrome-bridge` entries to `agentbridge`. The old entries keep working until then. If you allowed `mcp__chrome-bridge` in
an agent's permissions, change that to `mcp__agentbridge`. The project now lives at
https://github.com/es-77/AgentBridge.

By hand:

1. **Install the server** (Node 18+):
   ```bash
   cd server && npm install
   ```
2. **Load the extension**: open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and
   pick the `extension/` folder. Pin the orange icon.
3. **Add the server to your agent** (below). Use the absolute path to `server/src/index.js` on your machine.
   `BRIDGE_AGENT` tells AgentBridge which agent it is, for the tab group label and the notifications.
4. **Optional, the hooks**, so the status on each tab group is exact and you get the "your turn" and
   "permission" notifications. See [Hooks](GUIDE.md#hooks-exact-status-and-notifications).

Within a few seconds of an agent session starting, the popup turns green and shows **Connected**.

<details open>
<summary><b>Claude Code</b></summary>

```bash
claude mcp add agentbridge -s user -- node /absolute/path/to/AgentBridge/server/src/index.js
```

- Claude Code passes its session id to the server, so `BRIDGE_AGENT` isn't needed.
- **The `/bridge` command** (optional): `mkdir -p ~/.claude/commands && cp commands/bridge.md ~/.claude/commands/`,
  then `/bridge open wikipedia.org and search for Lahore`.
- **If the official Claude in Chrome is also installed**, start Claude Code with `claude --no-chrome` (or run
  `/chrome`) so only one set of browser tools is loaded. An alias helps: `alias claude-bridge="claude --no-chrome"`.
- **No permission prompts** (your choice): add `"mcp__agentbridge"` to `permissions.allow` in
  `~/.claude/settings.json`, or use `/permissions`.

</details>

<details>
<summary><b>Cursor</b></summary>

Add to `~/.cursor/mcp.json` (every project) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "agentbridge": {
      "command": "node",
      "args": ["/absolute/path/to/AgentBridge/server/src/index.js"],
      "env": { "BRIDGE_AGENT": "cursor", "BRIDGE_WORKSPACE": "${workspaceFolder}" }
    }
  }
}
```

- Then open **Cursor Settings → MCP** and check that `agentbridge` is on, with its tools listed.
- `BRIDGE_WORKSPACE` ties the server to the project, so the hooks reach the right tab group. If Cursor leaves
  it unexpanded, AgentBridge falls back to matching by agent name.

</details>

<details>
<summary><b>Codex (OpenAI)</b></summary>

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.agentbridge]
command = "node"
args = ["/absolute/path/to/AgentBridge/server/src/index.js"]
env = { BRIDGE_AGENT = "codex" }
tool_timeout_sec = 1900   # wait_for_user can wait for you for up to 30 minutes; Codex's default is 60 s
```

Or in one line: `codex mcp add agentbridge --env BRIDGE_AGENT=codex -- node /absolute/path/to/AgentBridge/server/src/index.js`
(then add `tool_timeout_sec` to the table it creates).

</details>

<details>
<summary><b>Gemini CLI</b></summary>

Add to `~/.gemini/settings.json` (every project) or `.gemini/settings.json` (one project):

```json
{
  "mcpServers": {
    "agentbridge": {
      "command": "node",
      "args": ["/absolute/path/to/AgentBridge/server/src/index.js"],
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
      "agentbridge": {
        "command": "node",
        "args": ["/absolute/path/to/AgentBridge/server/src/index.js"],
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

Add a **stdio** server with command `node`, argument `/absolute/path/to/AgentBridge/server/src/index.js` and
environment `BRIDGE_AGENT=<the agent's name>`. Without `BRIDGE_AGENT`, the name comes from what the client calls
itself when it connects. Allow long tool calls if your client has a timeout: `wait_for_user` waits up to 30
minutes for you.

</details>
