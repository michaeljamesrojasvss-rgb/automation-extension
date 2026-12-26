# Circle to Copilot (circle/)

Draw a box around anything and ask Copilot about it. Copilot opens in its own window beside the box, on the same monitor.

## Use it
- **On a web page:** `Alt+Shift+C`, or right-click > **Circle to Copilot (draw a box on this page)**. Drag a box, then type a
  question (or press a quick button: Explain, Summarize, Translate, Answer it). Enter sends; an empty question means "explain it".
  The picture of the box and the page text under it are both sent.
- **Any screen or monitor (outside Chrome too):** `Alt+Shift+S`, or right-click > **Circle to Copilot on any screen or monitor…**.
  Chrome's own picker lists each monitor (and each app window). One still picture is taken and sharing stops at once; the picture is
  shown full-screen on that monitor and you drag the box there.
- **Highlighted text:** right-click > **Ask Copilot about "…"**.
- Shortcuts can be changed at `chrome://extensions/shortcuts`. Esc cancels at any point.

## How the Copilot window works
It uses the Copilot pool (bridge/). A warm, idle pool tab is moved into its own window, so the answer starts at once and you can keep
chatting there. That tab leaves the pool for good; the pool opens a fresh tab straight away, so its size never drops. Closing the
window just closes that chat. With no free pool tab (or the pool off) a new Copilot window opens and the question runs once it loads.
See `lend()` in bridge/broker.js.

If Copilot won't take the picture (some work accounts turn off image upload), the question and the text still go, with a note.

## Files
- `circle-core.js`  pure helpers: crop maths, monitor matching, window placement, prompt text (node-tested)
- `circle-background.js`  shortcuts, right-click items, tab screenshot + crop, sends to the pool
- `overlay.js`  injected into the page only when you ask: the box and the question bar
- `screen.html` / `screen.js`  the any-screen picker and full-screen box
- Tests: `node --test circle/test/*.test.js`
