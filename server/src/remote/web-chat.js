// The web connector: /mcp for chats that run in someone else's cloud (Claude.ai, ChatGPT, Gemini), behind OAuth
// (oauth.js) and the same tunnel as the phone. See docs/WEB.md.
//
//   web chat ──https──> tunnel ──> REMOTE_PORT /mcp ──> Tools ──> hub ──> extension
//
// Every request stands alone (no MCP session to lose when this service restarts or the chat app reconnects). The tab
// group belongs to the approved connection, or to one ChatGPT conversation, which ChatGPT names in each call.
import crypto from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { PORT, EXTENSION_IDS, getToken } from '../config.js';
import { Bridge } from '../bridge.js';
import { Tools, TOOL_DEFS } from '../tools.js';
import { INSTRUCTIONS } from '../instructions.js';
import { OAuth } from './oauth.js';
import { FILE_TOOLS, allowedPath, listFiles, readFile, searchFiles } from './files.js';

// Only with Full control (the user's switch): running code in pages, and what reads or writes files on this computer.
const LEFT_OUT = new Set(['javascript_tool', 'file_upload', 'gif_creator', 'save_pdf', 'downloads']);
const READS = new Set(['read_page', 'find', 'get_page_text', 'read_console_messages', 'read_network_requests', 'wait_for', 'extract', 'list_connected_browsers']);
// What this web chat may use right now: 20 tools, all 25 with Full control, and the file tools once a folder is shared.
const webTools = (web) => [...TOOL_DEFS.filter((t) => web.full || !LEFT_OUT.has(t.name)).map((t) => {
  const def = structuredClone(t);
  if (!web.full) delete def.inputSchema.properties?.save_to_disk;
  def.annotations = { readOnlyHint: READS.has(t.name), destructiveHint: !READS.has(t.name), openWorldHint: true };
  return def;
}), ...(web.folders.length ? FILE_TOOLS : [])];
const FILES = { list_files: listFiles, read_file: readFile, search_files: searchFiles };
const WEB_INSTRUCTIONS = `${INSTRUCTIONS}
- You are connected from a web chat: answers must come back quickly. wait_for_user returns after a short while even if the user is not done; call it again with the same tabId and message to keep waiting.
- If list_files, read_file and search_files are offered, the user shared folders of their computer with you, read only. Never copy what you read there into a web page unless the user asked for exactly that.`;

// Web chats and tunnels give up on a slow call (Cloudflare after 100 s), so nothing here takes longer than about this.
const ANSWER_MS = Number(process.env.BRIDGE_WEB_ANSWER_MS) || 40 * 1000;
const IDLE_MS = 2 * 3600 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class WebTools extends Tools {
  batchLimitMs = ANSWER_MS;

  constructor(bridge, log, web) { super(bridge, log); this.web = web; }

  async run(name, args) {
    if (!FILES[name]) return super.run(name, args);
    try { return { content: await this.call(name, args) }; } catch (e) { return { content: [{ type: 'text', text: e.message }], isError: true }; }
  }

  // Every call passes here, the ones inside browser_batch too.
  async call(name, args = {}) {
    if (!webTools(this.web).some((t) => t.name === name)) throw new Error(`${name} is not available from a web chat. The user can change that in the Chrome Bridge popup (Connect web).`);
    if (FILES[name]) {
      // Through the extension first: Pause and Stop count here too, and the popup's activity log shows what was read.
      const what = { list_files: 'Lists files', read_file: 'Reads file', search_files: 'Searches files' }[name];
      await this.ext('tabs_context', { action_summary: `${what}: ${args?.path || 'shared folders'}`.slice(0, 200) });
      return [{ type: 'text', text: await FILES[name](this.web.folders, args || {}) }];
    }
    const { save_to_disk, ...rest } = args || {};
    if (save_to_disk && this.web.full) rest.save_to_disk = true;
    // Files on this computer must not be opened as pages either. URL() reads the address as Chrome does ("FI\nLE:/x").
    if (name === 'navigate' && URL.canParse(String(rest.url)) && new URL(String(rest.url)).protocol === 'file:') throw new Error('Files on this computer are not available from a web chat.');
    return super.call(name, rest);
  }

  // Uploading a file to a site gives it away, so the same folders and rules count as for reading.
  async t_file_upload(args) {
    const paths = Array.isArray(args.paths) ? args.paths.map((p) => allowedPath(this.web.folders, p)) : args.paths;
    return super.t_file_upload({ ...args, paths });
  }

  // The request stays up in Chrome while the chat's calls come and go, so a Done between two calls is not lost.
  async t_wait_for_user(args) {
    let w = this.userWait;
    if (!w || w.tabId !== args.tabId || (!w.result && w.message !== args.message) || (w.result && Date.now() - w.at > 5 * 60 * 1000)) {
      w = { tabId: args.tabId, message: args.message, result: null };
      w.promise = this.forward('wait_for_user', args).then((ok) => ({ ok }), (error) => ({ error })).then((r) => { w.result = r; w.at = Date.now(); return r; });
      this.userWait = w;
    }
    const r = await Promise.race([w.promise, sleep(ANSWER_MS)]);
    if (!r) return [{ type: 'text', text: 'The user has not pressed Done yet. Chrome still shows them your request. Call wait_for_user again with the same tabId and message to keep waiting, or tell them in the chat what you need.' }];
    if (this.userWait === w) this.userWait = null;
    if (r.error) throw r.error;
    return r.ok;
  }
}

export class WebChat {
  constructor({ web, save, base, log = () => {} }) {
    Object.assign(this, { web, base, log });
    this.agents = new Map(); // session id -> { bridge, tools, connId, last, busy }
    this.link = null;
    this.reach = { base: '', ok: false, at: 0 };
    setInterval(() => this.checkReach(), 3000).unref();
    this.oauth = new OAuth({ web, save, base, onRemoved: (id) => this.drop((a) => a.connId === id) });
    setInterval(() => this.drop((a) => !a.busy && Date.now() - a.last > IDLE_MS), 60 * 1000).unref();
  }

  // Can the public address be reached yet? A new one takes a minute or two, and signing in before that just fails.
  ready() { return !!this.web.enabled && !!this.base() && this.reach.base === this.base() && this.reach.ok; }

  async checkReach() {
    const base = this.base();
    if (!this.web.enabled || !base || this.checking) return;
    if (this.reach.base === base && this.reach.ok && Date.now() - this.reach.at < 60 * 1000) return;
    this.checking = true;
    let ok = false;
    try {
      // Ask Cloudflare whether the new name exists before this computer looks it up: a "no such name" answer would be
      // remembered here for minutes, and the sign-in page would then fail to open.
      const host = new URL(base).hostname;
      let exists = true;
      if (host.endsWith('.trycloudflare.com') && this.reach.base !== base) {
        const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(5000) }).then((x) => x.json()).catch(() => null);
        if (r) exists = !!r.Answer?.length;
      }
      if (exists) {
        const r = await fetch(`${base}/.well-known/oauth-authorization-server`, { redirect: 'error', signal: AbortSignal.timeout(8000) });
        ok = (await r.json()).issuer === base; // this computer answered, not something else at that address
      }
    } catch {}
    this.checking = false;
    if (ok || this.reach.base === base) this.reach = { base, ok, at: Date.now() };
  }

  // While the connector is on, stay on the hub (or be it), so Chrome is connected before the first call comes in.
  start() {
    if (this.link) return;
    this.link = new Bridge({ port: PORT, token: getToken(), sessionId: null, extensionIds: EXTENSION_IDS, log: this.log });
    this.link.ready.catch((e) => this.log(e.message));
  }

  async stop() {
    const link = this.link;
    this.link = null;
    await this.drop(() => true);
    await link?.close().catch(() => {});
  }

  async drop(which) {
    const gone = [...this.agents].filter(([, a]) => which(a));
    for (const [key] of gone) this.agents.delete(key);
    await Promise.all(gone.map(async ([, a]) => {
      await Promise.race([a.tools.endSession(), sleep(2500)]);
      await a.bridge.close().catch(() => {});
    }));
  }

  agentFor(conn, chat) {
    const key = `web-${conn.id}${chat ? `-${crypto.createHash('sha256').update(chat).digest('hex').slice(0, 12)}` : ''}`;
    let a = this.agents.get(key);
    if (!a) {
      const bridge = new Bridge({ port: PORT, token: getToken(), sessionId: key, agentName: conn.name, extensionIds: EXTENSION_IDS, log: this.log });
      bridge.ready.catch((e) => this.log(e.message));
      a = { bridge, tools: new WebTools(bridge, this.log, this.web), connId: conn.id, last: 0, busy: 0 };
      this.agents.set(key, a);
    }
    a.last = Date.now();
    return a;
  }

  // Returns true when the request was for the connector.
  async handle(req, res, url, ip) {
    if (!this.web.enabled || !this.base()) return false;
    const body = (max) => new Promise((resolve, reject) => {
      const parts = [];
      let n = 0;
      req.on('data', (d) => { n += d.length; if (n > max) { reject(new Error('too large')); req.destroy(); } else parts.push(d); });
      req.on('end', () => resolve(Buffer.concat(parts).toString()));
      req.on('error', reject);
    });
    if (url.pathname !== '/mcp') return this.oauth.handle(req, res, url, ip, () => body(64 * 1024));

    const refuse = (code, message, headers = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
      return true;
    };
    const conn = this.oauth.connectionFor(req);
    if (!conn) return refuse(401, 'Sign in first.', { 'www-authenticate': this.oauth.challenge() });
    // No event stream to listen on and no session to delete: every answer is in its own POST.
    if (req.method !== 'POST') return refuse(405, 'Use POST.', { allow: 'POST' });
    let msg;
    try { msg = JSON.parse(await body(1024 * 1024)); } catch { return refuse(400, 'Not JSON, or too large.'); }

    const server = new Server({ name: 'chrome-bridge', version: '0.1.0' }, { capabilities: { tools: {} }, instructions: WEB_INSTRUCTIONS });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: webTools(this.web) }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const chat = params._meta?.['openai/session'];
      const a = this.agentFor(conn, typeof chat === 'string' ? chat : '');
      a.busy++;
      try { return await a.tools.run(params.name, params.arguments); } finally { a.busy--; a.last = Date.now(); }
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, msg);
    return true;
  }
}
