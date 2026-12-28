// Real-browser check of "Keep it open across pages and tabs" for the Tasks pop-up (not part of `node --test`;
// needs Playwright and a Chromium):   CHROME=/path/to/chrome node tasks/test/ui/modal-sync.check.js
// Several tabs of a sample page on localhost, each with the pop-up's page script and the real tasks.html in it,
// sharing one chrome.storage.local (kept here in Node, with change events sent to every tab, like Chrome). Checks:
//   - open it in one tab: the other tabs show it too (without taking their keyboard), and so do a page you go
//     to and a new tab; closing it in any tab closes it everywhere
//   - a tab in the background draws nothing (no Tasks frame is even made) until you go to it
//   - with "give it the keyboard" on, a page you go to opens it with the keyboard in Tasks
//   - with the setting off (the default), tabs stay separate as before
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { stub } = require("./stub.js");

const ext = path.resolve(__dirname, "../../..");
const now = Date.now();
const N = (id, title) => ({ id, title, notes: "", done: false, createdAt: new Date(now).toISOString(), doneAt: "", cancelled: false, cancelledAt: "",
  condition: false, answer: "", priority: "", note: false, collapsed: false, children: [], link: null, timer: null, autoTimer: null, askOnDone: null, template: "", history: [] });
const seed = [N("a", "Call client"), N("b", "Follow up on invoice")];

const SCRIPTS = `<script src="/tasks/modal-config.js"></script><script src="/tasks/modal-content.js"></script>`;
const HOST = `<!doctype html><html><head><meta charset="utf-8"><title>Page</title></head>
<body style="font:14px sans-serif;margin:20px"><h1>A work page</h1><input id="box" value="page text"><div style="height:1500px"></div>${SCRIPTS}</body></html>`;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p.startsWith("/__page")) { res.writeHead(200, { "Content-Type": "text/html" }); res.end(HOST); return; }
  const file = path.join(ext, p);
  if (!file.startsWith(ext) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

// On top of stub.js: chrome.storage.local is the one in Node (window.__extStore binding); its changes come back
// through window.__extChanged in every frame of every tab. Messages from the Tasks frame go to its own tab's top frame.
function bridge() {
  const top = window.top;
  if (window === top) top.__msgListeners = [];
  const base = window.chrome;
  const own = [];
  window.__extChanged = changes => own.forEach(f => f(changes, "local"));
  const local = {
    get: async keys => {
      const mine = await base.storage.local.get(keys);                  // the seeded tasks live in each frame's stub
      const shared = await window.__extStore("get", keys);
      return Object.assign(mine, shared);
    },
    set: async obj => { await window.__extStore("set", obj); },
    remove: async () => {}
  };
  const runtime = new Proxy({}, { get: (t, k) => k === "getURL" ? p => location.origin + "/" + String(p).replace(/^\//, "")
    : k === "id" ? "test" : k === "onMessage" ? { addListener: f => { if (window === top) top.__msgListeners.push(f); } }
    : k === "sendMessage" ? async () => {} : base.runtime[k] });
  const tabs = new Proxy({}, { get: (t, k) => k === "getCurrent" ? async () => ({ id: 7, windowId: 1, url: top.location.href, title: top.document.title, active: true })
    : k === "sendMessage" ? async (id, msg) => { top.__msgListeners.forEach(f => f(msg, {})); }
    : k === "query" ? async () => [] : base.tabs[k] });
  window.chrome = new Proxy(base, { get: (t, k) => k === "storage" ? { local, sync: local, session: local, onChanged: { addListener: f => own.push(f), removeListener() {} } }
    : k === "runtime" ? runtime : k === "tabs" ? tabs : base[k] });
}
// Makes a tab look like a background tab (or the front one again), the way switching tabs does.
const setVisible = (page, visible) => page.evaluate(v => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v ? "visible" : "hidden" });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => !v });
  document.dispatchEvent(new Event("visibilitychange"));
}, visible);

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"], headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const store = { tasksModal: { syncOpen: true } };
  await ctx.exposeBinding("__extStore", async (src, op, arg) => {
    if (op === "get") {
      const list = arg == null ? Object.keys(store) : typeof arg === "string" ? [arg] : Array.isArray(arg) ? arg : Object.keys(arg);
      const out = {};
      for (const k of list) if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
      return out;
    }
    const changes = {};
    for (const [k, v] of Object.entries(arg)) { changes[k] = { oldValue: store[k], newValue: v }; store[k] = JSON.parse(JSON.stringify(v)); }
    setTimeout(() => { for (const p of ctx.pages()) for (const f of p.frames()) f.evaluate(c => window.__extChanged && window.__extChanged(c), changes).catch(() => {}); }, 0);
  });
  await ctx.addInitScript(stub, seed);
  await ctx.addInitScript(bridge);
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); else console.log("  ok:", msg); };
  const shown = p => p.evaluate(() => { const e = document.elementFromPoint(500, 350); return !!e && e.parentElement === document.documentElement && e.tagName === "DIV" && !e.id; });
  const hasFrame = p => p.frames().some(f => f.url().includes("view=modal"));
  const keyboardOnPage = p => p.evaluate(() => document.activeElement && document.activeElement.id === "box");
  const settle = (ms = 500) => new Promise(r => setTimeout(r, ms));
  const newTab = async (q = "") => { const p = await ctx.newPage(); p.on("pageerror", e => fails.push("page error: " + e.message)); await p.goto(base + "/__page" + q); await settle(300); await p.focus("#box"); return p; };
  const tap = async p => { await p.keyboard.down("Control"); await p.keyboard.down("Alt"); await settle(60); await p.keyboard.up("Alt"); await p.keyboard.up("Control"); };

  console.log("keep it open across pages and tabs:");
  const A = await newTab("?a"), B = await newTab("?b");
  const D = await ctx.newPage();
  await D.addInitScript(() => {                   // a tab that stays in the background
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
  });
  await D.goto(base + "/__page?d"); await settle(300);
  ok(!(await shown(A)) && !(await shown(B)), "closed in every tab at first");
  await tap(A); await settle();
  ok(await shown(A), "Ctrl+Alt opens it in tab A");
  ok(await A.frames().find(f => f.url().includes("view=modal")).evaluate(() => document.activeElement.id === "newTitle"), "tab A has the keyboard in Tasks");
  ok(await shown(B), "tab B shows it too");
  ok(await keyboardOnPage(B), "tab B keeps its keyboard on the page");
  ok(!hasFrame(D), "the background tab draws nothing (no Tasks frame made)");
  await B.goto(base + "/__page?b2"); await settle();
  ok(await shown(B), "going to another page in tab B: still open there");
  const C = await newTab("?c"); await settle();
  ok(await shown(C), "a new tab shows it too");
  await setVisible(D, true); await settle();
  ok(await shown(D), "going to the background tab: it shows it then");
  await setVisible(D, false); await settle();
  ok(!(await D.evaluate(() => { const e = document.elementFromPoint(500, 350); return e && e.tagName === "DIV" && !e.id && e.parentElement === document.documentElement; })), "leaving it again: put away there");
  await C.mouse.click(500, 350); await settle(200);
  ok(await C.frames().find(f => f.url().includes("view=modal")).evaluate(() => document.hasFocus()), "a click in it gives it the keyboard there");
  await C.keyboard.press("Escape"); await settle();
  ok(!(await shown(C)) && !(await shown(A)) && !(await shown(B)), "Esc in tab C closes it in every tab");
  await setVisible(D, true); await settle();
  ok(!(await shown(D)), "and the background tab doesn't show it when you go to it");
  await tap(B); await settle();
  ok(await shown(A) && await shown(C), "open again from tab B: open everywhere");
  await tap(A); await settle();
  ok(!(await shown(A)) && !(await shown(B)) && !(await shown(C)), "Ctrl+Alt in tab A closes it everywhere");

  console.log("...and give it the keyboard on each page:");
  await A.evaluate(() => chrome.storage.local.set({ tasksModal: { syncOpen: true, syncFocus: true } })); await settle(200);
  await tap(A); await settle();
  await B.goto(base + "/__page?b3"); await settle(900);
  const bf = B.frames().find(f => f.url().includes("view=modal"));
  ok(await shown(B) && !!bf && await bf.evaluate(() => document.activeElement && document.activeElement.id === "newTitle"), "a page you go to opens it with the keyboard in Tasks");
  await B.keyboard.press("Escape"); await settle();

  console.log("setting off (the default):");
  await A.evaluate(() => chrome.storage.local.set({ tasksModal: {} })); await settle(200);
  await A.focus("#box");
  await tap(A); await settle();
  ok(await shown(A) && !(await shown(B)) && !(await shown(C)), "open in tab A only");
  await B.goto(base + "/__page?b4"); await settle();
  ok(!(await shown(B)), "another page doesn't open it");

  await browser.close(); server.close();
  if (fails.length) { console.log("\nFAILED:\n - " + fails.join("\n - ")); process.exit(1); }
  console.log("\nOK: all keep-it-open checks passed");
})().catch(e => { console.error(e); process.exit(1); });
