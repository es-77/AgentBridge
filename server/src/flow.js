// Turns the browser steps a Claude session took into a Playwright script you can run again (export_flow).
// Steps are recorded as they happen (tools.js). Refs (ref_12) only exist inside Chrome Bridge, so each one is
// translated to a Playwright locator from the role and name read_page / find showed for it.

const LINE = /^\s*([a-z]+)(?: "([^"]*)")? \[(ref_\d+(?:_f\d+)?)\](.*)$/;
const FRAME_HEAD = /^--- inside iframe (ref_\d+(?:_f\d+)?)(?: "([^"]*)")? \(frame f(\d+), (.+)\) ---$/;
const ROLES = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'slider',
  'spinbutton', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem', 'heading', 'img', 'cell', 'row',
  'columnheader', 'dialog', 'navigation', 'region', 'list', 'listitem', 'table', 'form', 'article', 'banner', 'main']);

const normalizeUrl = (u) => (/^[a-z][a-z0-9+.-]*:/i.test(u) ? u : /^(localhost|127\.|\[::1\])/.test(u) ? `http://${u}` : `https://${u}`);

function leadWords(text) {
  const lead = String(text).replace(/…$/, '').split(/[^\p{L}\p{N}\s,.-]/u)[0];
  return lead.trim().split(/\s+/).slice(0, 6).join(' ');
}

export class FlowRecorder {
  constructor() {
    this.steps = [];
    this.refs = new Map(); // ref -> { role, name, password }
    this.frames = new Map(); // frame id -> url of the iframe's document
    this.viewport = null;
  }

  // Learn ref -> role/name from what read_page and find printed.
  learn(text) {
    for (const line of String(text).split('\n')) {
      const fh = FRAME_HEAD.exec(line);
      if (fh) { this.frames.set(fh[3], { title: fh[2] || '', url: fh[4] }); continue; }
      const m = LINE.exec(line);
      if (m) this.refs.set(m[3], { role: m[1], name: m[2] ?? '', password: /type=password/.test(m[4]) });
    }
  }

  record(name, args, content) {
    const text = (Array.isArray(content) ? content : content?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    if (name === 'read_page' || name === 'find') return this.learn(text);
    if (name === 'computer' && ['screenshot', 'zoom'].includes(args.action)) return;
    if (!['navigate', 'computer', 'form_input', 'file_upload', 'wait_for', 'wait_for_user', 'javascript_tool', 'tabs_create', 'tabs_close', 'emulate'].includes(name)) return;
    const step = { name, args: { ...args }, at: Date.now() };
    if (name === 'navigate') {
      const m = /^Tab (\d+): (\S+)/.exec(text);
      if (m) {
        step.tabId = Number(m[1]);
        // still loading: the tab still shows the old address, so keep the one Claude asked for
        step.url = /\(still loading\)/.test(text) && !/^(back|forward)$/.test(args.url) ? normalizeUrl(args.url) : m[2];
      }
      if (/^about:blank/.test(step.url || args.url)) return;
      const prev = this.steps.at(-1);
      if (prev?.name === 'navigate' && prev.url === step.url && (prev.tabId ?? prev.args.tabId) === (step.tabId ?? args.tabId)) return;
    }
    if (name === 'tabs_create') { const m = /Created tab (\d+)/.exec(text); if (m) step.tabId = Number(m[1]); }
    if (args.ref) step.target = this.refs.get(args.ref) || null;
    this.steps.push(step);
    if (this.steps.length > 2000) this.steps.shift();
  }

  clear() { this.steps = []; }

  // A CSS selector for the <iframe> that holds frame `id`. Its title when no other known frame shares it; else
  // the narrowest piece of its address (host, then path, then path + query) that tells it apart. MDN, for one,
  // has seven iframes all titled "runner" with the same path, differing only by host.
  frameSelector(id) {
    const f = this.frames.get(id);
    if (!f) return 'iframe';
    const others = [...this.frames].filter(([k]) => k !== id).map(([, o]) => o);
    if (f.title && !others.some((o) => o.title === f.title)) return `iframe[title="${f.title}"]`;
    let u;
    try { u = new URL(f.url); } catch { return f.title ? `iframe[title="${f.title}"]` : 'iframe'; }
    const same = others.filter((o) => !f.title || o.title === f.title).map((o) => { try { return new URL(o.url); } catch { return null; } }).filter(Boolean);
    const t = f.title ? `[title="${f.title}"]` : '';
    if (!same.some((o) => o.host === u.host)) return `iframe${t}[src*="//${u.host}/"]`;
    if (!same.some((o) => o.pathname === u.pathname)) return `iframe${t}[src*="${u.pathname}"]`;
    return `iframe${t}[src*="${(u.pathname + u.search).replace(/"/g, '\\"')}"]`;
  }

  toScript() {
    const out = [];
    const pages = new Map(); // tabId -> variable
    const js = (v) => JSON.stringify(v);
    const pageFor = (tabId, create = false) => {
      if (tabId == null) tabId = [...pages.keys()].at(-1) ?? 'first';
      if (!pages.has(tabId)) {
        const v = pages.size ? `page${pages.size + 1}` : 'page';
        pages.set(tabId, v);
        out.push(`  const ${v} = await context.newPage();`);
      }
      return pages.get(tabId);
    };
    const locator = (p, ref, t) => {
      const fr = /_f(\d+)$/.exec(ref);
      let base = p;
      if (fr) {
        // by the iframe's title when it has one, else by the path of its address (src may be relative)
        base = `${p}.frameLocator(${js(this.frameSelector(fr[1]))})`;
      }
      if (!t) return null;
      // find/read_page cut long names with "…", and their text drops inline code and changes quotes, so match
      // only the opening words, up to the first quote or symbol (at most six words).
      const cut = /…$/.test(t.name || '');
      const name = cut ? leadWords(t.name) : t.name;
      if (ROLES.has(t.role) && name) return cut ? `${base}.getByRole(${js(t.role)}, { name: ${js(name)} }).first()` : `${base}.getByRole(${js(t.role)}, { name: ${js(name)}, exact: true })`;
      if (ROLES.has(t.role)) return `${base}.getByRole(${js(t.role)}).first()`;
      if (name) return cut ? `${base}.getByText(${js(name)}).first()` : `${base}.getByText(${js(name)}, { exact: true })`;
      return null;
    };
    const key = (combo) => combo.split('+').map((k) => ({ cmd: 'Meta', command: 'Meta', meta: 'Meta', ctrl: 'Control', control: 'Control', alt: 'Alt', option: 'Alt', shift: 'Shift', enter: 'Enter', return: 'Enter', esc: 'Escape', escape: 'Escape', tab: 'Tab', space: 'Space', backspace: 'Backspace', delete: 'Delete', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End' }[k.toLowerCase()] || (k.length === 1 ? k : k[0].toUpperCase() + k.slice(1)))).join('+');

    let needText = false;
    for (const st of this.steps) {
      const a = st.args;
      const say = a.action_summary ? `  // ${a.action_summary}` : null;
      if (say) out.push(say);
      if (st.name === 'tabs_create') { pageFor(st.tabId, true); continue; }
      if (st.name === 'tabs_close') { const p = pages.get(a.tabId); if (p) out.push(`  await ${p}.close();`); continue; }
      if (st.name === 'navigate') {
        const p = pageFor(st.tabId ?? a.tabId);
        if (a.url === 'back') out.push(`  await ${p}.goBack();`);
        else if (a.url === 'forward') out.push(`  await ${p}.goForward();`);
        else out.push(`  await ${p}.goto(${js(st.url || a.url)});`);
        continue;
      }
      const p = pageFor(a.tabId);
      const loc = a.ref ? locator(p, a.ref, st.target) : null;
      const noLoc = a.ref && !loc ? `  // ${a.ref}: Chrome Bridge never showed its role and name, so it can't be turned into a locator here.` : null;
      if (st.name === 'computer') {
        const c = a.coordinate;
        const clickOpts = { left_click: '', double_click: '{ clickCount: 2 }', triple_click: '{ clickCount: 3 }', right_click: "{ button: 'right' }" };
        if (a.action in clickOpts) {
          const o = clickOpts[a.action];
          if (loc) out.push(`  await ${loc}.click(${o});`);
          else if (c) out.push(`  await ${p}.mouse.click(${c[0]}, ${c[1]}${o ? ', ' + o : ''}); // screen position`);
          else if (noLoc) out.push(noLoc);
        } else if (a.action === 'hover') {
          if (loc) out.push(`  await ${loc}.hover();`); else if (c) out.push(`  await ${p}.mouse.move(${c[0]}, ${c[1]});`); else if (noLoc) out.push(noLoc);
        } else if (a.action === 'type') out.push(`  await ${p}.keyboard.insertText(${js(a.text)});`);
        else if (a.action === 'key') {
          for (let r = 0; r < Math.max(1, a.repeat || 1); r++) for (const k of String(a.text).trim().split(/\s+/)) out.push(`  await ${p}.keyboard.press(${js(key(k))});`);
        } else if (a.action === 'scroll' && c) {
          const d = Math.min(10, Math.max(1, a.scroll_amount || 3)) * 100;
          const dir = a.scroll_direction;
          out.push(`  await ${p}.mouse.move(${c[0]}, ${c[1]});`, `  await ${p}.mouse.wheel(${dir === 'left' ? -d : dir === 'right' ? d : 0}, ${dir === 'up' ? -d : dir === 'down' ? d : 0});`);
        } else if (a.action === 'scroll_to') { if (loc) out.push(`  await ${loc}.scrollIntoViewIfNeeded();`); else if (noLoc) out.push(noLoc); }
        else if (a.action === 'left_click_drag' && c && a.start_coordinate) {
          const s = a.start_coordinate;
          out.push(`  await ${p}.mouse.move(${s[0]}, ${s[1]});`, `  await ${p}.mouse.down();`, `  await ${p}.mouse.move(${c[0]}, ${c[1]}, { steps: 12 });`, `  await ${p}.mouse.up();`);
        } else if (a.action === 'wait') out.push(`  await ${p}.waitForTimeout(${Math.round((a.duration ?? 1) * 1000)});`);
        continue;
      }
      if (st.name === 'form_input') {
        if (!loc) { if (noLoc) out.push(noLoc); continue; }
        const t = st.target;
        if (t.role === 'combobox' || t.role === 'listbox') out.push(`  await ${loc}.selectOption(${js(String(a.value))});`);
        else if (['checkbox', 'radio', 'switch'].includes(t.role)) out.push(`  await ${loc}.setChecked(${typeof a.value === 'boolean' ? a.value : /^(true|1|yes|on|checked)$/i.test(String(a.value))});`);
        else if (t.password) out.push(`  await ${loc}.fill(process.env.FLOW_PASSWORD ?? ''); // password: set FLOW_PASSWORD, never stored here`);
        else out.push(`  await ${loc}.fill(${js(String(a.value))});`);
        continue;
      }
      if (st.name === 'file_upload') { if (loc) out.push(`  await ${loc}.setInputFiles(${js(a.paths || [])});`); else if (noLoc) out.push(noLoc); continue; }
      if (st.name === 'wait_for') {
        const state = a.gone ? 'hidden' : 'visible';
        if (a.url) out.push(`  await ${p}.waitForURL((u) => ${a.gone ? '!' : ''}u.href.includes(${js(a.url)}));`);
        if (a.text) { needText = true; out.push(`  await waitForText(${p}, ${js(a.text)}${a.gone ? ', true' : ''});`); }
        if (a.selector) out.push(`  await ${p}.locator(${js(a.selector)}).first().waitFor({ state: ${js(state)} });`);
        continue;
      }
      if (st.name === 'wait_for_user') { out.push(`  // Claude handed this step to you: ${a.message || ''}`, `  await ${p}.pause(); // do it in the browser, then press Resume in the inspector`); continue; }
      if (st.name === 'javascript_tool') { out.push(`  await ${p}.evaluate(${js(a.text)});`); continue; }
      if (st.name === 'emulate') { out.push(`  // Claude emulated: ${JSON.stringify({ device: a.device, width: a.width, height: a.height, color_scheme: a.color_scheme, network: a.network, reset: a.reset })}. Set the matching context options in newContext() to repeat it.`); continue; }
    }

    const vp = this.viewport ? `{ viewport: { width: ${this.viewport.width}, height: ${this.viewport.height} } }` : '';
    return [
      `// Recorded by Chrome Bridge from a Claude session on ${new Date().toISOString().slice(0, 16).replace('T', ' ')}: ${this.steps.length} steps.`,
      '// Run it: npm i playwright && npx playwright install chromium && node <this file>',
      '// Clicks by screen position assume the same window size as when it was recorded.',
      "import { chromium } from 'playwright';",
      '',
      ...(needText ? [
        '// Like Chrome Bridge\'s wait_for: the text may be in any frame; case and spacing are ignored.',
        'async function waitForText(page, text, gone = false, timeoutMs = 30000) {',
        "  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();",
        '  const want = norm(text);',
        '  for (const end = Date.now() + timeoutMs; Date.now() < end; await page.waitForTimeout(250)) {',
        "    const texts = await Promise.all(page.frames().map((f) => f.evaluate(() => document.body?.innerText || '').catch(() => '')));",
        '    if (texts.some((t) => norm(t).includes(want)) !== gone) return;',
        '  }',
        '  throw new Error(`Timed out waiting for "${text}" to ${gone ? \'go away\' : \'appear\'}`);',
        '}',
        '',
      ] : []),
      "const browser = await chromium.launch({ headless: process.env.HEADLESS === '1' }); // HEADLESS=1 to run it unseen",
      `const context = await browser.newContext(${vp});`,
      'try {',
      ...(out.length ? out : ['  // (no steps)']),
      '} finally {',
      '  await browser.close();',
      '}',
      '',
    ].join('\n');
  }
}
