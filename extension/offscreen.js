// Plays the chime on request from the service worker. Each play starts a fresh Audio so repeats overlap cleanly.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'cb-play') return;
  const a = new Audio(chrome.runtime.getURL(msg.src || 'sounds/needs-you.mp3') + `?t=${Date.now()}`);
  a.volume = typeof msg.volume === 'number' ? msg.volume : 1;
  a.play().catch(() => {});
});
