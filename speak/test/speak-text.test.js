// Run from the extension folder:  node --test speak/test/
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../speak-text.js");

test("clean makes one line of text", () => {
  assert.equal(S.clean("  hello\n\tworld  "), "hello world");
  assert.equal(S.clean(null), "");
  assert.equal(S.clean(undefined), "");
});

test("short text is one piece", () => {
  assert.deepEqual(S.chunks("Worcestershire"), ["Worcestershire"]);
  assert.deepEqual(S.chunks("   "), []);
});

test("long text splits at sentence ends and keeps every word", () => {
  const text = "First sentence here. Second one is a question? Third one shouts! Fourth ends without a stop";
  const parts = S.chunks(text, 40);
  assert.ok(parts.length > 1);
  parts.forEach(p => assert.ok(p.length <= 40, p));
  assert.equal(parts.join(" "), text);
  assert.equal(parts[0], "First sentence here.");
});

test("a sentence longer than the limit splits at a comma, then a space", () => {
  const text = "one two three four five, six seven eight nine ten eleven twelve thirteen";
  const parts = S.chunks(text, 30);
  parts.forEach(p => assert.ok(p.length <= 30, p));
  assert.equal(parts[0], "one two three four five,");
  assert.equal(parts.join(" "), text);
});

test("a word with no spaces is cut only when it must be", () => {
  const parts = S.chunks("x".repeat(25), 10);
  assert.deepEqual(parts, ["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
});

test("default pieces stay under the limit for a long paragraph", () => {
  const text = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} has a few words in it.`).join(" ");
  const parts = S.chunks(text);
  parts.forEach(p => assert.ok(p.length <= S.MAX_CHUNK));
  assert.equal(parts.join(" "), text);
});

test("first click reads at normal speed", () => {
  assert.deepEqual(S.decide(null, " quinoa "), { action: "speak", text: "quinoa", rate: S.NORMAL_RATE });
});

test("clicking the same text while it is speaking stops it", () => {
  assert.deepEqual(S.decide({ text: "quinoa", speaking: true }, "quinoa"), { action: "stop" });
});

test("a different text while speaking starts the new one", () => {
  assert.equal(S.decide({ text: "quinoa", speaking: true }, "gnocchi").action, "speak");
});

test("the same text again soon after it finished reads slower", () => {
  const now = 1_000_000;
  const last = { text: "quinoa", speaking: false, endedAt: now - 5000 };
  assert.deepEqual(S.decide(last, "quinoa", now), { action: "speak", text: "quinoa", rate: S.SLOW_RATE });
});

test("the same text much later reads at normal speed again", () => {
  const now = 1_000_000;
  const last = { text: "quinoa", speaking: false, endedAt: now - S.REPEAT_WINDOW_MS - 1 };
  assert.equal(S.decide(last, "quinoa", now).rate, S.NORMAL_RATE);
});

test("after a stop (no end time) the next read is normal speed", () => {
  assert.equal(S.decide({ text: "quinoa", speaking: false, endedAt: 0 }, "quinoa", 1_000_000).rate, S.NORMAL_RATE);
});

test("empty selection does nothing", () => {
  assert.equal(S.decide(null, "  ").action, "none");
});
