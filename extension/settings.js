// Every setting the user can change, in one place. The popup and the settings page are drawn from this list, the service
// worker reads its defaults from it, and the values that matter to the MCP server (uploads, screenshots, waits)
// are sent to it over the bridge. Stored flat in chrome.storage.local under these keys.

// The groups under "Advanced". The everyday settings are marked basic: true and shown first, outside any group.
export const SECTIONS = [
  { id: 'general', title: 'Connection' },
  { id: 'uploads', title: 'Uploads' },
  { id: 'speed', title: 'Screenshots & speed' },
  { id: 'attention', title: 'Alerts' },
  { id: 'look', title: 'Look' },
  { id: 'safety', title: 'Safety' },
];

export const GROUP_COLORS = ['orange', 'grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan'];

export const FIELDS = [
  // General
  { key: 'browserName', section: 'general', basic: true, type: 'text', default: '', label: 'This Chrome\'s name', max: 40,
    help: 'The agent asks you which Chrome to use when several are connected. Answer with this name.' },
  { key: 'paused', section: 'general', type: 'bool', default: false, label: 'Pause every action',
    help: 'While on, every agent call fails until you turn it off. Same as the switch in the popup.' },
  { key: 'port', section: 'general', type: 'number', default: 8765, min: 1024, max: 65535, label: 'Port',
    help: 'Local port of the agentbridge hub. Change it only if you also set BRIDGE_PORT for the server.' },

  // Uploads
  { key: 'uploadMaxMB', section: 'uploads', basic: true, type: 'number', default: 10, min: 1, max: 200, unit: 'MB', label: 'Largest upload',
    help: 'Total size of the files in one file_upload call.' },
  { key: 'uploadAllowedFolders', section: 'uploads', type: 'list', default: [], label: 'Only allow uploads from these folders',
    placeholder: '/Users/you/Documents/to-upload', help: 'One absolute folder per line. Leave empty to allow any folder; the rules below still apply.' },
  { key: 'uploadRefuseHidden', section: 'uploads', type: 'bool', default: true, label: 'Refuse hidden files and folders',
    help: '.env, .ssh, .aws, and anything inside a folder whose name starts with a dot.' },
  { key: 'uploadRefuseKeys', section: 'uploads', type: 'bool', default: true, label: 'Refuse key and certificate files',
    help: '.pem, .key, .p12, .pfx, .ppk, .kdbx, .ovpn, .jks and SSH keys such as id_rsa.' },
  { key: 'uploadRefuseLibrary', section: 'uploads', type: 'bool', default: true, label: 'Refuse files under ~/Library',
    help: 'App data, browser profiles and keychains live there.' },
  { key: 'uploadRefuseHardLinks', section: 'uploads', type: 'bool', default: true, label: 'Refuse hard-linked files',
    help: 'Package-manager stores share files this way; uploading a copy is safer.' },

  // Screenshots & speed
  { key: 'autoScreenshot', section: 'speed', basic: true, type: 'select', default: 'on', label: 'Send the agent a screenshot',
    options: [['on', 'Every action'], ['errors', 'Errors only'], ['off', 'Never']],
    help: 'The agent decides its next step from these. "Never" saves tokens but the agent works blind unless it asks for one.' },
  { key: 'autoScreenshotScale', section: 'speed', type: 'number', default: 50, min: 20, max: 100, step: 10, unit: '%', label: 'Size of automatic screenshots',
    help: '50% costs about 400 image tokens per action on a 1280-wide window.' },
  { key: 'settleQuietMs', section: 'speed', type: 'number', default: 100, min: 0, max: 2000, step: 50, unit: 'ms', label: 'Quiet time before the next step',
    help: 'After an action, wait until the network has been quiet this long.' },
  { key: 'settleMaxMs', section: 'speed', type: 'number', default: 1500, min: 200, max: 10000, step: 100, unit: 'ms', label: 'Longest wait after an action',
    help: 'Never wait longer than this, even if the page keeps loading things in the background.' },
  { key: 'pageLoadMaxMs', section: 'speed', type: 'number', default: 5000, min: 1000, max: 30000, step: 500, unit: 'ms', label: 'Longest wait when a click opens a new page' },

  // The agent needs you
  { key: 'notifyDesktop', section: 'attention', type: 'bool', default: true, label: 'Desktop notification when the agent needs you',
    help: 'A system notification with a Done button, so you see it from any app.' },
  { key: 'notifySound', section: 'attention', type: 'bool', default: true, label: 'Play a sound when the agent needs you',
    help: 'A short chime when the agent is waiting for you (login, CAPTCHA, permission), repeated while you are away from the tab.' },
  { key: 'notifyTurnEnd', section: 'attention', type: 'bool', default: false, label: 'Notify every time the agent finishes a turn',
    help: 'Off by default: this fires after every reply, not only when it needs you. Only for sessions that used this Chrome; needs the hooks.' },
  { key: 'notifyPermission', section: 'attention', type: 'bool', default: true, label: 'Notify when The agent asks for permission',
    help: 'When the agent is waiting for you to allow a tool. Needs the hooks too.' },
  { key: 'panelAuto', section: 'attention', type: 'bool', default: true, label: 'Open the approval panel by itself',
    help: 'When a web chat asks for permission or wants to change a file. Not needed while you keep the sidebar open.' },
  { key: 'waitDefaultMin', section: 'attention', basic: true, type: 'number', default: 10, min: 1, max: 240, unit: 'min', label: 'Wait for me up to',
    help: 'If you don\'t press Done in time, The agent asks you in chat instead.' },
  { key: 'waitMaxMin', section: 'attention', type: 'number', default: 30, min: 1, max: 240, unit: 'min', label: 'Longest wait the agent may ask for' },
  { key: 'blinkChip', section: 'attention', type: 'bool', default: true, label: 'Blink the tab group', help: 'Red and yellow, about every 0.7 s, while you are in another tab.' },
  { key: 'flashTitle', section: 'attention', type: 'bool', default: true, label: 'Flash the tab title', help: '"🟠 Cursor needs you" (with your agent\'s name) alternates with the page title.' },
  { key: 'attentionBadge', section: 'attention', type: 'bool', default: true, label: 'Show a red ! on the toolbar icon' },

  // Tabs & look
  { key: 'groupPrefix', section: 'look', type: 'text', default: '', max: 16, label: 'Tab group label', placeholder: 'the agent\'s name',
    help: 'Shown before the task name. Blank: the agent\'s name, e.g. "Cursor · Flight search".' },
  { key: 'statusIcons', section: 'look', type: 'bool', default: true, label: 'Show what the agent is doing on the group',
    help: 'A spinning ◐ while the agent acts in the group, 💤 when it is idle, 🟠 when it needs you.' },
  { key: 'idleAfterSec', section: 'look', type: 'number', default: 30, min: 5, max: 600, unit: 's', label: 'Show idle after',
    help: 'How long without a browser action before the group shows 💤.' },
  { key: 'groupColor', section: 'look', basic: true, type: 'color', default: 'orange', label: 'Tab group colour', options: GROUP_COLORS },
  { key: 'showOverlay', section: 'look', type: 'bool', default: true, label: 'Show the glow, pointer and label on the agent\'s page',
    help: 'Visible only when you open the agent\'s tab. Never in the agent\'s screenshots.' },
  { key: 'cursorGlideMs', section: 'look', type: 'number', default: 170, min: 0, max: 1000, step: 10, unit: 'ms', label: 'Pointer glide time',
    help: '0 jumps straight to the target. Skipped anyway when nobody is looking at the tab.' },
  { key: 'overlayFadeSec', section: 'look', type: 'number', default: 5, min: 1, max: 120, unit: 's', label: 'Hide the cues after' },
  { key: 'closeBlankTabs', section: 'look', type: 'bool', default: true, label: 'Close empty tabs when an agent session ends' },

  // Safety
  { key: 'blockedSites', section: 'safety', basic: true, type: 'list', default: [], label: 'Blocked sites', placeholder: 'mybank.com',
    help: 'One domain per line. Subdomains are blocked too. chrome://, extension and javascript: URLs are always refused.' },
];

// The server version this extension needs (server/src/config.js SERVICE_VERSION). An older one still runs after an update
// until it is started again; the popup and the panel then say so.
export const SERVICE = 8;

// What happens to a web chat's file changes (kept by the server; the popup and the panel both show the choice).
export const EDIT_MODES = [['ask', 'Ask first', 'The chat waits until you accept or reject each change'],
  ['later', 'Review later', 'Changes are made at once and listed here, to accept, reject or comment on when you like. The chat\'s own question before an edit is allowed once for you, where it is recognised'],
  ['auto', 'Auto accept', 'Changes are made at once, with nothing to review. You can still undo them. The chat\'s own question before an edit is allowed once for you, where it is recognised']];

// A copy of the choice for chat-allow.js. Web chats switched off: back to asking.
export async function keepEditMode(web) {
  if (!web) return;
  const mode = (web.enabled && web.editMode) || 'ask';
  if ((await chrome.storage.local.get({ editMode: 'ask' })).editMode !== mode) await chrome.storage.local.set({ editMode: mode });
}

export const DEFAULTS = Object.fromEntries(FIELDS.map((f) => [f.key, f.default]));

// Keep a stored value inside its field's limits.
export function clean(field, value) {
  switch (field.type) {
    case 'bool': return !!value;
    case 'number': {
      const n = Number(value);
      if (!Number.isFinite(n)) return field.default;
      return Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, n));
    }
    case 'select': return field.options.some(([v]) => v === value) ? value : field.default;
    case 'color': return field.options.includes(value) ? value : field.default;
    case 'list': {
      const items = Array.isArray(value) ? value : String(value || '').split(/\n+/);
      return items.map((s) => String(s).trim()).filter(Boolean);
    }
    default: return String(value ?? '').trim().slice(0, field.max || 200);
  }
}

// The settings the MCP server needs (it enforces uploads, screenshots and wait times).
export const SERVER_KEYS = ['uploadMaxMB', 'uploadAllowedFolders', 'uploadRefuseHidden', 'uploadRefuseKeys', 'uploadRefuseLibrary',
  'uploadRefuseHardLinks', 'autoScreenshot', 'autoScreenshotScale', 'waitDefaultMin', 'waitMaxMin'];
