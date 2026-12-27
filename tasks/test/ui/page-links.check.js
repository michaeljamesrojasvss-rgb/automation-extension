// Real-browser check of editing a task's page address (not part of `node --test`; needs Playwright and a Chromium):
//   CHROME=/path/to/chrome node tasks/test/ui/page-links.check.js [screenshot folder]
// Runs Tasks as the side panel following a stand-in tab, then:
// 1. A task connected to the tab's exact page shows in This page; right-click → Edit page address… opens the editor
//    with the address, "Only this page" and a live "This tab matches".
// 2. Clicking the "/aaa" piece cuts the address back and switches to "every page under it"; the preview counts the other
//    open tab under /aaa and not /aaaz. Typing /aaaz shows "doesn't match"; a bad address disables Save.
// 3. Save stores { id, match: "under" }; reopening the panel on another page under /aaa shows the same task; /aaaz doesn't.
// 4. Pattern mode turns the address into abc.com/aaa/*, saves it, and 🔗 opens abc.com/aaa when no tab matches.
// 5. Settings shows and saves the new "Connected pages" options.
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright");
const { stub } = require("./stub.js");

const ext = path.resolve(__dirname, "../../..");
const shots = process.argv[2] || "";
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log((ok ? "ok   " : "FAIL ") + what); };
const shot = async (page, name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, name) }); } };

const now = new Date("2026-12-27T19:30:00Z").toISOString();
const N = (id, title, link = null, children = []) => ({ id, title, notes: "", done: false, createdAt: now, doneAt: "", cancelled: false,
  cancelledAt: "", condition: false, answer: "", priority: "", note: false, collapsed: false, children, link, timer: null, autoTimer: null,
  askOnDone: null, template: "", history: [] });

async function panel(browser, tasks, tabs, extra = {}) {
  const page = await browser.newPage({ viewport: { width: 460, height: 860 } });
  page.on("pageerror", e => failures.push("page error: " + e.message));
  await page.addInitScript(stub, { tasks, tabs, extra });
  await page.goto("file://" + path.join(ext, "tasks/tasks.html"));
  await page.waitForSelector("#lists", { timeout: 8000 });
  await page.waitForTimeout(400);
  return page;
}
const stored = (page, key = "tasks") => page.evaluate(k => chrome.storage.local.get(k).then(r => r[k]), key);
const focusTitle = page => page.$eval("#focusHead", h => h.hidden ? "" : h.querySelector("h2").textContent);
const preview = page => page.$eval("#linkPreview", b => b.innerText);

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox", "--allow-file-access-from-files"], headless: true });
  const tabs = [
    { id: 1, url: "https://abc.com/aaa/bbb", title: "BBB page", active: true },
    { id: 2, url: "https://abc.com/aaa/ccc", title: "CCC page" },
    { id: 3, url: "https://abc.com/aaaz", title: "AAAZ page" }
  ];
  const tasks = [N("a", "Work order checklist", { app: "url", id: "https://abc.com/aaa/bbb", label: "BBB page" }), N("b", "Other task")];

  // ---------------- 1. the editor opens on the connected task ----------------
  let page = await panel(browser, tasks, tabs);
  check(await focusTitle(page) === "Work order checklist", "This page shows the task connected to the tab's exact page");
  await page.click("#focusHead h2", { button: "right" });
  await page.click('#menu button:has-text("Edit page address")');
  await page.waitForSelector("#linkDialog[open]");
  check(await page.inputValue("#linkUrl") === "https://abc.com/aaa/bbb", "editor starts with the connected address");
  check(await page.inputValue("#linkMatch") === "exact", "an old link opens as Only this page");
  let pv = await preview(page);
  check(pv.includes("✓ This tab matches"), "live preview: this tab matches: " + JSON.stringify(pv));
  check(pv.includes("No other open tab matches"), "exact: the other tabs don't match");
  await shot(page, "1-editor-exact.png");

  // ---------------- 2. shorten, under, live preview ----------------
  await page.click('#linkCuts .lc:has-text("/aaa")');
  check(await page.inputValue("#linkUrl") === "https://abc.com/aaa", "clicking /aaa cuts the address back to abc.com/aaa");
  check(await page.inputValue("#linkMatch") === "under", "and switches to every page under it");
  pv = await preview(page);
  check(pv.includes("✓ This tab matches") && pv.includes("Also matches 1 other open tab") && pv.includes("abc.com/aaa/ccc") && !pv.includes("aaaz"),
    "under /aaa: this tab and /aaa/ccc match, /aaaz doesn't: " + JSON.stringify(pv));
  await shot(page, "2-editor-under.png");
  await page.fill("#linkUrl", "abc.com/aaaz");
  pv = await preview(page);
  check(pv.includes("✗ This tab doesn't match"), "typing abc.com/aaaz: live preview says this tab doesn't match");
  await page.fill("#linkUrl", "chrome://settings");
  check(await page.$eval("#linkSave", b => b.disabled) && (await preview(page)).includes("isn't a web address"), "a bad address shows why and Save is off");
  await page.fill("#linkUrl", "abc.com/aaa/");
  check(!(await page.$eval("#linkSave", b => b.disabled)), "a typed address without https:// is fine");
  await page.click("#linkSave");
  await page.waitForTimeout(300);
  let doc = await stored(page);
  let link = doc.tasks.find(t => t.id === "a").link;
  check(link.id === "https://abc.com/aaa" && link.match === "under" && link.label === "BBB page", "saved { id: https://abc.com/aaa, match: under }: " + JSON.stringify(link));
  const tip = await page.$eval("#focusHead .link", b => b.title);
  check(tip.includes("every page under it"), "the 🔗 tooltip says it matches every page under it");
  await page.close();

  // ---------------- 3. the new link follows the pages under it ----------------
  page = await panel(browser, doc.tasks, [{ id: 5, url: "https://abc.com/aaa/zzz/1?x=2", title: "Deep page", active: true }]);
  check(await focusTitle(page) === "Work order checklist", "a page deeper under /aaa shows the same task");
  await page.close();
  page = await panel(browser, doc.tasks, [{ id: 6, url: "https://abc.com/aaaz", title: "AAAZ", active: true }]);
  check(await focusTitle(page) === "", "abc.com/aaaz (not a path boundary) isn't connected");
  await page.close();

  // ---------------- 4. pattern mode, and 🔗 opens the address before the * ----------------
  page = await panel(browser, doc.tasks, tabs);
  await page.click("#focusHead h2", { button: "right" });
  await page.click('#menu button:has-text("Edit page address")');
  await page.selectOption("#linkMatch", "pattern");
  check(await page.inputValue("#linkUrl") === "abc.com/aaa/*", "Pattern turns the address into abc.com/aaa/*");
  check((await preview(page)).includes("✓ This tab matches"), "the pattern matches this tab");
  await page.fill("#linkUrl", "abc.com/*/bbb");
  pv = await preview(page);
  check(pv.includes("✓ This tab matches") && pv.includes("No other open tab matches"), "abc.com/*/bbb: this tab only: " + JSON.stringify(pv));
  await shot(page, "3-editor-pattern.png");
  await page.click("#linkSave");
  await page.waitForTimeout(300);
  doc = await stored(page);
  link = doc.tasks.find(t => t.id === "a").link;
  check(link.id === "abc.com/*/bbb" && link.match === "pattern", "saved the pattern: " + JSON.stringify(link));
  await page.close();
  page = await panel(browser, doc.tasks, [{ id: 7, url: "https://example.org/", title: "Elsewhere", active: true }]);
  await page.click('#lists .row[data-id="a"] .link');
  await page.waitForTimeout(200);
  const made = await page.evaluate(() => window.__tabsMade);
  check(JSON.stringify(made) === JSON.stringify(["https://abc.com"]), "🔗 with no matching tab opens the address before the *: " + JSON.stringify(made));

  // ---------------- 5. settings ----------------
  await page.click("#gearBtn");
  check(await page.inputValue("#setLinkMatch") === "exact" && !(await page.isChecked("#setLinkQuery")) && !(await page.isChecked("#setLinkHash")),
    "Settings shows the defaults: only that page, ?query compared, #part ignored");
  await page.$eval("#setLinkMatch", s => s.scrollIntoView());
  await shot(page, "4-settings.png");
  await page.selectOption("#setLinkMatch", "under");
  await page.check("#setLinkQuery");
  await page.click("#setSave");
  await page.waitForTimeout(300);
  const set = await stored(page, "taskSettings").catch(() => null) || {};
  const all = await page.evaluate(() => chrome.storage.local.get(null));
  const sk = Object.keys(all).find(k => all[k] && all[k].linkMatch);
  check(!!sk && all[sk].linkMatch === "under" && all[sk].linkIgnoreQuery === true && all[sk].linkIgnoreHash === true && all[sk].quick,
    "Settings saved linkMatch=under, ignore ?query, kept the others: " + JSON.stringify(sk && { linkMatch: all[sk].linkMatch, q: all[sk].linkIgnoreQuery, h: all[sk].linkIgnoreHash }));
  // connecting a page now uses the new default
  await page.close();
  page = await panel(browser, [N("c", "Fresh task")], [{ id: 8, url: "https://abc.com/list/7?view=1", title: "List 7", active: true }], { [sk]: all[sk] });
  await page.click("#tabAll");
  await page.click('#lists .row[data-id="c"]', { button: "right" });
  await page.click('#menu button:has-text("Connect to this page")');
  await page.waitForTimeout(300);
  doc = await stored(page);
  link = doc.tasks.find(t => t.id === "c").link;
  check(link && link.match === "under" && link.id === "https://abc.com/list/7?view=1", "Connect to this page uses the default from Settings: " + JSON.stringify(link));
  await page.close();

  await browser.close();
  failures.filter(f => f.startsWith("page error")).forEach(f => console.log("FAIL " + f));
  console.log(failures.length ? `\n${failures.length} FAILED` : "\nall passed");
  process.exit(failures.length ? 1 : 0);
})();
