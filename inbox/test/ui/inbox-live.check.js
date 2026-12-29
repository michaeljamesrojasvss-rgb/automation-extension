// Real Chrome with the extension loaded (not part of `node --test`): do the new-mail alerts follow the inbox right away?
//   CHROME=/path/to/chrome-for-testing NODE_PATH=/path/to/node_modules node inbox/test/ui/inbox-live.check.js [scenario...]
// Needs Playwright and a Chrome that loads unpacked extensions (Chrome for Testing, e.g. from `npm i puppeteer`).
// A stand-in Outlook inbox is served at the real Outlook address, so the extension's own content scripts run on it.
// It is busy like Outlook (row text changing many times a second) and can get mail, categorize and move emails.
// Prints how long the alert took to follow each change (ms) and FAIL lines.
const path = require("path"), fs = require("fs");
const { chromium } = require("playwright");
const EXT = path.resolve(__dirname, "../../..");
const URL0 = "https://outlook.office.com/mail/inbox";
const LIMIT = Number(process.env.LIMIT_MS || 600);    // what "right away" must stay under in this check

const OUTLOOK = `<!doctype html><html><head><meta charset="utf-8"><title>Mail - Outlook</title><style>
body{font:13px sans-serif;margin:0} #scroll{height:800px;overflow:auto} [role=option]{position:relative;height:60px;border-bottom:1px solid #ddd;padding:4px}
.fui-Tag{display:inline-block;border:1px solid #999;padding:0 4px;margin-right:4px}</style></head><body>
<div data-app-section="MessageList"><div role="heading" aria-level="2" aria-label="Inbox">Inbox</div>
<div id="scroll"><div id="list" role="listbox"></div></div></div><script>
const list = document.getElementById("list");
const mails = [];   // newest first: { id, subj, cats, unread }
let n = 0;
function draw() {   // like React: the row elements are rebuilt from the data
  const html = mails.map(m => '<div role="option" data-convid="' + m.id + '" aria-label="' + (m.unread ? "Unread " : "") + m.subj + '">' +
    '<span title="sender' + m.id + '@x.com">Sender ' + m.id + '</span> <span title="Mon 12/29/2026 9:' + String(10 + m.n).slice(-2) + ' AM">9:' + m.n + '</span> ' +
    '<span class="TtcXM">' + m.subj + '</span>' + (m.unread ? '<button title="Mark as read">o</button>' : '') +
    m.cats.map(c => '<div class="fui-Tag" title="Color category ' + c + '">' + c + '</div>').join("") + '<span class="tick"></span></div>').join("");
  list.innerHTML = html;
}
window.addMail = () => { const id = "m" + (++n); mails.unshift({ id, n, subj: "Work order " + n, cats: [], unread: true }); draw(); return id; };
window.categorize = id => { const m = mails.find(x => x.id === id); m.cats.push("Done"); draw(); };
window.categorizeInPlace = id => { const r = list.querySelector('[data-convid="' + id + '"]'); r.insertAdjacentHTML("beforeend", '<div class="fui-Tag" title="Color category Done">Done</div>'); mails.find(x => x.id === id).cats.push("Done"); };
window.move = id => { mails.splice(mails.findIndex(x => x.id === id), 1); draw(); };
for (let i = 0; i < 30; i++) { mails.push({ id: "old" + i, n: 0, subj: "Old " + i, cats: i % 2 ? ["Done"] : [], unread: false }); }
draw();
setInterval(() => { const t = list.querySelectorAll(".tick"); if (t.length) t[Math.floor(Math.random() * t.length)].textContent = Date.now() % 1000; }, 40);   // busy
</script></body></html>`;

const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const want = process.argv.slice(2);
  const run = s => !want.length || want.includes(s);
  const dir = "/tmp/inboxlive-" + Math.random().toString(36).slice(2);
  const ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROME, headless: true, viewport: { width: 1280, height: 900 },
    args: ["--no-sandbox", "--headless=new", "--disable-extensions-except=" + EXT, "--load-extension=" + EXT],
    // keep Chrome's usual slowing down of hidden tabs (Playwright turns it off by default)
    ignoreDefaultArgs: ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] });
  await ctx.route("https://outlook.office.com/**", r => r.fulfill({ status: 200, contentType: "text/html", body: OUTLOOK }));
  const getSw = async () => { for (;;) { const s = ctx.serviceWorkers().find(w => w.url().startsWith("chrome-extension://")); if (s) return s; await ctx.waitForEvent("serviceworker", { timeout: 15000 }).catch(() => {}); } };
  let sw = await getSw();
  const id = sw.url().split("/")[2];
  const fails = [];
  const ok = (c, what, extra = "") => { console.log((c ? "ok   " : "FAIL ") + what + (extra !== "" ? ": " + extra : "")); if (!c) fails.push(what); };
  const card = async () => { for (let i = 0; i < 5; i++) { try { return await sw.evaluate(async () => ((await chrome.storage.session.get("extAlerts")).extAlerts || []).find(a => a.id === "inbox-watch") || null); } catch { await sleep(300); sw = await getSw(); } } return null; };
  // ms until the alert reads `n` emails (0 = gone)
  const until = async n => { const t = Date.now(); for (;;) { const c = await card(); const got = c ? Number((c.title.match(/(\d+) new email/) || [])[1]) : 0; if (got === n) return Date.now() - t; if (Date.now() - t > 20000) return -1; await sleep(25); } };
  let control = await ctx.newPage();
  await control.goto(`chrome-extension://${id}/popup.html`);
  const reopenControl = async () => { if (control.isClosed()) { control = await ctx.newPage(); await control.goto(`chrome-extension://${id}/popup.html`); } };
  const inbox = await ctx.newPage();
  inbox.on("pageerror", e => fails.push("page error: " + e.message));
  await inbox.goto(URL0);
  await sleep(1200);
  const tabId = await control.evaluate(async () => (await chrome.tabs.query({ url: "https://outlook.office.com/*" }))[0].id);
  const r = await control.evaluate(t => chrome.runtime.sendMessage({ type: "inboxWatch", act: "start", tabId: t }), tabId);
  ok(r && r.ok, "watch started", JSON.stringify(r && (r.error || r.watch.folder)));
  await sleep(1000);
  const step = async (what, fn, n, page = inbox) => { await page.evaluate(fn); const ms = await until(n); ok(ms >= 0 && ms <= LIMIT, what, ms + " ms"); return ms; };

  if (run("front")) {
    await inbox.bringToFront();
    const a = await inbox.evaluate(() => addMail()); await until(1);
    const b = await inbox.evaluate(() => addMail()); ok(await until(2) >= 0, "two new mails -> one alert says 2");
    await step("front: categorize one (row rebuilt)", `categorize(${JSON.stringify(a)})`, 1);
    await step("front: categorize the last (in place) -> alert gone", `categorizeInPlace(${JSON.stringify(b)})`, 0);
    const c = await inbox.evaluate(() => addMail()); await until(1);
    await step("front: email moved out of the inbox -> alert gone", `move(${JSON.stringify(c)})`, 0);
  }
  if (run("background")) {
    const other = await ctx.newPage(); await other.goto("about:blank"); await other.bringToFront();
    // hide the inbox tab for real: minimize its window (bringToFront alone leaves headless pages "visible")
    await reopenControl();
    await control.evaluate(async t => { const tab = await chrome.tabs.get(t); await chrome.windows.update(tab.windowId, { state: "minimized" }); }, tabId).catch(e => console.log("     (couldn't minimize: " + e.message + ")"));
    await sleep(500);
    const a = await inbox.evaluate(() => addMail()); ok(await until(1) >= 0, "background: new mail shows");
    await sleep(6000);   // a while in the background (headless Chrome still reports such tabs as visible)
    console.log("     inbox tab is " + await inbox.evaluate(() => document.visibilityState));
    await step("background tab: categorize while another tab is in front", `categorize(${JSON.stringify(a)})`, 0);
    await other.close();
    await control.evaluate(async t => { const tab = await chrome.tabs.get(t); await chrome.windows.update(tab.windowId, { state: "normal" }); }, tabId).catch(() => {});
  }
  if (run("reload-ext")) {
    await inbox.bringToFront();
    const a = await inbox.evaluate(() => addMail()), b = await inbox.evaluate(() => addMail()); await until(2);
    await sw.evaluate(() => chrome.runtime.reload()).catch(() => {});
    await sleep(500); sw = await getSw();
    console.log("     (extension reloaded, like an update)");
    ok(await until(2) >= 0, "after the extension updated: the alert comes back with the same count");
    await step("after the extension updated: categorize one", `categorize(${JSON.stringify(a)})`, 1);
    const c = await inbox.evaluate(() => addMail());
    ok(await until(2) >= 0, "after the extension updated: new mail still alerts");
    await inbox.evaluate(`categorize(${JSON.stringify(b)})`);
    await step("after the extension updated: categorize the last -> alert gone", `categorize(${JSON.stringify(c)})`, 0);
    const pills = await inbox.evaluate(() => document.querySelectorAll("#iw-pill").length);
    ok(pills === 1, "one watching pill on the page", pills);
    const pill = await inbox.evaluate(() => document.getElementById("iw-pill").textContent);
    ok(!/not categorized/.test(pill), "the pill's count follows too", pill);
  }
  if (run("cpu")) {
    await reopenControl();
    await inbox.bringToFront();
    const cdp = await inbox.context().newCDPSession(inbox);
    await cdp.send("Performance.enable");
    const get = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
    const per = async () => { const a = await get(); await sleep(5000); const b = await get(); return ((b.ScriptDuration - a.ScriptDuration) * 200).toFixed(1); };
    const withWatch = await per();
    await control.evaluate(() => chrome.runtime.sendMessage({ type: "inboxWatch", act: "stop" }));
    await sleep(500);
    const without = await per();
    console.log(`     script time on the busy stand-in inbox: ${withWatch} ms/s watching, ${without} ms/s not watching`);
    await control.evaluate(t => chrome.runtime.sendMessage({ type: "inboxWatch", act: "start", tabId: t }), tabId);
    await sleep(800);
  }
  if (run("reload-page")) {
    const a = await inbox.evaluate(() => addMail()); await until(1);
    await inbox.reload(); await sleep(1500);
    // the stand-in loses its new mail on reload, like an email moved away meanwhile
    ok(await until(0) >= 0, "page reload: count follows what the page shows");
  }
  console.log(fails.length ? "FAILED: " + fails.join("; ") : "ALL OK");
  await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error("ERR", e.stack); process.exit(2); });
