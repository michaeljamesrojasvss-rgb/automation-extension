// Tasks kept in IndexedDB, one record per task (used by tasks-store.js).
// Before v4.38 the whole list was one chrome.storage.local item: every change read and wrote all of it (5 MB with
// 13,000 tasks: 1.4 s a change) and Chrome handed all of it, twice, to every open view. Now a change writes only the
// tasks it touched (well under a millisecond), and other views get just those tasks through a small notice.
//
// A record is a task without its sub-tasks, plus where it sits:
//   parent  id of the task it is under ("" = top level)
//   pos     a number: sub-tasks of one parent are shown in pos order. Moving or adding a task gives it a number
//           between its new neighbours, so the tasks around it keep theirs and aren't written again.
// The "meta" record holds rev (one more for every saved change), when the tasks were moved here and from where.
// The "archive" store holds the archive of old closed tasks as one value (it is read and written as a whole).
//
// The functions down to "IndexedDB" are pure (unit-tested in tasks/test/tasks-db.test.js).
globalThis.TaskDB = globalThis.TaskDB || (() => {
  const DB = { name: "tasks", version: 1, tasks: "tasks", meta: "meta", archive: "archive", metaKey: "meta", archiveKey: "doc" };
  const ROOT = "";
  const POS_STEP = 1;                            // gap between the numbers of tasks given fresh ones, in order

  // ---- records <-> tree ----
  // The tree -> Map id -> record (in tree order).
  function flatten(doc) {
    const out = new Map();
    const walk = (list, parent) => list.forEach((n, i) => {
      const { children, ...own } = n;
      out.set(n.id, Object.assign(own, { parent, pos: i }));
      walk(children || [], n.id);
    });
    walk(doc.tasks || [], ROOT);
    return out;
  }

  // Records (any order) -> { tasks: [...] } with children in pos order. A task whose parent is gone goes to the top
  // level (nothing is lost); a loop of parents is cut the same way.
  function build(records) {
    const kids = new Map();
    const byId = new Map();
    for (const r of records) byId.set(r.id, r);
    for (const r of records) {
      let p = r.parent && byId.has(r.parent) && r.parent !== r.id ? r.parent : ROOT;
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(r);
    }
    for (const list of kids.values()) list.sort((a, b) => a.pos - b.pos || (a.id < b.id ? -1 : 1));
    const placed = new Set();
    const make = parent => (kids.get(parent) || []).filter(r => !placed.has(r.id) && placed.add(r.id)).map(r => {
      const { parent: _p, pos: _q, ...own } = r;
      return Object.assign(own, { children: make(r.id) });
    });
    const tasks = make(ROOT);
    for (const r of records) {                   // left over: their parents point at each other in a loop
      if (placed.has(r.id)) continue;
      placed.add(r.id);
      const { parent: _p, pos: _q, ...own } = r;
      tasks.push(Object.assign(own, { children: make(r.id) }));
    }
    return { tasks };
  }

  // Order numbers for one list of sub-tasks: each keeps its old number when it is still in order, the others get a
  // number between their neighbours. old: Map id -> previous record. -> array of numbers, in list order.
  function positions(ids, parent, old) {
    const was = ids.map(id => { const r = old.get(id); return r && r.parent === parent && Number.isFinite(r.pos) ? r.pos : null; });
    let inOrder = true;                          // the usual case: nothing moved here
    for (let k = 0; k < was.length && inOrder; k++) if (was[k] === null || (k > 0 && !(was[k] > was[k - 1]))) inOrder = false;
    if (inOrder) return was;
    // keep the longest run of old numbers that are still in order (the rest moved)
    const keep = longestIncreasing(was);
    const out = new Array(ids.length);
    for (let i = 0; i < ids.length; i++) if (keep.has(i)) out[i] = was[i];
    let i = 0;
    while (i < ids.length) {
      if (keep.has(i)) { i++; continue; }
      let j = i;
      while (j < ids.length && !keep.has(j)) j++;        // ids i..j-1 need numbers between out[i-1] and out[j]
      const lo = i > 0 ? out[i - 1] : null, hi = j < ids.length ? out[j] : null;
      const n = j - i;
      for (let k = 0; k < n; k++) {
        out[i + k] = lo === null && hi === null ? k * POS_STEP
          : lo === null ? hi - (n - k) * POS_STEP
          : hi === null ? lo + (k + 1) * POS_STEP
          : lo + (hi - lo) * (k + 1) / (n + 1);
      }
      i = j;
    }
    // numbers worn too fine to tell apart: number the whole list afresh
    for (let k = 1; k < out.length; k++) if (!(out[k] > out[k - 1])) return ids.map((_, x) => x * POS_STEP);
    return out;
  }
  // Indexes of the longest strictly increasing run of the numbers (nulls never count).
  function longestIncreasing(a) {
    const tails = [], tailIdx = [], prev = new Array(a.length).fill(-1);
    for (let i = 0; i < a.length; i++) {
      const v = a[i];
      if (v === null) continue;
      let lo = 0, hi = tails.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (tails[m] < v) lo = m + 1; else hi = m; }
      tails[lo] = v; tailIdx[lo] = i;
      prev[i] = lo > 0 ? tailIdx[lo - 1] : -1;
    }
    const keep = new Set();
    for (let i = tails.length ? tailIdx[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(i);
    return keep;
  }

  // What to write after a change: the tree as it is now against the records as saved.
  //   saved: Map id -> record, sigs: Map id -> its JSON as saved
  // -> { puts: [record], dels: [id], records: Map (all, as now), sigs: Map }
  function diff(doc, saved, sigs) {
    const records = new Map(), newSigs = new Map(), puts = [];
    const walk = (list, parent) => {
      const pos = positions(list.map(n => n.id), parent, saved);
      list.forEach((n, i) => {
        const { children, ...own } = n;
        const rec = Object.assign(own, { parent, pos: pos[i] });
        const json = JSON.stringify(rec);
        records.set(n.id, rec);
        newSigs.set(n.id, json);
        if (sigs.get(n.id) !== json) puts.push(rec);
        walk(children || [], n.id);
      });
    };
    walk(doc.tasks || [], ROOT);
    const dels = [];
    for (const id of saved.keys()) if (!records.has(id)) dels.push(id);
    return { puts, dels, records, sigs: newSigs };
  }

  // ---- IndexedDB ----
  let opening = null;
  function open() {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const q = indexedDB.open(DB.name, DB.version);
      q.onupgradeneeded = () => {
        const db = q.result;
        if (!db.objectStoreNames.contains(DB.tasks)) db.createObjectStore(DB.tasks, { keyPath: "id" });
        if (!db.objectStoreNames.contains(DB.meta)) db.createObjectStore(DB.meta);
        if (!db.objectStoreNames.contains(DB.archive)) db.createObjectStore(DB.archive);
      };
      q.onsuccess = () => {
        const db = q.result;
        db.onversionchange = () => { db.close(); opening = null; };
        db.onclose = () => { opening = null; };
        resolve(db);
      };
      q.onerror = () => { opening = null; reject(q.error); };
      q.onblocked = () => console.warn("Tasks: the task database is held open by an older copy");
    });
    return opening;
  }
  // One transaction: fn(stores) queues the requests; resolves with what fn returned (requests read once done).
  async function tx(names, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(names, mode);
      const stores = Object.fromEntries(names.map(n => [n, t.objectStore(n)]));
      const out = fn(stores);
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error("Tasks: saving was stopped"));
    });
  }
  const valueOf = req => req && "result" in req ? req.result : undefined;

  async function readMeta() {
    const r = await tx([DB.meta], "readonly", s => s[DB.meta].get(DB.metaKey));
    return valueOf(r) || null;
  }
  // Everything at once: { meta, records }
  async function readAll() {
    const r = await tx([DB.tasks, DB.meta], "readonly", s => ({ records: s[DB.tasks].getAll(), meta: s[DB.meta].get(DB.metaKey) }));
    return { meta: valueOf(r.meta) || null, records: valueOf(r.records) || [] };
  }
  // Writes the changed tasks, removes the gone ones and saves meta, all or nothing.
  function write(puts, dels, meta) {
    return tx([DB.tasks, DB.meta], "readwrite", s => {
      for (const r of puts) s[DB.tasks].put(r);
      for (const id of dels) s[DB.tasks].delete(id);
      s[DB.meta].put(meta, DB.metaKey);
    });
  }
  // Replaces every task (moving the tasks in, or starting again).
  function replaceAll(records, meta) {
    return tx([DB.tasks, DB.meta], "readwrite", s => {
      s[DB.tasks].clear();
      for (const r of records) s[DB.tasks].put(r);
      s[DB.meta].put(meta, DB.metaKey);
    });
  }
  async function readArchive() {
    const r = await tx([DB.archive], "readonly", s => s[DB.archive].get(DB.archiveKey));
    return valueOf(r);
  }
  const writeArchive = doc => tx([DB.archive], "readwrite", s => { s[DB.archive].put(doc, DB.archiveKey); });
  // Empties the database (after the tasks were moved back to the old single list).
  const clear = () => tx([DB.tasks, DB.meta, DB.archive], "readwrite", s => { Object.values(s).forEach(st => st.clear()); });
  const available = () => typeof indexedDB !== "undefined" && !!indexedDB;

  return { DB, ROOT, flatten, build, positions, diff, available, open, readMeta, readAll, write, replaceAll, readArchive, writeArchive, clear };
})();
if (typeof module !== "undefined") module.exports = globalThis.TaskDB;
