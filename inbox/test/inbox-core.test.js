// Run from the extension folder:  node --test inbox/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../inbox-core.js");

const row = (id, extra = {}) => Object.assign({ id, time: "t-" + id, unread: true, categories: [], from: "From " + id, subject: "Subj " + id }, extra);
const snap = (rows, atTop = true) => ({ rows, atTop });

function start(rows) {
  const r = C.step(C.fresh(), snap(rows), 1000);
  return r.state;
}

test("emails already there when watching starts never count", () => {
  const st = start([row("a"), row("b"), row("c")]);
  assert.equal(st.ready, true);
  assert.deepEqual(C.waitingIds(st), []);
});

test("a new email above the known ones counts, and one alert covers several", () => {
  let st = start([row("a"), row("b")]);
  let r = C.step(st, snap([row("n1"), row("a"), row("b")]), 2000);
  assert.deepEqual(r.arrived, ["n1"]); assert.equal(r.changed, true);
  r = C.step(r.state, snap([row("n3"), row("n2"), row("n1"), row("a"), row("b")]), 3000);
  assert.deepEqual(r.arrived.sort(), ["n2", "n3"]);
  assert.deepEqual(C.waitingIds(r.state).sort(), ["n1", "n2", "n3"]);
  assert.equal(C.waitingIds(r.state)[2], "n1");   // newest first
  assert.equal(C.alertText(C.waiting(r.state)).title, "\u{1F4EC} 3 new emails not categorized yet");
});

test("nothing changes: no arrival, no change", () => {
  const st = start([row("a"), row("b")]);
  const r = C.step(st, snap([row("a"), row("b")]), 2000);
  assert.deepEqual(r.arrived, []); assert.equal(r.changed, false);
});

test("categorizing an email takes it off the count; all done = no alert", () => {
  let st = start([row("a")]);
  st = C.step(st, snap([row("n2"), row("n1"), row("a")]), 2000).state;
  let r = C.step(st, snap([row("n2"), row("n1", { categories: ["John"] }), row("a")]), 3000);
  assert.deepEqual(r.arrived, []); assert.equal(r.changed, true);
  assert.deepEqual(C.waitingIds(r.state), ["n2"]);
  r = C.step(r.state, snap([row("n2", { categories: ["Jane"] }), row("n1", { categories: ["John"] }), row("a")]), 4000);
  assert.deepEqual(C.waitingIds(r.state), []);
  assert.equal(C.alertText(C.waiting(r.state)), null);
});

test("a new email that already has a category (inbox rule) is not counted", () => {
  const st = start([row("a")]);
  const r = C.step(st, snap([row("n", { categories: ["Auto"] }), row("a")]), 2000);
  assert.deepEqual(r.arrived, []);
  assert.deepEqual(C.waitingIds(r.state), []);
});

test("older emails you scroll down to are not new", () => {
  const st = start([row("a"), row("b")]);
  const r = C.step(st, snap([row("a"), row("b"), row("old1"), row("old2")], false), 2000);
  assert.deepEqual(r.arrived, []);
});

test("an email that leaves the inbox stops counting; it counts again if it comes back", () => {
  let st = start([row("a"), row("b")]);
  st = C.step(st, snap([row("n"), row("a"), row("b")]), 2000).state;
  let r = C.step(st, snap([row("a"), row("b")]), 3000);
  assert.deepEqual(C.waitingIds(r.state), []); assert.equal(r.changed, true);
  r = C.step(r.state, snap([row("n"), row("a"), row("b")]), 4000);
  assert.deepEqual(C.waitingIds(r.state), ["n"]);
});

test("a waiting email scrolled out of view keeps counting", () => {
  let st = start([row("a"), row("b")]);
  st = C.step(st, snap([row("n"), row("a"), row("b")]), 2000).state;
  const r = C.step(st, snap([row("b"), row("c")], false), 3000);
  assert.deepEqual(C.waitingIds(r.state), ["n"]);
});

test("switching to a whole different list (Focused -> Other) proves nothing and counts nothing", () => {
  let st = start([row("a"), row("b")]);
  st = C.step(st, snap([row("n"), row("a"), row("b")]), 2000).state;
  const r = C.step(st, snap([row("x"), row("y")]), 3000);
  assert.deepEqual(r.arrived, []);
  assert.deepEqual(C.waitingIds(r.state), ["n"]);
});

test("an empty inbox: the first email to show up is new", () => {
  const st = start([]);
  assert.equal(st.emptySince, 1000);
  const r = C.step(st, snap([row("n")]), 1000 + C.EMPTY_MS + 1);
  assert.deepEqual(r.arrived, ["n"]);
});

test("a list that is empty only for a moment (loading, Focused -> Other) counts nothing", () => {
  let st = start([row("a")]);
  st = C.step(st, snap([]), 2000).state;
  const r = C.step(st, snap([row("x"), row("y")]), 3000);
  assert.deepEqual(r.arrived, []);
});

test("started while scrolled down: waits for the top, emails above are not counted then", () => {
  let r = C.step(C.fresh(), snap([row("m"), row("n")], false), 1000);
  assert.equal(r.state.ready, false);
  r = C.step(r.state, snap([row("top"), row("m")], true), 2000);
  assert.equal(r.state.ready, true);
  assert.deepEqual(C.waitingIds(r.state), []);
  r = C.step(r.state, snap([row("new"), row("top"), row("m")], true), 3000);
  assert.deepEqual(r.arrived, ["new"]);
});

test("a reply landing in a known conversation counts again", () => {
  const st = start([row("a"), row("b", { unread: false })]);
  const r = C.step(st, snap([row("b", { time: "later", unread: true }), row("a")]), 2000);
  assert.deepEqual(r.arrived, ["b"]);
  assert.deepEqual(C.waitingIds(r.state), ["b"]);
});

test("the done rule lives in one place and can be switched", () => {
  assert.equal(C.DONE_WHEN, "category");
  assert.equal(C.isDone(row("a")), false);
  assert.equal(C.isDone(row("a", { categories: ["X"] })), true);
  assert.equal(C.isDone(row("a", { unread: false })), false);
  assert.equal(C.isDone(row("a", { unread: false }), "read"), true);
  assert.equal(C.isDone(row("a", { unread: false }), "category-or-read"), true);
  let st = start([row("a")]);
  st = C.step(st, snap([row("n"), row("a")]), 2000).state;
  const r = C.step(st, { rows: [row("n", { unread: false }), row("a")], atTop: true, rule: "read" }, 3000);
  assert.deepEqual(C.waitingIds(r.state), []);
});

test("alert text: one email, and +N more past three", () => {
  assert.deepEqual(C.alertText([{ from: "Ann", subject: "Hi" }]), { title: "\u{1F4EC} 1 new email not categorized yet", message: "Ann \u2013 Hi" });
  const many = C.alertText([1, 2, 3, 4, 5].map(i => ({ from: "F" + i, subject: "" })));
  assert.equal(many.message, "F1\nF2\nF3\n+2 more");
  assert.equal(C.alertText([]), null);
});

test("remembers a limited number of emails but never drops waiting ones", () => {
  const st = C.fresh(); st.ready = true;
  st.seen.keep = { t: "", done: false, newAt: 5, first: 0, gone: false };
  for (let i = 0; i < C.MAX_SEEN + 50; i++) st.seen["o" + i] = { t: "", done: false, newAt: 0, first: i + 1, gone: false };
  const r = C.step(st, snap([row("keep")]), 9e9);
  assert.ok(Object.keys(r.state.seen).length <= C.MAX_SEEN);
  assert.ok(r.state.seen.keep);
});

test("mailboxKey: same inbox whichever email is open; other sites aren't Outlook", () => {
  const k = C.mailboxKey("https://outlook.office.com/mail/shared@x.com/inbox/id/AAQkAG%2Fx");
  assert.equal(k, "outlook/mail/shared@x.com/inbox");
  assert.equal(C.mailboxKey("https://outlook.office.com/mail/shared@x.com/inbox"), k);
  assert.equal(C.mailboxKey("https://outlook.cloud.microsoft/mail/inbox"), "outlook/mail/inbox");
  assert.equal(C.mailboxKey("https://outlook.office365.com/mail/0/inbox"), "outlook/mail/0/inbox");
  assert.equal(C.isOutlook("https://example.com/mail/inbox"), false);
  assert.equal(C.isOutlook("not a url"), false);
  assert.equal(C.mailboxOf(k), "shared@x.com");
  assert.equal(C.mailboxOf("outlook/mail/inbox"), "");
});
