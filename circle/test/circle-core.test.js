// Run from the extension folder:  node --test circle/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../circle-core.js");

test("normRect works whichever way you drag", () => {
  assert.deepEqual(C.normRect({ x: 50, y: 80 }, { x: 10, y: 20 }), { x: 10, y: 20, w: 40, h: 60 });
  assert.ok(C.isBox({ x: 0, y: 0, w: 20, h: 20 }));
  assert.ok(!C.isBox({ x: 0, y: 0, w: 3, h: 40 }));
});

test("page screenshot crop follows the screenshot's own scale (zoom, high-DPI screens)", () => {
  // 1000x500 CSS view captured at 2x
  assert.deepEqual(C.cropPlan({ x: 100, y: 50, w: 200, h: 100 }, { w: 1000, h: 500 }, 2000, 1000), { x: 200, y: 100, w: 400, h: 200 });
  // a box dragged past the edge is clamped to the picture
  assert.deepEqual(C.cropPlan({ x: 900, y: 400, w: 300, h: 300 }, { w: 1000, h: 500 }, 1000, 500), { x: 900, y: 400, w: 100, h: 100 });
});

test("crop of a letterboxed picture (a captured window shown fitted) skips the bars", () => {
  // 2000x1000 picture shown in a 1000x1000 view: 1000x500 at y=250
  const f = C.fitContain(2000, 1000, 1000, 1000);
  assert.deepEqual([f.x, f.y, f.w, f.h], [0, 250, 1000, 500]);
  assert.deepEqual(C.cropPlan({ x: 0, y: 200, w: 500, h: 200 }, { w: 1000, h: 1000 }, 2000, 1000, false), { x: 0, y: 0, w: 1000, h: 300 });
});

test("fitSize only shrinks", () => {
  assert.deepEqual(C.fitSize(4000, 1000, 2000), { w: 2000, h: 500 });
  assert.deepEqual(C.fitSize(300, 200, 2000), { w: 300, h: 200 });
});

test("buildPrompt adds the text under the box, or a default question", () => {
  assert.match(C.buildPrompt("", "", true), /What is this\?/);
  assert.equal(C.buildPrompt("", "", false), "Explain this.");
  const p = C.buildPrompt("  Summarize   this ", "Line one\n\n\n\nLine two", true);
  assert.ok(p.startsWith("Summarize this\n\nText from the area I selected:"));
  assert.ok(p.includes("Line one\n\nLine two"));
  assert.ok(C.buildPrompt("x", "a".repeat(9000), false).length < 6200);
});

const left = { id: "1", isPrimary: true, deviceScaleFactor: 1, bounds: { left: 0, top: 0, width: 1920, height: 1080 }, workArea: { left: 0, top: 0, width: 1920, height: 1040 } };
const right = { id: "2", isPrimary: false, deviceScaleFactor: 1.5, bounds: { left: 1920, top: 0, width: 1707, height: 960 }, workArea: { left: 1920, top: 0, width: 1707, height: 920 } };
const twin = { id: "3", isPrimary: false, deviceScaleFactor: 1, bounds: { left: -1920, top: 0, width: 1920, height: 1080 }, workArea: { left: -1920, top: 0, width: 1920, height: 1040 } };

test("displayFor picks the monitor holding most of the window", () => {
  assert.equal(C.displayFor([left, right], { left: 1800, top: 100, width: 1000, height: 700 }).id, "2");
  assert.equal(C.displayFor([left, right], { left: 100, top: 100, width: 800, height: 600 }).id, "1");
  assert.equal(C.displayFor([left, right], { left: 9000, top: 9000, width: 10, height: 10 }).id, "1"); // off-screen -> primary
});

test("displayForFrame matches a whole-screen capture to its monitor", () => {
  assert.equal(C.displayForFrame([left, right], 2560, 1440).id, "2");          // 1707x960 at 1.5x
  assert.equal(C.displayForFrame([left, right], 1920, 1080).id, "1");
  assert.equal(C.displayForFrame([left, twin], 1920, 1080, twin).id, "3");     // same size: the preferred one wins
  assert.equal(C.displayForFrame([left, right], 800, 600), null);              // a window, not a screen
});

test("placeWindow opens Copilot beside the box on the same monitor", () => {
  const p = C.placeWindow(right.workArea, { left: 2000, top: 100, width: 300, height: 200 });
  assert.deepEqual(p, { left: 2312, top: 100, width: 480, height: 760 });
  // box at the right edge -> window goes on its left
  const q = C.placeWindow(left.workArea, { left: 1600, top: 900, width: 300, height: 100 });
  assert.equal(q.left, 1600 - 12 - 480);
  assert.equal(q.top, 1040 - 760);                                              // kept inside the work area
  // a monitor left of the primary (negative coords)
  const r = C.placeWindow(twin.workArea, { left: -1900, top: 10, width: 1880, height: 1000 });
  assert.ok(r.left >= -1920 && r.left + r.width <= 0);
});
