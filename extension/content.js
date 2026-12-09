// Chrome Bridge page helper. Injected on demand into each frame (isolated world) by background.js.
// Holds the ref_N handles for the current document; they are lost when the page navigates. background.js adds a
// frame suffix (ref_N_f12) to refs from child frames, so this file only ever sees plain ref_N.
(() => {
  if (window.__chromeBridge) return;

  const refs = new Map(); // "ref_N" -> { w: WeakRef(element), role, name }
  const elRef = new WeakMap(); // element -> "ref_N"
  let nextRef = 1;

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'META', 'LINK', 'HEAD', 'TITLE', 'BASE']);
  const INTERACTIVE_ROLES = new Set([
    'button', 'link', 'checkbox', 'radio', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'slider',
    'spinbutton', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem',
  ]);
  // Roles whose accessible name comes from their text, so their text is not repeated as children.
  const NAME_FROM_CONTENT = new Set([
    'button', 'link', 'heading', 'option', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'checkbox',
    'radio', 'switch', 'treeitem', 'legend', 'columnheader', 'cell', 'label', 'listitem',
  ]);
  const NO_DESCEND = new Set(['button', 'link', 'heading', 'option', 'tab', 'menuitem', 'checkbox', 'radio', 'switch', 'legend']);
  const INPUT_ROLES = {
    button: 'button', submit: 'button', reset: 'button', image: 'button', file: 'button',
    checkbox: 'checkbox', radio: 'radio', range: 'slider', search: 'searchbox', number: 'spinbutton',
  };
  const TAG_ROLES = {
    BUTTON: 'button', TEXTAREA: 'textbox', OPTION: 'option', H1: 'heading', H2: 'heading', H3: 'heading',
    H4: 'heading', H5: 'heading', H6: 'heading', NAV: 'navigation', MAIN: 'main', HEADER: 'banner',
    FOOTER: 'contentinfo', ASIDE: 'complementary', FORM: 'form', SECTION: 'region', ARTICLE: 'article',
    DIALOG: 'dialog', UL: 'list', OL: 'list', LI: 'listitem', TABLE: 'table', TR: 'row', TD: 'cell',
    TH: 'columnheader', LABEL: 'label', SUMMARY: 'button', DETAILS: 'group', P: 'paragraph', VIDEO: 'video',
    AUDIO: 'audio', IFRAME: 'iframe', FIELDSET: 'group', LEGEND: 'legend', HR: 'separator',
    PROGRESS: 'progressbar', METER: 'meter',
  };

  const attr = (el, name) => clean(el.getAttribute(name) || '');
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const trunc = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  function refFor(el, role, name) {
    let r = elRef.get(el);
    if (!r) {
      r = 'ref_' + nextRef++;
      elRef.set(el, r);
    }
    refs.set(r, { w: new WeakRef(el), role, name });
    return r;
  }

  // Sites that re-render (React and friends) replace elements, so a ref can point at a node that is gone. Find
  // the element again by the role and name it had: if exactly one element matches, the ref now points at it.
  function getEl(ref) {
    const entry = refs.get(ref);
    const el = entry?.w.deref();
    if (el && el.isConnected) return el;
    if (entry && entry.role && entry.name) {
      const hits = [];
      const walk = (n) => {
        if (SKIP_TAGS.has(n.tagName)) return;
        if (roleOf(n) === entry.role && nameOf(n, entry.role) === entry.name) hits.push(n);
        if (hits.length > 1) return;
        for (const c of childrenOf(n)) if (c.nodeType === 1) walk(c);
      };
      walk(document.body || document.documentElement);
      if (hits.length === 1) {
        elRef.set(hits[0], ref);
        entry.w = new WeakRef(hits[0]);
        return hits[0];
      }
      if (hits.length > 1) throw new Error(`Element ${ref} (${entry.role} "${entry.name}") was replaced and several elements now match. Call read_page or find again.`);
    }
    throw new Error(`Element ${ref} not found. It may have been removed, or the page navigated. Call read_page or find again.`);
  }

  function roleOf(el) {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit.split(/\s+/)[0];
    const t = el.tagName;
    if (t === 'A') return el.hasAttribute('href') ? 'link' : 'generic';
    if (t === 'INPUT') {
      const ty = (el.type || 'text').toLowerCase();
      if (ty === 'hidden') return null;
      return INPUT_ROLES[ty] || 'textbox';
    }
    if (t === 'SELECT') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (t === 'IMG') return el.getAttribute('alt') === '' ? 'presentation' : 'img';
    if (TAG_ROLES[t]) return TAG_ROLES[t];
    if (el.isContentEditable && el.hasAttribute('contenteditable')) return 'textbox';
    return 'generic';
  }

  function nameOf(el, role) {
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return clean(aria);
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const s = clean(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' '));
      if (s) return s;
    }
    const t = el.tagName;
    if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') {
      if (el.labels && el.labels.length) {
        const s = clean([...el.labels].map((l) => l.innerText).join(' '));
        if (s) return s;
      }
      if (['submit', 'button', 'reset'].includes(el.type) && el.value) return String(el.value);
      if (el.type === 'image' && el.getAttribute('alt')) return el.getAttribute('alt');
      return attr(el, 'placeholder') || attr(el, 'title');
    }
    if (t === 'IMG') return attr(el, 'alt') || attr(el, 'title');
    if (NAME_FROM_CONTENT.has(role)) return clean(el.innerText || el.textContent);
    return attr(el, 'title');
  }

  function isInteractive(el, role, cs) {
    if (INTERACTIVE_ROLES.has(role)) return true;
    if (el.isContentEditable && el.hasAttribute('contenteditable')) return true;
    const ti = el.getAttribute('tabindex');
    if (ti !== null && Number(ti) >= 0) return true;
    if (el.hasAttribute('onclick')) return true;
    // div/span styled as a button: pointer cursor that does not just come from a clickable parent
    if (cs && cs.cursor === 'pointer') {
      const p = el.parentElement;
      if (!p || getComputedStyle(p).cursor !== 'pointer') return true;
    }
    return false;
  }

  function inViewport(el) {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && r.width > 0 && r.height > 0;
  }

  function describe(el, role, indent, nameOverride) {
    let s = '  '.repeat(indent) + role;
    const name = nameOverride ?? nameOf(el, role);
    if (name) s += ` "${trunc(name, 100).replace(/"/g, "'")}"`;
    s += ` [${refFor(el, role, name)}]`;
    const extra = [];
    const t = el.tagName;
    if (role === 'link' && el.getAttribute('href')) extra.push('href=' + trunc(el.getAttribute('href'), 120));
    if (role === 'heading') extra.push('level=' + (Number(t[1]) || el.getAttribute('aria-level') || ''));
    if (t === 'INPUT' || t === 'TEXTAREA') {
      const ty = (el.type || 'text').toLowerCase();
      if (t === 'INPUT' && !['text', 'checkbox', 'radio', 'submit', 'button'].includes(ty)) extra.push('type=' + ty);
      if (ty === 'checkbox' || ty === 'radio') extra.push(el.checked ? 'checked' : 'unchecked');
      else if (ty === 'password') { if (el.value) extra.push('value=[hidden]'); }
      else if (ty !== 'file' && el.value && !['submit', 'button', 'reset'].includes(ty)) extra.push('value="' + trunc(el.value, 80) + '"');
    }
    if (t === 'SELECT') {
      const sel = [...el.selectedOptions].map((o) => clean(o.text)).join(', ');
      if (sel) extra.push('selected="' + trunc(sel, 80) + '"');
    }
    const checked = el.getAttribute('aria-checked');
    if (checked && t !== 'INPUT') extra.push('checked=' + checked);
    const exp = el.getAttribute('aria-expanded');
    if (exp) extra.push('expanded=' + exp);
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') extra.push('disabled');
    if (el.required) extra.push('required');
    if (!inViewport(el)) extra.push('offscreen');
    if (extra.length) s += ' ' + extra.join(' ');
    return s;
  }

  // Shadow DOM: open roots, and closed ones too (chrome.dom can open them for an extension). A <slot> shows the
  // light-DOM nodes assigned to it, which are then skipped where they sit, so nothing is listed twice.
  function shadowOf(el) {
    try { return el.shadowRoot || chrome.dom?.openOrClosedShadowRoot?.(el) || null; } catch { return el.shadowRoot || null; }
  }
  function childrenOf(el) {
    if (el.tagName === 'SLOT') {
      const assigned = el.assignedNodes();
      return assigned.length ? assigned : [...el.childNodes];
    }
    const root = shadowOf(el);
    if (!root) return [...el.childNodes];
    // light children that no slot shows are not rendered
    return [...root.childNodes];
  }

  function readPage({ filter = 'all', depth = 15, ref_id, max_chars = 50000 } = {}) {
    const root = ref_id ? getEl(ref_id) : document.body || document.documentElement;
    const lines = [];

    const visit = (el, indent, d) => {
      if (d > depth || SKIP_TAGS.has(el.tagName)) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || el.getAttribute('aria-hidden') === 'true' || el.hidden) return;
      const role = roleOf(el);
      if (role === null) return;
      const visible = cs.visibility !== 'hidden' && cs.visibility !== 'collapse';
      const interactive = visible && isInteractive(el, role, cs);
      let printed = false;
      if (filter === 'interactive') {
        if (interactive) { lines.push(describe(el, role, 0)); printed = true; }
      } else if (visible && (interactive || !['generic', 'presentation', 'none'].includes(role) || el === root)) {
        lines.push(describe(el, role, indent));
        printed = true;
      }
      if (printed && NO_DESCEND.has(role)) return;
      const nextIndent = printed && filter !== 'interactive' ? indent + 1 : indent;
      const skipText = printed && NAME_FROM_CONTENT.has(role);
      for (const child of childrenOf(el)) {
        if (child.nodeType === 1) visit(child, nextIndent, d + 1);
        else if (child.nodeType === 3 && filter !== 'interactive' && !skipText && visible) {
          const txt = clean(child.textContent);
          if (txt) lines.push('  '.repeat(nextIndent) + 'text "' + trunc(txt, 200).replace(/"/g, "'") + '"');
        }
      }
    };
    visit(root, 0, 0);

    const head = `Page: ${document.title}\nURL: ${location.href}\nViewport: ${innerWidth}x${innerHeight}, scrollY=${Math.round(scrollY)} of ${document.documentElement.scrollHeight}\n\n`;
    let body = lines.join('\n') || '(no matching elements)';
    if (body.length > max_chars) {
      const total = body.length;
      body = body.slice(0, body.lastIndexOf('\n', max_chars));
      body += `\n\n[truncated: the tree is ${total} chars. Pass a larger max_chars, or use depth / ref_id to focus on part of the page]`;
    }
    return head + body;
  }

  const STOP = new Set(['the', 'a', 'an', 'to', 'of', 'for', 'in', 'on', 'and', 'or', 'with', 'that', 'this', 'containing', 'contains', 'element', 'named', 'called', 'labeled', 'labelled']);
  const ROLE_WORDS = {
    button: ['button'], btn: ['button'], link: ['link'], input: ['textbox', 'searchbox', 'combobox', 'spinbutton'],
    field: ['textbox', 'searchbox', 'combobox', 'spinbutton'], box: ['textbox', 'searchbox', 'checkbox'],
    textbox: ['textbox'], search: ['searchbox'], bar: ['searchbox', 'textbox'], checkbox: ['checkbox'],
    radio: ['radio'], dropdown: ['combobox', 'listbox'], select: ['combobox', 'listbox'], tab: ['tab'],
    menu: ['menuitem', 'menu'], image: ['img'], icon: ['img', 'button'], heading: ['heading'], title: ['heading'],
    upload: ['button'], file: ['button'], toggle: ['switch', 'checkbox'], slider: ['slider'], dialog: ['dialog'],
  };

  function find({ query }) {
    const q = clean(query).toLowerCase();
    const tokens = q.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1 && !STOP.has(t));
    const wantRoles = new Set(tokens.flatMap((t) => ROLE_WORDS[t] || []));
    const scored = [];
    const walk = (el) => {
      if (SKIP_TAGS.has(el.tagName)) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || el.getAttribute('aria-hidden') === 'true') return;
      const role = roleOf(el);
      if (role !== null && cs.visibility !== 'hidden') {
        const interactive = isInteractive(el, role, cs);
        let name = nameOf(el, role);
        if (!name && !interactive) {
          // plain text-bearing element: use its own direct text
          name = clean([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' '));
        }
        const attrs = [el.id, el.getAttribute('name'), el.getAttribute('placeholder'), el.getAttribute('title'),
          el.getAttribute('data-testid'), typeof el.className === 'string' ? el.className : '', el.getAttribute('type'),
          el.tagName === 'INPUT' && el.type === 'file' ? 'file upload' : ''].join(' ').toLowerCase();
        const lname = name.toLowerCase();
        let score = 0;
        let textHits = 0;
        for (const t of tokens) {
          if (lname.includes(t)) { score += 3; textHits++; } else if (attrs.includes(t)) { score += 1.5; textHits++; }
        }
        if (lname && lname === q) score += 8;
        if (wantRoles.has(role)) score += 2;
        if (interactive) score += 1;
        if (textHits === 0 && !(wantRoles.has(role) && tokens.length <= 2)) score = 0;
        if (score > 0 && (name || interactive || role !== 'generic')) {
          if (inViewport(el)) score += 0.5;
          scored.push({ el, role, name, score });
        }
      }
      for (const child of childrenOf(el)) if (child.nodeType === 1) walk(child);
    };
    walk(document.body || document.documentElement);
    scored.sort((a, b) => b.score - a.score);
    // drop ancestors that only matched because a matching child is inside them
    const top = [];
    for (const s of scored) {
      if (top.length >= 20) break;
      if (top.some((t) => t.el.contains(s.el) || s.el.contains(t.el)) && s.role === 'generic') continue;
      top.push(s);
    }
    if (!top.length) return `No elements matched "${query}" by keyword. Look at the page and pick the element yourself: the screenshot below, or read_page with filter "interactive".`;
    const more = scored.length > 20 ? `\n(${scored.length} matches; showing the best 20. Use a more specific query.)` : '';
    return top.map((s) => describe(s.el, s.role, 0, s.name)).join('\n') + more;
  }

  const fire = (el, ...types) => types.forEach((t) => el.dispatchEvent(new Event(t, { bubbles: true })));

  function formInput({ ref, value }) {
    const el = getEl(ref);
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    if (el.tagName === 'SELECT') {
      const v = String(value);
      const opts = [...el.options];
      const o = opts.find((x) => x.value === v) || opts.find((x) => clean(x.text) === v) ||
        opts.find((x) => clean(x.text).toLowerCase().includes(v.toLowerCase()));
      if (!o) throw new Error(`No option "${v}". Options: ${opts.map((x) => clean(x.text)).slice(0, 40).join(' | ')}`);
      el.value = o.value;
      o.selected = true;
      fire(el, 'input', 'change');
      return `Selected "${clean(o.text)}" in ${ref}`;
    }
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      const want = typeof value === 'boolean' ? value : /^(true|1|yes|on|checked)$/i.test(String(value));
      if (el.checked !== want) el.click();
      return `${ref} is now ${el.checked ? 'checked' : 'unchecked'}`;
    }
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      if (el.type === 'file') throw new Error('This is a file input. Use file_upload or upload_image.');
      el.focus();
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(value));
      fire(el, 'input', 'change');
      return el.type === 'password' ? `Filled ${ref} (password field)` : `Set ${ref} to "${trunc(String(value), 80)}"`;
    }
    if (el.isContentEditable) {
      el.focus();
      document.execCommand('selectAll');
      document.execCommand('insertText', false, String(value));
      return `Set text of ${ref}`;
    }
    const role = el.getAttribute('role');
    if (role === 'checkbox' || role === 'switch') {
      const want = typeof value === 'boolean' ? value : /^(true|1|yes|on|checked)$/i.test(String(value));
      if ((el.getAttribute('aria-checked') === 'true') !== want) el.click();
      return `${ref} aria-checked=${el.getAttribute('aria-checked')}`;
    }
    throw new Error(`${ref} (${el.tagName.toLowerCase()}) is not a form field. Use the computer tool to click and type instead.`);
  }

  function pageText() {
    let root = document.querySelector('article') || document.querySelector('main, [role=main]') || document.body;
    let text = root ? root.innerText : '';
    if (root !== document.body && text.length < 300 && document.body) text = document.body.innerText;
    text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text.length > 100000) text = text.slice(0, 100000) + '\n\n[truncated at 100,000 chars]';
    return `Title: ${document.title}\nURL: ${location.href}\n\n${text}`;
  }

  function refPoint({ ref }) {
    const el = getEl(ref);
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) throw new Error(`${ref} has no size on screen (hidden?)`);
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
  }

  function scrollToRef({ ref }) {
    getEl(ref).scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    return true;
  }

  function toFiles(files) {
    const dt = new DataTransfer();
    for (const f of files) {
      const bin = atob(f.b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      dt.items.add(new File([bytes], f.name, { type: f.mime || 'application/octet-stream' }));
    }
    return dt;
  }

  function setFiles({ ref, files }) {
    let el = getEl(ref);
    if (!(el.tagName === 'INPUT' && el.type === 'file')) {
      const inner = el.querySelector?.('input[type=file]') ||
        (el.tagName === 'LABEL' && el.control?.type === 'file' ? el.control : null);
      if (!inner) throw new Error(`${ref} is not a file input. Use find("file input") to get the input's ref.`);
      el = inner;
    }
    el.files = toFiles(files).files;
    fire(el, 'input', 'change');
    return `Attached ${files.map((f) => f.name).join(', ')} to ${ref}`;
  }

  function dropFiles({ x, y, files }) {
    const target = document.elementFromPoint(x, y);
    if (!target) throw new Error(`Nothing at (${x}, ${y})`);
    const dt = toFiles(files);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    }
    return `Dropped ${files.map((f) => f.name).join(', ')} on <${target.tagName.toLowerCase()}> at (${x}, ${y})`;
  }

  // ------------------------------------------------------------ "Claude is working" overlay
  // Orange glow around the page, a cursor that moves to each click, and a label saying what Claude is doing.
  // Lives in a closed shadow root with pointer-events: none, so it never blocks or restyles the page.
  let ov = null;
  let idleTimer = null;
  function overlayRoot() {
    if (ov && ov.host.isConnected) return ov;
    const host = document.createElement('chrome-bridge-overlay');
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      .glow{position:fixed;inset:0;pointer-events:none;box-shadow:inset 0 0 0 3px rgba(217,119,6,.95),inset 0 0 28px rgba(217,119,6,.45);
        opacity:0;transition:opacity .3s;animation:pulse 1.6s ease-in-out infinite}
      @keyframes pulse{50%{box-shadow:inset 0 0 0 3px rgba(217,119,6,.7),inset 0 0 40px rgba(217,119,6,.25)}}
      .cur{position:fixed;width:26px;height:32px;margin:-2px 0 0 -3px;opacity:0;transition:left .16s ease-out,top .16s ease-out,opacity .15s;
        filter:drop-shadow(0 2px 3px rgba(0,0,0,.45))}
      .cur svg{display:block;width:100%;height:100%}
      .ring{position:fixed;width:16px;height:16px;margin:-8px 0 0 -8px;border-radius:50%;border:3px solid #d97706;opacity:0}
      .ring.go{animation:ripple .5s ease-out}
      @keyframes ripple{from{opacity:1;transform:scale(1)}to{opacity:0;transform:scale(3.2)}}
      .label{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);max-width:70vw;padding:7px 14px;border-radius:999px;
        background:rgba(24,24,27,.92);color:#fff;font:500 13px/1.3 -apple-system,system-ui,sans-serif;white-space:nowrap;
        overflow:hidden;text-overflow:ellipsis;opacity:0;transition:opacity .2s}
      .label b{color:#fbbf24;font-weight:600;margin-right:6px}
      .ask{position:fixed;top:14px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:14px;max-width:min(680px,92vw);
        padding:12px 12px 12px 18px;border-radius:16px;background:#18181b;color:#fff;font:500 14px/1.35 -apple-system,system-ui,sans-serif;
        pointer-events:auto;box-shadow:0 0 0 2px #f97316,0 12px 40px rgba(0,0,0,.35);animation:askpulse 1.4s ease-in-out infinite}
      @keyframes askpulse{50%{box-shadow:0 0 0 6px rgba(249,115,22,.35),0 12px 40px rgba(0,0,0,.35)}}
      .ask b{display:block;color:#fbbf24;font-weight:650;margin-bottom:2px}
      .ask span{display:block;color:#e4e4e7}
      .ask button{flex:none;border:0;border-radius:11px;padding:9px 14px;font:650 13.5px -apple-system,system-ui,sans-serif;cursor:pointer;
        color:#1c0a00;background:linear-gradient(135deg,#fbbf24,#f97316)}
    </style><div class="glow"></div><div class="ring"></div><div class="cur"><svg viewBox="0 0 26 32"><defs><linearGradient id="cbg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fbbf24"/><stop offset=".6" stop-color="#f97316"/><stop offset="1" stop-color="#c2410c"/></linearGradient></defs><path d="M3 2 L3 25 L9 19.5 L13.5 29 L18 27 L13.5 17.5 L21.5 17.5 Z" fill="url(#cbg)" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg></div><div class="label"><b>Agent</b><span></span></div>`;
    (document.body || document.documentElement).appendChild(host);
    ov = { host, root, glow: root.querySelector('.glow'), cur: root.querySelector('.cur'), ring: root.querySelector('.ring'), label: root.querySelector('.label'), text: root.querySelector('.label span') };
    return ov;
  }

  // The agent's logo before its name (Simple Icons, CC0; brand colours). Unknown agents get the name only.
  const AGENT_ICONS = {"claude":["#D97757","m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"],"cursor":["#F4F4F5","M11.503.131 1.891 5.678a.84.84 0 0 0-.42.726v11.188c0 .3.162.575.42.724l9.609 5.55a1 1 0 0 0 .998 0l9.61-5.55a.84.84 0 0 0 .42-.724V6.404a.84.84 0 0 0-.42-.726L12.497.131a1.01 1.01 0 0 0-.996 0M2.657 6.338h18.55c.263 0 .43.287.297.515L12.23 22.918c-.062.107-.229.064-.229-.06V12.335a.59.59 0 0 0-.295-.51l-9.11-5.257c-.109-.063-.064-.23.061-.23"],"codex":["#F4F4F5","M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"],"gemini":["#8E75B2","M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81"]};
  function agentTag(el, name) {
    el.textContent = '';
    const key = Object.keys(AGENT_ICONS).find((k) => String(name).toLowerCase().includes(k));
    if (key) {
      const [color, d] = AGENT_ICONS[key];
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('style', 'width:1.05em;height:1.05em;vertical-align:-.17em;margin-right:5px');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('fill', color);
      path.setAttribute('d', d);
      svg.append(path);
      el.append(svg);
    }
    el.append(name);
  }

  async function overlay({ x, y, label, agent, click, hidden, noWait, glideMs = 170, fadeSec = 5 } = {}) {
    if (hidden !== undefined) {
      if (ov && ov.host.isConnected) ov.host.style.visibility = hidden ? 'hidden' : 'visible';
      return true;
    }
    const o = overlayRoot();
    o.host.style.visibility = 'visible';
    o.glow.style.opacity = '1';
    if (agent) agentTag(o.label.querySelector('b'), agent);
    if (label) { o.text.textContent = label; o.label.style.opacity = '1'; }
    if (x != null && y != null) {
      const first = o.cur.style.opacity !== '1';
      const glide = `left ${glideMs}ms ease-out,top ${glideMs}ms ease-out,opacity .15s`;
      if (first) { o.cur.style.transition = 'none'; o.cur.style.left = x + 'px'; o.cur.style.top = y + 'px'; o.cur.offsetWidth; }
      o.cur.style.transition = glide;
      o.cur.style.opacity = '1';
      o.cur.style.left = x + 'px';
      o.cur.style.top = y + 'px';
      const far = !first && Math.hypot(x - (parseFloat(o.cur.dataset.x) || 0), y - (parseFloat(o.cur.dataset.y) || 0)) > 3;
      o.cur.dataset.x = x; o.cur.dataset.y = y;
      if (far && !noWait && glideMs > 0) await new Promise((r) => setTimeout(r, glideMs));
      if (click) {
        o.ring.style.left = x + 'px';
        o.ring.style.top = y + 'px';
        o.ring.classList.remove('go');
        o.ring.offsetWidth;
        o.ring.classList.add('go');
      }
    }
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      o.glow.style.opacity = '0';
      o.label.style.opacity = '0';
      o.cur.style.opacity = '0';
    }, fadeSec * 1000);
    return true;
  }

  // ------------------------------------------------------------ "Claude needs you" (wait_for_user)
  // A banner with a Done button, and a flashing tab title so the user spots the tab from another one.
  let ask = null;
  let flashTimer = null;
  let realTitle = '';
  let FLAG = '🟠 Needs you';
  let who = 'The agent'; // Claude, Cursor, Codex, ... as the worker says
  function attention({ on, message, flash = true, agent }) {
    const o = overlayRoot();
    if (ask) { ask.remove(); ask = null; }
    clearInterval(flashTimer);
    if (document.title === FLAG) document.title = realTitle;
    if (!on) return true;
    if (agent) who = agent;
    FLAG = `🟠 ${who} needs you`;
    o.host.style.visibility = 'visible';
    ask = document.createElement('div');
    ask.className = 'ask';
    ask.innerHTML = '<div><b></b><span></span></div><button></button>';
    agentTag(ask.querySelector('b'), `${who} needs you`);
    ask.querySelector('button').textContent = `Done, hand back to ${who}`;
    ask.querySelector('span').textContent = message || 'Please take over in this tab.';
    ask.querySelector('button').addEventListener('click', (e) => {
      if (!e.isTrusted) return; // only a real click by the user
      attention({ on: false });
      // The worker answers whether Claude was still waiting; if not, say so rather than pretend it was heard.
      chrome.runtime.sendMessage({ type: 'user-done' }).then((r) => {
        if (!r?.ok) notice(`${who} had already stopped waiting here, so it did not get this. Tell it in chat that you are done.`);
      }, () => notice(`Chrome Bridge was restarted, so ${who} did not get this. Tell it in chat that you are done.`));
    });
    o.root.appendChild(ask);
    realTitle = document.title;
    if (!flash) return true;
    let flag = false;
    flashTimer = setInterval(() => {
      if (document.title !== FLAG) realTitle = document.title;
      flag = !flag;
      document.title = flag ? FLAG : realTitle;
    }, 900);
    return true;
  }
  function notice(text) {
    const o = overlayRoot();
    o.host.style.visibility = 'visible';
    const n = document.createElement('div');
    n.className = 'ask';
    n.style.animation = 'none';
    n.innerHTML = '<div><b></b><span></span></div><button>OK</button>';
    n.querySelector('b').textContent = `Not sent to ${who}`;
    n.querySelector('span').textContent = text;
    n.querySelector('button').addEventListener('click', () => n.remove());
    o.root.appendChild(n);
    setTimeout(() => n.remove(), 12000);
  }
  const attentionRect = () => { const r = ask?.querySelector('button').getBoundingClientRect(); return r ? [r.x + r.width / 2, r.y + r.height / 2] : null; };

  const askTexts = () => (ov ? [...ov.root.querySelectorAll('.ask')].map((n) => n.textContent) : []); // for the tests

  // ------------------------------------------------------------ extract: a table or list as rows
  const cellText = (c) => clean(c.innerText || c.textContent);
  function tableRows(t) {
    const rows = [...t.querySelectorAll('tr, [role=row]')].filter((r) => r.closest('table, [role=table], [role=grid], [role=treegrid]') === t);
    const cells = (r) => [...r.querySelectorAll(':scope > th, :scope > td, :scope > [role=cell], :scope > [role=gridcell], :scope > [role=columnheader], :scope > [role=rowheader]')];
    if (!rows.length) return { headers: [], rows: [] };
    // Lay the rows out on a grid, so colspan / rowspan put every cell under the right column.
    const grid = [];
    rows.forEach((r, y) => {
      grid[y] ||= [];
      let x = 0;
      for (const c of cells(r)) {
        while (grid[y][x] !== undefined) x++;
        const span = Math.max(1, Math.min(50, c.colSpan || +c.getAttribute('colspan') || 1));
        const down = Math.max(1, Math.min(50, c.rowSpan || +c.getAttribute('rowspan') || 1));
        const head = c.tagName === 'TH' || /columnheader/.test(c.getAttribute('role') || '');
        for (let dy = 0; dy < down; dy++) for (let dx = 0; dx < span; dx++) {
          (grid[y + dy] ||= [])[x + dx] = { text: cellText(c), head, el: c, top: dy === 0 };
        }
        x += span;
      }
    });
    // Leading rows made only of header cells are the header (often two rows: "City proper" over "Population").
    let nHead = 0;
    while (nHead < grid.length && grid[nHead].length && grid[nHead].every((c) => c?.head)) nHead++;
    const width = Math.max(...grid.map((r) => r.length));
    const headers = [];
    for (let x = 0; x < width; x++) {
      const parts = [];
      for (let y = 0; y < nHead; y++) { const t = grid[y][x]?.text; if (t && parts.at(-1) !== t) parts.push(t); }
      headers.push(parts.join(' / ') || `col${x + 1}`);
    }
    const body = grid.slice(nHead).map((r) => Array.from({ length: width }, (_, x) => r[x]?.text ?? '')).filter((r) => r.some(Boolean));
    return { headers, rows: body };
  }
  function listRows(l) {
    const items = [...l.children].filter((c) => c.tagName === 'LI' || c.getAttribute('role') === 'listitem' || l.tagName === 'DIV');
    return { headers: ['text', 'url'], rows: items.map((li) => [cellText(li), li.querySelector('a[href]')?.href || '']).filter((r) => r[0]) };
  }
  function extract({ ref, selector, format = 'json', max_rows = 500 }) {
    let el = ref ? getEl(ref) : selector ? document.querySelector(selector) : null;
    if (selector && !el) throw new Error(`Nothing matches the selector ${selector}`);
    if (!el) {
      // biggest table on the page, else the biggest list
      const tables = [...document.querySelectorAll('table, [role=table], [role=grid]')].map((t) => [t, tableRows(t).rows.length]);
      const lists = [...document.querySelectorAll('ul, ol, [role=list]')].map((l) => [l, l.children.length]);
      const best = (arr) => arr.sort((a, b) => b[1] - a[1])[0];
      const bt = best(tables);
      el = bt && bt[1] > 0 ? bt[0] : best(lists)?.[0];
      if (!el) throw new Error('No table or list on this page. Pass ref or selector of the element that holds the rows.');
    }
    const tableEl = el.closest('table, [role=table], [role=grid], [role=treegrid]') || el.querySelector('table, [role=table], [role=grid]');
    const listEl = el.matches('ul, ol, [role=list]') ? el : el.querySelector('ul, ol, [role=list]');
    let data;
    if (tableEl) data = tableRows(tableEl);
    else if (listEl) data = listRows(listEl);
    else {
      // repeated children (cards): each child becomes one row
      const kids = [...el.children].filter((c) => cellText(c));
      data = { headers: ['text', 'url'], rows: kids.map((c) => [cellText(c), c.querySelector('a[href]')?.href || c.closest('a[href]')?.href || '']) };
    }
    const total = data.rows.length;
    const rows = data.rows.slice(0, max_rows);
    let out;
    if (format === 'csv') {
      const q = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
      out = [data.headers, ...rows].map((r) => r.map((v) => q(String(v ?? ''))).join(',')).join('\n');
    } else {
      out = JSON.stringify(rows.map((r) => Object.fromEntries(data.headers.map((h, i) => [h, r[i] ?? '']))), null, 1);
    }
    return `${total} row${total === 1 ? '' : 's'}${total > rows.length ? ` (showing the first ${rows.length}; pass max_rows for more)` : ''}, columns: ${data.headers.join(', ')}\n\n${out}`;
  }

  // ------------------------------------------------------------ frames
  // Each frame is told its Chrome frame id. A parent finds which <iframe> holds which child frame by posting a
  // probe into each iframe's window: the child answers with its id, and only an answer whose source really is
  // that iframe's window counts. The parent reports where each iframe's content box sits in its viewport.
  let myFrameId = 0;
  function ping({ frameId = 0 } = {}) { myFrameId = frameId; return true; }
  addEventListener('message', (e) => {
    const d = e.data;
    if (d && typeof d === 'object' && d.__cbProbe && e.source === parent && parent !== window) {
      try { e.source.postMessage({ __cbAck: d.__cbProbe, i: d.i, frameId: myFrameId }, '*'); } catch {}
    }
  });
  async function frameOwners() {
    const frames = [];
    const walk = (n) => {
      if (n.tagName === 'IFRAME' || n.tagName === 'FRAME') frames.push(n);
      for (const c of childrenOf(n)) if (c.nodeType === 1) walk(c);
    };
    walk(document.documentElement);
    if (!frames.length) return [];
    const nonce = Math.random().toString(36).slice(2);
    const found = new Map();
    const onMsg = (e) => {
      const d = e.data;
      if (!d || d.__cbAck !== nonce) return;
      const f = frames[d.i];
      if (f && e.source === f.contentWindow && !found.has(d.i)) found.set(d.i, d.frameId);
    };
    addEventListener('message', onMsg);
    frames.forEach((f, i) => { try { f.contentWindow?.postMessage({ __cbProbe: nonce, i }, '*'); } catch {} });
    for (let t = 0; t < 12 && found.size < frames.length; t++) await new Promise((r) => setTimeout(r, 25));
    removeEventListener('message', onMsg);
    return [...found].map(([i, frameId]) => {
      const f = frames[i];
      const r = f.getBoundingClientRect();
      const cs = getComputedStyle(f);
      const x = r.left + f.clientLeft + parseFloat(cs.paddingLeft || 0);
      const y = r.top + f.clientTop + parseFloat(cs.paddingTop || 0);
      return { frameId, x, y, w: r.width, h: r.height, title: attr(f, 'title'), ref: refFor(f, 'iframe', attr(f, 'title') || attr(f, 'name')), visible: cs.visibility !== 'hidden' && cs.display !== 'none' && r.width > 1 && r.height > 1 };
    });
  }

  // ------------------------------------------------------------ input arrival
  // The last time this frame really received a mouse, key or wheel event (our CDP input is trusted, like a
  // user's). background.js asks after each click or key: when no frame got it, something outside the page, such
  // as a native Chrome popup, swallowed it.
  let lastInput = 0;
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click', 'contextmenu', 'keydown', 'keyup', 'wheel']) {
    addEventListener(type, () => { lastInput = Date.now(); }, { capture: true, passive: true });
  }
  const born = performance.timeOrigin;
  function inputSince({ t = 0 } = {}) { return { got: lastInput >= t, born, top: window === window.top }; }

  const fns = { readPage, find, formInput, pageText, refPoint, scrollToRef, setFiles, dropFiles, overlay, attention, attentionRect, askTexts, extract, ping, frameOwners, inputSince };

  window.__chromeBridge = {
    async call(fn, args) {
      try {
        if (!fns[fn]) throw new Error('Unknown page function ' + fn);
        return { value: await fns[fn](args || {}) };
      } catch (e) {
        return { error: String(e && e.message ? e.message : e) };
      }
    },
  };
})();
