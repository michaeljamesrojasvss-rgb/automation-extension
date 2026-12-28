// Page variables.   Run from the extension folder:  node --test vars/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../vars-core.js");

const pick = (o = {}) => Object.assign({ name: "WO number", url: "https://www.servicechannel.com/sc/wo/workorders/12345?x=1#top", title: "WO 12345",
  chain: ["html > body > div:nth-of-type(2) > span"], label: "WO #", labelHow: "prev", strong: false, tag: "span", value: "  12345 \n" }, o);
// as if a read of the working tab just confirmed every variable whose live flag is set
const confirmLive = (s, at = Date.now()) => { s.confirm = { at, ids: Object.fromEntries(s.vars.filter(v => v.live && v.value).map(v => [v.id, v.value])) }; return s; };
const storeWith = (...picks) => { const s = P.normalize(); picks.forEach(p => P.put(s, pick(p))); return confirmLive(s); };

test("names: {{X}} in any spacing, once each, in order; bad names are ignored", () => {
  assert.deepEqual(P.names("This is {{X}} and {{ wo  number }}, again {{x}}; not {{}} or {{a{b}}"), ["X", "wo number"]);
  assert.equal(P.hasVars("plain text"), false);
  assert.equal(P.cleanName("{{ WO # }}"), "WO #");
  assert.equal(P.cleanName("bad/name"), "");
  assert.equal(P.cleanName("x".repeat(41)), "");
  assert.ok(P.same("WO Number", "wo number"));
});

test("put saves a picked element; the same name replaces it and keeps its id", () => {
  const s = P.normalize();
  const a = P.put(s, pick(), new Date("2026-12-27T10:00:00Z"));
  assert.ok(a.ok && !a.replaced);
  assert.deepEqual([a.var.host, a.var.path, a.var.value, a.var.live], ["www.servicechannel.com", "/sc/wo/workorders/12345", "12345", true]);
  const b = P.put(s, pick({ name: "wo NUMBER", value: "999" }));
  assert.ok(b.replaced);
  assert.equal(s.vars.length, 1);
  assert.equal(s.vars[0].id, a.var.id);
  assert.equal(s.vars[0].value, "999");
  assert.equal(P.put(s, pick({ name: "a/b" })).ok, false);
  assert.equal(P.put(s, pick({ url: "chrome://settings" })).ok, false);
  assert.equal(P.put(s, pick({ chain: [] })).ok, false);
});

test("normalize drops broken and duplicate entries and keeps what matters", () => {
  const s = P.normalize({ vars: [{ name: "A", chain: ["x"], value: "1" }, { name: "a", value: "2" }, null, { name: "" }, { name: "B/C" }] });
  assert.equal(s.vars.length, 1);
  assert.equal(s.vars[0].value, "1");
  assert.deepEqual(P.normalize(undefined), { vars: [], clock: P.CLOCK_DEFAULTS, read: P.READ_DEFAULTS });
});

test("fill: live values, last-seen values, and names with no value left as written", () => {
  const s = storeWith({ name: "X", value: "Open" }, { name: "Store", value: "Dollar Tree #42" }, { name: "Empty", value: "" });
  s.vars[1].live = false; confirmLive(s);                  // not on the page you're on now
  // the safe default: a value that isn't confirmed is never filled in
  let r = P.fill("Status {{x}} at {{ Store }}; {{Empty}} and {{Nope}}", s);
  assert.equal(r.text, "Status Open at {{ Store }}; {{Empty}} and {{Nope}}");
  assert.deepEqual([r.old, r.unconfirmed, r.missing], [[], ["Store"], ["Empty", "Nope"]]);
  // with "show and copy the last value seen" on
  s.read = P.normRead({ showOld: true });
  r = P.fill("Status {{x}} at {{ Store }}; {{Empty}} and {{Nope}}", s);
  assert.equal(r.text, "Status Open at Dollar Tree #42; {{Empty}} and {{Nope}}");
  assert.deepEqual(r.old, ["Store"]);
  assert.deepEqual(r.missing, ["Empty", "Nope"]);
  assert.deepEqual(P.fill("no vars here", s), { text: "no vars here", old: [], missing: [], unconfirmed: [] });
});

test("segments cut a title into text and variables, with their state", () => {
  const s = storeWith({ name: "X", value: "42" });
  const seg = P.segments("This is {{X}}, {{Y}}.", s);
  assert.deepEqual(seg.map(x => x.text ?? `[${x.name}:${x.state}]`), ["This is ", "[X:live]", ", ", "[Y:missing]", "."]);
  assert.equal(seg[1].var.value, "42");
});

test("rename: unique names only; renameInText / renameInTree update {{old}} anywhere", () => {
  const s = storeWith({ name: "X" }, { name: "Y" });
  assert.equal(P.rename(s, s.vars[0].id, "y").ok, false);
  assert.equal(P.rename(s, s.vars[0].id, "bad/").ok, false);
  const r = P.rename(s, s.vars[0].id, "WO number");
  assert.deepEqual([r.ok, r.old, r.name], [true, "X", "WO number"]);
  assert.deepEqual(P.renameInText("a {{ x }} b {{X}} c {{Y}}", "X", "WO number"), { text: "a {{WO number}} b {{WO number}} c {{Y}}", count: 2 });
  const tasks = [{ title: "Call {{x}}", children: [{ title: "no", children: [{ title: "deep {{X}}", children: [] }] }] }];
  assert.equal(P.renameInTree(tasks, "X", "Z"), 2);
  assert.equal(tasks[0].children[0].children[0].title, "deep {{Z}}");
  const templates = [{ id: "t", name: "T", steps: [{ title: "Step {{x}}", children: [{ title: "{{x}}" }] }] }];
  assert.equal(P.renameInTree(templates, "X", "Z"), 2);
  assert.equal(templates[0].steps[0].children[0].title, "{{Z}}");
});

test("remove and restore", () => {
  const s = storeWith({ name: "A" }, { name: "B" }, { name: "C" });
  const gone = P.remove(s, s.vars[1].id);
  assert.deepEqual(s.vars.map(v => v.name), ["A", "C"]);
  assert.ok(P.restore(s, gone));
  assert.deepEqual(s.vars.map(v => v.name), ["A", "B", "C"]);
  assert.equal(P.remove(s, "nope"), null);
});

test("the kind of page ignores ids and numbers in the path", () => {
  assert.equal(P.shape("/sc/wo/workorders/12345"), P.shape("/sc/wo/workorders/67890"));
  assert.equal(P.shape("/lightning/r/Case/500Dn00000AbCdE/view"), P.shape("/lightning/r/Case/500Dn00000XyZzZ/view"));
  assert.notEqual(P.shape("/sc/wo/list"), P.shape("/sc/wo/workorders/1"));
  const v = storeWith({}).vars[0];
  assert.equal(P.specFor(v, "https://www.servicechannel.com/sc/wo/workorders/777").loose, true);
  assert.equal(P.specFor(v, "https://www.servicechannel.com/sc/dashboard").loose, false);
});

test("tabs are read best first: the tab you're on, the same kind of page, the same site; never other sites", () => {
  const v = storeWith({}).vars[0];
  const tabs = [
    { id: 1, url: "https://other.com/sc/wo/workorders/1", active: true, windowId: 1, lastAccessed: 99 },
    { id: 2, url: "https://www.servicechannel.com/sc/dashboard", active: false, windowId: 1, lastAccessed: 50 },
    { id: 3, url: "https://www.servicechannel.com/sc/wo/workorders/888", active: false, windowId: 1, lastAccessed: 10 },
    { id: 4, url: "https://www.servicechannel.com/sc/search", active: true, windowId: 2, lastAccessed: 5 },
    { id: 5, url: "https://www.servicechannel.com/sc/wo/workorders/999", active: false, windowId: 2, lastAccessed: 20 },
    { id: 6, url: "chrome://newtab", active: false, windowId: 1 }
  ];
  const any = P.normRead({ source: "any" });
  assert.deepEqual(P.tabsFor(v, tabs, 2, any).map(t => t.id), [4, 5, 3, 2]);
  assert.deepEqual(P.tabsFor(v, tabs, 1, any).map(t => t.id), [5, 3, 2, 4]);
});

test("applyReads: found values go live, the rest keep their last value; blocked is noted", () => {
  const s = storeWith({ name: "A", value: "1" }, { name: "B", value: "2" }, { name: "C", value: "" });
  const [a, b, c] = s.vars;
  const t0 = new Date("2026-12-27T10:00:00Z");
  a.seenAt = b.seenAt = t0.toISOString();
  assert.equal(P.applyReads(s, { [a.id]: { value: " 1 ", url: "u", title: "T" } }, new Set([c.id]), new Date(t0.getTime() + 1000)), true);
  assert.deepEqual([a.value, a.live, b.value, b.live, c.blocked], ["1", true, "2", false, true]);
  confirmLive(s, t0.getTime() + 1000);
  assert.deepEqual([P.state(a, s, t0.getTime() + 2000), P.state(b, s, t0.getTime() + 2000), P.state(c, s), P.state(null)], ["live", "old", "none", "missing"]);
  // reading the same value again a moment later needs no save
  assert.equal(P.applyReads(s, { [a.id]: { value: "1", url: "u", title: "T" } }, new Set([c.id]), new Date(t0.getTime() + 5000)), false);
  // a new value does
  assert.equal(P.applyReads(s, { [a.id]: { value: "7", url: "u", title: "T" } }, new Set([c.id]), new Date(t0.getTime() + 6000)), true);
  assert.equal(a.value, "7");
});

test("values are one tidy line, not too long; tooltips say where the value is from", () => {
  assert.equal(P.cleanValue("  a\n\n b\u00a0c "), "a b c");
  assert.equal(P.cleanValue("x".repeat(900)).length, 500);
  const s = storeWith({ name: "X", value: "42" });
  assert.match(P.describe(s.vars[0], new Date(), "live"), /= 42\nJust read from the page you're on/);
  assert.match(P.describe(s.vars[0]), /Last seen .* Not confirmed on the page you're on/);
  s.vars[0].blocked = true;
  assert.match(P.describe(s.vars[0]), /doesn't let me read www\.servicechannel\.com/);
  assert.match(P.describe(null), /right-click/);
  assert.equal(P.sitePattern("https://a.b.com/x?y"), "https://a.b.com/*");
  assert.equal(P.sitePattern("chrome://x"), "");
});

// ---------------- built-in date and time ----------------
const at = new Date("2026-12-27T14:07:05Z");          // 9:07 AM in New York (EST), 10:07 PM in Manila
const clockStore = (clock) => Object.assign(P.normalize(), clock ? { clock: P.normClock(clock) } : {});

test("{{DATE}}, {{TIME}}, {{NOW}}: the usual formats, US Eastern by default", () => {
  const s = clockStore();
  assert.equal(P.fill("{{DATE}} | {{TIME}} | {{NOW}} | {{today}}", s, at).text, "12/27/2026 | 09:07 AM | 2026-12-27 09:07 AM EST | 12/27/2026");
});

test("a format after a colon; z is the zone's short name, EST in winter and EDT in summer", () => {
  const s = clockStore();
  assert.equal(P.fill("{{NOW:YYYY-MM-DD hh:mm A}}", s, at).text, "2026-12-27 09:07 AM");
  assert.equal(P.fill("{{DATE:dddd, MMMM D [at] h:mm a z}}", s, at).text, "Sunday, December 27 at 9:07 am EST");
  assert.equal(P.fill("{{NOW}}", s, new Date("2026-07-04T14:07:00Z")).text, "2026-07-04 10:07 AM EDT");
  assert.equal(P.fill("{{TIME:HH:mm:ss}}", s, at).text, "09:07:05");
});

test("a time zone after @ (short names or full names), and the default zone from the settings", () => {
  const s = clockStore();
  assert.equal(P.fill("{{NOW @PH}}", s, at).text, "2026-12-27 10:07 PM PHT");
  assert.equal(P.fill("{{TIME:hh:mm A z @ct}}", s, at).text, "08:07 AM CST");
  assert.equal(P.fill("{{TIME:HH:mm z @Europe/London}}", s, at).text, "14:07 GMT");
  assert.equal(P.fill("{{NOW}}", clockStore({ zone: "Asia/Manila" }), at).text, "2026-12-27 10:07 PM PHT");
  assert.equal(P.fill("{{DATE}}", clockStore({ zone: "UTC", date: "YYYY/MM/DD" }), at).text, "2026/12/27");
  assert.equal(P.zoneOf("EDT"), "America/New_York");
  assert.equal(P.zoneOf("Mars"), "");
  assert.equal(P.normClock({ zone: "nowhere", date: "" }).zone, "America/New_York");
});

test("days from today; bad zones are left as written and reported", () => {
  const s = clockStore();
  assert.equal(P.fill("{{DATE+1}} {{DATE-1:YYYY-MM-DD}} {{NOW + 7 : MM/DD}}", s, at).text, "12/28/2026 2026-12-26 01/03");
  const r = P.fill("Due {{NOW @Mars}}", s, at);
  assert.equal(r.text, "Due {{NOW @Mars}}");
  assert.deepEqual(r.missing, ["NOW @Mars"]);
  const seg = P.segments("Due {{NOW @Mars}} / {{DATE}}", s, at);
  assert.deepEqual(seg.filter(x => x.state).map(x => x.state), ["bad", "clock"]);
  assert.match(P.describeClock(seg[1], s.clock), /Unknown time zone "Mars"/);
  assert.match(P.describeClock(seg[3], s.clock), /= 12\/27\/2026\nBuilt in: the date now, US Eastern/);
});

test("built-in names are reserved: no page variable can take them, but names that only start with them can", () => {
  const s = P.normalize();
  assert.equal(P.put(s, pick({ name: "Date" })).ok, false);
  assert.match(P.put(s, pick({ name: "now" })).error, /\{\{NOW\}\} is built in/);
  assert.equal(P.put(s, pick({ name: "Date of visit" })).ok, true);
  assert.equal(P.rename(s, s.vars[0].id, "TIME").ok, false);
  assert.ok(P.isReserved("DATE:YYYY") && P.isReserved("now @ET") && P.isReserved("DATE+1") && !P.isReserved("Date of visit") && !P.isReserved("Nowhere"));
  // page-variable lookups ignore built-ins; drawing sees both
  assert.deepEqual(P.names("{{DATE}} {{WO}} {{NOW @ET}}"), ["WO"]);
  assert.equal(P.hasVars("{{DATE}}"), false);
  assert.equal(P.hasTokens("{{DATE}}"), true);
  assert.equal(P.usesClock("{{WO}}"), false);
  // a page variable saved as "date" before this version is dropped (the built-in wins)
  assert.equal(P.normalize({ vars: [{ name: "date", chain: ["x"] }] }).vars.length, 0);
});

// ---------------- part of a value ----------------
const SD = "Service Date: 12/22/2026 9:15 AM EST";

test("part of a value: between, words, characters, trim, pattern, and chains", () => {
  const t = sp => P.applyPart(SD, sp).text;
  assert.equal(t("words 4-5"), "9:15 AM");
  assert.equal(t("words -3 to -2"), "9:15 AM");
  assert.equal(t('between "2026" and "EST"'), "9:15 AM");
  assert.equal(t('between 2026 and est'), "9:15 AM");                 // no quotes, any case
  assert.equal(t('after "2026"'), "9:15 AM EST");
  assert.equal(t('before "/"'), "Service Date: 12");
  assert.equal(t("chars 1-7"), "Service");
  assert.equal(t("chars -3 to -1"), "EST");
  assert.equal(t("trim 25,4"), "9:15 AM");
  assert.equal(t("/(\\d+:\\d+ [AP]M)/"), "9:15 AM");
  assert.equal(t('between "Date:" and "EST" | words 2-3'), "9:15 AM");
  assert.equal(t(""), SD);
  assert.deepEqual(P.applyPart(SD, 'between "x" and "y"'), { text: "", nomatch: true });
  assert.deepEqual(P.applyPart(SD, "words 9"), { text: "", nomatch: true });
  assert.match(P.applyPart(SD, "/(/").error, /isn't valid/);
  assert.match(P.applyPart(SD, "nonsense").error, /Couldn't read/);
  assert.equal(P.numberedWords(SD), "1 Service · 2 Date: · 3 12/22/2026 · 4 9:15 · 5 AM · 6 EST");
});

test("the part editor's fields and the spec go both ways", () => {
  for (const sp of ["words 4-5", "words -3 to -2", 'between "2026" and "EST" | trim 0,1', 'after "Date:"', "/a(b)/", "chars 2-4", "trim 1,2"])
    assert.equal(P.partSpec(P.partFields(sp)), sp);
  assert.equal(P.partFields("x | y").mode, "custom");
  assert.equal(P.partSpec({ mode: "words", from: "4", to: "", trimStart: "", trimEnd: "" }), "words 4");
  assert.equal(P.partSpec({ mode: "all", trimStart: "0", trimEnd: "0" }), "");
});

test("a saved part and an inline part: the task shows and copies only that part", () => {
  const s = storeWith({ name: "Service", value: SD, part: "words 4-5" }, { name: "Raw", value: SD });
  assert.equal(s.vars[0].part, "words 4-5");
  assert.equal(P.fill("At {{Service}}", s).text, "At 9:15 AM");
  assert.equal(P.fill('At {{Raw:between "2026" and "EST"}} on {{Raw:words 3}}', s).text, "At 9:15 AM on 12/22/2026");
  assert.equal(P.fill("{{Service:words 1}}", s).text, "Service");      // inline replaces the saved part
  const r = P.fill("{{Raw:words 99}} {{Raw:oops}}", s);
  assert.equal(r.text, "{{Raw:words 99}} {{Raw:oops}}");
  assert.deepEqual(r.missing, ["Raw:words 99", "Raw:oops"]);
  const seg = P.segments("{{Raw:words 99}} {{Raw:oops}} {{Service}}", s).filter(x => x.state);
  assert.deepEqual(seg.map(x => x.state), ["nomatch", "bad", "live"]);
  assert.match(P.describeSeg(seg[0]), /isn't in the value now/);
  assert.match(P.describeSeg(seg[2]), /= 9:15 AM[\s\S]*Part: words 4-5/);
  // names and renames see through the part
  assert.deepEqual(P.names("{{Raw:words 3}} {{Service}}"), ["Raw", "Service"]);
  assert.equal(P.renameInText("{{raw:words 3}} {{Raw}}", "Raw", "Visit").text, "{{Visit:words 3}} {{Visit}}");
});

// ---------------- never show an old value as current ----------------
test("the tab you're working in: the front web tab of the window used last, else the web tab used last", () => {
  const tabs = [
    { id: 1, url: "https://a.com/x", active: true, windowId: 1, lastAccessed: 10 },
    { id: 2, url: "https://b.com/y", active: true, windowId: 2, lastAccessed: 30 },
    { id: 3, url: "chrome-extension://me/tasks/tasks.html?view=tab", active: true, windowId: 3, lastAccessed: 40 },
    { id: 4, url: "https://a.com/z", active: false, windowId: 1, lastAccessed: 20 }
  ];
  assert.equal(P.workingTab(tabs, 1).id, 1);
  assert.equal(P.workingTab(tabs, 2).id, 2);
  assert.equal(P.workingTab(tabs, 3).id, 2, "Tasks in its own tab: the web page you used last");
  assert.equal(P.workingTab([], 1), null);
});

test("by default only the working tab is read; when it's on another site nothing is read at all", () => {
  const v = storeWith({}).vars[0];
  const tabs = [
    { id: 1, url: "https://mail.example.com/", active: true, windowId: 1, lastAccessed: 99 },
    { id: 2, url: "https://www.servicechannel.com/sc/wo/workorders/888", active: false, windowId: 1, lastAccessed: 10 }
  ];
  assert.deepEqual(P.tabsFor(v, tabs, 1).map(t => t.id), []);
  tabs[1].active = true; tabs[0].active = false;
  assert.deepEqual(P.tabsFor(v, tabs, 1).map(t => t.id), [2]);
});

test("current means confirmed by a read of the working tab, recently, with that very value", () => {
  const s = storeWith({ name: "X", value: "42" });
  const v = s.vars[0], t = s.confirm.at;
  assert.equal(P.state(v, s, t + 1000), "live");
  assert.equal(P.state(v, s, t + s.read.liveForSec * 1000 + 1), "old", "too old");
  v.value = "43";                                   // a newer value arrived from somewhere else
  assert.equal(P.state(v, s, t + 1000), "old", "a value is current only if the read confirmed that exact value");
  v.value = "42"; s.confirm = { at: 0, ids: {} };   // the page changed: nothing confirmed
  assert.equal(P.state(v, s), "old");
  assert.equal(P.state(v), "old", "with nothing confirmed, nothing is current");
  assert.deepEqual(P.segments("{{X}}", s).map(x => x.state), ["unconfirmed"]);
  s.read = P.normRead({ showOld: true });
  assert.deepEqual(P.segments("{{X}}", s).map(x => [x.state, x.value]), [["old", "42"]]);
  assert.match(P.describeSeg(P.segments("{{X}}", Object.assign(s, { read: P.normRead() }))[0]), /isn't confirmed on the page you're on/);
});

test("reading settings: defaults, limits, and nothing silly", () => {
  assert.deepEqual(P.normRead(), P.READ_DEFAULTS);
  const r = P.normRead({ source: "nope", liveForSec: 0, pollSec: 9999, settleMs: "x", visibleOnly: false, showOld: "yes" });
  assert.deepEqual([r.source, r.liveForSec, r.pollSec, r.settleMs, r.visibleOnly, r.showOld],
    ["working", P.READ_LIMITS.liveForSec[0], P.READ_LIMITS.pollSec[1], P.READ_DEFAULTS.settleMs, false, false]);
  assert.equal(P.specFor(storeWith({}).vars[0], "https://www.servicechannel.com/x", { visibleOnly: false }).visibleOnly, false);
});
