const test = require("node:test");
const assert = require("node:assert/strict");
const E = require("../edge-config.js");
const manifest = require("../../manifest.json");

test("on by default, on the right, work sites only", () => {
  assert.deepEqual(E.normalize(undefined), { on: true, side: "right", allSites: false });
});
test("keeps valid values and repairs the rest", () => {
  assert.deepEqual(E.normalize({ on: false, side: "left", allSites: true }), { on: false, side: "left", allSites: true });
  assert.deepEqual(E.normalize({ on: "no", side: "top", allSites: 1 }), E.DEFAULTS);
});
test("the all-websites permission can be asked for", () => {
  assert.ok(manifest.optional_host_permissions.includes(E.ALL_SITES));
});
