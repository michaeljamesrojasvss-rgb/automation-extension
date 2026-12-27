// Tasks data: a tree of task nodes saved under one chrome.storage.local key.
// The tree functions are pure (no page or storage access) and are unit-tested in tasks/test/.
// Only load / save / mutate touch chrome.storage.
//
// Document: { schemaVersion, tasks: [node, ...] }
// Node (every key is always present; later phases fill the empty ones):
//   id, title, notes, done, createdAt, doneAt (ISO strings, doneAt "" while open),
//   cancelled, cancelledAt  "N/A": not needed (an if-branch that didn't apply). Never done and cancelled at once.
//   note       true: a plain bullet, not a task - no tick box, not counted, no timers (titles may have several lines)
//   priority   a priority level id from the settings ("" = none), e.g. "high"
//   condition  true: an "if" step - answered Yes (its sub-tasks apply) or N/A (the whole branch is cancelled)
//   answer     "" until a condition is answered, then "yes"
//   collapsed, children [node, ...],
//   link       {app, id, label} - e.g. a Salesforce case - or null
//   timer      running timer, or null
//   autoTimer  planned timer, or null
//   askOnDone  {question, label, required} asked before it can be ticked, or null
//   template   id of the task template this task was added from ("" = none); lets the template be updated from it
//   history    [{at, kind, what}]
globalThis.TaskStore = globalThis.TaskStore || (() => {
  const STORAGE_KEY = "tasks";
  const SCHEMA_VERSION = 1;

  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

  function defaults() {
    return {
      id: "", title: "", notes: "", done: false, createdAt: "", doneAt: "",
      cancelled: false, cancelledAt: "", condition: false, answer: "", priority: "", note: false,
      collapsed: false, children: [],
      link: null, timer: null, autoTimer: null, askOnDone: null, template: "", history: []
    };
  }

  // A title as kept: spaces and blank lines at the ends go, Tab characters stay (a title may start or end with one).
  const cleanTitle = title => String(title ?? "").replace(/^[^\S\t]+|[^\S\t]+$/g, "");

  function newNode(title, now = new Date(), id = newId()) {
    return Object.assign(defaults(), { id, title: cleanTitle(title), createdAt: now.toISOString() });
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
        node.cancelled = !!node.cancelled && !node.done;
        if (!node.cancelled) node.cancelledAt = "";
        node.condition = !!node.condition;
        node.priority = typeof node.priority === "string" ? node.priority : "";
        node.note = !!node.note;
        node.answer = node.answer === "yes" ? "yes" : "";
        node.template = typeof node.template === "string" ? node.template : "";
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

  // fold: ticking folds the sub-tasks away, un-ticking shows them (the "fold when done" setting).
  function setDone(doc, id, done, now = new Date(), fold = false) {
    const f = find(doc, id);
    if (!f) return false;
    f.node.done = !!done;
    f.node.doneAt = done ? now.toISOString() : "";
    if (done) { f.node.cancelled = false; f.node.cancelledAt = ""; }
    if (fold && f.node.children.length) f.node.collapsed = !!done;
    return true;
  }

  // Turns a task into a note (a plain bullet) or back. A note is never done / N/A / a condition, and has no timers.
  function setNote(doc, id, on) {
    const f = find(doc, id);
    if (!f) return false;
    const n = f.node;
    n.note = !!on;
    if (on) Object.assign(n, { done: false, doneAt: "", cancelled: false, cancelledAt: "", condition: false, answer: "", timer: null, autoTimer: null });
    return true;
  }

  // A task and everything under it as plain text, for the clipboard:
  //   Case 123
  //   - [x] Call the provider
  //     - [ ] 2nd attempt
  //   - A note (notes have no mark)
  // marks: false leaves out [x] / [ ] / [N/A]. Extra lines of a title are indented under it.
  function outlineText(node, marks = true) {
    const mark = n => !marks || n.note ? "" : n.cancelled ? "[N/A] " : n.done ? "[x] " : "[ ] ";
    const lines = [];
    const add = (n, depth) => {
      const lead = depth === 0 ? "" : "  ".repeat(depth - 1) + "- " + mark(n);
      const [first, ...rest] = String(n.title).split("\n");
      lines.push(lead + first);
      rest.forEach(l => lines.push(" ".repeat(lead.length) + l));
      n.children.forEach(c => add(c, depth + 1));
    };
    add(node, 0);
    return lines.join("\n");
  }

  // Priority level id from the settings, or "" for none.
  function setPriority(doc, id, level) {
    const f = find(doc, id);
    if (!f) return false;
    f.node.priority = String(level || "");
    return true;
  }

  // N/A on: not done, and its sub-tasks fold away. N/A off: open again, sub-tasks shown.
  function setCancelled(doc, id, cancelled, now = new Date()) {
    const f = find(doc, id);
    if (!f) return false;
    const n = f.node;
    n.cancelled = !!cancelled;
    n.cancelledAt = cancelled ? now.toISOString() : "";
    if (cancelled) { n.done = false; n.doneAt = ""; n.answer = ""; }   // an N/A condition is unanswered again
    if (n.children.length) n.collapsed = !!cancelled || (n.condition && !n.answer);
    return true;
  }

  // Makes a task an "if" step (or a normal one again). An unanswered condition keeps its sub-tasks folded.
  function setCondition(doc, id, on) {
    const f = find(doc, id);
    if (!f) return false;
    f.node.condition = !!on;
    f.node.answer = "";
    if (on && f.node.children.length && !f.node.done) f.node.collapsed = true;
    return true;
  }

  // Answers a condition: "yes" (its sub-tasks apply, shown) or "" (unanswered again, folded).
  function answer(doc, id, value) {
    const f = find(doc, id);
    if (!f || !f.node.condition) return false;
    const n = f.node;
    n.answer = value === "yes" ? "yes" : "";
    if (n.answer) { n.cancelled = false; n.cancelledAt = ""; }
    if (n.children.length) n.collapsed = !n.answer;
    return true;
  }

  // The state fields, to put back with restoreState (undo).
  const STATE_KEYS = ["done", "doneAt", "cancelled", "cancelledAt", "answer", "collapsed"];
  function stateOf(doc, id) {
    const f = find(doc, id);
    return f ? Object.fromEntries(STATE_KEYS.map(k => [k, f.node[k]])) : null;
  }
  function restoreState(doc, id, state) {
    const f = find(doc, id);
    if (!f || !state) return false;
    STATE_KEYS.forEach(k => { if (k in state) f.node[k] = state[k]; });
    return true;
  }

  // Done or N/A: nothing more to do.
  const isClosed = n => !!(n.done || n.cancelled);


  function setTitle(doc, id, title) {
    const f = find(doc, id);
    if (!f || !String(title ?? "").trim()) return false;
    f.node.title = cleanTitle(title);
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

  // ---- nesting (Workflowy-style) ----
  // Top-level done tasks are shown apart (Completed), so at the top level "the task above / below"
  // means the nearest one that is in the same section (same done state). Sub-tasks stay in place.
  function neighbourIndex(doc, f, dir) {
    for (let i = f.index + dir; i >= 0 && i < f.list.length; i += dir)
      if (f.list !== doc.tasks || isClosed(f.list[i]) === isClosed(f.node)) return i;
    return -1;
  }

  function parentOf(doc, id) {
    const f = find(doc, id);
    return f && f.list !== doc.tasks ? findParent(doc, f.list) : null;
  }

  // Adds a sub-task at the end of a task's sub-tasks and expands the task.
  function addChild(doc, parentId, title, now = new Date(), id) {
    const p = find(doc, parentId);
    if (!p || !String(title ?? "").trim()) return null;
    const node = newNode(title, now, id);
    p.node.children.push(node);
    p.node.collapsed = false;
    return node;
  }

  // Adds a ready-made task (e.g. from a template): at the top, or as the last sub-task of parentId.
  function addNode(doc, node, parentId = "") {
    if (!node || !node.id) return null;
    if (!parentId) { doc.tasks.unshift(node); return node; }
    const p = find(doc, parentId);
    if (!p) return null;
    p.node.children.push(node);
    p.node.collapsed = false;
    return node;
  }

  // Adds a task right below another one, at the same level.
  function addAfter(doc, siblingId, title, now = new Date(), id) {
    const s = find(doc, siblingId);
    if (!s || !String(title ?? "").trim()) return null;
    const node = newNode(title, now, id);
    s.list.splice(s.index + 1, 0, node);
    return node;
  }

  // Makes a task the last sub-task of the task above it. False when there is none above.
  function indent(doc, id) {
    const f = find(doc, id);
    if (!f) return false;
    const i = neighbourIndex(doc, f, -1);
    if (i < 0) return false;
    const target = f.list[i];
    f.list.splice(f.index, 1);
    target.children.push(f.node);
    target.collapsed = false;
    return true;
  }

  // Moves a sub-task out one level, to just below its parent. False at the top level.
  function outdent(doc, id) {
    const f = find(doc, id);
    if (!f || f.list === doc.tasks) return false;
    const parent = findParent(doc, f.list);
    f.list.splice(f.index, 1);
    const p = find(doc, parent.id);
    p.list.splice(p.index + 1, 0, f.node);
    return true;
  }

  // Swaps a task with the one above (dir -1) or below (dir 1) at the same level.
  function move(doc, id, dir) {
    const f = find(doc, id);
    if (!f) return false;
    const i = neighbourIndex(doc, f, dir < 0 ? -1 : 1);
    if (i < 0) return false;
    [f.list[f.index], f.list[i]] = [f.list[i], f.list[f.index]];
    return true;
  }

  // True when b is a or is somewhere under a.
  function isInside(doc, a, b) {
    const f = find(doc, a);
    return !!f && (a === b || !!find({ tasks: f.node.children }, b));
  }

  // Drag and drop: puts a task "before" / "after" another one, or "inside" it (last sub-task).
  function moveTo(doc, id, targetId, where) {
    if (!find(doc, id) || !find(doc, targetId) || isInside(doc, id, targetId)) return false;
    if (!["before", "after", "inside"].includes(where)) return false;
    const f = find(doc, id);
    f.list.splice(f.index, 1);
    const t = find(doc, targetId);
    if (where === "inside") { t.node.children.push(f.node); t.node.collapsed = false; }
    else t.list.splice(t.index + (where === "after" ? 1 : 0), 0, f.node);
    return true;
  }

  function setCollapsed(doc, id, collapsed) {
    const f = find(doc, id);
    if (!f) return false;
    f.node.collapsed = !!collapsed;
    return true;
  }

  // Direct sub-tasks: how many there are and how many are done.
  // Direct sub-tasks (notes left out): how many, how many done, how many N/A. "Finished" = every one done or N/A.
  const childCount = node => {
    const tasks = node.children.filter(c => !c.note);
    return { done: tasks.filter(c => c.done).length, na: tasks.filter(c => c.cancelled).length, total: tasks.length };
  };

  // Number of tasks under a node, at any depth.
  const countUnder = node => node.children.reduce((s, c) => s + 1 + countUnder(c), 0);

  // The chain from the top down to a node: [top, ..., node]. Empty when not found.
  function pathTo(doc, id) {
    const walk = (list, trail) => {
      for (const n of list) {
        if (n.id === id) return [...trail, n];
        const r = walk(n.children, [...trail, n]);
        if (r) return r;
      }
      return null;
    };
    return walk(doc.tasks, []) || [];
  }

  // ---- page links: a task connected to a web page, link = { app: "url", id: <url>, label: <page title> } ----
  const URL_APP = "url";

  // A URL as stored and compared: no #fragment, no trailing slash. "" when it isn't a web address.
  function cleanUrl(url) {
    let u;
    try { u = new URL(String(url ?? "")); } catch { return ""; }
    if (!/^(https?|file):$/.test(u.protocol)) return "";
    u.hash = "";
    return u.origin + u.pathname.replace(/\/+$/, "") + u.search;
  }

  // Same page when the address matches without the ?query part, and the queries match or one has none
  // (so "/Case/500x/view" matches "/Case/500x/view?ws=1", but "?id=1" never matches "?id=2").
  function sameUrl(a, b) {
    const ca = cleanUrl(a), cb = cleanUrl(b);
    if (!ca || !cb) return false;
    if (ca === cb) return true;
    const [pa, qa = ""] = ca.split("?"), [pb, qb = ""] = cb.split("?");
    return pa === pb && (!qa || !qb);
  }

  const urlOf = node => node && node.link && node.link.app === URL_APP ? node.link.id : "";

  // The task connected to a page: an exact address match first, then a looser one; open tasks before done ones.
  function findByUrl(doc, url) {
    if (!cleanUrl(url)) return null;
    const all = [];
    const walk = list => list.forEach(n => { if (urlOf(n)) all.push(n); walk(n.children); });
    walk(doc.tasks);
    const rank = n => (cleanUrl(urlOf(n)) === cleanUrl(url) ? 0 : 2) + (n.done ? 1 : 0);
    return all.filter(n => sameUrl(urlOf(n), url)).sort((a, b) => rank(a) - rank(b))[0] || null;
  }

  // Connects a task to a page (url "" disconnects it). One task per page: any other task
  // connected to that same page is disconnected.
  function setPageLink(doc, id, url, label = "") {
    const f = find(doc, id);
    if (!f) return false;
    const clean = cleanUrl(url);
    if (url && !clean) return false;
    if (clean) {
      const walk = list => list.forEach(n => { if (n !== f.node && sameUrl(urlOf(n), clean)) n.link = null; walk(n.children); });
      walk(doc.tasks);
    }
    f.node.link = clean ? { app: URL_APP, id: clean, label: String(label || "") } : null;
    return true;
  }

  // A new top-level task connected to a page, titled after the page.
  function addPageTask(doc, url, title, now = new Date(), id) {
    const clean = cleanUrl(url);
    if (!clean) return null;
    const node = addTask(doc, String(title || "").trim() || clean, now, id);
    setPageLink(doc, node.id, clean, title);
    return node;
  }

  // Top-level tasks: open ones in their order, then closed ones (done or N/A), most recently closed first.
  function split(doc) {
    const when = n => n.doneAt || n.cancelledAt || "";
    const open = doc.tasks.filter(n => !isClosed(n));
    const closed = doc.tasks.filter(isClosed).sort((a, b) => when(b).localeCompare(when(a)));
    return { open, done: closed, closed };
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

  return {
    STORAGE_KEY, SCHEMA_VERSION, newDoc, newNode, cleanTitle, normalize, find, addTask, setDone, setTitle, removeTask, restore,
    parentOf, addChild, addAfter, addNode, indent, outdent, move, isInside, moveTo, setCollapsed, childCount, countUnder,
    setCancelled, setCondition, answer, setPriority, setNote, outlineText, stateOf, restoreState, isClosed,
    pathTo, cleanUrl, sameUrl, urlOf, findByUrl, setPageLink, addPageTask,
    split, load, save, mutate, onChange
  };
})();
if (typeof module !== "undefined") module.exports = globalThis.TaskStore;
