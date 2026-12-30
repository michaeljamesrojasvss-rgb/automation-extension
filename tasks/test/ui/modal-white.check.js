// Real Chrome with the extension itself loaded (not part of `node --test`): does the pop-up over the page ever show
// an empty white box while Tasks loads?
//   CHROME=/path/to/chrome-for-testing node tasks/test/ui/modal-white.check.js [extension folder]
// With "keep it open across pages" on and the pop-up open, reloads a stand-in Salesforce page five times and films
// the first 1.5 s after each reload (a picture about every 15 ms). A frame counts as "empty white" when the pop-up's
// box is on screen and nearly all of it is pure white (the Tasks list, the saved first screen or the Loading line
// all draw text there). Prints how long the box was empty white after each reload; 0 everywhere passes.
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright");
const { PNG } = require("pngjs");

const EXT = path.resolve(process.argv[2] || path.join(__dirname, "../../.."));
const src = fs.readFileSync(path.join(__dirname, "content-perf.check.js"), "utf8");
const SF = eval(src.match(/const SALESFORCE = (`[\s\S]*?`);/)[1]).replace('<div class="spin" id="spin"></div>', "");
const W = 1280, H = 800;

(async () => {
  const dir = "/tmp/mw-" + Date.now();
  const ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROME, headless: true, viewport: { width: W, height: H },
    args: ["--no-sandbox", "--headless=new", "--disable-extensions-except=" + EXT, "--load-extension=" + EXT] });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
  const now = new Date().toISOString();
  const N = (id, title) => ({ id, title, notes: "", done: false, createdAt: now, doneAt: "", cancelled: false, cancelledAt: "", condition: false, answer: "", priority: "", note: false, collapsed: false, children: [], link: null, timer: null, autoTimer: null, askOnDone: null, template: "", history: [] });
  const tasks = Array.from({ length: 30 }, (_, i) => N("t" + i, "Task number " + i + " with some words"));
  await sw.evaluate(async t => {
    await chrome.storage.local.set({ tasks: { schemaVersion: 1, tasks: t }, tasksModal: { on: true, syncOpen: true, backdrop: 0, animMs: 0 }, tasksModalOpen: { open: true, at: Date.now() }, tasksEdge: { on: false } });
    await TaskStore.moveToIndexedDB();
  }, tasks);
  await ctx.route("https://example.my.salesforce.com/**", r => r.fulfill({ status: 200, contentType: "text/html", body: SF }));
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const results = [];
  for (let i = 0; i < 6; i++) {
    const frames = [];
    cdp.removeAllListeners("Page.screencastFrame");
    cdp.on("Page.screencastFrame", f => { frames.push({ t: f.metadata.timestamp * 1000, data: f.data }); cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {}); });
    await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 });
    const t0 = Date.now();
    await page.goto("https://example.my.salesforce.com/lightning/r/Case/500/view", { waitUntil: "commit" });
    await page.waitForTimeout(1500);
    await cdp.send("Page.stopScreencast");
    // the pop-up box: 640 px wide, 80% high, in the middle (the settings' defaults)
    const bw = 640, bh = Math.round(H * 0.8), bx = Math.round((W - bw) / 2), by = Math.round((H - bh) / 2);
    let white = 0, shown = 0, prev = null;
    for (const f of frames) {
      const png = PNG.sync.read(Buffer.from(f.data, "base64"));
      let pure = 0, n = 0, page0 = 0;
      for (let y = by + 20; y < by + bh - 20; y += 7) for (let x = bx + 20; x < bx + bw - 20; x += 7) {
        const k = (y * png.width + x) * 4, r = png.data[k], g = png.data[k + 1], b = png.data[k + 2];
        n++; if (r === 255 && g === 255 && b === 255) pure++;
        if (r === 244 && g === 246 && b === 249) page0++;      // the stand-in page's grid colour (#f4f6f9): the box isn't there
      }
      const boxOn = page0 / n < 0.05;
      const emptyWhite = boxOn && pure / n > 0.995;
      if (prev) { const dt = f.t - prev.t; if (prev.boxOn) shown += dt; if (prev.emptyWhite) white += dt; }
      prev = { t: f.t, boxOn, emptyWhite };
    }
    if (i) results.push({ reload: i, frames: frames.length, emptyWhiteMs: Math.round(white), boxShownMs: Math.round(shown) });
  }
  console.log(JSON.stringify(results));
  const bad = results.filter(r => r.emptyWhiteMs > 0);
  await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
  if (bad.length) { console.log(`FAIL: the pop-up was an empty white box after ${bad.length} of ${results.length} reloads`); process.exit(1); }
  console.log("OK: never an empty white box");
})().catch(e => { console.error(e); process.exit(1); });
