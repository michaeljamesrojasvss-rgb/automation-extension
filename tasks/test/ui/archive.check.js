// Real-browser check of the archive and of the closed list shown a page at a time (not part of `node --test`):
//   CHROME=/path/to/chrome node tasks/test/ui/archive.check.js [screenshot folder]
// Checks: the closed list shows the Settings' number at a time and "Show more" adds the next ones; the 📦 line under
// it counts the archive; the archive opens, searches tasks and their sub-tasks, copies, and puts a task back into
// Closed (and the count goes down); rows kept across redraws act on the newest copy of their task.
const path = require("path");
const { chromium } = require("playwright");
const { stub } = require("./stub.js");

const ext = path.resolve(__dirname, "../../..");
const shots = process.argv[2] || "";
const now = Date.now();
const iso = t => new Date(t).toISOString();
const N = (id, title, extra = {}, children = []) => Object.assign({
  id, title, notes: "", done: false, createdAt: iso(now), doneAt: "", cancelled: false, cancelledAt: "",
  condition: false, answer: "", priority: "", note: false, collapsed: false, children, link: null, timer: null,
  autoTimer: null, askOnDone: null, template: "", history: []
}, extra);
const closed = Array.from({ length: 12 }, (_, i) => N("c" + i, "Closed " + i, { done: true, doneAt: iso(now - i * 60e3) }));
const tasks = [N("a", "Open one", {}, [N("a1", "Sub one"), N("a2", "Sub two")]), ...closed];
const archived = [
  N("x1", "Old invoice 4471", { done: true, doneAt: iso(now - 40 * 864e5) }, [N("x1a", "Call the provider about parts", { done: true })]),
  N("x2", "Old site visit", { cancelled: true, cancelledAt: iso(now - 50 * 864e5) })
];
const seed = { tasks, extra: {
  taskSettings: { closedShown: 5 },
  tasksArchive: { schemaVersion: 1, tasks: archived }, tasksArchiveInfo: { count: 2 }
} };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox", "--allow-file-access-from-files"], headless: true });
  const page = await browser.newPage({ viewport: { width: 380, height: 900 } });
  const fails = [];
  const ok = (cond, what, extra = "") => { console.log((cond ? "ok   " : "FAIL ") + what + (extra ? ": " + extra : "")); if (!cond) fails.push(what); };
  page.on("pageerror", e => fails.push("page error: " + e.message));
  await page.addInitScript(stub, seed);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
  await page.goto("file://" + path.join(ext, "tasks/tasks.html"));
  await page.waitForSelector("#lists .row");
  await page.waitForTimeout(300);
  const doneRows = () => page.$$eval("#done > li.node > .row", r => r.map(x => x.dataset.id));
  ok((await doneRows()).length === 5, "closed list shows 5 at a time (Settings)", (await doneRows()).join(","));
  ok(await page.$eval("#done .showmore button", b => b.textContent) === "Show 5 more (7 not shown)", "Show more says what it adds");
  await page.click("#done .showmore button");
  ok((await doneRows()).length === 10, "Show more adds the next 5");
  await page.click("#done .showmore button");
  ok((await doneRows()).length === 12 && !(await page.$("#done .showmore")), "all shown, no more button");
  ok(await page.$eval("#archLine", e => !e.hidden), "the archive line shows under Closed");
  ok((await page.textContent("#archCount")).startsWith("2 archived"), "it counts the archive", await page.textContent("#archCount"));
  if (shots) await page.screenshot({ path: path.join(shots, "archive-1-closed.png"), fullPage: true });

  await page.click("#archOpen");
  await page.waitForSelector("#archList li .amain");
  ok((await page.$$("#archList li .amain")).length === 2, "the archive lists both");
  await page.fill("#archSearch", "provider");
  await page.waitForTimeout(50);
  const hits = await page.$$eval("#archList li .atitle", t => t.map(x => x.textContent));
  ok(hits.length === 1 && hits[0] === "Old invoice 4471", "search finds a task by its sub-task", hits.join(","));
  if (shots) await page.screenshot({ path: path.join(shots, "archive-2-dialog.png") });
  await page.click("#archList li button:has-text('Put back')");
  await page.waitForTimeout(300);
  ok(!!(await page.$('#done .row[data-id="x1"]')) || (await page.$eval("#done .showmore button", b => b.textContent).catch(() => "")).length > 0, "put back: it is in Closed again");
  const store = await page.evaluate(async () => ({ list: (await chrome.storage.local.get("tasks")).tasks.tasks.map(n => n.id), arch: (await chrome.storage.local.get("tasksArchive")).tasksArchive.tasks.map(n => n.id), info: (await chrome.storage.local.get("tasksArchiveInfo")).tasksArchiveInfo }));
  ok(store.list.includes("x1") && !store.arch.includes("x1") && store.info.count === 1, "saved: in the list, out of the archive, count 1", JSON.stringify(store));
  const x1 = await page.evaluate(async () => (await chrome.storage.local.get("tasks")).tasks.tasks.find(n => n.id === "x1"));
  ok(x1.done && x1.children.length === 1 && !!x1.keptAt, "kept whole and still done, with the time it came back");
  await page.click("#archClose");
  ok((await page.textContent("#archCount")).startsWith("1 archived"), "the line counts 1 now");

  // rows kept across redraws act on the newest copy: rename a sub-task elsewhere (another view), then copy its parent
  await page.evaluate(async () => {
    const d = (await chrome.storage.local.get("tasks")).tasks;
    d.tasks.find(n => n.id === "a").children[1].title = "Sub two renamed";
    await chrome.storage.local.set({ tasks: d });
  });
  await page.waitForTimeout(200);
  const kept = await page.$eval('.row[data-id="a"]', r => r.dataset.kept = "1");
  await page.evaluate(() => document.querySelector('.row[data-id="a2"]').parentElement.querySelector(".title").textContent);
  ok(await page.$eval('.row[data-id="a2"] .title', t => t.textContent) === "Sub two renamed", "the renamed sub-task is drawn new");
  await page.hover('.row[data-id="a"]');
  await page.click('.row[data-id="a"] .act.copy', { force: true });
  await page.waitForTimeout(200);
  const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ""));
  ok(clip.includes("Sub two renamed"), "copy on the parent's kept row has the new sub-task title", JSON.stringify(clip));
  ok(await page.$eval('.row[data-id="a"]', r => r.dataset.kept === "1"), "the parent's row was kept (not drawn again)", String(kept));
  // tick a sub-task: only that row is drawn again
  await page.$eval('.row[data-id="a1"]', r => { r.dataset.kept = "1"; });
  await page.click('.row[data-id="a1"] input[type=checkbox]');
  await page.waitForTimeout(200);
  ok(await page.$eval('.row[data-id="a1"]', r => r.parentElement.classList.contains("done") && !r.dataset.kept), "the ticked row is drawn new, done");
  ok(await page.$eval('.row[data-id="a"]', r => r.dataset.kept === "1" ? "kept" : "new") === "new", "its parent is drawn new (its count changed)");
  ok(await page.$eval('.row[data-id="a"] .count', c => c.textContent) === "1/2", "the count shows 1/2");
  ok(await page.$eval('.row[data-id="c0"]', r => !!r) , "other rows still there");
  await browser.close();
  if (fails.length) { console.log(`\n${fails.length} FAILED`); process.exit(1); }
  console.log("\nall passed");
})().catch(e => { console.error(e); process.exit(1); });
