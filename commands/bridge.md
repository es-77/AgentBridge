---
description: Do a task in your real Chrome through your own Chrome Bridge extension
argument-hint: <what to do in the browser>
---
Do this task in the user's real Chrome using **only the chrome-bridge tools** (`mcp__chrome-bridge__*`).
Do not use claude-in-chrome, Playwright, chrome-devtools or any other browser tools for it.

1. Call `tabs_context` with `createIfEmpty: true` and `name` set to a 2-4 word name for this task.
2. Work only in this session's tab group. Each action returns a screenshot; look at it and decide the next step.
3. Ask before purchases, sending messages, submitting personal data, deleting things or typing passwords.
4. When done, close the tabs you opened unless the user wants them kept, and say what you did.

Task: $ARGUMENTS
