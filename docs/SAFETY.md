# Safety

[← Back to the README](../README.md)


Claude in Chrome has Anthropic's prompt-injection classifiers. Chrome Bridge doesn't, so it relies on hard rules,
the same for every agent:

- **Tab isolation**: each session acts only inside its own tab group. Your tabs and other sessions' tabs are
  refused.
- **Pause switch**: one click in the popup makes every call fail until you turn it back on. **Stop** in the
  session list does the same for one session.
- **Blocked sites**: domains you list (and their subdomains) can't be opened or acted on. `chrome://`, extension
  and `javascript:` URLs are always refused.
- **Activity log**: every action is listed in the popup with the agent's own one-line summary.
- **Uploads**: absolute paths only, up to a size you choose (10 MB by default). By default, hidden paths
  (`.env`, `.ssh`, …), key and certificate files, `~/Library` and hard-linked files are refused. Each rule can
  be switched off, and uploads can be limited to chosen folders (Advanced → Uploads). The agent is told never
  to copy a refused file elsewhere to get around a rule.
- **Passwords**: `read_page` never shows password values. `javascript_tool` can still read the page, so keep
  your agent's approval prompt on for that tool on sensitive sites.
- **Connection**:
  - the hub listens on `127.0.0.1` only;
  - it accepts the extension only from its fixed ID (`dmehgchfmkfakmcdiadkakfifmmjojjc`, set by the `key` in
    `manifest.json`);
  - it accepts other agent sessions, and the hooks, only with a local token file (`server/.bridge-token`,
    created automatically and git-ignored);
  - web pages and other extensions are refused;
  - the phone ([REMOTE.md](REMOTE.md)) and web chats ([WEB.md](WEB.md)) are off until you switch them on, and each one
    is approved on this computer. Web chats get no JavaScript and no files unless
    you switch on Full control or share a folder.
- **JS dialogs** are closed automatically so they can't freeze a session (alerts get OK; confirms and prompts
  are cancelled).
- **The agent is told to ask you** before purchases, sending messages, entering personal data or passwords.
  Logins and CAPTCHAs are handed to you with `wait_for_user`.
