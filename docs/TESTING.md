# Tests and speed

[← Back to the README](../README.md)

## Test

```bash
cd server && npm test             # 76 end-to-end, 23 remote-access and 19 web-connector checks
npm run smoke                     # a short live run against your own Chrome (opens and closes one tab)
npm run readme-images             # rebuilds the images in docs/images/ (WebP, ~40 KB each)
```

- The e2e test loads the real extension, starts several MCP servers (a hub and clients) and drives a local test
  page through every tool.
- It also checks the safety rules, the group naming, the status on the chip, that a restarted server returns to
  its own group, that the agent never switches the user's tab, the `wait_for_user` → Done round trip (also across
  a page reload, after the agent stopped waiting, and when a session is killed mid-wait), choosing between two
  Chromes by name, iframes and closed shadow DOM, a ref surviving a re-render, every tool, the hooks' status and
  notifications, **a Cursor session with its own name on the chip and Cursor-style hook input**, Stop and Resume
  from the popup, the settings, native-popup detection (input that never arrives, input that stalls), the
  popup's Remote card, and the hub hand-overs. `remote.mjs` covers remote access: pairing, approval, the phone
  page, chat from the hooks, sessions started the usual way (transcript, waiting for the phone, hand back,
  queue, headless runs never waiting), waking an idle session, permission prompts on the phone, notifications
  (real push services only, none while the app is on screen, the ask and the reply), the installed phone app on its
  own site (pairing from the `#h=…&k=…` link, other sites refused, moving to a new address a notification
  brought), revoke, new link, lockout and the admin port's refusals.
- `web.mjs` covers the web connector with the MCP SDK's own client: sign-in, deny, PKCE, refresh, the left-out tools,
  early answers, a restart, Remove and Off. The e2e test allows a web chat from the popup and drives the page with it.
- GitHub Actions runs `npm test` on Ubuntu, Windows and macOS (`.github/workflows/test.yml`).
- It uses its own port, so it never touches a Chrome Bridge you have running.

## Results

**Tests:** 76 of 76 end-to-end, 23 of 23 remote-access and 19 of 19 web-connector checks pass (2026-12-17). Used day to day with Claude Code. The Cursor, Codex and
Gemini CLI setups and hooks follow each agent's documentation as of December 2026; the e2e test covers a Cursor
session and Cursor's hook input.

**Speed** (median time per call, including the screenshot that comes back after each action; local test page,
background tab):

| Action | v0.3 | Now | |
|---|---|---|---|
| Click | 663 ms | 165 ms | 4.0× faster |
| Hover | 676 ms | 167 ms | 4.0× faster |
| Scroll | 1050 ms | 304 ms | 3.5× faster |
| Fill a form field | 355 ms | 45 ms | 7.9× faster |
| Several steps in one `browser_batch` | 668 ms | 160 ms | 4.2× faster |
| Type text | 180 ms | 155 ms | |
| Press a key | 172 ms | 139 ms | |
| Open a page (`navigate`) | 68 ms | 62 ms | |
| Screenshot | 38 ms | 41 ms | |
| Read the page / find / page text | 1–5 ms | 1–3 ms | |

- Most of the gain came from waiting for the page to settle instead of fixed pauses, and from not animating
  the pointer in a tab nobody is watching.
- On real sites, a page load adds the site's own load time (a Wikipedia search and article load took about 2 s).
