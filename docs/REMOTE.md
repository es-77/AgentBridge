# Remote access: your agents from your phone

[← Back to the README](../README.md)

Start your coding agent with `bridge run` and you can follow and drive it from any phone browser. No Claude
or other account is needed on the phone, and no app to install. The phone gets the agent's live terminal, a chat
view of your prompts and its replies, and a message box.

| Pair | Sessions | Chat | Terminal |
|---|---|---|---|
| <img src="images/remote-pair.webp" width="190" alt="Pairing: a 4-digit code to match on the computer"> | <img src="images/remote-list.webp" width="190" alt="Session list with status"> | <img src="images/remote-chat.webp" width="190" alt="Chat view of prompts and replies"> | <img src="images/remote-term.webp" width="190" alt="The live terminal with quick keys"> |
| A 4-digit code you match on the computer | Every `bridge run` session, with its status | Your prompts and the agent's replies | The real terminal, live |

## Set it up

1. Install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
   (`brew install cloudflared` on a Mac). It makes the free, temporary `https://….trycloudflare.com` address your
   phone opens. No Cloudflare account is needed.
2. Make the `bridge` command available (once):

   ```bash
   cd server && npm install && npm link        # or: alias bridge="node /absolute/path/to/chrome-bridge/server/src/cli.js"
   ```

3. Optional, for the Chat tab: `npm run hooks -- install` (add `--agent codex`, `cursor` or `gemini` for those).
   Without hooks the Terminal tab still works.

## Use it

```bash
bridge run claude          # or: bridge run codex, bridge run gemini, any command with its arguments
```

The agent runs in your terminal exactly as before. Then turn remote access on, either with the **Remote access**
switch in the Chrome Bridge popup or with:

```bash
bridge remote on           # prints the link and a QR code
```

Open the link on your phone. The first time, the phone shows a 4-digit code. Check that the popup (or
`bridge remote approve`) shows the same code, then press **Allow**. After that the phone reconnects by itself.

On the phone:

- **Chat**: your prompts and the agent's replies, plus anything it is asking you.
- **Terminal**: the agent's real screen. Tap it to type.
- **Message box**: type and send; it is pasted into the agent and Enter is pressed.
- **Quick keys**: Enter, Esc, 1 2 3 (for menus), arrow keys, Tab, Ctrl-C.

## Commands

| Command | What it does |
|---|---|
| `bridge run <agent> [args]` | Start an agent you can also drive from your phone |
| `bridge remote on` / `off` | Turn remote access on (link + QR) or off (every phone is disconnected) |
| `bridge remote status` / `link` | What is running; the link and QR again |
| `bridge remote approve [code]` / `deny [code]` | Answer a phone waiting to pair |
| `bridge remote devices` / `revoke <name>` | Approved phones; remove one |
| `bridge remote new-link` | A new secret: the old link stops working everywhere |
| `bridge remote stop` | Stop the remote service |

## Security

- **Off until you turn it on.** Nothing is reachable from outside until you switch it on, and `off` closes every
  phone at once.
- **Two locks.** The link carries a long random secret, and every new phone must also be approved on the computer
  with a matching code. Approved phones get their own token; only its hash is stored.
- **Lockout.** 8 wrong links from one address lock it out for 15 minutes.
- **Only the phone side is exposed.** The tunnel reaches one port (8766) that serves the phone page and its
  WebSocket. The admin side (8767: approve, revoke, the wrappers, the hooks) answers only this computer, the
  local token and the extension. It refuses anything that came through Cloudflare.
- **The secret stays out of logs.** It travels in the `#k=` part of the link, which browsers don't send to the
  server. The phone page keeps it and removes it from the address bar.
- State is kept in `server/.remote.json` (mode 600, git-ignored). Your own `~/.cloudflared` config is never read:
  cloudflared runs with an empty temporary home.

Anyone holding an approved phone can type into your agent, so remove phones you no longer use.

## Limits

- **The address changes** when cloudflared restarts (after a network drop or reboot). A new address is a new
  site to the phone's browser, so it asks to pair again. Take the new link from the popup or `bridge remote link`.
- Only sessions started with `bridge run` appear. An agent started the usual way can't be reached.
- The terminal keeps your computer's width, so wide screens get a small font. Pinch, scroll sideways or use Chat.
- It is a Quick Tunnel: fine for personal use, with no uptime promise.

## Ports and settings

| | Default | Change with |
|---|---|---|
| Phone side (tunnelled) | hub port + 1 = 8766 | `BRIDGE_REMOTE_PORT` |
| Admin side (this computer) | hub port + 2 = 8767 | `BRIDGE_REMOTE_ADMIN_PORT` |
| State file | `server/.remote.json` | `BRIDGE_REMOTE_FILE` |
| Tunnel | on | `BRIDGE_REMOTE_TUNNEL=off` (local network testing only) |
| cloudflared binary | `cloudflared` on PATH | `BRIDGE_CLOUDFLARED` |
