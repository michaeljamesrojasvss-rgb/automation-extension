// Real Chrome with the extension itself loaded (not part of `node --test`): the search box in Tasks (search.js).
//   CHROME=/path/to/chrome-for-testing node tasks/test/ui/search.check.js [scale] [screenshot folder]
// Fills storage with the big sample list from perf.check.js (scale 0.25 = about 13,000 tasks) plus a few known tasks,
// then in a full tab: types a search key by key and times each redraw, checks the count against search.js run in node,
// that the tasks a match sits in show, highlights, ▸ on a match, Esc, the shortcut, a focused task, the Settings, and
// that the search box and the list never move (no layout shift). Then the same in the pop-up over a stand-in Salesforce page.
// Exits with an error when a check fails.
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright");
const { makeTasks } = require(path.join(__dirname, "perf.check.js"));
const TaskSearch = require("../../search.js");

const EXT = path.resolve(path.join(__dirname, "../../.."));
const scale = parseFloat(process.argv[2] || "0.25");
const shots = process.argv[3] || "";
const LIMITS = { keyMs: 120 };                   // a redraw after a key (the pause before searching not counted)
const src = fs.readFileSync(path.join(__dirname, "content-perf.check.js"), "utf8");
const SF = eval(src.match(/const SALESFORCE = (`[\s\S]*?`);/)[1]);

let failed = 0;
const check = (ok, what, extra = "") => { console.log((ok ? "ok   " : "FAIL ") + what + (extra ? "  " + extra : "")); if (!ok) failed++; };

(async () => {
  const seed = makeTasks(scale);
  const now = new Date().toISOString();
  const N = (id, title, children = [], extra = {}) => Object.assign({ id, title, notes: "", done: false, createdAt: now, doneAt: "", cancelled: false, cancelledAt: "",
    condition: false, answer: "", priority: "", note: false, collapsed: false, children, link: null, timer: null, autoTimer: null, askOnDone: null, template: "", history: [] }, extra);
  // known tasks at the top: a match deep inside a folded task, and a match with sub-tasks that don't match
  seed.tasks.unshift(
    N("k1", "Zebra project", [N("k1a", "Phase one", [N("k1a1", "Order the quokka parts"), N("k1a2", "Pay the bill")])], { collapsed: true }),
    N("k2", "Quokka visit", [N("k2a", "Bring water"), N("k2b", "Bring hat")])
  );
  let total = 0; const count = l => { for (const n of l) { total++; count(n.children); } }; count(seed.tasks);
  console.log("tasks:", total);

  const dir = "/tmp/search-" + Date.now();
  const ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROME, headless: true, viewport: { width: 1000, height: 900 },
    args: ["--no-sandbox", "--headless=new", "--disable-extensions-except=" + EXT, "--load-extension=" + EXT] });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
  const id = sw.url().split("/")[2];
  await new Promise(r => setTimeout(r, 1500));
  await sw.evaluate(async s => { await chrome.storage.local.set({ tasks: { schemaVersion: 1, tasks: s.tasks }, pageVars: s.extra.pageVars, tasksEdge: { on: false } }); await TaskStore.moveToIndexedDB(); }, seed);
  await new Promise(r => setTimeout(r, 2000));
  const shot = async (p, name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await p.screenshot({ path: path.join(shots, name + ".png") }); } };

  const pg = await ctx.newPage();
  await pg.goto(`chrome-extension://${id}/tasks/tasks.html?view=tab`);
  await pg.waitForSelector("#open:not(.snap) .row");
  await pg.waitForTimeout(2500);                 // the list finishes growing
  await pg.evaluate(() => {
    window.__long = [];
    new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long.push(e.duration); }).observe({ type: "longtask", buffered: false });
  });
  const boxes = () => pg.evaluate(() => {
    const r = e => { const b = document.querySelector(e).getBoundingClientRect(); return [Math.round(b.top), Math.round(b.height)]; };
    return { bar: r("#searchBar"), lists: r("#lists"), add: r("#add") };
  });
  const before = await boxes();
  const rowsBefore = await pg.evaluate(() => document.querySelectorAll("#lists .row").length);

  // 1. the shortcut puts the cursor in the box
  await pg.click("#open .row .title");
  await pg.keyboard.press("Control+f");
  check(await pg.evaluate(() => document.activeElement.id === "search"), "Ctrl+F puts the cursor in the search box");

  // 2. type key by key: time each redraw
  const times = [];
  for (const ch of "invoice 4471") {
    const t = await pg.evaluate(async ch => {
      const box = document.getElementById("search");
      const c = document.getElementById("searchCount"), was = c.textContent;
      box.value += ch;
      const t0 = performance.now();
      box.dispatchEvent(new Event("input", { bubbles: true }));
      // the redraw happens after the pause: measure from when it starts until the next frame is painted
      const start = await new Promise(res => { const mo = new MutationObserver(() => { mo.disconnect(); res(performance.now()); }); mo.observe(document.getElementById("lists"), { childList: true, subtree: true, characterData: true }); setTimeout(() => { mo.disconnect(); res(-1); }, 3000); });
      await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
      return { wait: Math.round(start - t0), draw: start < 0 ? -1 : Math.round(performance.now() - start), was, now: c.textContent };
    }, ch);
    times.push(t);
  }
  // the first key ("i") matches nearly every task, so nearly every folded task opens: allowed more (info, limit 250)
  const first = times[0].draw, worst = Math.max(...times.slice(1).map(t => t.draw));
  check(first >= 0 && first <= 250, "a one-letter search (nearly everything matches) paints within 250 ms", `${first}`);
  console.log("per key, from the key until the list changed (ms, pause included):", times.map(t => t.wait).join(" "));
  console.log("per key, from then until painted (ms):", times.map(t => t.draw).join(" "));
  check(worst >= 0 && worst <= LIMITS.keyMs, `each next key paints within ${LIMITS.keyMs} ms`, `worst ${worst}`);
  const longest = await pg.evaluate(() => Math.round(Math.max(0, ...window.__long)));
  check(longest < 250, "no long freeze while typing", `longest task ${longest} ms`);

  // 3. the count is right, and every match shows with the tasks it's in
  const settings = TaskSearch.norm();
  const want = TaskSearch.filter(seed.tasks, TaskSearch.parse("invoice 4471"), n => n.title, { keep: () => true });
  const shown = await pg.evaluate(() => ({ count: document.getElementById("searchCount").textContent, marks: document.querySelectorAll("#lists .title mark").length,
    rows: [...document.querySelectorAll("#lists .row")].filter(r => r.offsetParent).length, bad: [...document.querySelectorAll("#lists .row")].filter(r => r.offsetParent && !/invoice 4471/i.test(r.textContent) && !r.parentElement.querySelector("ul.kids .row")).length }));
  check(shown.count === `${want.count} found`, "count matches search.js", `${shown.count} / ${want.count}`);
  check(shown.marks > 0, "matches are highlighted", `${shown.marks} highlighted`);
  check(shown.bad === 0, "every row shown matches, or holds a match", `${shown.bad} rows that don't`);
  console.log("rows shown:", shown.rows, "of", rowsBefore, "before");
  await shot(pg, "1-search-results");
  const during = await boxes();
  check(JSON.stringify(during.bar) === JSON.stringify(before.bar) && during.lists[0] === before.lists[0], "the box and the list stay where they were", JSON.stringify([before, during]));

  // 4. a match deep in a folded task: its parents show; a match's other sub-tasks stay hidden until ▸
  const typeQuery = async q => { await pg.fill("#search", q); await pg.keyboard.press("Enter"); await pg.waitForTimeout(150); };
  await pg.focus("#search");
  await typeQuery("quokka");
  const deep = await pg.evaluate(() => {
    const vis = id => { const r = document.querySelector(`.row[data-id="${id}"]`); return !!(r && r.offsetParent); };
    return { k1: vis("k1"), k1a: vis("k1a"), k1a1: vis("k1a1"), k1a2: vis("k1a2"), k2: vis("k2"), k2a: vis("k2a"), count: document.getElementById("searchCount").textContent };
  });
  check(deep.k1 && deep.k1a && deep.k1a1 && !deep.k1a2, "a match inside a folded task shows with its parents, its neighbour hidden", JSON.stringify(deep));
  check(deep.k2 && !deep.k2a, "a match's own sub-tasks that don't match stay hidden (like Workflowy)");
  await pg.click('.row[data-id="k2"] .tog');
  await pg.waitForTimeout(100);
  const opened = await pg.evaluate(() => ["k2a", "k2b"].every(id => { const r = document.querySelector(`.row[data-id="${id}"]`); return !!(r && r.offsetParent); }));
  check(opened, "▸ on a match shows the rest of its sub-tasks");
  const stillFolded = await sw.evaluate(async () => (await TaskStore.load()).tasks[0].collapsed);
  check(stillFolded === true, "searching doesn't unfold the saved task");
  await shot(pg, "2-parents-and-open");

  // 5. Esc clears it and the full list comes back
  await pg.focus("#search");
  await pg.keyboard.press("Escape");
  await pg.waitForTimeout(200);
  const after = await pg.evaluate(() => ({ v: document.getElementById("search").value, rows: document.querySelectorAll("#lists .row").length, marks: document.querySelectorAll("mark").length }));
  check(after.v === "" && after.rows === rowsBefore && after.marks === 0, "Esc clears it and every row is back", JSON.stringify(after) + " before " + rowsBefore);
  const back = await boxes();
  check(JSON.stringify(back.bar) === JSON.stringify(before.bar) && back.lists[0] === before.lists[0], "nothing moved after clearing", JSON.stringify([before, back]));

  // 6. focused on a task: only its sub-tasks are searched
  await pg.evaluate(() => { location.hash = "#k1"; });
  await pg.reload();
  await pg.waitForSelector("#open:not(.snap) .row");
  await pg.waitForTimeout(500);
  await pg.focus("#search");
  await typeQuery("bill");
  const zoomed = await pg.evaluate(() => ({ count: document.getElementById("searchCount").textContent, ph: document.getElementById("search").placeholder, k1a2: !!document.querySelector('.row[data-id="k1a2"]')?.offsetParent }));
  check(zoomed.count === "1 found" && zoomed.k1a2 && /Zebra project/.test(zoomed.ph), "in a focused task it searches only that task", JSON.stringify(zoomed));
  await typeQuery("invoice");
  const none = await pg.evaluate(() => ({ count: document.getElementById("searchCount").textContent, btn: !!document.querySelector(".searchAll") }));
  check(none.count === "none here" && none.btn, "nothing found there: offers to search all tasks", JSON.stringify(none));
  await pg.click(".searchAll");
  await pg.waitForTimeout(300);
  const allNow = await pg.evaluate(() => document.getElementById("searchCount").textContent);
  check(/found/.test(allNow) && allNow !== "1 found", "Search all tasks keeps the words and looks everywhere", allNow);
  await shot(pg, "3-search-all");

  // 7. Settings: from the start of a word, and turned off
  await sw.evaluate(async () => { const s = (await chrome.storage.local.get("taskSettings")).taskSettings || {}; await chrome.storage.local.set({ taskSettings: Object.assign(s, { searchWords: "start" }) }); });
  await pg.focus("#search");
  await typeQuery("nvoice");
  check(await pg.evaluate(() => document.getElementById("searchCount").textContent) === "none here", "start-of-word setting: \"nvoice\" finds nothing");
  await sw.evaluate(async () => { const s = (await chrome.storage.local.get("taskSettings")).taskSettings || {}; await chrome.storage.local.set({ taskSettings: Object.assign(s, { searchOn: false, searchWords: "anywhere" }) }); });
  await pg.waitForTimeout(300);
  const off = await pg.evaluate(() => ({ hidden: document.getElementById("searchBar").hidden, rows: document.querySelectorAll("#lists .row").length }));
  check(off.hidden && off.rows > 100, "turned off in Settings: no box, and the full list", JSON.stringify(off));
  await pg.reload();
  const offAtStart = await pg.evaluate(() => document.getElementById("searchBar").hidden);
  check(offAtStart, "turned off: hidden from the first moment (no jump at start)");
  await sw.evaluate(async () => { const s = (await chrome.storage.local.get("taskSettings")).taskSettings || {}; await chrome.storage.local.set({ taskSettings: Object.assign(s, { searchOn: true }) }); });

  // 8. the pop-up over a page: the same box, Esc with words clears them and leaves the pop-up open
  await sw.evaluate(async () => { await chrome.storage.local.set({ tasksModal: { on: true, syncOpen: true, backdrop: 0, animMs: 0 }, tasksModalOpen: { open: true, at: Date.now() } }); });
  await ctx.route("https://example.my.salesforce.com/**", r => r.fulfill({ status: 200, contentType: "text/html", body: SF }));
  const sf = await ctx.newPage();
  await sf.goto("https://example.my.salesforce.com/lightning/r/Case/500/view");
  let fr = null;
  for (let i = 0; i < 100 && !fr; i++) { fr = sf.frames().find(f => f.url().includes("view=modal")); if (!fr) await sf.waitForTimeout(100); }
  check(!!fr, "the pop-up opened on the page");
  if (fr) {
    await fr.waitForSelector("#open:not(.snap) .row", { timeout: 15000 });
    await fr.waitForTimeout(1500);
    await fr.click("#search");
    await fr.fill("#search", "quokka");
    await sf.keyboard.press("Enter");
    await sf.waitForTimeout(300);
    const m = await fr.evaluate(() => ({ count: document.getElementById("searchCount").textContent, marks: document.querySelectorAll("mark").length }));
    check(m.count === "2 found" && m.marks >= 2, "search works in the pop-up", JSON.stringify(m));
    await shot(sf, "4-popup-search");
    await fr.focus("#search");
    await sf.keyboard.press("Escape");
    await sf.waitForTimeout(300);
    const stillOpen = sf.frames().some(f => f.url().includes("view=modal")) && await fr.evaluate(() => document.getElementById("search").value === "" && !!document.querySelector("#lists .row")).catch(() => false);
    const fe = await fr.frameElement();
    const modalShown = await fe.isVisible() && (await fe.boundingBox() || {}).width > 100;
    check(stillOpen && modalShown, "Esc with words in the box clears them and keeps the pop-up open", String(modalShown));
  }

  await ctx.close();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
