// Real-browser check of Tab characters in task text (not part of `node --test`; needs Playwright and a Chromium):
//   CHROME=/path/to/chrome node tasks/test/ui/tabs.check.js
// Serves the extension folder on localhost (so the clipboard works), opens tasks.html with sample tasks and checks:
//   - Tab in the top box, in the new-task box after text, and while renaming a task types a real tab
//   - Tab at the start of the new-task box still makes it a sub-task; Tab on a selected row still indents it
//   - pasted text keeps its tabs; tabs are still there after a reload; they show as a visible gap
//   - Copy puts the tabs on the clipboard; typing a tab moves no other row
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { stub } = require("./stub.js");

const ext = path.resolve(__dirname, "../../..");
const now = Date.now();
const N = (id, title, extra = {}, children = []) => Object.assign({
  id, title, notes: "", done: false, createdAt: new Date(now).toISOString(), doneAt: "", cancelled: false, cancelledAt: "",
  condition: false, answer: "", priority: "", note: false, collapsed: false, children, link: null, timer: null,
  autoTimer: null, askOnDone: null, template: "", history: []
}, extra);
const seed = [N("a", "Call client"), N("b", "Did the tech arrive?", { condition: true }), N("c", "Follow up on invoice")];

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const file = path.join(ext, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!file.startsWith(ext) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"], headless: true });
  const ctx = await browser.newContext({ viewport: { width: 520, height: 900 } });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); else console.log("  ok:", msg); };

  const open = async tasks => {
    const page = await ctx.newPage();
    page.on("pageerror", e => fails.push("page error: " + e.message));
    await page.addInitScript(stub, tasks);
    await page.goto(base + "/tasks/tasks.html?view=tab");
    await page.waitForSelector("#lists .row");
    return page;
  };
  const stored = page => page.evaluate(() => chrome.storage.local.get("tasks").then(r => r.tasks.tasks));
  const flat = list => list.flatMap(n => [n, ...flat(n.children)]);
  const titleOf = async (page, id) => (flat(await stored(page)).find(n => n.id === id) || {}).title;
  const byTitle = async (page, t) => flat(await stored(page)).find(n => n.title === t);
  const rowBoxes = page => page.evaluate(() => [...document.querySelectorAll("#lists .row")].map(r => { const b = r.getBoundingClientRect(); return [r.dataset.id, b.x, b.y, b.width, b.height].join(","); }));
  const settle = page => page.waitForTimeout(150);

  let page = await open(seed);

  // 1. top box
  await page.click("#newTitle");
  await page.keyboard.type("Name:");
  await page.keyboard.press("Tab");
  await page.keyboard.type("John");
  ok(await page.evaluate(() => document.activeElement.id === "newTitle"), "top box: Tab keeps the cursor in the box");
  ok(await page.$eval("#newTitle", t => t.value) === "Name:\tJohn", "top box: Tab typed a tab character");
  await page.keyboard.press("Enter"); await settle(page);
  ok(!!(await byTitle(page, "Name:\tJohn")), "top box: saved task keeps the tab");

  // 2. renaming a task
  await page.dblclick('.row[data-id="a"] > .title');
  await page.keyboard.press("End");
  await page.keyboard.press("Tab");
  ok(await page.$eval('.row[data-id="a"] > .title', t => t.isContentEditable && document.activeElement === t), "rename: Tab stays in the text being edited");
  await page.keyboard.type("x");
  await page.keyboard.press("Enter"); await settle(page);
  ok(await titleOf(page, "a") === "Call client\tx", "rename: saved title has the tab (got " + JSON.stringify(await titleOf(page, "a")) + ")");

  // 3. new-task box: Tab after text types a tab, Tab at the start makes a sub-task
  await page.focus('.row[data-id="c"]');
  await page.keyboard.press("Enter"); await settle(page);
  await page.keyboard.type("Qty");
  await page.keyboard.press("Tab");
  ok(await page.$eval(".composer textarea", t => t.value === "Qty\t" && t.placeholder === "New task…"), "new-task box: Tab after text types a tab and doesn't make a sub-task");
  await page.keyboard.type("2");
  await page.keyboard.press("Enter"); await settle(page);
  const qty = await byTitle(page, "Qty\t2");
  ok(!!qty && (await stored(page)).some(n => n.id === qty.id), "new-task box: saved at the same level with the tab");
  await page.keyboard.press("Tab"); await settle(page);
  ok(await page.$eval(".composer textarea", t => t.placeholder === "New sub-task…"), "new-task box: Tab in an empty box still makes it a sub-task");
  await page.keyboard.type("Child");
  await page.keyboard.press("Enter"); await settle(page);
  ok((qty && (flat(await stored(page)).find(n => n.id === qty.id) || { children: [] }).children.some(k => k.title === "Child")), "new-task box: that sub-task went under the task above");
  await page.keyboard.press("Escape"); await settle(page);

  // 4. Tab on a selected row (not typing) still indents it
  await page.focus('.row[data-id="b"]');
  await page.keyboard.press("Tab"); await settle(page);
  const top = await stored(page);
  ok(!top.some(n => n.id === "b") && flat(top).some(n => n.id === "b"), "selected row: Tab still makes it a sub-task");
  await page.keyboard.press("Shift+Tab"); await settle(page);
  ok((await stored(page)).some(n => n.id === "b"), "selected row: Shift+Tab still moves it back out");

  // 5. pasting text with tabs
  await page.evaluate(() => navigator.clipboard.writeText("WO\t8841\tOpen"));
  await page.click("#newTitle");
  await page.keyboard.press("Control+V");
  ok(await page.$eval("#newTitle", t => t.value) === "WO\t8841\tOpen", "paste: top box keeps pasted tabs");
  await page.keyboard.press("Enter"); await settle(page);
  ok(!!(await byTitle(page, "WO\t8841\tOpen")), "paste: saved with the tabs");
  await page.evaluate(() => navigator.clipboard.writeText("A\tB"));
  await page.dblclick('.row[data-id="c"] > .title');
  await page.keyboard.press("End");
  await page.keyboard.press("Control+V");
  await page.keyboard.press("Enter"); await settle(page);
  ok(await titleOf(page, "c") === "Follow up on invoiceA\tB", "paste: pasting into a task being renamed keeps the tab");

  // 6. reload with what was saved
  const saved = await stored(page);
  await page.close();
  page = await open(saved);
  const wo = await byTitle(page, "WO\t8841\tOpen");
  ok(!!wo, "reload: titles still have their tabs");
  const shown = await page.evaluate(id => {
    const t = document.querySelector(`.row[data-id="${id}"] > .title`);
    const node = t.firstChild, i = node.data.indexOf("\t");
    const rg = document.createRange(); rg.setStart(node, i); rg.setEnd(node, i + 1);
    const sp = document.createElement("span"); sp.textContent = " "; sp.style.font = getComputedStyle(t).font; sp.style.whiteSpace = "pre"; document.body.append(sp);
    const space = sp.getBoundingClientRect().width; sp.remove();
    return { text: t.textContent, tab: rg.getBoundingClientRect().width, space };
  }, wo.id);
  ok(shown.text === "WO\t8841\tOpen", "display: the row shows the text with its tabs");
  ok(shown.space > 0 && shown.tab > shown.space, `display: the tab shows as a visible gap (${shown.tab.toFixed(1)}px vs a space ${shown.space.toFixed(1)}px)`);

  if (process.argv[2]) await page.screenshot({ path: path.join(process.argv[2], "tabs-in-tasks.png"), clip: { x: 0, y: 0, width: 520, height: 300 } });

  // 7. Copy
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await page.focus(`.row[data-id="${wo.id}"]`);
  await page.keyboard.press("Control+C"); await page.waitForTimeout(400);
  ok(await page.evaluate(() => navigator.clipboard.readText()) === "WO\t8841\tOpen", "Copy: clipboard has the tabs");

  // 8. typing a tab moves no other row
  const b2 = await rowBoxes(page);
  await page.dblclick('.row[data-id="a"] > .title');
  await page.keyboard.press("Home");
  const b3 = await rowBoxes(page);
  await page.keyboard.press("Tab");
  const b4 = await rowBoxes(page);
  ok(JSON.stringify(b3) === JSON.stringify(b4), "layout: typing a tab in a short title moves no row");
  await page.keyboard.press("Escape"); await settle(page);
  ok(JSON.stringify(await rowBoxes(page)) === JSON.stringify(b2), "layout: rows back where they were after Esc");
  ok(await titleOf(page, "a") === "Call client\tx", "rename: Esc throws away the typed tab");

  await browser.close();
  server.close();
  if (fails.length) { console.log("FAILED:\n" + fails.filter(Boolean).join("\n")); process.exit(1); }
  console.log("OK: Tab characters are typed, pasted, kept, shown and copied; Tab shortcuts for sub-tasks still work");
})().catch(e => { console.error(e); server.close(); process.exit(1); });
