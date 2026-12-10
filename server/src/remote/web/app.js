// Chrome Bridge Remote: the phone side. Talks to the remote service on the computer over one WebSocket.
// The link's secret (#k=…) is read once, kept on this site only, and removed from the address bar.
(() => {
  const $ = (id) => document.getElementById(id);
  const KEYS = { enter: '\r', esc: '\x1b', up: '\x1b[A', down: '\x1b[B', tab: '\t', ctrlc: '\x03', 1: '1', 2: '2', 3: '3' };
  const STATUS = { working: 'Working', idle: 'Idle', waiting: 'Waiting for you', asking: 'Asking', ended: 'Ended' };

  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get('k')) {
    localStorage.setItem('cb-k', hash.get('k'));
    history.replaceState(null, '', location.pathname + location.search);
  }
  const k = localStorage.getItem('cb-k');
  let dev = null;
  try { dev = JSON.parse(localStorage.getItem('cb-device')); } catch {}
  if (!dev?.id) dev = { id: crypto.randomUUID(), token: '' };
  const saveDev = () => localStorage.setItem('cb-device', JSON.stringify(dev));
  saveDev();

  const ua = navigator.userAgent;
  const devName = () => {
    const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Device';
    const br = /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    return `${os} · ${br}`;
  };

  let ws = null;
  let ready = false;
  let retry = 0;
  let sessions = [];
  let openId = null;
  let agentLabel = 'Agent'; // the open session's agent, e.g. Claude, shown on its bubbles
  let term = null;

  // ------------------------------------------------------------ views and address (?s=<id>&tab=chat|terminal)
  const show = (view) => {
    for (const v of ['v-msg', 'v-list', 'v-session']) $(v).hidden = v !== view;
    $('back').hidden = view !== 'v-session';
  };
  const message = (title, text, code = '') => {
    $('msg-title').textContent = title;
    $('msg-text').textContent = text;
    $('code').textContent = code;
    show('v-msg');
  };
  const route = () => {
    const p = new URLSearchParams(location.search);
    return { s: p.get('s'), tab: p.get('tab') === 'terminal' ? 'terminal' : 'chat' };
  };
  const go = (s, tab = 'chat', push = true) => {
    history[push ? 'pushState' : 'replaceState'](null, '', s ? `?s=${encodeURIComponent(s)}&tab=${tab}` : location.pathname);
    render();
  };
  addEventListener('popstate', render);
  $('back').onclick = () => go(null);
  for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => go(route().s, b.dataset.tab, false);

  const send = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
  const logo = (s) => {
    if (!s.logo) { const m = document.createElement('span'); m.className = 'mark'; return m; }
    const img = document.createElement('img');
    img.src = `/agents/${encodeURIComponent(s.agent)}.svg`;
    img.alt = '';
    img.onerror = () => { img.style.visibility = 'hidden'; };
    return img;
  };
  const pill = (status) => {
    const p = document.createElement('span');
    p.className = `pill ${status}`;
    p.textContent = STATUS[status] || status;
    return p;
  };

  function header(s) {
    const who = $('who');
    who.replaceChildren();
    if (!s) {
      const m = document.createElement('span'); m.className = 'mark';
      const b = document.createElement('b'); b.textContent = 'Chrome Bridge';
      return who.append(m, b);
    }
    const b = document.createElement('b'); b.textContent = s.title;
    who.append(logo(s), b, pill(s.status));
  }

  function render() {
    if (!ready) return;
    const { s, tab } = route();
    const sess = s && sessions.find((x) => x.id === s);
    if (!sess) {
      if (openId) { send({ type: 'close' }); openId = null; }
      header(null);
      show('v-list');
      const list = $('sessions');
      list.replaceChildren(...sessions.map((x) => {
        const li = document.createElement('li');
        if (x.status === 'ended') li.className = 'ended';
        const t = document.createElement('span'); t.className = 't'; t.textContent = x.title;
        const l = document.createElement('span'); l.className = 'l'; l.textContent = plain(x.last) || (x.status === 'ended' ? 'Ended' : 'No replies yet');
        li.append(logo(x), t, pill(x.status));
        // Its tab group in Chrome, when it has one, so it can be told apart there too.
        if (x.chrome) li.append(el('span', 'c', `Chrome: ${x.chrome}`));
        li.append(l);
        li.onclick = () => go(x.id);
        return li;
      }));
      $('empty').hidden = sessions.length > 0;
      return;
    }
    header(sess);
    agentLabel = sess.agentName || 'Agent';
    show('v-session');
    if (openId !== sess.id) {
      openId = sess.id;
      $('chat').replaceChildren();
      term?.dispose(); term = null;
      send({ type: 'open', id: sess.id });
    }
    // A live session (started the usual way) has no terminal here: chat only, and messages go in through its hook.
    const live = sess.kind === 'live';
    const view = live ? 'chat' : tab;
    $('tabs').hidden = live;
    $('keys').hidden = live;
    for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === view));
    $('p-chat').hidden = view !== 'chat';
    $('p-terminal').hidden = view !== 'terminal';
    const ended = sess.status === 'ended';
    for (const el of document.querySelectorAll('#keys button, #send button, #text')) el.disabled = ended;
    $('text').placeholder = ended ? 'This session has ended' : 'Message the agent';
    reach(live ? sess : null);
    if (view === 'terminal') requestAnimationFrame(scaleTerm);
    else scrollChat(true);
  }

  // Whether a message reaches a live session now, later, or not until it runs again on the computer.
  function reach(s) {
    $('reach').hidden = !s;
    if (!s) return;
    const btn = $('reach-btn');
    let text = '';
    let action = '';
    if (s.released) { text = 'Handed back to the computer. A message from here takes it back.'; action = 'Control from phone'; }
    else if (s.status === 'waiting') { text = 'Waiting for you: your message goes straight in.'; action = 'Hand back'; }
    else if (s.status === 'working') text = s.woken ? 'Working, from your phone. A new message goes in after its next step.' : 'Working. Your message goes in after its next step.';
    else if (s.status === 'asking') text = s.woken ? 'Asking for permission: answer it below.' : 'Asking for permission on the computer. Answer it there; your message waits.';
    else if (s.reachable) text = 'Idle. Your message wakes it right away: Claude carries on in this conversation, in the background.';
    else text = 'Idle, and it can\'t be woken from here. Your message goes in the next time it runs.';
    if (s.queued) text += ` ${s.queued} queued.`;
    $('reach').className = `reach${s.status === 'waiting' && !s.released ? ' go' : ''}`;
    $('reach-text').textContent = text;
    btn.textContent = action;
    btn.onclick = () => send({ type: s.released ? 'control' : 'release', id: s.id });
  }

  // ------------------------------------------------------------ chat
  // ------------------------------------------------------------ markdown for Claude's replies
  // Built as DOM nodes, never as an HTML string, so nothing in a reply can add markup or script to the page.
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\*[^*\s][^*\n]*\*|\b_[^_\n]+_\b)|(\[[^\]\n]+\]\((https?:\/\/[^\s)]+)\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
  function inline(text, into) {
    let last = 0;
    for (const m of text.matchAll(INLINE)) {
      if (m.index > last) into.append(text.slice(last, m.index));
      const t = m[0];
      if (m[1]) into.append(el('code', null, t.slice(1, -1)));
      else if (m[2]) inline(t.slice(2, -2), into.appendChild(el('strong')));
      else if (m[3]) inline(t.slice(1, -1), into.appendChild(el('em')));
      else {
        const a = el('a', null, m[4] ? t.slice(1, t.indexOf('](')) : t);
        a.href = m[5] || t;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        into.append(a);
      }
      last = m.index + t.length;
    }
    if (last < text.length) into.append(text.slice(last));
    return into;
  }
  // A reply's markdown as one plain line, for the session list's preview.
  const plain = (t) => String(t || '').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/^\s*(#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|`|\*)/g, '').replace(/\s+/g, ' ').trim();
  const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  function markdown(text) {
    const out = document.createDocumentFragment();
    const lines = text.replace(/\r/g, '').split('\n');
    let para = [];
    const flush = () => {
      if (!para.length) return;
      const p = el('p');
      para.forEach((l, i) => { if (i) p.append(el('br')); inline(l, p); });
      out.append(p);
      para = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      let m;
      if ((m = line.match(/^\s*(```|~~~)/))) {
        flush();
        const fence = m[1];
        const code = [];
        while (++i < lines.length && !lines[i].trimStart().startsWith(fence)) code.push(lines[i]);
        out.appendChild(el('pre')).append(el('code', null, code.join('\n')));
      } else if ((m = line.match(/^(#{1,6})\s+(.*)/))) {
        flush();
        out.append(inline(m[2], el('h4', `h${Math.min(m[1].length, 3)}`)));
      } else if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
        flush();
        out.append(el('hr'));
      } else if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
        flush();
        const table = el('table');
        const head = table.appendChild(el('thead')).appendChild(el('tr'));
        for (const c of cells(line)) head.append(inline(c, el('th')));
        const body = table.appendChild(el('tbody'));
        i++;
        while (i + 1 < lines.length && /^\s*\|/.test(lines[i + 1])) {
          const tr = body.appendChild(el('tr'));
          for (const c of cells(lines[++i])) tr.append(inline(c, el('td')));
        }
        out.appendChild(el('div', 'tablewrap')).append(table);
      } else if ((m = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)/))) {
        flush();
        const ordered = /\d/.test(m[1]);
        const list = el(ordered ? 'ol' : 'ul');
        if (ordered && parseInt(m[1], 10) > 1) list.start = parseInt(m[1], 10);
        let item = inline(m[2], list.appendChild(el('li')));
        while (i + 1 < lines.length) {
          const next = lines[i + 1];
          const n = next.match(/^\s*([-*+]|\d+[.)])\s+(.*)/);
          if (n && /\d/.test(n[1]) === ordered && !/^\s{2,}/.test(next)) { item = inline(n[2], list.appendChild(el('li'))); i++; }
          else if (n || /^\s{2,}\S/.test(next)) { item.append(el('br')); inline(next.trim(), item); i++; } // nested or wrapped
          else break;
        }
        out.append(list);
      } else if ((m = line.match(/^\s*>\s?(.*)/))) {
        flush();
        const q = el('blockquote');
        inline(m[1], q);
        while (i + 1 < lines.length && (m = lines[i + 1].match(/^\s*>\s?(.*)/))) { q.append(el('br')); inline(m[1], q); i++; }
        out.append(q);
      } else if (!line.trim()) flush();
      else para.push(line);
    }
    flush();
    return out;
  }

  function chatItem(item) {
    const li = document.createElement('li');
    li.className = item.role;
    // Who said it and when, on top of each bubble, so one message is easy to tell from the next.
    const who = item.role === 'agent' ? agentLabel : item.role === 'you' ? 'You' : '';
    const time = item.at ? new Date(item.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    if (who) li.append(el('span', 'from', time ? `${who} · ${time}` : who));
    if (item.role === 'agent') { li.classList.add('md'); li.append(markdown(item.text)); }
    else if (who) li.append(item.text);
    else li.textContent = item.text;
    if (item.role === 'ask' && item.ask) {
      const row = el('div', 'askrow');
      for (const [label, allow] of [['Allow', true], ['Deny', false]]) {
        const b = el('button', allow ? 'allow' : 'deny', label);
        b.onclick = () => { row.querySelectorAll('button').forEach((x) => { x.disabled = true; }); send({ type: 'permission', id: openId, ask: item.ask, allow }); };
        row.append(b);
      }
      li.append(row);
    }
    if (item.note === 'queued') li.append(Object.assign(document.createElement('span'), { className: 'note', textContent: 'Queued' }));
    return li;
  }
  function scrollChat(force) {
    const p = $('p-chat');
    if (force || p.scrollHeight - p.scrollTop - p.clientHeight < 120) p.scrollTop = p.scrollHeight;
  }
  function setChat(items) {
    const ol = $('chat');
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'none';
      li.textContent = 'Your prompts and the agent\'s replies show here once its hooks are installed (npm run hooks -- install).';
      return ol.replaceChildren(li);
    }
    ol.replaceChildren(...items.map(chatItem));
    scrollChat(true);
  }

  // ------------------------------------------------------------ terminal (the computer's size; the font scales to fit)
  function ensureTerm(cols, rows) {
    if (!term) {
      term = new Terminal({ cols, rows, fontSize: 12, scrollback: 4000, cursorBlink: false, fontFamily: 'ui-monospace, Menlo, monospace', theme: { background: '#0e1014' } });
      term.open($('term'));
      term.onData((d) => send({ type: 'input', id: openId, data: d }));
    } else if (term.cols !== cols || term.rows !== rows) {
      term.resize(cols, rows);
    }
    scaleTerm();
  }
  function scaleTerm() {
    if (!term || $('p-terminal').hidden) return;
    const width = $('term-wrap').clientWidth - 16;
    term.options.fontSize = Math.max(8, Math.min(14, Math.floor(width / (term.cols * 0.6))));
  }
  addEventListener('resize', scaleTerm);

  // ------------------------------------------------------------ composer
  const text = $('text');
  const grow = () => { text.style.height = 'auto'; text.style.height = `${Math.min(140, text.scrollHeight)}px`; };
  text.addEventListener('input', grow);
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('send').requestSubmit(); }
  });
  $('send').onsubmit = (e) => {
    e.preventDefault();
    if (!openId) return;
    send({ type: 'send', id: openId, text: text.value });
    text.value = '';
    grow();
  };
  for (const b of document.querySelectorAll('[data-key]')) b.onclick = () => openId && send({ type: 'input', id: openId, data: KEYS[b.dataset.key] });

  // ------------------------------------------------------------ connection
  const CLOSED = {
    4401: ['This link no longer works', 'Get the current link from your computer: bridge remote link (or the Chrome Bridge popup).'],
    4403: ['Remote access is off', 'Turn it on from your computer: bridge remote on.'],
    4408: ['Not approved in time', 'Reload this page to try again.'],
    4429: ['Too many attempts', 'Wait a few minutes, then reload.'],
  };
  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => send({ type: 'hello', k, device: { id: dev.id, token: dev.token, name: devName() } });
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'pairing') message('Approve this phone', `On your computer, open the Chrome Bridge popup. If it shows the same code, press Allow.`, m.code);
      else if (m.type === 'paired') { dev.token = m.token; saveDev(); }
      else if (m.type === 'ready') { ready = true; retry = 0; $('net').classList.add('on'); render(); }
      else if (m.type === 'sessions') { sessions = m.list; render(); }
      else if (m.type === 'screen' && m.id === openId) { ensureTerm(m.cols, m.rows); term.reset(); term.write(m.data); }
      else if (m.type === 'out' && m.id === openId && term) term.write(m.data);
      else if (m.type === 'resize' && m.id === openId) ensureTerm(m.cols, m.rows);
      else if (m.type === 'chat' && m.id === openId) setChat(m.items);
      else if (m.type === 'chat-add' && m.id === openId) {
        $('chat').querySelector('.none')?.remove();
        $('chat').append(chatItem(m.item));
        scrollChat(false);
      }
    };
    ws.onclose = (e) => {
      $('net').classList.remove('on');
      ready = false;
      openId = null;
      const why = CLOSED[e.code];
      if (why) return message(e.reason === 'denied on the computer' ? 'This phone was denied' : why[0], why[1]);
      setTimeout(connect, Math.min(10000, 500 * 2 ** retry++));
    };
  }

  if (!k) message('Open the full link', 'Open the remote link from your computer; it ends with #k=…. The Chrome Bridge popup shows it again (Copy link or QR).');
  else { message('Connecting…', ''); connect(); }
})();
