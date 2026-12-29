// Search in Tasks, like Workflowy's: type in the box and the view you are on (All, a focused task, This page,
// Up next) shows only the tasks that match, with the tasks they sit in, so you can see where each one is.
// Matches are highlighted. Clearing the box brings the full view back.
//
// What you can type (case doesn't matter):
//   wo 1234          both words, in any order (each word: anywhere in the text, or from the start of a word: Settings)
//   "ry ti"          exactly these letters, spaces included
//   -done            leaves out tasks with this word
//   a OR b           either one
// Pure functions only (no page), so they are tested in node (test/search.test.js).
globalThis.TaskSearch = (() => {
  // the search settings and their usual values (kept with the other Tasks settings, see timers.js)
  const DEFAULTS = {
    searchOn: true,              // show the search box
    searchKey: "Ctrl+F",         // the key that puts the cursor in it ("" = none)
    searchWords: "anywhere",     // "anywhere": a word matches anywhere in the text · "start": only from the start of a word (Workflowy)
    searchKids: "matching",      // under a match show "matching" sub-tasks only (Workflowy) or "all" its sub-tasks
    searchClosed: true,          // closed (done or N/A) tasks are searched too
    searchLinks: false,          // a task's page address is searched too
    searchMark: true,            // highlight what matched
    searchDelayMs: 120           // wait this long after the last key before searching (keeps typing smooth with big lists)
  };
  const DELAY = { min: 0, max: 2000 };

  function norm(s) {
    const o = Object.assign({}, DEFAULTS, s && typeof s === "object" ? s : {});
    const out = {};
    out.searchOn = o.searchOn !== false;
    out.searchKey = typeof o.searchKey === "string" ? o.searchKey.trim().slice(0, 40) : DEFAULTS.searchKey;
    out.searchWords = o.searchWords === "start" ? "start" : "anywhere";
    out.searchKids = o.searchKids === "all" ? "all" : "matching";
    out.searchClosed = o.searchClosed !== false;
    out.searchLinks = o.searchLinks === true;
    out.searchMark = o.searchMark !== false;
    const d = Math.round(Number(o.searchDelayMs));
    out.searchDelayMs = Number.isFinite(d) ? Math.min(DELAY.max, Math.max(DELAY.min, d)) : DEFAULTS.searchDelayMs;
    return out;
  }

  const lower = s => String(s ?? "").toLocaleLowerCase();
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // The text typed -> { alts: [{ inc: [term], exc: [term] }] } (null when there is nothing to search for).
  // A term: { text, exact } (exact = it was in quotes).
  function parse(q) {
    const s = String(q ?? "");
    const tokens = [];
    const re = /(-?)"([^"]*)"?|(\S+)/g;
    let m;
    while ((m = re.exec(s))) {
      if (m[3] !== undefined) {
        const w = m[3];
        if (w === "OR") tokens.push({ or: true });
        else if (w.length > 1 && w[0] === "-") tokens.push({ text: lower(w.slice(1)), neg: true });
        else if (w !== "-") tokens.push({ text: lower(w) });
      } else if (m[2]) tokens.push({ text: lower(m[2]), neg: !!m[1], exact: true });
    }
    const alts = [];
    let cur = { inc: [], exc: [] };
    for (const t of tokens) {
      if (t.or) { if (cur.inc.length || cur.exc.length) alts.push(cur); cur = { inc: [], exc: [] }; continue; }
      (t.neg ? cur.exc : cur.inc).push({ text: t.text, exact: !!t.exact });
    }
    if (cur.inc.length || cur.exc.length) alts.push(cur);
    return alts.length ? { alts } : null;
  }

  // Where a term is found in already-lowercased text (-1: not there).
  function findTerm(text, term, words, from = 0) {
    if (term.exact || words !== "start") return text.indexOf(term.text, from);
    const re = new RegExp("(^|[^\\p{L}\\p{N}])" + escRe(term.text), "gu");
    re.lastIndex = from;
    const m = re.exec(text);
    return m ? m.index + m[1].length : -1;
  }
  const has = (text, term, words) => findTerm(text, term, words) >= 0;

  // Does this text match? text: already lowercased.
  function test(text, parsed, words = DEFAULTS.searchWords) {
    if (!parsed) return true;
    return parsed.alts.some(a => (a.inc.length || a.exc.length) &&
      a.inc.every(t => has(text, t, words)) && !a.exc.some(t => has(text, t, words)));
  }

  // The parts of a text to highlight: [[start, end]] sorted and joined (text: as shown, any case).
  function ranges(text, parsed, words = DEFAULTS.searchWords) {
    if (!parsed) return [];
    const low = lower(text);
    if (low.length !== String(text).length) return [];     // a letter changed length in lower case: don't guess
    const out = [];
    for (const a of parsed.alts) for (const t of a.inc) {
      if (!t.text) continue;
      for (let i = findTerm(low, t, words); i >= 0; i = findTerm(low, t, words, i + t.text.length)) out.push([i, i + t.text.length]);
    }
    out.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
    const joined = [];
    for (const r of out) {
      const last = joined[joined.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else joined.push(r.slice());
    }
    return joined;
  }

  // Which tasks of a view to show. list: the view's tasks (each with children). textOf(n): what to search in a task.
  // keep(n): false = skip this task and everything under it (closed tasks when they aren't searched).
  // Returns { hit: Set of ids that match, path: Set of ids that have a match under them, show: Set of ids to show,
  // count: how many match }. kids "all": everything under a match is shown too.
  function filter(list, parsed, textOf, opts = {}) {
    const words = opts.words || DEFAULTS.searchWords, all = opts.kids === "all", keep = opts.keep || (() => true);
    const hit = new Set(), path = new Set(), show = new Set();
    const addAll = n => { if (!keep(n)) return; show.add(n.id); for (const c of n.children) addAll(c); };
    // returns true when n or something under it matches
    const walk = n => {
      if (!keep(n)) return false;
      const me = test(lower(textOf(n)), parsed, words);
      let under = false;
      for (const c of n.children) if (walk(c)) under = true;
      if (me) hit.add(n.id);
      if (under) path.add(n.id);
      if (me || under) show.add(n.id);
      if (me && all) for (const c of n.children) addAll(c);
      return me || under;
    };
    for (const n of list) walk(n);
    return { hit, path, show, count: hit.size };
  }

  // "Ctrl+F", "Alt+S", "/", "Ctrl+Space" … -> does this key event match? ("" never matches)
  function keyMatches(e, spec) {
    const s = String(spec || "").trim();
    if (!s) return false;
    const parts = s.split("+").map(p => p.trim()).filter(Boolean);
    if (s.endsWith("+")) parts.push("+");
    const key = parts.pop();
    if (!key) return false;
    const mods = new Set(parts.map(p => p.toLowerCase()));
    const want = { ctrl: mods.has("ctrl") || mods.has("control"), alt: mods.has("alt"), shift: mods.has("shift"), meta: mods.has("meta") || mods.has("cmd") };
    if (!!e.ctrlKey !== want.ctrl || !!e.altKey !== want.alt || !!e.metaKey !== want.meta) return false;
    if (key.length === 1 && !/[a-z0-9]/i.test(key)) return e.key === key;        // like "/": Shift may be needed to type it
    if (!!e.shiftKey !== want.shift) return false;
    if (lower(key) === "space") return e.key === " " || e.code === "Space";      // the Settings boxes write the space bar as "Space"
    return lower(e.key) === lower(key);
  }

  return { DEFAULTS, DELAY, norm, parse, test, ranges, filter, keyMatches, lower };
})();
if (typeof module !== "undefined") module.exports = globalThis.TaskSearch;
