// Puts the user's message into the web chat that is open beside the panel, and sends it. A chat that has finished makes no
// more calls, so a comment on its changes would otherwise not reach it. Only after the user pressed a button, and only in the
// tab they are looking at, so it never ends up in another conversation.
const SITES = [
  ['Claude', /(^|\.)claude\.(ai|com)$/],
  ['ChatGPT', /^(chatgpt\.com|chat\.openai\.com)$/],
  ['Gemini', /^gemini\.google\.com$/],
  ['Grok', /(^|\.)grok\.com$/],
];

// The web chat in the tab beside the panel: { app, tab }, or {} when that tab is something else.
export async function openChat() {
  const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  const host = tab?.url && new URL(tab.url).hostname;
  const app = host && SITES.find(([, is]) => is.test(host))?.[0];
  return app ? { app, tab } : {};
}

// 'sent'; 'typed': it is in the box, but the user has to send it; 'draft': the box has text of theirs, left alone;
// 'busy': the chat is still answering, so its next call brings the message; 'none': that chat is not the tab beside the panel.
export async function sendToChat(app, text) {
  try {
    const { app: open, tab } = await openChat();
    if (!open || !app.startsWith(open)) return 'none';
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: typeAndSend, args: [text.replace(/\s+/g, ' ').trim()] });
    return r?.result || 'none';
  } catch { return 'none'; }
}

// Runs in the chat's page.
async function typeAndSend(text) {
  const shown = (e) => e.checkVisibility() && e.getBoundingClientRect().width > 0;
  const until = async (f) => { for (let i = 0; i < 30; i++) { const x = f(); if (x) return x; await new Promise((r) => setTimeout(r, 100)); } return null; };
  // The message box is the lowest one on the page; one further up edits an earlier message.
  const box = [...document.querySelectorAll('textarea, [contenteditable="true"]')].filter(shown)
    .sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0];
  if (!box) return 'none';
  const value = () => (box.value ?? box.innerText).trim();
  if (value()) return 'draft';
  const label = (b) => b.getAttribute('aria-label') || '';
  const stops = (b) => /^stop\b/i.test(label(b)) || b.dataset.testid === 'stop-button' || b.classList.contains('stop');
  if ([...document.querySelectorAll('button')].some((b) => shown(b) && stops(b))) return 'busy';
  box.focus();
  document.execCommand('insertText', false, text);
  if (!value()) return 'none';
  const send = await until(() => [...document.querySelectorAll('button[data-testid="send-button"], #composer-submit-button, button.send-button, button[aria-label^="Send" i], button[type="submit"][aria-label="Submit" i]')]
    .find((b) => shown(b) && !stops(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true'));
  if (!send) return 'typed';
  send.click();
  return (await until(() => !box.isConnected || !value())) ? 'sent' : 'typed';
}
