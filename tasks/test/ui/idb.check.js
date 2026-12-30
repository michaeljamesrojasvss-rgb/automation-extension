// Real Chrome with the extension itself loaded (not part of `node --test`): tasks kept in IndexedDB, one record per
// task (tasks-db.js), with about 13,000 tasks.
//   CHROME=/path/to/chrome-for-testing node tasks/test/ui/idb.check.js <older version folder> [scale]
//   (an older version: e.g. `git worktree add /tmp/v437 fae150a`, the v4.37 commit)
// 1. The update: the older version runs first with the big list in its single saved list (and tidies it, as it
//    does on start); then this version starts with that saved data, as after Chrome updates the extension. The
//    tasks must be moved in once, all of them, with the old list left untouched. Also: the new files with the old
//    background still running (until the extension is reloaded) must leave everything in the old list.
// 2. Moving in again changes nothing. 3. Every day use in two Tasks tabs, the auto-hide panel on a stand-in
// Salesforce page and the background: ticks, adds, renames, moves, removes, a template, a timer started while the
// background was asleep (its alarm must be set), the archive, the spare copy. 4. Moving back to the single list and
// in again, nothing lost. Prints the times, and exits with an error when a check fails.
const path = require("path"); const fs = require("fs"); const { chromium } = require("playwright");
const HERE = path.resolve(path.join(__dirname, "../../.."));
const OLD = process.argv[2] ? path.resolve(process.argv[2]) : "";
if (!OLD || !fs.existsSync(path.join(OLD, "manifest.json"))) { console.error("Give the folder of an older version (v4.37 or earlier) first."); process.exit(2); }
const scale = parseFloat(process.argv[3] || "0.25");
const { makeTasks } = require(path.join(__dirname, "perf.check.js"));
const src = fs.readFileSync(path.join(__dirname, "content-perf.check.js"), "utf8");
const SF = eval(src.match(/const SALESFORCE = (`[\s\S]*?`);/)[1]);
const LIMITS = { saveMs: 150, seenMs: 400, tickShownMs: 120, viewStallMs: 250, moveInMs: 15000 };
let failed = 0;
const check = (ok, what, extra = "") => { console.log((ok ? "ok   " : "FAIL ") + what + (extra ? "  " + extra : "")); if (!ok) failed++; };
const med = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const copyDir = (from, to) => { fs.rmSync(to, { recursive: true, force: true }); fs.cpSync(from, to, { recursive: true, filter: s => !s.includes("/.git") && !s.includes("node_modules") }); };

const launch = (dir, ext) => chromium.launchPersistentContext(dir, { executablePath: process.env.CHROME, headless: true, viewport: { width: 1280, height: 900 },
  args: ["--no-sandbox", "--headless=new", "--disable-extensions-except=" + ext, "--load-extension=" + ext] });
const workerOf = async ctx => ctx.serviceWorkers()[0] || ctx.waitForEvent("serviceworker");
const countAll = list => { let n = 0; const w = l => l.forEach(x => { n++; w(x.children || []); }); w(list); return n; };

(async () => {
  const profile = "/tmp/idb-" + Math.random().toString(36).slice(2);
  const extDir = "/tmp/idb-ext-" + Math.random().toString(36).slice(2);  // one folder for both versions: same extension
  const seed = makeTasks(scale);
  const total = countAll(seed.tasks);
  let ctx, sw, oldList = JSON.stringify({ schemaVersion: 1, tasks: seed.tasks });

  // ---- 1. the update ----
  if (OLD) {
    copyDir(OLD, extDir);
    ctx = await launch(profile, extDir); sw = await workerOf(ctx);
    await new Promise(r => setTimeout(r, 1500));
    await sw.evaluate(async s => { await chrome.storage.local.set({ tasks: { schemaVersion: 1, tasks: s.tasks }, pageVars: s.extra.pageVars, tasksEdge: { on: true, side: "right", allSites: false } }); }, seed);
    await new Promise(r => setTimeout(r, 4000));         // the old version tidies its list once on start
    oldList = await sw.evaluate(async () => JSON.stringify((await chrome.storage.local.get("tasks")).tasks));
    const oldId = sw.url().split("/")[2];
    await ctx.close();
    // 1a. the new files with the old background still running (Chrome keeps the old background until the extension
    // is reloaded): the views must stay with the old list and move nothing
    copyDir(HERE, extDir);
    ctx = await launch(profile, extDir); sw = await workerOf(ctx);
    const stale = await sw.evaluate(() => typeof TaskStore.storageInfo !== "function");
    if (stale) {
      const p = await ctx.newPage();
      await p.goto(`chrome-extension://${oldId}/tasks/tasks.html?view=tab`); await p.waitForSelector("#open:not(.snap) .row", { timeout: 30000 });
      const v = await p.evaluate(async () => ({ mode: await TaskStore.mode(), rows: document.querySelectorAll("#open .row").length, meta: !!(await TaskDB.readMeta()) }));
      check(v.mode === "storage" && v.rows > 0 && !v.meta, "with the old background still running, Tasks keeps using the old list and moves nothing", JSON.stringify(v));
    } else console.log("(skipped: this Chrome started the new background at once)");
    await ctx.close();
    // 1b. the real update: the extension starts afresh with the old version's saved data
    const fresh = profile + "-new";
    const from = path.join(profile, "Default", "Local Extension Settings", oldId), to = path.join(fresh, "Default", "Local Extension Settings", oldId);
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.cpSync(from, to, { recursive: true });
    fs.rmSync(profile, { recursive: true, force: true }); fs.renameSync(fresh, profile);
  }
  copyDir(HERE, extDir);
  const t0 = Date.now();
  ctx = await launch(profile, extDir); sw = await workerOf(ctx);
  if (!OLD) {
    await new Promise(r => setTimeout(r, 1500));
    await sw.evaluate(async s => { await chrome.storage.local.set({ tasks: { schemaVersion: 1, tasks: s.tasks }, pageVars: s.extra.pageVars, tasksEdge: { on: true, side: "right", allSites: false } }); await TaskStore.moveToIndexedDB(); }, seed);
  }
  const id = sw.url().split("/")[2];
  let info = null;
  for (let i = 0; i < 300; i++) { info = await sw.evaluate(() => TaskStore.storageInfo()).catch(() => null); if (info && info.count) break; await new Promise(r => setTimeout(r, 100)); }
  const moveMs = Date.now() - t0;
  check(info && info.mode === "indexeddb", "the tasks are kept in IndexedDB" + (OLD ? " after the update" : ""), JSON.stringify(info));
  check(info && info.count === total, `all ${total} tasks were moved in`, info && String(info.count));
  if (OLD) check(moveMs < LIMITS.moveInMs, `the update and the move took under ${LIMITS.moveInMs / 1000} s`, moveMs + " ms");
  const old = await sw.evaluate(async () => JSON.stringify((await chrome.storage.local.get("tasks")).tasks));
  check(old === oldList, "the old single list is left exactly as it was");

  // ---- 2. moving in again changes nothing ----
  const again = await sw.evaluate(async () => { const before = await TaskStore.storageInfo(); await TaskStore.moveToIndexedDB(false); const after = await TaskStore.storageInfo(); return { before, after }; });
  check(again.after.count === again.before.count && again.after.rev === again.before.rev, "moving in a second time changes nothing", JSON.stringify(again));

  // ---- 3. every day use ----
  const sizeNow = await sw.evaluate(async () => (await chrome.storage.local.getBytesInUse(null)));
  const a = await ctx.newPage();
  let t = Date.now(); await a.goto(`chrome-extension://${id}/tasks/tasks.html?view=tab`); await a.waitForSelector("#open:not(.snap) .row", { timeout: 30000 });
  const openMs = Date.now() - t;
  const b = await ctx.newPage(); await b.goto(`chrome-extension://${id}/tasks/tasks.html?view=tab`); await b.waitForSelector("#open:not(.snap) .row", { timeout: 30000 });
  await ctx.route("https://example.my.salesforce.com/**", r => r.fulfill({ status: 200, contentType: "text/html", body: SF }));
  const sf = await ctx.newPage(); await sf.goto("https://example.my.salesforce.com/lightning/r/Case/500/view"); await sf.waitForTimeout(1500);
  await sf.mouse.move(1279, 450); await sf.mouse.move(1276, 452);
  let edge = null; for (let i = 0; i < 300 && !edge; i++) { edge = sf.frames().find(f => f.url().includes("tasks.html")); await sf.waitForTimeout(20); }
  if (edge) await edge.waitForSelector("#open:not(.snap) .row", { timeout: 30000 });
  check(!!edge, "the auto-hide panel opens on the Salesforce page");
  const watch = p => p.evaluate(() => { window.__lt = []; let last = performance.now(); setInterval(() => { const n = performance.now(); if (n - last > 60) window.__lt.push(n - last - 10); last = n; }, 10); });
  for (const p of [a, b, sf]) await watch(p);
  const stall = async p => Math.round((await p.evaluate(() => window.__lt)).reduce((x, y) => x + y, 0));
  const reset = () => Promise.all([a, b, sf].map(p => p.evaluate(() => { window.__lt = []; })));
  const hasTitle = (p, title) => p.waitForFunction(t => [...document.querySelectorAll("#open .row")].some(r => r.textContent.includes(t)), title, { timeout: 30000, polling: 5 });

  // renames from the background, seen in the other tab and the panel
  const firstId = await sw.evaluate(async () => (await TaskStore.load()).tasks.find(n => !n.done && !n.cancelled).id);
  const saves = [], seen = [], seenEdge = [], stallA = [], stallB = [], stallSf = [];
  for (let i = 0; i < 5; i++) {
    await reset();
    const title = "Renamed " + i + " " + Date.now();
    t = Date.now();
    saves.push(await sw.evaluate(async ([id, title]) => { const t = performance.now(); await TaskStore.mutate(d => { TaskStore.setTitle(d, id, title); }); return Math.round(performance.now() - t); }, [firstId, title]));
    await hasTitle(b, title); seen.push(Date.now() - t);
    if (edge) { await hasTitle(edge, title); seenEdge.push(Date.now() - t); }
    await a.waitForTimeout(1200);
    stallA.push(await stall(a)); stallB.push(await stall(b)); stallSf.push(await stall(sf));
  }
  console.log(JSON.stringify({ openMs, saveMs: saves, seenMs: seen, seenEdgeMs: seenEdge, viewStallMs: [stallA, stallB], pageStallMs: stallSf, storageBytes: sizeNow }));
  check(med(saves) <= LIMITS.saveMs, `a change saves within ${LIMITS.saveMs} ms`, JSON.stringify(saves));
  check(med(seen) <= LIMITS.seenMs, `another Tasks tab shows it within ${LIMITS.seenMs} ms`, JSON.stringify(seen));
  if (edge) check(med(seenEdge) <= LIMITS.seenMs, `the auto-hide panel on a web page shows it within ${LIMITS.seenMs} ms`, JSON.stringify(seenEdge));
  check(med(stallB) <= LIMITS.viewStallMs, `a change keeps another Tasks view busy at most ${LIMITS.viewStallMs} ms`, JSON.stringify(stallB));
  check(med(stallSf) <= 100, "the Salesforce page isn't held up", JSON.stringify(stallSf));

  // tick with the mouse in tab A: shown at once, saved, seen in B
  await a.bringToFront();
  const tickId = await a.evaluate(() => { const r = [...document.querySelectorAll("#open > li.node:not(.note) > .row")].find(r => r.querySelector(":scope > input[type=checkbox]")); return r && r.dataset.id; });
  const ticks = [];
  for (let i = 0; i < 4; i++) {
    const ticking = i % 2 === 0;
    ticks.push(await a.evaluate(async ([id, ticking]) => { const sel = `.row[data-id="${id}"]`; const t = performance.now(); document.querySelector(sel + " > input[type=checkbox]").click();
      for (;;) { await new Promise(r => requestAnimationFrame(r)); if (!!document.querySelector("#open " + sel) !== ticking) return Math.round(performance.now() - t); if (performance.now() - t > 20000) return -1; } }, [tickId, ticking]));
    await b.waitForFunction(([id, ticking]) => !!document.querySelector(`#open .row[data-id="${id}"]`) !== ticking, [tickId, ticking], { timeout: 30000, polling: 5 });
    const saved = await sw.evaluate(async id => TaskStore.find(await TaskStore.load(), id).node.done, tickId);
    check(saved === ticking, `tick ${i + 1}: saved as ${ticking ? "done" : "open"} and shown in the other tab`);
  }
  check(med(ticks) <= LIMITS.tickShownMs, `a tick shows within ${LIMITS.tickShownMs} ms`, JSON.stringify(ticks));
  // tick and untick straight after each other, many times: it always ends open, on screen and saved
  let wrong = 0;
  for (let i = 0; i < 15; i++) {
    await a.evaluate(async id => { const sel = `.row[data-id="${id}"]`; document.querySelector(sel + " > input[type=checkbox]").click();
      await new Promise(r => requestAnimationFrame(r)); document.querySelector(sel + " > input[type=checkbox]").click(); }, tickId);
    await a.waitForTimeout(600);
    const st = await a.evaluate(async id => ({ shown: !!document.querySelector(`#open .row[data-id="${id}"]`), saved: TaskStore.find(await TaskStore.load(), id).node.done }), tickId);
    if (!st.shown || st.saved) wrong++;
  }
  check(wrong === 0, "tick and untick at once, 15 times: always ends open and saved open", wrong + " wrong");

  // quick changes from both tabs at once: none lost
  const both = await Promise.all([a, b].map((p, k) => p.evaluate(async k => {
    const ids = []; for (let i = 0; i < 5; i++) { const id = "quick" + k + "-" + i; ids.push(id); await TaskStore.mutate(d => TaskStore.addTask(d, "Quick " + k + " " + i, undefined, id)); }
    return ids; }, k)));
  const kept = await sw.evaluate(async ids => { const d = await TaskStore.load(); return ids.filter(id => TaskStore.find(d, id)).length; }, both.flat());
  check(kept === 10, "10 tasks added from two tabs at the same time are all kept", kept + "/10");

  // move, remove and a template from tab A: both tabs agree with what is saved
  await a.evaluate(async () => {
    const d0 = await TaskStore.load();
    const [x, y] = d0.tasks.filter(n => !n.done && !n.cancelled);
    await TaskStore.mutate(d => TaskStore.moveTo(d, y.id, x.id, "inside"));
    await TaskStore.mutate(d => TaskStore.removeTask(d, "quick0-0"));
    const tpl = (await TaskTemplates.load()).templates[0];
    const node = TaskTemplates.toNode(tpl, "From a template");
    await TaskStore.mutate(d => TaskStore.addNode(d, node, ""));
  });
  await a.waitForTimeout(1200);
  const agree = await Promise.all([a, b].map(p => p.evaluate(() => [...document.querySelectorAll("#open > li.node > .row")].slice(0, 40).map(r => r.dataset.id).join(","))));
  const want = await sw.evaluate(async () => TaskStore.split(await TaskStore.load()).open.slice(0, 40).map(n => n.id).join(","));
  check(agree[0] === want && agree[1] === want, "after moves, removals and a template both tabs show what is saved");

  // a timer started in a tab while the background is asleep: the background wakes and sets its alarm
  const cdp = await ctx.newCDPSession(a);
  await cdp.send("ServiceWorker.enable").catch(() => {});
  await cdp.send("ServiceWorker.stopAllWorkers").catch(() => {});
  await a.waitForTimeout(800);
  const timerId = await a.evaluate(async () => { const d = await TaskStore.load(); const n = TaskStore.split(d).open.find(x => !x.timer); await TaskStore.mutate(d => TaskTimers.start(d, n.id, 600)); return n.id; });
  let alarm = null;
  for (let i = 0; i < 50 && !alarm; i++) { await a.waitForTimeout(200); alarm = await a.evaluate(id => chrome.alarms.get("task-timer:" + id), timerId); }
  check(!!alarm, "a timer started while the background was asleep gets its alarm");
  sw = await workerOf(ctx);

  // the archive and the spare copy
  const arch = await sw.evaluate(async () => { const r = await TaskStore.tidy({ days: 30, keep: 100 }); const a = await TaskStore.loadArchive(); const info = await TaskStore.loadArchiveInfo(); return { r, n: a.tasks.length, count: info.count }; });
  check(arch.n > 0 && arch.n === arch.count, "old closed tasks go to the archive in IndexedDB", JSON.stringify(arch));
  // (the background saves one when it starts; with something changed since and 0 hours to wait, another)
  const spare = await sw.evaluate(async () => { const again = await TaskStore.backupLatest(24);
    const forced = await TaskStore.backupLatest(1e-9); const c = (await chrome.storage.local.get("tasksBackupLatest")).tasksBackupLatest; return { again, n: c && c.tasks.tasks.length, forced }; });
  check(spare.n > 0 && !spare.again && spare.forced, "a spare copy is kept, saved again only after the hours set", JSON.stringify(spare));

  // ---- 4. back to the single list and in again ----
  const before = await sw.evaluate(async () => { const d = await TaskStore.load(); const all = []; const w = l => l.forEach(n => { all.push(n.id + ":" + n.title + ":" + n.done); w(n.children); }); w(d.tasks); return all.sort().join("|"); });
  const moved = await a.evaluate(async () => { const n = await TaskStore.moveToStorage(); return { n, mode: await TaskStore.mode() }; });
  check(moved.mode === "storage" && moved.n > 0, "moved back to the single list", JSON.stringify(moved));
  await a.waitForTimeout(1000);
  const inOld = await sw.evaluate(async () => { const d = await TaskStore.load(); const all = []; const w = l => l.forEach(n => { all.push(n.id + ":" + n.title + ":" + n.done); w(n.children); }); w(d.tasks); return { sig: all.sort().join("|"), mode: await TaskStore.mode() }; });
  check(inOld.mode === "storage" && inOld.sig === before, "the single list holds every task with every change");
  await b.evaluate(async id => TaskStore.mutate(d => TaskStore.setTitle(d, id, "Changed in the single list")), firstId);
  await hasTitle(a, "Changed in the single list");
  check(true, "changes still work and show in the single list");
  const back = await a.evaluate(async () => { const n = await TaskStore.moveToIndexedDB(); return { n, mode: await TaskStore.mode() }; });
  await a.waitForTimeout(1000);
  const inNew = await sw.evaluate(async () => { const d = await TaskStore.load(); return { mode: await TaskStore.mode(), title: d.tasks.length && TaskStore.find(d, d.tasks.find(n => n.title === "Changed in the single list") ? d.tasks.find(n => n.title === "Changed in the single list").id : "").node.title }; }).catch(e => ({ err: e.message }));
  check(back.mode === "indexeddb" && inNew.mode === "indexeddb" && inNew.title === "Changed in the single list", "moved into IndexedDB again with the latest change", JSON.stringify([back, inNew]));
  await hasTitle(b, "Changed in the single list");
  check(true, "the open tabs carry on after both moves");

  await ctx.close(); fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(extDir, { recursive: true, force: true });
  console.log(failed ? failed + " FAILED" : "all passed");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERR", e.stack); process.exit(1); });
