// Search in Tasks (search.js). Run from the extension folder:  node --test tasks/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../search.js");

const t = (text, q, words) => S.test(S.lower(text), S.parse(q), words);
const N = (id, title, children = [], extra = {}) => Object.assign({ id, title, children }, extra);

test("nothing typed is no search", () => {
  assert.equal(S.parse(""), null);
  assert.equal(S.parse("   "), null);
  assert.equal(S.parse("OR"), null);
});

test("every word must be there, in any order, any case", () => {
  assert.ok(t("Call the provider about WO 1234", "wo 1234"));
  assert.ok(t("Call the provider about WO 1234", "1234 PROVIDER"));
  assert.ok(!t("Call the provider about WO 1234", "wo 999"));
});

test("anywhere vs from the start of a word (Workflowy)", () => {
  assert.ok(t("WO 1234", "34"));
  assert.ok(!t("WO 1234", "34", "start"));
  assert.ok(t("WO 1234", "12", "start"));
  assert.ok(t("follow-up call", "up", "start"));     // after a dash counts as a word start
  assert.ok(t("Café order", "caf", "start"));
});

test("quotes: exactly those letters; minus leaves out; OR is either", () => {
  assert.ok(t("story time", '"ry ti"', "start"));
  assert.ok(!t("story  time", '"ry ti"'));
  assert.ok(t("Email the client", "email -invoice"));
  assert.ok(!t("Email invoice 4471", "email -invoice"));
  assert.ok(!t("Email invoice 4471", 'email -"invoice 4"'));
  assert.ok(t("Book the tech", "call OR book"));
  assert.ok(t("Call the tech", "call OR book"));
  assert.ok(!t("Email the tech", "call OR book"));
  assert.ok(t("anything", "-zzz"));                  // only a minus: everything without it
});

test("highlight ranges are joined and follow the shown text", () => {
  assert.deepEqual(S.ranges("Call WO 1234 call", S.parse("call")), [[0, 4], [13, 17]]);
  assert.deepEqual(S.ranges("abcabc", S.parse("abc bca")), [[0, 6]]);
  assert.deepEqual(S.ranges("Email invoice", S.parse("email -invoice")), [[0, 5]]);
  assert.deepEqual(S.ranges("x", null), []);
});

test("filter keeps the tasks a match sits in, and only matching sub-tasks", () => {
  const list = [
    N("a", "Case 1", [N("a1", "Call provider", [N("a1x", "note")]), N("a2", "Email client")]),
    N("b", "Case 2", [N("b1", "Book tech")]),
    N("c", "Call the store", [N("c1", "parts")])
  ];
  const f = S.filter(list, S.parse("call"), n => n.title);
  assert.deepEqual([...f.hit].sort(), ["a1", "c"]);
  assert.deepEqual([...f.path].sort(), ["a"]);
  assert.deepEqual([...f.show].sort(), ["a", "a1", "c"]);
  assert.equal(f.count, 2);
  const all = S.filter(list, S.parse("call"), n => n.title, { kids: "all" });
  assert.deepEqual([...all.show].sort(), ["a", "a1", "a1x", "c", "c1"]);
});

test("filter can leave closed tasks out", () => {
  const list = [N("a", "Call one", [], { done: true }), N("b", "Call two", [N("b1", "call three", [], { cancelled: true })])];
  const f = S.filter(list, S.parse("call"), n => n.title, { keep: n => !(n.done || n.cancelled) });
  assert.deepEqual([...f.show].sort(), ["b"]);
});

test("13,000 tasks are searched quickly", () => {
  let i = 0;
  const mk = d => Array.from({ length: d ? 4 : 3250 }, () => N("t" + i++, "Follow up on WO " + i, d < 1 ? mk(d + 1) : []));
  const list = mk(0);
  const t0 = performance.now();
  const f = S.filter(list, S.parse("wo 77"), n => n.title);
  const ms = performance.now() - t0;
  assert.ok(f.count > 0);
  assert.ok(ms < 150, `took ${ms} ms`);
});

test("settings are kept within limits", () => {
  const n = S.norm({ searchDelayMs: 99999, searchWords: "x", searchKids: "all", searchKey: 5 });
  assert.equal(n.searchDelayMs, S.DELAY.max);
  assert.equal(n.searchWords, "anywhere");
  assert.equal(n.searchKids, "all");
  assert.equal(n.searchKey, "Ctrl+F");
  assert.equal(S.norm().searchOn, true);
});

test("the shortcut", () => {
  const ev = (key, m = {}) => Object.assign({ key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, m);
  assert.ok(S.keyMatches(ev("f", { ctrlKey: true }), "Ctrl+F"));
  assert.ok(!S.keyMatches(ev("f", { ctrlKey: true, shiftKey: true }), "Ctrl+F"));
  assert.ok(!S.keyMatches(ev("f"), "Ctrl+F"));
  assert.ok(S.keyMatches(ev("/"), "/"));
  assert.ok(S.keyMatches(ev("?", { shiftKey: true }), "?"));
  assert.ok(!S.keyMatches(ev("f", { ctrlKey: true }), ""));
  // the space bar, written "Space" by the Settings boxes (the fold shortcut, Ctrl+Space)
  assert.ok(S.keyMatches(ev(" ", { ctrlKey: true }), "Ctrl+Space"));
  assert.ok(!S.keyMatches(ev(" "), "Ctrl+Space"));
  assert.ok(!S.keyMatches(ev(" ", { ctrlKey: true, shiftKey: true }), "Ctrl+Space"));
  assert.ok(!S.keyMatches(ev(" ", { ctrlKey: true, altKey: true }), "Ctrl+Space"));
  assert.ok(S.keyMatches(ev(" ", { altKey: true }), "Alt+Space"));
});
