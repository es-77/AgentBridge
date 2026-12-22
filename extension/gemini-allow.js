// Gemini asks "Let Gemini use edit file?" for every change, also when the user already chose in AgentBridge not to be asked
// (Review later or Auto accept). Then this answers it with "Allow once". Nothing else is ever answered: only AgentBridge's
// two tools that change files, and never "Always allow", so Ask first really asks again. What a change may touch, and Undo,
// stay with AgentBridge.
(() => {
  const done = new WeakSet();
  const words = (e) => (e.innerText || '').replace(/\s+/g, ' ').trim();
  const usable = (b) => b.checkVisibility() && !b.matches(':disabled') && !b.closest('[aria-disabled="true"], [inert]') && getComputedStyle(b).pointerEvents !== 'none';
  let mode = 'ask';
  chrome.storage.local.get({ editMode: 'ask', paused: false }).then((s) => { mode = s.paused ? 'ask' : s.editMode; });
  chrome.storage.onChanged.addListener(async (c) => {
    if (!c.editMode && !c.paused) return;
    const s = await chrome.storage.local.get({ editMode: 'ask', paused: false });
    mode = s.paused ? 'ask' : s.editMode;
  });

  // The question a button belongs to: the closest box around it that names the app, with this one question in it.
  function question(button) {
    for (let e = button.parentElement, i = 0; e && i < 12; e = e.parentElement, i++) {
      if ([...e.querySelectorAll('button')].filter((b) => words(b) === 'Allow once').length > 1) return '';
      const t = words(e);
      if (t.length > 600) return '';
      if (/^agentbridge\b/i.test(t)) return t;
    }
    return '';
  }

  const timer = setInterval(() => {
    if (!chrome.runtime?.id) return clearInterval(timer); // the extension was reloaded; the page needs a refresh
    if (mode !== 'later' && mode !== 'auto') return;
    const b = [...document.querySelectorAll('button')].filter((x) => words(x) === 'Allow once').at(-1); // older ones were answered
    if (!b || done.has(b) || !usable(b) || !/\bLet Gemini use (edit|write)[ _]file ?\?/i.test(question(b))) return;
    done.add(b);
    b.click();
  }, 700);
})();
