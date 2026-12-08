// Live smoke test against YOUR Chrome (extension loaded, no other chrome-bridge hub needed).
// Starts the MCP server the same way Claude Code does, waits for the extension, then drives a public page.
// Run: npm run smoke   (from server/). Screenshots go to ../screenshots/.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/index.js');
const client = new Client({ name: 'smoke', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], stderr: 'inherit' }));
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  const images = r.content.filter((c) => c.type === 'image').length;
  console.log(`\n${r.isError ? '✗' : '✓'} ${name}${args.action ? ' ' + args.action : ''}${images ? `  [+${images} screenshot]` : ''}\n  ${text.split('\n').slice(0, 8).join('\n  ')}`);
  if (r.isError) throw new Error(`${name} failed`);
  return text;
};

let browsers = '';
for (let i = 0; i < 30; i++) {
  browsers = (await client.callTool({ name: 'list_connected_browsers', arguments: {} })).content[0].text;
  if (browsers.includes('deviceId')) break;
  await new Promise((r) => setTimeout(r, 500));
}
if (!browsers.includes('deviceId')) {
  console.log('The extension did not connect within 15 s. Is it loaded and not paused? Is another program using port 8765?');
  process.exit(1);
}
console.log('Connected browsers:', browsers);

try {
  const ctx = JSON.parse(await call('tabs_context', { createIfEmpty: true }));
  const tabId = ctx.tabs[0].tabId;
  await call('navigate', { tabId, url: 'https://en.wikipedia.org/wiki/Special:Random' });
  await call('get_page_text', { tabId });
  const tree = await call('read_page', { tabId, filter: 'interactive', max_chars: 3000 });
  const search = (await call('find', { tabId, query: 'search input' })).match(/\[(ref_\d+)\]/)?.[1];
  if (search) {
    await call('computer', { tabId, action: 'left_click', ref: search, action_summary: 'Clicks the Wikipedia search box' });
    await call('computer', { tabId, action: 'type', text: 'Chrome extension', action_summary: 'Types a search' });
    await call('computer', { tabId, action: 'key', text: 'Enter', action_summary: 'Submits the search' });
  } else {
    console.log('  (no search box ref found)\n', tree.slice(0, 500));
  }
  await call('computer', { tabId, action: 'scroll', coordinate: [600, 400], scroll_direction: 'down', scroll_amount: 5 });
  await call('computer', { tabId, action: 'screenshot', save_to_disk: true });
  await call('read_console_messages', { tabId, onlyErrors: true, limit: 5 });
  await call('read_network_requests', { tabId, limit: 3 });
  await call('javascript_tool', { tabId, text: '({ title: document.title, links: document.links.length })' });
  await call('tabs_close', { tabId });
  console.log('\nSmoke test passed (its tab was closed).');
} catch (e) {
  console.log('\nSmoke test stopped:', e.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
