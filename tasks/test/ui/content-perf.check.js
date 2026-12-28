// Real-browser cost of the extension's page scripts on busy pages (not part of `node --test`; needs Playwright and a Chromium):
//   CHROME=/path/to/chrome node tasks/test/ui/content-perf.check.js [seconds]
// Serves two stand-in pages that change all the time, like the real ones do:
//   outlook   an inbox list of 80 email rows (Outlook's markup: div[role=option][data-convid], category tags), where
//             times tick, rows get hover and selection states, and a row is recycled now and then
//   salesforce  a record page of 4,000 elements with spinners, class and style changes and text that keeps updating
// and measures, with Chrome's own counters, the main-thread time over [seconds] (default 10) of the page alone and of
// the page with the scripts the extension puts on it (manifest.json content_scripts for that site, chrome.* stubbed).
// Prints the extra time the extension adds, in ms per second of page time.
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { stub } = require("./stub.js");

const ext = path.resolve(__dirname, "../../..");
const secs = parseFloat(process.argv[2] || "10") || 10;
const manifest = JSON.parse(fs.readFileSync(path.join(ext, "manifest.json"), "utf8"));
const scriptsFor = url => manifest.content_scripts.filter(cs => cs.matches.some(m => new RegExp("^" + m.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(url))).flatMap(cs => cs.js);

const OUTLOOK = `<!doctype html><html><head><meta charset="utf-8"><title>Inbox - Outlook</title><style>
body{font:13px sans-serif;margin:0} #list{height:900px;overflow:auto} [role=option]{position:relative;height:60px;border-bottom:1px solid #ddd;padding:4px}
.hov{background:#eef} .fui-Tag{display:inline-block;border:1px solid #999;padding:0 4px;margin-right:4px}</style></head><body>
<div role="navigation"><span title="Inbox" aria-selected="true">Inbox</span></div>
<div role="main"><div id="list" role="listbox"></div></div><script>
const list = document.getElementById("list");
const row = i => { const r = document.createElement("div"); r.setAttribute("role", "option"); r.setAttribute("data-convid", "c" + i + "-" + Math.random().toString(36).slice(2, 6));
  r.setAttribute("aria-label", "Email " + i + " Tracking number 1234567" + i); r.setAttribute("aria-selected", "false");
  r.innerHTML = '<span title="sender' + i + '@x.com">Sender ' + i + '</span> <span class="subj">Work order ' + (1000 + i) + ' update</span> <span class="time">10:0' + (i % 10) + '</span>' +
    (i % 3 ? '<span class="fui-Tag" title="Color category Done">Done</span>' : ''); return r; };
for (let i = 0; i < 80; i++) list.append(row(i));
let k = 0;
setInterval(() => { const rs = list.children; const r = rs[k++ % rs.length]; r.querySelector(".time").textContent = new Date().toLocaleTimeString(); r.classList.toggle("hov"); }, 50);
setInterval(() => { const rs = list.children; const r = rs[Math.floor(Math.random() * rs.length)]; r.setAttribute("aria-selected", r.getAttribute("aria-selected") === "true" ? "false" : "true"); }, 700);
setInterval(() => { const rs = list.children; const i = Math.floor(Math.random() * rs.length); rs[i].replaceWith(row(500 + i)); }, 1500);
</script></body></html>`;
const SALESFORCE = `<!doctype html><html><head><meta charset="utf-8"><title>Case 00012345 | Salesforce</title><style>
body{font:13px sans-serif;margin:0} .c{display:inline-block;width:60px;height:18px;margin:1px;background:#f4f6f9} .on{background:#d8e6fe}
.spin{width:10px;height:10px;background:#0176d3}</style></head><body>
<div class="record"><span class="slds-form-element__label">Case Number</span> <lightning-formatted-text id="cn">00012345</lightning-formatted-text>
<span class="slds-form-element__label">Status</span> <span id="st">Open</span></div>
<div id="grid"></div><div class="spin" id="spin"></div><script>
const g = document.getElementById("grid");
for (let i = 0; i < 4000; i++) { const d = document.createElement("div"); d.className = "c"; d.textContent = "f" + i; g.append(d); }
const cells = g.children; let k = 0;
setInterval(() => { for (let j = 0; j < 40; j++) cells[(k++ * 37) % cells.length].classList.toggle("on"); }, 50);
setInterval(() => { const s = document.getElementById("spin"); s.style.transform = "rotate(" + (Date.now() % 360) + "deg)"; }, 16);
setInterval(() => { cells[Math.floor(Math.random() * cells.length)].textContent = "v" + Date.now() % 1000; }, 100);
</script></body></html>`;
const PAGES = { outlook: ["https://outlook.office.com/mail/inbox", OUTLOOK], salesforce: ["https://example.my.salesforce.com/lightning/r/Case/500/view", SALESFORCE] };

const types = { ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const hit = Object.entries(PAGES).find(([k]) => p === "/__" + k + ".html");
  if (hit) { res.writeHead(200, { "Content-Type": "text/html" }); res.end(hit[1][1]); return; }
  const file = path.join(ext, p);
  if (!file.startsWith(ext) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

async function measure(browser, port, name, withExt) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  if (withExt) await page.addInitScript(stub, { tasks: [], extra: { outlookCat: { enabled: true, readBtn: true, active: "Done", list: ["Done"] }, tasksEdge: { on: true }, tasksModal: { on: true } } });
  await page.goto(`http://127.0.0.1:${port}/__${name}.html`);
  if (withExt) for (const js of scriptsFor(PAGES[name][0])) await page.addScriptTag({ url: "/" + js });
  await page.waitForTimeout(1500);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const get = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
  const a = await get();
  await page.waitForTimeout(secs * 1000);
  const b = await get();
  const bars = await page.evaluate(() => document.querySelectorAll(".woc-bar").length);
  await page.close();
  const d = k => (b[k] - a[k]) * 1000 / secs;   // ms per second
  return { task: d("TaskDuration"), script: d("ScriptDuration"), style: d("RecalcStyleDuration"), layout: d("LayoutDuration"), errors, bars };
}

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"], headless: true });
  const out = {};
  for (const name of Object.keys(PAGES)) {
    const base = await measure(browser, port, name, false), withExt = await measure(browser, port, name, true);
    const r = x => x.toFixed(1);
    out[name] = { base, withExt, extra: withExt.task - base.task };
    console.log(`${name}: page alone ${r(base.task)} ms/s busy; with the extension ${r(withExt.task)} ms/s (script ${r(withExt.script - base.script)}, style ${r(withExt.style - base.style)}, layout ${r(withExt.layout - base.layout)}); extension adds ${r(withExt.task - base.task)} ms per second`);
    if (name === "outlook") console.log(`  email rows with the extension's buttons: ${withExt.bars}`);
    if (withExt.errors.length) console.log("  page errors:", withExt.errors.slice(0, 3).join(" | "));
  }
  if (process.env.JSON) fs.writeFileSync(process.env.JSON, JSON.stringify(out, null, 1));
  await browser.close();
  server.close();
})().catch(e => { console.error(e); process.exit(1); });
