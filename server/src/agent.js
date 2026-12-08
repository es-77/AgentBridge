// Which coding agent runs this server, and how its sessions are told apart, the same way in the MCP server and
// in hook.js. Claude Code hands both the same session id (CLAUDE_CODE_SESSION_ID / session_id). Other agents
// don't give their MCP servers one, so a session there is "<agent>:<hash of the project folder>": the server
// knows its folder (BRIDGE_WORKSPACE or its working directory) and every hook input carries it (cwd, or
// workspace_roots in Cursor).
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const NAMES = {
  claude: 'Claude', cursor: 'Cursor', codex: 'Codex', gemini: 'Gemini', qoder: 'Qoder',
  windsurf: 'Windsurf', cline: 'Cline', copilot: 'Copilot', opencode: 'OpenCode', kiro: 'Kiro',
};

// "cursor-vscode", "codex-mcp-client", "Gemini CLI" -> cursor, codex, gemini. Unknown names are kept, cleaned.
export function agentKey(s) {
  const t = String(s || '').toLowerCase();
  for (const k of Object.keys(NAMES)) if (t.includes(k)) return k;
  return t.replace(/[^a-z0-9-]/g, '').slice(0, 20);
}

export const agentName = (key) => NAMES[key] || (key ? key[0].toUpperCase() + key.slice(1) : 'AI agent');

// A folder that says nothing about the project (unset, an unexpanded ${workspaceFolder}, home, /) gives ''.
export function workspaceKey(dir) {
  if (!dir || /\$\{/.test(dir)) return '';
  const d = path.resolve(String(dir));
  if (d === path.parse(d).root || d === os.homedir()) return '';
  return crypto.createHash('sha1').update(d).digest('hex').slice(0, 10);
}

export const sessionFor = (agent, dir) => `${agent || 'agent'}:${workspaceKey(dir)}`;
