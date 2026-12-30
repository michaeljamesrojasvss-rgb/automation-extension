// Task timers. Pure functions on the tasks document (unit-tested in tasks/test/), shared by the
// Tasks page and the background (alarms, notifications, the overdue badge).
//
// node.autoTimer  a planned timer: { seconds, ask, question, start, repeat }
//                   seconds   its length (0 when it asks)
//                   ask       true: ask "how long?" when it starts (question = what to ask, e.g. "When is the ETA?")
//                   start     "afterPrevious" when the task above is done or N/A · "manual" · "now" as soon as it's added
//                   repeat    true: a recurring task - ticking it done finishes this round only: the task stays open,
//                             its done sub-tasks open again and the planned timer starts again from the tick
//                             (node.lastRoundAt = when the last round was done). "Done for good" ends it.
//                 Older / template shapes are accepted: { duration: "5m" }, { minutes: 5 }, { ask, question }.
// node.timer      a running timer: { state: "running", startedAt, dueAt, seconds, notifiedAt }
//                 or one waiting for its length: { state: "ask", question, startedAt }
// A timer ends only when its task is done / N/A (or a branch above it goes N/A), or you stop it.
// Settings (chrome.storage "taskSettings", the Tasks ⚙ Settings window): quick timer lengths, snooze lengths, the alert's two buttons,
// remind-again interval, fold-when-done, parent-done-with-its-sub-tasks, and the priority levels [{ id, name, color }] (first = highest).
globalThis.TaskTimers = globalThis.TaskTimers || (() => {
  const Store = globalThis.TaskStore || (typeof require !== "undefined" ? require("./tasks-store.js") : null);
  const STARTS = ["afterPrevious", "manual", "now"];
  const SETTINGS_KEY = "taskSettings";
  const DEFAULT_PRIORITIES = [
    { id: "high", name: "High", color: "#e53935" },
    { id: "medium", name: "Medium", color: "#fb8c00" },
    { id: "low", name: "Low", color: "#1e88e5" }
  ];
  const DEFAULT_SETTINGS = { quick: "2, 5, 10, 15, 30", snoozes: "1m, 3m, 5m, 10m", alertMode: "snooze", alertSnoozes: "5m, 10m", remind: "5", foldDone: true, parentDone: true, copyMarks: true, priorities: DEFAULT_PRIORITIES,
    // page links: how a newly connected page matches ("exact" or "under"), and whether ?query / #part count when matching
    linkMatch: "exact", linkIgnoreQuery: false, linkIgnoreHash: true,
    // keeping the list quick after years of use: closed tasks shown at a time, days before a closed task is archived
    // (0 = never), timer history entries kept per task
    closedShown: 50, archiveDays: 30, historyKeep: 100,
    // show a tick, N/A, new task, rename, move or removal in the view where it was made at once, before it is saved
    showAtOnce: true,
    // a spare copy of the whole list outside IndexedDB every so many hours (0 = never); how many changed tasks a
    // saved change sends to the other open views (more: they read the list again)
    backupHours: 24, noticeMax: 200,
    // the key that shows or hides the sub-tasks of the selected task (or the one being edited), like Workflowy's ("" = none)
    foldKey: "Ctrl+Space" };
  const iso = d => new Date(d).toISOString();

  // "5" (minutes), "30s", "5m", "1h 30", "1h 30m", "1.5h" -> seconds. With allowClock also "3:30 pm", "15:30",
  // "3pm" -> seconds until then (today, or tomorrow if passed; no am/pm: the next time the clock shows it). -1 = can't read.
  function parseDuration(text, allowClock = true, now = new Date()) {
    const t = String(text ?? "").trim().toLowerCase();
    if (!t) return -1;
    if (/^\d+(\.\d+)?$/.test(t)) return Math.round(parseFloat(t) * 60);
    let m = t.match(/^(\d+)\s*h(?:ours?|rs?)?\s+(\d+)$/);
    if (m) return +m[1] * 3600 + +m[2] * 60;
    m = t.match(/^(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?)?\s*(?:(\d+(?:\.\d+)?)\s*m(?:in(?:ute)?s?)?)?\s*(?:(\d+)\s*s(?:ec(?:ond)?s?)?)?$/);
    if (m && (m[1] || m[2] || m[3])) return Math.round((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0));
    m = allowClock && t.match(/^(\d{1,2})(?::(\d\d))?\s*(am|pm|a|p)?$/);
    if (m && (m[2] || m[3])) {
      let h = +m[1];
      const mi = m[2] ? +m[2] : 0;
      if (h > 23 || mi > 59) return -1;
      if (m[3]) h = (h % 12) + (m[3][0] === "p" ? 12 : 0);
      const target = new Date(now);
      target.setHours(h, mi, 0, 0);
      let diff = Math.round((target - now) / 1000);
      if (!m[3]) while (diff <= 0) diff += 12 * 3600;
      else if (diff <= 0) diff += 24 * 3600;
      return diff;
    }
    return -1;
  }

  // "2, 5m, 30s" -> [120, 300, 30] (bad parts skipped)
  const durationList = text => String(text ?? "").split(/[,;]/).map(p => parseDuration(p, false)).filter(s => s > 0);

  // The snooze buttons' lengths in seconds, no repeats, never empty.
  function snoozeList(settings) {
    const secs = [...new Set(durationList(settings.snoozes))];
    return secs.length ? secs : durationList(DEFAULT_SETTINGS.snoozes);
  }

  // The two buttons on a timer's notification (Chrome allows no more): [{ title, action }], action =
  // "done", "pick" (choose a length in snooze.html) or a snooze length in seconds.
  function alertButtons(settings) {
    const snoozeBtn = secs => ({ title: `Snooze ${durLabel(secs)}`, action: secs });
    if (settings.alertMode === "snooze") return alertSnoozeList(settings.alertSnoozes).map(snoozeBtn);
    const list = snoozeList(settings);
    return [{ title: "✓ Done", action: "done" }, list.length > 1 ? { title: "Snooze…", action: "pick" } : snoozeBtn(list[0])];
  }
  // Exactly two different lengths, or the default two.
  function alertSnoozeList(text) {
    const secs = [...new Set(durationList(text))];
    return secs.length === 2 ? secs : durationList(DEFAULT_SETTINGS.alertSnoozes);
  }

  // 45 -> "45s", 300 -> "5m", 5400 -> "1h 30m"
  function durLabel(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return sec + "s";
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    if (h) return h + "h" + (m ? " " + m + "m" : "");
    return m + "m" + (s ? " " + s + "s" : "");
  }

  // Countdown text: 252 -> "4:12", 3723 -> "1:02:03"
  function clock(sec) {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const p = n => String(n).padStart(2, "0");
    return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
  }

  // Any planned-timer shape -> { seconds, ask, question, start } or null
  function normAuto(at) {
    if (!at || typeof at !== "object") return null;
    let secs = 0;
    if (typeof at.seconds === "number") secs = at.seconds;
    else if (at.duration !== undefined) secs = Math.max(0, parseDuration(String(at.duration), false));
    else if (typeof at.minutes === "number") secs = at.minutes * 60;
    let question = String(at.question ?? "");
    let ask = at.ask;
    if (typeof ask === "string") { if (ask.trim() && !question) question = ask; ask = !!ask.trim(); }
    ask = !!ask;
    const start = STARTS.includes(at.start) ? at.start : "afterPrevious";
    if (!ask && secs <= 0) return null;
    return Object.assign({ seconds: ask ? 0 : Math.round(secs), ask, question, start }, at.repeat ? { repeat: true } : {});
  }

  // "5m, after the task above" etc.
  function planLabel(at) {
    const a = normAuto(at);
    if (!a) return "";
    const what = a.ask ? "asks how long" : durLabel(a.seconds);
    const when = { afterPrevious: "after the task above", manual: "when you start it", now: "when added" }[a.start];
    return `${what}, ${when}` + (a.repeat ? ", repeats when ticked" : "");
  }

  // A recurring task: its planned timer repeats (notes never do).
  const isRepeating = n => !!(n && !n.note && !n.done && !n.cancelled && (normAuto(n.autoTimer) || {}).repeat);
  // "every 15m" / "asks how long each round"
  const repeatLabel = n => { const a = normAuto(n && n.autoTimer); return !a ? "" : a.ask ? "asks how long each round" : "every " + durLabel(a.seconds); };

  const history = (n, kind, what, now) => { n.history.push({ at: iso(now), kind, what }); };

  // Starts (or restarts) a timer on a task.
  function start(doc, id, seconds, now = new Date(), why = "") {
    const f = Store.find(doc, id);
    if (!f || !(seconds > 0)) return false;
    seconds = Math.round(seconds);
    f.node.timer = { state: "running", startedAt: iso(now), dueAt: iso(+new Date(now) + seconds * 1000), seconds, notifiedAt: "" };
    history(f.node, "start", why || `timer ${durLabel(seconds)} started`, now);
    return true;
  }

  const snooze = (doc, id, seconds, now = new Date()) => start(doc, id, seconds, now, `snoozed ${durLabel(seconds)}`);

  // A timer that waits for you to say how long.
  function askFor(doc, id, question, now = new Date()) {
    const f = Store.find(doc, id);
    if (!f) return false;
    f.node.timer = { state: "ask", question: String(question || ""), startedAt: iso(now) };
    history(f.node, "start", "planned timer waiting for a length", now);
    return true;
  }

  function stop(doc, id, reason = "stopped", now = new Date()) {
    const f = Store.find(doc, id);
    if (!f || !f.node.timer) return false;
    f.node.timer = null;
    history(f.node, "end", reason, now);
    return true;
  }

  // Starts a task's planned timer. -> "started" | "ask" | null (no plan, or it already has a timer)
  function startPlanned(doc, id, now = new Date()) {
    const f = Store.find(doc, id);
    const at = f && normAuto(f.node.autoTimer);
    if (!at || f.node.timer || Store.isClosed(f.node)) return null;
    if (at.ask) { askFor(doc, id, at.question, now); return "ask"; }
    start(doc, id, at.seconds, now, `planned timer ${durLabel(at.seconds)} started`);
    return "started";
  }

  function setPlan(doc, id, at) {
    const f = Store.find(doc, id);
    if (!f) return false;
    f.node.autoTimer = at ? normAuto(at) : null;
    return true;
  }

  // What a change produced: ids of planned timers started, ids waiting for a length, and the parents
  // that were marked done with it ([{ id, title, state, timer }] as they were before, for undoParents).
  // repeated: recurring tasks whose round was done instead ([{ id, title, before }], before = the task as it was, for undoRound).
  const result = () => ({ started: [], ask: [], parents: [], repeated: [] });
  const note = (r, id, how) => { if (how === "started") r.started.push(id); if (how === "ask") r.ask.push(id); };

  // After a task is closed: the next open task below it starts its planned timer, if it starts that way.
  function startNextPlanned(doc, id, now, r) {
    const f = Store.find(doc, id);
    if (!f) return;
    const next = f.list.slice(f.index + 1).find(n => !Store.isClosed(n) && !n.note);
    const at = next && normAuto(next.autoTimer);
    if (at && at.start === "afterPrevious") note(r, next.id, startPlanned(doc, next.id, now));
  }

  // ---- a parent follows its sub-tasks (the "parentDone" setting) ----
  // Every sub-task is done or N/A (notes don't count, and there must be at least one).
  const finished = n => { const c = Store.childCount(n); return c.total > 0 && c.done + c.na === c.total; };

  // After a task was closed: marks its parent done when that was the last open sub-task, and so on upwards.
  // Not when every sub-task is N/A (nothing was actually done), nor an unanswered condition.
  function closeParent(doc, id, now, fold, r) {
    const p = Store.parentOf(doc, id);
    if (!p || p.note || Store.isClosed(p) || (p.condition && !p.answer) || !finished(p) || !Store.childCount(p).done) return;
    if (isRepeating(p)) { const up = setDone(doc, p.id, true, now, fold, true); for (const k of Object.keys(r)) r[k].push(...up[k]); return; }
    r.parents.push({ id: p.id, title: p.title, state: Store.stateOf(doc, p.id), timer: p.timer });
    const up = setDone(doc, p.id, true, now, fold, true);
    for (const k of Object.keys(r)) r[k].push(...up[k]);
  }

  // The done parents above a task whose sub-tasks are all finished: re-opening the task re-opens them.
  function finishedParents(doc, id) {
    const out = [];
    for (let p = Store.parentOf(doc, id); p && p.done && finished(p); p = Store.parentOf(doc, p.id)) out.push(p.id);
    return out;
  }

  // Puts back the parents a setDone / setCancelled marked done.
  function undoParents(doc, parents) {
    for (const p of parents) if (Store.restoreState(doc, p.id, p.state)) Store.find(doc, p.id).node.timer = p.timer;
  }

  // ---- recurring tasks ----
  // Ticking a recurring task: this round is done, the task stays open, its done sub-tasks open again,
  // and its planned timer starts again from now (or asks how long, if it asks).
  function doRound(doc, id, now, r) {
    const f = Store.find(doc, id);
    const n = f.node;
    r.repeated.push({ id, title: n.title, before: structuredClone(n) });
    if (n.timer) n.timer = null;
    const reopen = k => { if (k.done) Object.assign(k, { done: false, doneAt: "" }); k.timer = null; k.children.forEach(reopen); };
    n.children.forEach(reopen);
    n.lastRoundAt = iso(now);
    history(n, "round", "done for this round", now);
    note(r, id, startPlanned(doc, id, now));
  }

  // Puts back a recurring task as it was before its round (Undo).
  function undoRound(doc, rep) {
    const f = rep && Store.find(doc, rep.id);
    if (!f) return false;
    const before = structuredClone(rep.before);
    Object.keys(f.node).forEach(k => { if (!(k in before)) delete f.node[k]; });
    Object.assign(f.node, before);
    return true;
  }

  // Makes a task recurring with its timer every `seconds` (keeps the plan's start, "when you start it" for a new plan),
  // and starts the timer now if none is running. Or, with seconds = 0, makes its current plan repeat.
  function setRepeat(doc, id, seconds, now = new Date()) {
    const f = Store.find(doc, id);
    if (!f || f.node.note) return false;
    const old = normAuto(f.node.autoTimer);
    if (!(seconds > 0) && !old) return false;
    f.node.autoTimer = seconds > 0
      ? { seconds: Math.round(seconds), ask: false, question: "", start: old ? old.start : "manual", repeat: true }
      : Object.assign(old, { repeat: true });
    if (Store.isClosed(f.node)) return true;
    if (!f.node.timer) startPlanned(doc, id, now);
    return true;
  }

  // Stops a task repeating; its plan (and any running timer) stays.
  function stopRepeat(doc, id) {
    const f = Store.find(doc, id);
    const a = f && normAuto(f.node.autoTimer);
    if (!a || !a.repeat) return false;
    delete a.repeat;
    f.node.autoTimer = a;
    return true;
  }

  // Done on/off. Done ends its timer and starts the next planned one; on a recurring task it does a round instead
  // (forGood: done for good - it stops repeating and is ticked like any task).
  // withParent: its parent follows (see closeParent / finishedParents). -> result()
  function setDone(doc, id, done, now = new Date(), fold = false, withParent = false, forGood = false) {
    const r = result();
    const f0 = Store.find(doc, id);
    if (done && f0 && forGood) stopRepeat(doc, id);
    if (done && f0 && isRepeating(f0.node)) { doRound(doc, id, now, r); return r; }
    const reopen = withParent && !done ? finishedParents(doc, id) : [];
    if (!Store.setDone(doc, id, done, now, fold)) return r;
    if (!done) { reopen.forEach(p => Store.setDone(doc, p, false, now, fold)); return r; }
    stop(doc, id, "done", now);
    startNextPlanned(doc, id, now, r);
    if (withParent) closeParent(doc, id, now, fold, r);
    return r;
  }

  // N/A on/off. N/A ends every timer in the branch and starts the next planned one. fold, withParent: as setDone. -> result()
  function setCancelled(doc, id, cancelled, now = new Date(), fold = false, withParent = false) {
    const r = result();
    const reopen = withParent && !cancelled ? finishedParents(doc, id) : [];
    if (!Store.setCancelled(doc, id, cancelled, now)) return r;
    if (!cancelled) { reopen.forEach(p => Store.setDone(doc, p, false, now, fold)); return r; }
    const f = Store.find(doc, id);
    const walk = n => { stop(doc, n.id, "N/A", now); n.children.forEach(walk); };
    walk(f.node);
    startNextPlanned(doc, id, now, r);
    if (withParent) closeParent(doc, id, now, fold, r);
    return r;
  }

  // A new task (e.g. from a template): planned timers marked "now" start. -> { started, ask }
  function startNowIn(doc, id, now = new Date()) {
    const r = result();
    const f = Store.find(doc, id);
    const walk = n => {
      const at = normAuto(n.autoTimer);
      if (at && at.start === "now") note(r, n.id, startPlanned(doc, n.id, now));
      n.children.forEach(walk);
    };
    if (f) walk(f.node);
    return r;
  }

  const secsLeft = (t, now = new Date()) => Math.round((new Date(t.dueAt) - new Date(now)) / 1000);

  // Up next: every timer -> [{ node, path, state: "ask" | "overdue" | "running", secs }]
  // Waiting-for-length first, then overdue (longest overdue first), then running (soonest first).
  // Timers on closed tasks or under an N/A task are left out.
  function list(doc, now = new Date()) {
    const out = [];
    const walk = (nodes, path, underNA) => nodes.forEach(n => {
      const p = [...path, n], na = underNA || n.cancelled;
      if (n.timer && !na && !n.done) {
        if (n.timer.state === "ask") out.push({ node: n, path: p, state: "ask", secs: 0 });
        else if (n.timer.dueAt) {
          const s = secsLeft(n.timer, now);
          out.push({ node: n, path: p, state: s <= 0 ? "overdue" : "running", secs: s });
        }
      }
      walk(n.children, p, na);
    });
    walk(doc.tasks, [], false);
    const rank = { ask: 0, overdue: 1, running: 2 };
    return out.sort((a, b) => rank[a.state] - rank[b.state] || a.secs - b.secs);
  }

  // The page a task belongs to: its own link, or the nearest one above it.
  const pageLinkOf = path => { for (let i = path.length - 1; i >= 0; i--) { const l = Store.linkOf(path[i]); if (l) return l; } return null; };
  const pageOf = path => { const l = pageLinkOf(path); return l ? Store.openUrlOf(l) : ""; };
  // The page-link matching settings, for TaskStore.findByUrl / linkMatches.
  const linkOpts = settings => ({ ignoreQuery: !!(settings && settings.linkIgnoreQuery), ignoreHash: !settings || settings.linkIgnoreHash !== false });

  function markNotified(doc, id, now = new Date()) {
    const f = Store.find(doc, id);
    if (!f || !f.node.timer || f.node.timer.state !== "running") return false;
    f.node.timer.notifiedAt = iso(now);
    return true;
  }

  // Overdue timers that should alert now: never alerted, or alerted remindMin minutes ago (0 = once only).
  function dueAlerts(doc, now = new Date(), remindMin = 5) {
    return list(doc, now).filter(it => {
      if (it.state !== "overdue") return false;
      const last = it.node.timer.notifiedAt;
      if (!last) return true;
      return remindMin > 0 && (new Date(now) - new Date(last)) >= remindMin * 60000;
    });
  }

  // Any stored value -> complete settings. Priority levels: valid {id, name, color} only, unique ids.
  function normSettings(s) {
    const out = Object.assign({}, DEFAULT_SETTINGS, s && typeof s === "object" ? s : {});
    // up to v4.5 there was one snooze length, "snooze": a custom one joins the default buttons
    const old = parseDuration(out.snooze, false);
    if (!(s && s.snoozes) && old > 0 && !snoozeList(out).includes(old)) {
      out.snoozes = [...snoozeList(out), old].sort((a, b) => a - b).map(durLabel).join(", ");
    }
    delete out.snooze;
    out.alertMode = out.alertMode === "done" ? "done" : "snooze";
    out.alertSnoozes = alertSnoozeList(out.alertSnoozes).map(durLabel).join(", ");
    out.foldDone = out.foldDone !== false;
    out.parentDone = out.parentDone !== false;
    out.copyMarks = out.copyMarks !== false;
    out.showAtOnce = out.showAtOnce !== false;
    out.linkMatch = Store ? Store.defaultMatch(out.linkMatch) : out.linkMatch === "under" ? "under" : "exact";
    out.linkIgnoreQuery = out.linkIgnoreQuery === true;
    out.linkIgnoreHash = out.linkIgnoreHash !== false;
    const whole = (v, d, min, max) => { const x = Math.round(Number(v)); return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : d; };
    out.closedShown = whole(out.closedShown, DEFAULT_SETTINGS.closedShown, 5, 5000);
    out.archiveDays = whole(out.archiveDays, DEFAULT_SETTINGS.archiveDays, 0, 36500);
    out.historyKeep = whole(out.historyKeep, DEFAULT_SETTINGS.historyKeep, 0, 100000);
    out.backupHours = whole(out.backupHours, DEFAULT_SETTINGS.backupHours, 0, 8760);
    out.noticeMax = whole(out.noticeMax, DEFAULT_SETTINGS.noticeMax, 1, 100000);
    out.foldKey = typeof out.foldKey === "string" ? out.foldKey.trim().slice(0, 40) : DEFAULT_SETTINGS.foldKey;
    if (globalThis.TaskSearch) Object.assign(out, globalThis.TaskSearch.norm(out));   // the search box's settings (search.js)
    const seen = new Set();
    const levels = Array.isArray(out.priorities) ? out.priorities : DEFAULT_PRIORITIES;
    out.priorities = levels.filter(l => l && typeof l === "object" && String(l.id ?? "").trim() && String(l.name ?? "").trim())
      .filter(l => !seen.has(l.id) && seen.add(l.id))
      .map(l => ({ id: String(l.id), name: String(l.name).trim(), color: /^#[0-9a-f]{6}$/i.test(l.color) ? l.color : "#888888" }));
    return out;
  }
  const priorityOf = (settings, id) => (id && settings.priorities.find(l => l.id === id)) || null;
  async function loadSettings() { return normSettings((await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY]); }
  const saveSettings = s => chrome.storage.local.set({ [SETTINGS_KEY]: normSettings(s) });

  return {
    STARTS, SETTINGS_KEY, DEFAULT_SETTINGS, parseDuration, durationList, snoozeList, alertButtons, durLabel, clock, normAuto, planLabel,
    isRepeating, repeatLabel, setRepeat, stopRepeat, undoRound,
    start, snooze, askFor, stop, startPlanned, setPlan, setDone, setCancelled, undoParents, startNowIn, secsLeft, list, pageOf, pageLinkOf, linkOpts,
    markNotified, dueAlerts, normSettings, priorityOf, DEFAULT_PRIORITIES, loadSettings, saveSettings
  };
})();
if (typeof module !== "undefined") module.exports = globalThis.TaskTimers;
