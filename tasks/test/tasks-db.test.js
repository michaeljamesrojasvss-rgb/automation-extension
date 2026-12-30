// One record per task (tasks-db.js): the tree and its records, order numbers, and what a change writes.
// Run from the extension folder:  node --test tasks/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const DB = require("../tasks-db.js");
const T = require("../tasks-store.js");

const tree = () => {
  const doc = T.newDoc();
  const a = T.addTask(doc, "A", undefined, "a"), b = T.addTask(doc, "B", undefined, "b");
  T.addChild(doc, "a", "A1", undefined, "a1"); T.addChild(doc, "a", "A2", undefined, "a2"); T.addChild(doc, "a1", "A1x", undefined, "a1x");
  return { doc, a, b };
};
const shape = doc => { const out = []; const w = (l, d) => l.forEach(n => { out.push("  ".repeat(d) + n.id); w(n.children, d + 1); }); w(doc.tasks, 0); return out.join("\n"); };
const saved = doc => { const recs = DB.flatten(doc); const sigs = new Map([...recs].map(([id, r]) => [id, JSON.stringify(r)])); return { recs, sigs }; };

test("records and back give the same tree", () => {
  const { doc } = tree();
  const recs = DB.flatten(doc);
  assert.equal(recs.size, 5);
  assert.equal(recs.get("a1x").parent, "a1");
  const back = T.normalize(DB.build([...recs.values()].reverse()));
  assert.equal(shape(back), shape(doc));
  assert.deepEqual(T.find(back, "a2").node.title, "A2");
});

test("a task whose parent is gone, or parents in a loop, still shows (at the top level)", () => {
  const recs = [{ id: "x", parent: "missing", pos: 0, title: "x" }, { id: "p", parent: "q", pos: 0 }, { id: "q", parent: "p", pos: 0 }, { id: "top", parent: "", pos: 0 }];
  const ids = DB.build(recs).tasks.map(n => n.id).sort();
  assert.deepEqual(ids, ["p", "top", "x"]);
  const all = []; const w = l => l.forEach(n => { all.push(n.id); w(n.children); }); w(DB.build(recs).tasks);
  assert.deepEqual(all.sort(), ["p", "q", "top", "x"]);
});

test("ticking a task writes that one task only", () => {
  const { doc } = tree();
  const s = saved(doc);
  const work = T.normalize(DB.build([...s.recs.values()]));
  T.setDone(work, "a2", true);
  const d = DB.diff(work, s.recs, s.sigs);
  assert.deepEqual(d.puts.map(r => r.id), ["a2"]);
  assert.deepEqual(d.dels, []);
});

test("adding a task at the top writes it alone: the others keep their order numbers", () => {
  const { doc } = tree();
  const s = saved(doc);
  const work = T.normalize(DB.build([...s.recs.values()]));
  T.addTask(work, "New", undefined, "n");
  const d = DB.diff(work, s.recs, s.sigs);
  assert.deepEqual(d.puts.map(r => r.id), ["n"]);
  assert.ok(d.records.get("n").pos < d.records.get(work.tasks[1].id).pos);
  assert.equal(shape(T.normalize(DB.build([...d.records.values()]))), shape(work));
});

test("moving and removing write only what moved or went", () => {
  const { doc } = tree();
  const s = saved(doc);
  const work = T.normalize(DB.build([...s.recs.values()]));
  T.moveTo(work, "a2", "a1", "before");            // A2 above A1
  T.removeTask(work, "b");
  const d = DB.diff(work, s.recs, s.sigs);
  assert.deepEqual(d.puts.map(r => r.id), ["a2"]);
  assert.deepEqual(d.dels, ["b"]);
  assert.equal(shape(T.normalize(DB.build([...d.records.values()]))), shape(work));
});

test("order numbers: kept where still in order, in between for the moved, afresh when worn out", () => {
  const old = new Map([["a", { parent: "", pos: 0 }], ["b", { parent: "", pos: 1 }], ["c", { parent: "", pos: 2 }]]);
  assert.deepEqual(DB.positions(["a", "b", "c"], "", old), [0, 1, 2]);
  const moved = DB.positions(["c", "a", "b"], "", old);
  assert.deepEqual(moved.slice(1), [0, 1]);
  assert.ok(moved[0] < 0);
  const mid = DB.positions(["a", "x", "b"], "", old);
  assert.ok(mid[1] > 0 && mid[1] < 1);
  const worn = new Map([["a", { parent: "", pos: 1 }], ["b", { parent: "", pos: 1 + 1e-16 }]]);
  const out = DB.positions(["a", "x", "b"], "", worn);
  assert.ok(out[0] < out[1] && out[1] < out[2]);
});

test("many moves in a row keep every list in the right order", () => {
  const doc = T.newDoc();
  for (let i = 0; i < 30; i++) T.addTask(doc, "t" + i, undefined, "t" + i);
  let s = saved(doc), cur = doc;
  let seed = 7; const rnd = n => (seed = (seed * 16807) % 2147483647) % n;
  for (let k = 0; k < 400; k++) {
    const work = T.normalize(DB.build([...s.recs.values()]));
    const ids = []; const w = l => l.forEach(n => { ids.push(n.id); w(n.children); }); w(work.tasks);
    const a = ids[rnd(ids.length)], b = ids[rnd(ids.length)];
    if (a !== b && !T.isInside(work, a, b)) T.moveTo(work, a, b, ["before", "after", "inside"][rnd(3)]);
    const d = DB.diff(work, s.recs, s.sigs);
    s = { recs: d.records, sigs: d.sigs }; cur = work;
  }
  assert.equal(shape(T.normalize(DB.build([...s.recs.values()]))), shape(cur));
});
