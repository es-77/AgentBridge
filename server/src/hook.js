#!/usr/bin/env node
// Coding-agent hook: tells the chrome-bridge hub what an agent session is doing, so its tab group chip is exact
// (◐ working, 💤 your turn, 🔔 asking for permission) and the desktop notifications fire. Works for Claude Code,
// Codex, Gemini CLI and Cursor; `npm run hooks -- install --agent <name>` (server/scripts/hooks.mjs) wires it up:
//   hook.js prompt   a turn starts            hook.js stop   the agent finished and waits for you
//   hook.js ask      a permission prompt      hook.js notification   Claude/Gemini notification (permission or idle)
//   hook.js tool     after each tool call (Claude Code): hands over a waiting phone message mid-task
//   --agent <name>   for agents other than Claude Code (their session id comes from the project folder)
// It never fails the hook: no hub, a bad input or a timeout all just exit 0.
//
// Remote access (src/remote/): every Claude Code event also goes to the local remote service, so a phone can follow
// the session. When remote access is on and an interactive session finishes a turn, the Stop hook waits for the
// phone (up to HOLD_MAX_S; the installer gives the Stop hook a matching time limit). A message from the phone is
// handed to Claude as {"decision":"block","reason":…}, so it carries on with it. Esc on the computer ends the wait.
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
// Only sessions a person is at: never hold `claude -p` or SDK runs.
const attended = process.env.CLAUDE_CODE_SESSION_ATTENDED === '1'
  || ['cli', 'claude-vscode'].includes(process.env.CLAUDE_CODE_ENTRYPOINT || '');
const HOLD_MAX_S = Number(process.env.BRIDGE_HOLD_MAX_S) || 4 * 3600 - 120; // the Stop hook's limit is 4 h

let input = '';
let sent = false;
const quit = setTimeout(done, 1500);
quit.unref();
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
  if (event === 'tool') return takeMidTask(sessionId);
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
  const text = (event === 'prompt' ? data.prompt || '' : String(said || '')).trim().slice(0, 4000);
  if (process.env.BRIDGE_PTY) {
    // Started with `bridge run`: the phone's chat view gets the prompt and the full reply.
    posts.push(post(REMOTE_ADMIN_PORT, '/hook', { pty: process.env.BRIDGE_PTY, event, state, text }, token));
  } else if (agent === 'claude') {
    const wantHold = event === 'stop' && attended;
    posts.push(post(REMOTE_ADMIN_PORT, '/hook', {
      session: sessionId, agent, event, state, text, transcript: data.transcript_path || '', cwd: data.cwd || '', hold: wantHold,
      mode: process.env.BRIDGE_REMOTE_RUN === sessionId ? '' : String(data.permission_mode || ''),
    }, token).then((r) => {
      if (wantHold && r?.hold) { clearTimeout(quit); return hold(sessionId, token, { transcript: data.transcript_path || '', cwd: data.cwd || '' }); }
    }));
  }
  Promise.allSettled(posts).then(done);
}

// After a tool call: if the phone sent something while Claude works, give it to Claude now, the way typing in the
// editor mid-task does, instead of at the end of the turn. Runs after every tool call, so it stays quick: one local
// request (refused at once when remote access isn't running) and nothing else.
async function takeMidTask(sessionId) {
  // Also inside a run that the remote service started to wake this session (claude -p --resume, BRIDGE_REMOTE_RUN).
  const wokenRun = process.env.BRIDGE_REMOTE_RUN === sessionId;
  if (agent !== 'claude' || !sessionId || !(attended || wokenRun) || process.env.BRIDGE_PTY) return done();
  let token;
  try { token = getToken(); } catch { return done(); }
  const r = await post(REMOTE_ADMIN_PORT, '/take', { session: sessionId }, token, 600);
  if (typeof r?.message === 'string' && r.message) {
    const additionalContext = `The user sent this from their phone (Chrome Bridge remote access) while you were working. Treat it like a message they typed now:\n\n${r.message}`;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext } }) + '\n');
  }
  process.exit(0);
}

// Wait for the phone. Each request waits up to 25 s on the remote service; ask again until a message, a release
// (remote access turned off, or "hand back" on the phone) or the time limit. If the remote service goes away (a
// restart, an update), keep asking for a while instead of giving up: the session goes on waiting for the phone.
// Each request says where the transcript is, so a restarted service knows the session again.
async function hold(sessionId, token, info = {}) {
  const until = Date.now() + HOLD_MAX_S * 1000;
  let misses = 0;
  while (Date.now() < until) {
    const r = await post(REMOTE_ADMIN_PORT, '/hold', { session: sessionId, agent, ...info }, token, 40000);
    if (!r) {
      if (++misses > 45) return; // about 90 s without the remote service
      await new Promise((res) => setTimeout(res, 2000));
      continue;
    }
    misses = 0;
    if (r.release) return;
    if (typeof r.message === 'string' && r.message) {
      const reason = `Message from the user, sent from their phone (Chrome Bridge remote access). Treat it as their next prompt:\n\n${r.message}`;
      process.stdout.write(JSON.stringify({ decision: 'block', reason }) + '\n');
      process.exit(0);
    }
  }
}

// POST JSON; resolves with the parsed reply, or null on any failure.
function post(port, route, payload, token, timeout = 800) {
  return new Promise((resolve) => {
    const body = JSON.stringify(payload);
    const req = http.request({
      host: '127.0.0.1', port, path: route, method: 'POST', timeout,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-bridge-token': token },
    }, (res) => {
      let out = '';
      res.on('data', (d) => { out += d; });
      res.on('end', () => { try { resolve(res.statusCode < 300 ? JSON.parse(out || '{}') : null); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.end(body);
  });
}
