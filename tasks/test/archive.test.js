// The archive of closed tasks from long ago, and timer-history trimming (tasks-store.js).
// Run from the extension folder:  node --test tasks/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../tasks-store.js");

const NOW = new Date("2026-12-28T12:00:00Z");
const daysAgo = d => new Date(+NOW - d * 864e5).toISOString();
const node = (id, extra = {}, children = []) => T.normalize({ tasks: [Object.assign({ id, title: id, children }, extra)] }).tasks[0];
const docOf = (...tasks) => ({ schemaVersion: 1, tasks });

test("only top-level tasks closed longer ago than the setting are archivable", () => {
  const doc = docOf(
    node("open"),
    node("doneNew", { done: true, doneAt: daysAgo(5) }),
    node("doneOld", { done: true, doneAt: daysAgo(40) }),
    node("naOld", { cancelled: true, cancelledAt: daysAgo(31) }),
    node("doneNoDate", { done: true }),
    node("parentOpen", {}, [node("kidOld", { done: true, doneAt: daysAgo(90) })])
  );
  assert.deepEqual(T.archivable(doc, NOW, 30), ["doneOld", "naOld"]);
  assert.deepEqual(T.archivable(doc, NOW, 0), [], "0 days = never");
  assert.deepEqual(T.archivable(doc, NOW, 100), []);
});

test("a closed task with a timer anywhere in it stays", () => {
  const doc = docOf(node("a", { done: true, doneAt: daysAgo(60) }, [node("k", { timer: { state: "running", dueAt: daysAgo(-1) } })]));
  assert.deepEqual(T.archivable(doc, NOW, 30), []);
});

test("a task put back from the archive counts from then (keptAt)", () => {
  const doc = docOf(node("a", { done: true, doneAt: daysAgo(400), keptAt: daysAgo(2) }));
  assert.deepEqual(T.archivable(doc, NOW, 30), []);
  assert.equal(T.closedAt(doc.tasks[0]), daysAgo(2));
});

test("moving to the archive keeps every task whole, newest closed first, and never duplicates", () => {
  const kids = [node("k1", { done: true, doneAt: daysAgo(50) }), node("k2", { note: true })];
  const doc = docOf(node("open"), node("a", { done: true, doneAt: daysAgo(50), history: [{ at: daysAgo(51), kind: "start", what: "x" }] }, kids),
    node("b", { done: true, doneAt: daysAgo(35) }));
  const arch = docOf(node("old", { done: true, doneAt: daysAgo(500) }), node("b", { done: true, doneAt: daysAgo(35), title: "older copy" }));
  const before = structuredClone(doc.tasks[1]);
  const moved = T.moveToArchive(doc, arch, ["a", "b", "open"], NOW, 30);
  assert.deepEqual(moved.sort(), ["a", "b"]);
  assert.deepEqual(doc.tasks.map(n => n.id), ["open"]);
  assert.deepEqual(arch.tasks.map(n => n.id), ["b", "a", "old"]);
  assert.equal(arch.tasks[0].title, "b", "the list's copy replaces an older archived one");
  assert.deepEqual(arch.tasks[1], before, "nothing about the task changes");
});

test("a task reopened before the move stays in the list", () => {
  const doc = docOf(node("a", { done: false }));
  const arch = docOf();
  assert.deepEqual(T.moveToArchive(doc, arch, ["a"], NOW, 30), []);
  assert.equal(doc.tasks.length, 1);
  assert.equal(arch.tasks.length, 0);
});

test("putting a task back makes it closed in the list again, kept for another period", () => {
  const doc = docOf(node("open"));
  const arch = docOf(node("a", { done: true, doneAt: daysAgo(90) }, [node("k")]));
  const n = T.unarchive(doc, arch, "a", NOW);
  assert.equal(n.id, "a");
  assert.equal(arch.tasks.length, 0);
  assert.deepEqual(doc.tasks.map(x => x.id), ["open", "a"]);
  assert.equal(doc.tasks[1].done, true);
  assert.equal(doc.tasks[1].children[0].id, "k");
  assert.deepEqual(T.archivable(doc, NOW, 30), []);
  assert.equal(T.unarchive(doc, arch, "nope", NOW), null);
});

test("the archive drops copies of tasks that are in the list (the list wins)", () => {
  const doc = docOf(node("p", {}, [node("a")]));
  const arch = docOf(node("a", { done: true, doneAt: daysAgo(60) }), node("b", { done: true, doneAt: daysAgo(60) }));
  assert.equal(T.cleanArchive(doc, arch), 1);
  assert.deepEqual(arch.tasks.map(n => n.id), ["b"]);
});

test("timer histories keep only their newest entries", () => {
  const h = n => Array.from({ length: n }, (_, i) => ({ at: daysAgo(n - i), kind: "round", what: "r" + i }));
  const doc = docOf(node("a", { history: h(250) }, [node("k", { history: h(3) })]));
  assert.equal(T.trimHistory(doc, 100), 150);
  assert.equal(doc.tasks[0].history.length, 100);
  assert.equal(doc.tasks[0].history.at(-1).what, "r249", "the newest stay");
  assert.equal(doc.tasks[0].children[0].history.length, 3);
  assert.equal(T.trimHistory(doc, 100), 0);
  assert.equal(T.trimHistory(doc, 0), 103);
});

// tidy() with chrome.storage in memory: what a background run does to the saved data.
function fakeChrome(initial) {
  const store = structuredClone(initial), sets = [];
  globalThis.chrome = { storage: {
    local: {
      get: async keys => { const out = {}; for (const k of [].concat(keys)) if (k in store) out[k] = structuredClone(store[k]); return out; },
      set: async obj => { sets.push(Object.keys(obj)); for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v); }
    },
    onChanged: { addListener() {} }
  } };
  return { store, sets };
}

test("tidy: backup first, archive before the list, nothing lost", async () => {
  const tasks = docOf(node("open", { history: Array.from({ length: 5 }, () => ({ at: daysAgo(1), kind: "start", what: "x" })) }),
    node("old", { done: true, doneAt: daysAgo(45) }, [node("k", { done: true, doneAt: daysAgo(46) })]),
    node("new", { done: true, doneAt: daysAgo(1) }));
  const { store, sets } = fakeChrome({ tasks });
  const r = await T.tidy({ days: 30, keep: 2 }, NOW);
  assert.deepEqual(r, { moved: 1, trimmed: 3 });
  assert.deepEqual(sets[0], [T.BACKUP_KEY], "the backup is written first");
  assert.ok(sets.findIndex(k => k.includes(T.ARCHIVE_KEY)) < sets.findIndex(k => k.includes(T.STORAGE_KEY)), "the archive gets them before the list loses them");
  assert.deepEqual(store[T.BACKUP_KEY].tasks, tasks, "the backup is the list as it was");
  assert.deepEqual(store[T.STORAGE_KEY].tasks.map(n => n.id), ["open", "new"]);
  assert.deepEqual(store[T.ARCHIVE_KEY].tasks.map(n => n.id), ["old"]);
  assert.equal(store[T.ARCHIVE_KEY].tasks[0].children[0].id, "k");
  assert.deepEqual(store[T.ARCHIVE_INFO_KEY], { count: 1 });
  assert.equal(store[T.STORAGE_KEY].tasks[0].history.length, 2);
  // a second run: nothing to do, the backup isn't replaced
  const backup = structuredClone(store[T.BACKUP_KEY]);
  assert.deepEqual(await T.tidy({ days: 30, keep: 2 }, NOW), { moved: 0, trimmed: 0 });
  assert.deepEqual(store[T.BACKUP_KEY], backup);
});

test("tidy: archiving off (0 days) moves nothing", async () => {
  const tasks = docOf(node("old", { done: true, doneAt: daysAgo(4000) }));
  const { store } = fakeChrome({ tasks });
  assert.deepEqual(await T.tidy({ days: 0, keep: 100 }, NOW), { moved: 0, trimmed: 0 });
  assert.deepEqual(store[T.STORAGE_KEY], tasks);
  assert.equal(store[T.ARCHIVE_KEY], undefined);
});
