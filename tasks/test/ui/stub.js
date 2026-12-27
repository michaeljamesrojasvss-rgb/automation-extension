// A stand-in for the chrome.* APIs so tasks.html runs as a plain page in a real browser (used by the *.check.js files).
// Passed to page.addInitScript, so it must not use anything from this file's scope.
// seed: the tasks, or { tasks, extra } where extra is more chrome.storage.local keys (e.g. pageVars).
function stub(seed) {
  const list = Array.isArray(seed) ? seed : seed.tasks;
  const store = Object.assign({ tasks: { schemaVersion: 1, tasks: list } }, Array.isArray(seed) ? {} : seed.extra || {});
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

module.exports = { stub };
