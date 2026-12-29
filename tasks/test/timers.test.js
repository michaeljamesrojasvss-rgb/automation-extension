// Run from the extension folder:  node --test tasks/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../tasks-store.js");
const TM = require("../timers.js");

const at = iso => new Date(iso);
const NOW = at("2026-12-23T10:00:00Z");

function outline(spec) {
  const doc = T.newDoc();
  const build = list => list.map(([id, kids = [], extra = {}]) => Object.assign(T.newNode(id, undefined, id), { children: build(kids) }, extra));
  doc.tasks = build(spec);
  return doc;
}
const node = (doc, id) => T.find(doc, id).node;

test("parseDuration reads minutes, units and clock times", () => {
  assert.equal(TM.parseDuration("5"), 300);
  assert.equal(TM.parseDuration("1.5"), 90);
  assert.equal(TM.parseDuration("30s"), 30);
  assert.equal(TM.parseDuration("5m"), 300);
  assert.equal(TM.parseDuration("5 min"), 300);
  assert.equal(TM.parseDuration("1h 30"), 5400);
  assert.equal(TM.parseDuration("1h30m"), 5400);
  assert.equal(TM.parseDuration("2h"), 7200);
  assert.equal(TM.parseDuration(""), -1);
  assert.equal(TM.parseDuration("soon"), -1);
  const local = new Date(2026, 11, 23, 14, 0, 0);                        // 2:00 pm local
  assert.equal(TM.parseDuration("3:30 pm", true, local), 5400);
  assert.equal(TM.parseDuration("3pm", true, local), 3600);
  assert.equal(TM.parseDuration("1:00 pm", true, local), 23 * 3600);        // passed: tomorrow
  assert.equal(TM.parseDuration("2:30", true, local), 1800);              // no am/pm: next time the clock shows it
  assert.equal(TM.parseDuration("1:00", true, local), 11 * 3600);
  assert.equal(TM.parseDuration("3:30 pm", false, local), -1);
  assert.equal(TM.parseDuration("25:00", true, local), -1);
});

test("labels", () => {
  assert.equal(TM.durLabel(45), "45s");
  assert.equal(TM.durLabel(300), "5m");
  assert.equal(TM.durLabel(330), "5m 30s");
  assert.equal(TM.durLabel(5400), "1h 30m");
  assert.equal(TM.clock(252), "4:12");
  assert.equal(TM.clock(3723), "1:02:03");
  assert.deepEqual(TM.durationList("2, 5m; 30s, nope"), [120, 300, 30]);
});

test("normAuto accepts the template / older shapes", () => {
  assert.deepEqual(TM.normAuto({ duration: "5m", start: "afterPrevious" }), { seconds: 300, ask: false, question: "", start: "afterPrevious" });
  assert.deepEqual(TM.normAuto({ ask: true, question: "When is the ETA?", start: "afterPrevious" }), { seconds: 0, ask: true, question: "When is the ETA?", start: "afterPrevious" });
  assert.deepEqual(TM.normAuto({ minutes: 2, start: "bogus" }), { seconds: 120, ask: false, question: "", start: "afterPrevious" });
  assert.deepEqual(TM.normAuto({ ask: "How long?" }), { seconds: 0, ask: true, question: "How long?", start: "afterPrevious" });
  assert.equal(TM.normAuto({ duration: "nope" }), null);
  assert.equal(TM.normAuto(null), null);
  assert.equal(TM.planLabel({ duration: "5m", start: "now" }), "5m, when added");
});

test("start, stop and history", () => {
  const doc = outline([["a"]]);
  assert.equal(TM.start(doc, "a", 300, NOW), true);
  assert.deepEqual(node(doc, "a").timer, { state: "running", startedAt: "2026-12-23T10:00:00.000Z", dueAt: "2026-12-23T10:05:00.000Z", seconds: 300, notifiedAt: "" });
  assert.equal(TM.start(doc, "a", 0, NOW), false);
  TM.stop(doc, "a", "stopped", NOW);
  assert.equal(node(doc, "a").timer, null);
  assert.deepEqual(node(doc, "a").history.map(h => h.kind + ":" + h.what), ["start:timer 5m started", "end:stopped"]);
  assert.equal(TM.stop(doc, "a"), false);
});

test("done ends the timer and starts the next open task's planned timer (afterPrevious only)", () => {
  const doc = outline([["p", [
    ["s1"],
    ["s2", [], { autoTimer: { duration: "5m", start: "afterPrevious" } }],
    ["s3", [], { autoTimer: { duration: "5m", start: "manual" } }]
  ]]]);
  TM.start(doc, "s1", 60, NOW);
  let r = TM.setDone(doc, "s1", true, NOW);
  assert.equal(node(doc, "s1").timer, null);
  assert.deepEqual(r, { started: ["s2"], ask: [], parents: [], repeated: [] });
  assert.equal(node(doc, "s2").timer.dueAt, "2026-12-23T10:05:00.000Z");
  r = TM.setDone(doc, "s2", true, NOW);
  assert.deepEqual(r, { started: [], ask: [], parents: [], repeated: [] });                         // s3 is manual
  assert.equal(node(doc, "s3").timer, null);
  r = TM.setDone(doc, "s1", false, NOW);                                  // un-ticking starts nothing
  assert.deepEqual(r, { started: [], ask: [], parents: [], repeated: [] });
});

test("the next task skips closed ones; an ask timer waits for its length", () => {
  const doc = outline([["p", [
    ["s1"], ["s2"],
    ["s3", [], { autoTimer: { ask: true, question: "When is the ETA?", start: "afterPrevious" } }]
  ]]]);
  TM.setDone(doc, "s1", true, NOW);                                       // next open one is s2: no plan
  assert.equal(node(doc, "s3").timer, null);
  const r = TM.setCancelled(doc, "s2", true, NOW);                        // N/A counts as closed too
  assert.deepEqual(r, { started: [], ask: ["s3"], parents: [], repeated: [] });
  assert.equal(node(doc, "s3").timer.state, "ask");
  assert.equal(node(doc, "s3").timer.question, "When is the ETA?");
});

test("N/A ends every timer in the branch and starts the next planned one", () => {
  const doc = outline([["p", [
    ["if", [["e1"], ["e2"]]],
    ["next", [], { autoTimer: { duration: "2m" } }]
  ]]]);
  TM.start(doc, "e1", 60, NOW); TM.start(doc, "e2", 60, NOW);
  const r = TM.setCancelled(doc, "if", true, NOW);
  assert.equal(node(doc, "e1").timer, null);
  assert.equal(node(doc, "e2").timer, null);
  assert.deepEqual(r.started, ["next"]);
});

test("startNowIn starts 'now' planned timers in a new task tree", () => {
  const doc = outline([["r", [
    ["a", [], { autoTimer: { duration: "10m", start: "now" } }],
    ["b", [["b1", [], { autoTimer: { ask: true, start: "now" } }]], { autoTimer: { duration: "5m" } }]
  ]]]);
  const r = TM.startNowIn(doc, "r", NOW);
  assert.deepEqual(r, { started: ["a"], ask: ["b1"], parents: [], repeated: [] });
  assert.equal(node(doc, "b").timer, null);
});

test("startPlanned does nothing on closed tasks or when a timer runs", () => {
  const doc = outline([["a", [], { autoTimer: { duration: "5m" } }], ["b", [], { autoTimer: { duration: "5m" } }]]);
  T.setDone(doc, "a", true);
  assert.equal(TM.startPlanned(doc, "a", NOW), null);
  TM.start(doc, "b", 60, NOW);
  assert.equal(TM.startPlanned(doc, "b", NOW), null);
  assert.equal(node(doc, "b").timer.seconds, 60);
  TM.setPlan(doc, "b", { duration: "3m", start: "manual" });
  assert.deepEqual(node(doc, "b").autoTimer, { seconds: 180, ask: false, question: "", start: "manual" });
  TM.setPlan(doc, "b", null);
  assert.equal(node(doc, "b").autoTimer, null);
});

test("Up next order: waiting, overdue (longest first), running (soonest first); N/A branches left out", () => {
  const doc = outline([["r", [["a"], ["b"], ["c"], ["d"], ["na", [["x"]]]]]]);
  TM.start(doc, "a", 600, NOW);                                           // due 10:10
  TM.start(doc, "b", 60, NOW);                                            // due 10:01
  TM.start(doc, "c", 60, at("2026-12-23T09:00:00Z"));                     // due 9:01 (very overdue)
  TM.askFor(doc, "d", "ETA?", NOW);
  TM.start(doc, "x", 60, NOW);
  node(doc, "na").cancelled = true;
  const later = at("2026-12-23T10:02:00Z");
  const l = TM.list(doc, later);
  assert.deepEqual(l.map(i => i.node.id + ":" + i.state), ["d:ask", "c:overdue", "b:overdue", "a:running"]);
  assert.equal(l[3].secs, 480);
  assert.deepEqual(l[1].path.map(n => n.id), ["r", "c"]);
});

test("alerts: once when due, again after the remind interval, never with 0", () => {
  const doc = outline([["a"]]);
  TM.start(doc, "a", 60, NOW);
  assert.equal(TM.dueAlerts(doc, at("2026-12-23T10:00:30Z")).length, 0);
  assert.equal(TM.dueAlerts(doc, at("2026-12-23T10:01:00Z")).length, 1);
  TM.markNotified(doc, "a", at("2026-12-23T10:01:00Z"));
  assert.equal(TM.dueAlerts(doc, at("2026-12-23T10:03:00Z"), 5).length, 0);
  assert.equal(TM.dueAlerts(doc, at("2026-12-23T10:06:00Z"), 5).length, 1);
  assert.equal(TM.dueAlerts(doc, at("2026-12-23T11:00:00Z"), 0).length, 0);
});

test("pageOf finds the nearest connected page above", () => {
  const doc = outline([["r", [["a", [["b"]]]]]]);
  T.setPageLink(doc, "r", "https://a.com/case/1");
  assert.equal(TM.pageOf(T.pathTo(doc, "b")), "https://a.com/case/1");
  T.setPageLink(doc, "a", "https://a.com/case/2");
  assert.equal(TM.pageOf(T.pathTo(doc, "b")), "https://a.com/case/2");
});

test("TaskTimers.setDone passes fold through", () => {
  const doc = outline([["a", [["a1"]]]]);
  TM.setDone(doc, "a", true, NOW, true);
  assert.equal(node(doc, "a").collapsed, true);
});

test("settings: defaults, fold flag, priority levels cleaned", () => {
  const d = TM.normSettings(undefined);
  assert.equal(d.foldDone, true);
  assert.deepEqual(d.priorities.map(l => l.id), ["high", "medium", "low"]);
  assert.equal(TM.normSettings({ foldDone: false }).foldDone, false);
  const s = TM.normSettings({ priorities: [
    { id: "u", name: " Urgent ", color: "#FF0000" }, { id: "u", name: "dup", color: "#000000" },
    { id: "", name: "no id" }, { id: "x", name: "" }, { id: "c", name: "Bad colour", color: "red" }
  ] });
  assert.deepEqual(s.priorities, [{ id: "u", name: "Urgent", color: "#FF0000" }, { id: "c", name: "Bad colour", color: "#888888" }]);
  assert.deepEqual(TM.normSettings({ priorities: [] }).priorities, []);
  assert.equal(TM.priorityOf(d, "medium").name, "Medium");
  assert.equal(TM.priorityOf(d, "gone"), null);
  assert.equal(TM.priorityOf(d, ""), null);
});

test("notes are skipped when looking for the next task's planned timer", () => {
  const doc = outline([["p", [["s1"], ["memo"], ["s2", [], { autoTimer: { duration: "5m" } }]]]]);
  T.setNote(doc, "memo", true);
  assert.deepEqual(TM.setDone(doc, "s1", true, NOW).started, ["s2"]);
  assert.equal(TM.normSettings({}).copyMarks, true);
  assert.equal(TM.normSettings({ copyMarks: false }).copyMarks, false);
});

test("snooze buttons: default, custom, repeats and unreadable text", () => {
  const list = s => TM.snoozeList(TM.normSettings(s));
  assert.deepEqual(list(undefined), [60, 180, 300, 600]);
  assert.deepEqual(list({ snoozes: "5m, 2s, 3m, 5" }), [300, 2, 180]);
  assert.deepEqual(list({ snoozes: "abc" }), [60, 180, 300, 600]);
});

test("the single snooze length of older versions joins the default buttons", () => {
  assert.equal(TM.normSettings({ snooze: "5" }).snoozes, "1m, 3m, 5m, 10m");
  assert.equal(TM.normSettings({ snooze: "7" }).snoozes, "1m, 3m, 5m, 7m, 10m");
  assert.equal(TM.normSettings({ snooze: "7", snoozes: "2m" }).snoozes, "2m");
  assert.equal("snooze" in TM.normSettings({ snooze: "7" }), false);
});

// ---- parent follows its sub-tasks ----
const up = (doc, id, on = true) => TM.setDone(doc, id, on, NOW, false, true);
const upNA = (doc, id, on = true) => TM.setCancelled(doc, id, on, NOW, false, true);

test("the last sub-task done marks the parent done, all the way up; re-opening opens them again", () => {
  const doc = outline([["top", [["mid", [["a"], ["b"], ["memo", [], { note: true }]]]]]]);
  assert.deepEqual(up(doc, "a").parents, []);
  assert.equal(node(doc, "mid").done, false);
  assert.deepEqual(up(doc, "b").parents.map(p => p.id), ["mid", "top"]);
  assert.equal(node(doc, "mid").done && node(doc, "top").done, true);
  up(doc, "a", false);
  assert.equal(node(doc, "mid").done || node(doc, "top").done, false);
});

test("off: the parent stays as it is", () => {
  const doc = outline([["p", [["a"]]]]);
  TM.setDone(doc, "a", true, NOW);
  assert.equal(node(doc, "p").done, false);
  assert.equal(TM.normSettings().parentDone, true);
  assert.equal(TM.normSettings({ parentDone: false }).parentDone, false);
});

test("N/A counts as finished, but only N/A sub-tasks don't make the parent done", () => {
  const doc = outline([["p", [["a"], ["b"]]], ["q", [["c"]]]]);
  up(doc, "a"); upNA(doc, "b");
  assert.equal(node(doc, "p").done, true);
  upNA(doc, "b", false);
  assert.equal(node(doc, "p").done, false);
  upNA(doc, "c");
  assert.equal(node(doc, "q").done, false);
});

test("a parent you marked done yourself with open sub-tasks stays done", () => {
  const doc = outline([["p", [["a"], ["b"]]]]);
  up(doc, "a"); up(doc, "p"); up(doc, "a", false);
  assert.equal(node(doc, "p").done, true);
});

test("the parent's timer stops, the next planned one starts, and undoParents puts the parent back", () => {
  const doc = outline([["root", [["p", [["a"]]], ["next", [], { autoTimer: { duration: "5m" } }]]]]);
  TM.start(doc, "p", 600, NOW);
  const r = up(doc, "a");
  assert.equal(node(doc, "p").timer, null);
  assert.deepEqual(r.started, ["next"]);
  assert.equal(node(doc, "root").done, false);
  TM.undoParents(doc, r.parents);
  assert.equal(node(doc, "p").done, false);
  assert.equal(node(doc, "p").timer.seconds, 600);
  assert.equal(node(doc, "a").done, true);
});

test("alert buttons: two snoozes by default, or Done and Snooze", () => {
  const b = s => TM.alertButtons(TM.normSettings(s));
  assert.deepEqual(b(), [{ title: "Snooze 5m", action: 300 }, { title: "Snooze 10m", action: 600 }]);
  assert.deepEqual(b({ alertSnoozes: "2m, 1h" }).map(x => x.action), [120, 3600]);
  for (const bad of ["5m", "5m, 5", "1m, 2m, 3m", "x"]) assert.deepEqual(b({ alertSnoozes: bad }).map(x => x.action), [300, 600]);
  assert.deepEqual(b({ alertMode: "done" }).map(x => x.action), ["done", "pick"]);
  assert.deepEqual(b({ alertMode: "done", snoozes: "7m" }).map(x => x.action), ["done", 420]);
});

// ---- recurring tasks ----
const LATER = at("2026-12-23T10:16:00Z");

test("normAuto keeps repeat; planLabel says it repeats", () => {
  assert.deepEqual(TM.normAuto({ duration: "15m", start: "manual", repeat: true }), { seconds: 900, ask: false, question: "", start: "manual", repeat: true });
  assert.equal(TM.planLabel({ seconds: 900, start: "manual", repeat: true }), "15m, when you start it, repeats when ticked");
});

test("setRepeat makes a task recurring and starts its timer; stopRepeat keeps the plan", () => {
  const doc = outline([["a"]]);
  assert.equal(TM.setRepeat(doc, "a", 0, NOW), false);                    // no plan and no length
  assert.equal(TM.setRepeat(doc, "a", 900, NOW), true);
  assert.deepEqual(node(doc, "a").autoTimer, { seconds: 900, ask: false, question: "", start: "manual", repeat: true });
  assert.equal(node(doc, "a").timer.dueAt, "2026-12-23T10:15:00.000Z");
  assert.equal(TM.isRepeating(node(doc, "a")), true);
  assert.equal(TM.repeatLabel(node(doc, "a")), "every 15m");
  assert.equal(TM.stopRepeat(doc, "a"), true);
  assert.equal(TM.isRepeating(node(doc, "a")), false);
  assert.deepEqual(node(doc, "a").autoTimer, { seconds: 900, ask: false, question: "", start: "manual" });
  assert.ok(node(doc, "a").timer);                                        // the running timer stays
  assert.equal(TM.setRepeat(doc, "a", 0, NOW), true);                     // the current plan repeats again
  assert.equal(TM.isRepeating(node(doc, "a")), true);
});

test("ticking a recurring task: stays open, sub-tasks reopen, timer restarts from the tick, next task untouched", () => {
  const doc = outline([["p", [
    ["chk", [["x"], ["y"]], { autoTimer: { seconds: 900, start: "manual", repeat: true } }],
    ["next", [], { autoTimer: { seconds: 60, start: "afterPrevious" } }]
  ]]]);
  TM.setRepeat(doc, "chk", 0, NOW);
  TM.setDone(doc, "x", true, NOW);
  TM.setCancelled(doc, "y", true, NOW);
  const r = TM.setDone(doc, "chk", true, LATER, true, true);
  const n = node(doc, "chk");
  assert.equal(n.done, false);
  assert.equal(n.doneAt, "");
  assert.equal(n.lastRoundAt, "2026-12-23T10:16:00.000Z");
  assert.equal(n.timer.dueAt, "2026-12-23T10:31:00.000Z");
  assert.equal(node(doc, "x").done, false);                               // done sub-tasks open again
  assert.equal(node(doc, "y").cancelled, true);                           // N/A stays N/A
  assert.equal(node(doc, "next").timer, null);
  assert.equal(node(doc, "p").done, false);
  assert.deepEqual(r.started, ["chk"]);
  assert.deepEqual(r.repeated.map(x => x.id), ["chk"]);
  assert.equal(n.history.at(-2).kind, "round");
  // Undo puts it back as it was
  assert.equal(TM.undoRound(doc, r.repeated[0]), true);
  assert.equal(node(doc, "x").done, true);
  assert.equal(node(doc, "chk").timer.dueAt, "2026-12-23T10:15:00.000Z");
  assert.equal(node(doc, "chk").lastRoundAt, undefined);
});

test("a recurring task done for good is ticked like any task and stops repeating", () => {
  const doc = outline([["p", [
    ["chk", [], { autoTimer: { seconds: 900, start: "manual", repeat: true } }],
    ["next", [], { autoTimer: { seconds: 60, start: "afterPrevious" } }]
  ]]]);
  TM.setRepeat(doc, "chk", 0, NOW);
  const r = TM.setDone(doc, "chk", true, LATER, false, false, true);
  assert.equal(node(doc, "chk").done, true);
  assert.equal(node(doc, "chk").timer, null);
  assert.equal(node(doc, "chk").autoTimer.repeat, undefined);
  assert.deepEqual(r.started, ["next"]);
  assert.deepEqual(r.repeated, []);
});

test("an asking recurring plan asks again each round; a recurring parent does a round when its last sub-task is done", () => {
  const doc = outline([["p", [["s1"], ["s2"]], { autoTimer: { ask: true, question: "Next check?", start: "manual", repeat: true } }]]);
  const r1 = TM.setDone(doc, "p", true, NOW);
  assert.deepEqual(r1.ask, ["p"]);
  assert.equal(node(doc, "p").timer.state, "ask");
  TM.setDone(doc, "s1", true, NOW, false, true);
  const r2 = TM.setDone(doc, "s2", true, LATER, false, true);
  assert.equal(node(doc, "p").done, false);
  assert.deepEqual(r2.parents, []);
  assert.deepEqual(r2.repeated.map(x => x.id), ["p"]);
  assert.equal(node(doc, "s1").done, false);
  assert.equal(node(doc, "s2").done, false);
});

test("N/A still closes a recurring task", () => {
  const doc = outline([["chk", [], { autoTimer: { seconds: 900, start: "manual", repeat: true } }]]);
  TM.setRepeat(doc, "chk", 0, NOW);
  TM.setCancelled(doc, "chk", true, LATER);
  assert.equal(node(doc, "chk").cancelled, true);
  assert.equal(node(doc, "chk").timer, null);
  assert.equal(TM.isRepeating(node(doc, "chk")), false);
});

test("the fold shortcut setting (Ctrl+Space at first, \"\" = none)", () => {
  assert.equal(TM.normSettings(undefined).foldKey, "Ctrl+Space");
  assert.equal(TM.normSettings({ foldKey: " Alt+Z " }).foldKey, "Alt+Z");
  assert.equal(TM.normSettings({ foldKey: "" }).foldKey, "");
  assert.equal(TM.normSettings({ foldKey: 7 }).foldKey, "Ctrl+Space");
});
