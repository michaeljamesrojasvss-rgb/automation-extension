// Where the hover buttons go on a row.   Run from the extension folder:  node --test tasks/test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../acts-place.js");

const BAR = { w: 96, h: 20 };
const box = (left, right, top = 4, bottom = 22) => ({ left, right, top, bottom });
const overlaps = (p, b, bar = BAR) =>
  p.left < b.right && p.left + bar.w > b.left && p.top < b.bottom - 1 && p.top + bar.h > b.top + 1;
const assertClear = (p, boxes, bar = BAR) =>
  boxes.forEach(b => assert.ok(!overlaps(p, b, bar), `bar ${JSON.stringify(p)} covers ${JSON.stringify(b)}`));

test("a short task: the bar goes at the right end of the row", () => {
  const boxes = [box(2, 14), box(19, 35), box(40, 53), box(58, 120)];   // handle, toggle, tick box, title text
  const p = P.place({ width: 400, height: 26 }, BAR, boxes);
  assert.equal(p.reserve, 0);
  assert.equal(p.left + BAR.w, 400 - P.EDGE);
  assertClear(p, boxes);
});

test("tags, timer and count at the right end stay uncovered: the bar sits left of them", () => {
  const right = [box(300, 330), box(334, 380), box(384, 396)];           // "Yes ↺" tag, timer chip, count
  const boxes = [box(2, 14), box(19, 35), box(40, 53), box(58, 120), ...right];
  const p = P.place({ width: 400, height: 26 }, BAR, boxes);
  assert.equal(p.reserve, 0);
  assert.ok(p.left + BAR.w <= 300 - P.GAP, "left of the tag");
  assertClear(p, boxes);
});

test("an unanswered condition in a narrow, deeply nested row: Yes / N/A are never covered", () => {
  // handle, toggle, ✓ Yes, N/A, then a title that wraps over two full lines
  const boxes = [box(2, 14), box(19, 35), box(40, 82, 3, 22), box(85, 115, 3, 22), box(120, 200), box(120, 198, 22, 40)];
  const row = { width: 202, height: 44 };
  const p = P.place(row, BAR, boxes);
  assertClear(p, boxes);
  assert.equal(p.reserve, 0, "the free room on the second line, under the buttons, is used");
  assert.ok(p.left >= P.EDGE && p.left + BAR.w <= row.width - P.EDGE);

  // the same row with a three-line title that starts under the buttons: no room anywhere
  const full = [box(2, 14), box(19, 35), box(40, 82, 3, 22), box(85, 115, 3, 22), box(120, 200), box(2, 198, 22, 40), box(2, 196, 40, 58)];
  const q = P.place({ width: 202, height: 62 }, BAR, full);
  assertClear(q, full);
  assert.ok(q.reserve > 0, "no free gap, so the row grows");
  assert.ok(q.top >= 58, "on its own line under the text");
});

test("a long title: the bar uses the room after its last line", () => {
  // the text fills the first line up to the count, the second line is short
  const boxes = [box(2, 14), box(19, 35), box(40, 53), box(58, 370), box(374, 396), box(58, 140, 22, 40)];
  const p = P.place({ width: 400, height: 44 }, BAR, boxes);
  assert.equal(p.reserve, 0);
  assert.ok(p.top >= 21 && p.top <= 22, "on the second line");
  assert.equal(p.left + BAR.w, 400 - P.EDGE);
  assertClear(p, boxes);
});

test("a long title that fills every line: a line of its own under the row", () => {
  const boxes = [box(2, 14), box(19, 35), box(40, 53), box(58, 396), box(58, 395, 22, 40), box(58, 394, 40, 58)];
  const p = P.place({ width: 400, height: 62 }, BAR, boxes);
  assertClear(p, boxes);
  assert.ok(p.top >= 58);
  assert.equal(p.reserve, Math.ceil(p.top + BAR.h + P.EDGE - 62));
  assert.equal(p.left + BAR.w, 400 - P.EDGE);
});

test("a gap that is too narrow is skipped, a wider one further left is used", () => {
  // title text ends at 60; a 50px gap between two tags at the right isn't enough
  const boxes = [box(2, 14), box(19, 35), box(40, 53), box(58, 60), box(200, 250), box(300, 396)];
  const p = P.place({ width: 400, height: 26 }, BAR, boxes);
  assert.equal(p.reserve, 0);
  assert.ok(p.left + BAR.w <= 200 - P.GAP);
  assertClear(p, boxes);
});

test("a row narrower than the bar still never covers anything", () => {
  const boxes = [box(2, 14), box(19, 35), box(40, 70)];
  const p = P.place({ width: 80, height: 26 }, BAR, boxes);
  assertClear(p, boxes);
  assert.ok(p.reserve > 0);
  assert.equal(p.left, P.EDGE);
});

test("covers nothing across many random rows", () => {
  let seed = 7;
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 2000; i++) {
    const width = 80 + rnd(500), lines = 1 + rnd(4), boxes = [];
    let x = 2;
    for (let k = 0; k < 2 + rnd(4) && x < width - 10; k++) { const w = 8 + rnd(50); boxes.push(box(x, Math.min(x + w, width - 2))); x += w + 5; }
    for (let l = 1; l < lines; l++) boxes.push(box(58, 58 + rnd(Math.max(1, width - 60)), 4 + 18 * l, 22 + 18 * l));
    const height = 8 + 18 * lines;
    const p = P.place({ width, height }, BAR, boxes);
    assertClear(p, boxes);
    assert.ok(p.top + BAR.h <= height + p.reserve + 1, "inside the row once it has grown");
  }
});
