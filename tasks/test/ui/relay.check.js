// Real Chrome with the extension itself loaded (not part of `node --test`): scripts in web pages hear setting changes
// from the background (changes.js), and no longer get the tasks list with every change.
//   CHROME=/path/to/chrome-for-testing node tasks/test/ui/relay.check.js [extension folder]
// On a stand-in Salesforce page: turning the auto-hide tab off and on in storage hides and shows it there; then
// a change to a big tasks list (about 13,000 tasks) takes no noticeable time from the page.
const path = require("path"); const fs = require("fs"); const { chromium } = require("playwright");
const EXT = path.resolve(process.argv[2] || path.join(__dirname, "../../.."));
const { makeTasks } = require(path.join(__dirname, "perf.check.js"));
const src = fs.readFileSync(path.join(__dirname, "content-perf.check.js"), "utf8");
const SF = eval(src.match(/const SALESFORCE = (`[\s\S]*?`);/)[1]);
const LIMITS = { pageStallMs: 100 };             // page time taken by one change to the big list, middle of 4 (it was 600+ ms)
let failed = 0;
const check = (ok, what, extra = "") => { console.log((ok ? "ok   " : "FAIL ") + what + (extra ? "  " + extra : "")); if (!ok) failed++; };
(async () => {
  const dir = "/tmp/relay-" + Math.random().toString(36).slice(2);
  const ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROME, headless: true, args: ["--no-sandbox", "--headless=new", "--disable-extensions-except=" + EXT, "--load-extension=" + EXT] });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
  await new Promise(r => setTimeout(r, 1500));
  const seed = makeTasks(0.25);
  await sw.evaluate(async s => { await chrome.storage.local.set({ tasks: { schemaVersion: 1, tasks: s.tasks }, tasksEdge: { on: true, side: "right", allSites: false } }); await TaskStore.moveToIndexedDB(); }, seed);
  // the page with two small same-site frames (the extension's page scripts run in every frame)
  await ctx.route("https://example.my.salesforce.com/**", r => r.fulfill({ status: 200, contentType: "text/html",
    body: r.request().url().includes("/frame") ? "<!doctype html><p>frame</p>" : SF.replace("</body>", `<iframe src="/frame1"></iframe><iframe src="/frame2"></iframe></body>`) }));
  const pg = await ctx.newPage();
  await pg.goto("https://example.my.salesforce.com/lightning/r/Case/500/view");
  await pg.waitForTimeout(2000);
  // the tab's host element sits on <html>, next to <head> and <body>
  const shown = () => pg.evaluate(() => [...document.documentElement.children].filter(e => e !== document.head && e !== document.body).some(e => e.style.display !== "none"));
  check(await shown(), "the auto-hide tab is on the page");
  await sw.evaluate(() => chrome.storage.local.set({ tasksEdge: { on: false, side: "right", allSites: false } }));
  await pg.waitForTimeout(800);
  check(!(await shown()), "turned off in Settings: it goes away at once");
  await sw.evaluate(() => chrome.storage.local.set({ tasksEdge: { on: true, side: "right", allSites: false } }));
  await pg.waitForTimeout(800);
  check(await shown(), "turned on again: it comes back");
  // the page's main thread while the big list changes
  await pg.evaluate(() => { window.__lt = []; let last = performance.now(); setInterval(() => { const n = performance.now(); if (n - last > 60) window.__lt.push(n - last - 10); last = n; }, 10); });
  const stalls = [];
  for (let i = 0; i < 4; i++) {
    await pg.evaluate(() => { window.__lt = []; });
    await sw.evaluate(async i => { await TaskStore.mutate(d => { d.tasks[0].title = "Changed " + i; }); }, i);
    await pg.waitForTimeout(1500);
    stalls.push(Math.round((await pg.evaluate(() => window.__lt)).reduce((a, b) => a + b, 0)));
  }
  // the same on a page where none of the extension's scripts run (what the machine itself costs)
  await ctx.route("https://example.org/**", r => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><p>plain</p>" }));
  const plain = await ctx.newPage(); await plain.goto("https://example.org/"); await plain.waitForTimeout(1000);
  await plain.evaluate(() => { window.__lt = []; let last = performance.now(); setInterval(() => { const n = performance.now(); if (n - last > 60) window.__lt.push(n - last - 10); last = n; }, 10); });
  const base = [];
  for (let i = 0; i < 4; i++) {
    await plain.evaluate(() => { window.__lt = []; });
    await sw.evaluate(async i => { await TaskStore.mutate(d => { d.tasks[0].title = "Again " + i; }); }, i);
    await plain.waitForTimeout(1500);
    base.push(Math.round((await plain.evaluate(() => window.__lt)).reduce((a, b) => a + b, 0)));
  }
  console.log("plain page, no extension scripts:", JSON.stringify(base));
  const mid = [...stalls].sort((a, b) => a - b)[Math.floor(stalls.length / 2)];   // the machine itself adds a busy moment now and then
  check(mid <= LIMITS.pageStallMs, `a change to the big tasks list takes at most ${LIMITS.pageStallMs} ms from the page`, JSON.stringify(stalls));
  await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed ? failed + " FAILED" : "all passed");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERR", e.stack); process.exit(1); });
