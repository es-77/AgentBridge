// A web chat, as the tests see it: the MCP SDK's own HTTP client, its OAuth sign-in, and the sign-in page's polling.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Provider {
  constructor(redirect, auth = 'none') { this.redirectUrl = redirect; this.auth = auth; this.saved = {}; }
  get clientMetadata() { return { client_name: 'Totally Claude', redirect_uris: [this.redirectUrl], token_endpoint_auth_method: this.auth, grant_types: ['authorization_code', 'refresh_token'] }; }
  state() { return 'st-123'; }
  clientInformation() { return this.saved.client; }
  saveClientInformation(c) { this.saved.client = c; }
  tokens() { return this.saved.tokens; }
  saveTokens(t) { this.saved.tokens = t; }
  redirectToAuthorization(u) { this.authUrl = u; }
  saveCodeVerifier(v) { this.saved.verifier = v; }
  codeVerifier() { return this.saved.verifier; }
}

// Opens the sign-in page; answer(code) must allow or deny it. Returns the address the page goes back to.
export async function signInPage(base, authUrl, answer) {
  const html = await (await fetch(authUrl)).text();
  const id = /data-id="([\w-]+)"/.exec(html)?.[1];
  const code = /class="code">(\d{4})</.exec(html)?.[1];
  if (!id || !code) throw new Error(`no sign-in page: ${html.slice(-300)}`);
  const wait = async () => (await fetch(`${base}/oauth/wait`, { method: 'POST', body: JSON.stringify({ id }) })).json();
  const before = await wait();
  if (before.to) throw new Error('let in before anyone allowed it');
  await answer(code);
  for (let i = 0; i < 40; i++) { const r = await wait(); if (r.to) return new URL(r.to); await sleep(100); }
  throw new Error('the page was never sent back');
}

export async function connect(base, provider, answer) {
  const open = async () => {
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: provider });
    const client = new Client({ name: 'web-chat-test', version: '1' });
    return { transport, client };
  };
  const first = await open();
  try { await first.client.connect(first.transport); return first.client; } catch (e) { if (e.constructor.name !== 'UnauthorizedError') throw e; }
  const to = await signInPage(base, provider.authUrl, answer);
  if (to.searchParams.get('state') !== 'st-123') throw new Error('state was lost');
  if (!to.searchParams.get('code')) throw new Error(`refused: ${to.searchParams.get('error')}`);
  await first.transport.finishAuth(to.searchParams.get('code'));
  const again = await open();
  await again.client.connect(again.transport);
  return again.client;
}
