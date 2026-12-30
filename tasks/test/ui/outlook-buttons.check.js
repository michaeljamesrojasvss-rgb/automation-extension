// Real-browser check of the buttons on Outlook email rows (not part of `node --test`; needs Playwright and a Chromium):
//   CHROME=/path/to/chrome node tasks/test/ui/outlook-buttons.check.js
// On the busy stand-in inbox from content-perf.check.js, with outlook-cat.js and its settings: every email row gets its
// buttons; a row Outlook swaps in gets them soon (within the Speed setting plus a frame); untagged rows get the category
// button and tagged ones the Read button; selected rows show the tracking-ID pill with the right count; a Speed
// setting change applies at once.
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { stub } = require("./stub.js");

const ext = path.resolve(__dirname, "../../..");
const src = fs.readFileSync(path.join(__dirname, "content-perf.check.js"), "utf8");
const OUTLOOK = eval(src.match(/const OUTLOOK = (`[\s\S]*?`);/)[1]).replace(/setInterval\(\(\) => \{ const rs = list\.children; const r = rs\[Math\.floor[^\n]*aria-selected[^\n]*\n/, "");
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p === "/__o.html") { res.writeHead(200, { "Content-Type": "text/html" }); res.end(OUTLOOK); return; }
  const file = path.join(ext, p);
  if (!file.startsWith(ext) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": "text/javascript" }); fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"], headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const fails = [];
  const ok = (c, what, extra = "") => { console.log((c ? "ok   " : "FAIL ") + what + (extra !== "" ? ": " + extra : "")); if (!c) fails.push(what); };
  page.on("pageerror", e => fails.push("page error: " + e.message));
  await page.addInitScript(stub, { tasks: [], extra: { outlookCat: { enabled: true, readBtn: true, active: "Done", list: ["Done"] } } });
  await page.goto(`http://127.0.0.1:${server.address().port}/__o.html`);
  await page.addScriptTag({ url: "/changes.js" });
  // the stand-in has no background to pass setting changes on (changes.js), so the page hears them straight from storage
  await page.evaluate(() => { ExtChanges.on = f => chrome.storage.onChanged.addListener(f); });
  for (const js of ["prompt.js", "md.js", "bridge/client.js", "speed-config.js", "outlook-cat.js"]) await page.addScriptTag({ url: "/" + js });
  await page.waitForTimeout(800);
  const counts = () => page.evaluate(() => {
    const rows = [...document.querySelectorAll('div[role="option"][data-convid]')];
    const tagged = r => !!r.querySelector(".fui-Tag");
    return { rows: rows.length, bars: rows.filter(r => r.querySelector(":scope > .woc-bar")).length,
      catOnUntagged: rows.filter(r => !tagged(r)).every(r => r.querySelector(".woc-cat") && !r.querySelector(".woc-read")),
      readOnTagged: rows.filter(tagged).every(r => r.querySelector(".woc-read") && !r.querySelector(".woc-cat")) };
  });
  const c = await counts();
  ok(c.bars === c.rows, "every email row has its buttons", `${c.bars}/${c.rows}`);
  ok(c.catOnUntagged, "untagged emails: the category button");
  ok(c.readOnTagged, "tagged emails: the Read button");
  // a row swapped in: buttons soon
  const ms = await page.evaluate(async () => {
    const list = document.getElementById("list"), old = list.children[5];
    const r = old.cloneNode(true); r.querySelector(".woc-bar") && r.querySelector(".woc-bar").remove();
    r.setAttribute("data-convid", "new-row");
    const t = performance.now(); old.replaceWith(r);
    while (!r.querySelector(":scope > .woc-bar") && performance.now() - t < 3000) await new Promise(x => setTimeout(x, 5));
    return performance.now() - t;
  });
  ok(ms < 150 + 200, "a row Outlook swaps in gets its buttons soon", Math.round(ms) + " ms");
  // selection -> pill
  await page.evaluate(() => { const rs = document.querySelectorAll('div[role="option"]'); rs[10].setAttribute("aria-selected", "true"); rs[11].setAttribute("aria-selected", "true"); });
  await page.waitForTimeout(400);
  const pill = await page.evaluate(() => { const p = document.getElementById("woc-pill"); return p && p.style.display !== "none" ? p.querySelector(".lab").textContent : ""; });
  ok(pill === "2 tracking IDs", "selecting 2 emails shows their tracking IDs", pill);
  await page.evaluate(() => { const rs = document.querySelectorAll('div[role="option"]'); rs[10].setAttribute("aria-selected", "false"); });
  await page.waitForTimeout(400);
  const pill2 = await page.evaluate(() => document.getElementById("woc-pill").querySelector(".lab").textContent);
  ok(pill2 === "1 tracking ID", "unselecting one updates it", pill2);
  // the Speed setting applies at once
  await page.evaluate(() => chrome.storage.local.set({ speedSettings: { outlookRefreshMs: 1000 } }));
  await page.waitForTimeout(1200);
  const batches = await page.evaluate(async () => {
    const list = document.getElementById("list"), times = [];
    new MutationObserver(ms => { if (ms.some(m => [...m.addedNodes].some(n => n.classList && n.classList.contains("woc-bar")))) times.push(performance.now()); })
      .observe(list, { childList: true, subtree: true });
    const t0 = performance.now();
    let k = 0;
    while (performance.now() - t0 < 3000) {
      const r = list.children[0].cloneNode(true); const b = r.querySelector(".woc-bar"); if (b) b.remove();
      r.setAttribute("data-convid", "s" + k); list.children[30 + (k++ % 20)].replaceWith(r);
      await new Promise(x => setTimeout(x, 50));
    }
    await new Promise(x => setTimeout(x, 1200));
    const groups = times.filter((t, i) => !i || t - times[i - 1] > 20);
    return { groups: groups.length, maxGap: Math.max(...groups.map((t, i) => i ? t - groups[i - 1] : 0)) };
  });
  ok(batches.groups >= 2 && batches.groups <= 7, "with 1000 ms in Settings, a page that keeps changing is looked at about once a second", JSON.stringify(batches));
  await browser.close(); server.close();
  if (fails.length) { console.log(`\n${fails.length} FAILED`); process.exit(1); }
  console.log("\nall passed");
})().catch(e => { console.error(e); process.exit(1); });
