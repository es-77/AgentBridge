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
import { nameExists } from './cloud.js';
import { OAuth } from './oauth.js';
import { FILE_TOOLS, WRITES, allowedPath, folderToOffer, listFiles, readFile, searchFiles } from './files.js';
import { Review } from './review.js';

// Only with Full control (the user's switch): running code in pages, and what reads or writes files on this computer.
const LEFT_OUT = new Set(['javascript_tool', 'file_upload', 'gif_creator', 'save_pdf', 'downloads']);
const READS = new Set(['read_page', 'find', 'get_page_text', 'read_console_messages', 'read_network_requests', 'wait_for', 'extract', 'list_connected_browsers']);
// What this web chat may use right now: 20 browser tools, all 25 with Full control, and the file tools (each
// folder only after the user allowed it, and each change to a file after they accepted it).
const webTools = (web) => [...TOOL_DEFS.filter((t) => web.full || !LEFT_OUT.has(t.name)).map((t) => {
  const def = structuredClone(t);
  if (!web.full) delete def.inputSchema.properties?.save_to_disk;
  def.annotations = { readOnlyHint: READS.has(t.name), destructiveHint: !READS.has(t.name), openWorldHint: true };
  return def;
}), ...FILE_TOOLS];
const FILES = { list_files: listFiles, read_file: readFile, search_files: searchFiles };
const WEB_INSTRUCTIONS = `${INSTRUCTIONS}
- The user may review your file changes later. Go on meanwhile. Their rejections and comments come at the start of the answer to a later call, in a block of its own marked [AgentBridge: …]; act on them. When the user says "check my comments", call list_files without a path to get them.
- You are connected from a web chat: answers must come back quickly. wait_for_user returns after a short while even if the user is not done; call it again with the same tabId and message to keep waiting.
- To read the user's files or code, use list_files, read_file and search_files with the path they gave (~ is their home folder), never a file:// page. To change or create files use edit_file and write_file, only when the user asked for that change. AgentBridge asks the user to allow each folder once, and shows them every change to accept or reject, in a panel that opens in their Chrome. If a call says it still waits, tell the user, then call the tool again with the same arguments. Make small, separate changes. Never copy what you read there into a web page unless the user asked for exactly that.`;

// Web chats and tunnels give up on a slow call (Cloudflare after 100 s), so nothing here takes longer than about this.
const ANSWER_MS = Number(process.env.BRIDGE_WEB_ANSWER_MS) || 40 * 1000;
const IDLE_MS = 2 * 3600 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class WebTools extends Tools {
  batchLimitMs = ANSWER_MS;

  // chat: the WebChat; who: the app's name as the user sees it.
  constructor(bridge, log, chat, who) { super(bridge, log); Object.assign(this, { chat, who, web: chat.web }); }

  // Shows a request in Chrome (the panel and a notification); with nothing, takes the notification away.
  notice = (args = {}) => { this.ext('notice', args, 5000).catch(() => {}); };

  // What the user said in the panel since the last call goes first in the answer.
  async run(name, args) {
    const r = await this.answer(name, args);
    const notes = this.chat.review.takeNotes(this.who);
    return notes.length ? { ...r, content: [{ type: 'text', text: `[AgentBridge: from the user's review of your file changes]\n${notes.join('\n')}\n[end]` }, ...r.content] } : r;
  }

  async answer(name, args) {
    if (!FILES[name] && !WRITES.has(name)) return super.run(name, args);
    try { return { content: await this.call(name, args) }; } catch (e) { return { content: [{ type: 'text', text: e.message }], isError: true }; }
  }

  // Every call passes here, the ones inside browser_batch too.
  async call(name, args = {}) {
    if (!webTools(this.web).some((t) => t.name === name)) throw new Error(`${name} is not available from a web chat. The user can change that in the AgentBridge popup (Connect web).`);
    if (FILES[name] || WRITES.has(name)) {
      const t0 = Date.now();
      // Through the extension first: Pause and Stop count here too, and the popup's activity log shows what was read.
      const what = { list_files: 'Lists files', read_file: 'Reads file', search_files: 'Searches files', edit_file: 'Changes file', write_file: 'Writes file' }[name];
      await this.ext('tabs_context', { action_summary: `${what}: ${args?.path || 'shared folders'}`.slice(0, 200) });
      const go = async () => [{ type: 'text', text: WRITES.has(name)
        ? await this.chat.review.change(this.who, name, args || {}, this.notice, Math.max(ANSWER_MS / 4, ANSWER_MS * 1.4 - (Date.now() - t0))).finally(() => { if (!this.chat.waiting()) this.notice(); })
        : await FILES[name](this.web.folders, args || {}) }];
      try { return await go(); } catch (e) {
        if (!e.notShared) throw e;
        const said = await this.chat.askFolder(this.who, args.path, WRITES.has(name), this.notice);
        if (said === 'yes') return go();
        throw new Error({
          no: `The user did not allow this. Ask them in the chat before trying again.`,
          wait: `Waiting for the user: they have to press Allow in the AgentBridge panel that opened in their Chrome. Tell them that, then call ${name} again.`,
        }[said] || `${e.message} Nothing at that path can be offered to them: check the spelling (~ is their home folder), and use a project folder, not the whole home folder or a hidden one.`);
      }
    }
    const { save_to_disk, ...rest } = args || {};
    if (save_to_disk && this.web.full) rest.save_to_disk = true;
    // Files on this computer must not be opened as pages either. URL() reads the address as Chrome does ("FI\nLE:/x").
    if (name === 'navigate' && URL.canParse(String(rest.url)) && new URL(String(rest.url)).protocol === 'file:') throw new Error('file:// pages are not available from a web chat. To read files on this computer use read_file, list_files or search_files with the path; the user is asked to allow the folder.');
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
  constructor({ web, save, base, reviewFile, log = () => {} }) {
    Object.assign(this, { web, base, log });
    this.agents = new Map(); // session id -> { bridge, tools, connId, last, busy }
    this.link = null;
    this.asks = new Map(); // a web chat's requests for folders: { id, folder, name, at, answer, done }
    this.reach = { base: '', ok: false, at: 0 };
    setInterval(() => this.checkReach(), 3000).unref();
    this.review = new Review({ web, save, waitMs: ANSWER_MS, file: reviewFile });
    this.oauth = new OAuth({ web, save, base, onAsk: (p) => this.link?.call(undefined, 'notice', { title: `${p.name} wants to use this Chrome`, message: `Code ${p.code}. Allow it in the AgentBridge panel if its page shows the same code.` }, 5000).catch(() => {}), onRemoved: (id) => this.drop((a) => a.connId === id) });
    setInterval(() => this.drop((a) => !a.busy && Date.now() - a.last > IDLE_MS), 60 * 1000).unref();
  }

  // A web chat wants to read a folder that isn't shared. The popup shows it; the call waits a while for the answer, so
  // often the chat just goes on. 'yes' | 'no' | 'wait' | '' (nothing there to offer).
  async askFolder(name, p, write, notice) {
    const folder = folderToOffer(p, this.web.folders, write);
    if (!folder) return '';
    const now = Date.now();
    for (const [f, a] of this.asks) if (now - a.at > 10 * 60 * 1000) this.asks.delete(f);
    let a = this.asks.get(folder);
    if (a?.answer === 'no') return 'no'; // a refusal holds for ten minutes, however often it asks
    if (!a || a.answer) {
      if ([...this.asks.values()].filter((x) => !x.answer).length >= 3) return 'wait';
      a = { id: crypto.randomBytes(9).toString('base64url'), folder, name, at: now, answer: '' };
      a.promise = new Promise((r) => { a.done = r; });
      this.asks.set(folder, a);
    }
    notice({ title: `${name} wants to read a folder`, message: `${folder}. Allow or deny it in the AgentBridge panel.` });
    const answer = await Promise.race([a.promise, sleep(ANSWER_MS).then(() => 'wait')]);
    if (answer !== 'wait' && !this.waiting()) notice();
    return answer;
  }
  // Does anything still wait for the user?
  waiting() { return this.folderAsks().length + this.review.list().changes.length + this.oauth.list().pending.length > 0; }
  folderAsks() { return [...this.asks.values()].filter((a) => !a.answer && Date.now() - a.at < 10 * 60 * 1000).map(({ id, folder, name }) => ({ id, folder, name })); }
  // share(folder) saves it. Returns false when there is no such request.
  answerFolder(id, allow, share) {
    const a = [...this.asks.values()].find((x) => x.id === id && !x.answer);
    if (!a) return false;
    if (allow) share(a.folder);
    a.answer = allow ? 'yes' : 'no';
    a.at = Date.now();
    a.done(a.answer);
    return true;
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
      const fresh = host.endsWith('.trycloudflare.com') && this.reach.base !== base;
      const exists = !fresh || (await nameExists(host)) !== false;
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
      a = { bridge, tools: new WebTools(bridge, this.log, this, conn.name), connId: conn.id, last: 0, busy: 0 };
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

    const server = new Server({ name: 'agentbridge', version: '0.1.0' }, { capabilities: { tools: {} }, instructions: WEB_INSTRUCTIONS });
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
