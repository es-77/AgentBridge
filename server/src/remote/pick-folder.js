// Opens this computer's own folder picker and gives back the folder's full path ('' when cancelled).
// Chrome never tells an extension the full path of a folder picked in the browser, so the service asks the system.
import { spawn } from 'node:child_process';

const TITLE = 'Choose a folder to share with your web chats';
const WINDOWS = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0 }
$owner.Show()
$d = New-Object Windows.Forms.FolderBrowserDialog -Property @{ Description = '${TITLE}' }
if ($d.ShowDialog($owner) -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }
$owner.Close()`;

function pickers() {
  if (process.platform === 'win32') return [['powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(WINDOWS, 'utf16le').toString('base64')]]];
  if (process.platform === 'darwin') return [['osascript', ['-e', `POSIX path of (choose folder with prompt "${TITLE}")`]]];
  return [['zenity', ['--file-selection', '--directory', `--title=${TITLE}`]], ['kdialog', ['--title', TITLE, '--getexistingdirectory']]];
}

const run = (cmd, args) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 5 * 60_000 });
  const out = []; let err = '';
  p.stdout.on('data', (d) => out.push(d));
  p.stderr.on('data', (d) => { err += d; });
  p.on('error', reject);
  p.on('close', (code) => resolve({ code, out: Buffer.concat(out).toString('utf8').replace(/\r?\n$/, ''), err }));
});

let open = false;
export async function pickFolder() {
  if (open) throw new Error('The folder picker is already open. Look behind your other windows.');
  open = true;
  try {
    for (const [cmd, args] of pickers()) {
      let r;
      try { r = await run(cmd, args); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      if (r.out) return r.out.length > 1 ? r.out.replace(/(?<!:)[\\/]$/, '') : r.out;
      if (r.code && /display|not allowed|exception/i.test(r.err)) break; // it could not open; otherwise the user cancelled
      return '';
    }
    throw new Error('No folder picker could be opened here. Type or paste the path instead.');
  } finally { open = false; }
}
