// Real-browser check of page variables and the built-in date / time ones (not part of `node --test`; needs Playwright and a Chromium):
//   CHROME=/path/to/chrome node tasks/test/ui/vars.check.js [screenshot folder]
// 1. Tasks: {{NOW}}, {{DATE:...}}, a page variable (live and last-seen), a missing one and a bad zone draw as the right chips,
//    with the clock frozen at 2026-12-27 14:07 UTC; Copy fills them in; renaming shows the raw text; the {{ }} manager lists
//    the built-in ones and changing its time zone redraws the task. Also checks summer time (EDT).
// 2. A web page: a real right-click then the name box saves the element; with nothing right-clicked, the picker takes a real
//    click; the saved element is read again after the page's layout moved.
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright");
const { stub } = require("./stub.js");

const ext = path.resolve(__dirname, "../../..");
const shots = process.argv[2] || "";
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log((ok ? "ok   " : "FAIL ") + what); };

const now = Date.now();
const N = (id, title, children = []) => ({ id, title, notes: "", done: false, createdAt: new Date(now).toISOString(), doneAt: "", cancelled: false,
  cancelledAt: "", condition: false, answer: "", priority: "", note: false, collapsed: false, children, link: null, timer: null, autoTimer: null,
  askOnDone: null, template: "", history: [] });
const tasks = [
  N("a", "Called at {{NOW}} on {{DATE:YYYY-MM-DD}} for {{WO}}, store {{Store}}, {{Gone}}, {{NOW @Mars}}", [N("a1", "Due {{DATE+1}}")]),
  N("b", "Plain task"),
  N("c", "Visit at {{Service}} / {{Svc:between \"2026\" and \"EST\"}} / {{Svc:words 3}}")
];
const pageVars = { read: { showOld: true, liveForSec: 600 }, vars: [
  { id: "1", name: "WO", host: "www.servicechannel.com", path: "/sc/wo/1", url: "https://www.servicechannel.com/sc/wo/1", chain: ["#wo"], value: "12345", live: true, seenAt: new Date(now).toISOString() },
  { id: "3", name: "Service", host: "www.servicechannel.com", path: "/sc/wo/1", url: "https://www.servicechannel.com/sc/wo/1", chain: ["#sd"], value: "Service Date: 12/22/2026 9:15 AM EST", part: "words 4-5", live: true, seenAt: new Date(now).toISOString() },
  { id: "4", name: "Svc", host: "www.servicechannel.com", path: "/sc/wo/1", url: "https://www.servicechannel.com/sc/wo/1", chain: ["#sd"], value: "Service Date: 12/22/2026 9:15 AM EST", live: true, seenAt: new Date(now).toISOString() },
  { id: "2", name: "Store", host: "www.servicechannel.com", path: "/sc/wo/1", url: "https://www.servicechannel.com/sc/wo/1", chain: ["#st"], value: "Dollar Tree 42", live: false, seenAt: new Date(now - 3600e3).toISOString() }
] };

async function tasksPage(browser, time) {
  const page = await browser.newPage({ viewport: { width: 520, height: 900 } });
  page.on("pageerror", e => failures.push("page error: " + e.message));
  await page.clock.install({ time: new Date(time) });
  await page.addInitScript(stub, { tasks, extra: { pageVars } });
  // as if the background just read the page you're on: {{WO}}, {{Service}} and {{Svc}} confirmed, {{Store}} not (its page isn't open);
  // "show the last value seen" on, so {{Store}} shows grey here
  await page.addInitScript(() => {
    const confirm = () => chrome.storage.session.set({ pageVarsConfirm: { at: Date.now(), ids: { 1: "12345", 3: "Service Date: 12/22/2026 9:15 AM EST", 4: "Service Date: 12/22/2026 9:15 AM EST" } } });
    confirm(); setInterval(confirm, 1000);
    chrome.runtime.sendMessage = async () => { await confirm(); return { ok: true }; };
  });
  await page.addInitScript(() => { window.__copied = []; Object.defineProperty(navigator, "clipboard", { value: { writeText: async t => { window.__copied.push(t); } } }); });
  await page.goto("file://" + path.join(ext, "tasks/tasks.html?view=tab"));
  await page.waitForSelector('#lists .row[data-id="a"]', { timeout: 8000 });
  return page;
}
const chips = page => page.$$eval('.row[data-id="a"] .title .pv', cs => cs.map(c => c.className.replace("pv ", "") + "=" + c.textContent));

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox", "--allow-file-access-from-files"], headless: true });

  // ---------------- 1. Tasks ----------------
  let page = await tasksPage(browser, "2026-12-27T14:07:05Z");
  const got = await chips(page);
  check(JSON.stringify(got) === JSON.stringify(["clock=2026-12-27 09:07 AM EST", "clock=2026-12-27", "live=12345", "old=Dollar Tree 42", "missing={{Gone}}", "bad={{NOW @Mars}}"]),
    "task row shows the date, the time in EST, page values and marks the missing / bad ones: " + JSON.stringify(got));
  const sub = await page.$eval('.row[data-id="a1"] .title', t => t.textContent);
  check(sub === "Due 12/28/2026", "{{DATE+1}} is tomorrow: " + sub);
  if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, "1-task-row.png") }); }

  // a long row has no room for the floating ⧉, so copy from its ⋯ menu (same as right-click)
  await page.click('.row[data-id="a"]', { button: "right" });
  await page.click('#menu button:has-text("Copy")');
  await page.waitForFunction(() => window.__copied.length > 0, null, { timeout: 4000 });
  const copied = await page.evaluate(() => window.__copied[0]);
  check(copied === "Called at 2026-12-27 09:07 AM EST on 2026-12-27 for 12345, store Dollar Tree 42, {{Gone}}, {{NOW @Mars}}\n- [ ] Due 12/28/2026",
    "Copy fills in the values: " + JSON.stringify(copied));
  const toast = await page.$eval("#undo span", s => s.textContent);
  check(/No value for \{\{Gone\}\}, \{\{NOW @Mars\}\}/.test(toast) && /last value seen for \{\{Store\}\}/.test(toast), "Copy says what it left and what was old: " + toast);

  const partRow = await page.$eval('.row[data-id="c"] .title', t => t.textContent);
  check(partRow === "Visit at 9:15 AM / 9:15 AM / 12/22/2026", "a saved part and inline parts show only that part: " + partRow);

  await page.dblclick('.row[data-id="a"] .title');
  const raw = await page.$eval('.row[data-id="a"] .title', t => t.textContent);
  check(raw === tasks[0].title, "renaming shows the text as written");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  check((await chips(page)).length === 6, "after Esc the values show again");

  await page.click("#varBtn");
  await page.waitForSelector("#varDialog[open]");
  const list = await page.$$eval("#clockList li", ls => ls.map(l => l.textContent));
  check(list.length === 8 && list[0] === "{{DATE}}12/27/2026" && list.includes("{{NOW @PH}}2026-12-27 10:07 PM PHT"), "the manager lists the built-in ones with today's values: " + JSON.stringify(list));
  // the Part… editor on {{Svc}}: pick words 4 to 5, see the live result, and it's saved
  const svcRow = page.locator("#varList li", { hasText: "{{Svc}}" });
  await svcRow.locator("button", { hasText: "Part…" }).click();
  await page.waitForSelector("#varList .pe");
  const ed = page.locator("#varList .pe");
  await ed.locator("select").selectOption("words");
  const wordsHint = await ed.locator(".pe-words").textContent();
  check(/4 9:15 · 5 AM/.test(wordsHint), "the editor numbers the words: " + wordsHint);
  await ed.locator("input.pe-n").nth(0).fill("4");
  await ed.locator("input.pe-n").nth(1).fill("5");
  const res = await ed.locator(".pe-res").textContent();
  check(res === "Result: 9:15 AM", "live preview in the manager: " + res);
  if (shots) await page.screenshot({ path: path.join(shots, "5-part-editor.png"), fullPage: true });
  await page.waitForTimeout(900);
  const savedPart = await page.evaluate(() => chrome.storage.local.get("pageVars").then(d => d.pageVars.vars.find(v => v.name === "Svc").part));
  check(savedPart === "words 4-5", "the part is saved: " + savedPart);
  await page.click('#varDialog summary:has-text("Formats")');
  if (shots) await page.screenshot({ path: path.join(shots, "2-manager.png"), fullPage: true });
  await page.selectOption("#clockZone", "Asia/Manila");
  await page.waitForFunction(() => document.querySelector('.row[data-id="a"] .pv').textContent.includes("PHT"), null, { timeout: 4000 }).catch(() => {});
  const zoned = (await chips(page))[0];
  check(zoned === "clock=2026-12-27 10:07 PM PHT", "changing the time zone redraws the task: " + zoned);
  await page.fill("#clockFmt_date", "DD.MM.YYYY");
  await page.dispatchEvent("#clockFmt_date", "change");
  await page.waitForTimeout(200);
  const sub2 = await page.$eval('.row[data-id="a1"] .title', t => t.textContent);
  check(sub2 === "Due 28.12.2026", "changing the {{DATE}} format redraws: " + sub2);
  await page.close();

  page = await tasksPage(browser, "2026-07-04T14:07:00Z");
  check((await chips(page))[0] === "clock=2026-07-04 10:07 AM EDT", "summer time shows EDT");
  // the minute ticks over while the panel is open
  await page.clock.runFor(61000);
  await page.waitForTimeout(100);
  check((await chips(page))[0] === "clock=2026-07-04 10:08 AM EDT", "the time moves on by itself: " + (await chips(page))[0]);
  await page.close();

  // ---------------- 2. A web page ----------------
  const html = `<html><body><h1>WO page</h1>
    <div class="row"><span class="k">WO #:</span><span class="v">12345</span></div>
    <div class="row"><span class="k">Status</span><span class="v">Open</span></div><p>Notes here</p>
    <div id="svc">Service Date: 12/22/2026 9:15 AM EST</div></body></html>`;
  page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  page.on("pageerror", e => failures.push("web page error: " + e.message));
  await page.setContent(html);
  await page.addScriptTag({ path: path.join(ext, "vars/vars-core.js") });
  await page.addScriptTag({ path: path.join(ext, "vars/vars-page.js") });
  // the box is in a closed shadow root: open it for the test
  await page.evaluate(() => { const a = Element.prototype.attachShadow; Element.prototype.attachShadow = function (o) { const r = a.call(this, { mode: "open" }); window.__ui = r; return r; }; });
  await page.click(".row:nth-of-type(1) .v", { button: "right" });
  let saving = page.evaluate(() => window.__pageVars.save(["DATE"], false));
  await page.waitForFunction(() => window.__ui && window.__ui.querySelector(".box input"));
  const sug = await page.evaluate(() => window.__ui.querySelector(".box input:not(.pe input)").value);
  check(sug === "WO #", "the name box suggests the caption: " + sug);
  if (shots) await page.screenshot({ path: path.join(shots, "3-name-box.png") });
  await page.evaluate(() => { const i = window.__ui.querySelector(".box input:not(.pe input)"); i.value = "date"; i.oninput(); window.__ui.querySelector(".box .primary").click(); });
  const err = await page.evaluate(() => window.__ui.querySelector(".box .err").textContent);
  check(/built in/.test(err), "a built-in name is refused in the name box: " + err);
  await page.evaluate(() => { const i = window.__ui.querySelector(".box input:not(.pe input)"); i.value = "WO number"; i.oninput(); window.__ui.querySelector(".box .primary").click(); });
  const saved = await saving;
  check(saved && saved.name === "WO number" && saved.value === "12345" && saved.label === "WO #:", "right-click + name saves the element: " + JSON.stringify(saved && { name: saved.name, value: saved.value, chain: saved.chain }));

  saving = page.evaluate(() => window.__pageVars.save([], false));
  await page.waitForFunction(() => window.__ui.querySelector(".bar"));
  await page.mouse.move(10, 10);
  await page.hover(".row:nth-of-type(2) .v");
  if (shots) await page.screenshot({ path: path.join(shots, "4-picker.png") });
  await page.click(".row:nth-of-type(2) .v");
  await page.waitForFunction(() => window.__ui.querySelector(".box input"));
  await page.evaluate(() => window.__ui.querySelector(".box .primary").click());
  const saved2 = await saving;
  check(saved2 && saved2.name === "Status" && saved2.value === "Open", "with nothing right-clicked, a real click in the picker picks it: " + JSON.stringify(saved2 && { name: saved2.name, value: saved2.value }));

  // their example: save only the time out of "Service Date: 12/22/2026 9:15 AM EST", typing in the name box like a person
  await page.click("#svc", { button: "right" });
  saving = page.evaluate(() => window.__pageVars.save([], false));
  await page.waitForFunction(() => window.__ui.querySelector(".box .pe select"));
  const box = page.locator("page-vars-ui .box");
  await box.locator(".pe select").selectOption("between");
  await box.locator(".pe input").nth(0).fill("2026");
  await box.locator(".pe input").nth(1).fill("EST");
  const preview = await box.locator(".pe-res").textContent();
  check(preview === "Result: 9:15 AM", "the name box previews the part on the real value: " + preview);
  await box.locator("label input").fill("Service time");
  if (shots) await page.screenshot({ path: path.join(shots, "6-name-box-part.png") });
  await box.locator("button.primary").click();
  const saved3 = await saving;
  check(saved3 && saved3.part === 'between "2026" and "EST"' && saved3.value === "Service Date: 12/22/2026 9:15 AM EST",
    "it saves the whole value with the part: " + JSON.stringify(saved3 && { name: saved3.name, part: saved3.part }));
  check(await page.evaluate(sp => PageVars.applyPart("Service Date: 12/30/2026 10:45 PM EST", sp).text, saved3.part) === "10:45 PM", "the same part works on another WO's value");

  // the page changes: a banner pushes everything down, values differ
  await page.evaluate(() => { document.body.insertAdjacentHTML("afterbegin", "<div>Banner</div><div class='row'><span>x</span><span>y</span></div>"); document.querySelectorAll(".v")[0].textContent = "67890"; });
  const read = await page.evaluate(specs => window.__pageVars.readAll(specs).then(r => r.values), [saved, saved2].map((s, i) => ({ id: String(i), chain: s.chain, label: s.label, labelHow: s.labelHow, strong: s.strong, loose: true })));
  check(read["0"] && read["0"].value === "67890" && read["1"] && read["1"].value === "Open", "values are found again after the layout moved: " + JSON.stringify(read));
  await page.close();

  await browser.close();
  console.log(failures.length ? `\n${failures.length} FAILED` : "\nall passed");
  process.exit(failures.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
