// Real-browser speed check of the Tasks list with a big, years-old list (not part of `node --test`; needs Playwright and a Chromium):
//   CHROME=/path/to/chrome [TIDY=1] node tasks/test/ui/perf.check.js [scale] [screenshot folder]
// Builds a list like several years of use: open tasks with nested sub-tasks, conditions, notes, priorities, timers,
// page links and {{variables}}, thousands of closed tasks, and recurring tasks with a long timer history.
// scale 1 (default) = about 400 open and 3000 closed top-level tasks, about 50,000 tasks in all.
// TIDY=1: the list as it is once the background has tidied it with the usual Settings (closed tasks older than
// 30 days in the archive, 100 timer events kept per task); without it, the list as an older version kept it.
// Opens tasks.html as the side panel (with a stand-in for chrome.*) and prints, in milliseconds:
//   first rows  time from the page starting until the first tasks are on screen
//   ready       time until the page has finished its start-up work (no long task for 500 ms after the last one)
//   tick sub-task, tick task, collapse, expand, add task: from the click / key press to the next frame with the change
//   idle        main-thread time used by the page while you just look at it for 10 s (countdowns, clock)
// Exits with an error when an action is slower than the limits below (only with CHECK=1, so a slow machine
// can still print the numbers).
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { stub } = require("./stub.js");
const TaskStore = require("../../tasks-store.js");
const TaskTimers = require("../../timers.js");

const ext = path.resolve(__dirname, "../../..");
const scale = parseFloat(process.argv[2] || "1") || 1;
const shots = process.argv[3] || "";
const LIMITS = { first: 400, action: 120, idleMsPer10s: 300 };

// Makes the tasks (also used by other checks).
function makeTasks(scale) {
  let seed = 12345;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = a => a[Math.floor(rnd() * a.length)];
  const now = Date.now();
  let n = 0;
  const iso = t => new Date(t).toISOString();
  const words = ["Call", "Email", "Check", "Follow up on", "Update", "Ask about", "Send", "Review", "Book", "Close"];
  const things = ["the provider", "invoice 4471", "WO {{WO}}", "photos", "the client", "the quote", "Case 00{{Case}}", "the tech", "parts order", "the store manager"];
  const N = (title, extra = {}, children = []) => Object.assign({
    id: "t" + (n++).toString(36), title, notes: "", done: false, createdAt: iso(now - rnd() * 3 * 365 * 864e5), doneAt: "",
    cancelled: false, cancelledAt: "", condition: false, answer: "", priority: "", note: false, collapsed: false,
    children, link: null, timer: null, autoTimer: null, askOnDone: null, template: "", history: []
  }, extra);
  const kids = (depth, closed) => {
    const out = [];
    const count = depth > 2 ? 0 : Math.floor(rnd() * (depth ? 4 : 7));
    for (let i = 0; i < count; i++) {
      const r = rnd();
      const x = {};
      if (closed || r < 0.35) Object.assign(x, { done: true, doneAt: iso(now - rnd() * 864e5 * 900) });
      else if (r < 0.42) Object.assign(x, { cancelled: true, cancelledAt: iso(now - rnd() * 864e5 * 900) });
      if (r > 0.9) x.note = true, x.done = false, x.doneAt = "";
      if (r > 0.8 && r <= 0.9 && !x.done) x.condition = true;
      out.push(N(pick(words) + " " + pick(things), x, kids(depth + 1, closed)));
    }
    return out;
  };
  const tasks = [];
  for (let i = 0; i < 400 * scale; i++) {
    const x = { priority: rnd() < 0.2 ? pick(["high", "low"]) : "" };
    if (rnd() < 0.05) x.timer = { state: "running", startedAt: iso(now), dueAt: iso(now + rnd() * 3600e3), seconds: 3600, notifiedAt: "" };
    if (rnd() < 0.2) x.link = { app: "url", id: "https://example.my.salesforce.com/lightning/r/Case/500" + i + "/view", label: "Case " + i };
    if (rnd() < 0.15) x.collapsed = true;
    const c = kids(0, false);
    tasks.push(N(pick(words) + " " + pick(things) + (rnd() < 0.1 ? "\nsecond line of notes\tand a tab" : ""), x, c));
  }
  for (let i = 0; i < 20 * scale; i++) {                       // recurring tasks, done every 15 minutes for a long time
    const h = [];
    for (let j = 0; j < 1500; j++) h.push({ at: iso(now - j * 9e5), kind: j % 2 ? "round" : "start", what: j % 2 ? "done for this round" : "timer 15m started" });
    tasks.push(N("Check the shared inbox", { autoTimer: { seconds: 900, repeat: true }, timer: { state: "running", startedAt: iso(now), dueAt: iso(now + 600e3), seconds: 900, notifiedAt: "" }, history: h }));
  }
  for (let i = 0; i < 3000 * scale; i++) {
    const t = now - rnd() * 3 * 365 * 864e5;
    tasks.push(N(pick(words) + " " + pick(things), rnd() < 0.9 ? { done: true, doneAt: iso(t) } : { cancelled: true, cancelledAt: iso(t) }, kids(0, true)));
  }
  const vars = { schemaVersion: 1, vars: [
    { id: "v1", name: "WO", value: "88231", url: "https://www.servicechannel.com/wo/1", host: "www.servicechannel.com", title: "WO", seenAt: iso(now) },
    { id: "v2", name: "Case", value: "4512", url: "https://example.my.salesforce.com/x", host: "example.my.salesforce.com", title: "Case", seenAt: iso(now) }
  ] };
  return { tasks, extra: { pageVars: vars } };
}

const count = list => list.reduce((s, x) => s + 1 + count(x.children), 0);

if (require.main !== module) { module.exports = { makeTasks }; return; }

(async () => {
  const seed = makeTasks(scale);
  const all = { tasks: seed.tasks, size: JSON.stringify(seed.tasks).length, count: count(seed.tasks) };
  if (process.env.TIDY) {
    const s = TaskTimers.DEFAULT_SETTINGS, doc = TaskStore.normalize({ tasks: seed.tasks }), arch = TaskStore.newDoc();
    TaskStore.moveToArchive(doc, arch, TaskStore.archivable(doc, new Date(), s.archiveDays), new Date(), s.archiveDays);
    TaskStore.trimHistory(doc, s.historyKeep);
    seed.tasks = doc.tasks;
    Object.assign(seed.extra, { [TaskStore.ARCHIVE_KEY]: arch, [TaskStore.ARCHIVE_INFO_KEY]: { count: arch.tasks.length } });
    console.log(`tidied: ${arch.tasks.length} closed tasks archived (${(JSON.stringify(arch).length / 1e6).toFixed(1)} MB, read only when the archive is opened)`);
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox", "--allow-file-access-from-files"], headless: true });
  const failures = [];
  const page = await browser.newPage({ viewport: { width: 380, height: 900 } });
  page.on("pageerror", e => { failures.push("page error: " + e.message); if (process.env.DEBUG) console.log("pageerror", e.stack); });
  if (process.env.DEBUG) page.on("console", m => console.log("console", m.type(), m.text()));
  // Times kept by the page itself: when the first row shows, and every long task.
  await page.addInitScript({ content: `${stub}; (() => {
    const seed = ${JSON.stringify(seed)};
    window.__size = JSON.stringify(seed.tasks).length;
    const count = ${count}; window.__count = count(seed.tasks);
    stub(seed);
    window.__long = [];
    new PerformanceObserver(l => l.getEntries().forEach(e => window.__long.push({ at: e.startTime, ms: e.duration }))).observe({ type: "longtask", buffered: true });
    window.__first = 0;
    window.__paintFirst = 0;
    const mo = new MutationObserver(() => {
      if (!window.__first && document.querySelector("#lists .row")) {
        window.__first = performance.now();
        mo.disconnect();
        requestAnimationFrame(() => setTimeout(() => { window.__paintFirst = performance.now(); }, 0));
      }
    });
    mo.observe(document, { childList: true, subtree: true });
    window.__t0 = performance.now();   // the page's own work starts here (making the sample above is the check's, not the page's)
  })();` });

  const t0 = Date.now();
  await page.goto("file://" + path.join(ext, "tasks/tasks.html"));
  await page.waitForSelector("#lists .row", { timeout: 300000 });
  // ready: no long task for 500 ms
  let ready = 0;
  for (let i = 0; i < 200; i++) {
    await page.waitForTimeout(100);
    const last = await page.evaluate(() => { const l = window.__long.at(-1); return l ? l.at + l.ms : 0; });
    const nowp = await page.evaluate(() => performance.now());
    if (nowp - last > 500) { ready = (last || nowp) - (await page.evaluate(() => window.__t0)); break; }
  }
  const info = await page.evaluate(() => ({ first: window.__paintFirst - window.__t0, t0: window.__t0, size: window.__size, count: window.__count, rows: document.querySelectorAll("#lists .row").length, long: window.__long.slice() }));
  if (shots) await page.screenshot({ path: path.join(shots, "perf-start.png") });

  // One action: run it, then wait until check() is true and a frame has been drawn; returns the time taken.
  const action = (name, setup, check) => page.evaluate(async ({ setup, check }) => {
    const run = new Function(setup), ok = new Function(check);
    const t = performance.now();
    run();
    for (let i = 0; i < 2000 && !ok(); i++) await new Promise(r => setTimeout(r, 0));
    if (!ok()) return -1;
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    return performance.now() - t;
  }, { setup, check });

  const times = {};
  const firstOpenWithKids = await page.evaluate(() => {
    const li = [...document.querySelectorAll("#open > li.node")].find(l => l.querySelectorAll(":scope > ul.kids > li.node:not(.done):not(.na):not(.note) > .row > input[type=checkbox]").length >= 2);
    return li ? li.querySelector(":scope > .row").dataset.id : "";
  });
  if (!firstOpenWithKids) failures.push("no open task with an open sub-task in the sample");
  const sub = await page.evaluate(id => document.querySelector(`.row[data-id="${id}"]`).parentElement.querySelector(":scope > ul.kids > li.node:not(.done):not(.na):not(.note) > .row").dataset.id, firstOpenWithKids);
  const sel = id => `document.querySelector('.row[data-id="${id}"]')`;
  times["tick sub-task"] = await action("tick", `${sel(sub)}.querySelector('input[type=checkbox]').click()`, `return ${sel(sub)} && ${sel(sub)}.parentElement.classList.contains("done")`);
  times["untick sub-task"] = await action("untick", `${sel(sub)}.querySelector('input[type=checkbox]').click()`, `return ${sel(sub)} && !${sel(sub)}.parentElement.classList.contains("done")`);
  times["collapse"] = await action("collapse", `${sel(firstOpenWithKids)}.querySelector('.tog').click()`, `return ${sel(firstOpenWithKids)}.querySelector('.tog').textContent === "▸"`);
  times["expand"] = await action("expand", `${sel(firstOpenWithKids)}.querySelector('.tog').click()`, `return ${sel(firstOpenWithKids)}.querySelector('.tog').textContent === "▾"`);
  const top = await page.evaluate(() => [...document.querySelectorAll("#open > li.node:not(.note) > .row")].find(r => r.querySelector(":scope > input[type=checkbox]")).dataset.id);
  times["tick task"] = await action("tick top", `${sel(top)}.querySelector(':scope > input[type=checkbox]').click()`, `return !!document.querySelector('#done .row[data-id="${top}"]') || (document.querySelector('#done').hidden && !document.querySelector('#open .row[data-id="${top}"]'))`);
  times["untick task"] = await action("untick top", `${sel(top)}.querySelector(':scope > input[type=checkbox]').click()`, `return !!document.querySelector('#open .row[data-id="${top}"]')`);
  await page.fill("#newTitle", "A brand new task");
  times["add task"] = await action("add", `document.getElementById("addBtn").click()`, `return [...document.querySelectorAll("#open > li.node > .row > .title")].some(t => t.textContent === "A brand new task")`);
  // hovering rows: the hover buttons are placed each time
  const hoverMs = await page.evaluate(async () => {
    const rows = [...document.querySelectorAll("#open > li.node > .row")].slice(0, 30);
    const t = performance.now();
    for (const r of rows) { r.dispatchEvent(new MouseEvent("mouseenter")); await new Promise(x => requestAnimationFrame(x)); }
    return (performance.now() - t) / rows.length;
  });
  times["hover a row"] = hoverMs;
  // scrolling to the bottom and back
  times["scroll to end"] = await page.evaluate(async () => {
    const t = performance.now();
    scrollTo(0, document.documentElement.scrollHeight);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const ms = performance.now() - t;
    scrollTo(0, 0);
    return ms;
  });
  // idle: what the page does on its own (1 s countdowns, clock variables)
  const idle = await page.evaluate(async () => {
    const before = window.__long.length;
    const t = performance.now();
    let busy = 0, last = performance.now();
    const loop = () => { const x = performance.now(); if (x - last > 20) busy += x - last - 16; last = x; if (x - t < 10000) requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    await new Promise(r => setTimeout(r, 10200));
    return { long: window.__long.slice(before).reduce((s, l) => s + l.ms, 0), jank: busy };
  });

  const longStart = info.long.filter(l => l.at >= info.t0 && l.at < info.t0 + ready + 1).reduce((s, l) => s + l.ms, 0);
  const r = x => Math.round(x);
  console.log(`tasks: ${all.count} in all (${(all.size / 1e6).toFixed(1)} MB); in the list: ${info.count} (${(info.size / 1e6).toFixed(1)} MB saved), rows drawn at start: ${info.rows}`);
  console.log(`first rows on screen: ${r(info.first)} ms; start-up finished: ${r(ready)} ms (long tasks ${r(longStart)} ms)`);
  for (const [k, v] of Object.entries(times)) console.log(`${k}: ${v < 0 ? "never happened" : r(v) + " ms"}`);
  console.log(`idle 10 s: ${r(idle.long)} ms in long tasks, ${r(idle.jank)} ms of missed frames`);
  console.log(`(whole run ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  if (process.env.JSON) fs.writeFileSync(process.env.JSON, JSON.stringify({ scale, count: info.count, size: info.size, first: info.first, ready, rows: info.rows, times, idle }, null, 1));

  if (process.env.CHECK) {
    if (info.first > LIMITS.first) failures.push(`first rows took ${r(info.first)} ms (limit ${LIMITS.first})`);
    for (const [k, v] of Object.entries(times)) if (v < 0 || v > LIMITS.action) failures.push(`${k} took ${v < 0 ? "forever" : r(v) + " ms"} (limit ${LIMITS.action})`);
    if (idle.long > LIMITS.idleMsPer10s) failures.push(`idle used ${r(idle.long)} ms per 10 s (limit ${LIMITS.idleMsPer10s})`);
  }
  for (const [k, v] of Object.entries(times)) if (v < 0) failures.push(`${k}: the change never showed`);
  await browser.close();
  if (failures.length) { console.log("FAIL\n" + failures.join("\n")); process.exit(1); }
  console.log("OK");
})().catch(e => { console.error(e); process.exit(1); });
