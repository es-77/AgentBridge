#!/usr/bin/env node
// Claude Code hook: tells the chrome-bridge hub what this Claude session is doing, so its tab group chip is exact
// (◐ working, 💤 idle, 🔔 asking you in Claude Code) instead of guessed from browser activity.
// Installed by `npm run hooks -- install` (server/scripts/hooks.mjs) as:
//   UserPromptSubmit -> hook.js prompt        Stop -> hook.js stop        Notification -> hook.js notification
// It never fails the hook: no hub, a bad input or a timeout all just exit 0.
import http from 'node:http';
import { PORT, getToken } from './config.js';

const event = process.argv[2];
let input = '';
let sent = false;
setTimeout(() => process.exit(0), 1500).unref();
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', send);
process.stdin.on('error', send);
setTimeout(send, 400); // in case stdin never closes

function send() {
  if (sent) return;
  sent = true;
  let data = {};
  try { data = JSON.parse(input || '{}'); } catch {}
  const sessionId = data.session_id || process.env.CLAUDE_CODE_SESSION_ID;
  const state = event === 'prompt' ? 'working'
    : event === 'stop' ? 'idle'
    : event === 'notification' ? (/permission|approv|allow/i.test(String(data.message || '')) ? 'asking' : 'idle')
    : null;
  if (!sessionId || !state) process.exit(0);
  let token;
  try { token = getToken(); } catch { process.exit(0); }
  // For the desktop notification: what Claude asked (Notification) or the start of its last reply (Stop).
  const said = event === 'notification' ? data.message : event === 'stop' ? data.last_assistant_message : '';
  const message = String(said || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const body = JSON.stringify({ sessionId, state, message });
  const req = http.request({
    host: '127.0.0.1', port: PORT, path: '/session-status', method: 'POST', timeout: 800,
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-bridge-token': token },
  }, (res) => { res.resume(); res.on('end', () => process.exit(0)); });
  req.on('error', () => process.exit(0));
  req.on('timeout', () => { req.destroy(); process.exit(0); });
  req.end(body);
}
