// Real-browser check of the Tasks pop-up over the page (not part of `node --test`; needs Playwright and a Chromium):
//   CHROME=/path/to/chrome node tasks/test/ui/modal.check.js [screenshot folder]
// Serves a sample web page (text, a text box, a sub-frame) on localhost with the pop-up's page script on it, the
// real tasks.html inside the pop-up, and a stand-in for chrome.* that passes messages between them. Checks, with
// real key presses:
//   - toggle mode: Ctrl+Alt (pressed together, let go) opens it, with the keyboard in the Tasks list; you can add
//     a task; Ctrl+Alt again, Esc, ✕ or a click outside close it, and the keyboard goes back to the page's box
//   - Ctrl+Alt+T, Ctrl+Alt+click, Ctrl alone, Alt alone never open it; it also works from inside a sub-frame
//   - hold mode: shows only while held (after the delay), hides on letting go; a quick Ctrl+Alt+key never shows
//     it; let go with the mouse on it and it stays until the mouse leaves
//   - a key (Ctrl+Alt+Space) instead of the modifiers alone; settings changes apply at once
//   - the page never moves or resizes, before, during or after
//   - always on top on a Salesforce-like page: over a fixed header and a modal at the highest z-index, over an
//     overlay in a transformed panel, over a page dialog that was open first, and back on top when the page opens
//     a popover or a modal dialog after it; the keyboard stays in Tasks
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { stub } = require("./stub.js");

const ext = path.resolve(__dirname, "../../..");
const shots = process.argv[2] || "";
const now = Date.now();
const N = (id, title, extra = {}, children = []) => Object.assign({
  id, title, notes: "", done: false, createdAt: new Date(now).toISOString(), doneAt: "", cancelled: false, cancelledAt: "",
  condition: false, answer: "", priority: "", note: false, collapsed: false, children, link: null, timer: null,
  autoTimer: null, askOnDone: null, template: "", history: []
}, extra);
const seed = [N("a", "Call client"), N("b", "Did the tech arrive?", { condition: true }, [N("b1", "Ask for photos")]), N("c", "Follow up on invoice")];

const SCRIPTS = `<script src="/tasks/modal-config.js"></script><script src="/tasks/modal-content.js"></script>`;
const HOST = `<!doctype html><html><head><meta charset="utf-8"><title>Work order 123</title>
<style>body{font:14px sans-serif;margin:20px} p{margin:0 0 14px} #tall{height:2200px;background:linear-gradient(#eef,#fee)} iframe{width:300px;height:90px}</style></head>
<body><h1 id="h">Work order 123</h1><p id="p">Some page text that must not move.</p>
<input id="box" value="page text" size="30"> <iframe id="sub" src="/__sub.html"></iframe><div id="tall"></div>${SCRIPTS}</body></html>`;
// Salesforce-like: a fixed header and a modal at the highest z-index, a transformed panel (its own stacking
// context) with a high z-index inside, and a page <dialog> / popover that can open before or after the pop-up.
const SF = `<!doctype html><html><head><meta charset="utf-8"><title>Case 0042</title><style>
body{font:14px sans-serif;margin:0}
#hdr{position:fixed;top:0;left:0;right:0;height:90px;background:#0176d3;color:#fff;z-index:2147483647}
#stage{transform:translateZ(0);position:relative;z-index:2147483647;margin-top:100px}
#stage .over{position:fixed;inset:0;background:rgba(0,100,0,.15);z-index:2147483647}
.slds-modal{position:fixed;top:120px;left:100px;right:100px;bottom:120px;background:#fff;border:3px solid #333;z-index:2147483647;will-change:transform}
dialog,[popover]{width:300px;height:200px}
</style></head><body><div id="hdr">Salesforce header</div><div id="stage"><div class="over"></div><input id="box" value="case note"></div>
<div class="slds-modal">A Lightning modal</div>
<dialog id="pd"><button>Page dialog</button></dialog><div id="pp" popover="manual">Page popover</div>${SCRIPTS}</body></html>`;
const SUB = `<!doctype html><html><body style="margin:4px"><input id="subbox" value="in a frame">${SCRIPTS}</body></html>`;

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const pages = { "/__host.html": HOST, "/__sub.html": SUB, "/__sf.html": SF };
  if (pages[p]) { res.writeHead(200, { "Content-Type": "text/html" }); res.end(pages[p]); return; }
  const file = path.join(ext, p);
  if (!file.startsWith(ext) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

// On top of stub.js: one storage for every frame (like chrome.storage.local), and messages between the frames the
// way Chrome passes them: tabs.sendMessage(tab, msg, { frameId: 0 }) to the page's top frame, runtime.sendMessage
// from a sub-frame through "the background" (which, for the pop-up, only passes FRAME on to the top frame).
function bridge() {
  const top = window.top;
  if (window === top) { top.__store = top.__store || {}; top.__storeListeners = []; top.__msgListeners = []; }
  const base = window.chrome;
  const ev = list => ({ addListener: f => list.push(f), removeListener() {}, hasListener: () => false });
  const copy = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  const own = [];
  const isExt = location.pathname.startsWith("/tasks/");
  const local = {
    get: async keys => {
      const mine = await base.storage.local.get(keys);                  // the seeded tasks live in each frame's stub
      const list = keys == null ? Object.keys(top.__store) : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      for (const k of list) if (k in top.__store) mine[k] = copy(top.__store[k]);
      return mine;
    },
    set: async obj => {
      const changes = {};
      for (const [k, v] of Object.entries(obj)) { changes[k] = { oldValue: top.__store[k], newValue: copy(v) }; top.__store[k] = copy(v); }
      if (isExt) await base.storage.local.set(obj);
      setTimeout(() => top.__storeListeners.forEach(f => { try { f(changes, "local"); } catch (e) { /* a frame that went away */ } }), 0);
    },
    remove: async () => {}
  };
  top.__storeListeners.push((c, a) => own.forEach(f => f(c, a)));
  const runtime = new Proxy({}, { get: (t, k) => k === "getURL" ? p => location.origin + "/" + String(p).replace(/^\//, "")
    : k === "id" ? "test" : k === "onMessage" ? { addListener: f => { if (window === top) top.__msgListeners.push(f); } }
    : k === "sendMessage" ? async msg => { if (msg && msg.type === "tasksModal:frame" && window !== top) top.__msgListeners.forEach(f => f({ type: msg.type, action: msg.action }, {})); }
    : base.runtime[k] });
  const tabs = new Proxy({}, { get: (t, k) => k === "getCurrent" ? async () => ({ id: 7, windowId: 1, url: top.location.href, title: top.document.title, active: true })
    : k === "sendMessage" ? async (id, msg) => { top.__msgListeners.forEach(f => f(msg, {})); }
    : k === "query" ? async () => [] : base.tabs[k] });
  window.chrome = new Proxy(base, { get: (t, k) => k === "storage" ? { local, sync: local, session: local, onChanged: ev(own) } : k === "runtime" ? runtime : k === "tabs" ? tabs : base[k] });
}

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"], headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); else console.log("  ok:", msg); };
  const page = await ctx.newPage();
  page.on("pageerror", e => fails.push("page error: " + e.message));
  await page.addInitScript(stub, seed);
  await page.addInitScript(bridge);
  await page.goto(base + "/__host.html");
  await page.waitForTimeout(500);
  const k = page.keyboard;

  // is the pop-up on screen? (its box is a closed shadow root: ask what is at a point)
  const shownAt = (x, y) => page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return !!e && e.parentElement === document.documentElement && e.tagName === "DIV" && !e.id; }, [x, y]);
  const shown = () => shownAt(550, 400);
  const modalFrame = () => page.frames().find(f => f.url().includes("tasks.html?view=modal"));
  const settle = (ms = 400) => page.waitForTimeout(ms);
  const layout = () => page.evaluate(() => {
    const r = id => { const b = document.getElementById(id).getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(v => Math.round(v * 10) / 10).join(","); };
    return [r("h"), r("p"), r("box"), r("sub"), r("tall"), scrollX, scrollY, document.documentElement.scrollWidth, document.documentElement.scrollHeight, document.documentElement.clientWidth].join("|");
  });
  const setModal = s => page.evaluate(s => chrome.storage.local.set({ tasksModal: s }), s);
  const tap = async (...keys) => { for (const x of keys) await k.down(x); await page.waitForTimeout(60); for (const x of keys.slice().reverse()) await k.up(x); };

  await page.mouse.move(5, 790);
  await page.evaluate(() => scrollTo(0, 300));
  await page.click("#box");
  await page.evaluate(() => { const b = document.getElementById("box"); b.setSelectionRange(4, 4); });
  const before = await layout();

  console.log("toggle mode (default):");
  ok(!(await shown()), "closed at first");
  await tap("Control", "Alt");
  await settle();
  ok(await shown(), "Ctrl+Alt pressed and let go opens it");
  const during = await layout();
  ok(during === before, "the page didn't move or resize when it opened");
  const mf = modalFrame();
  ok(!!mf, "the pop-up is the real Tasks page");
  await mf.waitForSelector("#lists .row", { timeout: 5000 });
  ok(await mf.evaluate(() => document.querySelectorAll("#lists .row").length) >= 3, "it lists the tasks");
  ok(await mf.evaluate(() => document.activeElement && document.activeElement.id === "newTitle"), "the keyboard is in the Tasks add box");
  await k.type("Typed in the pop-up");
  await k.press("Enter");
  await page.waitForTimeout(300);
  ok(await mf.evaluate(() => [...document.querySelectorAll("#lists .title")].some(t => t.textContent === "Typed in the pop-up")), "typing and Enter adds a task");
  ok(await page.evaluate(() => document.getElementById("box").value) === "page text", "nothing was typed into the page");
  if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, "1-toggle-open.png") }); }
  await mf.evaluate(() => document.activeElement.blur());
  await tap("Control", "Alt");
  await settle();
  ok(!(await shown()), "Ctrl+Alt again (keys in the pop-up) closes it");
  ok(await page.evaluate(() => document.activeElement.id === "box" && document.activeElement.selectionStart === 4), "the keyboard is back in the page's box, caret where it was");
  ok(await layout() === before, "the page didn't move after closing");

  await tap("Control", "Alt"); await settle();
  await k.press("Escape"); await settle();
  ok(!(await shown()), "Esc closes it");
  await tap("Control", "Alt"); await settle();
  await page.mouse.click(30, 760); await settle();
  ok(!(await shown()), "a click outside it closes it");
  await tap("Control", "Alt"); await settle();
  await mf.click("#closeBtn"); await settle();
  ok(!(await shown()), "✕ closes it");
  await tap("Alt", "Control"); await settle();
  ok(await shown(), "Alt first, then Ctrl, works too");
  await k.press("Escape"); await settle();

  await page.click("#box");
  await tap("Control", "Alt", "t"); await settle();
  ok(!(await shown()), "Ctrl+Alt+T doesn't open it");
  await k.down("Control"); await k.down("Alt"); await page.mouse.click(400, 600); await k.up("Alt"); await k.up("Control"); await settle();
  ok(!(await shown()), "Ctrl+Alt+click doesn't open it");
  await tap("Control"); await tap("Alt"); await settle();
  ok(!(await shown()), "Ctrl alone or Alt alone don't open it");
  await tap("Control", "Shift", "Alt"); await settle();
  ok(!(await shown()), "Ctrl+Shift+Alt doesn't open it");
  await k.down("Control"); await k.down("Alt"); await page.waitForTimeout(1300); await k.up("Alt"); await k.up("Control"); await settle();
  ok(!(await shown()), "holding Ctrl+Alt longer than the press time doesn't open it in toggle mode");

  const sub = page.frames().find(f => f.url().endsWith("/__sub.html"));
  await sub.click("#subbox");
  await tap("Control", "Alt"); await settle();
  ok(await shown(), "it opens with the keyboard in a frame of the page too");
  await k.press("Escape"); await settle();
  ok(!(await shown()), "and closes");

  console.log("hold mode:");
  await setModal({ mode: "hold" }); await settle(200);
  await page.click("#box");
  await page.mouse.move(5, 790);
  await k.down("Control"); await k.down("Alt");
  await page.waitForTimeout(120);
  ok(!(await shown()), "not shown before the hold delay");
  await page.waitForTimeout(400);
  ok(await shown(), "shown while Ctrl+Alt are held");
  ok(await layout() === before, "the page didn't move");
  ok(await page.evaluate(() => document.activeElement.id === "box"), "holding doesn't take the keyboard from the page");
  if (shots) await page.screenshot({ path: path.join(shots, "2-hold-shown.png") });
  await k.up("Alt"); await k.up("Control"); await settle();
  ok(!(await shown()), "hidden on letting go");
  let flashed = false;
  await k.down("Control"); await k.down("Alt"); await k.down("t");
  for (let i = 0; i < 8; i++) { await page.waitForTimeout(60); if (await shown()) flashed = true; }
  await k.up("t"); await k.up("Alt"); await k.up("Control");
  ok(!flashed, "a quick Ctrl+Alt+T never shows it, even held");
  await page.mouse.move(550, 400);
  await k.down("Control"); await k.down("Alt"); await page.waitForTimeout(450);
  await k.up("Alt"); await k.up("Control"); await settle();
  ok(await shown(), "let go with the mouse on it: it stays");
  await page.mouse.move(5, 790); await settle(800);
  ok(!(await shown()), "and hides when the mouse leaves");
  await page.mouse.move(550, 400);
  await k.down("Control"); await k.down("Alt"); await page.waitForTimeout(450);
  await k.up("Alt"); await k.up("Control"); await settle();
  await page.mouse.click(550, 400); await settle();
  await page.mouse.move(5, 790); await settle(800);
  ok(await shown(), "clicked in it: it stays when the mouse leaves");
  await k.press("Escape"); await settle();
  ok(!(await shown()), "Esc closes it then");

  console.log("a key, and settings:");
  await setModal({ key: "Space", width: 400, position: "left", backdrop: 0 }); await settle(200);
  await page.click("#box");
  await tap("Control", "Alt"); await settle();
  ok(!(await shown()), "with a key set, Ctrl+Alt alone does nothing");
  await tap("Control", "Alt", " "); await settle();
  const box = await (await modalFrame().frameElement()).boundingBox();
  ok(await shown() && box.x < 40 && Math.round(box.width) === 400, `Ctrl+Alt+Space opens it, at the left, 400px wide (x ${Math.round(box.x)}, width ${Math.round(box.width)})`);
  ok(await page.evaluate(() => document.getElementById("box").value) === "page text", "the Space didn't reach the page");
  if (shots) await page.screenshot({ path: path.join(shots, "3-left-400.png") });
  await page.keyboard.press("Escape"); await settle();

  console.log("the Settings dialog:");
  await setModal({}); await settle(200);
  await page.click("#box");
  await tap("Control", "Alt"); await settle();
  const f2 = modalFrame();
  await f2.click("#gearBtn");
  await f2.waitForSelector("#setDialog[open]");
  const shown2 = await f2.evaluate(() => ({
    on: document.getElementById("setModalOn").checked, ctrl: document.getElementById("setModalMod_ctrl").checked,
    alt: document.getElementById("setModalMod_alt").checked, shift: document.getElementById("setModalMod_shift").checked,
    mode: document.getElementById("setModalMode").value, width: document.getElementById("setModal_width").value,
    modes: document.getElementById("setModalMode").options.length
  }));
  ok(shown2.on && shown2.ctrl && shown2.alt && !shown2.shift && shown2.mode === "toggle" && shown2.width === "640" && shown2.modes === 2, "it shows the pop-up settings: on, Ctrl+Alt, press mode, 640px");
  await k.press("Escape"); await settle(100);
  ok(await shown(), "Esc closes the Settings dialog first, not the pop-up");
  await f2.click("#gearBtn");
  await f2.selectOption("#setModalMode", "hold");
  await f2.click("#setModalMore summary");
  await f2.fill("#setModal_height", "60");
  await f2.click("#setModalKey"); await k.press("k");
  ok(await f2.inputValue("#setModalKey") === "k", "pressing a key in the key box sets it");
  await f2.click("#setModalKey"); await k.press("Backspace");
  ok(await f2.inputValue("#setModalKey") === "", "Backspace clears it");
  if (shots) await f2.locator("#setDialog").screenshot({ path: path.join(shots, "4-settings.png") });
  await f2.click("#setSave"); await settle(300);
  const saved = await page.evaluate(() => chrome.storage.local.get("tasksModal").then(r => r.tasksModal));
  ok(saved && saved.mode === "hold" && saved.height === 60 && saved.key === "" && saved.mods.ctrl && saved.mods.alt, "Save keeps them: hold mode, 60% high");
  await f2.click("#gearBtn");
  await f2.evaluate(() => { document.getElementById("setModalMore").open = true; });
  await f2.fill("#setModal_width", "5");
  page.once("dialog", d => d.dismiss());
  await f2.click("#setSave"); await settle(300);
  ok(await f2.evaluate(() => document.getElementById("setDialog").open), "a width out of range isn't saved (it says why)");
  await f2.click("#setCancel");
  await page.keyboard.press("Escape"); await settle();

  await setModal({ on: false }); await settle(200);
  await page.click("#box");
  await tap("Control", "Alt"); await settle();
  ok(!(await shown()), "turned off: nothing");
  ok(await layout() === before, "the page is where it was at the end");

  console.log("always on top (a Salesforce-like page):");
  await setModal({}); await settle(200);
  await page.goto(base + "/__sf.html");
  await page.waitForTimeout(400);
  await page.click("#box", { force: true }).catch(() => page.focus("#box"));
  await page.focus("#box");
  const sfRect = () => page.evaluate(() => [...document.querySelectorAll("#hdr,#stage,#box,.slds-modal")].map(e => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].join(","); }).join("|") + "|" + scrollY + "|" + document.documentElement.clientWidth);
  const sfBefore = await sfRect();
  await tap("Control", "Alt"); await settle();
  for (const [x, y, what] of [[550, 45, "the header at the highest z-index"], [550, 400, "the Lightning modal at the highest z-index"], [50, 400, "an overlay inside a transformed panel"]]) {
    ok(await shownAt(x, y), `on top of ${what}`);
  }
  const sfFrame = modalFrame();
  ok(await sfFrame.evaluate(() => document.activeElement && document.activeElement.id === "newTitle"), "the keyboard is in Tasks");
  await k.type("over salesforce");
  ok(await sfFrame.evaluate(() => document.getElementById("newTitle").value) === "over salesforce", "typing goes into Tasks");
  if (shots) await page.screenshot({ path: path.join(shots, "5-over-salesforce.png") });
  ok(await sfRect() === sfBefore, "the page didn't move");
  await page.evaluate(() => document.getElementById("pp").showPopover());
  await settle(200);
  ok(await shownAt(550, 400), "the page opens a popover afterwards: the pop-up moves back on top");
  await page.evaluate(() => document.getElementById("pd").showModal());
  await settle(200);
  ok(await shownAt(550, 400), "the page opens a modal dialog afterwards: the pop-up moves back on top");
  ok(await sfFrame.evaluate(() => document.hasFocus()), "and keeps the keyboard");
  await k.press("Escape"); await settle();
  ok(!(await shownAt(550, 45)), "Esc closes it");
  ok(await page.evaluate(() => document.getElementById("pd").open), "the page's own dialog is still open");
  await page.evaluate(() => { document.getElementById("pd").close(); document.getElementById("pp").hidePopover(); });
  await page.evaluate(() => document.getElementById("pd").showModal());
  await tap("Control", "Alt"); await settle();
  ok(await shownAt(550, 400), "opened while the page has a modal dialog open: it's on top of it");
  ok(await modalFrame().evaluate(() => document.activeElement && document.activeElement.id === "newTitle"), "and the keyboard is in Tasks, not stuck behind the page's dialog");
  await page.mouse.click(20, 780); await settle();
  ok(!(await shownAt(550, 45)), "a click outside closes it");
  await page.evaluate(() => document.getElementById("pd").close());
  await setModal({ mode: "hold" }); await settle(200);
  await page.focus("#box");
  await page.mouse.move(5, 790);
  await k.down("Control"); await k.down("Alt"); await page.waitForTimeout(450);
  ok(await shownAt(550, 400) && await shownAt(550, 45), "hold mode: on top too");
  ok(await page.evaluate(() => document.activeElement.id === "box"), "hold mode: the keyboard stays on the page");
  await k.up("Alt"); await k.up("Control"); await settle();
  ok(!(await shownAt(550, 45)), "hold mode: hidden on letting go");
  ok(await sfRect() === sfBefore, "the page is where it was at the end");

  await browser.close(); server.close();
  if (fails.length) { console.log("\nFAILED:\n - " + fails.join("\n - ")); process.exit(1); }
  console.log("\nOK: all pop-up checks passed");
})().catch(e => { console.error(e); process.exit(1); });
