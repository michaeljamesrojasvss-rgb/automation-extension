// Run from the extension folder:  node --test test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../speed-config.js");

test("speed settings: missing or bad values get the usual ones, numbers stay in their limits", () => {
  assert.deepEqual(S.normalize(undefined), S.DEFAULTS);
  assert.deepEqual(S.normalize({ outlookRefreshMs: "abc", outlookSafetyMs: "" }), S.DEFAULTS);
  assert.equal(S.normalize({ outlookRefreshMs: 300 }).outlookRefreshMs, 300);
  assert.equal(S.normalize({ outlookRefreshMs: "0" }).outlookRefreshMs, 0, "0 = every frame, the old way");
  assert.equal(S.normalize({ outlookRefreshMs: 99999 }).outlookRefreshMs, S.FIELDS.outlookRefreshMs[2]);
  assert.equal(S.normalize({ outlookSafetyMs: 10 }).outlookSafetyMs, S.FIELDS.outlookSafetyMs[1]);
  assert.equal(S.normalize({ outlookRefreshMs: 12.6 }).outlookRefreshMs, 13);
});

test("new-mail alert speeds: usual values and limits", () => {
  assert.equal(S.DEFAULTS.inboxRefreshMs, S.FIELDS.inboxRefreshMs[0]);
  assert.equal(S.normalize({ inboxRefreshMs: 0 }).inboxRefreshMs, 0);
  assert.equal(S.normalize({ inboxSafetyMs: 1 }).inboxSafetyMs, S.FIELDS.inboxSafetyMs[1]);
  assert.equal(S.normalize({ inboxRefreshMs: 1e9 }).inboxRefreshMs, S.FIELDS.inboxRefreshMs[2]);
});
