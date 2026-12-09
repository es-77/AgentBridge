#!/usr/bin/env node
// Coding-agent hook: tells the chrome-bridge hub what an agent session is doing, so its tab group chip is exact
// (◐ working, 💤 your turn, 🔔 asking for permission) and the desktop notifications fire. Works for Claude Code,
// Codex, Gemini CLI and Cursor; `npm run hooks -- install --agent <name>` (server/scripts/hooks.mjs) wires it up:
//   hook.js prompt   a turn starts            hook.js stop   the agent finished and waits for you
//   hook.js ask      a permission prompt      hook.js notification   Claude/Gemini notification (permission or idle)
//   --agent <name>   for agents other than Claude Code (their session id comes from the project folder)
// It never fails the hook: no hub, a bad input or a timeout all just exit 0.
import http from 'node:http';
import { PORT, REMOTE_ADMIN_PORT, getToken } from './config.js';
import { agentKey, sessionFor } from './agent.js';

const args = process.argv.slice(2);
const ai = args.indexOf('--agent');
const agent = ai >= 0 ? agentKey(args[ai + 1]) : 'claude';
const event = args.find((a, i) => !a.startsWith('--') && (ai < 0 || i !== ai + 1));

// Some agents read the hook's stdout: Cursor's beforeSubmitPrompt wants a decision, Gemini wants JSON.
const reply = agent === 'cursor' && event === 'prompt' ? '{"continue":true}' : agent === 'gemini' ? '{}' : '';
const done = () => { if (reply) process.stdout.write(reply + '\n'); process.exit(0); };

let input = '';
let sent = false;
setTimeout(done, 1500).unref();
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', send);
process.stdin.on('error', send);
setTimeout(send, 400); // in case stdin never closes

function send() {
  if (sent) return;
  sent = true;
  let data = {};
  try { data = JSON.parse(input || '{}'); } catch {}
  const sessionId = agent === 'claude'
    ? data.session_id || process.env.CLAUDE_CODE_SESSION_ID
    : sessionFor(agent, data.cwd || data.workspace_roots?.[0] || process.cwd());
  const permission = /permission|approv|allow/i.test(String(data.message || '')) || data.notification_type === 'ToolPermission';
  const state = event === 'prompt' ? 'working'
    : event === 'stop' ? 'idle'
    : event === 'ask' ? 'asking'
    : event === 'notification' ? (permission ? 'asking' : 'idle')
    : null;
  if (!sessionId || !state) done();
  let token;
  try { token = getToken(); } catch { done(); }
  // For the desktop notification: what the agent asked, or the start of its last reply.
  const said = data.message || data.last_assistant_message || data.prompt_response || data.text
    || (event === 'ask' && data.tool_name ? `Allow ${data.tool_name}?` : '');
  const message = String(said || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const posts = [post(PORT, '/session-status', { sessionId, state, message }, token)];
  // Started with `bridge run`: the phone's chat view gets the prompt and the full reply (src/remote/).
  if (process.env.BRIDGE_PTY) {
    const text = event === 'prompt' ? data.prompt || '' : String(said || '');
    posts.push(post(REMOTE_ADMIN_PORT, '/hook', { pty: process.env.BRIDGE_PTY, event, state, text: text.trim().slice(0, 4000) }, token));
  }
  Promise.allSettled(posts).then(done);
}

function post(port, route, payload, token) {
  return new Promise((resolve) => {
    const body = JSON.stringify(payload);
    const req = http.request({
      host: '127.0.0.1', port, path: route, method: 'POST', timeout: 800,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-bridge-token': token },
    }, (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', resolve);
    req.on('timeout', () => { req.destroy(); resolve(); });
    req.end(body);
  });
}
