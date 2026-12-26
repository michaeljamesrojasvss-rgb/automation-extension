(() => {
"use strict";
// Copilot pool - broker (runs inside the extension's background service worker).
// Keeps a pool of Copilot tabs + a job queue. Callers connect with a port named "cb-ask"; Copilot tabs use "cb-worker".
// Wrapped in an IIFE so nothing leaks into the rest of background.js.

const GROUP_TITLE = "WO Checker - Copilot";
const DEFAULTS = {
  cbEnabled: false,   // the pool is OFF until you turn it on in the popup
  cbPoolSize: 3,
  cbUrl: "https://copilot.cloud.microsoft/chat"
};

let S = { ...DEFAULTS };
const settingsReady = chrome.storage.local.get(DEFAULTS).then(d => { S = d; });
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== "local") return;
  for (const k of Object.keys(ch)) S[k] = ch[k].newValue === undefined ? DEFAULTS[k] : ch[k].newValue;
  if (ch.cbPoolSize || ch.cbEnabled || ch.cbUrl) ensurePool();
});

let adopted = new Set();
const adoptedReady = (chrome.storage.session
  ? chrome.storage.session.get({ adopted: [] }).then(d => { adopted = new Set(d.adopted); })
  : Promise.resolve());
const saveAdopted = () => chrome.storage.session && chrome.storage.session.set({ adopted: [...adopted] });

const workers = new Map();   // tabId -> { port, state, jobId, done, fails, lastMs, since }
// "Lent" tabs: a pool tab handed to the person in its own window (Circle to Copilot). It leaves the pool for good:
// the pool opens a fresh tab in its place right away, and the lent tab is never given pool work again.
const lentTabs = new Set();
const pendingLend = new Map(); // tabId -> job waiting for that (newly opened) tab's worker to be ready
const queue = [];            // jobs waiting for a free tab
const jobs = new Map();      // jobId -> job (queued or running)
const recent = [];           // recent finished jobs (for the popup)
const logs = [];
let seq = 0;

function log(src, msg, data) {
  logs.push({ t: Date.now(), src, msg: String(msg), data: data === undefined ? "" : String(data).slice(0, 300) });
  if (logs.length > 500) logs.splice(0, logs.length - 500);
}

// ---------------------------------------------------------------- pool tabs
async function poolGroupIds() {
  try { return (await chrome.tabGroups.query({ title: GROUP_TITLE })).map(g => g.id); } catch { return []; }
}
async function isPoolTab(tab) {
  await adoptedReady;
  if (!tab) return false;
  if (adopted.has(tab.id)) return true;
  if (tab.groupId >= 0) return (await poolGroupIds()).includes(tab.groupId);
  return false;
}
async function poolTabs() {
  const all = await chrome.tabs.query({});
  const out = [];
  for (const t of all) if (await isPoolTab(t)) out.push(t);
  return out;
}
// runs in the PAGE: keeps the pool tab rendering/running even while hidden (same idea the WO scanner uses)
function pageKeepAlive() {
  try {
    if (window.__cbKeep) return; window.__cbKeep = true;
    const def = (o, k, v) => { try { Object.defineProperty(o, k, { configurable: true, get: () => v }); } catch (e) {} };
    def(document, "hidden", false); def(document, "webkitHidden", false);
    def(document, "visibilityState", "visible"); def(document, "webkitVisibilityState", "visible");
    try { document.hasFocus = () => true; } catch (e) {}
    const stop = e => { try { e.stopImmediatePropagation(); } catch (_) {} };
    window.addEventListener("visibilitychange", stop, true); document.addEventListener("visibilitychange", stop, true);
    let rid = 0; const timers = new Map();
    window.requestAnimationFrame = cb => { const i = ++rid; timers.set(i, setTimeout(() => { timers.delete(i); try { cb(performance.now()); } catch (e) {} }, 16)); return i; };
    window.cancelAnimationFrame = i => { const t = timers.get(i); if (t) { clearTimeout(t); timers.delete(i); } };
    try { navigator.locks.request("cb-keepalive", () => new Promise(() => {})); } catch (e) {} // exempts the tab from intensive timer throttling
  } catch (e) {}
}
const activate = tab => {
  chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", func: pageKeepAlive }).catch(() => {});
  chrome.tabs.sendMessage(tab.id, { cb: "activate" }).catch(() => {});
};

// If more than one group carries our title (the "lots of WO Checker - Copilot groups" problem), fold them into one;
// the "too many" branch in ensurePool then closes the surplus tabs.
async function mergeGroups() {
  let groups = [];
  try { groups = await chrome.tabGroups.query({ title: GROUP_TITLE }); } catch { return; }
  if (groups.length < 2) return;
  const [keep, ...rest] = groups;
  for (const g of rest) {
    try {
      const ts = await chrome.tabs.query({ groupId: g.id });
      if (ts.length) await chrome.tabs.group({ tabIds: ts.map(t => t.id), groupId: keep.id });
      log("bg", "merged duplicate pool group", g.id);
    } catch (e) { log("bg", "merge group failed", e && e.message); }
  }
}

let ensuring = null;
function ensurePool() {
  if (ensuring) return ensuring;
  ensuring = (async () => {
    try {
      await settingsReady;
      if (!S.cbEnabled) return;
      const size = Math.max(1, Math.min(10, Number(S.cbPoolSize) || 1));
      await mergeGroups();
      const tabs = await poolTabs();
      const need = size - tabs.length;
      if (need > 0) {
        let groups = [];
        try { groups = await chrome.tabGroups.query({ title: GROUP_TITLE }); } catch {}
        const existing = groups[0];
        const ids = [];
        for (let i = 0; i < need; i++) {
          const opts = { url: S.cbUrl, active: false };
          if (existing) opts.windowId = existing.windowId;
          const t = await chrome.tabs.create(opts);
          ids.push(t.id);
          chrome.tabs.update(t.id, { autoDiscardable: false }).catch(() => {});
        }
        const gid = await chrome.tabs.group(existing ? { tabIds: ids, groupId: existing.id } : { tabIds: ids });
        // the title is how we recognise pool tabs later, so retry: an untitled group would be ignored and a fresh one made every minute
        for (let k = 0; k < 3; k++) {
          try { await chrome.tabGroups.update(gid, { title: GROUP_TITLE, color: "purple", collapsed: true }); break; }
          catch (e) { if (k === 2) throw e; await new Promise(r => setTimeout(r, 300)); }
        }
        log("bg", "opened pool tabs", ids.join(","));
      } else if (need < 0) {
        // too many: close idle, non-adopted ones first
        const extras = tabs.filter(t => !adopted.has(t.id))
          .sort((a, b) => (workers.has(a.id) ? 1 : 0) - (workers.has(b.id) ? 1 : 0));
        let n = -need;
        for (const t of extras) {
          if (n <= 0) break;
          const w = workers.get(t.id);
          if (w && w.state !== "ready") continue;
          await chrome.tabs.remove(t.id).catch(() => {});
          n--;
        }
      }
    } catch (e) { log("bg", "ensurePool failed", e && e.message); }
    finally { ensuring = null; }
  })();
  return ensuring;
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === "complete" || info.groupId !== undefined) isPoolTab(tab).then(ok => { if (ok) activate(tab); });
});
chrome.tabs.onRemoved.addListener(tabId => {
  if (adopted.delete(tabId)) saveAdopted();
  lentTabs.delete(tabId);
  const pj = pendingLend.get(tabId);
  if (pj) { pendingLend.delete(tabId); if (jobs.has(pj.jobId)) finishErr(pj, "failed", "The Copilot window was closed"); }
  setTimeout(ensurePool, 600);
});
// After the extension is reloaded/updated, Copilot tabs that were already open keep a dead copy of worker.js (Chrome does not
// re-inject content scripts into open tabs). They still count as pool tabs, but nothing answers. Reload those once.
const healed = new Map();   // tabId -> when we last reloaded it
async function healOrphans() {
  try {
    await settingsReady;
    if (!S.cbEnabled) return;
    const cand = (await poolTabs()).filter(t => !workers.has(t.id) && !adopted.has(t.id) && t.status === "complete" && !t.discarded
      && Date.now() - (healed.get(t.id) || 0) > 5 * 60 * 1000);
    if (!cand.length) return;
    cand.forEach(activate);                                   // a live worker answers this by reconnecting
    await new Promise(r => setTimeout(r, 4000));
    for (const t of cand) {
      if (workers.has(t.id)) continue;
      healed.set(t.id, Date.now());
      log("bg", "pool tab has no live worker, reloading it", t.id);
      chrome.tabs.reload(t.id).catch(() => {});
    }
  } catch (e) { log("bg", "healOrphans failed", e && e.message); }
}

chrome.alarms.create("cb-tick", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async a => {
  if (a.name !== "cb-tick") return;
  await ensurePool();
  for (const t of await poolTabs()) if (!workers.has(t.id)) activate(t);
  await healOrphans();
});
chrome.runtime.onInstalled.addListener(() => { ensurePool(); setTimeout(healOrphans, 6000); });
chrome.runtime.onStartup.addListener(() => { ensurePool(); setTimeout(healOrphans, 6000); });
ensurePool();

// ---------------------------------------------------------------- jobs
function enqueue(port, msg) {
  const o = msg.opts || {};
  const job = {
    jobId: ++seq, port, reqId: msg.id,
    prompt: String(msg.prompt == null ? "" : msg.prompt),
    images: cleanImages(msg.images),
    stream: !!o.stream,
    timeoutMs: Math.max(5000, Math.min(600000, Number(o.timeoutMs) || 120000)),
    priority: Number(o.priority) || 0,
    retries: o.retries == null ? 1 : Math.max(0, Number(o.retries) | 0),
    tries: 0, tried: new Set(), enqueuedAt: Date.now(), startedAt: 0, tabId: null, timer: null
  };
  if (!S.cbEnabled) return reply(job, { type: "error", code: "disabled", error: "The Copilot pool is turned off. Turn it on in the extension popup (Copilot pool tab)." });
  if (!job.prompt.trim()) return reply(job, { type: "error", code: "empty", error: "Empty prompt" });
  jobs.set(job.jobId, job);
  queue.push(job);
  log("bg", "queued", `#${job.jobId} ${job.prompt.length} chars`);
  ensurePool();
  dispatch();
}

// Pictures ride along as data: URLs ({ dataUrl, name }); the worker attaches them to the Copilot message.
function cleanImages(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(im => im && typeof im.dataUrl === "string" && /^data:image\/(png|jpeg|webp);base64,/.test(im.dataUrl))
    .slice(0, 4).map((im, i) => ({ dataUrl: im.dataUrl, name: String(im.name || `capture-${i + 1}.png`).slice(0, 80) }));
}

// job.port is a real Port for callers that connected; in-process callers (lend) pass { postMessage(m) } instead.
function reply(job, m) { try { job.port.postMessage({ id: job.reqId, ...m }); } catch {} }

function dispatch() {
  if (!queue.length) return;
  queue.sort((a, b) => b.priority - a.priority || a.jobId - b.jobId);
  const ready = [...workers.entries()].filter(([id, w]) => w.state === "ready" && !lentTabs.has(id)).sort((a, b) => a[1].since - b[1].since);
  for (const [tabId, w] of ready) {
    if (!queue.length) break;
    const idx = queue.findIndex(j => !j.tried.has(tabId));
    if (idx < 0) continue;
    assign(queue.splice(idx, 1)[0], tabId, w);
  }
}

function assign(job, tabId, w) {
  clearTimeout(job.timer);
  w.state = "busy"; w.jobId = job.jobId; w.since = Date.now();
  job.tabId = tabId; job.tries++; job.tried.add(tabId); job.startedAt = Date.now();
  job.timer = setTimeout(() => onTimeout(job), job.timeoutMs);
  try { w.port.postMessage({ t: "job", jobId: job.jobId, prompt: job.prompt, images: job.images, stream: job.stream, keep: !!job.keep }); }
  catch { failOrRetry(job, "Couldn't reach the Copilot tab"); }
  log("bg", "assigned", `#${job.jobId} -> tab ${tabId}`);
}

function release(job) {
  clearTimeout(job.timer); job.timer = null;
  jobs.delete(job.jobId);
}

function finishOk(job, m) {
  const ms = Date.now() - job.startedAt, queuedMs = job.startedAt - job.enqueuedAt;
  release(job);
  recent.unshift({ at: Date.now(), ms, queuedMs, chars: (m.text || "").length, ok: true });
  if (recent.length > 30) recent.pop();
  reply(job, { type: "done", text: m.text, markdown: m.markdown, ms, queuedMs, tabId: job.tabId, imageDropped: !!m.imageDropped });
}
function finishErr(job, code, error) {
  release(job);
  recent.unshift({ at: Date.now(), ms: job.startedAt ? Date.now() - job.startedAt : 0, queuedMs: 0, chars: 0, ok: false, error });
  if (recent.length > 30) recent.pop();
  reply(job, { type: "error", code, error });
}
function failOrRetry(job, error) {
  clearTimeout(job.timer); job.timer = null;
  if (job.tries <= job.retries && !job.keep) {
    if ([...workers.keys()].every(id => job.tried.has(id))) job.tried.clear();
    job.tabId = null;
    queue.push(job);
    log("bg", "retrying", `#${job.jobId}: ${error}`);
    ensurePool(); dispatch();
  } else finishErr(job, "failed", error);
}
function onTimeout(job) {
  if (!jobs.has(job.jobId)) return;
  const w = workers.get(job.tabId);
  if (w) { try { w.port.postMessage({ t: "abort", jobId: job.jobId }); } catch {} }
  log("bg", "timeout", `#${job.jobId}`);
  finishErr(job, "timeout", "Copilot took too long to answer");
}
function cancelByPort(port) {
  for (const job of [...jobs.values()]) {
    if (job.port !== port) continue;
    const qi = queue.indexOf(job);
    if (qi >= 0) queue.splice(qi, 1);
    else { const w = workers.get(job.tabId); if (w) { try { w.port.postMessage({ t: "abort", jobId: job.jobId }); } catch {} } }
    release(job);
  }
}

// ---------------------------------------------------------------- worker ports (Copilot tabs)
chrome.runtime.onConnect.addListener(port => {
  if (port.name === "cb-worker") onWorkerPort(port);
  else if (port.name === "cb-ask") onCallerPort(port);
});

async function onWorkerPort(port) {
  const tabId = port.sender && port.sender.tab && port.sender.tab.id;
  if (tabId == null) return port.disconnect();
  const w = { port, state: "init", jobId: null, done: 0, fails: 0, lastMs: 0, since: Date.now() };
  const old = workers.get(tabId);
  if (old && old.port !== port) { try { old.port.disconnect(); } catch {} }
  workers.set(tabId, w);
  port.onMessage.addListener(m => onWorkerMsg(tabId, w, m));
  port.onDisconnect.addListener(() => {
    if (workers.get(tabId) === w) workers.delete(tabId);
    const job = w.jobId && jobs.get(w.jobId);
    if (job && job.tabId === tabId) failOrRetry(job, "The Copilot tab went away");
  });
}

function onWorkerMsg(tabId, w, m) {
  switch (m.t) {
    case "ping": break;
    case "log": log("tab" + tabId, m.m, m.d); break;
    case "state":
      if (w.state === "busy" && m.state === "ready" && w.jobId && jobs.has(w.jobId)) break; // job still running here
      w.state = m.state; w.since = Date.now();
      if (m.state === "ready") {
        w.jobId = null;
        const pj = pendingLend.get(tabId);
        if (pj) { pendingLend.delete(tabId); if (jobs.has(pj.jobId)) assign(pj, tabId, w); }
        else dispatch();
      }
      break;
    case "chunk": {
      const job = jobs.get(m.jobId);
      if (job && job.stream) reply(job, { type: "chunk", text: m.text });
      break;
    }
    case "result": {
      const job = jobs.get(m.jobId);
      if (!job) break;
      w.lastMs = Date.now() - job.startedAt;
      w.jobId = null; // this tab is finished with the job either way
      if (m.ok) { w.done++; finishOk(job, m); if (m.imageDropped) log("bg", "picture not accepted, sent text only", `#${job.jobId}`); }
      else { w.fails++; failOrRetry(job, m.error || "Copilot tab error"); }
      break;
    }
  }
}

// ---------------------------------------------------------------- caller ports (this extension's own pages / content scripts)
function onCallerPort(port) {
  port.onMessage.addListener(msg => {
    if (!msg) return;
    if (msg.type === "ask") enqueue(port, msg);
    else if (msg.type === "cancel") {
      for (const job of [...jobs.values()]) if (job.port === port && job.reqId === msg.id) {
        const qi = queue.indexOf(job);
        if (qi >= 0) queue.splice(qi, 1);
        else { const w = workers.get(job.tabId); if (w) { try { w.port.postMessage({ t: "abort", jobId: job.jobId }); } catch {} } }
        release(job);
      }
    } else if (msg.type === "status") { try { port.postMessage({ id: msg.id, type: "status", ...snapshot() }); } catch {} }
  });
  port.onDisconnect.addListener(() => cancelByPort(port));
}

function snapshot() {
  const ws = [...workers.entries()].filter(([tabId]) => !lentTabs.has(tabId))
    .map(([tabId, w]) => ({ tabId, state: w.state, done: w.done, fails: w.fails, lastMs: w.lastMs }));
  const ok = recent.filter(r => r.ok);
  return {
    settings: S, workers: ws,
    queued: queue.length, running: [...jobs.values()].filter(j => j.tabId != null && !queue.includes(j)).length,
    avgMs: ok.length ? Math.round(ok.reduce((a, r) => a + r.ms, 0) / ok.length) : 0,
    recent: recent.slice(0, 8)
  };
}

// ---------------------------------------------------------------- commands from the popup / Copilot tabs
// All bridge messages carry a "cb" field so they never collide with the rest of the extension's messages.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.cb !== "string") return;
  (async () => {
    await settingsReady;
    if (msg.cb === "whoami") {
      if (sender.tab && pendingLend.has(sender.tab.id)) return { pool: true, url: S.cbUrl };   // a fresh lent window
      if (sender.tab && lentTabs.has(sender.tab.id)) return { pool: false };                 // done: it's the person's now
      const ok = sender.tab ? await isPoolTab(sender.tab) : false;
      return { pool: ok && !!S.cbEnabled, url: S.cbUrl };
    }
    if (sender.id !== chrome.runtime.id || sender.tab) return { error: "not allowed" };
    switch (msg.cb) {
      case "status": return snapshot();
      case "adopt": await adoptedReady; adopted.add(msg.tabId); saveAdopted();
        chrome.tabs.get(msg.tabId).then(activate).catch(() => {}); return { ok: true };
      case "release": adopted.delete(msg.tabId); saveAdopted(); return { ok: true };
      case "openPool": await ensurePool(); return { ok: true };
      case "closePool": {
        const tabs = await poolTabs();
        await chrome.tabs.remove(tabs.filter(t => !adopted.has(t.id)).map(t => t.id)).catch(() => {});
        return { ok: true };
      }
      case "logs": return { logs: logs.slice(-300) };
    }
    return { error: "unknown command" };
  })().then(sendResponse, e => sendResponse({ error: String(e && e.message || e) }));
  return true;
});

// ---------------------------------------------------------------- lend: show one Copilot chat in its own window
// Used by Circle to Copilot (circle/circle-background.js, same service worker, so it calls this directly).
// Takes a warm, idle pool tab (instant), moves it into its own popup window placed at `place`, and runs the
// prompt there so the person watches the answer and can keep chatting. The pool refills itself at once, so its
// size never drops; closing the window just closes that tab. If no pool tab is free (or the pool is off) it
// opens a new Copilot window instead and runs the prompt once that page is ready.
//   place: { left, top, width, height } in screen coords (any monitor). Resolves { text, markdown, tabId, windowId, borrowed }.
async function lend({ prompt, images, place, timeoutMs }) {
  await settingsReady; await adoptedReady;
  let resolve, reject;
  const result = new Promise((res, rej) => { resolve = res; reject = rej; });
  const port = { postMessage: m => {
    if (m.type === "done") resolve({ text: m.text, markdown: m.markdown, tabId: m.tabId, imageDropped: m.imageDropped });
    else if (m.type === "error") reject(Object.assign(new Error(m.error), { code: m.code }));
  } };
  const job = {
    jobId: ++seq, port, reqId: "lend", keep: true,
    prompt: String(prompt == null ? "" : prompt), images: cleanImages(images), stream: false,
    timeoutMs: Math.max(30000, Math.min(600000, Number(timeoutMs) || 300000)),
    priority: 0, retries: 0, tries: 0, tried: new Set(), enqueuedAt: Date.now(), startedAt: 0, tabId: null, timer: null
  };
  if (!job.prompt.trim() && !job.images.length) {
    reject(Object.assign(new Error("Nothing to send"), { code: "empty" }));
    return { result };
  }
  jobs.set(job.jobId, job);
  const win = { type: "popup", focused: true, ...(place || { width: 480, height: 760 }) };
  const free = [...workers.entries()]
    .filter(([id, w]) => w.state === "ready" && !lentTabs.has(id) && !adopted.has(id) && !w.jobId)
    .sort((a, b) => a[1].since - b[1].since)[0];
  let windowId, borrowed = false;
  if (free) {
    const [tabId, w] = free;
    lentTabs.add(tabId);                                     // out of the pool before anything else can pick it
    w.state = "lent";
    try {
      const created = await chrome.windows.create({ ...win, tabId });
      windowId = created.id; borrowed = true;
      chrome.tabs.update(tabId, { active: true }).catch(() => {});
      log("bg", "lent pool tab to a window", `tab ${tabId} -> window ${windowId}`);
      assign(job, tabId, w);
    } catch (e) {
      lentTabs.delete(tabId); w.state = "ready";
      log("bg", "couldn't move pool tab, opening a new window", e && e.message);
    }
  }
  if (!borrowed) {
    try {
      const created = await chrome.windows.create({ ...win, url: S.cbUrl || DEFAULTS.cbUrl });
      windowId = created.id;
      const tabId = created.tabs && created.tabs[0] && created.tabs[0].id;
      lentTabs.add(tabId); pendingLend.set(tabId, job);
      chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
      job.timer = setTimeout(() => {
        if (pendingLend.get(tabId) !== job) return;
        pendingLend.delete(tabId);
        finishErr(job, "timeout", "Copilot didn't load in the new window (signed out?)");
      }, 60000);
      log("bg", "opened a new Copilot window for a lend", `tab ${tabId}`);
    } catch (e) { finishErr(job, "failed", "Couldn't open a Copilot window: " + (e && e.message)); }
  }
  ensurePool();                                              // refill the pool now, so its size never drops
  return { windowId, borrowed, result };
}
self.CopilotPool = { lend };
})();
