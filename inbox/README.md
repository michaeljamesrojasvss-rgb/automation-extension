# New-mail alerts for an Outlook inbox

Pick the Outlook (on the web) inbox open in a tab, and the extension shows **one** alert (in the alert window at the
corner set in Settings > Notifications) with the count of new emails that are still not categorized. The count goes
down as you categorize them, and the alert goes away when none are left. A new email brings it back with a sound.

- Start: right-click on the Outlook page > **Watch this inbox for new-mail alerts**, or the popup's
  **Outlook categories** tab > **Watch the inbox in this tab**.
- Stop: right-click > **Stop new-mail alerts**, the **Stop** button on the small pill at the bottom left of the Outlook
  page, the alert's **Stop watching** button, or the popup.
- Clicking the alert (or **Open inbox**) brings the inbox tab to the front.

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
- `inbox-background.js`: start/stop, the right-click menu, the alert (uses `ExtAlert.create` / `ExtAlert.update`).
