// How and where the extension's alerts pop up (Settings > Notifications, and Tasks > Settings).
// Chrome's own notifications (the old way) always go where Windows puts them, so the new way shows
// the alerts in a small window of its own (alert/alert.html), placed at that spot of your main monitor
// (or of the monitor you last used Chrome on, if you choose that). Loaded by background.js with importScripts, by pages with a <script> tag; node tests require() it.
(root => {
  const STORAGE_KEY = "alertSettings";
  const POSITIONS = {
    "bottom-left": "Bottom left",
    "top-left": "Top left",
    "top-right": "Top right",
    "bottom-right": "Bottom right",
    "top-center": "Top middle",
    "bottom-center": "Bottom middle",
    "center": "Middle of the screen"
  };
  // "window": the extension's own window at the chosen place; "system": Chrome's usual Windows notifications
  // (the old way: shown above every app and on every virtual desktop, but Windows decides where).
  const STYLES = { window: "New way: the extension's own window, at the place you choose", system: "Old way: Windows notifications" };
  const SCREENS = { primary: "Main monitor", chrome: "The monitor I last used Chrome on" };
  const DEFAULTS = { style: "window", position: "bottom-left", screen: "primary", front: false };
  const MARGIN = 16;                 // gap between the alert window and the edge of the screen
  const WIDTH = 380;

  function norm(s) {
    const src = s && typeof s === "object" ? s : {};
    const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    return {
      // v4.13-v4.15 kept the old way as position "system"
      style: has(STYLES, src.style) ? src.style : src.position === "system" ? "system" : DEFAULTS.style,
      position: has(POSITIONS, src.position) ? src.position : DEFAULTS.position,
      screen: Object.prototype.hasOwnProperty.call(SCREENS, src.screen) ? src.screen : DEFAULTS.screen,
      front: src.front === true
    };
  }
  const usesWindow = s => norm(s).style === "window";

  // Rough outer height for n alerts before the window measures itself (title bar + a card each).
  const estimateHeight = n => 40 + Math.max(1, n) * 112;

  const overlap = (a, b) => Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
                            Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));

  // The monitor that holds most of `box` (a Chrome window), else the main one. screen "primary": always the main one.
  function displayFor(displays, box, screen = "chrome") {
    if (!displays || !displays.length) return null;
    if (screen === "primary") return displays.find(d => d.isPrimary) || displays[0];
    let best = null, bestArea = 0;
    for (const d of displays) { const a = box ? overlap(d.bounds, box) : 0; if (a > bestArea) { best = d; bestArea = a; } }
    return best || displays.find(d => d.isPrimary) || displays[0];
  }

  // Window box at `position` inside `area` (a monitor's work area, without the taskbar).
  function place(area, position, size = { width: WIDTH, height: estimateHeight(1) }) {
    const w = Math.min(size.width, area.width - 2 * MARGIN), h = Math.min(size.height, area.height - 2 * MARGIN);
    const right = area.left + area.width - MARGIN - w, bottom = area.top + area.height - MARGIN - h;
    const midX = area.left + (area.width - w) / 2, midY = area.top + (area.height - h) / 2;
    const p = norm({ position }).position;
    const left = p.endsWith("left") ? area.left + MARGIN : p.endsWith("right") ? right : midX;
    const top = p.startsWith("top") ? area.top + MARGIN : p.startsWith("bottom") ? bottom : midY;
    return { left: Math.round(left), top: Math.round(top), width: Math.round(w), height: Math.round(h) };
  }

  // New top when the window's height changes, so it stays against its edge (bottom ones grow upwards).
  function keepEdge(position, top, oldHeight, newHeight, area) {
    const p = norm({ position }).position;
    let t = p.startsWith("bottom") ? top + oldHeight - newHeight : p.startsWith("top") ? top : top + (oldHeight - newHeight) / 2;
    if (area) t = Math.max(area.top + MARGIN, Math.min(area.top + area.height - MARGIN - newHeight, t));
    return Math.round(t);
  }

  async function load() { return norm((await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]); }
  const save = s => chrome.storage.local.set({ [STORAGE_KEY]: norm(s) });

  const api = { STORAGE_KEY, POSITIONS, STYLES, SCREENS, DEFAULTS, MARGIN, WIDTH, norm, usesWindow, estimateHeight, displayFor, place, keepEdge, load, save };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AlertConfig = api;
})(typeof self !== "undefined" ? self : this);
