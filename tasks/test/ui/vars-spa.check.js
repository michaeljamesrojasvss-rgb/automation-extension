// Real-browser check that page variables never give an old record's value on a single-page app (not part of `node --test`):
//   CHROME=/path/to/chrome node tasks/test/ui/vars-spa.check.js [screenshot folder]
// A fake Salesforce-like page: opening a record changes the address without loading a page, draws the new record a moment
// later, and keeps the earlier records on the page, hidden. A clock ticks all the time (the page is never quiet).
// It checks what the background would get from vars-page.js: the value of the record you're on, or nothing - never the
// earlier record - including fast back-to-back switches. Then the Tasks page: a value goes from blue to "not confirmed"
// when its confirmation gets old, and Copy leaves {{name}} when no fresh read confirms it.
const path = require("path");
const fs = require("fs");
const http = require("http");
const { chromium } = require("playwright");
const { stub } = require("./stub.js");

const ext = path.resolve(__dirname, "../../..");
const shots = process.argv[2] || "";
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log((ok ? "ok   " : "FAIL ") + what); };
const READ = { settleMs: 400, settleMaxMs: 5000 };

const app = `<!doctype html><html><head><title>Case</title></head><body>
<header>Service app <span id="clock"></span></header>
<main id="main"></main>
<script>
  // like Lightning: every record opened stays on the page, hidden; only the current one is shown
  setInterval(() => { document.getElementById("clock").textContent = new Date().toISOString(); }, 150);
  function view(id, date) {
    const d = document.createElement("div");
    d.className = "record";
    d.innerHTML = '<h1>Case ' + id + '</h1><div class="field"><span class="label">Service Date</span><span class="value">' + date + '</span></div>';
    return d;
  }
  window.openRecord = (id, date, drawAfterMs) => {
    history.pushState({}, "", "/lightning/r/Case/" + id + "/view");      // the address changes first...
    setTimeout(() => {                                                   // ...the record is drawn a moment later
      document.querySelectorAll(".record").forEach(r => { r.style.display = "none"; });
      document.getElementById("main").append(view(id, date));
    }, drawAfterMs);
  };
  document.getElementById("main").append(view("500A", "12/22/2026 9:15 AM EST"));
</script></body></html>`;

(async () => {
  const server = http.createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(app); }).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox", "--allow-file-access-from-files"], headless: true });

  // ---------------- 1. the page side ----------------
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  page.on("pageerror", e => failures.push("page error: " + e.message));
  await page.addInitScript(() => { window.__msgs = []; window.chrome = { runtime: { sendMessage: async m => { window.__msgs.push(m); }, getManifest: () => ({ version: "test" }) } }; });
  await page.goto(base + "/lightning/r/Case/500A/view");
  await page.addScriptTag({ path: path.join(ext, "vars/vars-core.js") });
  await page.addScriptTag({ path: path.join(ext, "vars/vars-page.js") });

  // save the variable on record A, the way the right-click does
  const saved = await page.evaluate(() => {
    const el = document.querySelector(".record .value");
    const t = window.__pageVars._test;
    const c = t.chainOf(el), cap = t.captionOf(el);
    return { id: "sd", chain: c.chain, strong: c.strong, label: cap.label, labelHow: cap.how };
  });
  const spec = { ...saved, loose: true, visibleOnly: true };
  const read = (opts = READ) => page.evaluate(([s, o]) => window.__pageVars.readAll([s], o), [spec, opts]);
  const valueOf = r => r.unsettled ? "(not settled)" : r.values.sd ? r.values.sd.value : "(nothing)";

  let r = await read();
  check(valueOf(r) === "12/22/2026 9:15 AM EST", "record A reads its own value, even though a clock ticks all the time: " + valueOf(r));

  // open record B: the address changes now, the record shows 300 ms later; A stays on the page, hidden
  const t0 = Date.now();
  await page.evaluate(() => window.openRecord("500B", "01/05/2027 3:00 PM EST", 300));
  r = await read();
  check(valueOf(r) === "01/05/2027 3:00 PM EST", `right after opening record B, the read waits and gives B's value (${Date.now() - t0} ms): ` + valueOf(r));
  check(r.url.endsWith("/500B/view"), "and says it read record B's address");

  // the bug before this fix: the saved path pointed at record A's element, still on the page, hidden
  const oldWay = await page.evaluate(s => { const t = window.__pageVars._test; const el = t.resolve(s.chain, false); return el && el.textContent; }, spec);
  check(oldWay === "12/22/2026 9:15 AM EST", "(the old way would still find record A's hidden value: " + oldWay + ")");
  const hiddenRead = await page.evaluate(s => window.__pageVars.readNow([{ ...s, visibleOnly: true }]), spec);
  check(hiddenRead.sd && hiddenRead.sd.value === "01/05/2027 3:00 PM EST", "only shown elements are read: B, not hidden A");

  // fast back-to-back switches, reading during each one
  const seen = [];
  const recs = [["500C", "02/01/2027 8:00 AM EST"], ["500D", "02/02/2027 9:30 AM EST"], ["500E", "02/03/2027 10:45 AM EST"], ["500F", "02/04/2027 11:00 AM EST"]];
  for (const [id, date] of recs) {
    await page.evaluate(([i, d]) => window.openRecord(i, d, 120), [id, date]);
    await page.waitForTimeout(60);
    const got = await read();
    const at = got.url.split("/").slice(-2)[0];
    seen.push([at, valueOf(got)]);
  }
  const wrong = seen.filter(([at, v]) => v !== "(not settled)" && v !== "(nothing)" && v !== (recs.find(x => x[0] === at) || [])[1]);
  check(!wrong.length, "fast switches: every value read belongs to the record its address names: " + JSON.stringify(seen));
  r = await read();
  check(valueOf(r) === "02/04/2027 11:00 AM EST" && r.url.endsWith("/500F/view"), "after the last switch: record F's value: " + valueOf(r));

  // switching while a read is waiting for the page to settle: the read must not give the earlier record
  const pending = read();
  await page.waitForTimeout(100);
  await page.evaluate(() => window.openRecord("500G", "03/03/2027 1:00 PM EST", 200));
  r = await pending;
  const pendingOk = r.unsettled || (r.url.endsWith("/500G/view") && valueOf(r) === "03/03/2027 1:00 PM EST");
  check(pendingOk, "a switch in the middle of a read: nothing, or record G's own value: " + (r.unsettled ? "not settled" : r.url + " " + valueOf(r)));

  // the page tells the background when the record changes
  await read({ ...READ, watch: true });
  await page.evaluate(() => { window.__msgs.length = 0; });
  await page.evaluate(() => window.openRecord("500H", "04/04/2027 2:00 PM EST", 150));
  await page.waitForTimeout(100);
  const first = await page.evaluate(() => window.__msgs.slice());
  check(first.some(m => m.type === "pagevars-changed" && m.urlChanged), "a new address is reported at once (so Tasks stops showing the old value): " + JSON.stringify(first));
  // same address, the value changes in place (e.g. someone edits the field)
  await page.waitForTimeout(800);
  await read({ ...READ, watch: true });
  await page.evaluate(() => { window.__msgs.length = 0; [...document.querySelectorAll(".record")].pop().querySelector(".value").textContent = "04/05/2027 2:00 PM EST"; });
  await page.waitForTimeout(READ.settleMs + 900);
  const second = await page.evaluate(() => window.__msgs.slice());
  check(second.some(m => m.type === "pagevars-changed" && !m.urlChanged), "a value changed on the page is reported too: " + JSON.stringify(second));
  if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, "1-spa-page.png") }); }
  await page.close();

  // ---------------- 2. Tasks: blue only while confirmed; Copy needs a fresh read ----------------
  const now = Date.now();
  const N = (id, title) => ({ id, title, notes: "", done: false, createdAt: new Date(now).toISOString(), doneAt: "", cancelled: false, cancelledAt: "",
    condition: false, answer: "", priority: "", note: false, collapsed: false, children: [], link: null, timer: null, autoTimer: null, askOnDone: null, template: "", history: [] });
  const pv = { vars: [{ id: "sd", name: "Service", host: "127.0.0.1", path: "/lightning/r/Case/500A/view", url: base + "/x", chain: ["#x"], value: "01/05/2027 3:00 PM EST", part: "words 2-3", live: true, seenAt: new Date(now).toISOString() }],
    read: { liveForSec: 3 } };
  const tp = await browser.newPage({ viewport: { width: 520, height: 700 } });
  tp.on("pageerror", e => failures.push("tasks page error: " + e.message));
  await tp.addInitScript(stub, { tasks: [N("a", "Visit at {{Service}}")], extra: { pageVars: pv } });
  // a background that answers "read" by confirming the value (or not)
  await tp.addInitScript(() => {
    window.__confirm = c => chrome.storage.session.set({ pageVarsConfirm: c });
    window.__copied = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async t => { window.__copied.push(t); } } });
    window.__answer = "none";
    chrome.runtime.sendMessage = async m => {
      if (m.type === "pagevars-refresh" && window.__answer === "confirm") await window.__confirm({ at: Date.now(), ids: { sd: "01/05/2027 3:00 PM EST" } });
      return { ok: true };
    };
  });
  await tp.goto("file://" + path.join(ext, "tasks/tasks.html?view=tab"));
  await tp.waitForSelector('#lists .row[data-id="a"]');
  const chip = () => tp.$eval('.row[data-id="a"] .title .pv', c => c.className.replace("pv ", "") + "=" + c.textContent);
  check(await chip() === "unconfirmed={{Service}}", "with nothing confirmed, the value isn't shown at all: " + await chip());
  await tp.evaluate(() => window.__confirm({ at: Date.now(), ids: { sd: "01/05/2027 3:00 PM EST" } }));
  await tp.waitForTimeout(100);
  check(await chip() === "live=3:00 PM", "confirmed just now: blue, with the saved part: " + await chip());
  if (shots) await tp.screenshot({ path: path.join(shots, "2-confirmed.png") });
  await tp.waitForTimeout(3300);
  check(await chip() === "unconfirmed={{Service}}", "3 s later (Current for = 3 s) it isn't shown as current any more: " + await chip());
  if (shots) await tp.screenshot({ path: path.join(shots, "3-expired.png") });
  // the page changed: the background clears what was confirmed
  await tp.evaluate(() => window.__confirm({ at: Date.now(), ids: { sd: "01/05/2027 3:00 PM EST" } }));
  await tp.waitForTimeout(100);
  await tp.evaluate(() => window.__confirm({ at: 0, ids: {}, reason: "address changed" }));
  await tp.waitForTimeout(100);
  check(await chip() === "unconfirmed={{Service}}", "a new address clears it at once: " + await chip());
  // Copy: no fresh read confirms it -> left as written
  await tp.click('.row[data-id="a"]', { button: "right" });
  await tp.click('#menu button:has-text("Copy")');
  await tp.waitForFunction(() => window.__copied.length > 0, null, { timeout: 8000 });
  let copied = await tp.evaluate(() => window.__copied.pop());
  const toast = await tp.$eval("#undo span", s => s.textContent);
  check(copied === "Visit at {{Service}}" && /couldn't be confirmed/.test(toast), "Copy with no fresh read leaves {{Service}} and says why: " + JSON.stringify(copied) + " / " + toast);
  // an old confirmation from before the click doesn't count either
  await tp.evaluate(() => window.__confirm({ at: Date.now(), ids: { sd: "01/05/2027 3:00 PM EST" } }));
  await tp.waitForTimeout(50);
  await tp.click('.row[data-id="a"]', { button: "right" });
  await tp.click('#menu button:has-text("Copy")');
  await tp.waitForFunction(() => window.__copied.length > 0, null, { timeout: 8000 });
  copied = await tp.evaluate(() => window.__copied.pop());
  check(copied === "Visit at {{Service}}", "a confirmation from before the click doesn't count for Copy: " + JSON.stringify(copied));
  // a fresh read after the click confirms it -> filled in
  await tp.evaluate(() => { window.__answer = "confirm"; });
  await tp.click('.row[data-id="a"]', { button: "right" });
  await tp.click('#menu button:has-text("Copy")');
  await tp.waitForFunction(() => window.__copied.length > 0, null, { timeout: 8000 });
  copied = await tp.evaluate(() => window.__copied.pop());
  check(copied === "Visit at 3:00 PM", "with a fresh read after the click, Copy fills it in: " + JSON.stringify(copied));
  // the settings for reading are in the {{ }} manager
  await tp.click("#varBtn");
  await tp.click('#varDialog summary:has-text("Reading the page")');
  const live = await tp.inputValue("#read_liveForSec");
  check(live === "3" && await tp.inputValue("#readSource") === "working" && await tp.isChecked("#readVisible") && !(await tp.isChecked("#readShowOld")),
    "the reading settings show in {{ }} (current for 3 s, working tab only, shown only, no old values)");
  if (shots) await tp.screenshot({ path: path.join(shots, "4-reading-settings.png"), fullPage: true });

  await browser.close();
  server.close();
  console.log(failures.length ? `\n${failures.length} FAILED` : "\nall passed");
  process.exit(failures.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
