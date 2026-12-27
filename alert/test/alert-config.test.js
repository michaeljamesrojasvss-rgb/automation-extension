// Run from the extension folder:  node --test alert/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const A = require("../alert-config.js");

const area = { left: 0, top: 0, width: 1920, height: 1040 };   // a 1080p monitor without its taskbar
const size = { width: 380, height: 200 };

test("default is bottom left, unknown values fall back", () => {
  assert.deepEqual(A.norm(undefined), { style: "window", position: "bottom-left", screen: "primary", front: false });
  assert.deepEqual(A.norm({ style: "x", position: "nowhere", screen: "x", front: "yes" }), { style: "window", position: "bottom-left", screen: "primary", front: false });
  assert.deepEqual(A.norm({ style: "system", position: "top-right", screen: "chrome", front: true }), { style: "system", position: "top-right", screen: "chrome", front: true });
  assert.equal(A.usesWindow({ style: "system" }), false);
  assert.equal(A.usesWindow({}), true);
});

test("the old way saved by v4.13-v4.15 (position system) still means Windows notifications", () => {
  assert.deepEqual(A.norm({ position: "system", front: false }), { style: "system", position: "bottom-left", screen: "primary", front: false });
  assert.equal(A.usesWindow({ position: "system" }), false);
});

test("place puts the window in each corner, inside the margin", () => {
  const m = A.MARGIN;
  assert.deepEqual(A.place(area, "bottom-left", size), { left: m, top: 1040 - m - 200, width: 380, height: 200 });
  assert.deepEqual(A.place(area, "top-left", size), { left: m, top: m, width: 380, height: 200 });
  assert.deepEqual(A.place(area, "top-right", size), { left: 1920 - m - 380, top: m, width: 380, height: 200 });
  assert.deepEqual(A.place(area, "bottom-right", size), { left: 1920 - m - 380, top: 1040 - m - 200, width: 380, height: 200 });
  assert.deepEqual(A.place(area, "center", size), { left: 770, top: 420, width: 380, height: 200 });
  assert.deepEqual(A.place(area, "top-center", size), { left: 770, top: m, width: 380, height: 200 });
});

test("place works on a second monitor and never makes the window bigger than it", () => {
  const second = { left: 1920, top: -200, width: 1280, height: 984 };
  assert.deepEqual(A.place(second, "bottom-left", size), { left: 1920 + A.MARGIN, top: -200 + 984 - A.MARGIN - 200, width: 380, height: 200 });
  const tiny = A.place({ left: 0, top: 0, width: 300, height: 150 }, "top-right", size);
  assert.equal(tiny.width, 300 - 2 * A.MARGIN);
  assert.equal(tiny.height, 150 - 2 * A.MARGIN);
});

test("displayFor picks the monitor with the Chrome window, else the main one", () => {
  const ds = [
    { id: "1", isPrimary: true, bounds: { left: 0, top: 0, width: 1920, height: 1080 }, workArea: area },
    { id: "2", isPrimary: false, bounds: { left: 1920, top: 0, width: 1920, height: 1080 }, workArea: { left: 1920, top: 0, width: 1920, height: 1040 } }
  ];
  assert.equal(A.displayFor(ds, { left: 2000, top: 50, width: 1200, height: 800 }).id, "2");
  assert.equal(A.displayFor(ds, null).id, "1");
  assert.equal(A.displayFor(ds, { left: 2000, top: 50, width: 1200, height: 800 }, "primary").id, "1");   // the default
  assert.equal(A.displayFor([], null), null);
});

test("keepEdge grows bottom windows upwards and keeps top ones where they are", () => {
  assert.equal(A.keepEdge("bottom-left", 800, 200, 300, area), 700);
  assert.equal(A.keepEdge("top-right", 16, 200, 300, area), 16);
  assert.equal(A.keepEdge("center", 420, 200, 300, area), 370);
  assert.equal(A.keepEdge("bottom-right", 100, 200, 2000, area), A.MARGIN);   // clamped on screen
});
