// Where a row's hover buttons (⏱ ⧉ × ⋯) go, so they never cover anything of the row's own:
// its tick box or Yes / N/A buttons, the text, the tags, the timer chip, the link or the count.
// Pure: works on rectangles measured by tasks.js, all relative to the row's top-left corner.
//
//   place(row, bar, boxes) -> { left, top, reserve }
//     row    { width, height }       the row's size
//     bar    { w, h }                the button bar's size
//     boxes  [{ left, top, right, bottom }]   what the row shows (each line of the title text on its own)
//   It tries each line of the row from the top, and takes the free gap furthest to the right that the
//   bar fits in. When no line has room, the bar goes on a line of its own under the row, and reserve
//   is how many pixels the row must grow at the bottom to hold it (0 otherwise).
globalThis.ActsPlace = (() => {
  const EDGE = 2;     // keep this far from the row's sides
  const GAP = 4;      // and this far from anything the row shows
  const SLACK = 1;    // boxes that only touch the bar's band by this much don't count

  function place(row, bar, boxes) {
    const list = (boxes || []).filter(b => b && b.right > b.left && b.bottom > b.top);
    const minX = EDGE, maxX = row.width - EDGE;
    // a band for each line: the first line, then the top of every box below it, in order
    const tops = [...new Set([EDGE, ...list.map(b => Math.round(b.top - 1))])]
      .map(t => Math.max(0, t)).sort((a, b) => a - b);
    const tried = new Set();
    for (const top of tops) {
      if (tried.has(top) || top + bar.h > row.height + SLACK) continue;
      tried.add(top);
      const left = gapIn(list, top, bar, minX, maxX);
      if (left !== null) return { left, top, reserve: 0 };
    }
    // no room on any line: a line of its own under everything, at the right
    const bottom = list.reduce((m, b) => Math.max(m, b.bottom), 0);
    const top = Math.max(EDGE, Math.ceil(bottom) + EDGE);
    const left = Math.max(minX, maxX - bar.w);
    return { left, top, reserve: Math.max(0, Math.ceil(top + bar.h + EDGE - row.height)) };
  }

  // The left edge for the bar in the band [top, top+h], in the free gap furthest right; null if none fits.
  function gapIn(boxes, top, bar, minX, maxX) {
    const busy = boxes
      .filter(b => b.top < top + bar.h - SLACK && b.bottom > top + SLACK)
      .map(b => [b.left - GAP, b.right + GAP])
      .sort((a, b) => b[1] - a[1]);                    // rightmost end first
    let right = maxX;                                  // the free gap's right end, moving left
    for (const [l, r] of busy) {
      if (r < right) {
        if (right - Math.max(r, minX) >= bar.w) return right - bar.w;
      }
      right = Math.min(right, l);
      if (right - minX < bar.w) return null;
    }
    return right - minX >= bar.w ? right - bar.w : null;
  }

  return { place, EDGE, GAP };
})();
if (typeof module !== "undefined") module.exports = globalThis.ActsPlace;
