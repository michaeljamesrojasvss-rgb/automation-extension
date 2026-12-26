// Run from the extension folder:  node --test tasks/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../tasks-store.js");

const at = iso => new Date(iso);

test("a new task gets every key, with the empty ones empty", () => {
  const doc = T.newDoc();
  const n = T.addTask(doc, "  Call the provider  ", at("2026-12-20T10:00:00Z"), "a");
  assert.deepEqual(n, {
    id: "a", title: "Call the provider", notes: "", done: false, createdAt: "2026-12-20T10:00:00.000Z", doneAt: "",
    cancelled: false, cancelledAt: "", condition: false, answer: "", priority: "", note: false,
    collapsed: false, children: [], link: null, timer: null, autoTimer: null, askOnDone: null, template: "", history: []
  });
});

test("empty titles are not added", () => {
  const doc = T.newDoc();
  assert.equal(T.addTask(doc, "   "), null);
  assert.equal(T.addTask(doc, ""), null);
  assert.equal(doc.tasks.length, 0);
});

test("new tasks go to the top", () => {
  const doc = T.newDoc();
  T.addTask(doc, "first", undefined, "1");
  T.addTask(doc, "second", undefined, "2");
  assert.deepEqual(doc.tasks.map(n => n.id), ["2", "1"]);
});

test("completing sets doneAt, reopening clears it and keeps the place", () => {
  const doc = T.newDoc();
  ["c", "b", "a"].forEach(id => T.addTask(doc, id, undefined, id));
  T.setDone(doc, "b", true, at("2026-12-20T11:00:00Z"));
  assert.equal(T.find(doc, "b").node.doneAt, "2026-12-20T11:00:00.000Z");
  assert.deepEqual(T.split(doc).open.map(n => n.id), ["a", "c"]);
  T.setDone(doc, "b", false);
  assert.equal(T.find(doc, "b").node.doneAt, "");
  assert.deepEqual(T.split(doc).open.map(n => n.id), ["a", "b", "c"]);
});

test("done tasks are listed most recently done first", () => {
  const doc = T.newDoc();
  ["x", "y", "z"].forEach(id => T.addTask(doc, id, undefined, id));
  T.setDone(doc, "x", true, at("2026-12-20T09:00:00Z"));
  T.setDone(doc, "z", true, at("2026-12-20T12:00:00Z"));
  assert.deepEqual(T.split(doc).done.map(n => n.id), ["z", "x"]);
});

test("remove then restore puts the task back where it was", () => {
  const doc = T.newDoc();
  ["c", "b", "a"].forEach(id => T.addTask(doc, id, undefined, id));
  const removed = T.removeTask(doc, "b");
  assert.deepEqual(doc.tasks.map(n => n.id), ["a", "c"]);
  T.restore(doc, removed);
  assert.deepEqual(doc.tasks.map(n => n.id), ["a", "b", "c"]);
});

test("find, remove and restore work on nested tasks", () => {
  const doc = T.normalize({ tasks: [{ id: "p", title: "case", children: [{ id: "k1", title: "one" }, { id: "k2", title: "two" }] }] });
  assert.equal(T.find(doc, "k2").node.title, "two");
  const removed = T.removeTask(doc, "k1");
  assert.equal(removed.parentId, "p");
  assert.deepEqual(doc.tasks[0].children.map(n => n.id), ["k2"]);
  T.restore(doc, removed);
  assert.deepEqual(doc.tasks[0].children.map(n => n.id), ["k1", "k2"]);
});

test("normalize repairs missing or bad data and keeps unknown keys", () => {
  assert.deepEqual(T.normalize(undefined), T.newDoc());
  assert.deepEqual(T.normalize({ tasks: "nope" }), T.newDoc());
  const doc = T.normalize({ tasks: [{ id: "d", title: 5, done: 1, extra: "kept", children: null }, { id: "d", title: "dup" }, null] });
  assert.equal(doc.tasks.length, 2);
  assert.equal(doc.tasks[0].title, "5");
  assert.equal(doc.tasks[0].done, true);
  assert.equal(doc.tasks[0].extra, "kept");
  assert.deepEqual(doc.tasks[0].children, []);
  assert.notEqual(doc.tasks[1].id, "d");          // duplicate id replaced
});

test("setTitle ignores empty titles", () => {
  const doc = T.newDoc();
  T.addTask(doc, "old", undefined, "t");
  assert.equal(T.setTitle(doc, "t", "  "), false);
  assert.equal(T.setTitle(doc, "t", " new "), true);
  assert.equal(T.find(doc, "t").node.title, "new");
});

// ---- nesting ----
// Builds a doc from a compact outline: [["a", [["a1"], ["a2"]]], ["b"]] (top-level order as given).
function outline(spec) {
  const doc = T.newDoc();
  const build = list => list.map(([id, kids = []]) => Object.assign(T.newNode(id, undefined, id), { children: build(kids) }));
  doc.tasks = build(spec);
  return doc;
}
// The doc back as a compact string: a(a1,a2),b
const shape = doc => {
  const s = list => list.map(n => n.id + (n.children.length ? `(${s(n.children)})` : "")).join(",");
  return s(doc.tasks);
};

test("sub-tasks are added at the end and expand the parent", () => {
  const doc = outline([["a", [["a1"]]]]);
  T.setCollapsed(doc, "a", true);
  T.addChild(doc, "a", "a2", undefined, "a2");
  assert.equal(shape(doc), "a(a1,a2)");
  assert.equal(T.find(doc, "a").node.collapsed, false);
  assert.equal(T.addChild(doc, "a", "  "), null);
  assert.equal(T.addChild(doc, "nope", "x"), null);
});

test("addAfter puts the new task just below, at the same level", () => {
  const doc = outline([["a", [["a1"], ["a2"]]], ["b"]]);
  T.addAfter(doc, "a1", "x", undefined, "x");
  T.addAfter(doc, "a", "y", undefined, "y");
  assert.equal(shape(doc), "a(a1,x,a2),y,b");
});

test("indent moves under the task above; not possible for the first one", () => {
  const doc = outline([["a", [["a1"]]], ["b", [["b1"]]], ["c"]]);
  assert.equal(T.indent(doc, "a"), false);
  assert.equal(T.indent(doc, "b"), true);
  assert.equal(shape(doc), "a(a1,b(b1)),c");
  assert.equal(T.indent(doc, "a1"), false);
});

test("outdent moves to just below the parent; not possible at the top", () => {
  const doc = outline([["a", [["a1", [["x"]]], ["a2"]]], ["b"]]);
  assert.equal(T.outdent(doc, "a"), false);
  assert.equal(T.outdent(doc, "x"), true);
  assert.equal(shape(doc), "a(a1,x,a2),b");
  T.outdent(doc, "a1");
  assert.equal(shape(doc), "a(x,a2),a1,b");
});

test("move swaps with the neighbour and stops at the ends", () => {
  const doc = outline([["a", [["a1"], ["a2"]]], ["b"]]);
  assert.equal(T.move(doc, "a1", -1), false);
  assert.equal(T.move(doc, "a1", 1), true);
  assert.equal(shape(doc), "a(a2,a1),b");
  assert.equal(T.move(doc, "a1", 1), false);
  T.move(doc, "b", -1);
  assert.equal(shape(doc), "b,a(a2,a1)");
});

test("at the top level, move and indent skip tasks in the other section", () => {
  const doc = outline([["a"], ["d"], ["b"]]);
  T.setDone(doc, "d", true);
  T.move(doc, "b", -1);
  assert.equal(shape(doc), "b,d,a");
  const doc2 = outline([["a"], ["d"], ["b"]]);
  T.setDone(doc2, "d", true);
  T.indent(doc2, "b");
  assert.equal(shape(doc2), "a(b),d");
  // sub-tasks don't skip: a done sub-task stays in place
  const doc3 = outline([["p", [["x"], ["y"]]]]);
  T.setDone(doc3, "x", true);
  T.move(doc3, "y", -1);
  assert.equal(shape(doc3), "p(y,x)");
});

test("moveTo drops before, after or inside, and never into itself", () => {
  const doc = outline([["a", [["a1"]]], ["b"], ["c"]]);
  assert.equal(T.moveTo(doc, "c", "a1", "before"), true);
  assert.equal(shape(doc), "a(c,a1),b");
  T.moveTo(doc, "b", "a1", "after");
  assert.equal(shape(doc), "a(c,a1,b)");
  T.moveTo(doc, "c", "a1", "inside");
  assert.equal(shape(doc), "a(a1(c),b)");
  assert.equal(T.moveTo(doc, "a", "c", "inside"), false);
  assert.equal(T.moveTo(doc, "a", "a", "after"), false);
  assert.equal(T.moveTo(doc, "a", "a1", "bogus"), false);
  assert.equal(shape(doc), "a(a1(c),b)");
});

test("counts, parent and removing a sub-task with undo", () => {
  const doc = outline([["a", [["a1", [["x"], ["y"]]], ["a2"]]]]);
  T.setDone(doc, "a2", true);
  assert.deepEqual(T.childCount(T.find(doc, "a").node), { done: 1, na: 0, total: 2 });
  assert.equal(T.countUnder(T.find(doc, "a").node), 4);
  assert.equal(T.parentOf(doc, "x").id, "a1");
  assert.equal(T.parentOf(doc, "a"), null);
  const removed = T.removeTask(doc, "a1");
  assert.equal(shape(doc), "a(a2)");
  T.restore(doc, removed);
  assert.equal(shape(doc), "a(a1(x,y),a2)");
});

// ---- focus path and page links ----
test("pathTo gives the chain from the top down", () => {
  const doc = outline([["a", [["a1", [["x"]]]]], ["b"]]);
  assert.deepEqual(T.pathTo(doc, "x").map(n => n.id), ["a", "a1", "x"]);
  assert.deepEqual(T.pathTo(doc, "b").map(n => n.id), ["b"]);
  assert.deepEqual(T.pathTo(doc, "nope"), []);
});

test("cleanUrl drops the #fragment and trailing slash, and refuses non-web addresses", () => {
  assert.equal(T.cleanUrl("https://X.my.salesforce.com/lightning/r/Case/500A/view/#top"), "https://x.my.salesforce.com/lightning/r/Case/500A/view");
  assert.equal(T.cleanUrl("https://a.com/wo?id=1#x"), "https://a.com/wo?id=1");
  assert.equal(T.cleanUrl("chrome://extensions"), "");
  assert.equal(T.cleanUrl("not a url"), "");
  assert.equal(T.cleanUrl(""), "");
});

test("sameUrl ignores an extra query on one side but not a different query", () => {
  assert.ok(T.sameUrl("https://a.com/Case/500A/view", "https://a.com/Case/500A/view?ws=1"));
  assert.ok(T.sameUrl("https://a.com/p/", "https://a.com/p#frag"));
  assert.ok(!T.sameUrl("https://a.com/wo?id=1", "https://a.com/wo?id=2"));
  assert.ok(!T.sameUrl("https://a.com/Case/500A/view", "https://a.com/Case/500B/view"));
  assert.ok(!T.sameUrl("", "https://a.com"));
});

test("findByUrl finds a connected task at any depth, exact and open ones first", () => {
  const doc = outline([["a", [["a1"]]], ["b"], ["c"]]);
  T.setPageLink(doc, "a1", "https://a.com/case/1", "Case 1");
  assert.equal(T.findByUrl(doc, "https://a.com/case/1?tab=2").id, "a1");
  T.setPageLink(doc, "b", "https://a.com/case/1?tab=2");
  assert.equal(T.findByUrl(doc, "https://a.com/case/1?tab=2").id, "b");   // exact wins
  T.setPageLink(doc, "c", "https://a.com/case/9");
  T.setDone(doc, "c", true);
  T.setPageLink(doc, "a", "https://a.com/case/9");
  assert.equal(T.findByUrl(doc, "https://a.com/case/9").id, "a");         // open wins
  assert.equal(T.findByUrl(doc, "https://a.com/other"), null);
  assert.equal(T.findByUrl(doc, "chrome://newtab"), null);
});

test("setPageLink connects and disconnects; addPageTask makes a connected top-level task", () => {
  const doc = outline([["a"]]);
  assert.equal(T.setPageLink(doc, "a", "https://a.com/x/#h", "X"), true);
  assert.deepEqual(T.find(doc, "a").node.link, { app: "url", id: "https://a.com/x", label: "X" });
  assert.equal(T.urlOf(T.find(doc, "a").node), "https://a.com/x");
  assert.equal(T.setPageLink(doc, "a", "chrome://x"), false);
  T.setPageLink(doc, "a", "");
  assert.equal(T.find(doc, "a").node.link, null);
  const n = T.addPageTask(doc, "https://a.com/case/1", "  Case 1 | Salesforce ", undefined, "p");
  assert.equal(n.title, "Case 1 | Salesforce");
  assert.equal(doc.tasks[0].id, "p");
  assert.equal(T.addPageTask(doc, "chrome://x", "t"), null);
  assert.equal(T.addPageTask(doc, "https://a.com/y", "").title, "https://a.com/y");
});

test("one task per page: connecting a page takes it from the task that had it", () => {
  const doc = outline([["a"], ["b", [["b1"]]]]);
  T.setPageLink(doc, "a", "https://a.com/case/1");
  T.setPageLink(doc, "b1", "https://a.com/case/1?ws=1");
  assert.equal(T.find(doc, "a").node.link, null);
  assert.equal(T.findByUrl(doc, "https://a.com/case/1").id, "b1");
  T.addPageTask(doc, "https://a.com/case/1", "New", undefined, "n");
  assert.equal(T.find(doc, "b1").node.link, null);
  assert.equal(T.findByUrl(doc, "https://a.com/case/1").id, "n");
  T.setPageLink(doc, "a", "https://a.com/wo?id=2");
  T.setPageLink(doc, "b", "https://a.com/wo?id=3");                       // a different page: both stay
  assert.equal(T.urlOf(T.find(doc, "a").node), "https://a.com/wo?id=2");
});

// ---- N/A and conditions ----
test("N/A and done never go together; N/A folds sub-tasks away and un-N/A shows them", () => {
  const doc = outline([["a", [["a1"]]], ["b"]]);
  T.setDone(doc, "a", true, at("2026-12-20T10:00:00Z"));
  T.setCancelled(doc, "a", true, at("2026-12-20T11:00:00Z"));
  let a = T.find(doc, "a").node;
  assert.equal(a.done, false); assert.equal(a.doneAt, "");
  assert.equal(a.cancelled, true); assert.equal(a.cancelledAt, "2026-12-20T11:00:00.000Z");
  assert.equal(a.collapsed, true);
  assert.equal(a.children[0].cancelled, false);                          // sub-tasks are left as they were
  T.setCancelled(doc, "a", false);
  assert.equal(a.collapsed, false); assert.equal(a.cancelledAt, "");
  T.setCancelled(doc, "b", true);
  T.setDone(doc, "b", true);
  assert.equal(T.find(doc, "b").node.cancelled, false);
  assert.equal(T.setCancelled(doc, "nope", true), false);
});

test("counts leave N/A out; closed = done or N/A; N/A top-level tasks go to the closed list", () => {
  const doc = outline([["p", [["x"], ["y"], ["z"]]], ["q"], ["r"]]);
  T.setDone(doc, "x", true);
  T.setCancelled(doc, "y", true);
  assert.deepEqual(T.childCount(T.find(doc, "p").node), { done: 1, na: 1, total: 3 });
  assert.equal(T.isClosed(T.find(doc, "y").node), true);
  assert.equal(T.isClosed(T.find(doc, "z").node), false);
  T.setDone(doc, "q", true, at("2026-12-20T10:00:00Z"));
  T.setCancelled(doc, "r", true, at("2026-12-20T12:00:00Z"));
  const sp = T.split(doc);
  assert.deepEqual(sp.open.map(n => n.id), ["p"]);
  assert.deepEqual(sp.closed.map(n => n.id), ["r", "q"]);                 // most recently closed first
});

test("top-level move skips closed (done or N/A) tasks", () => {
  const doc = outline([["a"], ["c"], ["b"]]);
  T.setCancelled(doc, "c", true);
  T.move(doc, "b", -1);
  assert.equal(shape(doc), "b,c,a");
});

test("conditions: unanswered folds, Yes opens, N/A cancels, reset folds again", () => {
  const doc = outline([["if", [["step"]]]]);
  T.setCondition(doc, "if", true);
  const n = T.find(doc, "if").node;
  assert.equal(n.condition, true); assert.equal(n.collapsed, true); assert.equal(n.answer, "");
  T.answer(doc, "if", "yes");
  assert.equal(n.answer, "yes"); assert.equal(n.collapsed, false);
  T.setCancelled(doc, "if", true);
  assert.equal(n.collapsed, true); assert.equal(n.answer, "");            // N/A clears the answer
  T.answer(doc, "if", "yes");                                             // Yes un-cancels
  assert.equal(n.cancelled, false); assert.equal(n.collapsed, false);
  T.answer(doc, "if", "");
  assert.equal(n.collapsed, true);
  T.setCancelled(doc, "if", true); T.setCancelled(doc, "if", false);      // un-N/A of an unanswered condition stays folded
  assert.equal(n.collapsed, true);
  T.setCondition(doc, "if", false);
  assert.equal(n.condition, false);
  assert.equal(T.answer(doc, "if", "yes"), false);                        // only conditions take answers
});

test("stateOf / restoreState put back done, N/A, answer and folding (undo)", () => {
  const doc = outline([["a", [["a1"]]]]);
  const before = T.stateOf(doc, "a");
  T.setCancelled(doc, "a", true);
  T.restoreState(doc, "a", before);
  assert.deepEqual(T.stateOf(doc, "a"), before);
});

test("normalize: done wins over N/A; bad answers are dropped", () => {
  const d = T.normalize({ tasks: [{ id: "a", title: "a", done: true, cancelled: true, cancelledAt: "x", answer: "maybe", condition: 1 }] });
  const a = d.tasks[0];
  assert.equal(a.cancelled, false); assert.equal(a.cancelledAt, "");
  assert.equal(a.answer, ""); assert.equal(a.condition, true);
});

// ---- fold when done, priority ----
test("done folds sub-tasks only when asked (the setting), un-done shows them", () => {
  const doc = outline([["a", [["a1"]]], ["b"]]);
  T.setDone(doc, "a", true);
  assert.equal(T.find(doc, "a").node.collapsed, false);
  T.setDone(doc, "a", false);
  T.setDone(doc, "a", true, undefined, true);
  assert.equal(T.find(doc, "a").node.collapsed, true);
  T.setDone(doc, "a", false, undefined, true);
  assert.equal(T.find(doc, "a").node.collapsed, false);
  T.setDone(doc, "b", true, undefined, true);                             // no sub-tasks: nothing to fold
  assert.equal(T.find(doc, "b").node.collapsed, false);
});

test("priority is set, cleared and kept through normalize", () => {
  const doc = outline([["a"]]);
  T.setPriority(doc, "a", "high");
  assert.equal(T.find(doc, "a").node.priority, "high");
  assert.equal(T.normalize(JSON.parse(JSON.stringify(doc))).tasks[0].priority, "high");
  T.setPriority(doc, "a", "");
  assert.equal(T.find(doc, "a").node.priority, "");
  assert.equal(T.normalize({ tasks: [{ id: "x", title: "x", priority: 5 }] }).tasks[0].priority, "");
});
