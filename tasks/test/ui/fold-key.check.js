// Real Chrome with the extension itself loaded (not part of `node --test`): the fold shortcut in Tasks (Ctrl+Space at
// first, like Workflowy), which shows or hides the sub-tasks of the selected task.
//   CHROME=/path/to/chrome-for-testing node tasks/test/ui/fold-key.check.js [scale] [screenshot folder]
// Fills storage with the big sample list from perf.check.js (scale 0.25 = about 13,000 tasks) plus a few known tasks,
// then in a full tab, with real key presses: Ctrl+Space folds and unfolds a selected task (saved), times each, checks
// that it types no space, doesn't mark the task done, keeps the keyboard on the task and moves nothing above it; does
// nothing on a task without sub-tasks; saves a name being edited first; only changes the view during a search;
// Space (done), Shift+Space (N/A), Tab and Shift+Tab still do what they did; the hover buttons; the shortcut box in Settings; another key in
// Settings. Then the same shortcut in the pop-up over a stand-in Salesforce page. Exits with an error when a check fails.
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright");
const { makeTasks } = require(path.join(__dirname, "perf.check.js"));

const EXT = path.resolve(path.join(__dirname, "../../.."));
const scale = parseFloat(process.argv[2] || "0.25");
const shots = process.argv[3] || "";
const LIMITS = { foldMs: 200 };                  // from the key until the change is painted (shown first, saved after)
const src = fs.readFileSync(path.join(__dirname, "content-perf.check.js"), "utf8");
const SF = eval(src.match(/const SALESFORCE = (`[\s\S]*?`);/)[1]);

let failed = 0;
const check = (ok, what, extra = "") => { console.log((ok ? "ok   " : "FAIL ") + what + (extra ? "  " + extra : "")); if (!ok) failed++; };

(async () => {
  const seed = makeTasks(scale);
  const now = new Date().toISOString();
  const N = (id, title, children = [], extra = {}) => Object.assign({ id, title, notes: "", done: false, createdAt: now, doneAt: "", cancelled: false, cancelledAt: "",
    condition: false, answer: "", priority: "", note: false, collapsed: false, children, link: null, timer: null, autoTimer: null, askOnDone: null, template: "", history: [] }, extra);
  seed.tasks.unshift(
    N("k1", "Zebra project", [N("k1a", "Phase one", [N("k1a1", "Order the quokka parts"), N("k1a2", "Pay the bill")])], { collapsed: true }),
    N("k2", "Quokka visit", [N("k2a", "Bring water"), N("k2b", "Bring hat")]),
    N("k3", "Lonely task"),
    N("k4", "Tab target")
  );
  // timers in the sample end later than the test runs: an alert saving the list at the same moment as a fold is
  // another matter (any two saves at once, from Tasks and from the background, can still undo one of them)
  const later = l => { for (const n of l) { if (n.timer && n.timer.dueAt) n.timer.dueAt = new Date(Date.now() + 864e5).toISOString(); later(n.children); } }; later(seed.tasks);
  let total = 0; const count = l => { for (const n of l) { total++; count(n.children); } }; count(seed.tasks);
  console.log("tasks:", total);

  const dir = "/tmp/foldkey-" + Date.now();
  const ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROME, headless: true, viewport: { width: 1000, height: 900 },
    args: ["--no-sandbox", "--headless=new", "--disable-extensions-except=" + EXT, "--load-extension=" + EXT] });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
  const id = sw.url().split("/")[2];
  await new Promise(r => setTimeout(r, 1500));
  await sw.evaluate(async s => { await chrome.storage.local.set({ tasks: { schemaVersion: 1, tasks: s.tasks }, pageVars: s.extra.pageVars, tasksEdge: { on: false } }); }, seed);
  await new Promise(r => setTimeout(r, 2000));
  const shot = async (p, name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await p.screenshot({ path: path.join(shots, name + ".png") }); } };
  const stored = id => sw.evaluate(async id => {
    const find = (l, id) => { for (const n of l) { if (n.id === id) return n; const f = find(n.children, id); if (f) return f; } return null; };
    const n = find((await chrome.storage.local.get("tasks")).tasks.tasks, id);
    return n && { title: n.title, collapsed: n.collapsed, done: n.done, cancelled: n.cancelled, parent: null };
  }, id);
  const setSettings = more => sw.evaluate(async m => { const s = (await chrome.storage.local.get("taskSettings")).taskSettings || {}; await chrome.storage.local.set({ taskSettings: Object.assign(s, m) }); }, more);

  const pg = await ctx.newPage();
  await pg.goto(`chrome-extension://${id}/tasks/tasks.html?view=tab`);
  await pg.waitForSelector("#open:not(.snap) .row");
  await pg.waitForTimeout(2500);                 // the list finishes growing
  await pg.evaluate(() => {
    window.__long = [];
    new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long.push(e.duration); }).observe({ type: "longtask", buffered: false });
  });
  const vis = (p, ids) => p.evaluate(ids => Object.fromEntries(ids.map(id => { const r = document.querySelector(`.row[data-id="${id}"]`); return [id, !!(r && r.offsetParent)]; })), ids);
  const where = (p, ids) => p.evaluate(ids => Object.fromEntries(ids.map(id => { const b = document.querySelector(`.row[data-id="${id}"]`).getBoundingClientRect(); return [id, [Math.round(b.top), Math.round(b.height)]]; })), ids);
  const focused = p => p.evaluate(() => { const r = document.activeElement && document.activeElement.closest && document.activeElement.closest(".row"); return r ? r.dataset.id : document.activeElement && (document.activeElement.id || document.activeElement.tagName); });
  const selectRow = async (p, id) => { await p.evaluate(id => { const r = document.querySelector(`.row[data-id="${id}"]`); r.focus(); r.scrollIntoView({ block: "nearest" }); }, id); };
  // waits until the saved list has caught up with what is shown (a fold shows first and is saved after)
  const settled = async (ids, p = pg) => {
    for (let i = 0; i < 80; i++) {
      const shownOpen = await p.evaluate(ids => ids.map(id => { const r = document.querySelector(`.row[data-id="${id}"] .tog`); return r ? r.textContent : ""; }), ids);
      const saved = await Promise.all(ids.map(stored));
      if (saved.every((s, i) => s && (shownOpen[i] === "" || (shownOpen[i] === "▸") === s.collapsed))) return;
      await new Promise(r => setTimeout(r, 100));
    }
  };
  // waits until the saved list says this task is folded (true) or not (false)
  const waitSaved = async (id, folded) => { for (let i = 0; i < 80; i++) { const s = await stored(id); if (s && s.collapsed === folded) return s; await new Promise(r => setTimeout(r, 100)); } return stored(id); };
  // presses the key for real and measures until a sub-task (watch) shows or hides on a painted frame
  const pressTimed = async (p, key, watch, ids) => {
    await p.evaluate(watch => {
      const shown = () => !!document.querySelector(`.row[data-id="${watch}"]`)?.offsetParent;
      const was = shown();
      window.__t = { start: performance.now(), end: -1 };
      const f = () => { if (shown() !== was) return requestAnimationFrame(() => { window.__t.end = performance.now(); }); if (performance.now() - window.__t.start < 5000) requestAnimationFrame(f); };
      requestAnimationFrame(f);
    }, watch);
    await p.keyboard.press(key);
    for (let i = 0; i < 50; i++) { const t = await p.evaluate(() => window.__t.end); if (t >= 0) break; await p.waitForTimeout(100); }
    const t = await p.evaluate(() => window.__t.end < 0 ? -1 : Math.round(window.__t.end - window.__t.start));
    await settled(ids, p);
    return t;
  };

  // 1. Ctrl+Space folds an open task, and again unfolds it
  const before = await where(pg, ["k1", "k2"]);
  await selectRow(pg, "k2");
  const t1 = await pressTimed(pg, "Control+Space", "k2a", ["k2"]);
  let v = await vis(pg, ["k2a", "k2b"]), s = await stored("k2");
  check(!v.k2a && !v.k2b && s.collapsed === true, "Ctrl+Space hides the sub-tasks of the selected task, and it's saved", JSON.stringify({ v, s }));
  check(s.title === "Quokka visit" && !s.done && !s.cancelled, "it types no space and doesn't mark the task done", JSON.stringify(s));
  check(await focused(pg) === "k2", "the keyboard stays on the task");
  const mid = await where(pg, ["k1", "k2"]);
  check(JSON.stringify(mid) === JSON.stringify(before), "nothing above it moves, and its own row keeps its size", JSON.stringify([before, mid]));
  await shot(pg, "1-folded");
  const t2 = await pressTimed(pg, "Control+Space", "k2a", ["k2"]);
  v = await vis(pg, ["k2a", "k2b"]); s = await stored("k2");
  check(v.k2a && v.k2b && s.collapsed === false, "Ctrl+Space again shows them again", JSON.stringify({ v, s }));
  await shot(pg, "2-unfolded");
  // a folded task with a deeper level
  await selectRow(pg, "k1");
  const t3 = await pressTimed(pg, "Control+Space", "k1a", ["k1"]);
  v = await vis(pg, ["k1a"]); s = await stored("k1");
  check(v.k1a && s.collapsed === false, "it opens a folded task too", JSON.stringify({ v, s }));
  const t4 = await pressTimed(pg, "Control+Space", "k1a", ["k1"]);
  console.log("fold/unfold, key to painted (ms):", t1, t2, t3, t4, "(the first fold after opening warms up and is only shown)");
  check(t1 >= 0 && [t2, t3, t4].every(t => t >= 0 && t <= LIMITS.foldMs), `each fold paints within ${LIMITS.foldMs} ms with ${total} tasks`, [t1, t2, t3, t4].join(" "));
  // ▸ and ← / → fold the same way (shown first, saved after)
  await selectRow(pg, "k2");
  const tA = await pressTimed(pg, "ArrowLeft", "k2a", ["k2"]);
  const tB = await pressTimed(pg, "ArrowRight", "k2a", ["k2"]);
  await pg.evaluate(() => { window.__clk = () => document.querySelector('.row[data-id="k2"] .tog').click(); });
  // ▸: the same timing, started by a click instead of a key
  const clickTimed = async () => {
    await pg.evaluate(() => {
      const shown = () => !!document.querySelector('.row[data-id="k2a"]')?.offsetParent;
      const was = shown();
      window.__t = { start: performance.now(), end: -1 };
      const f = () => { if (shown() !== was) return requestAnimationFrame(() => { window.__t.end = performance.now(); }); if (performance.now() - window.__t.start < 5000) requestAnimationFrame(f); };
      requestAnimationFrame(f);
      window.__clk();
    });
    for (let i = 0; i < 50; i++) { const t = await pg.evaluate(() => window.__t.end); if (t >= 0) break; await pg.waitForTimeout(100); }
    const t = await pg.evaluate(() => window.__t.end < 0 ? -1 : Math.round(window.__t.end - window.__t.start));
    await settled(["k2"]);
    return t;
  };
  const tC = await clickTimed(), tD = await clickTimed();
  console.log("← → ▸ ▸ (ms):", tA, tB, tC, tD);
  check([tA, tB, tC, tD].every(t => t >= 0 && t <= LIMITS.foldMs) && (await waitSaved("k2", false)).collapsed === false, `← → and ▸ fold within ${LIMITS.foldMs} ms too`, [tA, tB, tC, tD].join(" ") + " " + JSON.stringify(await stored("k2")));
  // quick presses one after another: every one shows, and the last one is what's saved
  await selectRow(pg, "k2");
  for (let i = 0; i < 5; i++) await pg.keyboard.press("Control+Space");
  await pg.waitForTimeout(2000);
  const quickShown = (await vis(pg, ["k2a"])).k2a;
  await settled(["k2"]);
  await pg.waitForTimeout(3000);
  const quickSaved = (await stored("k2")).collapsed;
  check(quickShown === false && quickSaved === true, "5 quick presses: shown folded at once and saved folded", JSON.stringify({ quickShown, quickSaved }));
  await pg.keyboard.press("Control+Space");
  await settled(["k2"]);
  const longest = await pg.evaluate(() => Math.round(Math.max(0, ...window.__long)));
  console.log("longest busy moment (saving and reading the whole list, as any change does):", longest, "ms");

  // 2. a task without sub-tasks: nothing happens (no space, not done)
  await selectRow(pg, "k3");
  await pg.keyboard.press("Control+Space");
  await pg.waitForTimeout(2000);
  s = await stored("k3");
  check(s.title === "Lonely task" && !s.done && !s.collapsed, "on a task without sub-tasks it does nothing (doesn't mark it done)", JSON.stringify(s));

  // 3. while the name is being edited: the edit is saved, then it folds; no space typed
  await selectRow(pg, "k2");
  await pg.keyboard.press("F2");
  await pg.keyboard.press("End");
  await pg.keyboard.type(" today");
  await pg.keyboard.press("Control+Space");
  await pg.waitForTimeout(500);
  s = await waitSaved("k2", true); v = await vis(pg, ["k2a"]);
  check(s.title === "Quokka visit today" && s.collapsed === true && !v.k2a, "while renaming: the new name is saved (no space added) and it folds", JSON.stringify({ s, v }));
  check(await focused(pg) === "k2", "the keyboard is back on the task after the rename");
  await pg.keyboard.press("Control+Space");
  await pg.waitForTimeout(2000);

  // 4. during a search it only changes what the search shows, as ▸ does
  await pg.click("#search");
  await pg.fill("#search", "quokka");
  await pg.keyboard.press("Enter");
  await pg.waitForTimeout(2000);
  const sv1 = await vis(pg, ["k2", "k2a"]);
  await selectRow(pg, "k2");
  await pg.keyboard.press("Control+Space");
  await pg.waitForTimeout(2000);
  const sv2 = await vis(pg, ["k2", "k2a", "k2b"]);
  s = await stored("k2");
  check(sv1.k2 && !sv1.k2a && sv2.k2a && sv2.k2b && s.collapsed === false, "in a search: shows the rest of a match's sub-tasks, saved folding unchanged", JSON.stringify({ sv1, sv2, s }));
  await pg.keyboard.press("Control+Space");
  await pg.waitForTimeout(2000);
  const sv3 = await vis(pg, ["k2a"]);
  check(!sv3.k2a && (await stored("k2")).collapsed === false, "in a search: hides them again, saved folding unchanged");
  await pg.focus("#search");
  await pg.keyboard.press("Control+Space");
  await pg.waitForTimeout(200);
  check(await pg.evaluate(() => document.getElementById("search").value) === "quokka", "in the search box it types nothing");
  await pg.keyboard.press("Escape");
  await pg.waitForTimeout(2000);

  // 5. the other keys still work: Space marks done, Tab / Shift+Tab indent and outdent
  await selectRow(pg, "k3");
  await pg.keyboard.press("Space");
  await pg.waitForTimeout(2000);
  check((await stored("k3")).done === true, "Space still marks a task done");
  await selectRow(pg, "k3");
  await pg.keyboard.press("Space");
  await pg.waitForTimeout(2000);
  check((await stored("k3")).done === false, "Space again marks it not done");
  await selectRow(pg, "k3");
  await pg.keyboard.press("Shift+Space");
  await pg.waitForTimeout(2000);
  let na = await stored("k3");
  check(na.cancelled === true && !na.done, "Shift+Space still marks a task N/A", JSON.stringify(na));
  await selectRow(pg, "k3");
  await pg.keyboard.press("Shift+Space");
  await pg.waitForTimeout(2000);
  na = await stored("k3");
  check(na.cancelled === false && !na.done, "Shift+Space again opens it again", JSON.stringify(na));
  await selectRow(pg, "k4");
  await pg.keyboard.press("Tab");
  await pg.waitForTimeout(2000);
  const indented = await sw.evaluate(async () => { const t = (await chrome.storage.local.get("tasks")).tasks.tasks; const k3 = t.find(n => n.id === "k3"); return !!(k3 && k3.children.some(c => c.id === "k4")); });
  check(indented, "Tab still makes a sub-task");
  await selectRow(pg, "k3");
  await pg.keyboard.press("Control+Space");
  await pg.waitForTimeout(2000);
  check((await vis(pg, ["k4"])).k4 === false && (await stored("k3")).collapsed === true, "the new sub-task folds away with Ctrl+Space");
  await pg.keyboard.press("Control+Space");
  await pg.waitForTimeout(2000);
  await selectRow(pg, "k4");
  await pg.keyboard.press("Shift+Tab");
  await pg.waitForTimeout(2000);
  const outdented = await sw.evaluate(async () => (await chrome.storage.local.get("tasks")).tasks.tasks.some(n => n.id === "k4"));
  check(outdented, "Shift+Tab still takes it out again");

  // 6. hover buttons: hovering the task while folding doesn't move anything
  const hb = await where(pg, ["k1", "k2"]);
  await pg.hover('.row[data-id="k2"] .title');
  await selectRow(pg, "k2");
  await pg.keyboard.press("Control+Space");
  await pg.waitForTimeout(2000);
  const ha = await where(pg, ["k1", "k2"]);
  check(JSON.stringify(ha) === JSON.stringify(hb), "with the mouse on the task (hover buttons showing) nothing moves", JSON.stringify([hb, ha]));
  await pg.keyboard.press("Control+Space");
  await pg.waitForTimeout(2000);
  await pg.mouse.move(5, 5);

  // 7. Settings: the shortcut box reads Ctrl+Space; another key works, none turns it off
  await pg.evaluate(() => document.getElementById("setBtn").click());
  await pg.waitForSelector("#setDialog[open]");
  const shown = await pg.evaluate(() => document.getElementById("setFoldKey").value);
  check(shown === "Ctrl+Space", "Settings shows the shortcut", shown);
  await pg.focus("#setFoldKey");
  await pg.keyboard.press("Alt+KeyZ");
  const typed = await pg.evaluate(() => document.getElementById("setFoldKey").value);
  check(typed === "Alt+Z", "the shortcut box takes the keys pressed", typed);
  await shot(pg, "3-settings");
  await pg.click("#setSave");
  await pg.waitForTimeout(500);
  check((await sw.evaluate(async () => (await chrome.storage.local.get("taskSettings")).taskSettings.foldKey)) === "Alt+Z", "saved in Settings");
  await selectRow(pg, "k2");
  await pg.waitForTimeout(1500);                 // the saved Settings reach the list
  const fk = await waitSaved("k2", false);
  await selectRow(pg, "k2");
  await pg.keyboard.press("Alt+KeyZ");
  const nk = await waitSaved("k2", true), nv = await vis(pg, ["k2a"]);
  check(fk.collapsed === false && nk.collapsed === true && !nv.k2a, "the new key folds", JSON.stringify({ fk, nk, nv }));
  await pg.keyboard.press("Alt+KeyZ");
  await waitSaved("k2", false);
  await setSettings({ foldKey: "" });
  await pg.waitForTimeout(2000);
  await selectRow(pg, "k2");
  await pg.keyboard.press("Alt+KeyZ");
  await pg.waitForTimeout(2000);
  check((await stored("k2")).collapsed === false, "no shortcut set: nothing folds");
  // with the fold shortcut off, Ctrl+Space, Alt+Space and Ctrl+Shift+Space still never mark done or N/A
  for (const key of ["Control+Space", "Alt+Space", "Control+Shift+Space"]) {
    await selectRow(pg, "k3");
    await pg.keyboard.press(key);
    await pg.waitForTimeout(2000);
    const k3 = await stored("k3");
    check(!k3.done && !k3.cancelled && k3.title === "Lonely task", `fold shortcut off: ${key} doesn't mark done or N/A`, JSON.stringify(k3));
  }
  await setSettings({ foldKey: "Ctrl+Space" });
  await pg.waitForTimeout(2000);

  // 8. the pop-up over a page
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
    await selectRow(fr, "k2");
    await sf.keyboard.press("Control+Space");
    s = await waitSaved("k2", true);
    const pv = await vis(fr, ["k2a"]);
    check(!pv.k2a && s.collapsed === true && s.title === "Quokka visit today" && !s.done, "Ctrl+Space folds in the pop-up (no space, not done)", JSON.stringify({ pv, s }));
    await shot(sf, "4-popup-folded");
    await sf.keyboard.press("Control+Space");
    const s2 = await waitSaved("k2", false);
    check((await vis(fr, ["k2a"])).k2a && s2.collapsed === false, "and unfolds it again in the pop-up");
    const fe = await fr.frameElement();
    check(await fe.isVisible(), "the pop-up stays open");
  }

  await ctx.close();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
