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
    collapsed: false, children: [], link: null, timer: null, autoTimer: null, askOnDone: null, history: []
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
