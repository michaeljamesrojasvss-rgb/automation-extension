// Where the floating hover buttons go on a row.   Run from the extension folder:  node --test tasks/test/*.test.js
// (tasks/test/ui/hover-bar.check.js checks the same in a real Chromium page.)
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../acts-place.js");

const BAR = { w: 72, h: 18 };
const box = (left, right, top = 4, bottom = 22) => ({ left, right, top, bottom });
const overlaps = (p, b, bar = BAR) =>
  p.left < b.right && p.left + bar.w > b.left && p.top < b.bottom - 1 && p.top + bar.h > b.top + 1;
const assertClear = (p, boxes, bar = BAR) =>
  boxes.forEach(b => assert.ok(!overlaps(p, b, bar), `bar ${JSON.stringify(p)} covers ${JSON.stringify(b)}`));

test("a short task: the bar goes at the right end of the row", () => {
  const boxes = [box(2, 14), box(19, 35), box(40, 53), box(58, 120)];   // handle, toggle, tick box, title text
  const p = P.place({ width: 400, height: 26 }, BAR, boxes, 58);
  assert.equal(p.left + BAR.w, 400 - P.EDGE);
  assertClear(p, boxes);
});

test("tags, timer, count and the ⋯ slot at the right end stay uncovered: the bar sits left of them", () => {
  const right = [box(280, 310), box(314, 360), box(364, 374), box(376, 398)];   // "Yes ↺" tag, timer chip, count, ⋯ slot
  const boxes = [box(2, 14), box(19, 35), box(40, 53), box(58, 120), ...right];
  const p = P.place({ width: 400, height: 26 }, BAR, boxes, 58);
  assert.ok(p.left + BAR.w <= 280 - P.GAP, "left of the tag");
  assertClear(p, boxes);
});

test("an unanswered condition: never on or under the Yes / N/A buttons", () => {
  // handle, toggle, ✓ Yes, N/A, then a title that wraps onto a short second line
  const boxes = [box(2, 14), box(19, 35), box(40, 82, 3, 22), box(85, 115, 3, 22), box(120, 270), box(120, 150, 22, 40), box(276, 298)];
  const p = P.place({ width: 300, height: 44 }, BAR, boxes, 120);
  assertClear(p, boxes);
  assert.ok(p.left >= 120, "right of where the title starts");
  assert.equal(p.top, 22, "after the second line's text");
});

test("a narrow nested condition row with no room: no spot, so the floating bar stays hidden", () => {
  const boxes = [box(2, 14), box(19, 35), box(40, 82, 3, 22), box(85, 115, 3, 22), box(120, 170), box(120, 168, 22, 40), box(176, 198)];
  assert.equal(P.place({ width: 200, height: 44 }, BAR, boxes, 120), null);
});

test("a long title: the bar uses the room after its last line", () => {
  const boxes = [box(2, 14), box(19, 35), box(40, 53), box(58, 370), box(376, 398), box(58, 140, 22, 40)];
  const p = P.place({ width: 400, height: 44 }, BAR, boxes, 58);
  assert.equal(p.top, 22, "on the second line");
  assert.equal(p.left + BAR.w, 400 - P.EDGE);
  assertClear(p, boxes);
});

test("a title that fills every line: no spot", () => {
  const boxes = [box(2, 14), box(19, 35), box(40, 53), box(58, 370), box(376, 398), box(58, 395, 22, 40), box(58, 394, 40, 58)];
  assert.equal(P.place({ width: 400, height: 62 }, BAR, boxes, 58), null);
});

test("never sticks out of the row", () => {
  const boxes = [box(58, 120)];
  assert.equal(P.place({ width: 400, height: 12 }, BAR, boxes, 58), null, "row shorter than the bar");
  const p = P.place({ width: 400, height: 26 }, BAR, boxes, 58);
  assert.ok(p.top >= 0 && p.top + BAR.h <= 26 + 1 && p.left + BAR.w <= 400);
});

test("a gap that is too narrow is skipped, a wider one further left is used", () => {
  const boxes = [box(2, 14), box(19, 35), box(40, 53), box(58, 60), box(200, 250), box(300, 396)];
  const p = P.place({ width: 400, height: 26 }, BAR, boxes, 58);
  assert.ok(p.left + BAR.w <= 200 - P.GAP);
  assertClear(p, boxes);
});

test("covers nothing and stays in the row across many random rows", () => {
  let seed = 7;
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  let placed = 0;
  for (let i = 0; i < 3000; i++) {
    const width = 80 + rnd(500), lines = 1 + rnd(4), boxes = [];
    let x = 2;
    for (let k = 0; k < 2 + rnd(4) && x < width - 10; k++) { const w = 8 + rnd(50); boxes.push(box(x, Math.min(x + w, width - 2))); x += w + 5; }
    for (let l = 1; l < lines; l++) boxes.push(box(58, 58 + rnd(Math.max(1, width - 60)), 4 + 18 * l, 22 + 18 * l));
    const height = 8 + 18 * lines;
    const p = P.place({ width, height }, BAR, boxes, 58);
    if (!p) continue;
    placed++;
    assertClear(p, boxes);
    assert.ok(p.left >= 58 && p.left + BAR.w <= width && p.top >= 0 && p.top + BAR.h <= height + 1);
  }
  assert.ok(placed > 1000);
});
