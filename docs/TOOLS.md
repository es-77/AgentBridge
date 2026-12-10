# Tools

[← Back to the README](../README.md)


| Tool | What it does |
|---|---|
| `wait_for_user` | Signal the tab (blinking chip, flashing title, banner with **Done**) and wait for the user to take a step |
| `tabs_context`, `tabs_create`, `tabs_close` | List, open and close tabs in the session's own group (optional `name` for the group) |
| `navigate` | Open a URL, or go back / forward; waits for the page to load |
| `computer` | `left_click`, `right_click`, `double_click`, `triple_click`, `type`, `key`, `scroll`, `scroll_to`, `left_click_drag`, `hover`, `screenshot`, `zoom`, `wait` |
| `read_page`, `find`, `get_page_text` | Accessibility tree with element refs, find elements by description, plain page text. All three look inside iframes (same- and cross-origin; refs look like `ref_12_f34`) and shadow DOM, open or closed |
| `wait_for` | A short check (5 s by default, 30 s at most) for text, a visible element or a URL (or, with `gone`, its disappearance), in any frame. Always returns a picture: zoomed on where it appeared, or the whole page if it didn't, so the agent decides its next move instead of sitting through a long wait |
| `extract` | A table, list or set of cards as JSON or CSV rows (multi-row table headers are joined) |
| `downloads` | Files downloaded during the session, with their paths on disk (can wait for downloads in progress) |
| `save_pdf` | Save the page as a PDF under `pdfs/` |
| `emulate` | Phone or tablet screen (iPhone, Android, iPad, or any size), dark or light mode, a GPS location, a slow or offline network; `reset` undoes it |
| `form_input` | Set a field, select or checkbox by ref (works with React forms) |
| `file_upload`, `upload_image` | Attach a local file to a file input, or drop an image/screenshot onto the page |
| `javascript_tool` | Run JavaScript in the page (top-level `await` works) |
| `read_console_messages`, `read_network_requests` | Console output and network requests since the tab was attached (secret-looking URL params redacted) |
| `gif_creator` | Record the session's actions and export a GIF with click circles |
| `browser_batch` | Run several steps in one call |
| `list_connected_browsers`, `select_browser` | The connected Chromes by name, and choosing one by the name the user gives |
| `resize_window` | Resize the window that holds the tab |

- Screenshots saved with `save_to_disk` go to `screenshots/`, GIFs to `recordings/` and PDFs to `pdfs/`
  (all git-ignored).
- **Refs survive re-renders.** On sites that replace their elements (React and similar), a ref whose element is
  gone is found again by its role and name, as long as exactly one element matches.
