// Tasks data: a tree of task nodes saved under one chrome.storage.local key.
// The tree functions are pure (no page or storage access) and are unit-tested in tasks/test/.
// Only load / save / mutate touch chrome.storage.
//
// Document: { schemaVersion, tasks: [node, ...] }
// Node (every key is always present; later phases fill the empty ones):
//   id, title, notes, done, createdAt, doneAt (ISO strings, doneAt "" while open),
//   collapsed, children [node, ...],
//   link       {app, id, label} - e.g. a Salesforce case - or null
//   timer      running timer, or null
//   autoTimer  planned timer, or null
//   askOnDone  {question, label, required} asked before it can be ticked, or null
//   history    [{at, kind, what}]
globalThis.TaskStore = globalThis.TaskStore || (() => {
  const STORAGE_KEY = "tasks";
  const SCHEMA_VERSION = 1;

  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

  function defaults() {
    return {
      id: "", title: "", notes: "", done: false, createdAt: "", doneAt: "",
      collapsed: false, children: [],
      link: null, timer: null, autoTimer: null, askOnDone: null, history: []
    };
  }

  function newNode(title, now = new Date(), id = newId()) {
    return Object.assign(defaults(), { id, title: String(title).trim(), createdAt: now.toISOString() });
  }

  const newDoc = () => ({ schemaVersion: SCHEMA_VERSION, tasks: [] });

  // Any stored value (missing, older, hand-edited) -> a valid document. Unknown keys are kept.
  function normalize(raw) {
    const doc = newDoc();
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.tasks)) return doc;
    const seen = new Set();
    const fix = list => (Array.isArray(list) ? list : [])
      .filter(n => n && typeof n === "object")
      .map(n => {
        const node = Object.assign(defaults(), n);
        if (!node.id || typeof node.id !== "string" || seen.has(node.id)) node.id = newId();
        seen.add(node.id);
        node.title = String(node.title ?? "");
        node.notes = String(node.notes ?? "");
        node.done = !!node.done;
        node.collapsed = !!node.collapsed;
        if (!Array.isArray(node.history)) node.history = [];
        node.children = fix(node.children);
        return node;
      });
    doc.tasks = fix(raw.tasks);
    return doc;
  }

  // Finds a node anywhere in the tree -> { node, list, index } or null
  function find(doc, id) {
    const walk = list => {
      for (let i = 0; i < list.length; i++) {
        if (list[i].id === id) return { node: list[i], list, index: i };
        const r = walk(list[i].children);
        if (r) return r;
      }
      return null;
    };
    return walk(doc.tasks);
  }

  // Adds a top-level task at the top of the list. Returns the new node, or null for an empty title.
  function addTask(doc, title, now = new Date(), id) {
    if (!String(title ?? "").trim()) return null;
    const node = newNode(title, now, id);
    doc.tasks.unshift(node);
    return node;
  }

  function setDone(doc, id, done, now = new Date()) {
    const f = find(doc, id);
    if (!f) return false;
    f.node.done = !!done;
    f.node.doneAt = done ? now.toISOString() : "";
    return true;
  }

  function setTitle(doc, id, title) {
    const f = find(doc, id);
    if (!f || !String(title ?? "").trim()) return false;
    f.node.title = String(title).trim();
    return true;
  }

  // Removes a node (and everything under it). Returns { node, parentId, index } for undo, or null.
  function removeTask(doc, id) {
    const f = find(doc, id);
    if (!f) return null;
    f.list.splice(f.index, 1);
    const parent = doc.tasks === f.list ? null : findParent(doc, f.list);
    return { node: f.node, parentId: parent ? parent.id : null, index: f.index };
  }

  function findParent(doc, childList) {
    const walk = list => {
      for (const n of list) {
        if (n.children === childList) return n;
        const r = walk(n.children);
        if (r) return r;
      }
      return null;
    };
    return walk(doc.tasks);
  }

  // Puts back what removeTask returned.
  function restore(doc, removed) {
    if (!removed || !removed.node) return false;
    const parent = removed.parentId ? find(doc, removed.parentId) : null;
    const list = parent ? parent.node.children : doc.tasks;
    list.splice(Math.min(removed.index, list.length), 0, removed.node);
    return true;
  }

  // What the list shows: open tasks in their order, then done ones, most recently done first.
  function split(doc) {
    const open = doc.tasks.filter(n => !n.done);
    const done = doc.tasks.filter(n => n.done).sort((a, b) => (b.doneAt || "").localeCompare(a.doneAt || ""));
    return { open, done };
  }

  // ---- storage ----
  async function load() {
    const d = await chrome.storage.local.get(STORAGE_KEY);
    return normalize(d[STORAGE_KEY]);
  }
  const save = doc => chrome.storage.local.set({ [STORAGE_KEY]: doc });

  // Reads the latest copy, changes it and saves it, so several open views don't overwrite each other.
  async function mutate(fn) {
    const doc = await load();
    const result = fn(doc);
    await save(doc);
    return result;
  }

  // Calls fn(doc) whenever the saved tasks change (in any view).
  function onChange(fn) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[STORAGE_KEY]) fn(normalize(changes[STORAGE_KEY].newValue));
    });
  }

  return { STORAGE_KEY, SCHEMA_VERSION, newDoc, newNode, normalize, find, addTask, setDone, setTitle, removeTask, restore, split, load, save, mutate, onChange };
})();
if (typeof module !== "undefined") module.exports = globalThis.TaskStore;
