// MCP tool definitions and handlers. Most tools are forwarded to the extension; screenshots ids,
// uploads from disk, GIF recording and batching are handled here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROJECT_DIR, CHOICE_FILE } from './config.js';
import { encodeGif } from './gif.js';
import { MultipleBrowsersError } from './bridge.js';
import { FlowRecorder } from './flow.js';

const TAB = { type: 'number', description: 'Tab id from tabs_context. Must be in this session\'s tab group.' };
const SUMMARY = {
  type: 'string',
  description: 'A few words on what this action does on the page and to what, e.g. "Opens the Filters menu". Shown in the extension\'s activity log. No secrets.',
};

export const TOOL_DEFS = [
  {
    name: 'tabs_context',
    description: 'List the tabs in this session\'s Chrome tab group (ids, titles, urls). Call this first in every session. With createIfEmpty, opens a tab group for this session in the user\'s current window when there is none. Pass name to label the group with the task.',
    inputSchema: { type: 'object', properties: { createIfEmpty: { type: 'boolean', description: 'Create a tab group with one empty tab if the session has no tabs.' }, name: { type: 'string', description: 'Short task name for this session\'s tab group, e.g. "Flight search" (2-4 words). Shown on the group chip so the user knows what this group is for.' } } },
  },
  {
    name: 'tabs_create',
    description: 'Open a new empty tab in this session\'s tab group and return its id. Close tabs you open with tabs_close when you are done, unless the user wants them kept.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Short task name for this session\'s tab group, e.g. "Flight search" (2-4 words). Shown on the group chip so the user knows what this group is for.' } } },
  },
  {
    name: 'tabs_close',
    description: 'Close a tab in this session\'s tab group.',
    inputSchema: { type: 'object', properties: { tabId: TAB }, required: ['tabId'] },
  },
  {
    name: 'navigate',
    description: 'Go to a URL (https:// is added when missing; localhost gets http://), or "back" / "forward" in history. Waits for the page to load. tabId may be omitted for a URL: the session\'s first tab is used (and created if needed).',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'URL, or "back" / "forward".' }, tabId: TAB },
      required: ['url'],
    },
  },
  {
    name: 'computer',
    description: [
      'Mouse, keyboard and screenshots in a tab. Coordinates are viewport CSS pixels (the screenshot reports how image pixels map to them).',
      'Take a screenshot before clicking on something you located visually; prefer refs from read_page/find when you have them.',
      'Actions: left_click, right_click, double_click, triple_click (coordinate or ref, optional modifiers); type (text); key (space-separated keys/combos like "Enter", "cmd+a", "shift+Tab", optional repeat);',
      'screenshot (optional scale 0.1-1, save_to_disk); zoom (region [x0,y0,x1,y1]); scroll (coordinate, scroll_direction, scroll_amount); scroll_to (ref); left_click_drag (start_coordinate -> coordinate); hover (coordinate or ref); wait (duration ≤ 10 s).',
      'Page zoom shortcuts are refused; use zoom.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['left_click', 'right_click', 'double_click', 'triple_click', 'type', 'key', 'screenshot', 'zoom', 'scroll', 'scroll_to', 'left_click_drag', 'hover', 'wait'] },
        tabId: TAB,
        coordinate: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[x, y] in viewport CSS pixels. End point for left_click_drag.' },
        start_coordinate: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[x, y] start for left_click_drag.' },
        ref: { type: 'string', description: 'Element ref (ref_N) from read_page or find. Alternative to coordinate; required for scroll_to.' },
        text: { type: 'string', description: 'Text to type, or keys for the key action.' },
        modifiers: { type: 'string', description: 'For clicks: "ctrl", "shift", "alt", "cmd", combined with "+".' },
        repeat: { type: 'number', minimum: 1, maximum: 100, description: 'Repeat count for key.' },
        scroll_direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        scroll_amount: { type: 'number', minimum: 1, maximum: 10, description: 'Wheel ticks (default 3).' },
        region: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: '[x0, y0, x1, y1] viewport region for zoom.' },
        duration: { type: 'number', minimum: 0, maximum: 10, description: 'Seconds for wait.' },
        scale: { type: 'number', minimum: 0.1, maximum: 1, description: 'Screenshot size factor (0.5 = half width and height, about a quarter of the tokens).' },
        save_to_disk: { type: 'boolean', description: 'Also save the screenshot/zoom image under projects/chrome-bridge/screenshots/ and return the path.' },
        action_summary: SUMMARY,
      },
      required: ['action', 'tabId'],
    },
  },
  {
    name: 'read_page',
    description: 'Accessibility-tree view of the page: roles, names, values and ref_N handles to use with computer, form_input and scroll_to. filter "interactive" lists only buttons/links/inputs. Output is cut at max_chars (default 50000) at a line boundary; use depth or ref_id to focus. Refs stay valid until the page navigates. Password values are never shown.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: TAB,
        filter: { type: 'string', enum: ['interactive', 'all'] },
        depth: { type: 'number', description: 'Max tree depth (default 15).' },
        ref_id: { type: 'string', description: 'Read only this element and its children.' },
        max_chars: { type: 'number', description: 'Max output characters (default 50000).' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'find',
    description: 'Find up to 20 elements by words that appear on them or their type, e.g. "search bar", "Add to cart button", "email field". Instant keyword and role matching, no model. Returns refs. If nothing matches, the result includes a screenshot: look at it (or read_page with filter "interactive") and pick the element yourself; you are the model that understands the page.',
    inputSchema: { type: 'object', properties: { tabId: TAB, query: { type: 'string' } }, required: ['tabId', 'query'] },
  },
  {
    name: 'form_input',
    description: 'Set a form field by ref: text inputs and textareas (works with React), selects (by option value or text), checkboxes/radios (boolean), contenteditable.',
    inputSchema: {
      type: 'object',
      properties: { tabId: TAB, ref: { type: 'string' }, value: { type: ['string', 'boolean', 'number'] }, action_summary: SUMMARY },
      required: ['tabId', 'ref', 'value'],
    },
  },
  {
    name: 'get_page_text',
    description: 'Plain text of the page, article/main content first. Best for reading articles and long text.',
    inputSchema: { type: 'object', properties: { tabId: TAB }, required: ['tabId'] },
  },
  {
    name: 'javascript_tool',
    description: 'Run JavaScript in the page (main world) with REPL semantics: top-level await works and the last expression is returned (JSON for objects). 30 s limit.',
    inputSchema: {
      type: 'object',
      properties: { tabId: TAB, text: { type: 'string', description: 'The code.' }, action: { type: 'string', description: 'Optional, "javascript_exec".' } },
      required: ['tabId', 'text'],
    },
  },
  {
    name: 'read_console_messages',
    description: 'Console messages, uncaught exceptions and browser log entries for the tab (cleared when the page moves to another domain). Always pass a pattern to keep output small.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: TAB,
        pattern: { type: 'string', description: 'Case-insensitive regex on message text or level.' },
        onlyErrors: { type: 'boolean' },
        limit: { type: 'number', description: 'Default 100.' },
        clear: { type: 'boolean', description: 'Clear the buffer after reading.' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'read_network_requests',
    description: 'HTTP requests made by the tab (method, status, type, url with secret-looking query values redacted). Cleared when the page moves to another domain.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: TAB,
        urlPattern: { type: 'string', description: 'Only requests whose url contains this.' },
        limit: { type: 'number', description: 'Default 100.' },
        clear: { type: 'boolean' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'wait_for_user',
    description: 'Hand a step to the user without switching their tab: for a login, CAPTCHA, 2FA code, payment, or a choice only they can make. Claude\'s tab stays in the background; its tab group chip blinks, the tab title flashes and the page shows your message with a Done button. Waits until the user presses Done (then continue), closes the tab, or timeout_s passes. Use it instead of asking the user to switch tabs.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: TAB,
        message: { type: 'string', description: 'What the user should do, in a few words, e.g. "Log in to your Google account, then press Done".' },
        timeout_s: { type: 'number', description: 'How long to wait, in seconds. Leave it out to use the user\'s setting (10 minutes unless they changed it).' },
      },
      required: ['tabId', 'message'],
    },
  },
  {
    name: 'resize_window',
    description: 'Resize the window that holds the tab.',
    inputSchema: { type: 'object', properties: { tabId: TAB, width: { type: 'number' }, height: { type: 'number' } }, required: ['tabId', 'width', 'height'] },
  },
  {
    name: 'file_upload',
    description: 'Attach local files to a file input (by ref from read_page/find). Never click the file input itself (that opens a native picker). The user sets the size limit and which files are refused in the Chrome Bridge settings (by default: 10 MB per call; hidden paths such as .env and .ssh, key/certificate files, ~/Library and hard-linked files are refused). If a file is refused, tell the user and let them decide; never copy it somewhere else to get around a rule.',
    inputSchema: {
      type: 'object',
      properties: { tabId: TAB, ref: { type: 'string' }, paths: { type: 'array', items: { type: 'string' }, description: 'Absolute file paths.' } },
      required: ['tabId', 'ref', 'paths'],
    },
  },
  {
    name: 'upload_image',
    description: 'Upload a recent screenshot (imageId from a computer screenshot/zoom, kept 10 minutes) to a file input (ref) or as a drag-and-drop at a coordinate.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: TAB, imageId: { type: 'string' }, ref: { type: 'string' },
        coordinate: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, filename: { type: 'string' },
      },
      required: ['tabId', 'imageId'],
    },
  },
  {
    name: 'gif_creator',
    description: 'Record the session\'s browser actions as a GIF. start_recording (then take a screenshot), act, stop_recording, export (saved under projects/chrome-bridge/recordings/, path returned), clear. Frames are captured after every action while recording. The GIF shows everything visible, including logged-in data.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start_recording', 'stop_recording', 'export', 'clear'] },
        tabId: TAB,
        filename: { type: 'string' },
        download: { type: 'boolean', description: 'Accepted for compatibility; the GIF is always saved to disk.' },
        options: {
          type: 'object',
          properties: {
            showClickIndicators: { type: 'boolean' }, showDragPaths: { type: 'boolean' }, showProgressBar: { type: 'boolean' },
            quality: { type: 'number', description: '1-30, lower = more colours.' },
          },
        },
      },
      required: ['action', 'tabId'],
    },
  },
  {
    name: 'browser_batch',
    description: 'Run several browser tool calls in one round trip, in order, stopping at the first error. Each item is {name, input} with the same input the tool takes alone (tabId required for page actions). Coordinates in a batch refer to the screenshot taken before the batch.',
    inputSchema: {
      type: 'object',
      properties: {
        actions: {
          type: 'array', minItems: 1,
          items: { type: 'object', properties: { name: { type: 'string' }, input: { type: 'object' } }, required: ['name', 'input'] },
        },
      },
      required: ['actions'],
    },
  },
  {
    name: 'wait_for',
    description: 'Wait until something appears on the page (or, with gone: true, disappears), instead of taking screenshots to check: text, a CSS selector of a visible element, or a URL change. Looks in iframes too. Returns how long it took; errors after timeout_s.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: TAB,
        text: { type: 'string', description: 'Text that should appear (case and spacing ignored).' },
        selector: { type: 'string', description: 'CSS selector of an element that should be visible.' },
        url: { type: 'string', description: 'A part of the URL to wait for, e.g. "/checkout/done".' },
        gone: { type: 'boolean', description: 'Wait for it to disappear instead (a spinner, a "Loading…" text).' },
        timeout_s: { type: 'number', description: 'Seconds to wait, default 10, at most 120.' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'downloads',
    description: 'List files this Chrome downloaded during this Claude session (newest first) with their full paths on disk, so you can read them. Click the download link first; pass wait_s to wait for downloads still in progress.',
    inputSchema: {
      type: 'object',
      properties: {
        wait_s: { type: 'number', description: 'Wait up to this many seconds for in-progress downloads to finish (default 0, at most 300).' },
        minutes: { type: 'number', description: 'Only downloads from the last N minutes (default 30).' },
        limit: { type: 'number', description: 'How many to list (default 10).' },
      },
    },
  },
  {
    name: 'save_pdf',
    description: 'Save the page as a PDF under projects/chrome-bridge/pdfs/ and return its path. For receipts, reports and archiving.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: TAB,
        filename: { type: 'string', description: 'File name without folders, e.g. "invoice-march". Default: the page title and time.' },
        landscape: { type: 'boolean' },
        background: { type: 'boolean', description: 'Include background colours and images (default true).' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'extract',
    description: 'Read a table or list on the page as structured rows (JSON or CSV) instead of parsing screenshots. With no ref or selector it takes the biggest table on the page, else the biggest list. A ref to a container of repeated cards gives one row per card.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: TAB,
        ref: { type: 'string', description: 'Ref of the table, list, or container (from read_page or find). Works inside iframes.' },
        selector: { type: 'string', description: 'CSS selector instead of a ref.' },
        format: { type: 'string', enum: ['json', 'csv'], description: 'Default json.' },
        max_rows: { type: 'number', description: 'Default 500.' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'emulate',
    description: 'Make the tab behave like another device or setting, for testing a site: a phone or tablet screen (iphone, android, ipad), a custom size, dark or light mode, a GPS location, or a slow or offline network. Lasts until reset. Navigate again after changing the device so the site sees the new user agent.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: TAB,
        device: { type: 'string', enum: ['iphone', 'android', 'ipad', 'desktop'], description: 'desktop goes back to the normal screen.' },
        width: { type: 'number', description: 'Custom screen width in CSS pixels (with height, instead of device).' },
        height: { type: 'number' },
        color_scheme: { type: 'string', enum: ['dark', 'light', 'none'] },
        location: { description: '{ latitude, longitude } or "none".', anyOf: [{ type: 'object', properties: { latitude: { type: 'number' }, longitude: { type: 'number' } }, required: ['latitude', 'longitude'] }, { type: 'string', enum: ['none'] }] },
        network: { type: 'string', enum: ['offline', 'slow-3g', 'fast-3g', 'none'] },
        reset: { type: 'boolean', description: 'Undo all emulation on this tab.' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'export_flow',
    description: 'Turn the browser steps this session took into a Playwright script that repeats them, saved under projects/chrome-bridge/flows/. Elements are found by role and name, so it keeps working when the layout moves. Passwords are never written into it. Steps where you used wait_for_user become a pause for the person running it.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'File name without folders, e.g. "book-a-table". Default: flow-<time>.' },
        clear: { type: 'boolean', description: 'Start a fresh recording after exporting.' },
      },
    },
  },
  {
    name: 'list_connected_browsers',
    description: 'List the Chrome browsers connected to the bridge by name (each Chrome shows its name in the Chrome Bridge popup) and which one this session uses.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'select_browser',
    description: 'Choose which connected Chrome this session drives, by the name the user gave you (or its deviceId). Only after the user picked it; never choose for them. All tabs of this session then open in that Chrome.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'The browser name, e.g. "Jade Otter". Case does not matter; a unique part of the name is enough.' }, deviceId: { type: 'string' } } },
  },
];

// Autonomous feedback: after every action that changes the page (and after any error on a tab), a small
// screenshot is attached so Claude sees the result and decides the next step without asking for one.
// BRIDGE_AUTO_SCREENSHOT=on (default) | errors | off; BRIDGE_AUTO_SCREENSHOT_SCALE (default 0.5).
// The user's choices come from the extension's settings page; environment variables, when set, win.
const ENV_AUTO = process.env.BRIDGE_AUTO_SCREENSHOT ? process.env.BRIDGE_AUTO_SCREENSHOT.toLowerCase() : null;
const ENV_SCALE = Number(process.env.BRIDGE_AUTO_SCREENSHOT_SCALE) || null;
export const CONFIG_DEFAULTS = {
  uploadMaxMB: 10, uploadAllowedFolders: [], uploadRefuseHidden: true, uploadRefuseKeys: true, uploadRefuseLibrary: true,
  uploadRefuseHardLinks: true, autoScreenshot: 'on', autoScreenshotScale: 50, waitDefaultMin: 10, waitMaxMin: 30,
};
const ACTING = new Set(['left_click', 'right_click', 'double_click', 'triple_click', 'type', 'key', 'scroll', 'scroll_to', 'left_click_drag', 'hover']);
const changesPage = (name, args) => ['navigate', 'form_input', 'file_upload', 'upload_image', 'wait_for_user'].includes(name) || (name === 'computer' && ACTING.has(args.action));

const RECORDED = new Set(['computer', 'navigate', 'form_input', 'file_upload', 'upload_image']);
const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.csv': 'text/csv', '.json': 'application/json', '.md': 'text/markdown',
  '.html': 'text/html', '.zip': 'application/zip', '.doc': 'application/msword', '.log': 'text/plain',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
};
const CREDENTIAL_EXT = /\.(pem|key|p12|pfx|keystore|jks|kdbx|ovpn|ppk)$/i;
const SETTINGS_HINT = 'The user can change this in the Chrome Bridge settings (Uploads).';

function checkUploadPath(p, cfg) {
  if (!path.isAbsolute(p)) throw new Error(`Use an absolute path: ${p}`);
  const real = fs.realpathSync(p);
  const st = fs.statSync(real);
  if (!st.isFile()) throw new Error(`Not a file: ${p}`);
  const folders = (cfg.uploadAllowedFolders || []).map((f) => { try { return fs.realpathSync(f); } catch { return path.resolve(f); } });
  if (folders.length && !folders.some((f) => real === f || real.startsWith(f.endsWith(path.sep) ? f : f + path.sep))) {
    throw new Error(`Refusing ${p}: uploads are limited to ${folders.join(', ')}. ${SETTINGS_HINT}`);
  }
  if (cfg.uploadRefuseHardLinks && st.nlink > 1) throw new Error(`Refusing ${p}: it has several hard links (package-manager stores do this). Upload a copy. ${SETTINGS_HINT}`);
  const segs = real.split(path.sep).filter(Boolean);
  if (cfg.uploadRefuseHidden && segs.some((s) => s.startsWith('.'))) throw new Error(`Refusing ${p}: hidden files and folders (.env, .ssh, .aws, ...) are not uploaded. ${SETTINGS_HINT}`);
  if (cfg.uploadRefuseKeys && (CREDENTIAL_EXT.test(real) || /^id_(rsa|ed25519|ecdsa|dsa)/.test(path.basename(real)))) throw new Error(`Refusing ${p}: it looks like a key or credential file. ${SETTINGS_HINT}`);
  if (cfg.uploadRefuseLibrary && real.startsWith(path.join(os.homedir(), 'Library') + path.sep)) throw new Error(`Refusing ${p}: files under ~/Library are not uploaded. ${SETTINGS_HINT}`);
  return { real, size: st.size };
}

// The Chrome each Claude session picked, kept for a week so a server Claude Code restarts mid-session keeps
// using the same Chrome instead of asking the user again.
const WEEK = 7 * 24 * 3600 * 1000;
function readChoices() {
  try { return JSON.parse(fs.readFileSync(CHOICE_FILE, 'utf8')); } catch { return {}; }
}
function saveChoice(sessionId, deviceId) {
  const all = readChoices();
  for (const [k, v] of Object.entries(all)) if (!(Date.now() - v.at < WEEK)) delete all[k];
  all[sessionId] = { deviceId, at: Date.now() };
  try { fs.writeFileSync(CHOICE_FILE, JSON.stringify(all), { mode: 0o600 }); } catch {}
}

// A file name from Claude or a page title: no folders, no odd characters.
const safeName = (s) => String(s).replace(/[\/\\]/g, '-').replace(/[^\p{L}\p{N} ._-]+/gu, '').replace(/\s+/g, '-').replace(/^[.-]+/, '').slice(0, 80) || 'file';

export class Tools {
  constructor(bridge, log = () => {}) {
    this.bridge = bridge;
    this.log = log;
    this.selectedBrowser = process.env.BRIDGE_BROWSER || readChoices()[bridge.sessionId]?.deviceId || null;
    this.screenshots = new Map(); // id -> { data, mime, at }
    this.shotSeq = 0;
    this.gif = { recording: false, frames: [] };
    this.flow = new FlowRecorder();
  }

  // Entry point for MCP calls: runs the tool, then attaches the "what the page looks like now" screenshot.
  async run(name, args = {}) {
    let res;
    let error = null;
    try {
      res = await this.call(name, args);
    } catch (e) {
      error = e;
    }
    const failed = !!error || res?.isError;
    const content = error ? [{ type: 'text', text: error.message || String(error) }] : Array.isArray(res) ? res : res.content;
    const acted = name === 'browser_batch' ? this.batchActed : changesPage(name, args);
    const tabId = args.tabId ?? this.lastTabId;
    const cfg = await this.config();
    const auto = ENV_AUTO || cfg.autoScreenshot;
    const scale = Math.min(1, Math.max(0.2, ENV_SCALE || cfg.autoScreenshotScale / 100));
    const want = auto === 'on' ? acted || failed : auto === 'errors' ? failed : false;
    if (want && tabId != null && !(error && /paused by the user|stopped this Claude session|blocked-sites|not in this session|does not exist/.test(error.message))) {
      try {
        const { image } = await this.ext('capture', { tabId, scale, format: 'jpeg' }, 15000);
        const [img, note] = this.imageContent(image, {});
        content.push(img, { type: 'text', text: (failed ? 'Page at the time of the error. ' : 'Page after this action. ') + note.text });
      } catch (e) {
        this.log(`auto screenshot failed: ${e.message}`);
      }
    }
    return { content, ...(failed ? { isError: true } : {}) };
  }

  // The user's settings for the browser this session uses, cached for a second (a call needs them twice).
  async config() {
    if (this.cfgCache && Date.now() - this.cfgCache.at < this.cfgCache.ttl) return this.cfgCache.value;
    let value = { ...CONFIG_DEFAULTS };
    let ttl = 1000;
    try {
      value = { ...value, ...(await this.bridge.browserConfig(this.selectedBrowser)) };
    } catch (e) {
      // No browser yet, or several and none chosen: use the defaults and ask again next time. A hub from an
      // older version never answers, so don't keep waiting on it for every call.
      ttl = /No answer from the hub/.test(e.message) ? 30000 : 0;
    }
    this.cfgCache = { value, ttl, at: Date.now() };
    return value;
  }

  async call(name, args = {}) {
    if (args.tabId != null) this.lastTabId = args.tabId;
    if (changesPage(name, args)) this.batchActed = true;
    const fn = this[`t_${name}`];
    let res;
    if (!fn) {
      if (!TOOL_DEFS.some((t) => t.name === name)) throw new Error(`Unknown tool ${name}`);
      res = await this.forward(name, args);
    } else res = await fn.call(this, args);
    if (!res?.isError) this.flow.record(name, args, res);
    return res;
  }

  async ext(tool, args, timeoutMs) {
    return this.bridge.call(this.selectedBrowser, tool, args, timeoutMs);
  }

  async forward(name, args) {
    let timeout = name === 'navigate' ? 45000 : 60000;
    if (name === 'wait_for_user') {
      const cfg = await this.config();
      timeout = (Math.min(cfg.waitMaxMin * 60, args.timeout_s ?? cfg.waitDefaultMin * 60) + 15) * 1000;
    }
    if (name === 'wait_for') timeout = (Math.min(120, args.timeout_s ?? 10) + 15) * 1000;
    if (name === 'downloads') timeout = (Math.min(300, args.wait_s ?? 0) + 15) * 1000;
    const res = await this.ext(name, args, timeout);
    if (res.tabId != null) this.lastTabId = res.tabId;
    const content = [];
    if (res.image) content.push(...this.imageContent(res.image, args));
    if (res.text) content.push({ type: 'text', text: res.text });
    await this.recordFrame(name, args);
    return content.length ? content : [{ type: 'text', text: 'ok' }];
  }

  imageContent(img, args) {
    const id = `ss_${++this.shotSeq}`;
    this.screenshots.set(id, { data: img.data, mime: img.mime, at: Date.now() });
    for (const [k, v] of this.screenshots) if (Date.now() - v.at > 10 * 60 * 1000 || this.screenshots.size > 30) this.screenshots.delete(k);
    const { width: vw, height: vh } = img.viewport;
    if (!img.region) this.flow.viewport ??= img.viewport; // the window as it was, not a later emulated phone
    let note;
    if (img.region) {
      const [x0, y0, x1, y1] = img.region;
      note = `Zoom ${id}: region (${x0}, ${y0})-(${x1}, ${y1}) of the ${vw}x${vh} viewport, shown at ${img.width}x${img.height}. Coordinates for actions are still viewport CSS pixels.`;
    } else {
      const k = vw / img.width;
      note = `Screenshot ${id}: ${img.width}x${img.height} image of the ${vw}x${vh} viewport.` +
        (Math.abs(k - 1) > 0.01 ? ` Multiply image pixels by ${k.toFixed(3)} to get click coordinates.` : ' Image pixels = click coordinates.');
    }
    if (args.save_to_disk) {
      const dir = path.join(PROJECT_DIR, 'screenshots');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${id}.${img.mime === 'image/png' ? 'png' : 'jpg'}`);
      fs.writeFileSync(file, Buffer.from(img.data, 'base64'));
      note += `\nSaved to ${file}`;
    }
    return [{ type: 'image', data: img.data, mimeType: img.mime }, { type: 'text', text: note }];
  }

  async recordFrame(name, args) {
    if (!this.gif.recording || !RECORDED.has(name) || args.tabId == null) return;
    if (this.gif.frames.length >= 200) return;
    try {
      const { image } = await this.ext('capture', { tabId: args.tabId, scale: 0.6, format: 'png' }, 20000);
      this.gif.frames.push({
        png: Buffer.from(image.data, 'base64'),
        scale: image.width / image.viewport.width,
        action: name === 'computer' ? { type: args.action, coordinate: args.coordinate, start: args.start_coordinate } : { type: name },
      });
    } catch (e) {
      this.log(`gif frame failed: ${e.message}`);
    }
  }

  // ---------------------------------------------------------------- server-side tools

  // find: instant keyword matching in the page. When it misses, the Claude session itself is the model that
  // understands the page, so send it a screenshot to look at instead of calling another model.
  async t_find({ tabId, query }) {
    const res = await this.ext('find', { tabId, query });
    const content = [{ type: 'text', text: res.text }];
    const cfg = await this.config();
    const auto = ENV_AUTO || cfg.autoScreenshot;
    if (/^No elements matched/.test(res.text) && auto !== 'off') {
      try {
        const scale = Math.min(1, Math.max(0.2, ENV_SCALE || cfg.autoScreenshotScale / 100));
        const { image } = await this.ext('capture', { tabId, scale, format: 'jpeg' }, 15000);
        const [img, note] = this.imageContent(image, {});
        content.push(img, { type: 'text', text: `The page now, so you can pick the element yourself (click by ref from read_page, or by coordinates). ${note.text}` });
      } catch (e) {
        this.log(`find: screenshot failed: ${e.message}`);
      }
    }
    return content;
  }


  async t_file_upload({ tabId, ref, paths }) {
    if (!Array.isArray(paths) || !paths.length) throw new Error('paths must be a non-empty array of absolute paths');
    const cfg = await this.config();
    const max = cfg.uploadMaxMB * 1024 * 1024;
    let total = 0;
    const files = paths.map((p) => {
      const { real, size } = checkUploadPath(p, cfg);
      total += size;
      if (total > max) throw new Error(`The files add up to more than ${cfg.uploadMaxMB} MB. Upload fewer at a time. ${SETTINGS_HINT}`);
      return { name: path.basename(real), mime: MIME[path.extname(real).toLowerCase()] || 'application/octet-stream', b64: fs.readFileSync(real).toString('base64') };
    });
    const res = await this.ext('set_files', { tabId, ref, files });
    await this.recordFrame('file_upload', { tabId });
    return [{ type: 'text', text: res.text }];
  }

  async t_upload_image({ tabId, imageId, ref, coordinate, filename }) {
    const shot = this.screenshots.get(imageId);
    if (!shot) throw new Error(`Screenshot ${imageId} not found or expired. Take a new screenshot and use its id.`);
    if (!ref === !coordinate) throw new Error('Give either ref or coordinate, not both.');
    const ext = shot.mime === 'image/png' ? '.png' : '.jpg';
    const name = filename ? filename.replace(/\.(png|jpe?g)$/i, '') + ext : `image${ext}`;
    const files = [{ name, mime: shot.mime, b64: shot.data }];
    const res = ref ? await this.ext('set_files', { tabId, ref, files }) : await this.ext('drop_files', { tabId, coordinate, files });
    await this.recordFrame('upload_image', { tabId });
    return [{ type: 'text', text: res.text }];
  }

  async t_gif_creator({ action, tabId, filename, options }) {
    // tabId is checked by the extension when frames are captured; here it only scopes the call
    if (tabId == null) throw new Error('tabId is required');
    if (action === 'start_recording') {
      this.gif = { recording: true, frames: [] };
      await this.recordFrame('computer', { tabId, action: 'screenshot' });
      return [{ type: 'text', text: 'Recording started (first frame captured). Frames are taken after every action.' }];
    }
    if (action === 'stop_recording') {
      await this.recordFrame('computer', { tabId, action: 'screenshot' });
      this.gif.recording = false;
      return [{ type: 'text', text: `Recording stopped with ${this.gif.frames.length} frames. Call export to save the GIF.` }];
    }
    if (action === 'clear') {
      this.gif = { recording: false, frames: [] };
      return [{ type: 'text', text: 'Recording cleared.' }];
    }
    if (action === 'export') {
      if (!this.gif.frames.length) throw new Error('No frames recorded. Use start_recording first.');
      const buf = encodeGif(this.gif.frames, options);
      const dir = path.join(PROJECT_DIR, 'recordings');
      fs.mkdirSync(dir, { recursive: true });
      const base = (filename || `recording-${new Date().toISOString().replace(/[:.]/g, '-')}.gif`).replace(/[\\/]/g, '_');
      const file = path.join(dir, base.endsWith('.gif') ? base : base + '.gif');
      fs.writeFileSync(file, buf);
      return [{ type: 'text', text: `Saved ${this.gif.frames.length}-frame GIF (${Math.round(buf.length / 1024)} KB) to ${file}` }];
    }
    throw new Error(`Unknown gif_creator action "${action}"`);
  }

  async t_browser_batch({ actions }) {
    this.batchActed = false;
    const out = [];
    for (let i = 0; i < actions.length; i++) {
      const name = String(actions[i].name).replace(/^mcp__.*?__/, '').replace(/_mcp$/, '');
      if (name === 'browser_batch') throw new Error('browser_batch cannot be nested');
      try {
        const res = await this.call(name, actions[i].input || {});
        out.push({ type: 'text', text: `[${i + 1}/${actions.length}] ${name}: ok` }, ...res);
      } catch (e) {
        out.push({ type: 'text', text: `[${i + 1}/${actions.length}] ${name} failed: ${e.message}\nStopped; the remaining ${actions.length - i - 1} action(s) were not run.` });
        return { content: out, isError: true };
      }
    }
    return out;
  }

  async t_save_pdf({ tabId, filename, landscape, background }) {
    const res = await this.ext('save_pdf', { tabId, landscape, background }, 75000);
    const base = safeName(filename || `${res.title || 'page'}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`);
    const dir = path.join(PROJECT_DIR, 'pdfs');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, base.endsWith('.pdf') ? base : `${base}.pdf`);
    const buf = Buffer.from(res.pdf, 'base64');
    fs.writeFileSync(file, buf);
    return [{ type: 'text', text: `Saved ${res.url} as a PDF (${Math.ceil(buf.length / 1024)} KB): ${file}` }];
  }

  async t_export_flow({ name, clear }) {
    if (!this.flow.steps.length) throw new Error('Nothing to export yet: no browser actions were recorded in this session.');
    const code = this.flow.toScript();
    const dir = path.join(PROJECT_DIR, 'flows');
    fs.mkdirSync(dir, { recursive: true });
    const base = safeName(name || `flow-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`).replace(/\.m?js$/, '');
    const file = path.join(dir, `${base}.mjs`);
    fs.writeFileSync(file, code);
    const n = this.flow.steps.length;
    if (clear) this.flow.clear();
    return [{ type: 'text', text: `Exported ${n} steps to ${file}${clear ? ' (recording cleared)' : ''}.\n\n${code.length > 20000 ? code.slice(0, 20000) + '\n// [truncated here; the file has it all]' : code}` }];
  }

  async t_list_connected_browsers() {
    const list = await this.bridge.listBrowsers();
    const rows = list.map((b) => ({ name: b.name, inUse: b.deviceId === this.selectedBrowser || (list.length === 1 && !this.selectedBrowser), deviceId: b.deviceId, osPlatform: b.osPlatform, version: b.version }));
    return [{ type: 'text', text: rows.length ? JSON.stringify(rows, null, 2) : 'No browsers are connected.' }];
  }

  async t_select_browser({ name, deviceId }) {
    const list = await this.bridge.listBrowsers();
    const names = list.map((x) => `"${x.name}"`).join(', ') || 'none';
    let b = deviceId ? list.find((x) => x.deviceId === deviceId) : null;
    if (!b && name) {
      const q = String(name).trim().toLowerCase().replace(/^"|"$/g, '');
      b = list.find((x) => x.name.toLowerCase() === q);
      if (!b) {
        const hits = list.filter((x) => x.name.toLowerCase().includes(q));
        if (hits.length > 1) throw new Error(`"${name}" matches several browsers: ${hits.map((x) => `"${x.name}"`).join(', ')}. Ask the user for the full name.`);
        b = hits[0];
      }
    }
    if (!b) throw new Error(`No connected browser is called ${name ? `"${name}"` : deviceId}. Connected: ${names}.`);
    this.selectedBrowser = b.deviceId;
    saveChoice(this.bridge.sessionId, b.deviceId);
    this.cfgCache = null; // settings belong to the browser
    return [{ type: 'text', text: `This session now uses the Chrome called "${b.name}". Its tabs will open there.` }];
  }

  async endSession() {
    try { await this.ext('end_session', {}, 2000); } catch {}
  }
}

export { MultipleBrowsersError };
