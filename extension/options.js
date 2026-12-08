// The full-page settings: the same controls as the popup (settings-ui.js), with more room. The active tab lives in
// the address (?tab=uploads) so it can be linked and reloaded.
import { DEFAULTS } from './settings.js';
import { createSettingsUI } from './settings-ui.js';
import { autosaveStatus } from './autosave.js';

const $ = (id) => document.getElementById(id);
const SHOTS = { on: 'Every action', errors: 'Errors only', off: 'Off' };

const ui = createSettingsUI({
  nav: $('tabs'),
  panels: $('panels'),
  onStatus: autosaveStatus($('autosave')),
  onSelect: (id, user) => { if (user) history.replaceState(null, '', `?tab=${id}`); },
});

async function render() {
  const s = await chrome.storage.local.get(DEFAULTS);
  const { status = { state: 'disconnected' }, sessions = [], using = [] } = await chrome.storage.session.get(['status', 'sessions', 'using']);
  ui.render(s);

  const connected = status.state === 'connected';
  const state = s.paused ? 'paused' : connected ? 'connected' : 'waiting';
  $('pill').className = 'pill ' + state;
  $('pillText').textContent = { paused: 'Paused', connected: 'Connected', waiting: 'Waiting for Claude Code' }[state];
  $('stName').textContent = s.browserName || 'This Chrome';
  $('stSessions').textContent = connected ? using.length : 0;
  $('stSessionsSub').textContent = connected ? `using this Chrome · ${sessions.length} in all` : 'none connected';
  $('stUpload').textContent = `${s.uploadMaxMB} MB`;
  const rules = ['uploadRefuseHidden', 'uploadRefuseKeys', 'uploadRefuseLibrary', 'uploadRefuseHardLinks'].filter((k) => s[k]).length;
  const nf = s.uploadAllowedFolders.length;
  $('stUploadSub').textContent = `${rules}/4 rules on${nf ? ` · ${nf} folder${nf === 1 ? '' : 's'}` : ''}`;
  $('stShots').textContent = SHOTS[s.autoScreenshot] || s.autoScreenshot;
  $('stShotsSub').textContent = s.autoScreenshot === 'off' ? 'Claude asks for one when needed' : `at ${s.autoScreenshotScale}% size`;
}

$('ver').textContent = 'v' + chrome.runtime.getManifest().version;
ui.select(new URLSearchParams(location.search).get('tab'), false);
render();
chrome.storage.onChanged.addListener(render);
addEventListener('pagehide', () => ui.flush());
