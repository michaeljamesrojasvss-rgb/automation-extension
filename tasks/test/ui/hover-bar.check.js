// Real-browser check of the row hover buttons (not part of `node --test`; needs Playwright and a Chromium):
//   CHROME=/path/to/chrome node tasks/test/ui/hover-bar.check.js [screenshot folder]
// Opens tasks.html with sample tasks (short, long, nested, unanswered Yes / N/A conditions, tags, a
// running timer) at several panel widths, then hovers and selects every row and checks that:
//   - no row anywhere changes size or position, and no title text moves
//   - the floating ⏱ ⧉ × bar, when shown, covers nothing of its row and stays inside it
//   - the ⋯ button shows, in its fixed slot
const path = require("path");
const { chromium } = require("playwright");

const ext = path.resolve(__dirname, "../../..");
const shots = process.argv[2] || "";

const now = Date.now();
const N = (id, title, extra = {}, children = []) => Object.assign({
  id, title, notes: "", done: false, createdAt: new Date(now).toISOString(), doneAt: "", cancelled: false, cancelledAt: "",
  condition: false, answer: "", priority: "", note: false, collapsed: false, children, link: null, timer: null,
  autoTimer: null, askOnDone: null, template: "", history: []
}, extra);
const tasks = [
  N("a", "Call client"),
  N("b", "Did the tech arrive on site?", { condition: true }, [N("b1", "Ask for photos")]),
  N("c", "Dispatch snow service to the store on Main Street, then email the property manager with the ETA and the work order number so they can tell the tenants"),
  N("d", "Was the job approved?", { condition: true, answer: "yes" }, [
    N("d1", "Send the quote", {}, [
      N("d1a", "Is a second visit needed for the parts that were not in stock?", { condition: true }, [N("d1a1", "Book it")]),
      N("d1b", "Short one"),
      N("d1c", "Did the customer sign off on the extra charges for after-hours work?", { condition: true })
    ]),
    N("d2", "Done one", { done: true, doneAt: new Date(now).toISOString() })
  ]),
  N("e", "Follow up on invoice", { timer: { state: "running", dueAt: new Date(now + 25 * 60e3).toISOString(), startedAt: new Date(now).toISOString(), seconds: 1800 } }),
  N("f", "Not needed", { cancelled: true, cancelledAt: new Date(now).toISOString() }),
  N("g", "OK?", { condition: true })
];

function stub(seed) {
  const store = { tasks: { schemaVersion: 1, tasks: seed } };
  const listeners = [];
  const ev = () => ({ addListener: f => listeners.push(f), removeListener() {}, hasListener: () => false });
  const deep = () => new Proxy(function () {}, {
    get: (t, k) => k === "then" ? undefined : k.startsWith && k.startsWith("on") ? ev() : deep(),
    apply: (t, self, args) => { const cb = args.find(a => typeof a === "function"); if (cb) cb(undefined); return Promise.resolve(undefined); }
  });
  const pick = keys => {
    if (keys == null) return JSON.parse(JSON.stringify(store));
    const out = {};
    const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
    for (const k of list) {
      if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
      else if (keys && typeof keys === "object" && !Array.isArray(keys)) out[k] = keys[k];
    }
    return out;
  };
  const local = {
    get: (keys, cb) => { const r = pick(keys); if (cb) cb(r); return Promise.resolve(r); },
    set: (obj, cb) => {
      const changes = {};
      for (const [k, v] of Object.entries(obj)) { changes[k] = { oldValue: store[k], newValue: v }; store[k] = JSON.parse(JSON.stringify(v)); }
      setTimeout(() => listeners.forEach(f => f(changes, "local")), 0);
      if (cb) cb(); return Promise.resolve();
    },
    remove: (k, cb) => { delete store[k]; if (cb) cb(); return Promise.resolve(); }
  };
  const tabs = new Proxy({}, { get: (t, k) => k.startsWith("on") ? ev() : k === "query" ? (q, cb) => { if (cb) cb([]); return Promise.resolve([]); } : deep() });
  window.chrome = new Proxy({}, {
    get: (t, k) => k === "commands" ? { getAll: async () => [] } : k === "storage" ? { local, sync: local, session: local, onChanged: ev() } : k === "tabs" ? tabs
      : k === "runtime" ? new Proxy({ getURL: p => new URL("../" + String(p).replace(/^\//, ""), location.href).href, lastError: undefined, id: "test" }, { get: (o, kk) => kk in o ? o[kk] : kk.startsWith("on") ? ev() : deep() })
      : deep()
  });
}

const near = (a, b) => Math.abs(a - b) < 0.6;
const same = (a, b) => near(a.x, b.x) && near(a.y, b.y) && near(a.w, b.w) && near(a.h, b.h);
const hit = (a, b) => a.x < b.x + b.w - 0.5 && a.x + a.w > b.x + 0.5 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1;

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox", "--allow-file-access-from-files"], headless: true });
  const failures = [];
  let hovers = 0, shown = 0, hidden = 0;
  for (const width of [300, 380, 520, 760]) {
    const page = await browser.newPage({ viewport: { width, height: 2400 } });
    page.on("pageerror", e => { failures.push(`page error at ${width}px: ${e.message}`); if (process.env.DEBUG) console.log("pageerror", e.stack); });
    if (process.env.DEBUG) page.on("console", m => console.log("console", m.type(), m.text()));
    if (process.env.DEBUG) page.on("requestfailed", r => console.log("failed", r.url()));
    await page.addInitScript(stub, tasks);
    await page.goto("file://" + path.join(ext, "tasks/tasks.html?view=tab"));
    await page.waitForSelector("#lists .row", { timeout: 8000 }).catch(async e => {
      console.log(await page.evaluate(() => document.body.innerText.slice(0, 600)));
      throw e;
    });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(1300);                  // after the first countdown tick, which fills the timer chip
    const scrollH = await page.evaluate(() => document.documentElement.scrollHeight);
    if (scrollH > 2400) failures.push(`${width}px: page taller than the window (${scrollH}px), some rows can't be hovered`);

    const layout = () => page.evaluate(() => {
      const r = e => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
      return [...document.querySelectorAll("#lists .row")].filter(e => e.offsetParent).map(row => {
        const t = row.querySelector(":scope > .title"), rg = document.createRange();
        rg.selectNodeContents(t);
        return { id: row.dataset.id, row: r(row), text: [...rg.getClientRects()].map(b => ({ x: b.x, y: b.y, w: b.width, h: b.height })) };
      });
    });
    const inspect = id => page.evaluate(id => {
      const r = e => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
      const row = document.querySelector(`.row[data-id="${id}"]`), acts = row.querySelector(":scope > .acts");
      const own = [];
      for (const c of row.children) {
        if (c === acts) continue;
        if (c.classList.contains("title")) { const rg = document.createRange(); rg.selectNodeContents(c); for (const b of rg.getClientRects()) own.push({ what: "title text", x: b.x, y: b.y, w: b.width, h: b.height }); }
        else for (const e of [c, ...c.querySelectorAll("*")]) { const b = r(e); if (b.w && b.h) own.push({ what: e.className || e.tagName, ...b }); }
      }
      const more = row.querySelector(".more");
      return {
        row: r(row), own, more: getComputedStyle(more).visibility, moreBox: r(more),
        acts: getComputedStyle(acts).display !== "none" && getComputedStyle(acts).visibility === "visible" ? r(acts) : null
      };
    }, id);

    const base = await layout();
    const check = async (label, id) => {
      const after = await layout();
      for (const b of base) {
        const a = after.find(x => x.id === b.id);
        if (!a || !same(a.row, b.row)) failures.push(`${width}px ${label}: row "${b.id}" moved or changed size` + (process.env.DEBUG && a ? ` ${JSON.stringify(b.row)} -> ${JSON.stringify(a.row)}` : ""));
        else if (a.text.length !== b.text.length || a.text.some((t, i) => !same(t, b.text[i]))) failures.push(`${width}px ${label}: text of "${b.id}" moved`);
      }
      const s = await inspect(id);
      if (s.more !== "visible") failures.push(`${width}px ${label}: ⋯ not showing on "${id}"`);
      if (s.moreBox.x + s.moreBox.w > s.row.x + s.row.w + 0.5) failures.push(`${width}px ${label}: ⋯ outside "${id}"`);
      if (s.acts) {
        shown++;
        for (const o of s.own) if (hit(s.acts, o)) failures.push(`${width}px ${label}: bar covers ${o.what} on "${id}"`);
        const R = s.row;
        if (s.acts.x < R.x - 0.5 || s.acts.y < R.y - 0.5 || s.acts.x + s.acts.w > R.x + R.w + 0.5 || s.acts.y + s.acts.h > R.y + R.h + 1) failures.push(`${width}px ${label}: bar sticks out of "${id}"`);
      } else hidden++;
      return s;
    };

    for (const b of base) {
      const box = b.row;
      await page.mouse.move(box.x + box.w * 0.5, box.y + Math.min(box.h - 3, 9));
      await page.waitForTimeout(40);
      hovers++;
      await check("hover", b.id);
    }
    if (shots) {
      for (const id of ["b", "c", "d1a", "e"]) {
        const b = base.find(x => x.id === id);
        if (!b) continue;
        await page.mouse.move(b.row.x + b.row.w * 0.5, b.row.y + 9);
        await page.waitForTimeout(60);
        await page.screenshot({ fullPage: true, path: path.join(shots, `hover-${width}px-${id}.png`), clip: { x: 0, y: Math.max(0, b.row.y - 30), width, height: Math.min(200, b.row.h + 60) } });
      }
    }
    // selected row stays showing while another row is hovered
    const first = base[1];
    await page.mouse.click(first.row.x + 6, first.row.y + 9);   // the drag handle area: selects the row
    await page.waitForTimeout(40);
    for (const b of base.slice(2, 6)) {
      await page.mouse.move(b.row.x + b.row.w * 0.5, b.row.y + 9);
      await page.waitForTimeout(40);
      hovers++;
      await check("selected + hover", b.id);
      await check("selected", first.id);
    }
    await page.close();
  }
  await browser.close();
  console.log(`${hovers} hovers checked at 4 widths; floating bar shown ${shown} times, kept hidden for lack of room ${hidden} times`);
  if (failures.length) { console.log([...new Set(failures)].join("\n")); process.exit(1); }
  console.log("OK: no row moved or changed size, no text moved, the bar never covered anything");
})().catch(e => { console.error(e); process.exit(1); });
