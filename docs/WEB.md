# Web chats: Claude.ai, ChatGPT and Gemini

[← Back to the README](../README.md)

Use your own Chrome from a chat in the browser. Those chats run in their company's cloud, so they can't start a
program on your computer; they connect to an MCP address instead. AgentBridge opens one, behind a sign-in that
you approve on this computer. It is **off until you switch it on**, and separate from the phone's Remote access.

## Connect

The popup's **Connect web** tab walks you through this, with the fields for each app and a button that opens it.

1. In that tab switch on **Web chats** (or run `bridge web on`) and copy the address. It ends in `/mcp`. Wait until it
   says **Ready to use**: a new address can take a minute or two before it can be reached.
2. In the chat app, add it as a custom MCP connector, with OAuth as the sign-in and no client ID or secret:
   - **Claude.ai:** in the connector settings, add a custom connector.
   - **ChatGPT:** turn on Developer mode, then add a custom MCP server. OpenAI documents actions such as clicking
     for Business, Enterprise and Edu; on other plans it may only be allowed to read.
   - **Gemini:** custom MCP apps in the web app's settings, where your account has them.
3. A page opens with a 4-digit code. Open the AgentBridge popup, check that it shows **the same code**, and press
   **Allow**. If you didn't start a sign-in, press **Deny**.

Your computer and Chrome must be on, and the server must run here. The tab's **This computer as the server** part has the
commands for Ubuntu, other Linux, Mac and Windows, one step at a time, with what each is for. Already have the folder?
Press **Browse…** and choose it: the popup checks whether its setup has finished, and gives commands to run in a terminal
opened in that folder. `bridge autostart on` starts the server when
you log in.

**Don't paste `http://127.0.0.1:8766`** into a chat app: that address means "this computer" and only works on it. Use
the `https://…/mcp` one.

The menus and plans above come from the companies' help pages (December 2026) and change often. The connection
itself is tested with the official MCP client, through a real tunnel, not yet inside each of the three apps.

## An address that stays

The free address can change: Cloudflare drops it now and then, often after the computer slept. AgentBridge notices and
gets a new one within a few minutes, but the connector then has to be added again. For one that stays, run a tunnel of your
own (a Cloudflare named tunnel with your domain, Tailscale Funnel, an ngrok domain) to `http://127.0.0.1:8766`, then
save its address in the tab under **Use my own address**, or:

```bash
bridge web url https://bridge.example.com     # bridge web url auto goes back to the free address
```

Port 8766 also serves the phone page, which stays closed while Remote access is off. Never tunnel 8765 or 8767.

## What is different from a local agent

- **20 of the 25 tools, until you switch on Full control.** Left out: `javascript_tool`, `file_upload`, `downloads`, `save_pdf` and `gif_creator`, so a
  web chat can't run code in your pages or touch files on your computer. `file://` addresses are
  refused too. This also holds inside `browser_batch`.
- **Full control** (popup, or `bridge web full on`) gives web chats all 25 tools, as Claude Code has. Uploads still
  come only from shared folders.
- **Reading your files.** Give the chat a path, e.g. "read ~/projects/shop/README.md". The first time, the popup asks
  whether it may read that project's folder; press **Allow** and the chat goes on.
- **Changing your files.** Ask for it ("add this line to the README"). Each change shows in the approval panel as a diff,
  with **Accept** and **Reject**, and a field to tell the chat what you want instead. What happens meanwhile is your
  choice, at the top of the panel and in the popup:
  - **Ask first** (the default): nothing is written before you accept, and the chat waits.
  - **Review later:** changes are written at once and the chat goes on. The panel lists the changed files with one diff
    each; accept them, reject them (the file goes back to how it was before the chat's changes) or send a comment. The
    list survives a restart. With 100 files waiting, the chat asks first again.
  - **Auto accept:** changes are written at once, with nothing to review.

  Some chats ask by themselves before an edit ("Let Gemini use edit file?"). With Review later or Auto accept the extension
  allows that **once** for you on Gemini, ChatGPT, Claude and Grok, only for AgentBridge's `edit_file` and `write_file`, and
  never with "Always allow". It needs the site in English and the app named AgentBridge there. A question it does not
  recognise is left to you, as is every question with Ask first or while paused.

  **Switching to another AI:** *Create handover* at the bottom of the panel makes a text from the chat beside it (your first
  request and the latest messages), the shared folders and the files it changed. Copy it and paste it into the next chat. It
  is made on this computer and holds only messages the page has loaded.

  A web chat can't be called, so a comment or a rejection made later reaches it with its next step. A message you type is
  also put into the chat and sent, when that chat is the tab beside the panel; if its Send button isn't found, the text
  waits in the box for your Enter. **Send to the chat now** does this for answers that still wait. **Undo** takes a change back. With several waiting there is **Accept all** and **Reject all**, and **Undo all** after. "Stop asking for this
  folder" accepts all later changes there (**Edits freely** in the popup; click it to be asked again). A web chat can't
  delete or rename files. The version before each change is kept for 30 days in `~/.agentbridge/backups`.
- **The approval panel** opens by itself at the right edge of Chrome when a chat needs you, and closes when you answered.
  To have it always next to the chat, press **Keep as sidebar** in it, or **Open the approval sidebar** in the popup.
  Chrome lets only a click open its sidebar. It is never drawn into the chat's page: a page could press Accept there.
- **Shared folders** (popup, or `bridge web folder add /path/to/project`) let web chats list, read and search the files
  there, read only. Hidden files (`.env`, `.git`), key files and names such as `credentials.json` and `wp-config.php`
  are refused, but a password written inside ordinary code is not noticed. Each read shows in the popup's activity log.
- Both apply to every web chat you approved. After a change, refresh the connector in the chat app if it still offers
  the old tools.
- **Tab groups.** ChatGPT can name the conversation in each call, and then every conversation gets its own group.
  Other apps don't, so all chats of one connection share a group: run one browser task at a time there.
- **Waiting.** Web chats drop slow calls, so `wait_for_user` answers after 40 seconds and the chat asks again. Your
  Done still counts if you press it in between. Long batches stop in time and say where.

## Security

- Every app is approved on this computer, with a matching code. The popup names it by the address its sign-in returns
  to, not by what it calls itself.
- OAuth 2.1 with PKCE. Access tokens last an hour; only hashes are stored, in `server/.remote.json` (mode 600). An app
  that isn't used for 90 days has to be approved again.
- **Remove** in the popup cuts an app off at once. Switching **Web chats** off closes the address for all of them.
  Pause, Stop and blocked sites work as for any agent.
- **What it sees leaves your computer.** Page text and screenshots from its tabs go to the chat's company, and through
  the tunnel's company. A page can also try to trick the agent with hidden instructions, so block sensitive sites
  in the settings, and keep the chat app's own confirmations on.

## Commands

| Command | What it does |
|---|---|
| `bridge web on` / `off` / `status` | The popup's switch; `on` prints the address |
| `bridge autostart on` / `off` | Start the server when you log in |
| `bridge web url <address>` / `auto` | Your own address, or the free one |
| `bridge web full on` / `off` | All 25 tools, or the safer 20 |
| `bridge web folder auto <path>` / `ask <path>` | Accept every change in a folder, or be shown each one (default) |
| `bridge web folder add <path>` / `remove <path>` | Share a folder, read only, or stop |
| `bridge web approve [code]` / `deny [code]` | Answer an app waiting to connect |
| `bridge web remove <name or id>` | Disconnect an app |

No `bridge` command? `cd server && npm link`, or use `node server/src/cli.js web on`.
