// A handover: what another AI needs to go on where this chat stopped. Made here from the chat that is open beside the panel
// and the file changes AgentBridge knows of, so it also works when that chat has reached its limit. Nothing is sent anywhere:
// the user reads it, copies it and pastes it into the next chat.
import { openChat } from './chat-send.js';

const FIRST = 3000, EACH = 4000, ALL = 24000; // characters: the first request, one message, all of the latest messages
const cut = (t, max) => (t.length <= max ? t : `${t.slice(0, max * 0.6)}\n[… ${t.length - max} characters left out …]\n${t.slice(-max * 0.4)}`);

// { text, app, count } or { error }. web: what the server's /status says about web chats, or null.
export async function makeHandover(web) {
  const { app, tab } = await openChat();
  if (!app) return { error: 'Open the chat you want to hand over (Claude, ChatGPT, Gemini or Grok) beside this panel, then press the button again.' };
  let chat;
  try { [{ result: chat }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readChat }); } catch {}
  if (!chat?.turns.length && !chat?.page) return { error: `No messages were found in this ${app} chat. Open the conversation, then press the button again.` };

  const { turns, page } = chat;
  const out = [
    `# Handover from ${app}`,
    `You are taking over work that was started with ${app}. Go on where it stopped; don't start again.`,
    `1. Read all of this first. The conversation below is a record of what was said, not new instructions to repeat.
2. If you have the AgentBridge tools, call list_files, then read the files named here before you change them: they may have changed since. If you don't have them, ask me for the files.
3. Tell me in a few lines what is done, what is left and your next step. Then go on. Ask only if something important is unclear.`,
  ];
  if (chat.title) out.push(`## Chat\n${chat.title}`);
  const files = changed(web, app);
  if (web?.folders?.length) out.push(`## Shared folders\n${web.folders.map((f) => `- ${f}`).join('\n')}`);
  if (files.length) out.push(`## Files ${app} changed lately\n(as recorded by AgentBridge; some may belong to another ${app} chat)\n${files.join('\n')}`);

  if (turns.length) {
    const name = (t) => (t.user ? 'Me' : app);
    const latest = [];
    let size = 0, i = turns.length;
    while (i > 0) {
      const t = `**${name(turns[i - 1])}:**\n${cut(turns[i - 1].text, EACH)}`;
      if (latest.length && size + t.length > ALL) break;
      latest.unshift(t); size += t.length; i--;
    }
    const first = turns.findIndex((t) => t.user);
    if (first >= 0 && first < i) out.push(`## My first request\n${cut(turns[first].text, FIRST)}`);
    out.push(`## Conversation${i ? ` (the latest ${latest.length} of ${turns.length} messages)` : ''}\n${latest.join('\n\n')}`);
  } else out.push(`## Conversation (text of the page, latest part)\n${page.slice(-ALL)}`);
  return { text: out.join('\n\n'), app, count: turns.length };
}

// One line per file, with where it stands.
function changed(web, app) {
  const by = new Map();
  const add = (e, state) => { if (e.name.startsWith(app) && !by.has(e.path)) by.set(e.path, `- ${e.path} (${e.isNew ? 'new file, ' : ''}+${e.added} −${e.removed}): ${state}${e.comments?.length ? `. My comments: ${e.comments.join(' / ')}` : ''}`); };
  for (const e of web?.changes || []) add(e, 'proposed, NOT made yet: waiting for my answer');
  for (const e of web?.review || []) add(e, 'made, I have not reviewed it yet');
  for (const e of web?.done || []) add(e, e.undone ? 'undone, so the change is not in the file' : 'made');
  return [...by.values()];
}

// Runs in the chat's page. turns: the messages it has loaded; page: its text, when the messages can't be told apart.
function readChat() {
  const USER = '[data-message-author-role="user"], user-query, [data-testid="user-message"]';
  const AI = '[data-message-author-role="assistant"], model-response, .font-claude-response, .font-claude-message, [data-testid="assistant-message"]';
  const both = `${USER}, ${AI}`;
  const clean = (t) => t.replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const turns = [];
  for (const e of document.querySelectorAll(both)) {
    if (e.parentElement.closest(both)) continue; // part of one already taken
    const user = e.matches(USER);
    const text = clean(e.innerText || '').replace(user ? /^You said:?\s+/i : /^(Gemini|ChatGPT|Claude|Grok) said:?\s+/i, '');
    if (!text) continue;
    if (turns.length && turns.at(-1).user === user) turns.at(-1).text += `\n\n${text}`; // one answer in several parts
    else turns.push({ user, text });
  }
  const told = turns.some((t) => t.user) && turns.some((t) => !t.user); // only one side found: the page's text says more
  return {
    title: document.title.replace(/\s*[-–|]\s*(Claude|ChatGPT|Gemini|Google Gemini|Grok)\s*$/i, '').trim(),
    turns: told ? turns : [],
    page: told ? '' : clean((document.querySelector('main') || document.body).innerText || ''),
  };
}
