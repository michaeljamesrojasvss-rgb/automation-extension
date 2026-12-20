// Run from the extension folder:  node --test stamp/test/
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../stamp-config.js");
require("../stamp-tokens.js");
const F = require("../stamp-format.js");

const settings = over => C.normalize(Object.assign({ name: "Michael Rojas" }, over));
const at = iso => new Date(iso);

test("default format matches the example from the case notes", () => {
  // 2026-12-08 14:21 Central = 20:21 UTC
  assert.equal(F.formatStamp(settings(), at("2026-12-08T20:21:00Z")), "2026-12-08 02:21 PM CST: Michael Rojas:");
});

test("converts to the chosen zone, not the computer's", () => {
  // 15:21 Eastern is still 02:21 PM Central
  assert.equal(F.formatStamp(settings(), at("2026-12-08T15:21:00-05:00")), "2026-12-08 02:21 PM CST: Michael Rojas:");
});

test("daylight saving: automatic label becomes CDT in summer, fixed label stays", () => {
  const july = at("2026-07-01T17:05:00Z");   // 12:05 PM CDT
  assert.equal(F.formatStamp(settings(), july), "2026-07-01 12:05 PM CDT: Michael Rojas:");
  assert.equal(F.formatStamp(settings({ tzLabel: { mode: "fixed", text: "CST" } }), july), "2026-07-01 12:05 PM CST: Michael Rojas:");
});

test("midnight and noon in 12-hour time", () => {
  assert.equal(F.formatParts(F.zonedParts(at("2026-12-09T06:00:00Z"), "America/Chicago"), "hh:mm A"), "12:00 AM");
  assert.equal(F.formatParts(F.zonedParts(at("2026-12-09T18:00:00Z"), "America/Chicago"), "h:mm a"), "12:00 pm");
});

test("date rolls over with the zone", () => {
  // 01:30 UTC on the 9th is still the 8th in Chicago
  assert.equal(F.formatParts(F.zonedParts(at("2026-12-09T01:30:00Z"), "America/Chicago"), "YYYY-MM-DD"), "2026-12-08");
});

test("format letters and [literal] text", () => {
  const p = F.zonedParts(at("2026-03-05T15:07:09Z"), "UTC");
  assert.equal(F.formatParts(p, "dddd, MMMM D YYYY [at] HH:mm:ss"), "Thursday, March 5 2026 at 15:07:09");
  assert.equal(F.formatParts(p, "ddd MMM DD YY M/D"), "Thu Mar 05 26 3/5");
});

test("custom template, weekday token, unknown placeholder left alone", () => {
  const s = settings({ presets: { X: { template: "[{{weekday}} {{date}}] {{name}} {{nope}}", dateFormat: "MM/DD/YYYY", timeFormat: "HH:mm" } }, active: "X" });
  assert.equal(F.formatStamp(s, at("2026-12-14T18:00:00Z")), "[Monday 12/14/2026] Michael Rojas {{nope}}");
});

test("insert text adds the chosen ending", () => {
  const d = at("2026-12-08T20:21:00Z");
  assert.equal(F.buildInsertText(settings(), d), "2026-12-08 02:21 PM CST: Michael Rojas:\n");
  assert.equal(F.buildInsertText(settings({ after: "space" }), d), "2026-12-08 02:21 PM CST: Michael Rojas: ");
});

test("defaults: only type-to-expand is on", () => {
  assert.deepEqual(C.normalize(undefined).triggers, { typed: true, shortcut: false, button: false, contextMenu: false });
  assert.equal(C.normalize(undefined).typedTrigger, ";ts");
});

test("bad stored values fall back to defaults", () => {
  const s = C.normalize({ timeZone: "Mars/Base", position: "sideways", after: 5, triggers: { button: "yes" }, presets: {}, active: "gone" });
  assert.equal(s.timeZone, "America/Chicago");
  assert.equal(s.position, "cursor");
  assert.equal(s.after, "newline");
  assert.equal(s.triggers.button, false);
  assert.equal(s.active, C.DEFAULT_PRESET_NAME);
});

test("sites are turned into Chrome match patterns", () => {
  assert.equal(C.toMatchPattern("*.force.com"), "https://*.force.com/*");
  assert.equal(C.toMatchPattern("https://x.my.site.com"), "https://x.my.site.com/*");
  assert.equal(C.toMatchPattern("https://*.salesforce.com/*"), "https://*.salesforce.com/*");
  assert.equal(C.toMatchPattern("  "), "");
});

test("usedTokens finds placeholders", () => {
  assert.deepEqual(F.usedTokens("{{date}} {{ Name }}:"), ["date", "name"]);
});
