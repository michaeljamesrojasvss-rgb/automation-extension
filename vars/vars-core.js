// Page variables: {{name}} in a task's text shows a value read from a web page.
// You save a variable by right-clicking an element on a page > "Save as a {{variable}} for Tasks…" (vars-background.js).
// The extension remembers how to find that element again (its page, a CSS path that also works through shadow DOM,
// and the label next to it as a fallback), reads it from the open tabs, and keeps the last value it saw.
// Tasks shows the value in place of {{name}}; the ⧉ copy button copies the text with the values filled in.
//
// Stored under one chrome.storage.local key:
//   { vars: [ { id, name, host, path, url, title, chain: [css, ...], label, labelHow, strong, tag,
//               value, seenAt, seenUrl, seenTitle, live, blocked, createdAt } ] }
//   chain: one CSS selector per document / shadow root, outermost first. strong: it starts at a stable id or attribute.
//   label / labelHow: the text next to the element (its caption) and where it sits, to find it if the page changed.
//   live:    found in an open tab the last time the tabs were read.
//   blocked: Chrome didn't let the extension read the page's tabs (no permission for that site).
// Built-in (reserved) variables, filled in from the clock, never saved from a page:
//   {{DATE}} 12/27/2026   {{TIME}} 09:07 AM   {{NOW}} 2026-12-27 09:07 AM EST   {{TODAY}} = {{DATE}}
//   a format after a colon:  {{DATE:YYYY-MM-DD}}  {{NOW:YYYY-MM-DD hh:mm A}}  (letters as in Settings > Timestamp, plus z = EST / EDT)
//   a time zone after @:     {{NOW @ET}}  {{TIME:hh:mm A z @Manila}}  (ET, CT, MT, PT, PH, UTC, local, or a name like Europe/London)
//   days from today:         {{DATE+1}} tomorrow, {{DATE-1}} yesterday
//   The default formats and time zone are in Tasks > {{ }} (stored as clock: { zone, date, time, now }).
// Everything above "storage" is pure and unit-tested in vars/test/.
globalThis.PageVars = globalThis.PageVars || (() => {
  const STORAGE_KEY = "pageVars";
  const MSG = { REFRESH: "pagevars-refresh", ALLOW: "pagevars-allow" };
  const MAX_VALUE = 500;
  const RE = /\{\{\s*([^{}\n]+?)\s*\}\}/g;
  const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
  const Fmt = () => globalThis.StampFormat || (typeof require !== "undefined" ? require("../stamp/stamp-format.js") : null);

  // ---------------- built-in clock variables ----------------
  const RESERVED = ["DATE", "TIME", "NOW", "TODAY"];
  // "DATE", "date:YYYY", "NOW @ET", "DATE+1" are built in; "Date of visit" is a name like any other.
  const isReserved = name => /^(DATE|TIME|NOW|TODAY)\s*($|[+\-:@])/i.test(String(name ?? "").trim());
  const ZONES = [                                 // the choices in Tasks > {{ }}, and the short names you can write after @
    { id: "America/New_York", label: "US Eastern (EST / EDT)", short: ["ET", "EST", "EDT", "EASTERN"] },
    { id: "America/Chicago", label: "US Central (CST / CDT)", short: ["CT", "CST", "CDT", "CENTRAL"] },
    { id: "America/Denver", label: "US Mountain (MST / MDT)", short: ["MT", "MST", "MDT", "MOUNTAIN"] },
    { id: "America/Los_Angeles", label: "US Pacific (PST / PDT)", short: ["PT", "PST", "PDT", "PACIFIC"] },
    { id: "Asia/Manila", label: "Philippines (PHT)", short: ["PH", "PHT", "PHST", "MANILA", "PHILIPPINES"] },
    { id: "UTC", label: "UTC", short: ["UTC", "GMT", "Z"] },
    { id: "local", label: "This computer's time zone", short: ["LOCAL"] }
  ];
  const CLOCK_DEFAULTS = { zone: "America/New_York", date: "MM/DD/YYYY", time: "hh:mm A", now: "YYYY-MM-DD hh:mm A z" };
  const ZONE_NAMES = { "Asia/Manila": "PHT", UTC: "UTC" };   // where Chrome's own short name is only "GMT+8"

  function validZone(z) {
    if (z === "local") return true;
    try { new Intl.DateTimeFormat("en-US", { timeZone: z }); return true; } catch { return false; }
  }
  // "ET" / "manila" / "Europe/London" / "local" -> a zone id, or "" if unknown.
  function zoneOf(text) {
    const t = String(text ?? "").trim();
    if (!t) return "";
    const known = ZONES.find(z => z.id.toLowerCase() === t.toLowerCase() || z.short.includes(t.toUpperCase()));
    if (known) return known.id;
    return t.includes("/") && validZone(t) ? new Intl.DateTimeFormat("en-US", { timeZone: t }).resolvedOptions().timeZone : "";
  }
  const zoneLabel = id => (ZONES.find(z => z.id === id) || { label: id }).label;
  function normClock(raw) {
    const c = Object.assign({}, CLOCK_DEFAULTS, isObj(raw) ? raw : {});
    const out = {};
    out.zone = zoneOf(c.zone) || CLOCK_DEFAULTS.zone;
    for (const k of ["date", "time", "now"]) out[k] = typeof c[k] === "string" && c[k].trim() ? c[k].slice(0, 80) : CLOCK_DEFAULTS[k];
    return out;
  }

  // The inside of {{...}} -> { base, days, pattern, zone } for a built-in one, or null. { error } when it is one but can't be read.
  function parseReserved(inner) {
    const m = /^(DATE|TIME|NOW|TODAY)\s*(?:([+-])\s*(\d{1,4}))?\s*(?::\s*([^@]*?))?\s*(?:@\s*(.+?))?\s*$/i.exec(String(inner ?? "").trim());
    if (!m) return isReserved(inner) ? { error: `Couldn't read {{${String(inner).trim()}}}. Try {{DATE}}, {{DATE:YYYY-MM-DD}} or {{NOW @ET}}.` } : null;
    const base = m[1].toUpperCase() === "TODAY" ? "DATE" : m[1].toUpperCase();
    const out = { base, days: m[2] ? (m[2] === "-" ? -1 : 1) * Number(m[3]) : 0, pattern: m[4] ? m[4] : "", zone: "" };
    if (m[5]) {
      out.zone = zoneOf(m[5]);
      if (!out.zone) out.error = `Unknown time zone "${m[5]}". Use ET, CT, MT, PT, PH, UTC, local, or a name like Europe/London.`;
    }
    return out;
  }

  // The text of a built-in variable at time `now`.
  function clockValue(r, clock, now = new Date()) {
    const c = normClock(clock);
    const zone = r.zone || c.zone;
    const date = new Date(now.getTime() + r.days * 86400000);
    const F = Fmt();
    const tz = zone === "local" ? Intl.DateTimeFormat().resolvedOptions().timeZone : zone;
    const parts = F.zonedParts(date, tz);
    const zname = ZONE_NAMES[tz] || parts.timeZoneName;
    const pattern = (r.pattern || c[r.base.toLowerCase()]).replace(/\[[^\]]*\]|z/g, x => x === "z" ? `[${zname}]` : x);
    return F.formatParts(parts, pattern);
  }

  const newId = () => "pv-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // "{{ WO number }}" / " WO  number " -> "WO number". "" when it can't be a name.
  function cleanName(name) {
    const s = String(name ?? "").replace(/^\s*\{\{|\}\}\s*$/g, "").replace(/\s+/g, " ").trim();
    return /^[\p{L}\p{N}_][\p{L}\p{N}_ .#\-]{0,39}$/u.test(s) ? s : "";
  }
  const key = name => cleanName(name).toLowerCase();
  const same = (a, b) => !!key(a) && key(a) === key(b);

  // The names used in a text, in order, once each (as first written).
  function names(text) {
    const out = [], seen = new Set();
    for (const m of String(text ?? "").matchAll(RE)) {
      if (isReserved(m[1])) continue;
      const k = key(m[1]);
      if (k && !seen.has(k)) { seen.add(k); out.push(cleanName(m[1])); }
    }
    return out;
  }
  // page variables only (these need the tabs read)
  const hasVars = text => names(text).length > 0;
  // page or built-in variables (these are drawn as values)
  const hasTokens = text => { for (const m of String(text ?? "").matchAll(RE)) if (isReserved(m[1]) || key(m[1])) return true; return false; };
  const usesClock = text => { for (const m of String(text ?? "").matchAll(RE)) if (isReserved(m[1])) return true; return false; };

  // A value as shown and copied: one line of plain text, not too long.
  function cleanValue(v) {
    const s = String(v ?? "").replace(/[\u00a0\s]+/g, " ").trim();
    return s.length > MAX_VALUE ? s.slice(0, MAX_VALUE - 1) + "…" : s;
  }

  // Any stored value -> { vars: [...] } with valid, unique names.
  function normalize(raw) {
    const list = isObj(raw) && Array.isArray(raw.vars) ? raw.vars : [];
    const seen = new Set(), ids = new Set();
    const vars = [];
    for (const v of list) {
      if (!isObj(v)) continue;
      const name = cleanName(v.name), k = name.toLowerCase();
      if (!name || seen.has(k) || isReserved(name)) continue;
      seen.add(k);
      let id = typeof v.id === "string" && v.id ? v.id : newId();
      if (ids.has(id)) id = newId();
      ids.add(id);
      vars.push({
        id, name,
        host: String(v.host || ""), path: String(v.path || ""), url: String(v.url || ""), title: String(v.title || ""),
        chain: Array.isArray(v.chain) ? v.chain.map(String).filter(Boolean) : [],
        label: String(v.label || ""), labelHow: String(v.labelHow || ""), strong: !!v.strong, tag: String(v.tag || ""),
        value: cleanValue(v.value), seenAt: String(v.seenAt || ""), seenUrl: String(v.seenUrl || ""), seenTitle: String(v.seenTitle || ""),
        live: !!v.live, blocked: !!v.blocked, createdAt: String(v.createdAt || "")
      });
    }
    return { vars, clock: normClock(isObj(raw) ? raw.clock : null) };
  }

  const byName = (store, name) => store.vars.find(v => same(v.name, name)) || null;
  const byId = (store, id) => store.vars.find(v => v.id === id) || null;

  // Host and path of an address, without ?query and #hash. null for non-web pages.
  function pageOf(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      return { host: u.host.toLowerCase(), path: u.pathname, origin: u.origin };
    } catch { return null; }
  }
  // The kind of page a path is: parts with a digit (record ids, WO numbers) don't count,
  // so /sc/wo/workorders/12345 and /sc/wo/workorders/67890 are the same kind of page.
  const shape = path => String(path || "/").split("/").map(p => /\d/.test(p) ? "*" : p.toLowerCase()).join("/");
  // The pattern Chrome's permissions use for a page's site.
  const sitePattern = url => { const p = pageOf(url); return p ? p.origin + "/*" : ""; };

  // Saves what was picked on a page. A variable with the same name is replaced (it keeps its id).
  // pick = { name, url, title, chain, label, tag, value }
  function put(store, pick, now = new Date()) {
    const name = cleanName(pick.name), p = pageOf(pick.url);
    if (!name) return { ok: false, error: "Use letters, numbers, spaces, _ . - or # for the name (up to 40)." };
    if (isReserved(name)) return { ok: false, error: `{{${name.toUpperCase()}}} is built in (the date and time). Pick another name.` };
    if (!p) return { ok: false, error: "Only web pages can have variables." };
    if (!Array.isArray(pick.chain) || !pick.chain.length) return { ok: false, error: "Couldn't find a way back to that element." };
    const old = byName(store, name);
    const v = {
      id: old ? old.id : newId(), name, host: p.host, path: p.path, url: String(pick.url), title: String(pick.title || ""),
      chain: pick.chain.map(String), label: String(pick.label || ""), labelHow: String(pick.labelHow || ""), strong: !!pick.strong, tag: String(pick.tag || ""),
      value: cleanValue(pick.value), seenAt: now.toISOString(), seenUrl: String(pick.url), seenTitle: String(pick.title || ""),
      live: true, blocked: false, createdAt: old ? old.createdAt : now.toISOString()
    };
    if (old) store.vars[store.vars.indexOf(old)] = v; else store.vars.push(v);
    return { ok: true, var: v, replaced: !!old };
  }

  function rename(store, id, name) {
    const v = byId(store, id), clean = cleanName(name);
    if (!v) return { ok: false, error: "That variable is gone." };
    if (!clean) return { ok: false, error: "Use letters, numbers, spaces, _ . - or # for the name (up to 40)." };
    if (isReserved(clean)) return { ok: false, error: `{{${clean.toUpperCase()}}} is built in (the date and time). Pick another clean.` };
    const other = byName(store, clean);
    if (other && other.id !== id) return { ok: false, error: `There is already a {{${other.name}}}.` };
    const old = v.name;
    v.name = clean;
    return { ok: true, old, name: clean };
  }

  function remove(store, id) {
    const i = store.vars.findIndex(v => v.id === id);
    if (i < 0) return null;
    return { var: store.vars.splice(i, 1)[0], index: i };
  }
  function restore(store, removed) {
    if (!removed || byName(store, removed.var.name)) return false;
    store.vars.splice(Math.min(removed.index, store.vars.length), 0, removed.var);
    return true;
  }

  // {{old}} -> {{new}} in a text (any spacing or case of old). Returns the text and how many were changed.
  function renameInText(text, oldName, newName) {
    let count = 0;
    const out = String(text ?? "").replace(RE, (m, n) => same(n, oldName) ? (count++, `{{${newName}}}`) : m);
    return { text: out, count };
  }
  // The same over a tree of { title, children } (tasks, or template steps). Returns how many titles changed.
  function renameInTree(list, oldName, newName) {
    let changed = 0;
    const walk = arr => (arr || []).forEach(n => {
      if (!isObj(n)) return;
      const r = renameInText(n.title, oldName, newName);
      if (r.count) { n.title = r.text; changed++; }
      walk(n.children);
      if (Array.isArray(n.steps)) walk(n.steps);
    });
    walk(list);
    return changed;
  }

  // How a variable stands: "live" (read just now from an open tab), "old" (last value it saw), "none" (no value yet).
  const state = v => !v ? "missing" : v.live && v.value ? "live" : v.value ? "old" : "none";

  // A text cut into plain parts and variable parts, for drawing: [{ text }, { name, raw, var, state }].
  function segments(text, store, now = new Date()) {
    const s = String(text ?? ""), out = [];
    let at = 0;
    for (const m of s.matchAll(RE)) {
      const r = parseReserved(m[1]);
      if (r) {
        if (m.index > at) out.push({ text: s.slice(at, m.index) });
        out.push(r.error ? { name: m[1].trim(), raw: m[0], var: null, state: "bad", error: r.error }
          : { name: m[1].trim(), raw: m[0], var: null, state: "clock", value: clockValue(r, store.clock, now), clock: r });
        at = m.index + m[0].length;
        continue;
      }
      const name = cleanName(m[1]);
      if (!name) continue;
      if (m.index > at) out.push({ text: s.slice(at, m.index) });
      const v = byName(store, name);
      out.push({ name, raw: m[0], var: v, state: state(v) });
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push({ text: s.slice(at) });
    return out;
  }

  // The text with every {{name}} that has a value filled in. One with no value stays as {{name}}.
  // Returns { text, old: [names filled with a last-seen value], missing: [names left as they are] }.
  function fill(text, store, now = new Date()) {
    const old = [], missing = [];
    const note = (arr, n) => { if (!arr.some(x => same(x, n) || x === n)) arr.push(n); };
    const out = String(text ?? "").replace(RE, (m, n) => {
      const r = parseReserved(n);
      if (r) { if (r.error) { note(missing, n.trim()); return m; } return clockValue(r, store.clock, now); }
      const name = cleanName(n);
      if (!name) return m;
      const v = byName(store, name), st = state(v);
      if (st === "live") return v.value;
      if (st === "old") { note(old, v.name); return v.value; }
      note(missing, v ? v.name : name);
      return m;
    });
    return { text: out, old, missing };
  }

  // What a page is asked to read for a variable, on one tab. loose: the tab shows the same kind of page as where it
  // was saved, so the CSS path alone is trusted; on other pages the label next to it must match too.
  const specFor = (v, tabUrl) => {
    const p = pageOf(tabUrl);
    return { id: v.id, chain: v.chain, label: v.label, labelHow: v.labelHow, strong: v.strong, loose: !!p && shape(p.path) === shape(v.path) };
  };

  // Which open tabs to read for a variable, best first:
  // the tab you are looking at, then tabs on the same page as where it was saved, then other tabs on the same site,
  // most recently used first. Tabs on other sites are never read.
  // tabs: [{ id, url, active, lastAccessed, windowId }]; focusedWindowId: the last focused window.
  function tabsFor(v, tabs, focusedWindowId) {
    const score = t => {
      const p = pageOf(t.url);
      if (!p || p.host !== v.host) return -1;
      if (t.active && t.windowId === focusedWindowId) return 3;
      if (shape(p.path) === shape(v.path)) return 2;
      return 1;
    };
    return tabs.map(t => ({ t, s: score(t) })).filter(x => x.s >= 0)
      .sort((a, b) => b.s - a.s || (b.t.lastAccessed || 0) - (a.t.lastAccessed || 0)).map(x => x.t);
  }

  // After reading the tabs: found = { [varId]: { value, url, title } }; blocked = Set of var ids whose tabs couldn't be read.
  // Updates the store in place; returns true when anything changed (so a save is needed).
  // "Last seen" alone is saved at most every few minutes, so open Tasks views don't redraw on every read.
  const SEEN_EVERY_MS = 5 * 60 * 1000;
  function applyReads(store, found, blocked = new Set(), now = new Date()) {
    let changed = false;
    for (const v of store.vars) {
      const f = found[v.id];
      const before = JSON.stringify([v.value, v.live, v.blocked, v.seenUrl]);
      if (f && cleanValue(f.value)) {
        v.value = cleanValue(f.value); v.live = true; v.blocked = false;
        v.seenUrl = String(f.url || ""); v.seenTitle = String(f.title || "");
        if (!(now - Date.parse(v.seenAt) < SEEN_EVERY_MS)) changed = true;
        v.seenAt = now.toISOString();
      } else {
        v.live = false;
        v.blocked = blocked.has(v.id);
      }
      if (before !== JSON.stringify([v.value, v.live, v.blocked, v.seenUrl])) changed = true;
    }
    return changed;
  }

  // "just now", "5 min ago", "3:42 PM", "Dec 26" - when a value was last seen.
  function ago(iso, now = new Date()) {
    const t = Date.parse(iso);
    if (!t) return "";
    const s = (now - t) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + " min ago";
    const d = new Date(t);
    if (now - t < 20 * 3600 * 1000) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  // A tooltip for a built-in one.
  function describeClock(seg, clock) {
    if (seg.state === "bad") return seg.error;
    const c = normClock(clock), r = seg.clock;
    const what = { DATE: "the date", TIME: "the time", NOW: "the date and time" }[r.base];
    const when = r.days ? ` ${Math.abs(r.days)} day${Math.abs(r.days) === 1 ? "" : "s"} ${r.days > 0 ? "from now" : "ago"}` : " now";
    return `{{${seg.name}}} = ${seg.value}\nBuilt in: ${what}${when}, ${zoneLabel(r.zone || c.zone)}. Copy fills in the time you copy.`;
  }

  // A tooltip for one variable.
  function describe(v, now = new Date()) {
    if (!v) return "No such variable yet: right-click the element on its page > Save as a {{variable}} for Tasks…";
    const st = state(v);
    const where = v.seenTitle || v.title || v.host;
    if (st === "live") return `{{${v.name}}} = ${v.value}\nRead from an open tab: ${where}`;
    if (st === "old") return `{{${v.name}}} = ${v.value}\nLast seen ${ago(v.seenAt, now)} on ${where}. ` +
      (v.blocked ? `Chrome doesn't let me read ${v.host}: allow it in Tasks > {{ }} variables.` : `Not on an open tab now, so this may be out of date.`);
    return `{{${v.name}}} has no value yet. Open ${v.title || v.host} so I can read it.`;
  }

  // ---------------- storage (extension pages and the background) ----------------
  async function load() {
    const d = await chrome.storage.local.get(STORAGE_KEY);
    return normalize(d[STORAGE_KEY]);
  }
  const save = store => chrome.storage.local.set({ [STORAGE_KEY]: store });
  let chain = Promise.resolve();
  function mutate(fn) {
    const run = chain.then(async () => {
      const store = await load();
      const out = await fn(store);
      if (out !== false) await save(store);
      return out;
    });
    chain = run.catch(() => {});
    return run;
  }
  function onChange(fn) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[STORAGE_KEY]) fn(normalize(changes[STORAGE_KEY].newValue));
    });
  }

  return { STORAGE_KEY, MSG, RE, RESERVED, ZONES, CLOCK_DEFAULTS, isReserved, zoneOf, zoneLabel, normClock, parseReserved, clockValue, describeClock,
    hasTokens, usesClock, cleanName, same, names, shape, specFor, hasVars, cleanValue, normalize, byName, byId, pageOf, sitePattern,
    put, rename, remove, restore, renameInText, renameInTree, state, segments, fill, tabsFor, applyReads, ago, describe,
    load, save, mutate, onChange };
})();
if (typeof module !== "undefined") module.exports = globalThis.PageVars;
