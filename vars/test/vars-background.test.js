// Run from the extension folder:  node --test vars/test/*.test.js
// Loads vars/vars-background.js in a fake Chrome to check that a value is never confirmed from the wrong page:
// only the tab you're working in is read, a read that finishes after the page moved on is dropped, and a page change
// takes away what was confirmed at once.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ev = () => { const fns = []; return { addListener: f => fns.push(f), fns, fire: (...a) => fns.map(f => f(...a)) }; };
const root = path.resolve(__dirname, "../..");
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

// pages: tabId -> { url, value, delay }: what the page shows and how long a read takes there
function load({ tabs, pages, focused = 1 }) {
  const local = {}, session = {};
  const onChanged = ev();
  const chrome = {
    runtime: { id: "me", onInstalled: ev(), onStartup: ev(), onMessage: ev(), lastError: null, getURL: p => p },
    storage: {
      local: { get: async k => ({ [k]: local[k] }), set: async o => Object.assign(local, JSON.parse(JSON.stringify(o))) },
      session: { get: async k => ({ [k]: session[k] }), set: async o => Object.assign(session, JSON.parse(JSON.stringify(o))) },
      onChanged
    },
    contextMenus: { create: () => {}, remove: (id, cb) => cb && cb(), onClicked: ev() },
    permissions: { request: async () => true },
    tabs: { query: async () => tabs.map(t => ({ ...t, url: pages[t.id].url })), get: async id => ({ id, url: pages[id].url }),
      onUpdated: ev(), onActivated: ev(), onRemoved: ev() },
    windows: { getLastFocused: async () => ({ id: focused }), onFocusChanged: ev() },
    scripting: {
      executeScript: async ({ target, func, args }) => {
        if (!func) return [{ frameId: 0, result: undefined }];        // the files
        const pg = pages[target.tabId], urlAtStart = pg.url, value = pg.value;
        await tick(pg.delay || 0);
        const [specs] = args;
        const values = Object.fromEntries(specs.map(s => [s.id, { value, url: urlAtStart, title: "" }]));
        return [{ frameId: 0, result: { values, url: urlAtStart, title: "", unsettled: false } }];
      }
    }
  };
  const ctx = { chrome, console, Promise, setTimeout, clearTimeout, URL, Intl, structuredClone, ExtAlert: { create: async () => {} } };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ["vars/vars-core.js", "vars/vars-background.js"]) vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f });
  const P = ctx.PageVars;
  const refresh = () => new Promise(r => chrome.runtime.onMessage.fns.forEach(f => f({ type: P.MSG.REFRESH }, {}, r)));
  const confirm = () => session[P.CONFIRM_KEY] || { at: 0, ids: {} };
  return { chrome, P, local, session, refresh, confirm, pages, tabs };
}
const varOn = (P, url) => {
  const s = P.normalize();
  P.put(s, { name: "Service", url, title: "WO", chain: ["#sd"], label: "Service Date", labelHow: "prev", value: "old" });
  return s;
};

test("only the tab you're working in is read: another tab's record is never used", async () => {
  const f = load({
    tabs: [{ id: 1, windowId: 1, active: true, lastAccessed: 9 }, { id: 2, windowId: 1, active: false, lastAccessed: 5 }],
    pages: { 1: { url: "https://x.force.com/lightning/r/Case/500A/view", value: "12/22/2026 9:15 AM" },
             2: { url: "https://x.force.com/lightning/r/Case/500B/view", value: "01/05/2027 3:00 PM" } }
  });
  f.local[f.P.STORAGE_KEY] = varOn(f.P, "https://x.force.com/lightning/r/Case/500A/view");
  await f.refresh();
  const id = f.local[f.P.STORAGE_KEY].vars[0].id;
  assert.deepEqual(f.confirm().ids, { [id]: "12/22/2026 9:15 AM" });
  assert.equal(f.confirm().tabId, 1);
  // the tab you're on now shows another site: nothing is confirmed, even though tab 2 has a value
  f.pages[1].url = "https://mail.example.com/";
  await f.refresh();
  assert.deepEqual(f.confirm().ids, {});
});

test("a read that finishes after the page moved to another record is dropped, and read again", async () => {
  const f = load({
    tabs: [{ id: 1, windowId: 1, active: true, lastAccessed: 9 }],
    pages: { 1: { url: "https://x.force.com/lightning/r/Case/500A/view", value: "A-value", delay: 30 } }
  });
  f.local[f.P.STORAGE_KEY] = varOn(f.P, "https://x.force.com/lightning/r/Case/500A/view");
  const id = f.local[f.P.STORAGE_KEY].vars[0].id;
  const done = f.refresh();
  await tick(10);
  // while that read is still going, you open record B
  f.pages[1].url = "https://x.force.com/lightning/r/Case/500B/view";
  f.pages[1].value = "B-value";
  await done;
  assert.equal(f.confirm().ids[id], "B-value", "record A's value must never be confirmed for record B");
  assert.equal(f.confirm().url, "https://x.force.com/lightning/r/Case/500B/view");
});

test("fast back-to-back switches: the last record wins, never an earlier one", async () => {
  const f = load({
    tabs: [{ id: 1, windowId: 1, active: true, lastAccessed: 9 }],
    pages: { 1: { url: "https://x.force.com/r/1", value: "v1", delay: 15 } }
  });
  f.local[f.P.STORAGE_KEY] = varOn(f.P, "https://x.force.com/r/1");
  const id = f.local[f.P.STORAGE_KEY].vars[0].id;
  const reads = [];
  for (let i = 2; i <= 6; i++) {
    reads.push(f.refresh());
    await tick(5);
    f.pages[1].url = "https://x.force.com/r/" + i;
    f.pages[1].value = "v" + i;
  }
  reads.push(f.refresh());
  await Promise.all(reads);
  assert.equal(f.confirm().ids[id], "v6");
  assert.equal(f.local[f.P.STORAGE_KEY].vars[0].value, "v6");
});

test("a new address in the working tab takes away what was confirmed straight away", async () => {
  const f = load({
    tabs: [{ id: 1, windowId: 1, active: true, lastAccessed: 9 }],
    pages: { 1: { url: "https://x.force.com/r/1", value: "v1", delay: 50 } }
  });
  f.local[f.P.STORAGE_KEY] = varOn(f.P, "https://x.force.com/r/1");
  await f.refresh();
  assert.ok(Object.keys(f.confirm().ids).length);
  f.pages[1].url = "https://x.force.com/r/2";
  f.chrome.tabs.onUpdated.fire(1, { url: "https://x.force.com/r/2" }, {});
  await tick(10);                                  // the new read (50 ms) hasn't finished yet
  assert.deepEqual(f.confirm().ids, {}, "nothing is shown as current while the new record is read");
  assert.equal(f.confirm().at, 0);
  await tick(120);
  assert.equal(Object.values(f.confirm().ids)[0], "v1");   // the fake page still shows v1: it is confirmed again for record 2
  // the page tells us its record changed (no new address)
  f.chrome.runtime.onMessage.fns.forEach(fn => fn({ type: f.P.MSG.CHANGED, url: "https://x.force.com/r/2", urlChanged: true }, {}, () => {}));
  await tick(5);
  assert.deepEqual(f.confirm().ids, {});
});
