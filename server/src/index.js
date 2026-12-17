#!/usr/bin/env node
// chrome-bridge MCP server (stdio), for any MCP client: Claude Code, Cursor, Codex, Gemini CLI, Qoder, ...
// Setup per agent is in the README. Claude Code: claude mcp add chrome-bridge -s user -- node <abs>/server/src/index.js
import http from 'node:http';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { PORT, REMOTE_ADMIN_PORT, getToken, EXTENSION_IDS } from './config.js';
import { Bridge } from './bridge.js';
import { Tools, TOOL_DEFS } from './tools.js';
import { agentKey, agentName, sessionFor } from './agent.js';
import { INSTRUCTIONS } from './instructions.js';

const log = (...a) => process.stderr.write(`[chrome-bridge] ${a.join(' ')}\n`);
// One agent session = one tab group, even when the agent restarts this server (after a crash or a kill), so the
// id never comes from this process. Claude Code passes its session id. Other agents: "<agent>:<project folder>"
// (see agent.js), which their hooks can work out too. BRIDGE_AGENT names the agent (the README sets it per agent);
// without it the name comes from the MCP client once it connects, for display only.
const envAgent = agentKey(process.env.BRIDGE_AGENT);
const claude = (!envAgent || envAgent === 'claude') && !!process.env.CLAUDE_CODE_SESSION_ID;
const agent = envAgent || (claude ? 'claude' : '');
const workspace = process.env.BRIDGE_WORKSPACE && !/\$\{/.test(process.env.BRIDGE_WORKSPACE) ? process.env.BRIDGE_WORKSPACE : process.cwd();
const sessionId = process.env.BRIDGE_SESSION_ID || (claude ? process.env.CLAUDE_CODE_SESSION_ID : sessionFor(agent, workspace));
// Fallback name for this session's tab group until the agent names it or opens a site: the project folder.
const sessionLabel = (process.env.BRIDGE_SESSION_NAME || path.basename(workspace) || '').slice(0, 30);
const bridge = new Bridge({ port: PORT, token: getToken(), sessionId, sessionLabel, agentName: agentName(agent), extensionIds: EXTENSION_IDS, log });
bridge.ready.catch((e) => log(e.message));
const tools = new Tools(bridge, log);


const server = new Server({ name: 'chrome-bridge', version: '0.1.0' }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
// No BRIDGE_AGENT: name the agent after the MCP client ("cursor-vscode" -> Cursor) for the chip and alerts.
server.oninitialized = () => { if (!agent) bridge.agentName = agentName(agentKey(server.getClientVersion()?.name)); };

// Remote access (src/remote/daemon.js) wakes an idle Claude Code session from the phone by running
// `claude -p --resume <id> --permission-prompt-tool mcp__chrome-bridge__remote_permission` with BRIDGE_REMOTE_RUN set.
// Only that run gets this tool: it shows Claude Code's permission prompt on the phone and waits for Allow or Deny.
const REMOTE_RUN = process.env.BRIDGE_REMOTE_RUN || '';
const PERMISSION_TOOL = {
  name: 'remote_permission',
  description: 'Internal to Chrome Bridge remote access: asks the user on their phone to allow a tool call. Claude Code calls it by itself; never call it directly.',
  inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name'] },
};
function askPhone({ tool_name: tool, input = {} }) {
  return new Promise((resolve) => {
    let token = '';
    try { token = getToken(); } catch {}
    const body = JSON.stringify({ session: REMOTE_RUN, tool, input });
    const req = http.request({
      host: '127.0.0.1', port: REMOTE_ADMIN_PORT, path: '/permission', method: 'POST', timeout: 16 * 60 * 1000,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-bridge-token': token },
    }, (res) => {
      let out = '';
      res.on('data', (d) => { out += d; });
      res.on('end', () => { try { resolve(JSON.parse(out)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.end(body);
  }).then((r) => {
    const decision = r?.allow
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: r ? `Not allowed: ${r.message || 'denied on the phone'} (Chrome Bridge remote access).` : 'Could not reach the phone to ask, so this was not allowed.' };
    return { content: [{ type: 'text', text: JSON.stringify(decision) }] };
  });
}

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: REMOTE_RUN ? [...TOOL_DEFS, PERMISSION_TOOL] : TOOL_DEFS }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  if (name === PERMISSION_TOOL.name && REMOTE_RUN) return askPhone(args);
  return tools.run(name, args);
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  await Promise.race([tools.endSession(), new Promise((r) => setTimeout(r, 2500))]);
  await bridge.close().catch(() => {});
  process.exit(0);
}
process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await server.connect(new StdioServerTransport());
log(`ready (session ${sessionId.slice(0, 8)}, port ${PORT})`);
