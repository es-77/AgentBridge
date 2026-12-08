// The "Auto-saved" indicator shared by the popup and the settings page.
// Returns an onStatus(state, detail) function for createSettingsUI.
export function autosaveStatus(node) {
  let timer;
  const show = (cls, text, title = '') => {
    node.className = 'autosave ' + cls;
    node.lastChild.textContent = text;
    node.title = title;
  };
  show('idle', 'Auto-save on', 'Every change saves itself and applies to the agent\'s next action.');
  return (state, detail) => {
    clearTimeout(timer);
    if (state === 'saving') show('saving', 'Saving…');
    else if (state === 'error') show('error', 'Not saved', detail || '');
    else {
      show('saved', 'Saved');
      timer = setTimeout(() => show('idle', 'Auto-save on', 'Every change saves itself and applies to the agent\'s next action.'), 2500);
    }
  };
}
