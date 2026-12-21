// Start the service when the user logs in, so this computer works as the server without opening an agent first.
// One small file in the place each system reads at login; nothing needs admin rights. What was switched on (web chats,
// the phone) comes back by itself; with both off the service only waits.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DAEMON = path.join(path.dirname(fileURLToPath(import.meta.url)), 'daemon.js');

// { file, text } for a system. Exported with its inputs so every system's file can be checked anywhere.
export function autostartFile(platform = process.platform, node = process.execPath, daemon = DAEMON, home = os.homedir(), env = process.env) {
  if (platform === 'darwin') {
    const x = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return {
      file: path.join(home, 'Library', 'LaunchAgents', 'com.agentbridge.server.plist'),
      text: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.agentbridge.server</string>
  <key>ProgramArguments</key><array><string>${x(node)}</string><string>${x(daemon)}</string></array>
  <key>RunAtLoad</key><true/>
</dict></plist>
`,
    };
  }
  if (platform === 'win32') {
    const q = (s) => `""${s}""`; // a VBScript string; no window opens
    return {
      file: path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'AgentBridge.vbs'),
      text: `\ufeffCreateObject("WScript.Shell").Run "${q(node)} ${q(daemon)}", 0, False\r\n`,
      encoding: 'utf16le',
    };
  }
  const q = (s) => `"${s.replace(/[\\"`$]/g, '\\$&').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`; // the desktop entry rules
  return {
    file: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'autostart', 'agentbridge.desktop'),
    text: `[Desktop Entry]\nType=Application\nName=AgentBridge server\nComment=Lets the web chats and phones you allowed use your Chrome\nExec=${q(node)} ${q(daemon)}\nTerminal=false\nNoDisplay=true\n`,
  };
}

export const autostartOn = () => fs.existsSync(autostartFile().file);
export function setAutostart(on) {
  const { file, text, encoding = 'utf8' } = autostartFile();
  if (!on) fs.rmSync(file, { force: true });
  else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, encoding);
  }
  return file;
}
