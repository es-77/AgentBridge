#!/usr/bin/env node
// The `bridge` command. Remote access lets a phone (any browser, no Claude login) follow and drive agent sessions
// started with `bridge run`. See docs/REMOTE.md.
//
//   bridge run <agent> [args...]     start an agent you can also drive from your phone (bridge run claude)
//   bridge remote on | off           turn remote access on (starts the tunnel, prints the link + QR) or off
//   bridge remote status | link      what is running; the link and QR again
//   bridge remote approve [code]     approve a phone waiting to pair (or use the AgentBridge popup)
//   bridge remote deny [code]
//   bridge remote devices            approved phones;  bridge remote revoke <name or id>
//   bridge remote new-link           a new secret: the old link stops working
//   bridge remote stop               stop the remote service
//
// The web connector lets Claude.ai, ChatGPT or Gemini in the browser use your Chrome. See docs/WEB.md.
//
//   bridge autostart on | off       start the server when you log in, so web chats work after a restart
//   bridge web on | off | status     turn it on (prints the connector address) or off
//   bridge web url <address>|auto    use a fixed address of your own, or the free one
//   bridge web full on | off         all 25 tools, as a local agent has (off: 20, no JavaScript or files)
//   bridge web folder add | remove <path>   let web chats read a folder of this computer
//   bridge web folder auto | ask <path>   accept every change there, or show each one first (the default)
//   bridge web approve [code]        allow a chat app waiting to connect (or use the popup);  bridge web deny [code]
//   bridge web remove <name or id>   disconnect a chat app
import path from 'node:path';
import QRCode from 'qrcode';
import { setAutostart } from './remote/autostart.js';
import { run, admin, ensureDaemon } from './remote/run.js';

const [cmd, ...rest] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`; };

async function showLink(st) {
  if (!st.link) {
    console.log(st.tunnel.error ? `Tunnel error: ${st.tunnel.error}` : `Tunnel: ${st.tunnel.status}`);
    return;
  }
  console.log(`\nRemote link (keep it private):\n${st.link}\n`);
  console.log(await QRCode.toString(st.link, { type: 'terminal', small: true }));
  console.log('Open it on your phone. The first time, approve the phone here (bridge remote approve) or in the AgentBridge popup.');
}

async function remote(sub, arg) {
  if (sub === 'stop') { await admin('POST', '/stop').catch(() => {}); return console.log('Remote service stopped.'); }
  let st = await ensureDaemon();
  switch (sub) {
    case 'on': {
      st = await admin('POST', '/enable', { on: true });
      process.stdout.write('Starting the tunnel');
      for (let i = 0; i < 60 && !st.link && st.tunnel.status !== 'error'; i++) { await sleep(500); process.stdout.write('.'); st = await admin('GET', '/status'); }
      process.stdout.write('\n');
      return showLink(st);
    }
    case 'off':
      await admin('POST', '/enable', { on: false });
      return console.log('Remote access is off. The tunnel is closed and phones are disconnected.');
    case 'link': return showLink(st);
    case 'new-link':
      st = await admin('POST', '/rotate');
      console.log('New secret made. The old link no longer works; approved phones stay approved.');
      return showLink(st);
    case 'approve': case 'deny': {
      const p = arg ? st.pending.find((x) => x.code === arg) : st.pending.length === 1 ? st.pending[0] : null;
      if (!p) {
        if (!st.pending.length) return console.log('No phone is waiting to pair. Open the link on the phone first.');
        return console.log(`Several phones are waiting; give the code shown on the phone:\n${st.pending.map((x) => `  ${x.code}  ${x.name}`).join('\n')}`);
      }
      await admin('POST', `/${sub}`, { id: p.id });
      return console.log(`${sub === 'approve' ? 'Approved' : 'Denied'}: ${p.name} (code ${p.code}).`);
    }
    case 'devices':
      if (!st.devices.length) return console.log('No approved phones.');
      return console.log(st.devices.map((d) => `  ${d.name.padEnd(28)} ${d.id}  last used ${ago(d.lastSeen)}`).join('\n'));
    case 'revoke': {
      const d = st.devices.find((x) => x.id === arg || x.name.toLowerCase() === String(arg || '').toLowerCase());
      if (!d) return console.log('No such phone. See: bridge remote devices');
      await admin('POST', '/revoke', { id: d.id });
      return console.log(`Revoked ${d.name}.`);
    }
    case 'status': case undefined: {
      console.log(`Remote access: ${st.enabled ? 'on' : 'off'}   tunnel: ${st.tunnel.status}${st.tunnel.error ? ` (${st.tunnel.error})` : ''}`);
      console.log(`Sessions: ${st.sessions.length ? '' : 'none (Claude Code sessions appear after their next turn)'}`);
      for (const s of st.sessions) console.log(`  ${s.title.padEnd(32)} ${s.status}`);
      if (st.pending.length) console.log(`Waiting to pair: ${st.pending.map((p) => `${p.name} (code ${p.code})`).join(', ')}  → bridge remote approve <code>`);
      console.log(`Approved phones: ${st.devices.length}`);
      if (st.link) console.log(`Link: ${st.link}`);
      return;
    }
    default:
      console.error(`Unknown: bridge remote ${sub}`);
      process.exit(2);
  }
}

async function web(sub, arg, arg2) {
  let st = sub === 'on' ? await ensureDaemon({ web: true }) : await ensureDaemon();
  if (!st.web) throw new Error('an older remote service is running; run `bridge web on` to replace it');
  const show = () => {
    const w = st.web;
    console.log(`Web connector: ${w.enabled ? 'on' : 'off'}${w.address ? `   address: ${w.address} (yours)` : ''}`);
    if (w.url) console.log(`\nAdd this as a custom MCP connector in your chat app (sign-in: OAuth):\n  ${w.url}\n`);
    else if (w.enabled) console.log(`Tunnel: ${st.tunnel.status}${st.tunnel.error ? ` (${st.tunnel.error})` : ''}`);
    console.log(`Full control: ${w.full ? 'on' : 'off'}`);
    for (const f of w.folders) console.log(`Shared folder (${w.autoEdit?.includes(f) ? 'changes files without asking' : 'asks before each change'}): ${f}`);
    for (const p of w.pending) console.log(`Waiting: ${p.name} (${p.host}), code ${p.code}  → bridge web approve ${p.code}`);
    for (const c of w.connections) console.log(`Connected: ${c.name} (${c.host})  ${c.id}  last used ${ago(c.lastSeen)}`);
  };
  switch (sub) {
    case 'on':
      for (let i = 0; i < 120 && !st.web.url && st.tunnel.status === 'starting'; i++) { await sleep(500); st = await admin('GET', '/status'); }
      return show();
    case 'off':
      await admin('POST', '/web/enable', { on: false });
      return console.log('The web connector is off. Chat apps stay approved for when you turn it on again.');
    case 'url':
      if (!arg) { console.error('Give your address (https://bridge.example.com), or auto for the free one.'); process.exit(2); }
      st = await admin('POST', '/web/url', { url: arg === 'auto' ? '' : arg });
      return show();
    case 'full':
      if (!['on', 'off'].includes(arg)) { console.error('bridge web full on | off'); process.exit(2); }
      st = await admin('POST', '/web/full', { on: arg === 'on' });
      return show();
    case 'folder':
      if (!['add', 'remove', 'auto', 'ask'].includes(arg) || !arg2) { console.error('bridge web folder add | remove | auto | ask <path>'); process.exit(2); }
      st = await admin('POST', '/web/folders', ['add', 'remove'].includes(arg) ? { [arg]: path.resolve(arg2) } : { auto: { folder: path.resolve(arg2), on: arg === 'auto' } });
      return show();
    case 'approve': case 'deny': {
      const p = arg ? st.web.pending.find((x) => x.code === arg) : st.web.pending.length === 1 ? st.web.pending[0] : null;
      if (!p) return console.log(st.web.pending.length ? `Give the code shown on the sign-in page: ${st.web.pending.map((x) => `${x.code} (${x.host})`).join(', ')}` : 'No chat app is waiting to connect.');
      await admin('POST', `/web/${sub}`, { id: p.id });
      return console.log(`${sub === 'approve' ? 'Allowed' : 'Denied'}: ${p.name} (${p.host}, code ${p.code}).`);
    }
    case 'remove': {
      const hits = st.web.connections.filter((c) => c.id === arg || c.name.toLowerCase() === String(arg || '').toLowerCase());
      if (hits.length !== 1) return console.log(hits.length ? 'Several match; use the id from: bridge web status' : 'No such connection. See: bridge web status');
      await admin('POST', '/web/remove', { id: hits[0].id });
      return console.log(`Disconnected ${hits[0].name}.`);
    }
    case 'status': case undefined: return show();
    default:
      console.error(`Unknown: bridge web ${sub}`);
      process.exit(2);
  }
}

if (cmd === 'run') await run(rest[0], rest.slice(1));
else if (cmd === 'remote') await remote(rest[0], rest[1]).catch((e) => { console.error(`bridge: ${e.message}`); process.exit(1); });
else if (cmd === 'autostart' && ['on', 'off'].includes(rest[0])) {
  const file = setAutostart(rest[0] === 'on');
  console.log(rest[0] === 'on' ? `The server will start when you log in (${file}).` : `The server no longer starts when you log in (removed ${file}).`);
} else if (cmd === 'web') await web(rest[0], rest[1], rest[2]).catch((e) => { console.error(`bridge: ${e.message}`); process.exit(1); });
else {
  console.log(`Usage:
  bridge run <agent> [args...]   start an agent you can also drive from your phone, e.g. bridge run claude
  bridge remote on|off           turn remote access on (prints the link + QR) or off
  bridge remote status|link|devices|approve [code]|deny [code]|revoke <name>|new-link|stop
  bridge autostart on|off        start the server when you log in
  bridge web on|off|status       let Claude.ai, ChatGPT or Gemini in the browser use your Chrome
  bridge web url <address>|auto, approve [code], deny [code], remove <name>
  bridge web full on|off, folder add|remove|auto|ask <path>`);
  process.exit(cmd ? 2 : 0);
}
