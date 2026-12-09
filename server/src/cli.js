#!/usr/bin/env node
// The `bridge` command. Remote access lets a phone (any browser, no Claude login) follow and drive agent sessions
// started with `bridge run`. See docs/REMOTE.md.
//
//   bridge run <agent> [args...]     start an agent you can also drive from your phone (bridge run claude)
//   bridge remote on | off           turn remote access on (starts the tunnel, prints the link + QR) or off
//   bridge remote status | link      what is running; the link and QR again
//   bridge remote approve [code]     approve a phone waiting to pair (or use the Chrome Bridge popup)
//   bridge remote deny [code]
//   bridge remote devices            approved phones;  bridge remote revoke <name or id>
//   bridge remote new-link           a new secret: the old link stops working
//   bridge remote stop               stop the remote service
import QRCode from 'qrcode';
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
  console.log('Open it on your phone. The first time, approve the phone here (bridge remote approve) or in the Chrome Bridge popup.');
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

if (cmd === 'run') await run(rest[0], rest.slice(1));
else if (cmd === 'remote') await remote(rest[0], rest[1]).catch((e) => { console.error(`bridge: ${e.message}`); process.exit(1); });
else {
  console.log(`Usage:
  bridge run <agent> [args...]   start an agent you can also drive from your phone, e.g. bridge run claude
  bridge remote on|off           turn remote access on (prints the link + QR) or off
  bridge remote status|link|devices|approve [code]|deny [code]|revoke <name>|new-link|stop`);
  process.exit(cmd ? 2 : 0);
}
