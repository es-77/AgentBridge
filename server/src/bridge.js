// The link between MCP server processes and the Chrome extension(s).
//
// Every Claude Code session starts its own MCP server process. The first one to bind 127.0.0.1:<port>
// becomes the HUB: extensions connect to it, and so do the later MCP processes (CLIENTS), which relay
// their calls through it. If the hub exits, a client takes over the port and the extensions reconnect.

import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Raised whenever the hub learns something new (v2: POST /session-status for the hooks; v3: agent names, hook session
// matching; v4: starts remote access for the popup; v6: starts the web connector too). A newer server that joins an older hub asks it to hand over, so an
// update reaches everyone without killing other sessions.
export const HUB_VERSION = Number(process.env.BRIDGE_HUB_VERSION) || 6;

function sameToken(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export class MultipleBrowsersError extends Error {}

export class Bridge {
  constructor({ port, token, sessionId, sessionLabel = '', agentName = 'AI agent', extensionIds = [], log = () => {} }) {
    Object.assign(this, { port, token, sessionId, sessionLabel, agentName, log });
    this.extensionOrigins = new Set(extensionIds.map((id) => `chrome-extension://${id}`));
    this.mode = null; // 'hub' | 'client'
    this.seq = 0;
    this.pending = new Map(); // id -> { resolve, reject, timer, browserId? }
    this.extensions = new Map(); // browserId -> { ws, info }
    this.clients = new Map(); // ws -> sessionId
    this.sessionBrowser = new Map(); // sessionId -> deviceId of the browser it last used (shown in each popup)
    this.hubSocket = null;
    this.closing = false;
    this.ready = this.start();
  }

  async start() {
    for (let attempt = 0; attempt < 40 && !this.closing; attempt++) {
      try {
        await this.listen();
        this.mode = 'hub';
        this.log(`hub listening on 127.0.0.1:${this.port}`);
        this.startRemote(false);
        return;
      } catch (e) {
        if (e.code !== 'EADDRINUSE') throw e;
      }
      try {
        await this.connectToHub();
        this.mode = 'client';
        this.log(`client of the hub on port ${this.port}`);
        return;
      } catch (e) {
        this.log(`hub connect failed: ${e.message}`);
        await sleep(300 + Math.random() * 700);
      }
    }
    throw new Error(`Could not start or reach the chrome-bridge hub on port ${this.port}.`);
  }

  // ------------------------------------------------------------------ hub side

  // Plain HTTP on the hub port. POST /session-status comes from the Claude Code hooks (src/hook.js) and says
  // whether a session is working, idle or asking the user; every other request gets 426 (use the WebSocket).
  // The token is required, and a custom header means a web page can't send it without a CORS preflight.
  httpRequest(req, res) {
    if (req.method === 'POST' && req.url === '/session-status') {
      if (req.headers['x-bridge-token'] !== this.token) { res.writeHead(403); return res.end(); }
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 4096) req.destroy(); });
      req.on('end', () => {
        try {
          const { sessionId: raw, state, message } = JSON.parse(body);
          if (typeof raw !== 'string' || !['working', 'idle', 'asking'].includes(state)) throw new Error('bad');
          const sessionId = this.hookSession(raw);
          const text = typeof message === 'string' ? message.slice(0, 300) : '';
          for (const { ws } of this.extensions.values()) {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'session-status', sessionId, state, message: text }));
          }
          res.writeHead(204);
        } catch { res.writeHead(400); }
        res.end();
      });
      return;
    }
    res.writeHead(426);
    res.end(`chrome-bridge hub v${HUB_VERSION}\n`);
  }

  // Remote access (src/remote/) runs as its own background process, so it outlives any one session. The hub starts
  // it when remote access was left on, or when the popup's switch turns it on; nothing to run by hand.
  async startRemote(enable, web = false) {
    if (process.env.BRIDGE_REMOTE_AUTOSTART === 'off') return;
    try {
      const { ensureDaemon, remoteWasOn } = await import('./remote/control.js');
      if (enable || web || remoteWasOn()) await ensureDaemon({ enable, web });
    } catch (e) { this.log(`remote access: ${e.message}`); }
  }

  // A hook names a non-Claude session "<agent>:<folder hash>". If the server saw a different folder (Cursor may
  // start it in your home folder) or no agent name, match by folder, then by agent, among connected sessions.
  hookSession(id) {
    const known = new Set([...this.clients.values(), this.mode === 'hub' ? this.sessionId : null].filter(Boolean));
    if (known.has(id) || !id.includes(':')) return id;
    const [agent, ws] = id.split(':');
    const ids = [...known];
    return (ws && ids.find((k) => k.endsWith(`:${ws}`))) || ids.find((k) => k === `${agent}:`) || id;
  }

  listen() {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.httpRequest(req, res));
      const wss = new WebSocketServer({
        server,
        maxPayload: 64 * 1024 * 1024,
        // Web pages always send an Origin, so they are refused. Allowed: our own extension (its fixed ID) and
        // local Node clients (no Origin, must present the token from server/.bridge-token).
        verifyClient: ({ origin }) => !origin || this.extensionOrigins.has(origin),
      });
      wss.on('error', () => {}); // ws re-emits server errors (EADDRINUSE); handled by the reject below
      server.once('error', (e) => { wss.close(); reject(e); });
      server.listen(this.port, '127.0.0.1', () => {
        server.removeAllListeners('error');
        server.on('error', (e) => this.log(`server error: ${e.message}`));
        wss.on('connection', (ws, req) => this.onConnection(ws, req.headers.origin || ''));
        this.server = server;
        this.wss = wss;
        resolve();
      });
    });
  }

  onConnection(ws, origin) {
    let role = null;
    const helloTimer = setTimeout(() => ws.close(4001, 'no hello'), 5000);
    ws.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!role) {
        // The extension is trusted by its Origin (fixed extension ID, no login); MCP clients by the local token file.
        const trusted = msg.type === 'hello' && (msg.role === 'extension'
          ? this.extensionOrigins.has(origin)
          : !origin && sameToken(msg.token, this.token));
        if (!trusted) {
          ws.send(JSON.stringify({ type: 'error', error: 'Not allowed: unknown extension or wrong token.' }));
          return ws.close(4003, 'not allowed');
        }
        clearTimeout(helloTimer);
        role = msg.role;
        if (role === 'extension') {
          // Two Chromes with the same name would be impossible to tell apart when Claude asks; add a short id.
          let name = String(msg.name || 'Chrome').slice(0, 40);
          if ([...this.extensions.values()].some((e) => e.info.deviceId !== msg.browserId && e.info.name === name)) {
            name = `${name} (${String(msg.browserId).slice(0, 4)})`;
          }
          const info = {
            deviceId: msg.browserId, name, osPlatform: msg.platform, version: msg.version, connectedAt: Date.now(),
          };
          const old = this.extensions.get(msg.browserId);
          if (old) try { old.ws.close(4000, 'replaced'); } catch {}
          this.extensions.set(msg.browserId, { ws, info });
          ws.send(JSON.stringify({ type: 'welcome' }));
          this.broadcastSessions();
          this.log(`browser connected: ${info.name} (${info.deviceId})`);
        } else if (role === 'client') {
          this.clients.set(ws, msg.sessionId);
          ws.send(JSON.stringify({ type: 'welcome', hubVersion: HUB_VERSION }));
          this.broadcastSessions();
        } else {
          ws.close(4002, 'unknown role');
        }
        return;
      }
      if (role === 'extension') {
        if (msg.type === 'result') this.settle(msg);
        else if (msg.type === 'config') {
          // The user's settings from the extension's settings page (upload rules, screenshots, wait times).
          for (const e of this.extensions.values()) if (e.ws === ws) e.config = msg.config || {};
        }
        else if (msg.type === 'remote-start') this.startRemote(true); // the popup's Remote access switch
        else if (msg.type === 'web-start') this.startRemote(false, true); // the popup's Connect web switch
      } else if (role === 'client') {
        if (msg.type === 'call') {
          try {
            const result = await this.hubCall(msg.sessionId, msg.browserId, msg.tool, msg.args, msg.timeoutMs, msg.label, msg.agent);
            ws.send(JSON.stringify({ type: 'result', id: msg.id, ok: true, result }));
          } catch (e) {
            ws.send(JSON.stringify({ type: 'result', id: msg.id, ok: false, error: e.message, multiple: e instanceof MultipleBrowsersError }));
          }
        } else if (msg.type === 'step-down') {
          if (Number(msg.version) > HUB_VERSION) this.stepDown(msg.version);
        } else if (msg.type === 'list') {
          ws.send(JSON.stringify({ type: 'result', id: msg.id, ok: true, result: this.browserList() }));
        } else if (msg.type === 'config') {
          try {
            ws.send(JSON.stringify({ type: 'result', id: msg.id, ok: true, result: this.pickBrowser(msg.browserId).config || {} }));
          } catch (e) {
            ws.send(JSON.stringify({ type: 'result', id: msg.id, ok: false, error: e.message, multiple: e instanceof MultipleBrowsersError }));
          }
        }
      }
    });
    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (role === 'extension') {
        for (const [id, e] of this.extensions) {
          if (e.ws === ws) {
            this.extensions.delete(id);
            for (const [pid, p] of this.pending) {
              if (p.browserId === id) { clearTimeout(p.timer); this.pending.delete(pid); p.reject(new Error('The browser disconnected during the call.')); }
            }
          }
        }
      }
      if (role === 'client') {
        const sid = this.clients.get(ws);
        this.clients.delete(ws);
        // A restarted server for the same Claude session may already be connected again: then the session goes on.
        if (sid !== this.sessionId && ![...this.clients.values()].includes(sid)) {
          this.endSessionInBrowsers(sid);
          this.sessionBrowser.delete(sid);
        }
        this.broadcastSessions();
      }
    });
    ws.on('error', () => {});
  }

  // A Claude session went away (exited or was killed): let each browser stop any wait_for_user banner it shows for
  // that session and tidy its group. Nobody waits for the answer.
  endSessionInBrowsers(sessionId) {
    if (!sessionId) return;
    for (const { ws } of this.extensions.values()) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'call', id: `end${++this.seq}`, sessionId, tool: 'end_session', args: {} }));
    }
  }

  broadcastSessions() {
    const sessions = [...new Set([this.sessionId, ...this.clients.values()])].filter(Boolean); // the web connector's standing link has no session
    for (const { ws, info } of this.extensions.values()) {
      const using = sessions.filter((s) => this.sessionBrowser.get(s) === info.deviceId);
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'sessions', sessions, using }));
    }
  }

  browserList() {
    return [...this.extensions.values()].map((e) => e.info);
  }

  pickBrowser(browserId) {
    if (browserId) {
      const ext = this.extensions.get(browserId);
      if (!ext) throw new Error(`The selected browser (${browserId}) is not connected. Call list_connected_browsers.`);
      return ext;
    }
    if (this.extensions.size === 0) {
      throw new Error('No browsers are connected. Open Chrome with the Chrome Bridge extension loaded and not paused (see README.md).');
    }
    if (this.extensions.size > 1) {
      const list = this.browserList().map((b) => `- "${b.name}"`).join('\n');
      throw new MultipleBrowsersError(`${this.extensions.size} Chrome browsers have Chrome Bridge connected:\n${list}\nAsk the user which one to use (each Chrome shows its name at the top of the Chrome Bridge popup, and the user can rename it there), then call select_browser with that name. Do not pick one yourself.`);
    }
    return [...this.extensions.values()][0];
  }

  hubCall(sessionId, browserId, tool, args, timeoutMs = 60000, label = '', agent = '') {
    const ext = this.pickBrowser(browserId);
    if (this.sessionBrowser.get(sessionId) !== ext.info.deviceId) {
      this.sessionBrowser.set(sessionId, ext.info.deviceId);
      this.broadcastSessions();
    }
    const id = `h${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The browser did not answer "${tool}" within ${Math.round(timeoutMs / 1000)} s. A JavaScript dialog or a frozen page may be blocking it.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, browserId: ext.info.deviceId });
      ext.ws.send(JSON.stringify({ type: 'call', id, sessionId, label, agent, tool, args }));
    });
  }

  settle(msg) {
    const p = this.pending.get(msg.id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(msg.multiple ? new MultipleBrowsersError(msg.error) : new Error(msg.error));
  }

  // A newer server asked for the port. Wait until no call is running (a session may be waiting for the user),
  // then close everything and rejoin; the newer server, retrying sooner, becomes the hub.
  async stepDown(version) {
    if (this.steppingDown || this.mode !== 'hub') return;
    this.steppingDown = true;
    this.log(`a newer hub (v${version}) is available; handing over once idle`);
    for (let t = 0; t < 600 && this.pending.size; t++) await sleep(1000);
    this.mode = null;
    for (const c of this.wss?.clients || []) try { c.close(1012, 'newer hub'); } catch {}
    await new Promise((r) => (this.server ? this.server.close(() => r()) : r()));
    this.server = null;
    this.wss = null;
    this.extensions.clear();
    this.clients.clear();
    this.steppingDown = false;
    this.ready = sleep(1500 + Math.random() * 1000).then(() => this.start());
  }

  // ------------------------------------------------------------------ client side

  connectToHub() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}`, { maxPayload: 64 * 1024 * 1024 });
      let welcomed = false;
      ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', role: 'client', token: this.token, sessionId: this.sessionId })));
      ws.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(raw); } catch { return; }
        if (msg.type === 'welcome') {
          welcomed = true;
          this.hubSocket = ws;
          // An older hub (no version means v1) lacks newer features: ask it to hand the port over.
          if ((msg.hubVersion || 1) < HUB_VERSION) {
            this.askedTakeover = true;
            ws.send(JSON.stringify({ type: 'step-down', version: HUB_VERSION }));
          }
          resolve();
        }
        else if (msg.type === 'error') reject(new Error(msg.error));
        else if (msg.type === 'result') this.settle(msg);
      });
      ws.on('error', (e) => { if (!welcomed) reject(e); });
      ws.on('close', () => {
        if (!welcomed) return reject(new Error('hub closed the connection'));
        this.hubSocket = null;
        for (const [id, p] of this.pending) { clearTimeout(p.timer); this.pending.delete(id); p.reject(new Error('The chrome-bridge hub restarted. Retry the call.')); }
        // The server that asked for the hand-over retries first, so it (not another old one) gets the port.
        const wait = this.askedTakeover ? 50 : 200 + Math.random() * 600;
        this.askedTakeover = false;
        if (!this.closing) { this.mode = null; this.ready = sleep(wait).then(() => this.start()); }
      });
    });
  }

  clientRequest(msg, timeoutMs) {
    const id = `c${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`No answer from the hub within ${Math.round(timeoutMs / 1000)} s.`)); }, timeoutMs + 2000);
      this.pending.set(id, { resolve, reject, timer });
      this.hubSocket.send(JSON.stringify({ ...msg, id }));
    });
  }

  // ------------------------------------------------------------------ public API

  async call(browserId, tool, args = {}, timeoutMs = 60000) {
    await this.ready;
    if (this.mode === 'hub') return this.hubCall(this.sessionId, browserId, tool, args, timeoutMs, this.sessionLabel, this.agentName);
    return this.clientRequest({ type: 'call', sessionId: this.sessionId, label: this.sessionLabel, agent: this.agentName, browserId, tool, args, timeoutMs }, timeoutMs);
  }

  // Settings the user chose in the browser's settings page; {} until the extension has sent them.
  async browserConfig(browserId) {
    await this.ready;
    if (this.mode === 'hub') return this.pickBrowser(browserId).config || {};
    return this.clientRequest({ type: 'config', browserId }, 1500);
  }

  async listBrowsers() {
    await this.ready;
    if (this.mode === 'hub') return this.browserList();
    return this.clientRequest({ type: 'list' }, 5000);
  }

  async close() {
    this.closing = true;
    try { this.hubSocket?.close(); } catch {}
    if (this.wss) for (const c of this.wss.clients) try { c.close(1001, 'hub exiting'); } catch {}
    await new Promise((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}
