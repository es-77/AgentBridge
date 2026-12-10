# Using Chrome Bridge

[← Back to the README](../README.md)

## Using it

- **Ask in plain words**: *"use chrome-bridge to open wikipedia.org and search for Lahore"*. The server tells
  every agent how to use it: open its own tab group, name it after the task, ask before anything risky, hand
  logins and CAPTCHAs to you, and close its tabs when done.
- **Several agents at once is fine.** A Cursor session and a Claude Code session each get their own group, and
  each can only act in its own.
- **Optional settings**: `BRIDGE_SESSION_NAME` (fallback group name, default: the project folder),
  `BRIDGE_WORKSPACE` (the project folder, if the agent starts the server somewhere else), `BRIDGE_PORT`
  (default 8765).

## Hooks: exact status and notifications

Without hooks, Chrome Bridge guesses from browser activity: ◐ while the agent acts, 💤 after 30 s of silence. A
hook tells it exactly when a turn starts, when the agent finishes and waits for you, and when it asks for
permission. That makes the chip exact and turns on the **"Claude finished: your turn"** and **"Codex is asking
for permission"** desktop notifications.

```bash
cd server
npm run hooks -- install                  # Claude Code
npm run hooks -- install --agent cursor   # or codex, gemini
npm run hooks -- status                   # what is installed, for every agent
npm run hooks -- uninstall --agent cursor
```

| Agent | File it edits | Events | Notes |
|---|---|---|---|
| Claude Code | `~/.claude/settings.json` | UserPromptSubmit, Stop, Notification | Permission prompts show 🔔 |
| Codex | `~/.codex/hooks.json` | UserPromptSubmit, Stop, PermissionRequest | Codex runs a new hook only after you trust it: open `/hooks` in Codex and trust the three |
| Gemini CLI | `~/.gemini/settings.json` | BeforeAgent, AfterAgent, Notification | Needs Gemini CLI 0.26 or later |
| Cursor | `~/.cursor/hooks.json` | beforeSubmitPrompt, afterAgentResponse, stop | Cursor has no permission event, so no 🔔. Restart Cursor after installing |
| Qoder, others | none yet | | Status is guessed from browser activity |

- A backup is written next to the file first (`*.bak-chrome-bridge`), and only Chrome Bridge's own entries are
  added or removed. Your other hooks stay as they are.
- **How a hook finds the right tab group**: Claude Code gives the hook and the server the same session id. The
  other agents don't, so a session there is identified by the agent's name plus the project folder, which both
  the server and the hook know.

## When the agent needs you

![The agent's tab asking for a login: red "needs you" chip, flashing tab title, and a banner with a Done button](images/needs-you.webp)

- **In the browser** (a login, a CAPTCHA, a 2FA code, a payment, a choice), the agent calls `wait_for_user` with
  a short message, and:
  - its tab-group chip blinks red and yellow and reads **🟠 Claude needs you** (with your agent's name);
  - the tab's title flashes, and the toolbar icon shows a red **!**;
  - the page shows a banner with the agent's message and a **Done, hand back to Claude** button;
  - a desktop notification says the same, with **Done** and **Show the tab** buttons.
- Go to the tab when it suits you, do the step, press **Done**, and go back to your own work. The agent carries
  on from there. The banner stays through reloads and redirects, and only a real click counts.
- **In the agent itself** (with the hooks): a desktop notification when a session that used this Chrome asks for
  permission (*"Gemini is asking for permission"*). Clicking it jumps to that session's tab, and it clears itself
  when the session starts working again. A separate "finished its turn" notification is **off by default** (it
  fires after every reply, not only when it needs you); turn it on under the gear → Alerts if you want it.
- If you don't answer within the wait time (10 minutes by default, at most 30), the agent asks you in chat instead.
- **Nothing is left behind.** If the agent stops waiting (time ran out, or its session closed or crashed), the
  chip, title and banner go back to normal. If you still press **Done** on an old banner, it says *Not sent to
  Claude*, so you know to tell it in chat.
- **No notifications on a Mac?** Allow them in **System Settings → Notifications** for both *Google Chrome*
  entries (one of them is Chrome's helper for alerts), and check that no Focus mode is hiding them.

## What you see while it works

<img src="images/popup.webp" width="300" align="right" alt="The extension popup: connected, agent sessions, pause switch and activity log">

- **A named orange tab group** in the window you're using, opened in the background:
  - the agent's name, then the task name it gives, e.g. **Claude · Flight search**;
  - otherwise the site it is on, e.g. **Codex · wikipedia.org**;
  - otherwise the project folder;
  - two sessions with the same name get "… 2".
  - **One group per agent session**, with all of that session's tabs inside it. If the agent restarts the
    server mid-session, it goes back to the same group and keeps using the Chrome you picked (saved in the
    git-ignored `server/.browser-choice.json` for a week).
- **A live status in front of each group's name**:
  - **◐** spinning while the agent is working;
  - **💤** when it has finished and is waiting for you (or is idle);
  - **🔔** when it is asking you for permission;
  - **⏸** when you stopped that session from the popup;
  - **🟠 … needs you** when it is waiting for you to press **Done**;
  - **⏳ 45s "Approve"** while the agent waits for something to appear on the page (`wait_for`): the seconds
    left (at most 2 minutes) and what it waits for, first, so they show even on a narrow chip. Nothing for you to
    do; it is in the activity log too.
- **An orange glow** around the page while the agent works in that tab, **an orange pointer** that glides to each
  click, and **a label** saying what it is doing, e.g. *Clicks "Search flights"*. None of this blocks clicks or
  shows up in the agent's screenshots, and it fades out 5 s after the last action.
- **The popup** (toolbar icon) shows:
  - **each agent session using this Chrome**, those that need you first: the agent and task, what it is doing
    now, **Show** (jumps to its tabs) and **Stop** (refuses every browser action from that session until you
    press **Resume**);
  - this Chrome's name (click the pencil to rename it) and the connection;
  - a switch that **pauses every action** at once;
  - **Recent activity**: what the agent did, on which site, for which task, how long ago;
  - the ⚙️ gear, which opens **every setting right inside the popup**.

<br clear="right">

## Several Chromes (profiles or browsers)

- You can run the extension in as many Chromes as you like, for example a work profile and a personal profile.
- **Each one gets a name** the first time it runs, such as **Jade Otter**. It's shown at the top of the popup.
  Click the pencil to rename it, e.g. "Work" or "Personal".
- **When more than one is connected, the agent asks you which one to use** before it opens any tab. It never
  picks for you.
- **Answer with the name** (*"use Work"*). The agent calls `select_browser` with it. Every tab of that session
  then opens in that Chrome. Case doesn't matter, and a unique part of the name is enough.
- If two Chromes ever have the same name, the hub adds a short id to one of them so they stay apart.

## Settings

<img src="images/popup-settings.webp" width="300" align="right" alt="Settings inside the popup: six everyday settings, the auto-save status, and Advanced folded away">

- **Click the ⚙️ gear in the popup.** The six settings you are likely to change come first:
  - this Chrome's name;
  - the largest upload (default 10 MB);
  - when the agent gets a screenshot: after every action, only on errors, or never;
  - how long the agent waits for your **Done**;
  - the tab group colour;
  - blocked sites.
- **Everything else is under Advanced**, grouped (Connection, Uploads, Screenshots & speed, Alerts, Look). Hover
  the ⓘ next to any setting for what it does. One button resets everything to the defaults.
- **Changes save themselves** (*Saving…*, then *Saved*) and apply to the agent's next action. The ↗ button opens
  the same list as a full page.

<br clear="right">

<details>
<summary>What is under Advanced</summary>

- **Connection**: pause everything, port.
- **Uploads**: only allow uploads from certain folders; switch each file rule on or off (hidden files and
  folders, key and certificate files, `~/Library`, hard-linked files).
- **Screenshots & speed**: the size of automatic screenshots, and how long to wait for a page to settle.
- **Alerts**: desktop notifications (when the agent needs you in the browser, finishes its turn, or asks for
  permission), a chime that plays when the agent needs you (repeated every 45 s while you are away from the tab),
  the longest wait the agent may ask for, and whether the chip blinks, the title flashes and the icon shows a **!**.

> **Tip (macOS):** a desktop notification is a *Banner* by default, which auto-hides after a few seconds. Set
> **System Settings → Notifications → Google Chrome → Alerts** so it stays on screen until you deal with it.
- **Look**: the group label (blank means the agent's name), the status on the group and when it turns idle, the
  glow, pointer and label, how fast the pointer glides, when the cues fade, and whether empty tabs close when a
  session ends.

</details>

- The server enforces the upload rules, screenshots and wait times, so the extension sends it these settings
  whenever they change. `BRIDGE_AUTO_SCREENSHOT` and `BRIDGE_AUTO_SCREENSHOT_SCALE`, if set in the server's
  environment, override the two screenshot settings.
- Password field values are always hidden from the agent; that one is not a setting.
