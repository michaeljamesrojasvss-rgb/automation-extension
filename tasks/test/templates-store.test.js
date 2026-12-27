// Run from the extension folder:  node --test tasks/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../tasks-store.js");
const TT = require("../templates-store.js");

const tree = () => {
  const doc = T.newDoc();
  const root = T.addTask(doc, "Case 123", undefined, "r");
  const a = T.addChild(doc, "r", "Call provider", undefined, "a");
  a.notes = "ask for ETA";
  a.autoTimer = { duration: "5m", start: "afterPrevious" };
  const a1 = T.addChild(doc, "a", "attempt 1", undefined, "a1");
  a1.askOnDone = { question: "Who answered?", label: "Name", required: true };
  T.setDone(doc, "a1", true);
  T.addChild(doc, "r", "Log it", undefined, "b");
  T.setPageLink(doc, "r", "https://a.com/case/1");
  return { doc, root };
};

test("fromNode keeps titles, notes, timers and questions, not done state or links", () => {
  const { root } = tree();
  const tpl = TT.fromNode(root, "  Snow  ", "t1");
  assert.deepEqual(tpl, {
    id: "t1", name: "Snow", steps: [
      { title: "Call provider", notes: "ask for ETA", timer: { duration: "5m", start: "afterPrevious" },
        children: [{ title: "attempt 1", askWhenDone: { question: "Who answered?", label: "Name", required: true } }] },
      { title: "Log it" }
    ]
  });
});

test("toNode builds a fresh, open task tree with new ids", () => {
  const { root } = tree();
  const tpl = TT.fromNode(root, "Snow", "t1");
  const n = TT.toNode(tpl);
  assert.equal(n.title, "Snow");
  assert.equal(n.link, null);
  assert.equal(n.children[0].title, "Call provider");
  assert.equal(n.children[0].notes, "ask for ETA");
  assert.deepEqual(n.children[0].autoTimer, { duration: "5m", start: "afterPrevious" });
  assert.equal(n.children[0].children[0].done, false);
  assert.equal(n.children[0].children[0].askOnDone.question, "Who answered?");
  assert.notEqual(n.children[0].id, "a");
  assert.equal(TT.toNode(tpl, "Case 9 | Salesforce").title, "Case 9 | Salesforce");
  // two uses don't share objects
  const m = TT.toNode(tpl);
  m.children[0].autoTimer.duration = "9m";
  assert.equal(tpl.steps[0].timer.duration, "5m");
});

test("addNode puts a template task at the top or inside a task", () => {
  const { doc } = tree();
  const tpl = TT.normalize({ templates: [{ id: "x", name: "X", steps: [{ title: "s" }] }] }).templates[0];
  const top = T.addNode(doc, TT.toNode(tpl));
  assert.equal(doc.tasks[0], top);
  T.setCollapsed(doc, "b", true);
  const inner = T.addNode(doc, TT.toNode(tpl), "b");
  assert.equal(T.find(doc, "b").node.children[0], inner);
  assert.equal(T.find(doc, "b").node.collapsed, false);
  assert.equal(T.addNode(doc, TT.toNode(tpl), "nope"), null);
});

test("normalize drops broken templates and steps, fixes ids", () => {
  const d = TT.normalize({ templates: [
    { id: "a", name: "A", steps: [{ title: "ok", children: [{ title: "" }, { title: "k" }] }, { nope: 1 }, "x"] },
    { id: "a", name: "Dup id", steps: [] },
    { name: "  " }, null, "junk"
  ] });
  assert.equal(d.templates.length, 2);
  assert.deepEqual(d.templates[0].steps, [{ title: "ok", children: [{ title: "k" }] }]);
  assert.notEqual(d.templates[1].id, "a");
  assert.deepEqual(TT.normalize(undefined), { templates: [] });
  assert.equal(TT.normalize([{ name: "bare list" }]).templates.length, 1);
});

test("put replaces by name (any case) and keeps the id; rename refuses clashes", () => {
  const d = TT.normalize({ templates: [{ id: "a", name: "Snow", steps: [] }, { id: "b", name: "Other", steps: [] }] });
  assert.equal(TT.put(d, { id: "new", name: "snow", steps: [{ title: "s" }] }), "replaced");
  assert.equal(d.templates[0].id, "a");
  assert.equal(d.templates[0].steps.length, 1);
  assert.equal(TT.put(d, { id: "c", name: "Third", steps: [] }), "added");
  assert.equal(TT.rename(d, "b", "SNOW"), false);
  assert.equal(TT.rename(d, "b", "Renamed"), true);
  assert.equal(TT.remove(d, "b").name, "Renamed");
  assert.deepEqual(d.templates.map(t => t.id), ["a", "c"]);
});

test("shipped templates are added once; a deleted one stays deleted", () => {
  const defaults = { templates: [{ id: "snow", name: "Snow", steps: [] }, { id: "call", name: "Call", steps: [] }] };
  const d = TT.normalize({});
  let offered = TT.mergeDefaults(d, defaults, []);
  assert.deepEqual(d.templates.map(t => t.id), ["snow", "call"]);
  TT.remove(d, "snow");
  offered = TT.mergeDefaults(d, defaults, offered);
  assert.deepEqual(d.templates.map(t => t.id), ["call"]);
  // a new shipped one arrives later
  TT.mergeDefaults(d, { templates: [...defaults.templates, { id: "new", name: "New", steps: [] }] }, offered);
  assert.deepEqual(d.templates.map(t => t.id), ["call", "new"]);
});

test("the shipped templates file is valid", () => {
  const raw = require("../task-templates.default.json");
  const d = TT.normalize(raw);
  assert.equal(d.templates.length, raw.templates.length);
  assert.ok(d.templates.every(t => t.steps.length));
});

test("import adds new ones and replaces same names", () => {
  const d = TT.normalize({ templates: [{ id: "a", name: "Snow", steps: [] }] });
  const r = TT.importInto(d, { templates: [{ id: "z", name: "SNOW", steps: [{ title: "x" }] }, { id: "y", name: "New", steps: [] }] });
  assert.deepEqual(r, { added: 1, replaced: 1 });
  assert.equal(d.templates[0].id, "a");
  assert.equal(d.templates.length, 2);
});

test("condition steps survive a template round trip and start folded", () => {
  const doc = T.newDoc();
  const root = T.addTask(doc, "R", undefined, "r");
  T.addChild(doc, "r", "If no ETA", undefined, "c");
  T.addChild(doc, "c", "Escalate", undefined, "e");
  T.setCondition(doc, "c", true);
  T.answer(doc, "c", "yes");
  T.setCancelled(doc, "e", true);
  const tpl = TT.fromNode(root, "X", "x");
  assert.deepEqual(tpl.steps, [{ title: "If no ETA", condition: true, children: [{ title: "Escalate" }] }]);
  const n = TT.toNode(TT.normalize({ templates: [tpl] }).templates[0]).children[0];
  assert.equal(n.condition, true); assert.equal(n.answer, ""); assert.equal(n.collapsed, true);
  assert.equal(n.children[0].cancelled, false);
});

test("templates keep each task's priority", () => {
  const doc = T.newDoc();
  const root = T.addTask(doc, "R", undefined, "r");
  T.addChild(doc, "r", "Urgent step", undefined, "u");
  T.addChild(doc, "r", "Plain step", undefined, "p");
  T.setPriority(doc, "u", "high");
  const tpl = TT.fromNode(root, "X", "x");
  assert.deepEqual(tpl.steps, [{ title: "Urgent step", priority: "high" }, { title: "Plain step" }]);
  const n = TT.toNode(TT.normalize({ templates: [tpl] }).templates[0]);
  assert.equal(n.children[0].priority, "high");
  assert.equal(n.children[1].priority, "");
});

test("a task added from a template remembers it; the id survives a save and reload", () => {
  const tpl = TT.normalize({ templates: [{ id: "snow", name: "Snow", steps: [{ title: "s", children: [{ title: "t" }] }] }] }).templates[0];
  const n = TT.toNode(tpl, "Case 9 | Salesforce");
  assert.equal(n.template, "snow");
  assert.equal(n.children[0].template, "");          // only the task itself, not its steps
  const doc = T.newDoc();
  T.addNode(doc, n);
  assert.equal(T.normalize(JSON.parse(JSON.stringify(doc))).tasks[0].template, "snow");
  assert.equal(T.normalize({ tasks: [{ title: "old", template: 5 }] }).tasks[0].template, "");
});

test("updateFrom replaces only that template's steps, keeps its id and name; restore undoes it", () => {
  const d = TT.normalize({ templates: [
    { id: "snow", name: "Snow", steps: [{ title: "old step" }] },
    { id: "other", name: "Other", steps: [{ title: "keep me" }] }
  ] });
  const n = TT.toNode(d.templates[0], "Case 9");
  n.children[0].title = "new step";
  n.children[0].done = true;
  T.addNode(T.newDoc(), n);
  const extra = T.newNode("added later");
  extra.notes = "call first";
  n.children.push(extra);
  const before = TT.updateFrom(d, "snow", n);
  assert.deepEqual(before, { id: "snow", name: "Snow", steps: [{ title: "old step" }] });
  assert.deepEqual(d.templates[0], { id: "snow", name: "Snow", steps: [{ title: "new step" }, { title: "added later", notes: "call first" }] });
  assert.deepEqual(d.templates[1].steps, [{ title: "keep me" }]);
  assert.equal(TT.countSteps(d.templates[0].steps), 2);
  TT.restore(d, before);
  assert.deepEqual(d.templates[0].steps, [{ title: "old step" }]);
  // a deleted template can't be updated; restore puts a deleted one back
  TT.remove(d, "snow");
  assert.equal(TT.updateFrom(d, "snow", n), null);
  TT.restore(d, before);
  assert.ok(d.templates.some(t => t.id === "snow"));
});

test("countSteps counts every level", () => {
  assert.equal(TT.countSteps([{ title: "a", children: [{ title: "b" }, { title: "c", children: [{ title: "d" }] }] }]), 4);
  assert.equal(TT.countSteps(undefined), 0);
});

test("guess finds an older task's template by name, then by matching steps", () => {
  const d = { templates: [
    { id: "a", name: "Snow", steps: [{ title: "Call provider" }, { title: "Log it" }] },
    { id: "b", name: "Leak", steps: [{ title: "Shut valve" }, { title: "Call plumber" }, { title: "Log it" }] }
  ] };
  const node = (title, kids) => Object.assign(T.newNode(title), { children: kids.map(k => T.newNode(k)) });
  assert.equal(TT.guess(d, node(" snow ", [])).id, "a");
  assert.equal(TT.guess(d, node("WO 55 - some page", ["Shut valve", "Call plumber", "Log it", "Extra"])).id, "b");
  assert.equal(TT.guess(d, node("Something else", ["Log it", "One", "Two"])), null);
  assert.equal(TT.guess(d, node("Empty", [])), null);
});
