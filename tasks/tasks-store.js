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
  // Closed tasks from long ago live apart, so every change and every open view only handles the tasks in use.
  // Same shape as the tasks: { schemaVersion, tasks: [node, ...] } (closed top-level tasks, newest closed first).
  const ARCHIVE_KEY = "tasksArchive";
  // A copy of the tasks as they were before anything was first archived or trimmed (kept, never overwritten).
  const BACKUP_KEY = "tasksBackup";
  // How many tasks the archive holds, kept apart so a view can say so without reading the archive: { count }.
  const ARCHIVE_INFO_KEY = "tasksArchiveInfo";
  const normArchiveInfo = v => ({ count: v && Number.isFinite(v.count) && v.count > 0 ? Math.floor(v.count) : 0 });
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

  // ---- page links: a task connected to a web page ----
  // link = { app: "url", id: <address>, label: <page title>, match?, hash? }
  //   match absent / "exact": that page (see sameUrl).
  //   match "under": that address and every page under it, on path boundaries (/aaa matches /aaa and /aaa/x, not /aaaz).
  //   match "pattern": id is a pattern where * stands for any text, like "abc.com/aaa/*" or "*.abc.com/report*".
  //   hash: a #part to match too (only when matching the #part is turned on in Settings).
  // opts (from the Tasks settings): { ignoreQuery: compare addresses without their ?query, ignoreHash: never compare the #part }.
  const URL_APP = "url";
  const MATCHES = ["exact", "under", "pattern"];
  const DEFAULT_LINK_OPTS = { ignoreQuery: false, ignoreHash: true };
  const linkOpts = o => Object.assign({}, DEFAULT_LINK_OPTS, o || {});

  // A URL as stored and compared: no #fragment, no trailing slash. "" when it isn't a web address.
  function cleanUrl(url) {
    let u;
    try { u = new URL(String(url ?? "")); } catch { return ""; }
    if (!/^(https?|file):$/.test(u.protocol)) return "";
    u.hash = "";
    return u.origin + u.pathname.replace(/\/+$/, "") + u.search;
  }

  // An address typed without "https://" gets it ("abc.com/aaa" -> "https://abc.com/aaa").
  const withScheme = text => {
    const t = String(text ?? "").trim();
    return !t || /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : "https://" + t.replace(/^\/+/, "");
  };
  const hashOf = url => { try { const h = new URL(String(url ?? "")).hash; return h.length > 1 ? h : ""; } catch { return ""; } };

  // Same page when the address matches without the ?query part, and the queries match or one has none
  // (so "/Case/500x/view" matches "/Case/500x/view?ws=1", but "?id=1" never matches "?id=2").
  function sameUrl(a, b, opts) {
    const o = linkOpts(opts);
    const ca = cleanUrl(a), cb = cleanUrl(b);
    if (!ca || !cb) return false;
    if (ca === cb) return true;
    const [pa, qa = ""] = ca.split("?"), [pb, qb = ""] = cb.split("?");
    return pa === pb && (o.ignoreQuery || !qa || !qb);
  }

  const matchOf = link => MATCHES.includes(link && link.match) ? link.match : "exact";
  const urlOf = node => node && node.link && node.link.app === URL_APP ? node.link.id : "";
  const linkOf = node => node && node.link && node.link.app === URL_APP ? node.link : null;

  // A "*" pattern -> { scheme, re, hasQuery, hasHash }, or null when it can't be one. The scheme may be left out
  // (then http and https both count). A pattern ending in "/*" also matches the address before it.
  function compilePattern(text, opts) {
    const o = linkOpts(opts);
    let t = String(text ?? "").trim();
    if (!t) return null;
    let scheme = "";
    const m = t.match(/^([a-z][a-z0-9+.-]*):\/\//i);
    if (m) { scheme = m[1].toLowerCase(); t = t.slice(m[0].length); if (!/^(https?|file)$/.test(scheme)) return null; }
    if (o.ignoreHash) t = t.replace(/#.*$/, "");
    if (o.ignoreQuery) t = t.replace(/\?[^#]*/, "");
    const slash = t.indexOf("/");
    const host = (slash < 0 ? t : t.slice(0, slash)).toLowerCase();
    if (!host && scheme !== "file") return null;
    let rest = slash < 0 ? "" : t.slice(slash);
    const tail = /\/\*$/.test(rest.split(/[?#]/)[0]) && !/[?#]/.test(rest);
    if (tail) rest = rest.slice(0, -2);
    rest = rest.replace(/^([^?#]*?)\/+(?=$|[?#])/, "$1");       // no trailing slash, like cleanUrl
    const esc = s => s.split("*").map(p => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
    const src = esc(host) + esc(rest) + (tail ? "(?:/.*)?" : "");
    return { scheme, re: new RegExp("^" + src + "$"), hasQuery: /\?/.test(t), hasHash: /#/.test(t) };
  }

  // Does a page address count for this link? (the rule the link's match mode picks)
  function linkMatches(link, url, opts) {
    if (!link || link.app !== URL_APP) return false;
    const o = linkOpts(opts);
    const page = cleanUrl(url);
    if (!page) return false;
    const mode = matchOf(link);
    if (mode === "pattern") {
      const p = compilePattern(link.id, o);
      if (!p) return false;
      const u = new URL(url);
      if (p.scheme ? u.protocol !== p.scheme + ":" : !/^https?:$/.test(u.protocol)) return false;
      const path = u.pathname.replace(/\/+$/, "");
      const subject = u.host + path + (p.hasQuery ? u.search : "") + (p.hasHash ? u.hash : "");
      return p.re.test(subject);
    }
    if (!o.ignoreHash && link.hash && hashOf(url) !== link.hash) return false;
    if (mode === "exact") return sameUrl(link.id, url, o);
    // "under": same site, the path is the link's or below it, and the page has every ?key=value the link has
    const a = new URL(link.id), b = new URL(url);
    if (a.origin !== b.origin) return false;
    const pa = a.pathname.replace(/\/+$/, ""), pb = b.pathname.replace(/\/+$/, "");
    if (pb !== pa && !pb.startsWith(pa + "/")) return false;
    if (o.ignoreQuery) return true;
    for (const [k, v] of a.searchParams) if (!b.searchParams.getAll(k).includes(v)) return false;
    return true;
  }

  // How closely a link fits a page: [tier, closeness], lower is closer. Tier 0 = the exact page, 1 = an exact link with an
  // extra ?query, 2 = an "under" or pattern link; closeness picks the longest address (abc.com/aaa/bbb before abc.com/aaa),
  // and "under" before a pattern of the same length.
  function linkRank(link, url) {
    const mode = matchOf(link);
    if (mode === "exact") return [cleanUrl(link.id) === cleanUrl(url) ? 0 : 1, 0];
    const len = String(link.id).replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\*/g, "").replace(/\/+$/, "").length;
    return [2, -len * 2 + (mode === "pattern" ? 1 : 0)];
  }

  // The task connected to a page: the closest tier first (see linkRank), then open tasks before done ones, then the closest link.
  function findByUrl(doc, url, opts) {
    if (!cleanUrl(url)) return null;
    const all = [];
    const walk = list => list.forEach(n => { if (linkMatches(n.link, url, opts)) all.push(n); walk(n.children); });
    walk(doc.tasks);
    const key = n => { const [tier, close] = linkRank(n.link, url); return [tier, n.done ? 1 : 0, close]; };
    const cmp = (a, b) => { const x = key(a), y = key(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
    return all.sort(cmp)[0] || null;
  }

  // A link as it would be saved for (address, match), or null when the address can't be used.
  // Exact and "under" addresses are cleaned (scheme added, no trailing slash); a pattern is kept as typed.
  // keepHash: keep the address's #part apart in link.hash (for an address typed in the editor; a page's own #part is dropped).
  function makeLink(url, label = "", match = "exact", keepHash = false) {
    const mode = MATCHES.includes(match) ? match : "exact";
    if (mode === "pattern") {
      const t = String(url ?? "").trim();
      if (!t.includes("*")) return makeLink(t, label, "exact", keepHash);   // no * at all: it's just an address
      return compilePattern(t) ? { app: URL_APP, id: t, label: String(label || ""), match: "pattern" } : null;
    }
    const full = withScheme(url), clean = cleanUrl(full);
    if (!clean) return null;
    const link = { app: URL_APP, id: clean, label: String(label || "") };
    if (mode !== "exact") link.match = mode;
    const h = hashOf(full);
    if (h && keepHash) link.hash = h;
    return link;
  }
  const sameLink = (a, b, opts) => matchOf(a) === matchOf(b) && (matchOf(a) === "exact"
    ? sameUrl(a.id, b.id, opts) && (a.hash || "") === (b.hash || "")
    : a.id === b.id && (a.hash || "") === (b.hash || ""));

  // The address to open for a link: its own, or for a pattern the part before the first * (up to a /).
  function openUrlOf(link) {
    if (!link || link.app !== URL_APP) return "";
    if (matchOf(link) !== "pattern") return link.id + (link.hash || "");
    const before = link.id.split("*")[0];
    const cut = /^[a-z][a-z0-9+.-]*:\/\/$/i.test(before) || !before ? before : before.replace(/[^/]*$/, "");
    const u = cleanUrl(withScheme(cut.replace(/^\./, ""))) || cleanUrl(withScheme(before));
    return u || "";
  }

  // Connects a task to a page (url "" disconnects it). match: "exact" (default), "under" or "pattern".
  // One task per link: any other task with the very same link (same address and match) is disconnected.
  // Returns false when the address can't be used. opts: the matching settings, plus keepHash (see makeLink).
  function setPageLink(doc, id, url, label = "", match = "exact", opts) {
    const f = find(doc, id);
    if (!f) return false;
    if (!url) { f.node.link = null; return true; }
    const link = makeLink(url, label, match, !!(opts && opts.keepHash));
    if (!link) return false;
    const walk = list => list.forEach(n => { if (n !== f.node && n.link && n.link.app === URL_APP && sameLink(n.link, link, opts)) n.link = null; walk(n.children); });
    walk(doc.tasks);
    f.node.link = link;
    return true;
  }

  // A new top-level task connected to a page, titled after the page.
  function addPageTask(doc, url, title, now = new Date(), id, match = "exact") {
    const clean = cleanUrl(url);
    if (!clean) return null;
    const node = addTask(doc, String(title || "").trim() || clean, now, id);
    setPageLink(doc, node.id, clean, title, match);
    return node;
  }

  // The match mode to save for the address of a page the task is connected to as the default (Settings): "exact" or "under".
  const defaultMatch = m => m === "under" ? "under" : "exact";

  // Top-level tasks: open ones in their order, then closed ones (done or N/A), most recently closed first.
  function split(doc) {
    const when = n => n.doneAt || n.cancelledAt || "";
    const open = doc.tasks.filter(n => !isClosed(n));
    const closed = doc.tasks.filter(isClosed).sort((a, b) => when(b).localeCompare(when(a)));
    return { open, done: closed, closed };
  }


  // ---- archive: closed tasks from long ago, kept apart ----
  // When a top-level task was closed (or last brought back from the archive, keptAt), as an ISO string.
  const closedAt = n => [n.doneAt || n.cancelledAt || "", n.keptAt || ""].sort().pop();
  const anyTimer = n => !!(n.timer || n.children.some(anyTimer));
  // Ids of the top-level tasks to archive: closed more than days ago, with no timer anywhere in them. days 0 = none.
  function archivable(doc, now = new Date(), days = 30) {
    if (!(days > 0)) return [];
    const before = new Date(+new Date(now) - days * 864e5).toISOString();
    return doc.tasks.filter(n => isClosed(n) && closedAt(n) && closedAt(n) < before && !anyTimer(n)).map(n => n.id);
  }
  // Takes those tasks out of doc (only the ones still archivable) and puts them in the archive. -> the ids moved.
  function moveToArchive(doc, arch, ids, now = new Date(), days = 30) {
    const ok = new Set(archivable(doc, now, days));
    const moving = doc.tasks.filter(n => ids.includes(n.id) && ok.has(n.id));
    if (!moving.length) return [];
    const gone = new Set(moving.map(n => n.id));
    doc.tasks = doc.tasks.filter(n => !gone.has(n.id));
    arch.tasks = [...moving, ...arch.tasks.filter(n => !gone.has(n.id))]
      .sort((a, b) => closedAt(b).localeCompare(closedAt(a)));
    return [...gone];
  }
  // Puts an archived task back in the list (still closed, among the Closed ones) for another archive period.
  function unarchive(doc, arch, id, now = new Date()) {
    const i = arch.tasks.findIndex(n => n.id === id);
    if (i < 0) return null;
    const [node] = arch.tasks.splice(i, 1);
    if (!find(doc, node.id)) { node.keptAt = new Date(now).toISOString(); doc.tasks.push(node); }
    return node;
  }
  // The archive without tasks that are also in the list (a copy can be in both for a moment while it moves; the list wins).
  function cleanArchive(doc, arch) {
    const inList = new Set();
    const walk = list => list.forEach(n => { inList.add(n.id); walk(n.children); });
    walk(doc.tasks);
    const before = arch.tasks.length;
    arch.tasks = arch.tasks.filter(n => !inList.has(n.id));
    return before - arch.tasks.length;
  }
  // Keeps only the newest keep entries of each task's timer history (nothing reads older ones). -> entries dropped.
  function trimHistory(doc, keep = 100) {
    let dropped = 0;
    const walk = list => list.forEach(n => {
      if (n.history.length > keep) { dropped += n.history.length - keep; n.history = keep > 0 ? n.history.slice(-keep) : []; }
      walk(n.children);
    });
    walk(doc.tasks);
    return dropped;
  }

  // ---- storage ----
  // Where the tasks are kept (Tasks > ⚙ Settings > Where tasks are kept):
  //   "indexeddb"  one record per task in IndexedDB (tasks-db.js), from v4.38: a change writes only what it touched
  //   "storage"    the whole list as one chrome.storage.local item (STORAGE_KEY), as before
  // The first time a view or the background needs the tasks in IndexedDB they are moved there (once, safe to run
  // again); the old single list is left as it was, as a backup. Settings can move them back.
  const MODE_KEY = "tasksStorageMode";           // { mode, at, note }: missing = indexeddb
  const MODES = ["indexeddb", "storage"];
  // A saved change, for the other open views and the background: { rev, prev, put: [record], del: [id] }, or
  // { rev, prev, reload: true } when more tasks changed than Settings say to send (they read the list again).
  const NOTICE_KEY = "tasksChange";
  // A copy of the whole list saved every few hours (Settings), apart from IndexedDB: { at, rev, tasks }; its
  // when / rev without the tasks: LATEST_INFO_KEY (so checking it reads a few bytes).
  const LATEST_KEY = "tasksBackupLatest";
  const LATEST_INFO_KEY = "tasksBackupLatestInfo";
  const SETTINGS_KEY = "taskSettings";           // the Tasks settings (timers.js); here: noticeMax
  const DB = globalThis.TaskDB || (typeof require !== "undefined" ? (() => { try { return require("./tasks-db.js"); } catch { return null; } })() : null);
  const hasChrome = () => typeof chrome !== "undefined" && chrome.storage && chrome.storage.local;

  // Only the background moves the tasks in (when the extension is installed or updated, or when a view asks): a
  // view that is newer than a background still running the old code (after an update, until the extension is
  // reloaded) would otherwise move them while the background kept saving to the old list.
  const inBackground = () => typeof ServiceWorkerGlobalScope !== "undefined" && globalThis instanceof ServiceWorkerGlobalScope;
  const MSG = { MOVE_IN: "tasksStore:moveIn" };  // view -> background: move the tasks in now -> { ok, count, error }
  let modeNow = null;                            // promise of the mode in use
  function mode() {
    if (!modeNow) modeNow = (async () => {
      if (!DB || !DB.available()) return "storage";
      const m = (await chrome.storage.local.get(MODE_KEY))[MODE_KEY];
      if (m && m.mode === "storage") return "storage";
      if (inBackground() || await DB.readMeta()) return "indexeddb";
      // not moved in yet: the background does it; one that doesn't answer is the old one, so the old list it is
      const r = await chrome.runtime.sendMessage({ type: MSG.MOVE_IN }).catch(() => null);
      return r && r.ok ? "indexeddb" : "storage";
    })();
    return modeNow;
  }
  let noticeMax = null;                          // from Settings (timers.js normSettings), read when first needed
  async function readNoticeMax() {
    if (noticeMax === null) {
      const raw = (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY];
      noticeMax = globalThis.TaskTimers ? TaskTimers.normSettings(raw).noticeMax : Infinity;
    }
    return noticeMax;
  }

  // One save at a time, across every open view and the background: without it, two changes made close together
  // both read the same copy and the second save drops the first. The browser's lock is shared by all the
  // extension's pages and its background; where there is none (tests), saves from this view still wait in line.
  const SAVE_LOCK = "tasks-save";
  let line = Promise.resolve();
  function oneAtATime(fn) {
    const locks = globalThis.navigator && navigator.locks;
    if (locks && locks.request) return locks.request(SAVE_LOCK, fn);
    const run = line.then(fn, fn);
    line = run.catch(() => {});
    return run;
  }

  // ---- IndexedDB: this view's copy ----
  // cache: { rev, meta, recs: Map id -> record, sigs: Map id -> record as JSON, doc } kept current by the notices.
  let cache = null;
  // The tree from the records (already checked when they were saved or moved in, so not normalized again: that
  // took longer than building it).
  const docOf = recs => ({ schemaVersion: SCHEMA_VERSION, tasks: DB.build([...recs.values()]).tasks });
  function setCache(meta, records) {
    const recs = new Map(), sigs = new Map();
    for (const r of records) { recs.set(r.id, r); sigs.set(r.id, JSON.stringify(r)); }
    cache = { rev: meta.rev, meta, recs, sigs, doc: docOf(recs) };
  }

  // Moves the tasks from the old single list into IndexedDB, unless they are there already (or again: replace what
  // is there with the old list). Leaves the old list as it was. If anything doesn't add up, the tasks stay in the
  // old list (Settings show why). Call with the save lock held.
  async function moveIn(again = false) {
    const had = await DB.readMeta();
    if (had && !again) return;
    const got = await chrome.storage.local.get([STORAGE_KEY, ARCHIVE_KEY]);
    const doc = normalize(got[STORAGE_KEY]);
    const records = [...DB.flatten(doc).values()];
    const meta = { rev: (had ? had.rev : 0) + 1, movedAt: new Date().toISOString(), from: STORAGE_KEY, count: records.length };
    try {
      await DB.writeArchive(normalize(got[ARCHIVE_KEY]));
      await DB.replaceAll(records, meta);            // the tasks and meta together: all of them or none
      const back = await DB.readAll();
      const ids = new Set(back.records.map(r => r.id));
      if (!back.meta || back.records.length !== records.length || records.some(r => !ids.has(r.id))) throw new Error("the moved tasks don't match the list");
    } catch (e) {
      console.warn("Tasks: kept in the old single list:", e);
      await DB.clear().catch(() => {});
      await chrome.storage.local.set({ [MODE_KEY]: { mode: "storage", at: new Date().toISOString(), note: "Moving to IndexedDB failed: " + (e && e.message || e) } });
      modeNow = null;
      throw e;
    }
    cache = null;
    await chrome.storage.local.set({ [MODE_KEY]: { mode: "indexeddb", at: meta.movedAt, note: "" } });   // every view starts again
  }

  // Makes this view's copy current (moving the tasks in first if needed).
  let freshing = null;
  async function fresh(locked = false) {
    if (freshing && !locked) return freshing;
    const run = (async () => {
      let meta = await DB.readMeta();
      if (!meta && inBackground()) {
        if (locked) await moveIn(); else await oneAtATime(() => moveIn());
        meta = await DB.readMeta();
      }
      if (!meta) throw new Error("the tasks aren't in IndexedDB yet");
      if (!cache || !meta || cache.rev !== meta.rev) { const all = await DB.readAll(); setCache(all.meta, all.records); }
      return cache;
    })();
    if (!locked) { freshing = run; run.finally(() => { if (freshing === run) freshing = null; }).catch(() => {}); }
    return run;
  }

  // ---- reading and saving (both ways of keeping them) ----
  async function load() {
    if (await mode() === "storage") return normalize((await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]);
    try { return (await fresh()).doc; }
    catch (e) {                                  // the move failed, or the tasks were just moved the other way
      modeNow = null;
      if (await mode() === "storage") return load();
      return (await fresh()).doc;
    }
  }
  // Saves a whole list (the old way, or every task in IndexedDB).
  async function save(doc) {
    if (await mode() === "storage") return chrome.storage.local.set({ [STORAGE_KEY]: doc });
    return mutate(d => { d.tasks = normalize(doc).tasks; });
  }

  // Reads the latest copy, changes it and saves it, so several open views don't overwrite each other.
  function mutate(fn) {
    return oneAtATime(async () => {
      if (await mode() === "indexeddb") {
        try { await fresh(true); } catch (e) { if (await mode() !== "storage") throw e; }   // the move failed: old list
      }
      if (await mode() === "storage") {
        const doc = await load();
        const result = fn(doc);
        await chrome.storage.local.set({ [STORAGE_KEY]: doc });
        return result;
      }
      const work = docOf(cache.recs);              // a copy to change: the shown one stays as it is until saved
      let result;
      try { result = fn(work); } catch (e) { cache = null; throw e; }   // a half-made change may touch shared parts
      const d = DB.diff(work, cache.recs, cache.sigs);
      if (!d.puts.length && !d.dels.length) return result;
      const prev = cache.rev, rev = prev + 1;
      const meta = Object.assign({}, cache.meta, { rev, savedAt: new Date().toISOString() });
      try { await DB.write(d.puts, d.dels, meta); } catch (e) { cache = null; throw e; }
      cache = { rev, meta, recs: d.records, sigs: d.sigs, doc: work };
      const max = await readNoticeMax();
      const notice = d.puts.length + d.dels.length <= max ? { rev, prev, put: d.puts, del: d.dels } : { rev, prev, reload: true };
      await chrome.storage.local.set({ [NOTICE_KEY]: notice });
      tell(work);
      return result;
    });
  }

  // ---- telling the views ----
  const listeners = [];
  function tell(doc) { for (const fn of listeners) { try { fn(doc); } catch (e) { console.warn("Tasks:", e); } } }
  let reading = null, readAgain = false;
  function rereadAndTell() {
    if (reading) { readAgain = true; return; }
    reading = (async () => {
      do { readAgain = false; cache = null; await fresh(); } while (readAgain);
      tell(cache.doc);
    })().catch(e => console.warn("Tasks: couldn't read the tasks again", e)).finally(() => { reading = null; });
  }
  function takeNotice(n) {
    if (!listeners.length && !cache) return;    // nobody here uses the tasks yet
    if (!n || !cache || reading) return rereadAndTell();
    if (n.rev === cache.rev) return;             // this view's own change, already in its copy
    if (n.reload || n.prev !== cache.rev) return rereadAndTell();   // a change was missed: read it all
    for (const r of n.put || []) { cache.recs.set(r.id, r); cache.sigs.set(r.id, JSON.stringify(r)); }
    for (const id of n.del || []) { cache.recs.delete(id); cache.sigs.delete(id); }
    cache.rev = n.rev;
    cache.meta = Object.assign({}, cache.meta, { rev: n.rev });
    cache.doc = docOf(cache.recs);
    tell(cache.doc);
  }
  let watching = false;
  function watch() {
    if (watching || !hasChrome() || !chrome.storage.onChanged) return;
    watching = true;
    chrome.storage.onChanged.addListener(async (changes, area) => {
      if (area !== "local") return;
      if (changes[SETTINGS_KEY]) noticeMax = null;
      if (changes[MODE_KEY]) {                   // moved one way or the other: start again from where they are now
        modeNow = null; cache = null;
        if (listeners.length) load().then(tell, e => console.warn("Tasks:", e));
        return;
      }
      const m = await mode();
      if (m === "indexeddb" && changes[NOTICE_KEY]) takeNotice(changes[NOTICE_KEY].newValue);
      if (m === "storage" && changes[STORAGE_KEY]) tell(normalize(changes[STORAGE_KEY].newValue));
    });
  }
  // Calls fn(doc) whenever the saved tasks change (in any view).
  function onChange(fn) { listeners.push(fn); watch(); }

  // ---- the archive ----
  const loadArchive = async () => normalize(await mode() === "storage"
    ? (await chrome.storage.local.get(ARCHIVE_KEY))[ARCHIVE_KEY]
    : (await fresh(), await DB.readArchive()));
  const loadArchiveInfo = async () => normArchiveInfo((await chrome.storage.local.get(ARCHIVE_INFO_KEY))[ARCHIVE_INFO_KEY]);
  // Reads the latest archive, changes it and saves it (with its size).
  function mutateArchive(fn) {
    return oneAtATime(async () => {
      const idb = await mode() === "indexeddb";
      if (idb) await fresh(true);
      const arch = normalize(idb ? await DB.readArchive() : (await chrome.storage.local.get(ARCHIVE_KEY))[ARCHIVE_KEY]);
      const result = fn(arch);
      if (idb) await DB.writeArchive(arch);
      await chrome.storage.local.set(Object.assign(idb ? {} : { [ARCHIVE_KEY]: arch }, { [ARCHIVE_INFO_KEY]: { count: arch.tasks.length } }));
      return result;
    });
  }

  // Moves closed tasks older than days into the archive and trims timer histories to keep entries.
  // Safe order: a backup of the whole list the first time; the archive gets the tasks before the list loses them;
  // a task reopened meanwhile stays in the list and leaves the archive again. -> { moved, trimmed }
  async function tidy({ days = 30, keep = 100 } = {}, now = new Date()) {
    const first = await load();
    const ids = archivable(first, now, days);
    const tooLong = trimHistory(structuredClone(first), keep) > 0;
    if (!ids.length && !tooLong) return { moved: 0, trimmed: 0 };
    const sizeOf = chrome.storage.local.getBytesInUse;              // the backup's size, without reading it (5 MB)
    const hasBackup = typeof sizeOf === "function" ? (await chrome.storage.local.getBytesInUse(BACKUP_KEY).catch(() => 0)) > 0
      : !!(await chrome.storage.local.get(BACKUP_KEY))[BACKUP_KEY];
    if (!hasBackup && first.tasks.length) await chrome.storage.local.set({ [BACKUP_KEY]: { at: new Date(now).toISOString(), tasks: first } });
    if (ids.length) {
      const copies = structuredClone(first.tasks.filter(n => ids.includes(n.id)));
      await mutateArchive(arch => { const tmp = { tasks: [...copies] }; moveToArchive(tmp, arch, ids, now, days); });
    }
    let moved = [], trimmed = 0;
    await mutate(doc => {
      moved = ids.length ? moveToArchive(doc, { tasks: [] }, ids, now, days) : [];
      trimmed = trimHistory(doc, keep);
    });
    if (moved.length !== ids.length) {                 // some were reopened while this ran: they stay in the list only
      const doc = await load();
      await mutateArchive(arch => cleanArchive(doc, arch));
    }
    return { moved: moved.length, trimmed };
  }

  // ---- where they are kept (Settings) ----
  // -> { mode, movedAt, count, rev, note, latest: { at } }
  async function storageInfo() {
    const m = await mode();
    const raw = (await chrome.storage.local.get([MODE_KEY, LATEST_INFO_KEY]));
    const out = { mode: m, note: (raw[MODE_KEY] && raw[MODE_KEY].note) || "", latest: raw[LATEST_INFO_KEY] || null, available: !!(DB && DB.available()) };
    if (m === "indexeddb") { const c = await fresh(); Object.assign(out, { movedAt: c.meta.movedAt, count: c.recs.size, rev: c.rev }); }
    return out;
  }
  // Moves every task (and the archive) back into the old single list, then empties IndexedDB.
  function moveToStorage() {
    return oneAtATime(async () => {
      if (await mode() === "storage") return 0;
      const c = await fresh(true);
      const arch = normalize(await DB.readArchive());
      await chrome.storage.local.set({ [STORAGE_KEY]: c.doc, [ARCHIVE_KEY]: arch, [ARCHIVE_INFO_KEY]: { count: arch.tasks.length } });
      const back = normalize((await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]);
      if (DB.flatten(back).size !== c.recs.size) throw new Error("the copy in the old list doesn't match: nothing was changed");
      await chrome.storage.local.set({ [MODE_KEY]: { mode: "storage", at: new Date().toISOString(), note: "" } });
      modeNow = null; cache = null;
      await DB.clear();
      return c.recs.size;
    });
  }
  // Moves the tasks into IndexedDB from the old single list (again: replacing what IndexedDB holds).
  async function moveToIndexedDB(again = true) {
    if (!DB || !DB.available()) throw new Error("IndexedDB isn't available here");
    if (!inBackground()) {
      const r = await chrome.runtime.sendMessage({ type: MSG.MOVE_IN, again }).catch(e => ({ error: String(e && e.message || e) }));
      if (!r || !r.ok) throw new Error(r && r.error ? r.error : "the extension's background didn't answer: reload the extension in chrome://extensions and try again");
      modeNow = null; cache = null;
      return r.count;
    }
    return oneAtATime(async () => {
      await moveIn(again);
      const m = (await chrome.storage.local.get(MODE_KEY))[MODE_KEY];
      if (!m || m.mode !== "indexeddb") await chrome.storage.local.set({ [MODE_KEY]: { mode: "indexeddb", at: new Date().toISOString(), note: "" } });
      modeNow = null; cache = null;
      return (await DB.readMeta()).count;
    });
  }
  // A copy of the whole list in chrome.storage.local, apart from IndexedDB, at most every hours (0 = never), and only
  // when something changed since the last one. -> true when one was saved
  async function backupLatest(hours, now = Date.now()) {
    if (!(hours > 0) || await mode() !== "indexeddb") return false;
    const info = (await chrome.storage.local.get(LATEST_INFO_KEY))[LATEST_INFO_KEY];
    const c = await fresh();
    if (info && (now - new Date(info.at).getTime() < hours * 3600e3 || info.rev === c.rev)) return false;
    const at = new Date(now).toISOString();
    await chrome.storage.local.set({ [LATEST_KEY]: { at, rev: c.rev, tasks: c.doc }, [LATEST_INFO_KEY]: { at, rev: c.rev } });
    return true;
  }

  return {
    STORAGE_KEY, SCHEMA_VERSION, newDoc, newNode, cleanTitle, normalize, find, addTask, setDone, setTitle, removeTask, restore,
    parentOf, addChild, addAfter, addNode, indent, outdent, move, isInside, moveTo, setCollapsed, childCount, countUnder,
    setCancelled, setCondition, answer, setPriority, setNote, outlineText, stateOf, restoreState, isClosed,
    pathTo, cleanUrl, sameUrl, urlOf, linkOf, findByUrl, setPageLink, addPageTask,
    MATCHES, DEFAULT_LINK_OPTS, matchOf, withScheme, compilePattern, linkMatches, linkRank, makeLink, sameLink, openUrlOf, defaultMatch,
    split, load, save, mutate, onChange, MSG, MODE_KEY, MODES, NOTICE_KEY, LATEST_KEY, LATEST_INFO_KEY, mode, storageInfo, moveToStorage, moveToIndexedDB, backupLatest,
    ARCHIVE_KEY, BACKUP_KEY, ARCHIVE_INFO_KEY, normArchiveInfo, loadArchiveInfo, closedAt, archivable, moveToArchive, unarchive, cleanArchive, trimHistory, loadArchive, mutateArchive, tidy
  };
})();
if (typeof module !== "undefined") module.exports = globalThis.TaskStore;
