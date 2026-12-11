#!/usr/bin/env node
// Stands in for `claude -p --resume <id> …` in remote.mjs, when the remote service wakes an idle session. It reports
// how it was started (in its reply), asks the phone for permission when the prompt says so, and appends the prompt
// and its reply to the session's transcript, the way Claude Code does.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const sid = args[args.indexOf('--resume') + 1];
let prompt = '';
for await (const d of process.stdin) prompt += d;
const root = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects');
const file = fs.readdirSync(root).map((d) => path.join(root, d, `${sid}.jsonl`)).find((f) => fs.existsSync(f));
const add = (e) => fs.appendFileSync(file, JSON.stringify({ ...e, timestamp: new Date().toISOString(), sessionId: sid }) + '\n');
const mode = args.includes('--permission-mode') ? args[args.indexOf('--permission-mode') + 1] : 'default';
// Claude Code marks a headless run's turns sdk-cli, with the mode that run had.
add({ type: 'user', message: { role: 'user', content: prompt }, entrypoint: 'sdk-cli', permissionMode: mode });
let extra = '';
if (/permission/.test(prompt)) {
  const r = await fetch(`http://127.0.0.1:${process.env.BRIDGE_REMOTE_ADMIN_PORT}/permission`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-bridge-token': process.env.BRIDGE_TOKEN },
    body: JSON.stringify({ session: process.env.BRIDGE_REMOTE_RUN, tool: 'Bash', input: { command: 'npm run deploy' } }),
  }).then((x) => x.json()).catch(() => null);
  extra = r?.allow ? ' Deploy allowed.' : ' Deploy denied.';
}
const facts = [`resume=${sid}`, `run=${process.env.BRIDGE_REMOTE_RUN}`, `nested=${process.env.CLAUDECODE ? 'yes' : 'no'}`,
  `prompt-tool=${args.includes('mcp__chrome-bridge__remote_permission')}`, `mode=${mode}`, `cwd=${process.cwd()}`].join(' ');
add({ type: 'assistant', message: { id: `w${Date.now()}`, role: 'assistant', content: [{ type: 'text', text: `Woken: ${facts}.${extra}` }] } });
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done' }) + '\n');
