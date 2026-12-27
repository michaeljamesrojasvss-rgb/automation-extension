// Where a row's floating hover buttons (⏱ ⧉ ×) go. They float over the row and take no room, so
// showing them never changes a row's height or moves any text; this picks a spot where they cover
// nothing of the row's own: its tick box or Yes / N/A buttons, the text, tags, timer chip or count.
// The ⋯ button is not part of it: it has its own small fixed slot at the row's right end, and its
// menu has every one of these actions too, so when no spot is free the floating buttons just stay hidden.
// Pure: works on rectangles measured by tasks.js, all relative to the row's top-left corner.
//
//   place(row, bar, boxes, minX = EDGE) -> { left, top } or null when no spot is free
//     row    { width, height }       the row's size
//     bar    { w, h }                the floating bar's size
//     boxes  [{ left, top, right, bottom }]   what the row shows (each line of the title text on its own)
//     minX   the bar stays right of this (where the title starts, so never under the tick box or Yes / N/A)
//   It tries each line of the row from the top and takes the free gap furthest to the right that the
//   bar fits in, inside the row.
globalThis.ActsPlace = (() => {
  const EDGE = 2;     // keep this far from the row's sides
  const GAP = 4;      // and this far from anything the row shows
  const SLACK = 1;    // boxes that only touch the bar's band by this much don't count

  function place(row, bar, boxes, minX = EDGE) {
    const list = (boxes || []).filter(b => b && b.right > b.left && b.bottom > b.top);
    const lo = Math.max(EDGE, minX), hi = row.width - EDGE;
    // a band for each line: the first line, then the top of every box below it, in order
    const tops = [EDGE, ...list.map(b => Math.round(b.top))].map(t => Math.max(0, t)).sort((a, b) => a - b);
    for (const top of new Set(tops)) {
      if (top + bar.h > row.height + SLACK) continue;   // must stay inside the row
      const left = gapIn(list, top, bar, lo, hi);
      if (left !== null) return { left, top };
    }
    return null;
  }

  // The left edge for the bar in the band [top, top+h], in the free gap furthest right; null if none fits.
  function gapIn(boxes, top, bar, minX, maxX) {
    const busy = boxes
      .filter(b => b.top < top + bar.h - SLACK && b.bottom > top + SLACK)
      .map(b => [b.left - GAP, b.right + GAP])
      .sort((a, b) => b[1] - a[1]);                    // rightmost end first
    let right = maxX;                                  // the free gap's right end, moving left
    for (const [l, r] of busy) {
      if (r < right && right - Math.max(r, minX) >= bar.w) return right - bar.w;
      right = Math.min(right, l);
      if (right - minX < bar.w) return null;
    }
    return right - minX >= bar.w ? right - bar.w : null;
  }

  return { place, EDGE, GAP };
})();
if (typeof module !== "undefined") module.exports = globalThis.ActsPlace;
