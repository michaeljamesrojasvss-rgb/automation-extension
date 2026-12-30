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
// Part of a value: a variable can keep only part of what the page shows (its "part", set when saving or in {{ }}),
// or a task can ask for a part inline: {{Service:words 4-5}} on "Service Date: 12/22/2026 9:15 AM EST" gives "9:15 AM".
//   between "A" and "B" · after "A" · before "B" · words 4-5 (negative = from the end: words -3 to -2) · chars 1-5 ·
//   trim 2,1 (drop 2 characters at the start, 1 at the end) · /pattern/ (its first (group), or the whole match)
//   Steps chain with |, e.g.  between "Date:" and "EST" | words 2-3.  An inline part replaces the saved one.
// Everything above "storage" is pure and unit-tested in vars/test/.
globalThis.PageVars = globalThis.PageVars || (() => {
  const STORAGE_KEY = "pageVars";
  const MSG = { REFRESH: "pagevars-refresh", ALLOW: "pagevars-allow", CHANGED: "pagevars-changed", WATCH: "pagevars-watch" };
  // chrome.storage.session: { at, seq, tabId, url, ids: { [varId]: value } } - what the last read confirmed on the working tab
  const CONFIRM_KEY = "pageVarsConfirm";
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
  // How the pages are read (Tasks > {{ }} > Reading the page). Every timing lives here, nowhere else.
  //   source:      "working" = only the tab you're working in (the front tab of the window you used last, or the web
  //                tab you used last when that's an extension page); "any" = any open tab on that site, best first.
  //   visibleOnly: ignore elements that aren't shown (Salesforce keeps earlier records hidden on the page).
  //   liveForSec:  a value is shown as current (blue) only this long after a read confirmed it on the working tab.
  //   pollSec:     while Tasks shows a page variable, read the working tab this often.
  //   settleMs:    after the page changes (a new record, new address), wait until it's been quiet this long before reading.
  //   settleMaxMs: give up waiting for quiet after this long (the value then counts as not confirmed).
  //   copyWaitMs:  ⧉ waits this long for a fresh read; a value not confirmed by then is left as {{name}}.
  //   showOld:     show (grey) and copy the last value seen when it can't be confirmed now.
  const READ_DEFAULTS = { source: "working", visibleOnly: true, liveForSec: 10, pollSec: 3, settleMs: 400, settleMaxMs: 5000, copyWaitMs: 3000, showOld: false };
  const READ_LIMITS = { liveForSec: [2, 600], pollSec: [1, 120], settleMs: [0, 5000], settleMaxMs: [500, 30000], copyWaitMs: [500, 15000] };
  function normRead(raw) {
    const r = Object.assign({}, READ_DEFAULTS, isObj(raw) ? raw : {}), out = {};
    out.source = r.source === "any" ? "any" : "working";
    out.visibleOnly = r.visibleOnly !== false;
    out.showOld = r.showOld === true;
    for (const [k, [lo, hi]] of Object.entries(READ_LIMITS)) {
      const n = Number(r[k]);
      out[k] = Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : READ_DEFAULTS[k];
    }
    return out;
  }
  // The tab you're working in: the front web tab of the window you used last; when that window shows an extension
  // page (like Tasks in a tab), the web tab you used last. null when no web page is open.
  function workingTab(tabs, focusedWindowId) {
    const web = (tabs || []).filter(t => pageOf(t.url));
    const front = web.find(t => t.active && t.windowId === focusedWindowId);
    if (front) return front;
    return web.slice().sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0] || null;
  }
  // Is a variable's value confirmed right now? confirm = { at, ids: { [varId]: value } } from the last read of the working tab.
  function confirmed(v, store, now = Date.now()) {
    const c = store && store.confirm;
    if (!c || !c.ids || !Object.prototype.hasOwnProperty.call(c.ids, v.id)) return false;
    return c.ids[v.id] === v.value && now - c.at <= normRead(store.read).liveForSec * 1000;
  }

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

  // ---------------- part of a value ----------------
  // Splits "a | b" into steps, keeping | inside "quotes".
  function splitSteps(spec) {
    const out = [];
    let cur = "", q = false;
    for (const ch of String(spec ?? "")) {
      if (ch === '"') q = !q;
      if (ch === "|" && !q) { out.push(cur.trim()); cur = ""; continue; }
      cur += ch;
    }
    out.push(cur.trim());
    return out.filter(Boolean);
  }
  const unq = t => { t = String(t).trim(); return t.length >= 2 && t[0] === '"' && t[t.length - 1] === '"' ? t.slice(1, -1) : t; };
  const Q = t => `"${String(t).replace(/"/g, "")}"`;
  function parseStep(st) {
    let m;
    if ((m = /^between\s+("[^"]*"|.*?)\s+and\s+("[^"]*"|.*)$/i.exec(st))) return { kind: "between", a: unq(m[1]), b: unq(m[2]) };
    if ((m = /^after\s+("[^"]*"|.+)$/i.exec(st))) return { kind: "between", a: unq(m[1]), b: "" };
    if ((m = /^before\s+("[^"]*"|.+)$/i.exec(st))) return { kind: "between", a: "", b: unq(m[1]) };
    if ((m = /^(words?|chars?|characters?|letters?)\s+(-?\d+)(?:\s*(?:to|-|\.\.)\s*(-?\d+))?$/i.exec(st)))
      return { kind: /^w/i.test(m[1]) ? "words" : "chars", from: Number(m[2]), to: m[3] !== undefined ? Number(m[3]) : Number(m[2]) };
    if ((m = /^trim\s+(\d+)(?:\s*[, ]\s*(\d+))?$/i.exec(st))) return { kind: "trim", start: Number(m[1]), end: Number(m[2] || 0) };
    if ((m = /^\/(.+)\/([a-z]*)$/.exec(st))) {
      try { return { kind: "regex", source: m[1], re: new RegExp(m[1], m[2].replace(/[gy]/g, "")) }; }
      catch (e) { return { error: `The pattern ${st} isn't valid (${e.message}).` }; }
    }
    return { error: `Couldn't read "${st}". Try: between "A" and "B", words 4-5, chars 1-5, trim 2,1 or /pattern/.` };
  }
  function parsePart(spec) {
    const steps = splitSteps(spec).map(parseStep);
    const bad = steps.find(x => x.error);
    return bad ? { error: bad.error, steps: [] } : { steps };
  }
  // 1-based positions, negative counted from the end; inclusive.
  function pickRange(list, from, to) {
    const n = list.length, at = i => i > 0 ? i - 1 : i < 0 ? n + i : 0;
    let a = at(from), b = at(to);
    if (a > b) [a, b] = [b, a];
    a = Math.max(0, a); b = Math.min(n - 1, b);
    return a > b ? null : list.slice(a, b + 1);
  }
  function runStep(st, text) {
    if (st.kind === "between") {
      let s = 0, e = text.length;
      if (st.a) { const i = text.toLowerCase().indexOf(st.a.toLowerCase()); if (i < 0) return null; s = i + st.a.length; }
      if (st.b) { const i = text.toLowerCase().indexOf(st.b.toLowerCase(), s); if (i < 0) return null; e = i; }
      return text.slice(s, e).trim();
    }
    if (st.kind === "words") { const r = pickRange(text.split(/\s+/).filter(Boolean), st.from, st.to); return r && r.join(" "); }
    if (st.kind === "chars") { const r = pickRange([...text], st.from, st.to); return r && r.join(""); }
    if (st.kind === "trim") { const c = [...text]; return c.slice(st.start, Math.max(st.start, c.length - st.end)).join(""); }
    if (st.kind === "regex") { const m = st.re.exec(text); return m ? (m[1] !== undefined ? m[1] : m[0]).trim() : null; }
    return text;
  }
  // The part of a value that a spec asks for. { text } | { text: "", nomatch: true } | { error }.
  function applyPart(value, spec) {
    let text = String(value ?? "");
    if (!spec || !String(spec).trim()) return { text };
    const p = parsePart(spec);
    if (p.error) return { error: p.error, text: "" };
    for (const st of p.steps) {
      const r = runStep(st, text);
      if (r === null || r === undefined) return { text: "", nomatch: true };
      text = r;
    }
    return text ? { text } : { text: "", nomatch: true };
  }
  // The words of a value, numbered, to help pick "words N-M".
  const numberedWords = value => String(value ?? "").split(/\s+/).filter(Boolean).map((w, i) => `${i + 1} ${w}`).join(" · ");
  // The fields of the part editor <-> a spec. Fields: { mode: all|between|words|chars|regex|custom, a, b, from, to, re, trimStart, trimEnd, custom }
  function partFields(spec) {
    const f = { mode: "all", a: "", b: "", from: "", to: "", re: "", trimStart: 0, trimEnd: 0, custom: "" };
    const raw = String(spec ?? "").trim();
    if (!raw) return f;
    const steps = splitSteps(raw).map(parseStep);
    const trims = steps.filter(x => x.kind === "trim"), main = steps.filter(x => x.kind !== "trim");
    const simple = !steps.some(x => x.error) && main.length <= 1 && trims.length <= 1 && (!trims.length || steps[steps.length - 1].kind === "trim");
    if (!simple) return Object.assign(f, { mode: "custom", custom: raw });
    const st = main[0];
    if (st) {
      f.mode = st.kind;
      if (st.kind === "between") { f.a = st.a; f.b = st.b; }
      if (st.kind === "words" || st.kind === "chars") { f.from = String(st.from); f.to = String(st.to); }
      if (st.kind === "regex") f.re = st.source;
    } else f.mode = "all";
    if (trims.length) { f.trimStart = trims[0].start; f.trimEnd = trims[0].end; }
    return f;
  }
  function partSpec(f) {
    if (f.mode === "custom") return String(f.custom || "").trim();
    const steps = [];
    if (f.mode === "between" && (f.a || f.b)) steps.push(f.a && f.b ? `between ${Q(f.a)} and ${Q(f.b)}` : f.a ? `after ${Q(f.a)}` : `before ${Q(f.b)}`);
    if ((f.mode === "words" || f.mode === "chars") && String(f.from).trim()) {
      const a = parseInt(f.from, 10), b = String(f.to).trim() ? parseInt(f.to, 10) : a;
      if (a && b) steps.push(`${f.mode} ${a}${b !== a ? (b < 0 || a < 0 ? " to " : "-") + b : ""}`);
    }
    if (f.mode === "regex" && f.re) steps.push(`/${f.re}/`);
    const ts = Math.max(0, parseInt(f.trimStart, 10) || 0), te = Math.max(0, parseInt(f.trimEnd, 10) || 0);
    if (ts || te) steps.push(`trim ${ts},${te}`);
    return steps.join(" | ");
  }

  // A small editor for a variable's part, with a live preview on the real value (used in the page's name box and in Tasks > {{ }}).
  // doc: the document to build in; onChange(spec) on every change. Returns { el, spec(), setValue(v) }.
  function partEditor(doc, value, spec, onChange = () => {}) {
    const mk = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
    const f = partFields(spec);
    const wrap = mk("div", "pe");
    const row = (...kids) => { const r = mk("div", "pe-row"); r.append(...kids); wrap.append(r); return r; };
    const input = (val, ph, cls = "") => { const i = mk("input", cls); i.value = val; i.placeholder = ph; i.spellcheck = false; return i; };
    const mode = mk("select");
    [["all", "The whole value"], ["between", "Text between…"], ["words", "Words number…"], ["chars", "Characters number…"], ["regex", "A pattern (regex)"], ["custom", "Written out"]]
      .forEach(([v, t]) => { const o = mk("option", "", t); o.value = v; mode.append(o); });
    mode.value = f.mode;
    row(mk("span", "pe-k", "Take"), mode);
    const a = input(f.a, "after this (empty = from the start)"), b = input(f.b, "and before this (empty = to the end)");
    const rBetween = row(a, b);
    const from = input(f.from, "from", "pe-n"), to = input(f.to, "to", "pe-n");
    const rRange = row(mk("span", "pe-k", "from"), from, mk("span", "pe-k", "to"), to);
    const words = mk("div", "pe-words");
    wrap.append(words);
    const re = input(f.re, "e.g. \\d+:\\d+ [AP]M  (a (group) takes just that part)");
    const rRe = row(re);
    const custom = input(f.custom, 'e.g. between "Date:" and "EST" | words 2-3');
    const rCustom = row(custom);
    const ts = input(String(f.trimStart || ""), "0", "pe-n"), te = input(String(f.trimEnd || ""), "0", "pe-n");
    const rTrim = row(mk("span", "pe-k", "then drop"), ts, mk("span", "pe-k", "characters at the start and"), te, mk("span", "pe-k", "at the end"));
    const res = mk("div", "pe-res");
    wrap.append(res);
    let val = String(value ?? "");
    const fields = () => ({ mode: mode.value, a: a.value, b: b.value, from: from.value, to: to.value, re: re.value, trimStart: ts.value, trimEnd: te.value, custom: custom.value });
    const draw = () => {
      const m = mode.value;
      rBetween.hidden = m !== "between"; rRange.hidden = m !== "words" && m !== "chars";
      rRe.hidden = m !== "regex"; rCustom.hidden = m !== "custom"; rTrim.hidden = m === "custom";
      words.hidden = m !== "words" && m !== "chars";
      words.textContent = m === "words" ? "Words: " + (numberedWords(val) || "(no value yet)") + "  ·  negative numbers count from the end"
        : m === "chars" ? `Characters: ${[...val].length} in all (1 = the first; -1 = the last)` : "";
      const sp = partSpec(fields());
      const r = applyPart(val, sp);
      res.className = "pe-res" + (r.error || r.nomatch ? " bad" : "");
      res.textContent = !val ? "Result: (no value yet to try it on)" : r.error ? r.error : r.nomatch ? "Result: nothing matches in the value now" : "Result: " + r.text;
      return sp;
    };
    const changed = () => onChange(draw());
    [mode, a, b, from, to, re, custom, ts, te].forEach(e => { e.addEventListener("input", changed); e.addEventListener("change", changed); });
    // keys typed here must not reach the page or the Tasks shortcuts
    ["keydown", "keyup", "keypress"].forEach(t => wrap.addEventListener(t, e => e.stopPropagation()));
    draw();
    return { el: wrap, spec: () => partSpec(fields()), setValue: v => { val = String(v ?? ""); draw(); } };
  }

  const newId = () => "pv-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // "{{ WO number }}" / " WO  number " -> "WO number". "" when it can't be a name.
  function cleanName(name) {
    const s = String(name ?? "").replace(/^\s*\{\{|\}\}\s*$/g, "").replace(/\s+/g, " ").trim();
    return /^[\p{L}\p{N}_][\p{L}\p{N}_ .#\-]{0,39}$/u.test(s) ? s : "";
  }
  const key = name => cleanName(name).toLowerCase();
  const same = (a, b) => !!key(a) && key(a) === key(b);

  // "Service: words 4-5" -> { name: "Service", spec: "words 4-5" }; spec is null without a colon.
  function splitToken(inner) {
    const s = String(inner ?? ""), i = s.indexOf(":");
    return i < 0 ? { name: s, spec: null } : { name: s.slice(0, i), spec: s.slice(i + 1).trim() };
  }
  const tokenKey = inner => key(splitToken(inner).name);

  // The names used in a text, in order, once each (as first written).
  function names(text) {
    const out = [], seen = new Set();
    for (const m of String(text ?? "").matchAll(RE)) {
      if (isReserved(m[1])) continue;
      const k = tokenKey(m[1]);
      if (k && !seen.has(k)) { seen.add(k); out.push(cleanName(splitToken(m[1]).name)); }
    }
    return out;
  }
  // page variables only (these need the tabs read)
  const hasVars = text => names(text).length > 0;
  // page or built-in variables (these are drawn as values)
  const hasTokens = text => { for (const m of String(text ?? "").matchAll(RE)) if (isReserved(m[1]) || tokenKey(m[1])) return true; return false; };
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
        part: String(v.part || "").slice(0, 200),
        value: cleanValue(v.value), seenAt: String(v.seenAt || ""), seenUrl: String(v.seenUrl || ""), seenTitle: String(v.seenTitle || ""),
        live: !!v.live, blocked: !!v.blocked, createdAt: String(v.createdAt || "")
      });
    }
    return { vars, clock: normClock(isObj(raw) ? raw.clock : null), read: normRead(isObj(raw) ? raw.read : null) };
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
      part: String(pick.part || "").slice(0, 200),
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
    const out = String(text ?? "").replace(RE, (m, n) => {
      if (isReserved(n)) return m;
      const t = splitToken(n);
      return same(t.name, oldName) ? (count++, `{{${newName}${t.spec !== null ? ":" + t.spec : ""}}}`) : m;
    });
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

  // How a variable stands: "live" (confirmed on the working tab in the last few seconds), "old" (only a last-seen value),
  // "none" (no value yet). With no store, only "old" / "none": nothing counts as current without a confirming read.
  const state = (v, store, now = Date.now()) => !v ? "missing" : v.value && confirmed(v, store, now) ? "live" : v.value ? "old" : "none";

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
      const tok = splitToken(m[1]), name = cleanName(tok.name);
      if (!name) continue;
      if (m.index > at) out.push({ text: s.slice(at, m.index) });
      out.push(varSeg(store, name, tok.spec, m[0], now));
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push({ text: s.slice(at) });
    return out;
  }

  // One page variable in a text, with its part taken: state live | old | unconfirmed | none | missing | nomatch | bad.
  // "unconfirmed": there is a last-seen value but it isn't confirmed on the page you're on, and Settings say not to show it.
  function varSeg(store, name, spec, raw, now = Date.now()) {
    const v = byName(store, name), seg = { name, raw, var: v, state: state(v, store, +now), spec };
    if (!v) return seg;
    if (seg.state === "old" && !normRead(store.read).showOld) seg.state = "unconfirmed";
    const part = spec !== null && spec !== undefined ? spec : v.part;
    seg.part = part || "";
    if (spec !== null && spec !== undefined && parsePart(spec).error) return Object.assign(seg, { state: "bad", error: parsePart(spec).error });
    if (!v.value || seg.state === "unconfirmed") return seg;
    const r = applyPart(v.value, part);
    if (r.error) return Object.assign(seg, { state: "bad", error: r.error });
    if (r.nomatch) return Object.assign(seg, { state: "nomatch" });
    seg.value = r.text;
    return seg;
  }

  // The text with every {{name}} that has a value filled in. One with no value stays as {{name}}.
  // Returns { text, old: [names filled with a last-seen value], missing: [names left as they are],
  //           unconfirmed: [names left as they are because their value isn't confirmed on the page you're on] }.
  function fill(text, store, now = new Date()) {
    const old = [], missing = [], unconfirmed = [];
    const note = (arr, n) => { if (!arr.some(x => same(x, n) || x === n)) arr.push(n); };
    const out = String(text ?? "").replace(RE, (m, n) => {
      const r = parseReserved(n);
      if (r) { if (r.error) { note(missing, n.trim()); return m; } return clockValue(r, store.clock, now); }
      const tok = splitToken(n), name = cleanName(tok.name);
      if (!name) return m;
      const seg = varSeg(store, name, tok.spec, m, now);
      if (seg.state === "live") return seg.value;
      if (seg.state === "old") { note(old, seg.var.name); return seg.value; }
      if (seg.state === "unconfirmed") { note(unconfirmed, seg.var.name); return m; }
      note(missing, seg.var ? seg.var.name + (tok.spec !== null ? ":" + tok.spec : "") : name);
      return m;
    });
    return { text: out, old, missing, unconfirmed };
  }

  // What a page is asked to read for a variable, on one tab. loose: the tab shows the same kind of page as where it
  // was saved, so the CSS path alone is trusted; on other pages the label next to it must match too.
  const specFor = (v, tabUrl, read) => {
    const p = pageOf(tabUrl), r = normRead(read);
    return { id: v.id, chain: v.chain, label: v.label, labelHow: v.labelHow, strong: v.strong, loose: !!p && shape(p.path) === shape(v.path),
      visibleOnly: r.visibleOnly };
  };

  // Which open tabs to read for a variable, best first:
  // the tab you are looking at, then tabs on the same page as where it was saved, then other tabs on the same site,
  // most recently used first. Tabs on other sites are never read.
  // tabs: [{ id, url, active, lastAccessed, windowId }]; focusedWindowId: the last focused window.
  function tabsFor(v, tabs, focusedWindowId, read) {
    if (normRead(read).source === "working") {
      const w = workingTab(tabs, focusedWindowId), p = w && pageOf(w.url);
      return p && p.host === v.host ? [w] : [];
    }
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

  // A tooltip for a page variable in a text (with its part).
  function describeSeg(seg, now = new Date()) {
    const v = seg.var;
    if (!v) return describe(null, now);
    if (seg.state === "unconfirmed") return `{{${v.name}}} isn't confirmed on the page you're on, so it isn't shown or copied.\n` +
      `Open its page (${v.title || v.host}) in the tab you're working in. Last seen ${ago(v.seenAt, now)}: ${v.value}` +
      (v.blocked ? `\nChrome doesn't let me read ${v.host}: allow it in Tasks > {{ }}.` : "");
    if (seg.state === "bad") return `{{${seg.raw.slice(2, -2).trim()}}}: ${seg.error}`;
    const partNote = seg.part ? `\nPart: ${seg.part}, of "${v.value}"` : "";
    if (seg.state === "nomatch") return `{{${v.name}}}: the part (${seg.part}) isn't in the value now:\n"${v.value}"`;
    return describe(v, now, seg.state).replace(`= ${v.value}`, `= ${seg.value ?? v.value}`) + partNote;
  }

  // A tooltip for one variable.
  function describe(v, now = new Date(), st = v ? (v.value ? "old" : "none") : "missing") {
    if (!v) return "No such variable yet: right-click the element on its page > Save as a {{variable}} for Tasks…";
    const where = v.seenTitle || v.title || v.host;
    if (st === "live") return `{{${v.name}}} = ${v.value}\nJust read from the page you're on: ${where}`;
    if (st === "old" || st === "unconfirmed") return `{{${v.name}}} = ${v.value}\nLast seen ${ago(v.seenAt, now)} on ${where}. ` +
      (v.blocked ? `Chrome doesn't let me read ${v.host}: allow it in Tasks > {{ }} variables.` : `Not confirmed on the page you're on, so this may be out of date.`);
    return `{{${v.name}}} has no value yet. Open ${v.title || v.host} so I can read it.`;
  }

  // ---------------- storage (extension pages and the background) ----------------
  async function loadConfirm() {
    try { const d = await chrome.storage.session.get(CONFIRM_KEY); return d[CONFIRM_KEY] || { at: 0, ids: {} }; } catch { return { at: 0, ids: {} }; }
  }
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
    (globalThis.ExtChanges ? ExtChanges.on : f => chrome.storage.onChanged.addListener(f))((changes, area) => {   // in a page: from the background (changes.js)
      if (area === "local" && changes[STORAGE_KEY]) fn(normalize(changes[STORAGE_KEY].newValue));
    });
  }

  return { CONFIRM_KEY, READ_DEFAULTS, READ_LIMITS, normRead, workingTab, confirmed, loadConfirm, STORAGE_KEY, MSG, RE, RESERVED, ZONES, CLOCK_DEFAULTS, isReserved, zoneOf, zoneLabel, normClock, parseReserved, clockValue, describeClock,
    hasTokens, usesClock, splitToken, parsePart, applyPart, numberedWords, partFields, partSpec, partEditor, varSeg, describeSeg, cleanName, same, names, shape, specFor, hasVars, cleanValue, normalize, byName, byId, pageOf, sitePattern,
    put, rename, remove, restore, renameInText, renameInTree, state, segments, fill, tabsFor, applyReads, ago, describe,
    load, save, mutate, onChange };
})();
if (typeof module !== "undefined") module.exports = globalThis.PageVars;
