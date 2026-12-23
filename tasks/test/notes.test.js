// Notes, multi-line titles and copying.   Run from the extension folder:  node --test tasks/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../tasks-store.js");
const TT = require("../templates-store.js");

function outline(spec) {
  const doc = T.newDoc();
  const build = list => list.map(([id, kids = []]) => Object.assign(T.newNode(id, undefined, id), { children: build(kids) }));
  doc.tasks = build(spec);
  return doc;
}

test("titles keep their inner line breaks", () => {
  const doc = T.newDoc();
  const n = T.addTask(doc, "  Line one\nLine two  ", undefined, "a");
  assert.equal(n.title, "Line one\nLine two");
  T.setTitle(doc, "a", "A\nB\nC");
  assert.equal(T.find(doc, "a").node.title, "A\nB\nC");
});

test("a note is never done / N/A / a condition, has no timers and isn't counted", () => {
  const doc = outline([["p", [["t1"], ["n1"], ["t2"]]]]);
  const n1 = T.find(doc, "n1").node;
  T.setDone(doc, "n1", true); T.setCondition(doc, "n1", true);
  n1.timer = { state: "running" }; n1.autoTimer = { seconds: 60 };
  T.setNote(doc, "n1", true);
  assert.deepEqual([n1.note, n1.done, n1.condition, n1.timer, n1.autoTimer], [true, false, false, null, null]);
  T.setDone(doc, "t1", true);
  assert.deepEqual(T.childCount(T.find(doc, "p").node), { done: 1, na: 0, total: 2 });
  T.setNote(doc, "n1", false);
  assert.equal(n1.note, false);
  assert.equal(T.normalize({ tasks: [{ id: "x", title: "x", note: 1 }] }).tasks[0].note, true);
});

test("outlineText: marks, notes, nesting and extra lines", () => {
  const doc = outline([["root", [["done"], ["na", [["deep"]]], ["note"]]]]);
  T.setTitle(doc, "root", "Case 123");
  T.setDone(doc, "done", true);
  T.setCancelled(doc, "na", true);
  T.setNote(doc, "note", true);
  T.setTitle(doc, "note", "Caller said\ncall back at 3");
  const root = T.find(doc, "root").node;
  assert.equal(T.outlineText(root), [
    "Case 123",
    "- [x] done",
    "- [N/A] na",
    "  - [ ] deep",
    "- Caller said",
    "  call back at 3"
  ].join("\n"));
  assert.equal(T.outlineText(root, false), ["Case 123", "- done", "- na", "  - deep", "- Caller said", "  call back at 3"].join("\n"));
  assert.equal(T.outlineText(T.find(doc, "deep").node), "deep");
});

test("templates keep notes and multi-line titles", () => {
  const doc = T.newDoc();
  const root = T.addTask(doc, "R", undefined, "r");
  T.addChild(doc, "r", "Remember:\nask for the PO", undefined, "m");
  T.setNote(doc, "m", true);
  const tpl = TT.fromNode(root, "X", "x");
  assert.deepEqual(tpl.steps, [{ title: "Remember:\nask for the PO", note: true }]);
  const n = TT.toNode(TT.normalize({ templates: [tpl] }).templates[0]).children[0];
  assert.equal(n.note, true);
  assert.equal(n.title, "Remember:\nask for the PO");
});
