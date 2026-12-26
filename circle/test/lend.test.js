// Run from the extension folder:  node --test circle/test/*.test.js
// Loads bridge/broker.js in a fake Chrome to check lend(): a pool tab moves to its own window and leaves the pool.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ev = () => { const fns = []; return { addListener: f => fns.push(f), fns, fire: (...a) => fns.map(f => f(...a)) }; };

function fakeChrome() {
  const calls = { windows: [], tabsCreated: [] };
  let nextTab = 100, nextWin = 500;
  const groupTabs = new Set([11, 12]);
  const store = { cbEnabled: true, cbPoolSize: 2, cbUrl: "https://copilot.cloud.microsoft/chat" };
  const chrome = {
    runtime: { id: "me", onInstalled: ev(), onStartup: ev(), onConnect: ev(), onMessage: ev(), lastError: null },
    storage: { local: { get: async d => ({ ...d, ...store }) }, session: { get: async d => d, set: async () => {} }, onChanged: ev() },
    tabGroups: { query: async () => [{ id: 7, windowId: 1 }], update: async () => {} },
    tabs: {
      query: async () => [...groupTabs].map(id => ({ id, groupId: 7, status: "complete" })),
      create: async o => { const id = nextTab++; calls.tabsCreated.push(o); groupTabs.add(id); return { id }; },
      group: async () => 7, update: async () => {}, remove: async () => {}, get: async id => ({ id }), reload: async () => {},
      sendMessage: async () => {}, onUpdated: ev(), onRemoved: ev()
    },
    scripting: { executeScript: async () => {} },
    alarms: { create: () => {}, onAlarm: ev() },
    windows: { create: async o => { calls.windows.push(o); if (o.tabId != null) groupTabs.delete(o.tabId);
      const id = nextWin++; return { id, tabs: [{ id: o.tabId != null ? o.tabId : nextTab++ }] }; } }
  };
  return { chrome, calls, groupTabs };
}

function load() {
  const f = fakeChrome();
  // unref'd timers so the broker's long job timeouts don't keep node running after the tests
  const unref = t => (t && t.unref && t.unref(), t);
  const ctx = { chrome: f.chrome, console, Promise, clearTimeout, clearInterval,
    setTimeout: (...a) => unref(setTimeout(...a)), setInterval: (...a) => unref(setInterval(...a)), queueMicrotask };
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../../bridge/broker.js"), "utf8"), ctx);
  return { ...f, ctx };
}

function workerPort(env, tabId) {
  const sent = [], onMsg = ev(), onDisc = ev();
  const port = { name: "cb-worker", sender: { tab: { id: tabId } }, postMessage: m => sent.push(m), disconnect: () => {},
    onMessage: onMsg, onDisconnect: onDisc };
  env.chrome.runtime.onConnect.fire(port);
  return { sent, say: m => onMsg.fire(m), drop: () => onDisc.fire() };
}
const tick = () => new Promise(r => setTimeout(r, 20));
const whoami = (env, tabId) => new Promise(r => env.chrome.runtime.onMessage.fns.forEach(f => f({ cb: "whoami" }, { id: "me", tab: { id: tabId } }, r)));
const PNG = "data:image/png;base64,iVBORw0KGgo=";

test("lend borrows a ready pool tab, moves it to its own window and keeps the chat", async () => {
  const env = load(); await tick();
  const w11 = workerPort(env, 11), w12 = workerPort(env, 12);
  w11.say({ t: "state", state: "ready" }); await tick();
  w12.say({ t: "state", state: "ready" }); await tick();
  const place = { left: 1930, top: 10, width: 480, height: 760 };
  const { borrowed, result } = await env.ctx.CopilotPool.lend({ prompt: "What is this?", images: [{ dataUrl: PNG }, { dataUrl: "javascript:alert(1)" }], place });
  assert.equal(borrowed, true);
  const moved = env.calls.windows[0];
  assert.equal(moved.tabId, 11);                                      // the longest-idle tab
  assert.equal(moved.type, "popup");
  assert.equal(moved.left, 1930);                                     // on the second monitor
  const job = w11.sent.find(m => m.t === "job");
  assert.equal(job.keep, true);
  assert.equal(job.images.length, 1);                                 // only real pictures pass
  assert.equal((await whoami(env, 11)).pool, false);                  // it's the person's chat now
  // other features' jobs never go to the lent tab
  const callerSent = []; const cOn = ev();
  env.chrome.runtime.onConnect.fire({ name: "cb-ask", postMessage: m => callerSent.push(m), onMessage: cOn, onDisconnect: ev() });
  cOn.fire({ type: "ask", id: "x", prompt: "pool job" }); await tick();
  assert.equal(w11.sent.filter(m => m.t === "job").length, 1);
  assert.ok(w12.sent.some(m => m.t === "job" && m.prompt === "pool job"));
  w11.say({ t: "result", jobId: job.jobId, ok: true, text: "A chart", markdown: "A chart" });
  const r = await result;
  assert.equal(r.text, "A chart");
  w11.drop(); await tick();                                           // worker retires: nothing breaks
  await tick();
  assert.ok(env.calls.tabsCreated.length >= 1, "pool opened a fresh tab to stay full");
});

test("lend opens a new Copilot window when no pool tab is free, and runs once it's ready", async () => {
  const env = load(); await tick();
  const { borrowed, result } = await env.ctx.CopilotPool.lend({ prompt: "Explain this.", place: { left: 0, top: 0, width: 480, height: 760 } });
  assert.equal(borrowed, false);
  const opened = env.calls.windows[0];
  assert.match(opened.url, /copilot\.cloud\.microsoft/);
  // the new window's tab is one the fake gave out; find it through whoami
  let lentId = null;
  for (let id = 100; id < 110; id++) if ((await whoami(env, id)).pool === true && !env.groupTabs.has(id)) { lentId = id; break; }
  assert.ok(lentId != null, "the new window's page is told to start its worker");
  const w = workerPort(env, lentId);
  w.say({ t: "state", state: "ready" }); await tick();
  const job = w.sent.find(m => m.t === "job");
  assert.ok(job && job.keep && job.prompt === "Explain this.");
  w.say({ t: "result", jobId: job.jobId, ok: true, text: "ok" });
  assert.equal((await result).text, "ok");
});

test("lend refuses an empty send", async () => {
  const env = load(); await tick();
  const { result } = await env.ctx.CopilotPool.lend({ prompt: "  " });
  await assert.rejects(result, e => e.code === "empty");
});
