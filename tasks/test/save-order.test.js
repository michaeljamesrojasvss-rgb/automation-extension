// Saves one at a time (tasks-store.js mutate), and which changes reach page scripts (changes.js).
// Run from the extension folder:  node --test tasks/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");

// chrome.storage.local with slow reads and writes, as with a big list
const store = {};
const wait = ms => new Promise(r => setTimeout(r, ms));
globalThis.chrome = {
  storage: { local: {
    get: async k => { await wait(20); return { [k]: store[k] && JSON.parse(JSON.stringify(store[k])) }; },
    set: async o => { await wait(30); Object.assign(store, JSON.parse(JSON.stringify(o))); }
  } }
};
const T = require("../tasks-store.js");
const C = require("../../changes.js");

test("two changes made at the same moment are both kept", async () => {
  const doc = T.newDoc();
  const a = T.addTask(doc, "A"), b = T.addTask(doc, "B");
  store.tasks = doc;
  await Promise.all([T.mutate(d => T.setTitle(d, a.id, "A changed")), T.mutate(d => T.setTitle(d, b.id, "B changed"))]);
  assert.equal(T.find(store.tasks, a.id).node.title, "A changed");
  assert.equal(T.find(store.tasks, b.id).node.title, "B changed");
});

test("a change that fails doesn't stop the next one", async () => {
  await assert.rejects(T.mutate(() => { throw new Error("boom"); }));
  const r = await T.mutate(d => d.tasks.length);
  assert.equal(r, 2);
});

test("page scripts get setting changes but never the tasks lists", () => {
  assert.equal(C.forPages({ tasks: { newValue: 1 } }), null);
  assert.equal(C.forPages({ tasksArchive: {}, tasksBackup: {} }), null);
  assert.deepEqual(Object.keys(C.forPages({ tasks: {}, tasksModal: { newValue: 2 } })), ["tasksModal"]);
});
