// The full-page settings: the same short list as the popup (settings-ui.js), with more room.
// ?advanced=1 opens the Advanced section, so it can be linked and reloaded.
import { DEFAULTS } from './settings.js';
import { createSettingsUI } from './settings-ui.js';
import { autosaveStatus } from './autosave.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

const ui = createSettingsUI({
  container: $('sbody'),
  onStatus: autosaveStatus($('autosave')),
  advancedOpen: params.get('advanced') === '1',
  onAdvancedToggle: (open) => history.replaceState(null, '', open ? '?advanced=1' : location.pathname),
});

async function render() {
  const s = await chrome.storage.local.get(DEFAULTS);
  const { status = { state: 'disconnected' } } = await chrome.storage.session.get('status');
  ui.render(s);
  const state = s.paused ? 'paused' : status.state === 'connected' ? 'connected' : 'waiting';
  $('pill').className = 'pill ' + state;
  $('pillText').textContent = { paused: 'Paused', connected: 'Connected', waiting: 'Waiting for a coding agent' }[state];
}

$('ver').textContent = 'v' + chrome.runtime.getManifest().version;
render();
chrome.storage.onChanged.addListener(render);
addEventListener('pagehide', () => ui.flush());
