# Chrome Bridge vs Claude in Chrome

[← Back to the README](../README.md)

## Compared with Claude in Chrome

Based on Anthropic's public documentation for Claude in Chrome (see [replica/recon.md](../replica/recon.md)) and
the feature-by-feature list in [replica/features.csv](../replica/features.csv).

| | Claude in Chrome | Chrome Bridge |
|---|---|---|
| **Setup** | | |
| Agents | Claude (Claude Code, Claude apps) | Any MCP agent: Claude Code, Cursor, Codex, Gemini CLI, Qoder, ... |
| Account | Signs in with your claude.ai account | None: local only, nothing to log into |
| How the agent connects | Native messaging and Anthropic's bridge | Local MCP server over `ws://127.0.0.1` |
| Several sessions at once | Yes | Yes, from different agents too (first session is the hub) |
| Several browsers, pick one | Yes | Yes: each Chrome has a name you can change, and the agent asks which one |
| Driving a browser on another computer | Yes | No (local only) |
| **Tools** | | |
| Tabs, navigate, click / type / keys / scroll / drag / hover | Yes | Yes, same tool names |
| Screenshots and zoom | Yes | Yes, plus an automatic screenshot after every action |
| Page tree with refs, page text, form filling | Yes | Yes |
| `find` elements by description | Yes, a second model picks them | Instant keyword matching; when it misses, it sends a screenshot and the agent doing the task picks the element itself (no second model, no API key) |
| JavaScript, console and network logs | Yes | Yes |
| File and image uploads | Yes | Yes: 10 MB by default; the limit, allowed folders and file rules are settings |
| GIF recording | Yes, with text labels and watermark | Yes, with click circles and a progress bar; no labels |
| Content inside iframes | Yes | Yes, same- and cross-origin, plus shadow DOM |
| Waiting, table extraction, downloads, PDF, device emulation | Partly | Yes |
| **Working alongside you** | | |
| One tab group per session | Yes | Yes, named after the agent and the task or site |
| Pointer, glow and action label on the page | Yes | Yes |
| Hands a step to you (login, CAPTCHA) | Yes | Yes: `wait_for_user` with a blinking chip, a Done button and a desktop notification |
| Notifies you when the agent finishes or asks for permission | No | Yes, with the hooks |
| **Safety** | | |
| Prompt-injection classifiers | Yes (Anthropic's models) | No: hard rules instead |
| Per-site approval (allow once / always) | Yes, in the extension | No: your agent's own approval prompts |
| Blocked sites | Yes, plus blocked categories | Yes, your own list |
| Pause everything, activity log, settings page | Yes | Yes |
| Hides passwords from the agent | Yes, also cards and one-time codes | Password fields only |

- **Choose Claude in Chrome** for Anthropic's prompt-injection protection, per-site approvals, or driving a
  browser on another machine.
- **Choose Chrome Bridge** to use any coding agent, run everything locally with no account, change the code
  yourself, and keep working in your own tabs while the agent works in the background.

## Known gaps

- `find` uses keyword and role matching, so it needs words that appear on the page. When it finds nothing it
  returns a screenshot, and the agent reads the page and decides where to click.
- Iframes are read up to four levels deep; frames smaller than 20 px (ads, trackers) are skipped.
- Without the hooks, 💤 is a guess from browser silence, so an agent thinking for longer than 30 s shows 💤.
- Agents other than Claude Code are told apart by agent and project folder, so two sessions of the same agent
  in the same folder share one tab group.
- No per-site "allow once / always" prompt inside the extension; your agent's approval prompts do that job.
- Local machine only. Driving a browser on another computer would need a relay.
- Chrome shows its own "started debugging this browser" bar while it controls a tab, and it can't be hidden.
  Clicking Cancel detaches; the next action re-attaches.
- Native Chrome popups (the "Check your saved passwords" / data-breach warning after a login, HTTP sign-in
  prompts, print dialogs) float above the page as browser UI, so they aren't in `read_page` and clicks can't reach
  them. Chrome Bridge notices instead: before a click, key or scroll it arms every frame of the tab, and if none
  of them received the input (or the input stalls for 5 s) the result says **Input blocked** and tells the agent
  to press Escape once, then hand off with `wait_for_user`. It never guesses from a screenshot. To avoid the breach
  dialog entirely, use a test password that isn't in a breach list, or turn off Chrome's "Warn you if passwords
  are exposed in a data breach".
