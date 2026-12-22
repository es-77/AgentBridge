// Web chats ask by themselves before a tool changes something ("Let Gemini use edit file?"), also when the user already chose
// in AgentBridge not to be asked (Review later or Auto accept). Then this answers with the button that allows it once.
// Nothing else is ever answered: only AgentBridge's two tools that change files, and never "Always allow", so Ask first really
// asks again. What a change may touch, and Undo, stay with AgentBridge. When in doubt it leaves the question to the user.
(() => {
  const host = location.hostname;
  const gemini = host === 'gemini.google.com';
  // The buttons that allow one use. Gemini's are known; the other sites don't document theirs, so the likely ones are listed.
  const ONCE = gemini || /(^|\.)claude\.ai$/.test(host) ? /^allow once$/i : /^(allow once|allow|approve|confirm)$/i;
  const REFUSE = /^(don['’]t allow|deny|decline|reject|cancel|no)$/i;
  const FILE_TOOL = '(?:edit|write)[ _]file\\b';
  const PLAIN = '[^"“{}:\\n]'; // the box's first line: the question, never what the call carries (which could name anything)
  const ASKS = new RegExp(`^(?:${PLAIN}{0,60}\\bagentbridge\\b${PLAIN}{0,60}\\n{0,3}${PLAIN}{0,20}\\b${FILE_TOOL}|${PLAIN}{0,60}\\b${FILE_TOOL}${PLAIN}{0,30}\\bagentbridge\\b)`, 'i');

  const done = new WeakSet();
  const words = (e) => (e.innerText || '').replace(/\s+/g, ' ').trim();
  const label = (b) => words(b).replace(/\s*(?:(?:ctrl|cmd|⌘|⌃)?\s*\+?\s*(?:enter|⏎|↵|↩)|esc)$/i, ''); // without a shortcut shown in it
  const usable = (b) => b.checkVisibility() && !b.matches(':disabled') && !b.closest('[aria-disabled="true"], [inert]') && getComputedStyle(b).pointerEvents !== 'none';
  const buttons = (e) => [...e.querySelectorAll('button, [role="button"]')];
  let mode = 'ask';
  const read = async () => {
    const s = await chrome.storage.local.get({ editMode: 'ask', paused: false });
    mode = s.paused ? 'ask' : s.editMode;
  };
  read();
  chrome.storage.onChanged.addListener((c) => { if (c.editMode || c.paused) read(); });

  // Gemini: the closest box around the button that names the app, with this one question in it.
  function geminiAsks(button) {
    for (let e = button.parentElement, i = 0; e && i < 12; e = e.parentElement, i++) {
      if (buttons(e).filter((b) => ONCE.test(label(b))).length > 1) return false;
      const t = words(e);
      if (t.length > 600) return false;
      if (/^agentbridge\b/i.test(t)) return /\bLet Gemini use (edit|write)[ _]file ?\?/i.test(t);
    }
    return false;
  }

  // The others: the closest box that says more than its buttons do. Only that one is judged: further out is the conversation,
  // where a chat could write AgentBridge's name above another app's question.
  function otherAsks(button) {
    for (let e = button.parentElement, i = 0; e && e !== document.body && i < 12; e = e.parentElement, i++) {
      const all = buttons(e);
      if (all.filter((b) => ONCE.test(label(b))).length > 1) return false;
      let t = words(e);
      for (const x of [...all, ...e.querySelectorAll('label')]) t = t.replace(words(x), '');
      if (!t.trim()) continue;
      return all.some((b) => REFUSE.test(label(b)))
        && !e.querySelector('input[type="checkbox"]:checked, [role="checkbox"][aria-checked="true"]') // "remember" would make it lasting
        && ASKS.test(e.innerText.trim());
    }
    return false;
  }

  const timer = setInterval(() => {
    if (!chrome.runtime?.id) return clearInterval(timer); // the extension was reloaded; the page needs a refresh
    if (mode !== 'later' && mode !== 'auto') return;
    const b = buttons(document).filter((x) => ONCE.test(label(x))).at(-1); // older ones were answered
    if (!b || done.has(b) || !usable(b) || !(gemini ? geminiAsks : otherAsks)(b)) return;
    done.add(b);
    b.click();
  }, 700);
})();
