// Sign-in for the web connector: a small OAuth 2.1 server, as the MCP spec asks of a remote server. Web chats
// (Claude.ai, ChatGPT, Gemini, Grok) register themselves, then send the user's browser to /oauth/authorize. There is no
// password: that page shows a code, and the user allows the same code in the AgentBridge popup on this computer.
//
// - PKCE (S256) is required; codes work once and for a minute; the redirect address must match the registered one.
// - Only hashes of tokens and client secrets are stored. Access tokens last an hour, refresh tokens rotate.
// - Who is asking is judged by where the answer is sent (the redirect address), never by the name it gives itself.
import crypto from 'node:crypto';

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const rnd = (n = 32) => crypto.randomBytes(n).toString('base64url');
const same = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const ACCESS_MS = 3600 * 1000;
const PENDING_MS = 5 * 60 * 1000;
const CODE_MS = 60 * 1000;
const GRACE_MS = 60 * 1000; // a refresh whose answer got lost may be repeated for this long
const UNUSED_MS = 90 * 24 * 3600 * 1000;
const MAX_CLIENTS = 100;
const MAX_PENDING = 5;

const HOSTS = [
  [/^(claude\.ai|claude\.com)$/, 'Claude.ai'],
  [/^(chatgpt\.com|chat\.openai\.com)$/, 'ChatGPT'],
  [/(^|\.)google\.com$|^oauth-redirect\.googleusercontent\.com$/, 'Gemini'],
  [/(^|\.)(grok\.com|x\.ai)$/, 'Grok'],
];
const nameOf = (hostname, host = hostname) => HOSTS.find(([re]) => re.test(hostname))?.[1] || host;
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;
function redirectOk(uri) {
  try {
    const u = new URL(uri);
    if (u.hash || u.username || u.password || uri.length > 1000) return false;
    return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.test(u.hostname));
  } catch { return false; }
}
// What the popup and the tab group call it. An unknown site goes by its address.
function whoIs(redirectUri) {
  const { hostname, host } = new URL(redirectUri);
  return { name: nameOf(hostname, host), host };
}

const PAGE_JS = `const m = document.querySelector('main'); const say = (t) => { document.getElementById('st').textContent = t; };
async function poll() {
  try {
    const r = await fetch('/oauth/wait', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: m.dataset.id }) });
    const j = await r.json();
    if (j.to) { say('Going back…'); location.replace(j.to); return; }
    if (j.gone) { say('This request has expired. Close this page and connect again.'); return; }
  } catch {}
  setTimeout(poll, 1500);
}
poll();`;
const CSS = 'body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0c0c0e;color:#f4f4f5;font:15px/1.5 system-ui,sans-serif}main{max-width:380px;margin:16px;padding:28px;border-radius:18px;background:#16161a;border:1px solid #ffffff1a;text-align:center}h1{font-size:19px;margin:0 0 8px}p{color:#a1a1aa;margin:8px 0}b{color:#f4f4f5}.code{font:700 40px/1 ui-monospace,monospace;letter-spacing:8px;color:#fbbf24;margin:22px 0}';
const CSP = `default-src 'none'; script-src 'self'; style-src 'sha256-${crypto.createHash('sha256').update(CSS).digest('base64')}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;

export class OAuth {
  // web: the part of the saved state this owns ({ clients, connections }); save() writes it; base() is the public
  // address; onRemoved(id) tells the connector to drop a connection's open work.
  constructor({ web, save, base, onRemoved = () => {}, onAsk = () => {} }) {
    Object.assign(this, { web, save, base, onRemoved, onAsk });
    // Connections from before a site was known by name.
    for (const c of web.connections) if (c.name === c.host) c.name = nameOf(c.host);
    this.pending = new Map(); // id (known only to the sign-in page) -> request
    this.codes = new Map(); // hash of the code -> what it was given for
    this.registrations = new Map(); // ip -> { n, since }
  }

  clean() {
    const now = Date.now();
    for (const [id, p] of this.pending) if (now - p.at > PENDING_MS) this.pending.delete(id);
    for (const [c, v] of this.codes) if (now > v.until) this.codes.delete(c);
    for (const [ip, r] of this.registrations) if (now - r.since > 3600 * 1000) this.registrations.delete(ip);
    for (const c of this.web.connections.filter((x) => now - x.lastSeen > UNUSED_MS)) this.remove(c.id);
  }

  // ---------------------------------------------------------------- for the popup and the `bridge` command
  list() {
    this.clean();
    return {
      pending: [...this.pending.values()].filter((p) => !p.to).map(({ key, name, host, code, at }) => ({ id: key, name, host, code, at })),
      connections: this.web.connections.map(({ id, name, host, approvedAt, lastSeen }) => ({ id, name, host, approvedAt, lastSeen })),
    };
  }

  answer(key, allow) {
    this.clean();
    const p = [...this.pending.values()].find((x) => x.key === key && !x.to);
    if (!p) return false;
    const to = new URL(p.redirectUri);
    if (allow) {
      const code = rnd();
      this.codes.set(hash(code), { clientId: p.clientId, redirectUri: p.redirectUri, challenge: p.challenge, name: p.name, host: p.host, until: Date.now() + CODE_MS });
      to.searchParams.set('code', code);
    } else to.searchParams.set('error', 'access_denied');
    if (p.state) to.searchParams.set('state', p.state);
    p.to = to.href;
    return true;
  }

  remove(id) {
    const before = this.web.connections.length;
    this.web.connections = this.web.connections.filter((c) => c.id !== id);
    if (this.web.connections.length === before) return false;
    this.save();
    this.onRemoved(id);
    return true;
  }

  // ---------------------------------------------------------------- for /mcp
  connectionFor(req) {
    const m = /^Bearer ([\w-]{20,200})$/i.exec(req.headers.authorization || '');
    if (!m) return null;
    const h = hash(m[1]);
    const c = this.web.connections.find((x) => x.access.some((a) => a.until > Date.now() && same(a.hash, h)));
    if (c) c.lastSeen = Date.now();
    return c || null;
  }

  challenge() {
    return `Bearer resource_metadata="${this.base()}/.well-known/oauth-protected-resource/mcp"`;
  }

  // ---------------------------------------------------------------- HTTP. Returns true when the request was for us.
  async handle(req, res, url, ip, readBody) {
    const base = this.base();
    const json = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify(body));
      return true;
    };
    const err = (code, error, text) => json(code, { error, error_description: text });
    this.clean();
    switch (`${req.method} ${url.pathname}`) {
      case 'GET /.well-known/oauth-protected-resource':
      case 'GET /.well-known/oauth-protected-resource/mcp':
        return json(200, { resource: `${base}/mcp`, resource_name: 'AgentBridge', authorization_servers: [base], bearer_methods_supported: ['header'], scopes_supported: ['browser'] });
      case 'GET /.well-known/oauth-authorization-server':
      case 'GET /.well-known/oauth-authorization-server/mcp':
        return json(200, {
          issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register`,
          response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'], scopes_supported: ['browser'],
        });
      case 'POST /oauth/register': {
        const r = this.registrations.get(ip) || { n: 0, since: Date.now() };
        if (++r.n > 30) return err(429, 'temporarily_unavailable', 'Too many registrations. Try again in an hour.');
        this.registrations.set(ip, r);
        let b;
        try { b = JSON.parse(await readBody()); } catch { b = null; }
        const uris = b?.redirect_uris;
        if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === 'string' && redirectOk(u))) return err(400, 'invalid_redirect_uri', 'redirect_uris must be https addresses.');
        const method = b.token_endpoint_auth_method || 'client_secret_basic';
        if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) return err(400, 'invalid_client_metadata', 'Unsupported token_endpoint_auth_method.');
        const secret = method === 'none' ? '' : rnd();
        const client = { id: rnd(16), secretHash: secret ? hash(secret) : '', redirectUris: uris, at: Date.now() };
        // Full: drop the oldest one that nobody signed in with.
        const used = new Set(this.web.connections.map((c) => c.clientId));
        while (this.web.clients.length >= MAX_CLIENTS) {
          const i = this.web.clients.findIndex((c) => !used.has(c.id));
          if (i < 0) return err(503, 'temporarily_unavailable', 'Too many clients.');
          this.web.clients.splice(i, 1);
        }
        this.web.clients.push(client);
        this.save();
        return json(201, {
          client_id: client.id, client_id_issued_at: Math.floor(client.at / 1000), redirect_uris: uris, token_endpoint_auth_method: method,
          grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
          ...(typeof b.client_name === 'string' ? { client_name: b.client_name.slice(0, 100) } : {}), ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
        });
      }
      case 'GET /oauth/authorize': return this.authorize(res, url.searchParams, ip, base);
      case 'GET /oauth/page.js':
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
        res.end(PAGE_JS);
        return true;
      case 'POST /oauth/wait': {
        let id = '';
        try { id = String(JSON.parse(await readBody()).id); } catch {}
        const p = this.pending.get(id);
        if (!p) return json(200, { gone: true });
        if (p.to) this.pending.delete(id);
        return json(200, p.to ? { to: p.to } : {});
      }
      case 'POST /oauth/token': return this.token(req, new URLSearchParams(await readBody()), json, err);
      default: return false;
    }
  }

  page(res, code, title, html, id = '') {
    res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP, 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AgentBridge</title><style>${CSS}</style></head><body><main data-id="${esc(id)}"><h1>${esc(title)}</h1>${html}</main>${id ? '<script src="/oauth/page.js"></script>' : ''}</body></html>`);
    return true;
  }

  authorize(res, q, ip, base) {
    const client = this.web.clients.find((c) => c.id === q.get('client_id'));
    const redirectUri = q.get('redirect_uri') || (client?.redirectUris.length === 1 ? client.redirectUris[0] : '');
    // Until the client and its address are known to match, never redirect: show the problem here.
    if (!client) return this.page(res, 400, 'Unknown app', '<p>Remove the AgentBridge connector in your chat app and add it again.</p>');
    if (!client.redirectUris.includes(redirectUri)) return this.page(res, 400, 'Wrong return address', '<p>The address to go back to is not the one this app registered.</p>');
    const back = (error, text) => {
      const to = new URL(redirectUri);
      to.searchParams.set('error', error);
      to.searchParams.set('error_description', text);
      if (q.get('state')) to.searchParams.set('state', q.get('state'));
      res.writeHead(302, { location: to.href, 'cache-control': 'no-store' });
      res.end();
      return true;
    };
    if (q.get('response_type') !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported.');
    const challenge = q.get('code_challenge') || '';
    if (q.get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(challenge)) return back('invalid_request', 'PKCE with S256 is required.');
    const resource = q.get('resource');
    if (resource && ![base, `${base}/mcp`].includes(resource.replace(/\/$/, ''))) return back('invalid_target', 'This is not the address of this AgentBridge.');
    const waiting = [...this.pending.values()].filter((p) => !p.to);
    if (waiting.length >= MAX_PENDING || waiting.filter((p) => p.ip === ip).length >= 3) return this.page(res, 429, 'Too many requests', '<p>Several sign-ins are already waiting. Answer them in the AgentBridge popup, or try again in 5 minutes.</p>');
    const { name, host } = whoIs(redirectUri);
    let code;
    do { code = String(crypto.randomInt(1000, 10000)); } while (waiting.some((p) => p.code === code));
    const id = rnd();
    this.pending.set(id, { key: rnd(9), name, host, code, ip, clientId: client.id, redirectUri, challenge, state: q.get('state') || '', at: Date.now(), to: '' });
    this.onAsk({ name, code });
    return this.page(res, 200, `Connect ${name} to your Chrome?`,
      `<p>It will be able to see and use websites in the Chrome on your computer, with your logins.${this.web.full ? ' <b>Full control is on:</b> it can also run code in pages.' : ''}${this.web.folders.length ? ` It can read the ${this.web.folders.length} folder${this.web.folders.length === 1 ? '' : 's'} you shared${this.web.autoEdit.length ? ', and change files without asking in some of them' : ', and suggest changes to files'}.` : ''}</p><div class="code">${code}</div><p>On that computer, press <b>Allow</b> in the <b>AgentBridge</b> panel that opens (or in its popup), if it shows this same code.</p><p>Returns to <b>${esc(host)}</b></p><p id="st">Waiting for you…</p>`, id);
  }

  token(req, b, json, err) {
    let clientId = b.get('client_id') || '';
    let secret = b.get('client_secret') || '';
    const basic = /^Basic (.+)$/i.exec(req.headers.authorization || '');
    if (basic) {
      const raw = Buffer.from(basic[1], 'base64').toString();
      const i = raw.indexOf(':');
      try { clientId = decodeURIComponent(raw.slice(0, i)); secret = decodeURIComponent(raw.slice(i + 1)); } catch { clientId = ''; }
    }
    const client = this.web.clients.find((c) => c.id === clientId);
    if (!client || (client.secretHash && !same(client.secretHash, hash(secret)))) return err(401, 'invalid_client', 'Unknown client or wrong secret.');
    const now = Date.now();
    const issue = (c) => {
      const access = rnd();
      const refresh = rnd();
      c.access = [...c.access.filter((a) => a.until > now), { hash: hash(access), until: now + ACCESS_MS }].slice(-5);
      c.refresh = [...c.refresh.filter((r) => r.until > now), { hash: hash(refresh), until: now + UNUSED_MS }].slice(-5);
      c.lastSeen = now;
      this.save();
      return json(200, { access_token: access, token_type: 'Bearer', expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: 'browser' });
    };
    if (b.get('grant_type') === 'authorization_code') {
      const key = hash(b.get('code') || '');
      const c = this.codes.get(key);
      this.codes.delete(key); // works once, right or wrong
      const proof = crypto.createHash('sha256').update(b.get('code_verifier') || '').digest('base64url');
      if (!c || c.until < now || c.clientId !== clientId || (b.has('redirect_uri') && b.get('redirect_uri') !== c.redirectUri) || !same(proof, c.challenge)) return err(400, 'invalid_grant', 'The code is wrong, used or expired.');
      // The same app signing in again replaces its old connection.
      for (const old of this.web.connections.filter((x) => x.clientId === clientId)) this.remove(old.id);
      const conn = { id: rnd(9), clientId, name: c.name, host: c.host, approvedAt: now, lastSeen: now, access: [], refresh: [] };
      this.web.connections.push(conn);
      return issue(conn);
    }
    if (b.get('grant_type') === 'refresh_token') {
      const h = hash(b.get('refresh_token') || '');
      const c = this.web.connections.find((x) => x.clientId === clientId && x.refresh.some((r) => r.until > now && same(r.hash, h)));
      if (!c) return err(400, 'invalid_grant', 'The refresh token is wrong or expired.');
      for (const r of c.refresh) if (r.hash === h) r.until = Math.min(r.until, now + GRACE_MS);
      return issue(c);
    }
    return err(400, 'unsupported_grant_type', 'Use authorization_code or refresh_token.');
  }
}
