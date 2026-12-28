// Run from the extension folder:  node --test tasks/test/*.test.js
// Tab characters in task text are kept: when added, renamed, copied, saved as a template and filled with page variables.
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../tasks-store.js");
const TT = require("../templates-store.js");
const PV = require("../../vars/vars-core.js");

test("cleanTitle drops spaces and blank lines at the ends but keeps tabs", () => {
  assert.equal(T.cleanTitle("  WO\t123  "), "WO\t123");
  assert.equal(T.cleanTitle("\tindented\t"), "\tindented\t");
  assert.equal(T.cleanTitle("\n  \tline one\n\tline two\n\n"), "\tline one\n\tline two");
});

test("tabs stay in a new task, a sub-task and a renamed task", () => {
  const doc = T.newDoc();
  assert.equal(T.addTask(doc, "Name:\tJohn\tSmith", undefined, "a").title, "Name:\tJohn\tSmith");
  assert.equal(T.addChild(doc, "a", "\tstep\tone", undefined, "b").title, "\tstep\tone");
  assert.equal(T.setTitle(doc, "a", "  Store\t#12\n\tcall\t555  "), true);
  assert.equal(T.find(doc, "a").node.title, "Store\t#12\n\tcall\t555");
  assert.equal(T.addTask(doc, "\t\t"), null, "only tabs is still empty");
});

test("tabs survive normalize (saved and loaded again)", () => {
  const doc = T.newDoc();
  T.addTask(doc, "a\tb", undefined, "a");
  const back = T.normalize(JSON.parse(JSON.stringify(doc)));
  assert.equal(T.find(back, "a").node.title, "a\tb");
});

test("Copy keeps tabs", () => {
  const doc = T.newDoc();
  T.addTask(doc, "Case\t1", undefined, "r");
  T.addChild(doc, "r", "Qty\t2\nPrice\t$5", undefined, "c");
  assert.equal(T.outlineText(T.find(doc, "r").node, false), "Case\t1\n- Qty\t2\n  Price\t$5");
});

test("templates keep tabs in steps", () => {
  const doc = T.newDoc();
  T.addTask(doc, "Root", undefined, "r");
  T.addChild(doc, "r", "\tCol A\tCol B", undefined, "c");
  const tpl = TT.fromNode(T.find(doc, "r").node, "Tpl");
  assert.equal(tpl.steps[0].title, "\tCol A\tCol B");
  const again = TT.normalize({ templates: [tpl] }).templates[0];
  assert.equal(again.steps[0].title, "\tCol A\tCol B");
  assert.equal(TT.toNode(again, "From tpl").children[0].title, "\tCol A\tCol B");
});

test("page variables fill around tabs", () => {
  const store = PV.normalize({ vars: [{ name: "WO", value: "8841", url: "https://x.test/a", seenAt: new Date().toISOString(), live: true }] });
  store.confirm = { at: Date.now(), ids: { [store.vars[0].id]: "8841" } };   // just confirmed on the page you're on
  const out = PV.fill("WO:\t{{WO}}\tdone", store);
  assert.equal(out.text, "WO:\t8841\tdone");
});
