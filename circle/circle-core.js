// Circle to Copilot: pure helpers (no Chrome APIs, so node can test them).
// Loaded by background.js with importScripts, by circle/screen.html with a <script> tag; node tests require() it.
(function (root) {
  const MAX_EDGE = 2000;        // longest side of the picture sent to Copilot (keeps uploads quick)
  const MAX_TEXT = 6000;        // characters of page text sent with a capture
  const MIN_BOX = 8;            // a drag smaller than this (CSS px) is treated as a click, not a box
  const COPILOT_W = 480, COPILOT_H = 760;

  const clean = s => String(s == null ? "" : s).replace(/\s+/g, " ").trim();

  // Two corners in any order -> { x, y, w, h } with positive size.
  function normRect(a, b) {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    return { x, y, w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
  }
  const isBox = r => !!r && r.w >= MIN_BOX && r.h >= MIN_BOX;

  // Where the picture sits inside a view of size (vw x vh) when shown "contain"-fitted (no stretch, centered).
  // For a page screenshot vw/vh are the page's CSS size and the picture fills it exactly (scale = img/view).
  function fitContain(imgW, imgH, vw, vh) {
    const s = Math.min(vw / imgW, vh / imgH);
    const w = imgW * s, h = imgH * s;
    return { x: (vw - w) / 2, y: (vh - h) / 2, w, h, scale: s };
  }

  // A box drawn in view coords -> the matching source rectangle in picture pixels, clamped to the picture.
  //   view: { w, h } of the area the picture was shown in; fill: true if the picture was stretched to fill it exactly
  function cropPlan(rect, view, imgW, imgH, fill = true) {
    let ox = 0, oy = 0, sx, sy;
    if (fill) { sx = imgW / view.w; sy = imgH / view.h; }
    else { const f = fitContain(imgW, imgH, view.w, view.h); ox = f.x; oy = f.y; sx = sy = 1 / f.scale; }
    let x = Math.round((rect.x - ox) * sx), y = Math.round((rect.y - oy) * sy);
    let r = Math.round((rect.x + rect.w - ox) * sx), b = Math.round((rect.y + rect.h - oy) * sy);
    x = Math.max(0, Math.min(imgW, x)); r = Math.max(0, Math.min(imgW, r));
    y = Math.max(0, Math.min(imgH, y)); b = Math.max(0, Math.min(imgH, b));
    return { x, y, w: r - x, h: b - y };
  }

  // Shrinks (never grows) w x h so the longest side is at most max.
  function fitSize(w, h, max = MAX_EDGE) {
    const s = Math.min(1, max / Math.max(w, h, 1));
    return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
  }

  // The question plus whatever text came with the capture.
  function buildPrompt(question, text, hasImage) {
    const q = clean(question) || (hasImage
      ? "What is this? Explain what's in the picture and anything I should know."
      : "Explain this.");
    const t = String(text == null ? "" : text).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_TEXT);
    if (!t) return q;
    return [q, "", hasImage ? "Text from the area I selected:" : "The text I selected:", '"""', t, '"""'].join("\n");
  }

  // ---------- monitors (chrome.system.display.getInfo() objects: { id, bounds, workArea, isPrimary }) ----------
  const overlap = (a, b) => Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));

  // The monitor that holds most of `box` (a window's bounds); the primary one if none overlaps.
  function displayFor(displays, box) {
    if (!displays || !displays.length) return null;
    let best = null, bestArea = 0;
    for (const d of displays) { const a = box ? overlap(d.bounds, box) : 0; if (a > bestArea) { best = d; bestArea = a; } }
    return best || displays.find(d => d.isPrimary) || displays[0];
  }

  // Which monitor a whole-screen capture of frameW x frameH pixels came from. Matches the size in device pixels
  // (bounds x scale) first, then the size in CSS pixels; with two identical monitors `prefer` (the one the
  // capture window is on) breaks the tie. Returns null when no monitor matches (the person picked a window).
  function displayForFrame(displays, frameW, frameH, prefer) {
    if (!displays || !displays.length) return null;
    const near = (a, b) => Math.abs(a - b) <= 2;
    const scaleOf = d => d.deviceScaleFactor || 1;
    let hits = displays.filter(d => near(d.bounds.width * scaleOf(d), frameW) && near(d.bounds.height * scaleOf(d), frameH));
    if (!hits.length) hits = displays.filter(d => near(d.bounds.width, frameW) && near(d.bounds.height, frameH));
    if (!hits.length) return null;
    return (prefer && hits.find(d => d.id === prefer.id)) || hits[0];
  }

  // Where to open the Copilot window: beside the selected area on the same monitor, never off its work area.
  //   area: the monitor's workArea; anchor: the selected box in screen coords
  function placeWindow(area, anchor, size = { w: COPILOT_W, h: COPILOT_H }) {
    const gap = 12;
    const w = Math.min(size.w, area.width), h = Math.min(size.h, area.height);
    const right = area.left + area.width, bottom = area.top + area.height;
    let left;
    if (anchor && anchor.left + anchor.width + gap + w <= right) left = anchor.left + anchor.width + gap;   // right of the box
    else if (anchor && anchor.left - gap - w >= area.left) left = anchor.left - gap - w;                  // left of it
    else left = right - w;                                                                                // at the edge
    let top = anchor ? anchor.top : area.top;
    top = Math.max(area.top, Math.min(bottom - h, top));
    left = Math.max(area.left, Math.min(right - w, left));
    return { left: Math.round(left), top: Math.round(top), width: Math.round(w), height: Math.round(h) };
  }

  const api = { MAX_EDGE, MAX_TEXT, MIN_BOX, COPILOT_W, COPILOT_H, clean, normRect, isBox, fitContain, cropPlan, fitSize,
    buildPrompt, displayFor, displayForFrame, placeWindow };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CircleCore = api;
})(typeof self !== "undefined" ? self : this);
