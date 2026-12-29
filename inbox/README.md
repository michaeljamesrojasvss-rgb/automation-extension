# New-mail alerts for an Outlook inbox

Pick the Outlook (on the web) inbox open in a tab, and the extension shows **one** alert (in the alert window at the
corner set in Settings > Notifications) with the count of new emails that are still not categorized. The count goes
down as you categorize them, and the alert goes away when none are left. A new email brings it back with a sound.

- Start: right-click on the Outlook page > **Watch this inbox for new-mail alerts**, or the popup's
  **Outlook categories** tab > **Watch the inbox in this tab**.
- Stop: right-click > **Stop new-mail alerts**, the **Stop** button on the small pill at the bottom left of the Outlook
  page, the alert's **Stop watching** button, or the popup.
- Clicking the alert (or **Open inbox**) brings the inbox tab to the front.

## How fast
The count follows the inbox as soon as Outlook changes the email list: an email categorized, arriving or leaving
is looked at within Settings > Speed > "New-mail alerts: follow the watched inbox at most every" (100 ms by default),
plus a look anyway every "look at the watched inbox anyway every" (2 s). When the extension is updated or reloaded, the
background puts a fresh watcher in the open Outlook tab, which carries on with the same count and shows the alert again.

## What it assumes
- "New" = came in after you started watching; emails already there are never counted.
- "Done" = has an Outlook category. That rule lives only in `isDone()` / `DONE_WHEN` in `inbox-core.js`
  (`"read"` and `"category-or-read"` are there too). An email that leaves the inbox also stops counting.
- It only reads the email list of the watched tab: it never opens, marks, moves or changes an email.
- The tab must stay open (background is fine). It is kept from being unloaded by Chrome's Memory Saver.
  Closing it pauses the alerts; opening the same inbox again (also after a Chrome restart) carries on.
- While the tab shows another folder or mailbox, the count can't change (the pill says "paused").

## Files
- `inbox-core.js`: the counting rules (no browser parts). Tests: `node --test inbox/test/*.test.js`
- `inbox-content.js`: runs in Outlook, reads the rows, reports to the background.
- `inbox-background.js`: start/stop, the right-click menu, the alert (uses `ExtAlert.create` / `ExtAlert.update`),
  reconnecting to the Outlook tab after an update.
- `test/ui/inbox-live.check.js`: real Chrome with the extension loaded on a busy stand-in inbox (categorize, move, new mail,
  extension reload, page reload, script time). `CHROME=<Chrome for Testing> NODE_PATH=<node_modules with playwright> node inbox/test/ui/inbox-live.check.js`
