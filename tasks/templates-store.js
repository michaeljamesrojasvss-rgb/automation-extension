// Task templates: ready-made checklists. Saved under one chrome.storage.local key.
// Same file format as the Caption Companion's task-templates.json, so a file can move between them:
//   { templates: [ { id, name, steps: [step, ...] } ] }
//   step: { title, notes?, note?: true (a plain bullet), priority?: "<level id>", condition?: true, children?: [step], timer?: {...}, askWhenDone?: {question, label, required} }
//   condition: an "if" step - shown with Yes / N/A buttons; Yes opens its sub-tasks, N/A cancels the branch.
// A template's steps become the sub-tasks of one new task, which remembers the template's id (node.template),
// so the template can later be updated from that task or any row under it ("Update template from this task").
// Older tasks without that id are matched by guess(), or the person picks the template. "timer" and "askWhenDone" are kept as they are
// (in the task's autoTimer / askOnDone) for the timer phase to use.
// Templates shipped in tasks/task-templates.default.json are added once each (by id); deleting one keeps it deleted.
// The functions above "storage" are pure and unit-tested in tasks/test/.
globalThis.TaskTemplates = globalThis.TaskTemplates || (() => {
  const STORAGE_KEY = "taskTemplates";
  const OFFERED_KEY = "taskTemplatesOffered";   // ids of shipped templates already added once
  const DEFAULTS_PATH = "tasks/task-templates.default.json";
  const Store = globalThis.TaskStore || (typeof require !== "undefined" ? require("./tasks-store.js") : null);

  const newId = () => "tpl-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);

  function cleanStep(s) {
    if (!isObj(s) || !String(s.title ?? "").trim()) return null;
    const out = { title: Store && Store.cleanTitle ? Store.cleanTitle(s.title) : String(s.title).trim() };
    if (s.notes) out.notes = String(s.notes);
    if (s.condition) out.condition = true;
    if (s.note) out.note = true;
    if (s.priority && typeof s.priority === "string") out.priority = s.priority;
    if (isObj(s.timer)) out.timer = s.timer;
    if (isObj(s.askWhenDone)) out.askWhenDone = s.askWhenDone;
    const kids = (Array.isArray(s.children) ? s.children : []).map(cleanStep).filter(Boolean);
    if (kids.length) out.children = kids;
    return out;
  }

  // Any stored or imported value -> { templates: [...] } with valid, uniquely-id'd templates.
  function normalize(raw) {
    const list = isObj(raw) && Array.isArray(raw.templates) ? raw.templates : Array.isArray(raw) ? raw : [];
    const seen = new Set();
    const templates = list.filter(t => isObj(t) && String(t.name ?? "").trim()).map(t => {
      let id = typeof t.id === "string" && t.id ? t.id : newId();
      if (seen.has(id)) id = newId();
      seen.add(id);
      return { id, name: String(t.name).trim(), steps: (Array.isArray(t.steps) ? t.steps : []).map(cleanStep).filter(Boolean) };
    });
    return { templates };
  }

  // A task and everything under it -> a template (titles, notes, planned timers, questions; not done state or links).
  function fromNode(node, name, id = newId()) {
    const step = n => {
      const s = { title: n.title };
      if (n.notes) s.notes = n.notes;
      if (n.condition) s.condition = true;
      if (n.note) s.note = true;
      if (n.priority) s.priority = n.priority;
      if (isObj(n.autoTimer)) s.timer = structuredClone(n.autoTimer);
      if (isObj(n.askOnDone)) s.askWhenDone = structuredClone(n.askOnDone);
      if (n.children.length) s.children = n.children.map(step);
      return s;
    };
    return { id, name: String(name).trim(), steps: node.children.map(step) };
  }

  // A template -> a new task (not added yet) with the steps under it. title defaults to the template's name.
  function toNode(tpl, title, now = new Date()) {
    const make = s => {
      const n = Store.newNode(s.title, now);
      if (s.notes) n.notes = String(s.notes);
      if (s.priority) n.priority = String(s.priority);
      if (s.note) n.note = true;
      if (isObj(s.timer)) n.autoTimer = structuredClone(s.timer);
      if (isObj(s.askWhenDone)) n.askOnDone = structuredClone(s.askWhenDone);
      n.children = (s.children || []).map(make);
      if (s.condition) { n.condition = true; n.collapsed = n.children.length > 0; }   // unanswered: folded
      return n;
    };
    const root = Store.newNode(String(title || "").trim() || tpl.name, now);
    root.template = tpl.id;
    root.children = tpl.steps.map(make);
    return root;
  }

  const byName = (d, name) => d.templates.find(t => t.name.toLowerCase() === String(name).trim().toLowerCase()) || null;

  // Adds a template, or replaces the one with the same name (keeping its place and id). Returns "added" | "replaced".
  function put(d, tpl) {
    const old = byName(d, tpl.name);
    if (!old) { d.templates.push(tpl); return "added"; }
    d.templates[d.templates.indexOf(old)] = Object.assign({}, tpl, { id: old.id });
    return "replaced";
  }

  // Replaces the steps of the template with this id by the task's current steps. The template keeps its id and name.
  // Only that one template changes. Returns a copy of the template as it was (for undo), or null if it's gone.
  function updateFrom(d, id, node) {
    const t = d.templates.find(x => x.id === id);
    if (!t || !node) return null;
    const before = structuredClone(t);
    t.steps = fromNode(node, t.name, t.id).steps;
    return before;
  }

  // Puts a template back as it was (undo of updateFrom). Re-adds it if it was deleted meanwhile.
  function restore(d, before) {
    const i = d.templates.findIndex(x => x.id === before.id);
    if (i >= 0) d.templates[i] = structuredClone(before);
    else d.templates.push(structuredClone(before));
  }

  // The template a task most likely came from, for tasks that don't remember theirs (added before v4.10):
  // a template with the task's name, else the one whose steps best match the task's sub-tasks (at least half). null if none.
  function guess(d, node) {
    if (!node) return null;
    const key = t => String(t ?? "").trim().toLowerCase();
    const named = d.templates.find(t => key(t.name) === key(node.title));
    if (named) return named;
    const mine = new Set((node.children || []).map(c => key(c.title)).filter(Boolean));
    if (!mine.size) return null;
    let best = null, bestScore = 0;
    d.templates.forEach(t => {
      const theirs = new Set(t.steps.map(s => key(s.title)));
      if (!theirs.size) return;
      let both = 0;
      mine.forEach(k => { if (theirs.has(k)) both++; });
      const score = both / new Set([...mine, ...theirs]).size;
      if (score > bestScore) { best = t; bestScore = score; }
    });
    return bestScore >= 0.5 ? best : null;
  }

  // Number of steps in a template, at every level.
  const countSteps = steps => (steps || []).reduce((n, s) => n + 1 + countSteps(s.children), 0);

  function rename(d, id, name) {
    const t = d.templates.find(x => x.id === id), clean = String(name ?? "").trim();
    if (!t || !clean) return false;
    const other = byName(d, clean);
    if (other && other !== t) return false;
    t.name = clean;
    return true;
  }

  function remove(d, id) {
    const i = d.templates.findIndex(x => x.id === id);
    if (i < 0) return null;
    return d.templates.splice(i, 1)[0];
  }

  // Imported templates are added; same name -> replaced. Returns { added, replaced }.
  function importInto(d, raw) {
    const r = { added: 0, replaced: 0 };
    normalize(raw).templates.forEach(t => { r[put(d, Object.assign({}, t, { id: newId() }))]++; });
    return r;
  }

  // Shipped templates not offered before are added once. Returns the new offered-id list.
  function mergeDefaults(d, defaults, offered) {
    const done = new Set(offered || []);
    normalize(defaults).templates.forEach(t => {
      if (done.has(t.id)) return;
      done.add(t.id);
      if (!d.templates.some(x => x.id === t.id) && !byName(d, t.name)) d.templates.push(t);
    });
    return [...done];
  }

  // ---- storage ----
  async function load() {
    const s = await chrome.storage.local.get([STORAGE_KEY, OFFERED_KEY]);
    const d = normalize(s[STORAGE_KEY]);
    try {
      const defaults = await (await fetch(chrome.runtime.getURL(DEFAULTS_PATH))).json();
      const before = (s[OFFERED_KEY] || []).length;
      const offered = mergeDefaults(d, defaults, s[OFFERED_KEY]);
      if (offered.length !== before) await chrome.storage.local.set({ [STORAGE_KEY]: d, [OFFERED_KEY]: offered });
    } catch { /* no defaults file: fine */ }
    return d;
  }
  const save = d => chrome.storage.local.set({ [STORAGE_KEY]: d });
  async function mutate(fn) {
    const d = await load();
    const r = fn(d);
    await save(d);
    return r;
  }
  function onChange(fn) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[STORAGE_KEY]) fn(normalize(changes[STORAGE_KEY].newValue));
    });
  }

  return { STORAGE_KEY, normalize, fromNode, toNode, byName, put, updateFrom, restore, countSteps, guess, rename, remove, importInto, mergeDefaults, load, save, mutate, onChange };
})();
if (typeof module !== "undefined") module.exports = globalThis.TaskTemplates;
