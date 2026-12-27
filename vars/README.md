# Page variables

Write `{{name}}` in a task, and Tasks shows a value read from a web page in its place. The ⧉ copy button
(and Ctrl+C on a task) copies the text with the values filled in.

## Use it
1. On any web page, right-click the value you want (a WO number, a store, a status) → **Save as a {{variable}} for Tasks…**.
   With text highlighted, the highlighted part is used. If the extension couldn't see what you right-clicked, the page
   dims a little: click the part you want (Esc cancels).
2. Name it (the caption next to it is suggested) and Save.
3. Write `{{WO number}}` (any spacing or case) in a task or template step.

In the task: blue = read from an open tab now, grey = the last value seen (its page isn't open), yellow = no value yet.
Hover for where it came from. **{{ }}** at the top of Tasks lists them: copy the `{{name}}`, open the page, rename
(tasks and templates using it are updated), delete, and Allow when Chrome doesn't let the extension read that site.

## How it finds the value again
- Saved: the page's site and path, one CSS path per document / shadow root (stable ids and attributes first, then
  `tag:nth-of-type` steps), and the caption next to the element (the text before it, its label, or its table column).
- Read from open tabs on the same site only: the tab you're on first, then tabs showing the same kind of page
  (numbers in the address don't count, so every WO page is the same kind), then other tabs, most recently used first.
  On another kind of page the caption must match too, so a wrong element isn't read.
- If the CSS path stops working (the page layout moved), the caption alone finds it.
- When: while Tasks is open and a task uses a variable (every 10 s), when a tab on that site loads or comes to the
  front, and just before copying.
- Permissions: the work sites are already allowed. Elsewhere Chrome asks once when you save there; without it the
  variable keeps its last value.

Files: `vars-core.js` (rules, unit-tested in `test/`), `vars-page.js` (in the page: picker, name box, reading),
`vars-background.js` (menu, reading tabs). Tasks side: `titleInto`, `copyItem` and the {{ }} dialog in `tasks/tasks.js`.
