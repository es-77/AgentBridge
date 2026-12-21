# AgentBridge privacy policy

Last updated: 21 December 2026

AgentBridge is a Chrome extension and a small server that you run on your own computer. Together they let a coding
agent or web chat that you choose work in your Chrome.

## What it handles

To do what you ask, the extension can read the following in the tabs an agent works in:

- page content, including text, form fields and screenshots;
- page addresses and titles;
- console messages and network request details;
- the actions the agent takes, such as clicks and typing.

It can also read the list of recent downloads when an agent asks for it. If you use an agent on a signed-in page, what
it reads can include personal information shown there.

## Where it goes

- The extension sends this data only to the AgentBridge server on your own computer (`127.0.0.1`).
- The server passes it to the agent or web chat you connected. That provider (for example Anthropic, OpenAI or Google)
  handles it under its own terms and privacy policy.
- Web chats and remote access are off until you switch them on. Their traffic then goes through a tunnel
  service (Cloudflare or localhost.run, or your own tunnel) to your computer. With remote access, phone notifications
  go through the phone's push service.
- The developer of AgentBridge does not receive any of this data. The extension has no analytics and no advertising.

## What is stored

- Settings, a random ID and name for this Chrome, and tab group names are kept in the extension's local storage.
- The activity log keeps up to 200 recent actions in session storage, which Chrome clears when it closes.
- The server keeps its access token, connection settings and approved devices on your computer. If you let a web
  chat change files in a shared folder, the earlier versions are kept on your computer for 30 days.
- Files you ask an agent to save, such as PDFs and recordings, stay on your computer until you delete them.

## Your choices

You can pause all actions, stop a session, block sites, and switch off web chats and remote access at any time.
Removing the extension deletes its stored data. Delete the AgentBridge folder and `~/.agentbridge` to remove the
server's data.

## Limited use

AgentBridge uses data only to provide the browser control you asked for. Data is not sold, not used for advertising,
and not used to determine creditworthiness or for lending. The use of information received from Google APIs will adhere
to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use),
including the Limited Use requirements.

## Contact

Questions: [github.com/es-77/AgentBridge/issues](https://github.com/es-77/AgentBridge/issues). Issues are public, so
please leave out personal information.
