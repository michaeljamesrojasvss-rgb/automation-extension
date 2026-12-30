// A stand-in for the chrome.* APIs so tasks.html runs as a plain page in a real browser (used by the *.check.js files).
// Passed to page.addInitScript, so it must not use anything from this file's scope.
// seed: the tasks, or { tasks, extra } where extra is more chrome.storage.local keys (e.g. pageVars).
function stub(seed) {
  const list = Array.isArray(seed) ? seed : seed.tasks;
  // the tasks as one saved list (the page's IndexedDB is left alone here; the real-extension checks cover it)
  const store = Object.assign({ tasks: { schemaVersion: 1, tasks: list }, tasksStorageMode: { mode: "storage" } }, Array.isArray(seed) ? {} : seed.extra || {});
  const listeners = [];
  const ev = () => ({ addListener() {}, removeListener() {}, hasListener: () => false });         // events that never fire here
  const storageEv = () => ({ addListener: f => listeners.push(f), removeListener() {}, hasListener: () => false });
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
  // seed.tabs: open browser tabs ({ id, url, title, active }) for tabs.query; window.__tabsMade collects tabs.create calls.
  const openTabs = (!Array.isArray(seed) && seed.tabs) || [];
  window.__tabsMade = [];
  const query = q => openTabs.filter(t => !(q && q.active) || t.active).map(t => Object.assign({ windowId: 1 }, t));
  // chrome.storage.session: its own area, with its own change events
  const sstore = {};
  const session = {
    get: (keys, cb) => { const out = {}; (typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || sstore)).forEach(k => { if (k in sstore) out[k] = JSON.parse(JSON.stringify(sstore[k])); }); if (cb) cb(out); return Promise.resolve(out); },
    set: (obj, cb) => {
      const changes = {};
      for (const [k, v] of Object.entries(obj)) { changes[k] = { oldValue: sstore[k], newValue: v }; sstore[k] = JSON.parse(JSON.stringify(v)); }
      setTimeout(() => listeners.forEach(f => f(changes, "session")), 0);
      if (cb) cb(); return Promise.resolve();
    },
    remove: (k, cb) => { delete sstore[k]; if (cb) cb(); return Promise.resolve(); }
  };
  const storage = { local, sync: local, session, onChanged: storageEv() };
  // made once, so a check can replace a function on them (e.g. chrome.runtime.sendMessage)
  const runtime = new Proxy({ getURL: p => new URL("../" + String(p).replace(/^\//, ""), location.href).href, lastError: undefined, id: "test" }, { get: (o, kk) => kk in o ? o[kk] : kk.startsWith("on") ? ev() : deep() });
  const tabs = new Proxy({}, { get: (t, k) => k.startsWith("on") ? ev() : k === "query" ? (q, cb) => { const r = query(q); if (cb) cb(r); return Promise.resolve(r); }
    : k === "connect" ? () => ({ onDisconnect: ev(), onMessage: ev(), postMessage() {}, disconnect() {} })
    : k === "create" ? async o => { window.__tabsMade.push(o.url); return { id: 99 }; } : deep() });
  const windows = new Proxy({}, { get: (t, k) => k.startsWith("on") ? ev() : k === "getCurrent" ? async () => ({ id: 1 }) : deep() });
  window.chrome = new Proxy({}, {
    get: (t, k) => k === "commands" ? { getAll: async () => [] } : k === "storage" ? storage : k === "tabs" ? tabs : k === "windows" ? windows
      : k === "runtime" ? runtime
      : deep()
  });
}

module.exports = { stub };
