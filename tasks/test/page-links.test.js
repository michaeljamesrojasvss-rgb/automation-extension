// Editable page links: exact / "under" / "*" pattern matching, settings for ?query and #part, which task wins.
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../tasks-store.js");

const doc3 = () => { const d = T.newDoc(); ["c", "b", "a"].forEach(id => T.addTask(d, id, new Date("2026-12-27T10:00:00Z"), id)); return d; };
const L = (id, match, extra = {}) => Object.assign({ app: "url", id, label: "" }, match ? { match } : {}, extra);
const yes = (link, url, opts) => assert.ok(T.linkMatches(link, url, opts), `${link.match || "exact"} ${link.id} should match ${url}`);
const no = (link, url, opts) => assert.ok(!T.linkMatches(link, url, opts), `${link.match || "exact"} ${link.id} should not match ${url}`);

test("an old link (no match mode) still works exactly as before", () => {
  const l = L("https://a.com/Case/500A/view");
  yes(l, "https://a.com/Case/500A/view?ws=1");
  yes(l, "https://a.com/Case/500A/view/#x");
  no(l, "https://a.com/Case/500A/view/more");
  no(L("https://a.com/wo?id=1"), "https://a.com/wo?id=2");
  assert.equal(T.matchOf(l), "exact");
});

test("under: the address and everything below it, on path boundaries", () => {
  const l = L("https://abc.com/aaa", "under");
  yes(l, "https://abc.com/aaa");
  yes(l, "https://abc.com/aaa/");
  yes(l, "https://abc.com/aaa/bbb");
  yes(l, "https://abc.com/aaa/bbb/ccc?x=1#h");
  no(l, "https://abc.com/aaaz");
  no(l, "https://abc.com/aa");
  no(l, "https://abc.com/");
  no(l, "https://other.com/aaa/bbb");
  no(l, "http://abc.com/aaa/bbb");                          // another scheme is another site
  yes(L("https://abc.com", "under"), "https://abc.com/anything/at/all");
});

test("under with a ?query: the page needs those key=values (unless ?query is ignored)", () => {
  const l = L("https://a.com/list?view=mine", "under");
  yes(l, "https://a.com/list/2?view=mine&page=3");
  no(l, "https://a.com/list/2?view=all");
  no(l, "https://a.com/list/2");
  yes(l, "https://a.com/list/2", { ignoreQuery: true });
});

test("pattern: * is any text; scheme optional; a trailing /* matches the base too", () => {
  const l = L("abc.com/aaa/*", "pattern");
  yes(l, "https://abc.com/aaa");
  yes(l, "https://abc.com/aaa/bbb");
  yes(l, "http://abc.com/aaa/bbb/ccc?q=1");
  no(l, "https://abc.com/aaaz");
  no(l, "https://abc.com/bbb/aaa/x");
  const glued = L("abc.com/aaa*", "pattern");               // asked for on purpose: no boundary
  yes(glued, "https://abc.com/aaaz");
  yes(glued, "https://abc.com/aaa/x");
  const sub = L("*.abc.com/report/*/view", "pattern");
  yes(sub, "https://eu.abc.com/report/77/view");
  no(sub, "https://abc.com/report/77/view");
  no(sub, "https://eu.abc.com/report/77/edit");
  const https = L("https://abc.com/x*", "pattern");
  no(https, "http://abc.com/x1");
  yes(https, "https://abc.com/x1");
  yes(L("ABC.com/Case/*", "pattern"), "https://abc.com/Case/1");   // the site name ignores case
  no(L("abc.com/Case/*", "pattern"), "https://abc.com/case/1");    // the path doesn't
  assert.equal(T.compilePattern("chrome://*"), null);
});

test("pattern with ?query or #part: compared only when the pattern has one and the setting allows", () => {
  const q = L("a.com/wo?id=*", "pattern");
  yes(q, "https://a.com/wo?id=7");
  no(q, "https://a.com/wo");
  yes(L("a.com/wo*", "pattern"), "https://a.com/wo?id=7");        // no ? in the pattern: the query doesn't count
  const h = L("a.com/app#/case/*", "pattern");
  yes(h, "https://a.com/app#/other");                               // #part ignored by default
  no(h, "https://a.com/app#/other", { ignoreHash: false });
  yes(h, "https://a.com/app#/case/9", { ignoreHash: false });
});

test("#part on exact / under links counts only when Settings says to", () => {
  const l = L("https://a.com/app", "under", { hash: "#/case/1" });
  yes(l, "https://a.com/app/x#/case/2");
  no(l, "https://a.com/app/x#/case/2", { ignoreHash: false });
  yes(l, "https://a.com/app/x#/case/1", { ignoreHash: false });
});

test("ignoreQuery makes an exact link match any ?query", () => {
  const l = L("https://a.com/wo?id=1");
  no(l, "https://a.com/wo?id=2");
  yes(l, "https://a.com/wo?id=2", { ignoreQuery: true });
});

test("makeLink cleans addresses, adds https://, keeps patterns as typed", () => {
  assert.deepEqual(T.makeLink("abc.com/aaa/", "", "under"), L("https://abc.com/aaa", "under"));
  assert.deepEqual(T.makeLink("https://a.com/x#h", "X"), L("https://a.com/x", "", {}) && { app: "url", id: "https://a.com/x", label: "X" });
  assert.deepEqual(T.makeLink("https://a.com/x#h", "X", "exact", true), { app: "url", id: "https://a.com/x", label: "X", hash: "#h" });
  assert.deepEqual(T.makeLink(" abc.com/aaa/* ", "", "pattern"), L("abc.com/aaa/*", "pattern"));
  assert.deepEqual(T.makeLink("abc.com/aaa", "", "pattern"), L("https://abc.com/aaa"));   // no * -> plain address
  assert.equal(T.makeLink("chrome://x"), null);
  assert.equal(T.makeLink("", "", "under"), null);
  assert.equal(T.makeLink("https://*", "", "pattern") !== null, true);
});

test("openUrlOf: the address to open, for a pattern the part before the first *", () => {
  assert.equal(T.openUrlOf(L("https://a.com/x")), "https://a.com/x");
  assert.equal(T.openUrlOf(L("https://a.com/x", "exact", { hash: "#h" })), "https://a.com/x#h");
  assert.equal(T.openUrlOf(L("abc.com/aaa/*", "pattern")), "https://abc.com/aaa");
  assert.equal(T.openUrlOf(L("abc.com/aaa/b*", "pattern")), "https://abc.com/aaa");
  assert.equal(T.openUrlOf(L("https://abc.com/r/*/view", "pattern")), "https://abc.com/r");
  assert.equal(T.openUrlOf(L("*.abc.com/x", "pattern")), "");
});

test("findByUrl: the closest link wins (exact, then the longest under / pattern), open before done", () => {
  const d = doc3();
  T.setPageLink(d, "a", "abc.com/aaa", "", "under");
  T.setPageLink(d, "b", "abc.com/aaa/bbb", "", "under");
  assert.equal(T.findByUrl(d, "https://abc.com/aaa/bbb/1").id, "b");
  assert.equal(T.findByUrl(d, "https://abc.com/aaa/ccc").id, "a");
  assert.equal(T.findByUrl(d, "https://abc.com/aaaz"), null);
  T.setPageLink(d, "c", "https://abc.com/aaa/bbb/1");
  assert.equal(T.findByUrl(d, "https://abc.com/aaa/bbb/1").id, "c");
  assert.equal(T.findByUrl(d, "https://abc.com/aaa/bbb/2").id, "b");
  T.setDone(d, "b", true);
  assert.equal(T.findByUrl(d, "https://abc.com/aaa/bbb/2").id, "a");      // b is done: the open broader one shows
});

test("findByUrl prefers an open task over a done one with the same link kind", () => {
  const d = doc3();
  T.setPageLink(d, "a", "abc.com/x/*", "", "pattern");
  T.setPageLink(d, "b", "https://abc.com/x", "", "under");
  assert.equal(T.findByUrl(d, "https://abc.com/x/1").id, "b");            // "under" before a pattern of the same length
  T.setDone(d, "b", true);
  assert.equal(T.findByUrl(d, "https://abc.com/x/1").id, "a");
});

test("setPageLink: editing keeps others unless they have the very same link; bad addresses are refused", () => {
  const d = doc3();
  T.setPageLink(d, "a", "https://abc.com/aaa/bbb");
  T.setPageLink(d, "b", "abc.com/aaa", "", "under");
  assert.equal(T.urlOf(T.find(d, "a").node), "https://abc.com/aaa/bbb");  // a different link: both stay
  T.setPageLink(d, "c", "https://abc.com/aaa/", "", "under");
  assert.equal(T.find(d, "b").node.link, null);                           // the same link: moved to c
  assert.equal(T.find(d, "c").node.link.match, "under");
  assert.equal(T.setPageLink(d, "a", "chrome://x", "", "under"), false);
  assert.equal(T.urlOf(T.find(d, "a").node), "https://abc.com/aaa/bbb");  // refused: unchanged
  T.setPageLink(d, "a", "", "");
  assert.equal(T.find(d, "a").node.link, null);
  const n = T.addPageTask(d, "https://abc.com/new/1", "New", undefined, "n", "under");
  assert.deepEqual(n.link, L("https://abc.com/new/1", "under", { label: "New" }));
});

test("defaultMatch only allows exact or under", () => {
  assert.equal(T.defaultMatch("under"), "under");
  assert.equal(T.defaultMatch("pattern"), "exact");
  assert.equal(T.defaultMatch(undefined), "exact");
});
